import type { Usage } from "./types.js";

/**
 * USD per million tokens, from https://platform.claude.com/docs/en/about-claude/pricing
 * Prices change. PRs that update this table are very welcome.
 *
 * cacheRead is the cache hit price. 5m writes are 1.25x input, 1h writes are 2x input.
 */
export interface Price {
  input: number;
  output: number;
  cacheRead: number;
  /** Optional higher tier applied when the whole prompt is over `long.above` tokens */
  long?: { above: number; input: number; output: number; cacheRead: number };
}

export const PRICES: Record<string, Price> = {
  "fable-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "mythos-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "fable-5-1": { input: 10, output: 50, cacheRead: 0.25 },
  "mythos-5-1": { input: 10, output: 50, cacheRead: 0.25 },
  "fable-5": { input: 10, output: 50, cacheRead: 1 },
  "mythos-5": { input: 10, output: 50, cacheRead: 1 },
  "opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "opus-5": { input: 5, output: 25, cacheRead: 0.5 },
  "opus-4-8": { input: 5, output: 25, cacheRead: 0.5 },
  "opus-4-7": { input: 5, output: 25, cacheRead: 0.5 },
  "opus-4-6": { input: 5, output: 25, cacheRead: 0.5 },
  "opus-4-5": { input: 5, output: 25, cacheRead: 0.5 },
  "opus-4-1": { input: 15, output: 75, cacheRead: 1.5 },
  "opus-4": { input: 15, output: 75, cacheRead: 1.5 },
  "opus-3": { input: 15, output: 75, cacheRead: 1.5 },
  "sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "sonnet-5": { input: 2, output: 10, cacheRead: 0.2 },
  "sonnet-4-6": { input: 3, output: 15, cacheRead: 0.3 },
  "sonnet-4-5": { input: 3, output: 15, cacheRead: 0.3 },
  "sonnet-4": { input: 3, output: 15, cacheRead: 0.3 },
  "sonnet-3-7": { input: 3, output: 15, cacheRead: 0.3 },
  "sonnet-3-5": { input: 3, output: 15, cacheRead: 0.3 },
  "haiku-5-5": {
    input: 0.1,
    output: 0.5,
    cacheRead: 0.01,
    long: { above: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05 },
  },
  "haiku-4-5": { input: 1, output: 5, cacheRead: 0.1 },
  "haiku-3-5": { input: 0.8, output: 4, cacheRead: 0.08 },
  "haiku-3": { input: 0.25, output: 1.25, cacheRead: 0.03 },
};

/** Used when a model id is new to us: best guess from the family. */
const FAMILY_FALLBACK: Record<string, string> = {
  fable: "fable-5-2",
  mythos: "mythos-5-2",
  opus: "opus-5-5",
  sonnet: "sonnet-5-5",
  haiku: "haiku-5-5",
};

export interface Resolved {
  key: string | null;
  price: Price | null;
  exact: boolean;
}

const cache = new Map<string, Resolved>();

/**
 * Turns ids like "claude-opus-4-5-20251101", "claude-3-5-haiku-20241022",
 * "claude-sonnet-4-5[1m]" or "us.anthropic.claude-opus-4-1-v1:0" into a price key.
 */
export function normalizeModel(model: string): string {
  let m = model.toLowerCase().trim();
  m = m.replace(/\[.*?\]/g, "");
  m = m.replace(/^.*?claude-/, "");
  m = m.replace(/-v\d+(:\d+)?$/, "");
  m = m.replace(/@.*$/, "");
  m = m.replace(/-\d{8}$/, "");
  m = m.replace(/-latest$/, "");
  // old style: 3-5-haiku -> haiku-3-5
  const old = m.match(/^(\d(?:-\d)?)-(opus|sonnet|haiku)$/);
  if (old) m = `${old[2]}-${old[1]}`;
  return m;
}

export function resolveModel(model: string): Resolved {
  const hit = cache.get(model);
  if (hit) return hit;
  let res: Resolved = { key: null, price: null, exact: false };
  const norm = normalizeModel(model);
  if (PRICES[norm]) {
    res = { key: norm, price: PRICES[norm], exact: true };
  } else {
    // longest known prefix, e.g. "opus-4-5-something" -> "opus-4-5"
    const keys = Object.keys(PRICES).sort((a, b) => b.length - a.length);
    const pre = keys.find((k) => norm.startsWith(k + "-"));
    if (pre) res = { key: pre, price: PRICES[pre], exact: true };
    else {
      const fam = Object.keys(FAMILY_FALLBACK).find((f) => norm.includes(f));
      if (fam) res = { key: FAMILY_FALLBACK[fam], price: PRICES[FAMILY_FALLBACK[fam]], exact: false };
    }
  }
  cache.set(model, res);
  return res;
}

function tierFor(price: Price, promptTokens: number) {
  if (price.long && promptTokens > price.long.above) return price.long;
  return price;
}

/** Dollar cost of one request. */
export function costOf(model: string, u: Usage): number {
  const { price } = resolveModel(model);
  if (!price) return 0;
  const prompt = u.input + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h;
  const p = tierFor(price, prompt);
  return (
    (u.input * p.input +
      u.output * p.output +
      u.cacheRead * p.cacheRead +
      u.cacheWrite5m * p.input * 1.25 +
      u.cacheWrite1h * p.input * 2) /
    1_000_000
  );
}

/** Price per token for reading from cache, and for writing to the 5m cache. */
export function cachePrices(model: string): { read: number; write: number } {
  const { price } = resolveModel(model);
  if (!price) return { read: 0, write: 0 };
  return { read: price.cacheRead / 1_000_000, write: (price.input * 1.25) / 1_000_000 };
}
