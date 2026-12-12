import { cachePrices } from "./pricing.js";
import type { Call, Finding, Session, ToolCall, ToolResult } from "./types.js";

/** A tool result joined to the call that asked for it, with the cost of carrying it in context. */
interface Item {
  call: ToolCall;
  result: ToolResult;
  segment: number;
  /** $ per token: written to cache once, then read by every later request until compaction */
  carryPerToken: number;
  laterCalls: number;
}

const NOISE_DIR = /(?:^|[\/\s"'])(node_modules|dist|build|\.next|\.nuxt|target|vendor|coverage|__pycache__|\.venv|venv|\.git)\//;
const NOISE_FILE = /(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|Cargo\.lock|[\w-]+\.min\.(?:js|css))\b/;
const ERRORISH = /\b(error|failed|failure|traceback|exception|cannot find|not found|exit code [1-9])\b/i;

export const GIANT_TOKENS = 8_000;
export const IDLE_MS = 5 * 60_000;
export const IDLE_MS_1H = 60 * 60_000;
export const MIN_RECACHE = 20_000;
export const BLOAT_TOKENS = 150_000;
export const BLOAT_TARGET = 80_000;

export function describeTool(t: ToolCall, max = 70): string {
  const i = t.input as Record<string, any>;
  let s = "";
  switch (t.name) {
    case "Bash":
      s = String(i.command ?? "");
      break;
    case "Read":
    case "Edit":
    case "Write":
    case "MultiEdit":
    case "NotebookEdit":
      s = String(i.file_path ?? i.notebook_path ?? "");
      break;
    case "Grep":
      s = `"${i.pattern ?? ""}"${i.path ? " in " + i.path : ""}`;
      break;
    case "Glob":
      s = String(i.pattern ?? "");
      break;
    case "WebFetch":
      s = String(i.url ?? "");
      break;
    case "WebSearch":
      s = String(i.query ?? "");
      break;
    case "Task":
    case "Agent":
      s = String(i.description ?? "");
      break;
    default:
      s = "";
  }
  s = s.replace(/\s+/g, " ").trim();
  if (s.length > max) s = s.slice(0, max - 1) + "…";
  return s ? `${t.name}: ${s}` : t.name;
}

function inputText(t: ToolCall): string {
  const i = t.input as Record<string, any>;
  return [i.command, i.file_path, i.path, i.pattern, i.notebook_path].filter((x) => typeof x === "string").join(" ");
}

/** Joins results to tool calls and works out how much each result costs to keep around. */
export function itemsFor(s: Session): Item[] {
  const toolById = new Map<string, ToolCall>();
  for (const c of s.calls) for (const t of c.tools) if (t.id) toolById.set(t.id, t);

  // segment index per event, and the calls in each segment in order
  const segCalls: Call[][] = [[]];
  const eventSeg: number[] = [];
  let seg = 0;
  for (const e of s.events) {
    if (e.kind === "compact") {
      seg++;
      segCalls.push([]);
    }
    eventSeg.push(seg);
    if (e.kind === "call" && !e.call.sidechain) segCalls[seg].push(e.call);
  }

  const items: Item[] = [];
  // for each event, how many main-thread calls of its segment have happened so far
  const seenInSeg = new Array(segCalls.length).fill(0);
  s.events.forEach((e, idx) => {
    const sg = eventSeg[idx];
    if (e.kind === "call" && !e.call.sidechain) seenInSeg[sg]++;
    if (e.kind !== "result") return;
    const call = toolById.get(e.result.toolUseId);
    if (!call) return;
    const later = segCalls[sg].slice(seenInSeg[sg]);
    let carry = 0;
    later.forEach((c, j) => {
      const p = cachePrices(c.model);
      carry += j === 0 ? p.write : p.read;
    });
    items.push({ call, result: e.result, segment: sg, carryPerToken: carry, laterCalls: later.length });
  });
  return items;
}

const carryCost = (it: Item) => it.result.tokens * it.carryPerToken;

export function detect(sessions: Session[]): Finding[] {
  const findings: Finding[] = [];
  const noisyByProject = new Map<string, { tokens: number; cost: number; count: number; dirs: Set<string> }>();

  for (const s of sessions) {
    const items = itemsFor(s);
    const claimed = new Set<string>();
    const claim = (it: Item) => {
      if (claimed.has(it.result.toolUseId)) return false;
      claimed.add(it.result.toolUseId);
      return true;
    };

    // 1. retry loops: the same failing shell command, again and again
    {
      const groups = new Map<string, Item[]>();
      for (const it of items) {
        if (it.call.name !== "Bash") continue;
        const failed = it.result.isError || ERRORISH.test(it.result.head);
        if (!failed) continue;
        const cmd = String((it.call.input as any).command ?? "").replace(/\s+/g, " ").trim();
        const k = `${it.segment}|${cmd}`;
        groups.set(k, [...(groups.get(k) ?? []), it]);
      }
      let tokens = 0, cost = 0, count = 0, worst = "", worstN = 0;
      for (const g of groups.values()) {
        if (g.length < 3) continue;
        for (const it of g) if (claim(it)) { tokens += it.result.tokens; cost += carryCost(it); }
        count += g.length;
        if (g.length > worstN) { worstN = g.length; worst = describeTool(g[0].call, 60); }
      }
      if (count) findings.push({
        kind: "retry-loop", project: s.project, sessionId: s.id, tokens, cost, count,
        title: `Same failing command ran ${worstN}x`,
        detail: worst,
        fix: "Press Esc after the second identical failure and tell Claude what to change. Asking it to read the full error before retrying also helps.",
      });
    }

    // 2. repeated reads of a file that did not change in between
    {
      // key: path|offset|limit. Counts reset when the file is edited.
      const reads = new Map<string, { n: number; items: Item[] }>();
      const done: { k: string; n: number; items: Item[] }[] = [];
      for (const it of items) {
        const i = it.call.input as any;
        const path = String(i.file_path ?? i.notebook_path ?? "");
        if (!path) continue;
        if (["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(it.call.name)) {
          for (const [k, r] of reads) if (k.startsWith(path + "|")) { done.push({ k, ...r }); reads.delete(k); }
          continue;
        }
        if (it.call.name !== "Read") continue;
        const k = `${path}|${i.offset ?? ""}|${i.limit ?? ""}`;
        const r = reads.get(k) ?? { n: 0, items: [] };
        r.n++;
        if (r.n > 1) r.items.push(it);
        reads.set(k, r);
      }
      for (const [k, r] of reads) done.push({ k, ...r });
      let tokens = 0, cost = 0, count = 0;
      const files: [string, number][] = [];
      for (const { k, ...r } of done) {
        if (r.items.length === 0) continue;
        const t = r.items.reduce((a, it) => a + it.result.tokens, 0);
        if (r.n < 3 && t < 5_000) continue;
        for (const it of r.items) if (claim(it)) { tokens += it.result.tokens; cost += carryCost(it); }
        count += r.items.length;
        files.push([k.split("|")[0], r.n]);
      }
      if (count) {
        const byPath = new Map<string, number>();
        for (const [f, n] of files) byPath.set(f, (byPath.get(f) ?? 0) + n);
        const top = [...byPath].sort((a, b) => b[1] - a[1]);
        findings.push({
          kind: "repeated-read", project: s.project, sessionId: s.id, tokens, cost, count,
          title: `${count} re-reads of unchanged files`,
          detail: top.slice(0, 3).map(([f, n]) => `${shortPath(f)} (${n}x)`).join(", "),
          fix: "Put the key facts about these files in CLAUDE.md, or reference exact line ranges (@file:120-180) so Claude does not reload whole files.",
        });
      }
    }

    // 3. reading generated or vendored files
    for (const it of items) {
      const text = inputText(it.call);
      const m = text.match(NOISE_DIR) ?? text.match(NOISE_FILE);
      if (!m || it.result.tokens < 500) continue;
      if (!claim(it)) continue;
      const dir = m[1];
      const e = noisyByProject.get(s.project) ?? { tokens: 0, cost: 0, count: 0, dirs: new Set<string>() };
      e.tokens += it.result.tokens;
      e.cost += carryCost(it);
      e.count++;
      e.dirs.add(dir);
      noisyByProject.set(s.project, e);
    }

    // 4. one tool result that flooded the context
    {
      const big = items.filter((it) => it.result.tokens >= GIANT_TOKENS && !claimed.has(it.result.toolUseId));
      if (big.length) {
        big.sort((a, b) => carryCost(b) - carryCost(a));
        let tokens = 0, cost = 0;
        for (const it of big) if (claim(it)) { tokens += it.result.tokens; cost += carryCost(it); }
        const top = big[0];
        findings.push({
          kind: "giant-output", project: s.project, sessionId: s.id, tokens, cost, count: big.length,
          title: big.length === 1 ? `One tool output was ${fmtK(top.result.tokens)} tokens` : `${big.length} oversized tool outputs`,
          detail: `${describeTool(top.call, 60)} (${fmtK(top.result.tokens)} tokens, carried through ${top.laterCalls} more requests)`,
          fix: fixForTool(top.call.name),
        });
      }
    }

    // 5. coming back after the cache expired
    {
      let tokens = 0, cost = 0, count = 0, longest = 0;
      let prev = 0;
      for (const c of s.calls) {
        if (c.sidechain || !c.time) continue;
        const gap = prev ? c.time - prev : 0;
        prev = c.time;
        const written = c.usage.cacheWrite5m + c.usage.cacheWrite1h;
        const limit = c.usage.cacheWrite1h > 0 ? IDLE_MS_1H : IDLE_MS;
        if (gap > limit && written >= MIN_RECACHE && c.usage.cacheRead < written) {
          const p = cachePrices(c.model);
          tokens += written;
          cost += written * (p.write - p.read);
          count++;
          longest = Math.max(longest, gap);
        }
      }
      if (count) findings.push({
        kind: "cache-expiry", project: s.project, sessionId: s.id, tokens, cost, count,
        title: `Context re-cached ${count}x after breaks`,
        detail: `${fmtK(tokens)} tokens written to cache again. Longest break: ${Math.round(longest / 60_000)} min.`,
        fix: "The prompt cache expires after 5 idle minutes, so the next message pays full price for the whole context. Run /compact before a break in a long session, or /clear and restart with a short summary.",
      });
    }

    // 6. running with a huge context for many turns
    {
      let tokens = 0, cost = 0, count = 0, peak = 0;
      for (const c of s.calls) {
        if (c.sidechain) continue;
        const prompt = c.usage.input + c.usage.cacheRead + c.usage.cacheWrite5m + c.usage.cacheWrite1h;
        peak = Math.max(peak, prompt);
        if (prompt <= BLOAT_TOKENS) continue;
        const extra = prompt - BLOAT_TARGET;
        tokens += extra;
        cost += extra * cachePrices(c.model).read;
        count++;
      }
      if (count >= 5) findings.push({
        kind: "context-bloat", project: s.project, sessionId: s.id, tokens, cost, count,
        title: `${count} requests ran with 150k+ context`,
        detail: `Peak context ${fmtK(peak)} tokens. Cost shown is what the extra context above ${fmtK(BLOAT_TARGET)} cost.`,
        fix: "Use /clear between unrelated tasks and /compact once a session passes ~100k. Small, focused sessions are cheaper and usually give better answers.",
      });
    }
  }

  for (const [project, e] of noisyByProject) {
    const rules = [...e.dirs]
      .map((d) => (/\.(json|lock|yaml|js|css)$/.test(d) ? `"Read(./${d})"` : `"Read(./${d}/**)"`))
      .join(", ");
    findings.push({
      kind: "noisy-path", project, sessionId: "", tokens: e.tokens, cost: e.cost, count: e.count,
      title: `${e.count} reads of generated or vendored files`,
      detail: `Touched: ${[...e.dirs].join(", ")}`,
      fix: `Block them in .claude/settings.json: {"permissions": {"deny": [${rules}]}}`,
    });
  }

  return findings.sort((a, b) => b.cost - a.cost);
}

function fixForTool(name: string): string {
  switch (name) {
    case "Bash":
      return "Trim noisy commands: pipe through | tail -50 or | grep, use --quiet flags, and redirect long logs to a file that Claude can grep.";
    case "Read":
      return "Read big files in ranges (offset/limit) or point Claude at the function you mean instead of the whole file.";
    case "Grep":
      return "Narrow the search with a path or glob, or ask for file names only first.";
    case "WebFetch":
      return "Ask a specific question about the page so only the relevant part comes back.";
    case "Task":
    case "Agent":
      return "Ask subagents for a short summary, not their full findings.";
    default:
      return "Ask for summaries or smaller outputs from this tool.";
  }
}

export function shortPath(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts.length <= 2 ? p : "…/" + parts.slice(-2).join("/");
}

export function fmtK(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1).replace(/\.0$/, "") + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(n >= 10_000 ? 0 : 1).replace(/\.0$/, "") + "k";
  return String(Math.round(n));
}

export const KIND_LABEL: Record<Finding["kind"], string> = {
  "context-bloat": "Bloated context",
  "cache-expiry": "Cache expired after breaks",
  "giant-output": "Oversized tool output",
  "repeated-read": "Re-reading unchanged files",
  "noisy-path": "Generated / vendored files",
  "retry-loop": "Retry loops",
};
