import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { costOf } from "./pricing.js";
import type { Call, Event, Session, ToolCall, ToolResult, Usage } from "./types.js";

/** Rough chars-per-token for code and logs. Good enough for ranking waste. */
export const CHARS_PER_TOKEN = 3.5;
const IMAGE_TOKENS = 1600;

export function defaultLogDirs(): string[] {
  const dirs: string[] = [];
  const env = process.env.CLAUDE_CONFIG_DIR;
  if (env) for (const d of env.split(",")) dirs.push(join(d.trim(), "projects"));
  dirs.push(join(homedir(), ".config", "claude", "projects"));
  dirs.push(join(homedir(), ".claude", "projects"));
  return [...new Set(dirs)].filter((d) => existsSync(d));
}

export function findLogFiles(dirs: string[]): string[] {
  const out: string[] = [];
  const walk = (d: string, depth: number) => {
    if (depth > 6) return;
    let entries: string[];
    try {
      entries = readdirSync(d);
    } catch {
      return;
    }
    for (const name of entries) {
      const p = join(d, name);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(p, depth + 1);
      else if (name.endsWith(".jsonl")) out.push(p);
    }
  };
  for (const d of dirs) {
    if (existsSync(d) && statSync(d).isFile()) out.push(d);
    else walk(d, 0);
  }
  return out.sort();
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function readUsage(u: any): Usage {
  const cc = u?.cache_creation;
  let w5 = num(u?.cache_creation_input_tokens);
  let w1 = 0;
  if (cc && typeof cc === "object") {
    const e5 = num(cc.ephemeral_5m_input_tokens);
    const e1 = num(cc.ephemeral_1h_input_tokens);
    if (e5 + e1 > 0) {
      w5 = e5;
      w1 = e1;
    }
  }
  return {
    input: num(u?.input_tokens),
    output: num(u?.output_tokens),
    cacheRead: num(u?.cache_read_input_tokens),
    cacheWrite5m: w5,
    cacheWrite1h: w1,
  };
}

function maxUsage(a: Usage, b: Usage): Usage {
  return {
    input: Math.max(a.input, b.input),
    output: Math.max(a.output, b.output),
    cacheRead: Math.max(a.cacheRead, b.cacheRead),
    cacheWrite5m: Math.max(a.cacheWrite5m, b.cacheWrite5m),
    cacheWrite1h: Math.max(a.cacheWrite1h, b.cacheWrite1h),
  };
}

function measureResult(content: unknown): { chars: number; tokens: number; head: string } {
  let chars = 0;
  let images = 0;
  let head = "";
  const add = (s: string) => {
    chars += s.length;
    if (head.length < 400) head += s.slice(0, 400 - head.length);
  };
  if (typeof content === "string") add(content);
  else if (Array.isArray(content)) {
    for (const b of content) {
      if (b?.type === "text" && typeof b.text === "string") add(b.text);
      else if (b?.type === "image") images++;
    }
  }
  return { chars, tokens: Math.ceil(chars / CHARS_PER_TOKEN) + images * IMAGE_TOKENS, head };
}

function promptText(content: unknown): string | null {
  let text: string | null = null;
  if (typeof content === "string") text = content;
  else if (Array.isArray(content)) {
    if (content.some((b) => b?.type === "tool_result")) return null;
    const t = content.find((b) => b?.type === "text" && typeof b.text === "string");
    if (t) text = t.text;
  }
  if (!text) return null;
  text = text.trim();
  if (!text || text.startsWith("<") || text.startsWith("Caveat:")) return null;
  return text.replace(/\s+/g, " ").slice(0, 120);
}

/** Shared across files so resumed sessions (which copy history) are not double counted. */
export interface DedupeState {
  calls: Set<string>;
  results: Set<string>;
}

export function newDedupe(): DedupeState {
  return { calls: new Set(), results: new Set() };
}

export async function parseFile(file: string, seen: DedupeState): Promise<Session | null> {
  const rl = createInterface({ input: createReadStream(file, "utf8"), crlfDelay: Infinity });
  const lines: any[] = [];
  for await (const raw of rl) {
    if (!raw || raw[0] !== "{") continue;
    try {
      lines.push(JSON.parse(raw));
    } catch {
      /* partial line from a live session, skip */
    }
  }
  return buildSession(file, lines, seen);
}

export function buildSession(file: string, lines: any[], seen: DedupeState): Session | null {
  const events: Event[] = [];
  const callsByKey = new Map<string, Call>();
  let cwd = "";
  let sessionId = "";
  let firstPrompt = "";

  for (const line of lines) {
    if (!line || typeof line !== "object") continue;
    if (!cwd && typeof line.cwd === "string") cwd = line.cwd;
    if (!sessionId && typeof line.sessionId === "string") sessionId = line.sessionId;
    const time = Date.parse(line.timestamp ?? "") || 0;

    if ((line.type === "system" && line.subtype === "compact_boundary") || line.isCompactSummary === true) {
      events.push({ kind: "compact", time });
      continue;
    }

    if (line.type === "assistant" && line.message && typeof line.message === "object") {
      const msg = line.message;
      const model: string = typeof msg.model === "string" ? msg.model : "unknown";
      if (model === "<synthetic>") continue;
      const key = `${msg.id ?? line.uuid ?? ""}:${line.requestId ?? ""}`;
      const usage = readUsage(msg.usage);
      const tools: ToolCall[] = [];
      if (Array.isArray(msg.content)) {
        for (const b of msg.content) {
          if (b?.type === "tool_use") {
            tools.push({ id: String(b.id ?? ""), name: String(b.name ?? "?"), input: b.input ?? {} });
          }
        }
      }
      const existing = callsByKey.get(key);
      if (existing) {
        // Claude Code writes one line per content block with the same usage. Merge them.
        existing.usage = maxUsage(existing.usage, usage);
        existing.tools.push(...tools);
        existing.cost = costOf(existing.model, existing.usage);
        continue;
      }
      if (seen.calls.has(key)) continue;
      seen.calls.add(key);
      const call: Call = {
        key,
        time,
        model,
        usage,
        cost: costOf(model, usage),
        tools,
        sidechain: line.isSidechain === true,
      };
      callsByKey.set(key, call);
      events.push({ kind: "call", call });
      continue;
    }

    if (line.type === "user" && line.message) {
      const content = line.message.content;
      if (!firstPrompt && !line.isMeta && !line.isSidechain) {
        const p = promptText(content);
        if (p) firstPrompt = p;
      }
      if (Array.isArray(content)) {
        for (const b of content) {
          if (b?.type !== "tool_result") continue;
          const id = String(b.tool_use_id ?? "");
          if (id && seen.results.has(id)) continue;
          if (id) seen.results.add(id);
          const m = measureResult(b.content);
          const result: ToolResult = {
            toolUseId: id,
            chars: m.chars,
            tokens: m.tokens,
            isError: b.is_error === true,
            head: m.head,
          };
          events.push({ kind: "result", result, time });
        }
      }
    }
  }

  const calls = events.flatMap((e) => (e.kind === "call" ? [e.call] : []));
  if (calls.length === 0) return null;
  const times = calls.map((c) => c.time).filter((t) => t > 0);
  const projectPath = cwd || basename(join(file, ".."));
  return {
    id: sessionId || basename(file, ".jsonl"),
    project: cwd ? basename(cwd) : projectFromDir(basename(join(file, ".."))),
    projectPath,
    file,
    firstPrompt,
    start: times.length ? Math.min(...times) : 0,
    end: times.length ? Math.max(...times) : 0,
    events,
    calls,
    cost: calls.reduce((s, c) => s + c.cost, 0),
    tokens: calls.reduce((s, c) => s + totalTokens(c.usage), 0),
  };
}

function projectFromDir(dir: string): string {
  // "-Users-me-code-my-app" -> best effort "my-app" is impossible to recover exactly, keep tail
  const parts = dir.split("-").filter(Boolean);
  return parts.slice(-1)[0] ?? dir;
}

export function totalTokens(u: Usage): number {
  return u.input + u.output + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h;
}

/** Keeps only the events inside [from, to]. Returns null if nothing is left. */
export function clipSession(s: Session, from: number, to: number): Session | null {
  const inRange = (t: number) => t === 0 || (t >= from && t <= to);
  const events = s.events.filter((e) => inRange(e.kind === "call" ? e.call.time : e.time));
  const calls = events.flatMap((e) => (e.kind === "call" ? [e.call] : []));
  if (calls.length === 0) return null;
  const times = calls.map((c) => c.time).filter((t) => t > 0);
  return {
    ...s,
    events,
    calls,
    start: times.length ? Math.min(...times) : s.start,
    end: times.length ? Math.max(...times) : s.end,
    cost: calls.reduce((a, c) => a + c.cost, 0),
    tokens: calls.reduce((a, c) => a + totalTokens(c.usage), 0),
  };
}

export async function loadSessions(paths: string[]): Promise<Session[]> {
  const files = findLogFiles(paths);
  const seen = newDedupe();
  const out: Session[] = [];
  for (const f of files) {
    const s = await parseFile(f, seen);
    if (s) out.push(s);
  }
  return out;
}
