import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { analyze } from "../src/analyze.js";
import { parseArgs } from "../src/args.js";
import { writeDemoLogs } from "../src/demo.js";
import { detect } from "../src/detectors.js";
import { renderHtml } from "../src/html.js";
import { buildSession, clipSession, loadSessions, newDedupe } from "../src/parse.js";
import { costOf, normalizeModel, resolveModel } from "../src/pricing.js";
import type { Session } from "../src/types.js";

// ---------- helpers to write fake Claude Code log lines ----------

const T0 = Date.parse("2026-12-01T10:00:00Z");
let n = 0;
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();

function call(sec: number, opts: { tools?: { name: string; input: any }[]; read?: number; write?: number; model?: string } = {}) {
  n++;
  const id = `msg_${n}`;
  const tools = (opts.tools ?? []).map((t, i) => ({ type: "tool_use", id: `toolu_${n}_${i}`, name: t.name, input: t.input }));
  const usage = { input_tokens: 5, output_tokens: 100, cache_read_input_tokens: opts.read ?? 30_000, cache_creation_input_tokens: opts.write ?? 1_000 };
  const line = { type: "assistant", timestamp: at(sec), requestId: `req_${n}`, cwd: "/home/me/app", sessionId: "s1", message: { id, model: opts.model ?? "claude-opus-5-5", content: tools, usage } };
  return { line, ids: tools.map((t) => t.id) };
}

function result(sec: number, toolId: string, chars: number, opts: { error?: boolean; text?: string } = {}) {
  return {
    type: "user",
    timestamp: at(sec),
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: (opts.text ?? "") + "x".repeat(chars), is_error: !!opts.error }] },
  };
}

/** Builds a session where each step is one tool call followed by its result, then some filler calls. */
function sessionOf(steps: { name: string; input: any; chars: number; error?: boolean; text?: string; gap?: number }[], filler = 5): Session {
  const lines: any[] = [{ type: "user", timestamp: at(0), cwd: "/home/me/app", sessionId: "s1", message: { role: "user", content: "fix the bug please" } }];
  let sec = 1;
  for (const s of steps) {
    sec += s.gap ?? 10;
    const c = call(sec, { tools: [{ name: s.name, input: s.input }] });
    lines.push(c.line);
    lines.push(result(sec + 2, c.ids[0], s.chars, { error: s.error, text: s.text }));
  }
  for (let i = 0; i < filler; i++) lines.push(call((sec += 10)).line);
  const sess = buildSession("/tmp/x/s1.jsonl", lines, newDedupe());
  assert.ok(sess);
  return sess;
}

// ---------- pricing ----------

test("normalizes model ids from different sources", () => {
  assert.equal(normalizeModel("claude-opus-4-5-20251101"), "opus-4-5");
  assert.equal(normalizeModel("claude-3-5-haiku-20241022"), "haiku-3-5");
  assert.equal(normalizeModel("claude-sonnet-4-5[1m]"), "sonnet-4-5");
  assert.equal(normalizeModel("us.anthropic.claude-opus-4-1-v1:0"), "opus-4-1");
  assert.equal(normalizeModel("claude-opus-5-5"), "opus-5-5");
});

test("falls back to the family price for unknown models", () => {
  const r = resolveModel("claude-opus-9-9");
  assert.equal(r.exact, false);
  assert.equal(r.key, "opus-5-5");
  assert.equal(resolveModel("gpt-4o").price, null);
});

test("computes cost with cache multipliers", () => {
  // Opus 5.5: $4 in, $20 out, $0.20 cache read, 5m write = 1.25 x input
  const c = costOf("claude-opus-5-5", { input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite5m: 1_000_000, cacheWrite1h: 1_000_000 });
  assert.equal(Math.round(c * 100) / 100, 4 + 20 + 0.2 + 5 + 8);
});

test("uses the long-context tier for Haiku 5.5 over 100k", () => {
  const small = costOf("claude-haiku-5-5", { input: 50_000, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 });
  const big = costOf("claude-haiku-5-5", { input: 200_000, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 });
  assert.ok(Math.abs(small - 0.005) < 1e-9);
  assert.ok(Math.abs(big - 0.1) < 1e-9);
});

// ---------- parsing ----------

test("merges streamed lines of the same request and keeps all tools", () => {
  const usage = { input_tokens: 3, output_tokens: 50, cache_read_input_tokens: 10, cache_creation_input_tokens: 20 };
  const base = { type: "assistant", timestamp: at(1), requestId: "r1", cwd: "/p/demo" };
  const lines = [
    { ...base, message: { id: "m1", model: "claude-sonnet-5-5", content: [{ type: "text", text: "hi" }], usage } },
    { ...base, message: { id: "m1", model: "claude-sonnet-5-5", content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "/a" } }], usage: { ...usage, output_tokens: 120 } } },
    { ...base, requestId: "r2", message: { id: "m2", model: "<synthetic>", content: [], usage } },
  ];
  const s = buildSession("/x/a.jsonl", lines, newDedupe())!;
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].tools.length, 1);
  assert.equal(s.calls[0].usage.output, 120);
  assert.equal(s.project, "demo");
});

test("does not double count history copied into a resumed session", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ts-test-"));
  const a = call(1).line;
  const b = call(20).line;
  writeFileSync(join(dir, "one.jsonl"), [a].map((l) => JSON.stringify(l)).join("\n"));
  writeFileSync(join(dir, "two.jsonl"), [a, b].map((l) => JSON.stringify(l)).join("\n") + "\n{broken json");
  const sessions = await loadSessions([dir]);
  const calls = sessions.reduce((x, s) => x + s.calls.length, 0);
  assert.equal(calls, 2);
});

test("clips sessions to a date range", () => {
  const s = sessionOf([{ name: "Bash", input: { command: "ls" }, chars: 100 }], 3);
  assert.equal(clipSession(s, T0 + 10 * 86_400_000, T0 + 20 * 86_400_000), null);
  assert.ok(clipSession(s, T0 - 1000, T0 + 86_400_000));
});

test("reads the first real prompt and skips command wrappers", () => {
  const s = sessionOf([], 1);
  assert.equal(s.firstPrompt, "fix the bug please");
});

// ---------- detectors ----------

const read = (p: string, chars = 20_000) => ({ name: "Read", input: { file_path: p }, chars });

test("flags re-reads of an unchanged file", () => {
  const s = sessionOf([read("/home/me/app/a.ts"), read("/home/me/app/a.ts"), read("/home/me/app/a.ts")]);
  const f = detect([s]).find((x) => x.kind === "repeated-read");
  assert.ok(f, "expected a repeated-read finding");
  assert.equal(f.count, 2);
  assert.ok(f.cost > 0);
});

test("does not flag reading again after an edit", () => {
  const s = sessionOf([
    read("/home/me/app/a.ts", 3000),
    { name: "Edit", input: { file_path: "/home/me/app/a.ts" }, chars: 100 },
    read("/home/me/app/a.ts", 3000),
  ]);
  assert.equal(detect([s]).filter((x) => x.kind === "repeated-read").length, 0);
});

test("flags a giant tool output", () => {
  const s = sessionOf([{ name: "Bash", input: { command: "cat huge.log" }, chars: 100_000 }]);
  const f = detect([s]).find((x) => x.kind === "giant-output");
  assert.ok(f);
  assert.match(f.detail, /cat huge\.log/);
});

test("flags the same failing command repeated", () => {
  const bad = { name: "Bash", input: { command: "npm test" }, chars: 500, error: true, text: "Error: boom\n" };
  const s = sessionOf([bad, bad, bad]);
  const f = detect([s]).find((x) => x.kind === "retry-loop");
  assert.ok(f);
  assert.equal(f.count, 3);
});

test("flags reads inside node_modules but not `npm run build`", () => {
  const s = sessionOf([
    read("/home/me/app/node_modules/react/index.js", 5000),
    { name: "Bash", input: { command: "npm run build" }, chars: 3000 },
  ]);
  const f = detect([s]).find((x) => x.kind === "noisy-path");
  assert.ok(f);
  assert.equal(f.count, 1);
  assert.match(f.fix, /Read\(\.\/node_modules\/\*\*\)/);
});

test("flags cache rewrites after an idle break", () => {
  const lines = [call(0, { read: 0, write: 40_000 }).line, call(20, { read: 40_000, write: 500 }).line, call(20 + 15 * 60, { read: 0, write: 41_000 }).line];
  const s = buildSession("/x/b.jsonl", lines, newDedupe())!;
  const f = detect([s]).find((x) => x.kind === "cache-expiry");
  assert.ok(f);
  assert.equal(f.count, 1);
  // 41k tokens * (5.00 - 0.20) / 1M
  assert.ok(Math.abs(f.cost - (41_000 * 4.8) / 1e6) < 1e-9);
});

test("a result is counted in at most one waste bucket", () => {
  const big = read("/home/me/app/node_modules/x/huge.js", 80_000);
  const s = sessionOf([big, big, big]);
  const found = detect([s]);
  const tokens = found.reduce((a, f) => a + f.tokens, 0);
  const all = s.events.reduce((a, e) => a + (e.kind === "result" ? e.result.tokens : 0), 0);
  assert.ok(tokens <= all);
});

// ---------- end to end ----------

test("demo data produces a sane report and html", async () => {
  const dir = writeDemoLogs(3);
  assert.ok(existsSync(dir));
  const sessions = await loadSessions([dir]);
  assert.ok(sessions.length > 20);
  const r = analyze(sessions, { from: 0, to: Date.now(), sources: [dir], demo: true });
  assert.ok(r.totals.cost > 0);
  assert.ok(r.totals.waste > 0 && r.totals.waste < r.totals.cost);
  assert.ok(r.findings.length > 0);
  const html = renderHtml(r);
  assert.match(html, /<!DOCTYPE html>/);
  assert.match(html, /Top fixes/);
});

test("redact hides prompts, paths and project names", async () => {
  const dir = writeDemoLogs(5);
  const sessions = await loadSessions([dir]);
  const r = analyze(sessions, { from: 0, to: Date.now(), sources: [dir], redact: true });
  const json = JSON.stringify(r);
  assert.doesNotMatch(json, /storefront-web|etl-pipeline|\/home\/dev/);
  assert.ok(r.sessions.every((s) => s.prompt === ""));
});

test("parses arguments", () => {
  const a = parseArgs(["waste", "--days", "7", "--html", "out.html", "--no-open", "--redact"]);
  assert.equal(a.cmd, "waste");
  assert.equal(a.days, 7);
  assert.equal(a.html, "out.html");
  assert.equal(a.open, false);
  assert.equal(a.redact, true);
  assert.equal(parseArgs(["--html"]).html, true);
});
