# Contributing

Thanks for helping out. The codebase is small on purpose.

## Layout

```
src/
  cli.ts        entry point
  args.ts       argument parsing and help text
  parse.ts      reads Claude Code .jsonl logs into sessions (dedupes streamed lines and resumed history)
  pricing.ts    per-model prices and cost math
  detectors.ts  the waste patterns
  analyze.ts    rolls sessions and findings into a report
  format.ts     terminal output
  html.ts       the HTML report
  demo.ts       generates fake logs for --demo and tests
test/
  core.test.ts
```

## Adding a waste pattern

Every detector lives in `detect()` in `src/detectors.ts`. A detector looks at one session at a time and pushes a `Finding` with:

- `tokens` and `cost`: what the pattern cost
- `title`, `detail`: what happened, in plain words
- `fix`: one concrete thing the user can do

Two rules:

1. **Use `carryCost()` for tool output.** A tool result isn't paid for once. It's written to the cache, then read on every later request until compaction. `itemsFor()` already works this out per result.
2. **Call `claim()` before counting a result.** It makes sure one result only lands in one bucket, so totals don't double count.

Add a test in `test/core.test.ts` that builds a tiny session with `sessionOf()` and checks your finding shows up, and one that checks it doesn't fire on a normal session.

## Running

```bash
npm install
npm test          # build + tests
npm run demo      # summary on generated data
node dist/src/cli.js --demo --html
```

No runtime dependencies, please. Node built-ins only.
