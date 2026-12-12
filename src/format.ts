import { NOT_SUMMED } from "./analyze.js";
import { fmtK } from "./detectors.js";
import type { Report } from "./types.js";

const useColor = !process.env.NO_COLOR && (!!process.env.FORCE_COLOR || (process.stdout.isTTY && process.env.TERM !== "dumb"));
const wrapAnsi = (code: string) => (s: string) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
export const c = {
  bold: wrapAnsi("1"),
  dim: wrapAnsi("2"),
  red: wrapAnsi("31"),
  green: wrapAnsi("32"),
  yellow: wrapAnsi("33"),
  blue: wrapAnsi("34"),
  cyan: wrapAnsi("36"),
};

const width = () => Math.min(Math.max(process.stdout.columns || 100, 60), 110);
const visible = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "").length;
const padEnd = (s: string, n: number) => s + " ".repeat(Math.max(0, n - visible(s)));
const padStart = (s: string, n: number) => " ".repeat(Math.max(0, n - visible(s))) + s;

export function money(n: number): string {
  if (n >= 1000) return "$" + Math.round(n).toLocaleString("en-US");
  if (n >= 0.01) return "$" + n.toFixed(2);
  return n > 0 ? "<$0.01" : "$0";
}

function bar(value: number, max: number, cols: number): string {
  if (max <= 0) return "";
  const full = (value / max) * cols;
  const blocks = ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉"];
  const whole = Math.floor(full);
  const part = blocks[Math.round((full - whole) * 7)] ?? "";
  return "█".repeat(whole) + part;
}

function wrap(text: string, w: number, indent: string): string {
  const words = text.split(" ");
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    if ((line + " " + word).trim().length > w - indent.length) {
      lines.push(line.trim());
      line = word;
    } else line += " " + word;
  }
  if (line.trim()) lines.push(line.trim());
  return lines.map((l) => indent + l).join("\n");
}

function table(headers: string[], rows: string[][], align: ("l" | "r")[]): string {
  const widths = headers.map((h, i) => Math.max(visible(h), ...rows.map((r) => visible(r[i] ?? ""))));
  const fmt = (r: string[]) =>
    "  " + r.map((cell, i) => (align[i] === "r" ? padStart(cell, widths[i]) : padEnd(cell, widths[i]))).join("   ");
  return [c.dim(fmt(headers)), ...rows.map(fmt)].join("\n");
}

const heading = (s: string) => "\n" + c.bold(s.toUpperCase());

function rangeLabel(r: Report): string {
  const d = (t: number) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  if (!r.byDay.length) return "no activity";
  return `${d(Date.parse(r.byDay[0].key + "T12:00:00"))} to ${d(Date.parse(r.byDay[r.byDay.length - 1].key + "T12:00:00"))}`;
}

export function renderSummary(r: Report, opts: { top: number }): string {
  const out: string[] = [];
  const t = r.totals;
  out.push("");
  out.push(
    `  ${c.bold(c.cyan("tokenscope"))}  ${c.dim("·")}  ${rangeLabel(r)}  ${c.dim("·")}  ${t.sessions} sessions${r.demo ? c.yellow("  (demo data)") : ""}`,
  );
  out.push("");
  const pct = t.cost > 0 ? Math.round((t.waste / t.cost) * 100) : 0;
  out.push(`  ${padEnd("Spent", 12)}${c.bold(money(t.cost))}  ${c.dim(`${fmtK(t.tokens)} tokens in ${t.calls.toLocaleString()} requests`)}`);
  out.push(
    `  ${padEnd("Wasted", 12)}${c.bold(c.red("~" + money(t.waste)))}  ${c.dim(`about ${pct}% of spend went to avoidable context`)}`,
  );
  const cacheShare = t.tokens ? Math.round((t.cacheRead / t.tokens) * 100) : 0;
  out.push(`  ${padEnd("Cache hits", 12)}${cacheShare}%${c.dim(" of tokens were cheap cache reads")}`);

  if (r.wasteByKind.length) {
    out.push(heading("Where the waste comes from"));
    const max = Math.max(...r.wasteByKind.map((k) => k.cost));
    const labelW = Math.max(...r.wasteByKind.map((k) => k.label.length)) + 2;
    for (const k of r.wasteByKind) {
      const note = NOT_SUMMED.includes(k.kind) ? c.dim(" overlaps, not in total") : "";
      out.push(`  ${padEnd(k.label, labelW)}${padEnd(c.red(bar(k.cost, max, 24)), 26)}${padStart(money(k.cost), 8)}  ${c.dim(`${k.count}x`)}${note}`);
    }
  } else {
    out.push(heading("Where the waste comes from"));
    out.push(c.green("  Nothing obvious. Nice and lean."));
  }

  if (r.findings.length) {
    out.push(heading(`Top fixes`));
    r.findings.slice(0, opts.top).forEach((f, i) => {
      out.push("");
      out.push(`  ${c.bold(`${i + 1}.`)} ${c.red(padEnd(money(f.cost), 7))} ${c.bold(f.title)}  ${c.dim(f.project)}`);
      out.push(c.dim(wrap(f.detail, width(), "           ")));
      out.push(c.green(wrap("→ " + f.fix, width(), "           ")));
    });
    if (r.findings.length > opts.top) out.push(c.dim(`\n  ${r.findings.length - opts.top} more. Run \`tokenscope waste\` to see all.`));
  }

  if (r.byDay.length > 1) {
    out.push(heading("Daily spend"));
    const days = r.byDay.slice(-30);
    const max = Math.max(...days.map((d) => d.cost));
    const ticks = " ▁▂▃▄▅▆▇█";
    const spark = days.map((d) => (d.cost <= 0 ? c.dim("·") : ticks[Math.max(1, Math.round((d.cost / max) * 8))])).join("");
    out.push(`  ${c.cyan(spark)}  ${c.dim(`peak ${money(max)}/day`)}`);
  }

  if (r.byProject.length) {
    out.push(heading("Projects"));
    out.push(
      table(
        ["project", "cost", "tokens", "sessions"],
        r.byProject.slice(0, 8).map((p) => [p.key, money(p.cost), fmtK(p.tokens), String(p.sessions)]),
        ["l", "r", "r", "r"],
      ),
    );
  }

  if (r.byModel.length) {
    out.push(heading("Models"));
    out.push(
      table(
        ["model", "cost", "tokens", "requests"],
        r.byModel.map((m) => [m.key, money(m.cost), fmtK(m.tokens), m.calls.toLocaleString()]),
        ["l", "r", "r", "r"],
      ),
    );
  }

  out.push("");
  out.push(c.dim("  Costs are estimates at API list prices. On a Pro or Max plan you pay a flat fee,"));
  out.push(c.dim("  but the same waste eats into your usage limits."));
  if (r.unknownModels.length) out.push(c.dim(`  Unknown models priced by family: ${r.unknownModels.join(", ")}`));
  out.push(c.dim("  Full report: tokenscope --html"));
  out.push("");
  return out.join("\n");
}

export function renderWaste(r: Report): string {
  if (!r.findings.length) return c.green("\n  No waste found in this range.\n");
  const out: string[] = [""];
  r.findings.forEach((f, i) => {
    out.push(`  ${c.bold(`${i + 1}.`)} ${c.red(padEnd(money(f.cost), 7))} ${c.bold(f.title)}  ${c.dim(f.project)}${f.sessionId ? c.dim("  " + f.sessionId.slice(0, 8)) : ""}`);
    out.push(c.dim(wrap(f.detail, width(), "           ")));
    out.push(c.green(wrap("→ " + f.fix, width(), "           ")));
    out.push("");
  });
  return out.join("\n");
}

export function renderSessions(r: Report, top: number): string {
  const rows = r.sessions.slice(0, top).map((s) => [
    new Date(s.start).toLocaleDateString("en-US", { month: "short", day: "numeric" }),
    s.project,
    money(s.cost),
    s.waste ? c.red(money(s.waste)) : c.dim("-"),
    fmtK(s.tokens),
    `${s.minutes}m`,
    (s.prompt || s.id.slice(0, 8)).slice(0, 44),
  ]);
  return "\n" + table(["date", "project", "cost", "waste", "tokens", "time", "first prompt"], rows, ["l", "l", "r", "r", "r", "r", "l"]) + "\n";
}
