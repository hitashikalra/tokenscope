export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
}

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface ToolResult {
  toolUseId: string;
  chars: number;
  tokens: number;
  isError: boolean;
  /** Short text preview, used to spot errors */
  head: string;
}

/** One API request made by Claude Code (deduped across streamed lines). */
export interface Call {
  key: string;
  time: number;
  model: string;
  usage: Usage;
  cost: number;
  tools: ToolCall[];
  sidechain: boolean;
}

/** Things that happened in a session, in order. */
export type Event =
  | { kind: "call"; call: Call }
  | { kind: "result"; result: ToolResult; time: number }
  | { kind: "compact"; time: number };

export interface Session {
  id: string;
  project: string;
  projectPath: string;
  file: string;
  firstPrompt: string;
  start: number;
  end: number;
  events: Event[];
  calls: Call[];
  cost: number;
  tokens: number;
}

export type WasteKind =
  | "repeated-read"
  | "giant-output"
  | "noisy-path"
  | "retry-loop"
  | "cache-expiry"
  | "context-bloat";

export interface Finding {
  kind: WasteKind;
  title: string;
  detail: string;
  fix: string;
  project: string;
  sessionId: string;
  tokens: number;
  cost: number;
  count: number;
}

export interface Bucket {
  key: string;
  cost: number;
  tokens: number;
  calls: number;
  sessions: number;
}

export interface Report {
  generatedAt: string;
  range: { from: number; to: number };
  sources: string[];
  totals: {
    cost: number;
    tokens: number;
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    calls: number;
    sessions: number;
    waste: number;
  };
  byDay: Bucket[];
  byProject: Bucket[];
  byModel: Bucket[];
  sessions: {
    id: string;
    project: string;
    prompt: string;
    start: number;
    minutes: number;
    calls: number;
    tokens: number;
    cost: number;
    waste: number;
  }[];
  findings: Finding[];
  wasteByKind: { kind: WasteKind; label: string; cost: number; tokens: number; count: number }[];
  unknownModels: string[];
  demo: boolean;
  redacted: boolean;
}
