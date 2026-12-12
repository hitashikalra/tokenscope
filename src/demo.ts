import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Writes realistic fake Claude Code logs so people can try tokenscope
 * (and so the screenshots in the README are reproducible).
 */
export function writeDemoLogs(seed = 7): string {
  let s = seed >>> 0;
  const rand = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T,>(a: T[]): T => a[Math.floor(rand() * a.length)];
  const int = (a: number, b: number) => Math.floor(a + rand() * (b - a + 1));
  let idn = 0;
  const uid = () => {
    idn++;
    const h = (n: number) => Math.floor(rand() * 16 ** n).toString(16).padStart(n, "0");
    return `${h(8)}-${h(4)}-4${h(3)}-a${h(3)}-${h(8)}${String(idn % 10000).padStart(4, "0")}`;
  };

  const root = mkdtempSync(join(tmpdir(), "tokenscope-demo-"));
  const projects = [
    { name: "storefront-web", files: ["src/app/page.tsx", "src/components/Cart.tsx", "src/lib/api.ts", "src/app/checkout/page.tsx", "package.json"], test: "npm test", noisy: ["node_modules/next/dist/server/base-server.js", "package-lock.json", ".next/server/app/page.js"] },
    { name: "etl-pipeline", files: ["pipeline/extract.py", "pipeline/transform.py", "pipeline/load.py", "tests/test_transform.py", "pyproject.toml"], test: "pytest -x", noisy: [".venv/lib/python3.12/site-packages/pandas/core/frame.py", "poetry.lock"] },
    { name: "portfolio-site", files: ["index.html", "styles.css", "script.js", "README.md"], test: "npx prettier --check .", noisy: ["node_modules/.package-lock.json"] },
  ];
  const prompts: Record<string, string[]> = {
    "storefront-web": ["fix the failing checkout test", "refactor the cart component to use hooks", "clean up the api client and add types", "the build is broken after upgrading next, help", "add a promo code field to checkout"],
    "etl-pipeline": ["add retry logic to the extract step", "why is the transform step so slow on large files", "write tests for load.py", "migrate config to pyproject", "dedupe rows before loading"],
    "portfolio-site": ["add dark mode to the site", "add a projects section with cards", "make the nav work on mobile"],
  };

  const DAY = 86_400_000;
  const now = Date.now();
  const sessions = 46;
  for (let n = 0; n < sessions; n++) {
    const proj = n % 5 === 4 ? projects[2] : pick(projects.slice(0, 2));
    const dir = join(root, "projects", "-home-dev-code-" + proj.name);
    mkdirSync(dir, { recursive: true });
    const sessionId = uid();
    const cwd = `/home/dev/code/${proj.name}`;
    const daysAgo = Math.floor((1 - Math.sqrt(rand())) * 29);
    let time = now - daysAgo * DAY - int(1, 10) * 3_600_000 - int(0, 59) * 60_000;
    if (time > now - 600_000) time = now - 3 * 3_600_000;
    const model = rand() < 0.75 ? "claude-opus-5-5" : "claude-sonnet-5-5";
    const lines: string[] = [];
    let parent: string | null = null;
    const push = (o: Record<string, unknown>) => {
      const uuid = uid();
      lines.push(JSON.stringify({ parentUuid: parent, isSidechain: false, userType: "external", cwd, sessionId, version: "2.1.0", gitBranch: "main", uuid, timestamp: new Date(time).toISOString(), ...o }));
      parent = uuid;
    };

    push({ type: "user", message: { role: "user", content: pick(prompts[proj.name]) } });
    let ctx = 21_000 + int(0, 4000);
    let cached = 0;
    let lastCall = 0;
    const turns = int(8, 46);
    const heavy = rand() < 0.25;
    const loopy = rand() < 0.25;
    const idle = rand() < 0.45;

    for (let i = 0; i < turns; i++) {
      // the assistant request
      const gap = lastCall ? time - lastCall : 0;
      const expired = gap > 5 * 60_000;
      const read = expired ? 0 : cached;
      const write = ctx - read;
      const output = int(80, 900);
      const msgId = "msg_" + uid().replace(/-/g, "").slice(0, 24);
      const req = "req_" + uid().replace(/-/g, "").slice(0, 24);

      // choose a tool
      let tool: { name: string; input: Record<string, unknown> };
      let resultChars = int(300, 4000);
      let isError = false;
      let text = "ok";
      const r = rand();
      if (loopy && i >= 3 && i <= 7) {
        tool = { name: "Bash", input: { command: proj.test } };
        resultChars = int(3000, 9000);
        isError = true;
        text = "FAILED tests/checkout.test.ts > applies discount\nError: expected 90 but received 100";
      } else if (heavy && i % 7 === 2) {
        tool = { name: "Bash", input: { command: pick(["npm run build", "pytest -v", "cat logs/app.log", "git log -p"]) } };
        resultChars = int(40_000, 140_000);
      } else if (r < 0.42) {
        tool = { name: "Read", input: { file_path: `${cwd}/${pick(proj.files.slice(0, rand() < 0.4 ? 2 : proj.files.length))}` } };
        resultChars = int(6000, 26_000);
      } else if (r < 0.5) {
        tool = { name: "Read", input: { file_path: `${cwd}/${pick(proj.noisy)}` } };
        resultChars = int(12_000, 60_000);
      } else if (r < 0.68) {
        tool = { name: "Edit", input: { file_path: `${cwd}/${pick(proj.files)}`, old_string: "a", new_string: "b" } };
        resultChars = int(200, 900);
      } else if (r < 0.8) {
        tool = { name: "Grep", input: { pattern: pick(["TODO", "fetch(", "def ", "useState"]), path: cwd } };
        resultChars = int(800, 6000);
      } else {
        tool = { name: "Bash", input: { command: pick(["git status", "ls -la", proj.test, "git diff"]) } };
        resultChars = int(400, 5000);
      }
      const toolId = "toolu_" + uid().replace(/-/g, "").slice(0, 24);
      const usage = { input_tokens: int(3, 12), cache_creation_input_tokens: write, cache_read_input_tokens: read, output_tokens: output };
      // Claude Code writes one line per content block, both carrying the same usage
      push({ type: "assistant", requestId: req, message: { id: msgId, type: "message", role: "assistant", model, content: [{ type: "text", text: "Let me look." }], usage } });
      push({ type: "assistant", requestId: req, message: { id: msgId, type: "message", role: "assistant", model, content: [{ type: "tool_use", id: toolId, name: tool.name, input: tool.input }], usage } });
      lastCall = time;
      cached = ctx;
      ctx += output;

      time += int(4, 40) * 1000;
      const body = (text + "\n").padEnd(resultChars, "x");
      push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: body, is_error: isError }] } });
      ctx += Math.ceil(resultChars / 3.5);

      // sometimes a subagent on haiku
      if (rand() < 0.06) {
        lines.push(JSON.stringify({ isSidechain: true, cwd, sessionId, type: "assistant", timestamp: new Date(time).toISOString(), requestId: "req_" + uid(), uuid: uid(), message: { id: "msg_" + uid(), model: "claude-haiku-5-5", role: "assistant", content: [], usage: { input_tokens: int(2000, 9000), cache_creation_input_tokens: 12_000, cache_read_input_tokens: int(0, 40_000), output_tokens: int(300, 1500) } } }));
      }

      // user steps away
      if (idle && rand() < 0.04) time += int(8, 95) * 60_000;
      time += int(5, 50) * 1000;

      // compaction
      if (ctx > 170_000 && rand() < 0.5) {
        push({ type: "system", subtype: "compact_boundary", content: "Conversation compacted" });
        ctx = 28_000;
        cached = 0;
      }
    }
    writeFileSync(join(dir, `${sessionId}.jsonl`), lines.join("\n") + "\n");
  }
  return join(root, "projects");
}
