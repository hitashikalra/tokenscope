import { NOT_SUMMED } from "./analyze.js";
import { fmtK } from "./detectors.js";
import { money } from "./format.js";
import type { Report } from "./types.js";

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

const shortDate = (t: number) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const dayLabel = (k: string) => shortDate(Date.parse(k + "T12:00:00"));

function fixHtml(fix: string): string {
  // show settings JSON as code
  const m = fix.match(/^(.*?)(\{.*\})$/);
  if (m) return `${esc(m[1])}<code>${esc(m[2])}</code>`;
  return esc(fix).replace(/(\/compact|\/clear|\| tail -50|\| grep|--quiet|CLAUDE\.md|@file:120-180|offset\/limit|Esc)/g, "<code>$1</code>");
}

export function renderHtml(r: Report): string {
  const t = r.totals;
  const pct = t.cost > 0 ? Math.round((t.waste / t.cost) * 100) : 0;
  const range = r.byDay.length ? `${dayLabel(r.byDay[0].key)} to ${dayLabel(r.byDay[r.byDay.length - 1].key)}` : "No activity";

  const maxDay = Math.max(0, ...r.byDay.map((d) => d.cost));
  const days = r.byDay
    .map((d) => {
      const h = maxDay > 0 ? Math.max(d.cost > 0 ? 1.5 : 0, (d.cost / maxDay) * 100) : 0;
      const tip = `${dayLabel(d.key)}<br><b>${money(d.cost)}</b><br>${fmtK(d.tokens)} tokens · ${d.sessions} sessions`;
      return `<div class="col" data-tip="${esc(tip)}"><div class="colbar" style="height:${h.toFixed(2)}%"></div></div>`;
    })
    .join("");
  const tickEvery = Math.max(1, Math.ceil(r.byDay.length / 6));
  const dayTicks = r.byDay
    .map((d, i) => `<span>${i % tickEvery === 0 ? esc(dayLabel(d.key)) : ""}</span>`)
    .join("");

  const maxKind = Math.max(0, ...r.wasteByKind.map((k) => k.cost));
  const kinds = r.wasteByKind
    .map((k) => {
      const w = maxKind > 0 ? (k.cost / maxKind) * 100 : 0;
      const note = NOT_SUMMED.includes(k.kind) ? ` <span class="muted">(overlaps, not in total)</span>` : "";
      const tip = `${esc(k.label)}<br><b>${money(k.cost)}</b><br>${fmtK(k.tokens)} tokens · ${k.count} times`;
      return `<div class="hrow" data-tip="${esc(tip)}"><div class="hlabel">${esc(k.label)}${note}</div><div class="htrack"><div class="hbar" style="width:${w.toFixed(2)}%"></div></div><div class="hval">${money(k.cost)}</div></div>`;
    })
    .join("");

  const findings = r.findings
    .slice(0, 12)
    .map(
      (f, i) => `<article class="finding">
  <div class="fhead"><span class="rank">${i + 1}</span><span class="fcost">${money(f.cost)}</span><h3>${esc(f.title)}</h3><span class="tag">${esc(f.project)}</span></div>
  <p class="detail">${esc(f.detail)}</p>
  <p class="fix"><span class="arrow">Fix</span> ${fixHtml(f.fix)}</p>
</article>`,
    )
    .join("\n");

  const rows = (cells: string[][]) => cells.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("");
  const projRows = rows(r.byProject.map((p) => [esc(p.key), money(p.cost), fmtK(p.tokens), String(p.sessions)]));
  const modelRows = rows(r.byModel.map((m) => [esc(m.key), money(m.cost), fmtK(m.tokens), m.calls.toLocaleString()]));
  const sessRows = rows(
    r.sessions.slice(0, 25).map((s) => [
      shortDate(s.start),
      esc(s.project),
      `<span class="prompt">${esc(s.prompt || s.id.slice(0, 8))}</span>`,
      money(s.cost),
      s.waste ? `<span class="wasteval">${money(s.waste)}</span>` : `<span class="muted">-</span>`,
      fmtK(s.tokens),
      `${s.minutes}m`,
    ]),
  );

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>tokenscope report</title>
<style>
:root {
  color-scheme: light;
  --bg: #f7f7f5; --surface: #ffffff; --line: #e6e6e3;
  --text: #191919; --text2: #666666;
  --spend: #257de0; --waste: #f47230; --good: #008a17;
  --code: #f1f0ec;
}
@media (prefers-color-scheme: dark) {
  :root {
    color-scheme: dark;
    --bg: #111111; --surface: #191919; --line: #2c2c2c;
    --text: #efefef; --text2: #9c9c9c;
    --spend: #338ced; --waste: #e76624; --good: #0aac23;
    --code: #262626;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
main { max-width: 1080px; margin: 0 auto; padding: 40px 24px 64px; }
header { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 8px; margin-bottom: 28px; }
h1 { font-size: 22px; margin: 0; letter-spacing: -0.01em; }
h1 span { color: var(--text2); font-weight: 400; }
h2 { font-size: 13px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--text2); margin: 0 0 14px; font-weight: 600; }
.muted { color: var(--text2); }
.badge { font-size: 12px; padding: 2px 8px; border-radius: 99px; background: var(--code); color: var(--text2); margin-left: 8px; }
.tiles { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 28px; }
.tile { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; padding: 16px 18px; }
.tile .k { font-size: 13px; color: var(--text2); }
.tile .v { font-size: 30px; font-weight: 650; letter-spacing: -0.02em; margin-top: 2px; font-variant-numeric: tabular-nums; }
.tile .s { font-size: 13px; color: var(--text2); }
.tile.hero { border-color: var(--waste); }
.panel { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; padding: 20px; margin-bottom: 20px; }
.grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; }
.grid2 .panel { margin-bottom: 0; }
.finding { padding: 14px 0; border-top: 1px solid var(--line); }
.finding:first-of-type { border-top: 0; padding-top: 0; }
.fhead { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.rank { width: 22px; height: 22px; border-radius: 50%; background: var(--code); font-size: 12px; display: inline-grid; place-items: center; color: var(--text2); }
.fcost { font-weight: 650; font-variant-numeric: tabular-nums; min-width: 58px; }
h3 { font-size: 15px; margin: 0; font-weight: 600; }
.tag { font-size: 12px; color: var(--text2); border: 1px solid var(--line); padding: 1px 8px; border-radius: 99px; }
.detail { margin: 6px 0 4px 32px; color: var(--text2); font-size: 14px; word-break: break-word; }
.fix { margin: 0 0 0 32px; font-size: 14px; }
.arrow { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--good); margin-right: 4px; }
code { font: 12.5px ui-monospace, SFMono-Regular, Menlo, monospace; background: var(--code); padding: 1px 5px; border-radius: 4px; word-break: break-word; }
.chart { display: flex; align-items: flex-end; gap: 2px; height: 180px; border-bottom: 1px solid var(--line); }
.col { flex: 1; height: 100%; display: flex; align-items: flex-end; cursor: default; }
.colbar { width: 100%; background: var(--spend); border-radius: 4px 4px 0 0; min-height: 0; }
.col:hover .colbar { opacity: 0.75; }
.ticks { display: flex; gap: 2px; font-size: 11px; color: var(--text2); margin-top: 6px; }
.ticks span { flex: 1; white-space: nowrap; overflow: visible; }
.hrow { display: grid; grid-template-columns: 210px 1fr 70px; align-items: center; gap: 10px; padding: 5px 0; }
.hlabel { font-size: 14px; }
.htrack { height: 14px; }
.hbar { height: 100%; background: var(--waste); border-radius: 0 4px 4px 0; min-width: 2px; }
.hrow:hover .hbar { opacity: 0.75; }
.hval { text-align: right; font-variant-numeric: tabular-nums; font-size: 14px; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th { text-align: left; font-weight: 500; color: var(--text2); font-size: 12px; padding: 6px 8px; border-bottom: 1px solid var(--line); cursor: pointer; user-select: none; white-space: nowrap; }
th:hover { color: var(--text); }
td { padding: 7px 8px; border-bottom: 1px solid var(--line); font-variant-numeric: tabular-nums; vertical-align: top; }
td:not(:first-child):not(.l), th:not(:first-child):not(.l) { text-align: right; }
tr:last-child td { border-bottom: 0; }
.prompt { display: inline-block; max-width: 340px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom; }
.wasteval { color: var(--waste); font-weight: 600; }
.sess td:nth-child(2), .sess td:nth-child(3), .sess th:nth-child(2), .sess th:nth-child(3) { text-align: left; }
#tip { position: fixed; pointer-events: none; background: var(--text); color: var(--bg); font-size: 12.5px; line-height: 1.4; padding: 7px 10px; border-radius: 8px; opacity: 0; transition: opacity .08s; z-index: 10; white-space: nowrap; }
footer { margin-top: 28px; font-size: 13px; color: var(--text2); }
.empty { color: var(--good); }
@media (max-width: 760px) {
  .tiles { grid-template-columns: 1fr 1fr; }
  .grid2 { grid-template-columns: 1fr; }
  .hrow { grid-template-columns: 140px 1fr 60px; }
  .prompt { max-width: 160px; }
}
</style>
</head>
<body>
<main>
<header>
  <h1>tokenscope <span>· ${esc(range)}</span>${r.demo ? '<span class="badge">demo data</span>' : ""}${r.redacted ? '<span class="badge">redacted</span>' : ""}</h1>
  <div class="muted">${t.sessions} sessions · ${t.calls.toLocaleString()} requests</div>
</header>

<section class="tiles">
  <div class="tile"><div class="k">Spent</div><div class="v">${money(t.cost)}</div><div class="s">at API list prices</div></div>
  <div class="tile hero"><div class="k">Avoidable waste</div><div class="v">~${money(t.waste)}</div><div class="s">${pct}% of spend</div></div>
  <div class="tile"><div class="k">Tokens</div><div class="v">${fmtK(t.tokens)}</div><div class="s">${t.tokens ? Math.round((t.cacheRead / t.tokens) * 100) : 0}% cache reads</div></div>
  <div class="tile"><div class="k">Output</div><div class="v">${fmtK(t.output)}</div><div class="s">tokens Claude wrote</div></div>
</section>

<section class="panel">
  <h2>Top fixes</h2>
  ${findings || '<p class="empty">No waste patterns found. Nice and lean.</p>'}
</section>

<div class="grid2">
  <section class="panel">
    <h2>Where the waste comes from</h2>
    ${kinds || '<p class="muted">Nothing to show.</p>'}
  </section>
  <section class="panel">
    <h2>Daily spend</h2>
    <div class="chart" role="img" aria-label="Daily spend bar chart">${days}</div>
    <div class="ticks">${dayTicks}</div>
  </section>
</div>

<div class="grid2" style="margin-top:20px">
  <section class="panel">
    <h2>Projects</h2>
    <table class="sortable"><thead><tr><th>Project</th><th>Cost</th><th>Tokens</th><th>Sessions</th></tr></thead><tbody>${projRows}</tbody></table>
  </section>
  <section class="panel">
    <h2>Models</h2>
    <table class="sortable"><thead><tr><th>Model</th><th>Cost</th><th>Tokens</th><th>Requests</th></tr></thead><tbody>${modelRows}</tbody></table>
  </section>
</div>

<section class="panel" style="margin-top:20px">
  <h2>Most expensive sessions</h2>
  <table class="sortable sess"><thead><tr><th>Date</th><th>Project</th><th>First prompt</th><th>Cost</th><th>Waste</th><th>Tokens</th><th>Time</th></tr></thead><tbody>${sessRows}</tbody></table>
</section>

<footer>
  Costs are estimates at Claude API list prices. On a Pro or Max plan you pay a flat fee, but the same waste uses up your limits faster.
  Waste is the cost of carrying avoidable tool output through later requests, plus cache rewrites after idle breaks.
  ${r.unknownModels.length ? `<br>Unknown models priced by family: ${esc(r.unknownModels.join(", "))}.` : ""}
  <br>Generated ${esc(new Date(r.generatedAt).toLocaleString())} by <a href="https://github.com/hitashikalra/tokenscope">tokenscope</a>. Everything stayed on your machine.
</footer>
</main>
<div id="tip"></div>
<script>
(() => {
  const tip = document.getElementById("tip");
  document.querySelectorAll("[data-tip]").forEach((el) => {
    el.addEventListener("mousemove", (e) => {
      tip.innerHTML = el.getAttribute("data-tip");
      tip.style.opacity = 1;
      const x = Math.min(e.clientX + 14, window.innerWidth - tip.offsetWidth - 8);
      tip.style.left = x + "px";
      tip.style.top = (e.clientY - tip.offsetHeight - 12) + "px";
    });
    el.addEventListener("mouseleave", () => (tip.style.opacity = 0));
  });
  const val = (td) => {
    const s = td.textContent.trim();
    const n = parseFloat(s.replace(/[$,~<]/g, ""));
    if (/^[<~]?\\$|^[\\d.]+[kM]?$|^\\d+m$/.test(s) && !isNaN(n)) {
      const mult = /M$/.test(s) ? 1e6 : /k$/.test(s) ? 1e3 : 1;
      return n * mult;
    }
    const d = Date.parse(s + " " + new Date().getFullYear());
    return isNaN(d) ? s.toLowerCase() : d;
  };
  document.querySelectorAll("table.sortable").forEach((table) => {
    table.querySelectorAll("th").forEach((th, i) => {
      let asc = false;
      th.addEventListener("click", () => {
        const body = table.tBodies[0];
        const rows = [...body.rows];
        asc = !asc;
        rows.sort((a, b) => {
          const x = val(a.cells[i]), y = val(b.cells[i]);
          const cmp = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
          return asc ? cmp : -cmp;
        });
        rows.forEach((r) => body.appendChild(r));
      });
    });
  });
})();
</script>
</body>
</html>`;
}
