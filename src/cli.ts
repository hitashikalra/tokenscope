#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { analyze } from "./analyze.js";
import { writeDemoLogs } from "./demo.js";
import { HELP, fail, parseArgs } from "./args.js";
import { c, renderSessions, renderSummary, renderWaste } from "./format.js";
import { renderHtml } from "./html.js";
import { clipSession, defaultLogDirs, loadSessions } from "./parse.js";

function version(): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    return JSON.parse(readFileSync(join(here, "..", "..", "package.json"), "utf8")).version;
  } catch {
    return "unknown";
  }
}

function openFile(path: string) {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", path] : [path];
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  } catch {
    /* no browser, that's fine */
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.cmd === "help") return void console.log(HELP);
  if (args.cmd === "version") return void console.log(version());
  const dirs = args.demo ? [writeDemoLogs()] : args.dirs.length ? args.dirs : defaultLogDirs();
  if (!dirs.length) {
    fail("no Claude Code logs found in ~/.claude/projects or ~/.config/claude/projects.\nUse --dir <path>, or try --demo.");
  }

  const to = Date.now();
  const from = args.since ? Date.parse(args.since) : args.days > 0 ? to - args.days * 86_400_000 : 0;

  let sessions = await loadSessions(dirs);
  sessions = sessions.flatMap((s) => {
    const clipped = clipSession(s, from, to);
    return clipped ? [clipped] : [];
  });
  if (args.project) sessions = sessions.filter((s) => s.project.toLowerCase().includes(args.project!));

  if (!sessions.length) {
    console.log(c.dim("\n  No Claude Code activity in this range. Try --days 0 for all time.\n"));
    return;
  }

  const report = analyze(sessions, { from, to, sources: dirs, demo: args.demo, redact: args.redact });

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  if (args.html) {
    const file = typeof args.html === "string" ? resolve(args.html) : join(tmpdir(), `tokenscope-${Date.now()}.html`);
    writeFileSync(file, renderHtml(report));
    console.log(`\n  ${c.green("✓")} Report written to ${c.bold(file)}\n`);
    if (args.open) openFile(file);
    return;
  }

  if (args.cmd === "waste") console.log(renderWaste(report));
  else if (args.cmd === "sessions") console.log(renderSessions(report, args.top ?? 20));
  else console.log(renderSummary(report, { top: args.top ?? 5 }));
}

main().catch((e) => {
  console.error(c.red(`tokenscope crashed: ${e?.stack ?? e}`));
  console.error(c.dim("Please open an issue: https://github.com/hitashikalra/tokenscope/issues"));
  process.exit(1);
});
