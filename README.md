# tokenscope

**Find out where your Claude Code tokens are being wasted, and how to stop it.**

```bash
npx tokenscope
```

No install, no account, no config. It reads the session logs Claude Code already keeps on your machine and tells you which habits are burning tokens, with a concrete fix for each one.

![tokenscope in the terminal](docs/terminal.png)

## Why

Tools like [ccusage](https://github.com/ryoppippi/ccusage) are great at telling you *how much* you spent. I kept looking at that number and wondering *why*. Was it one giant build log? Claude re-reading the same file 9 times? Coming back from lunch to a cold cache?

tokenscope answers the why. It replays your sessions, finds the patterns that cost you, puts a dollar value on each, and tells you what to change.

## What it catches

| Pattern | What's happening | Typical fix |
| --- | --- | --- |
| **Cache expired after breaks** | The prompt cache lasts 5 minutes. Come back after a coffee and the next message re-writes your whole context at full price. | `/compact` before a break, or `/clear` and restart |
| **Re-reading unchanged files** | Claude reads the same file again even though nothing changed. Every copy stays in context. | Key facts in `CLAUDE.md`, or point at line ranges |
| **Oversized tool output** | One `npm run build` or `cat app.log` dumps 30k tokens, and you pay to carry it through every later request. | `\| tail -50`, `\| grep`, `--quiet` |
| **Generated / vendored files** | Reads from `node_modules`, `.next`, `.venv`, lock files. | Deny rules in `.claude/settings.json` (tokenscope writes them for you) |
| **Retry loops** | The same failing command, run again and again. | Stop it after the second failure and steer |
| **Bloated context** | Long stretches of requests with 150k+ tokens of context. | `/clear` between tasks, `/compact` around 100k |

## Usage

```bash
npx tokenscope                 # summary: spend, waste, top fixes
npx tokenscope waste           # every finding with its fix
npx tokenscope sessions        # most expensive sessions
npx tokenscope --html          # full report in your browser
npx tokenscope --demo          # try it on sample data
```

Options:

```
--days <n>      look back n days (default 30, 0 = all time)
--since <date>  start date, YYYY-MM-DD
--project <s>   only projects whose name contains s
--dir <path>    read logs from a specific folder (repeatable)
--top <n>       how many items to list
--html [file]   write an HTML report and open it
--no-open       with --html, don't open the browser
--json          raw report as JSON, for your own scripts
--redact        hide prompts, paths and project names, for sharing screenshots
```

## The HTML report

`npx tokenscope --html` writes a single self-contained page: top fixes, waste breakdown, daily spend, projects, models and your most expensive sessions. Light and dark mode, sortable tables, nothing loaded from the internet.

![tokenscope HTML report](docs/report-light.png)

## How waste is estimated

Claude Code logs the exact token usage of every request, plus every tool call and its output. tokenscope:

1. **Dedupes** the logs. Claude Code writes one line per content block, and resumed sessions copy old history into new files, so naive counting double counts.
2. **Prices** each request with the real per-model rates, including 5 minute and 1 hour cache writes, cache reads, and the long-context tier where it applies. Prices live in [`src/pricing.ts`](src/pricing.ts).
3. **Replays** each session in order. When a tool result is avoidable, its cost is what it really cost you: written to the cache once, then read by every later request until the session is compacted or ends.
4. **Counts each tool result once.** If a giant read is also a re-read of a `node_modules` file, it lands in one bucket, not three.

Bloated context overlaps with the other patterns, so it's shown but not added to the total. Token counts for tool output are estimated from character length, so treat the numbers as "close enough to rank", not an invoice.

## "I'm on a Pro / Max plan, does this matter?"

Yes. You don't pay per token, but your usage limits are measured in tokens. Waste is why you hit the limit at 3pm instead of never. The dollar figures are just a convenient way to compare patterns.

## Privacy

Everything runs locally. tokenscope reads files in `~/.claude/projects` (or `~/.config/claude/projects`, or `$CLAUDE_CONFIG_DIR`) and makes zero network requests. It has zero runtime dependencies, so there's nothing hiding in a dependency tree either.

Want to share your results? `--redact` replaces project names with `project-1`, `project-2`, hides prompts and strips file paths.

## Roadmap

- [ ] Cursor and Codex CLI logs
- [ ] `tokenscope watch` for live warnings while you work
- [ ] Per-tool breakdown (which tools produce the most context)
- [ ] Suggested `CLAUDE.md` snippets generated from your most re-read files

Ideas and PRs welcome, especially for new waste patterns.

## Contributing

```bash
git clone https://github.com/hitashikalra/tokenscope
cd tokenscope
npm install
npm test
npm run demo
```

Model prices change. If you spot one that's out of date, a one-line PR to `src/pricing.ts` is the most useful contribution there is.

See [CONTRIBUTING.md](CONTRIBUTING.md) for how detectors work.

## License

MIT
