import { KIND_LABEL, detect } from "./detectors.js";
import { totalTokens } from "./parse.js";
import { resolveModel } from "./pricing.js";
import type { Bucket, Finding, Report, Session, WasteKind } from "./types.js";

/** Findings that overlap with others are shown but not added to the waste total. */
export const NOT_SUMMED: WasteKind[] = ["context-bloat"];

export function dayKey(t: number): string {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export interface AnalyzeOptions {
  from: number;
  to: number;
  sources: string[];
  demo?: boolean;
  redact?: boolean;
}

/** One finding per kind and project, so the same advice is not repeated for every session. */
export function mergeFindings(raw: Finding[]): Finding[] {
  const groups = new Map<string, Finding[]>();
  for (const f of raw) {
    const k = `${f.kind}|${f.project}`;
    groups.set(k, [...(groups.get(k) ?? []), f]);
  }
  const out: Finding[] = [];
  for (const g of groups.values()) {
    if (g.length === 1) {
      out.push(g[0]);
      continue;
    }
    g.sort((a, b) => b.cost - a.cost);
    const worst = g[0];
    const sum = (k: "tokens" | "cost" | "count") => g.reduce((a, f) => a + f[k], 0);
    out.push({
      ...worst,
      tokens: sum("tokens"),
      cost: sum("cost"),
      count: sum("count"),
      title: `${KIND_LABEL[worst.kind]} in ${g.length} sessions`,
      detail: `Worst: ${worst.title.charAt(0).toLowerCase()}${worst.title.slice(1)}. ${worst.detail}`,
    });
  }
  return out.sort((a, b) => b.cost - a.cost);
}

export function analyze(sessions: Session[], opts: AnalyzeOptions): Report {
  const raw = detect(sessions);
  const findings = mergeFindings(raw);
  const day = new Map<string, Bucket & { ids: Set<string> }>();
  const proj = new Map<string, Bucket & { ids: Set<string> }>();
  const model = new Map<string, Bucket & { ids: Set<string> }>();
  const unknown = new Set<string>();
  const totals = { cost: 0, tokens: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0, sessions: sessions.length, waste: 0 };

  const bump = (m: Map<string, Bucket & { ids: Set<string> }>, key: string, cost: number, tokens: number, sid: string) => {
    const b = m.get(key) ?? { key, cost: 0, tokens: 0, calls: 0, sessions: 0, ids: new Set<string>() };
    b.cost += cost;
    b.tokens += tokens;
    b.calls++;
    b.ids.add(sid);
    m.set(key, b);
  };

  for (const s of sessions) {
    for (const c of s.calls) {
      const t = totalTokens(c.usage);
      totals.cost += c.cost;
      totals.tokens += t;
      totals.input += c.usage.input;
      totals.output += c.usage.output;
      totals.cacheRead += c.usage.cacheRead;
      totals.cacheWrite += c.usage.cacheWrite5m + c.usage.cacheWrite1h;
      totals.calls++;
      const r = resolveModel(c.model);
      if (!r.exact) unknown.add(c.model);
      bump(day, dayKey(c.time || s.start), c.cost, t, s.id);
      bump(proj, s.project, c.cost, t, s.id);
      bump(model, prettyModel(c.model), c.cost, t, s.id);
    }
  }

  const wasteBySession = new Map<string, number>();
  const kinds = new Map<WasteKind, { cost: number; tokens: number; count: number }>();
  for (const f of raw) {
    const k = kinds.get(f.kind) ?? { cost: 0, tokens: 0, count: 0 };
    k.cost += f.cost;
    k.tokens += f.tokens;
    k.count += f.count;
    kinds.set(f.kind, k);
    if (NOT_SUMMED.includes(f.kind)) continue;
    totals.waste += f.cost;
    if (f.sessionId) wasteBySession.set(f.sessionId, (wasteBySession.get(f.sessionId) ?? 0) + f.cost);
  }

  const finish = (m: Map<string, Bucket & { ids: Set<string> }>): Bucket[] =>
    [...m.values()].map(({ ids, ...b }) => ({ ...b, sessions: ids.size }));

  // fill empty days so the chart has no gaps
  const byDay = finish(day).sort((a, b) => a.key.localeCompare(b.key));
  const filled: Bucket[] = [];
  if (byDay.length) {
    const have = new Map(byDay.map((b) => [b.key, b]));
    const start = new Date(byDay[0].key + "T12:00:00");
    const end = new Date(byDay[byDay.length - 1].key + "T12:00:00");
    for (let d = start; d <= end; d = new Date(d.getTime() + 86_400_000)) {
      const k = dayKey(d.getTime());
      filled.push(have.get(k) ?? { key: k, cost: 0, tokens: 0, calls: 0, sessions: 0 });
    }
  }

  let projIndex = 0;
  const projAlias = new Map<string, string>();
  const redactProject = (p: string) => {
    if (!opts.redact) return p;
    if (!projAlias.has(p)) projAlias.set(p, `project-${++projIndex}`);
    return projAlias.get(p)!;
  };

  const byProject = finish(proj).sort((a, b) => b.cost - a.cost).map((b) => ({ ...b, key: redactProject(b.key) }));

  return {
    generatedAt: new Date().toISOString(),
    range: { from: opts.from, to: opts.to },
    sources: opts.redact ? [] : opts.sources,
    totals,
    byDay: filled,
    byProject,
    byModel: finish(model).sort((a, b) => b.cost - a.cost),
    sessions: sessions
      .map((s) => ({
        id: s.id,
        project: redactProject(s.project),
        prompt: opts.redact ? "" : s.firstPrompt,
        start: s.start,
        minutes: Math.max(0, Math.round((s.end - s.start) / 60_000)),
        calls: s.calls.length,
        tokens: s.tokens,
        cost: s.cost,
        waste: wasteBySession.get(s.id) ?? 0,
      }))
      .sort((a, b) => b.cost - a.cost),
    findings: findings.map((f) =>
      opts.redact ? { ...f, project: redactProject(f.project), detail: redactDetail(f.detail) } : f,
    ),
    wasteByKind: [...kinds.entries()]
      .map(([kind, v]) => ({ kind, label: KIND_LABEL[kind], ...v }))
      .sort((a, b) => b.cost - a.cost),
    unknownModels: [...unknown].filter((m) => m !== "unknown"),
    demo: !!opts.demo,
    redacted: !!opts.redact,
  };
}

function redactDetail(d: string): string {
  return d.replace(/(?:[\w.~-]*\/)+[\w.-]+/g, "<path>").replace(/(Bash: ).*?(\(|$)/, "$1<command> $2");
}

export function prettyModel(m: string): string {
  const r = resolveModel(m);
  if (!r.key) return m;
  const [fam, ...v] = r.key.split("-");
  const name = `${fam[0].toUpperCase()}${fam.slice(1)} ${v.join(".")}`.trim();
  return r.exact ? name : `${name} (est.)`;
}
