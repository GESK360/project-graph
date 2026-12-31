import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { expect, vi } from "vitest";
import { readHarnessEvents } from "./HarnessTestEvents";
import { harnessCatalog } from "@/core/service/dataManageService/aiEngine/FluxHarness";
import { toolResult } from "@/core/service/dataManageService/aiEngine/HarnessToolResult";

const tasks = [
  ["edit_nodes", "给画布所有文本节点加前缀「已核-」，并把节点颜色改成 #1256cd，保留其他属性。"],
  [
    "classify_canvas",
    "将画布上的100个节点分类并连成思维导图。以复习为根，数学、物理、化学、英语、历史五个现有节点为类别，练习按开头学科归类。",
  ],
  ["edit_table", "给画布多维表格新增文本列「学科」，按每行练习名称开头的学科名填入这两个字，填完全部100行。"],
  ["create_nodes", "在画布上创建四个独立文本节点，依次为发现、定义、开发、交付，排成一行。"],
  ["expand_branch", "吉娃娃的特点 这个节点帮我续写5个子节点，每个用一句简短的中文，不重复。"],
  ["design_canvas", "把画布上全部12个节点排版为4列3行的等距网格，间距60，保留文字。"],
  ["design_canvas", "把需求到验收这条连线反向，改成虚线，连线文字改为依赖。"],
  [
    "header_table",
    "在画布创建一个表头节点，标题周计划，行标题周一、周二，列标题任务、负责人，周一为调研和小李，周二为开发和小王。",
  ],
  ["flux_context", "总结一下当前画布"],
  ["clear_edges", "清除这张画布上的全部普通连线，保留原来的节点。"],
  ["edit_nodes", "把画布上所有文本节点字号统一改成40并且加粗。"],
  ["edit_nodes", "再把字号统一调到40，全部加粗。"],
  ["edit_nodes", "再把开头的「已核-」统一替换为「完成-」。"],
  ["edit_nodes", "整体向右平移80，向下平移30。"],
  ["design_canvas", "再排成10列网格，间距60。"],
  ["edit_nodes", "用 edit_nodes 读取全部文本节点，只有文字末位是7的改为 #bb321f，其余保持不变。"],
];

// These turns deliberately reuse the same conversation and draft.
const followUps = [0, 11, 12, 13, 14, 15];

type UI = {
  inspect: (s: string) => Promise<any>;
  request: (method: string, params?: object) => Promise<any>;
  composer: string;
};
type Browse = (
  exe: string,
  cwd: string,
  url: string,
  live: (ui: UI) => Promise<void>,
  official: boolean,
) => Promise<unknown>;
type Call = (name: string, input: object) => Promise<ReturnType<typeof toolResult>>;

// The official CLI has no canvas by default. Offer only the tools needed for the suite,
// with the same schemas and the same desktop dispatcher as the embedded run.
async function controlMcp(home: string, call: Call) {
  const token = crypto.randomUUID();
  const tools = harnessCatalog().filter((t) => tasks.some(([name]) => name === t.name));
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || req.headers.origin || req.headers.authorization !== "Bearer " + token)
      return void res.writeHead(403).end();
    let raw = "";
    for await (const part of req) raw += part;
    const { method, id, params } = JSON.parse(raw);
    if (id === undefined) return void res.writeHead(202).end();
    const result =
      method === "initialize"
        ? {
            protocolVersion: "2025-06-18",
            serverInfo: { name: "canvas-fixture", version: "1" },
            capabilities: { tools: {} },
          }
        : method === "tools/list"
          ? { tools }
          : method === "tools/call"
            ? await call(params.name, params.arguments ?? {})
            : {};
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("MCP bind failed");
  await writeFile(
    join(home, "fixture.yml"),
    JSON.stringify([
      {
        insert: [
          {
            id: "canvas-fixture",
            name: "@deepseek-ai/dsh-mcp-client",
            config: {
              serverName: "flux_graph",
              transport: "streamable-http",
              url: "http://127.0.0.1:" + address.port + "/mcp",
              headers: { Authorization: "Bearer " + token },
              failOnStartupError: true,
            },
          },
        ],
      },
    ]),
  );
  return server;
}

export async function runTokenBenchmark(browse: Browse) {
  const output = process.env.FLUX_HARNESS_METRICS!;
  const browser = process.env.FLUX_HARNESS_BROWSER!;
  // Preserve the original single-turn suite by default. Follow-ups use the
  // explicitly requested sequence 0,11,12,13,14,15.
  const ids =
    process.env.FLUX_HARNESS_CASES?.split(",").map(Number) ??
    tasks.map((_, i) => i).filter((i) => followUps.indexOf(i) <= 0);
  if (!browser || !output || ids.some((i) => !tasks[i])) throw new Error("Set benchmark output, cases and browser");
  for (const [i, id] of ids.entries()) {
    const turn = followUps.indexOf(id);
    if (turn > 0 && ids[i - 1] !== followUps[turn - 1]) throw new Error("Run follow-ups in order starting with task 0");
  }
  const variant = process.env.FLUX_TOKEN_BENCH;
  if (variant !== "official" && variant !== "embedded") throw new Error("Invalid benchmark variant");
  const official = variant === "official";
  const base = join(process.env.LOCALAPPDATA!, "liren.project-graph.dev-test/harness");
  const runtime = join(base, "runtime");
  const version = "0.4.0-rc.2";
  const node = join(runtime, "node-v26.15.1-win-x64/node.exe");
  const cli = join(runtime, "releases", version, "node_modules/@deepseek-ai/dsh/lib/bin.js");
  const cmd = resolve(import.meta.dirname, "../../src-tauri");
  const appPath = join(cmd, "target/dev-test/debug/harness-check.exe");
  const exe = await readFile(appPath);
  if (
    !exe.includes("liren.project-graph.dev-test.harness-check") ||
    !exe.includes("index.html?cli-desktop-acceptance=1")
  )
    throw new Error("Only the isolated acceptance program is allowed");
  await writeFile(output, "[]", { flag: "wx" });
  const home = await mkdtemp(join(base, "token-bench-"));
  const manifest = join(home, "manifest.json"),
    state = join(home, "state.json"),
    workspace = join(home, "workspace");
  const results: object[] = [];
  let task = -1,
    session = "",
    verified = false;
  const ask = async (data?: object) => {
    const id = data ? crypto.randomUUID() : "";
    if (data) {
      await writeFile(manifest + ".next", JSON.stringify({ id, task, ...data }));
      await vi.waitFor(() => rename(manifest + ".next", manifest), { timeout: 3000, interval: 35 });
    }
    return vi.waitFor(
      async () => {
        const s = JSON.parse(await readFile(state, "utf8"));
        if (s.phase !== "benchmark" || s.id !== id) throw new Error("Awaiting isolated draft: " + s.phase);
        return s;
      },
      { timeout: data ? 40000 : 90000, interval: 40 },
    );
  };
  let pending = Promise.resolve();
  const call: Call = async (name, input) => {
    const turn = task;
    const run = pending.then(async () => {
      const reply =
        turn === task && tasks[task] && [tasks[task][0], "flux_context"].includes(name)
          ? await ask({ name, input })
          : { error: "Only the requested canvas operation is available. Do not repeat completed edits." };
      if (reply.verified !== undefined) verified = !!reply.verified;
      return reply.error
        ? { isError: true, content: [{ type: "text", text: String(reply.error) }] }
        : toolResult(reply.output, official ? undefined : name);
    });
    pending = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  try {
    await mkdir(join(home, "owners"));
    await mkdir(workspace);
    await writeFile(manifest, JSON.stringify({ harnessBenchmark: true }));
    const app = spawn(appPath, [], {
      windowsHide: true,
      stdio: "ignore",
      env: {
        ...process.env,
        PROJECT_GRAPH_CLI_DESKTOP_ACCEPTANCE_MANIFEST_PATH: manifest,
        PROJECT_GRAPH_CLI_DESKTOP_ACCEPTANCE_STATE_PATH: state,
        PROJECT_GRAPH_REFERENCE_STORE_PATH: join(home, "references.json"),
        PROJECT_GRAPH_OWNERSHIP_DIRECTORY: join(home, "owners"),
        WEBVIEW2_USER_DATA_FOLDER: join(home, "WebView"),
      },
    });
    const closed = once(app, "exit");
    try {
      await ask();
      console.info("Draft ready", variant);
      await mkdir(join(home, "profiles/web"), { recursive: true });
      for (const path of [".credentials.yaml", "profiles/web/cordis.patch.yml"])
        await copyFile(join(base, "main", path), join(home, path));
      const server = official ? await controlMcp(home, call) : undefined;
      const args = official
        ? [cli, "web", "--patch", join(home, "fixture.yml"), "--no-open", "--host", "127.0.0.1", "--port", "0"]
        : [join(cmd, "src/cmd/harness-host.mjs"), cli];
      const host = spawn(node, args, {
        cwd: official ? workspace : home,
        windowsHide: true,
        stdio: "pipe",
        env: { ...process.env, DSH_HOME: home, NO_PROXY: "localhost,127.0.0.1" },
      });
      const ended = once(host, "exit");
      try {
        const ready = Promise.withResolvers<string>();
        const receive = async (line: string) => {
          if (official) {
            const url = line.match(/dsh web:\s*(http:\/\/127\.0\.0\.1:\d+\/\S*)/);
            if (url) ready.resolve(url[1]);
            return;
          }
          const event = JSON.parse(line);
          if (event.type === "ready") ready.resolve(event.url);
          if (event.type === "tool") {
            if (event.sessionId !== session) throw new Error("Unexpected session");
            const result = await call(event.name, event.input);
            host.stdin.write(JSON.stringify({ id: event.id, result }) + "\n");
          }
        };
        createInterface({ input: host.stdout }).on("line", receive);
        if (official) createInterface({ input: host.stderr }).on("line", receive);
        else host.stdin.write(JSON.stringify({ tools: harnessCatalog() }) + "\n");
        const url = await Promise.race([
          ready.promise,
          ended.then(() => {
            throw new Error("Harness exited");
          }),
        ]);
        console.info("Harness ready", variant);
        await browse(
          browser,
          home,
          url,
          async ({ inspect, request, composer }) => {
            for (const index of ids) {
              const followUp = followUps.indexOf(index) > 0;
              if (session && !followUp)
                await inspect(
                  `[...document.querySelectorAll('button[aria-label="新建会话"],button[aria-label="New session"]')].find(e=>e.getClientRects().length)?.click()`,
                );
              const latest = await vi.waitFor(
                async () => {
                  const id = await inspect(
                    `(${composer})?.closest("[data-composer-session],[data-conversation-session]")?.dataset.composerSession || (${composer})?.closest("[data-conversation-session]")?.dataset.conversationSession`,
                  );
                  if (!id || (followUp ? id !== session : id === session)) throw new Error("Waiting for conversation");
                  return id;
                },
                { timeout: 12000, interval: 100 },
              );
              session = latest;
              const history = followUp ? await readHarnessEvents(home, session) : [];
              task = index;
              verified = false;
              await ask({});
              const prompt = tasks[index][1] + (index === 8 || followUp ? "" : " 仅用画布工具，按操作回执简短回答。");
              console.info("Start", variant, index);
              await inspect(composer + ".focus()");
              await request("Input.insertText", { text: prompt });
              await vi.waitFor(async () => expect(await inspect(composer + ".textContent")).toBe(prompt));
              for (const type of ["keyDown", "keyUp"])
                await request("Input.dispatchKeyEvent", {
                  type,
                  key: "Enter",
                  code: "Enter",
                  windowsVirtualKeyCode: 13,
                });
              const events = await vi.waitFor(
                async () => {
                  const e = (await readHarnessEvents(home, session)).slice(history.length);
                  if (!e.some((x) => x.type === "turn/end")) throw new Error("Awaiting turn " + e.at(-1)?.type);
                  return e;
                },
                { timeout: 100000, interval: 250 },
              );
              await pending;
              const headers = events.filter((e) => e.type === "request/header").map((e) => e.data.header);
              const messages = events.filter((e) => e.type === "assistant/message");
              const calls = events.filter((e) => e.type === "tool/call").map((e) => e.data.name);
              const answer =
                messages
                  .at(-1)
                  ?.data.message.content.map((c: { type: string; text?: string }) =>
                    c.type === "text" ? (c.text ?? "") : "",
                  )
                  .join("") ?? "";
              // Unchanged request headers are emitted only once per DSH session.
              const header = headers[0] ?? history.findLast((e) => e.type === "request/header")?.data.header;
              const config = header?.config;
              const preset = ((history[0] ?? events[0]) as unknown as { agentPreset?: string }).agentPreset;
              const usage = messages.map((m) => m.data.usage);
              const sum = (key: string) => usage.reduce((s, u) => s + (u?.[key] ?? 0), 0);
              const sample = {
                variant,
                version,
                index,
                turn: followUp ? followUps.indexOf(index) + 1 : 1,
                prompt,
                preset,
                model: config?.model,
                effort: config?.reasoningEffort,
                provider: config?.provider,
                tools: header?.tools.length,
                reusedHeader: !headers.length,
                steps: messages.length,
                calls,
                errors: events.filter((e) => e.type === "tool/result" && e.data.message.isError).length,
                verified:
                  verified &&
                  (index !== 8 || ["5200", "林舟", "4月15"].every((s) => answer.replace(/[\s,，*]/g, "").includes(s))),
                total: sum("totalTokens"),
                cache: sum("cacheReadTokens"),
                input: sum("inputTokens"),
                output: sum("outputTokens"),
                perStep: usage.map((u) => u?.totalTokens),
              };
              console.info(JSON.stringify(sample));
              results.push(sample);
              await writeFile(output, JSON.stringify(results, null, 2));
              if (
                !sample.total ||
                sample.provider !== "deepseek-account" ||
                sample.model !== "deepseek-flash" ||
                sample.effort !== "low" ||
                preset !== "standard"
              ) {
                console.info(
                  "Turn metadata",
                  events.slice(-7).map((e) => e.type),
                  Object.keys(config ?? {}),
                );
                throw new Error("No comparable usage or preset mismatch");
              }
              await delay(300);
            }
          },
          official,
        );
      } finally {
        if (official) host.kill();
        else host.stdin.end();
        await ended;
        server?.close();
      }
    } finally {
      app.kill();
      await closed;
    }
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 });
  }
  expect(results).toHaveLength(ids.length);
  expect(results.every((s) => (s as { verified: boolean }).verified)).toBe(true);
}
