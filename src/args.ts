import { resolve } from "node:path";
import { c } from "./format.js";

export const HELP = `
${c.bold("tokenscope")}  find out where your Claude Code tokens are wasted

${c.bold("Usage")}
  npx tokenscope [command] [options]

${c.bold("Commands")}
  (none)          summary: spend, waste, top fixes
  waste           every waste finding with its fix
  sessions        most expensive sessions

${c.bold("Options")}
  --days <n>      look back n days (default 30, 0 = all time)
  --since <date>  start date, YYYY-MM-DD
  --project <s>   only projects whose name contains s
  --dir <path>    read logs from this folder (repeatable)
  --top <n>       how many items to list (default 5, sessions 20)
  --html [file]   write an HTML report and open it
  --no-open       with --html, do not open the browser
  --json          print the raw report as JSON
  --redact        hide prompts, paths and project names (for sharing)
  --demo          run on generated sample data
  -v, --version
  -h, --help

Reads ~/.claude/projects and ~/.config/claude/projects (or $CLAUDE_CONFIG_DIR).
Nothing leaves your machine.
`;

export interface Args {
  cmd: string;
  days: number;
  since?: string;
  project?: string;
  dirs: string[];
  top?: number;
  html?: string | true;
  open: boolean;
  json: boolean;
  redact: boolean;
  demo: boolean;
}

export function parseArgs(argv: string[]): Args {
  const a: Args = { cmd: "summary", days: 30, dirs: [], open: true, json: false, redact: false, demo: false };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) fail(`${x} needs a value`);
      return v;
    };
    switch (x) {
      case "waste":
      case "sessions":
      case "summary":
        a.cmd = x;
        break;
      case "--days":
        a.days = Number(next());
        if (!Number.isFinite(a.days) || a.days < 0) fail("--days must be a number");
        break;
      case "--since":
        a.since = next();
        if (Number.isNaN(Date.parse(a.since))) fail("--since must look like 2026-11-01");
        break;
      case "--project":
        a.project = next().toLowerCase();
        break;
      case "--dir":
        a.dirs.push(resolve(next()));
        break;
      case "--top":
        a.top = Math.max(1, Number(next()) || 5);
        break;
      case "--html": {
        const v = argv[i + 1];
        if (v && !v.startsWith("-") && v.endsWith(".html")) {
          a.html = v;
          i++;
        } else a.html = true;
        break;
      }
      case "--no-open":
        a.open = false;
        break;
      case "--json":
        a.json = true;
        break;
      case "--redact":
        a.redact = true;
        break;
      case "--demo":
        a.demo = true;
        break;
      case "-v":
      case "--version":
        a.cmd = "version";
        break;
      case "-h":
      case "--help":
        a.cmd = "help";
        break;
      default:
        fail(`unknown option ${x}. Try --help`);
    }
  }
  return a;
}

export function fail(msg: string): never {
  console.error(c.red(`tokenscope: ${msg}`));
  process.exit(1);
}

