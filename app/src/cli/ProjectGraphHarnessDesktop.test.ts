import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { readHarnessEvents } from "./HarnessTestEvents";
import { startHarnessTestWeb } from "./HarnessTestWeb";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";

// Only connect to the ephemeral WebView2 instance created by this test.
async function connectWebview(profile: string, main = false) {
  const endpoint = await vi.waitFor(
    async () => {
      const port = parseInt(await readFile(join(profile, "EBWebView/DevToolsActivePort"), "utf8"), 10);
      const pages: { url: string; webSocketDebuggerUrl: string }[] = await (
        await fetch(`http://127.0.0.1:${port}/json/list`)
      ).json();
      const child = pages.find((page) =>
        main
          ? /^https?:\/\/tauri\.localhost\/(?:index\.html)?$/.test(page.url)
          : /^http:\/\/127\.0\.0\.1:\d+\/$/.test(page.url),
      );
      if (!child?.webSocketDebuggerUrl.startsWith(`ws://127.0.0.1:${port}/`))
        throw new Error("Waiting for the private Harness child");
      return child.webSocketDebuggerUrl;
    },
    { interval: 200, timeout: 70000 },
  );
  const socket = new WebSocket(endpoint);
  await once(socket, "open");
  let id = 0;
  const call = (method: string, params: object) =>
    new Promise<any>((resolve, reject) => {
      const current = ++id;
      const timer = setTimeout(() => reject(new Error(method + " timed out")), 5000);
      const receive = (event: MessageEvent) => {
        const reply = JSON.parse(event.data);
        if (reply.id !== current) return;
        clearTimeout(timer);
        socket.removeEventListener("message", receive);
        if (reply.error) reject(new Error(reply.error.message));
        else resolve(reply.result);
      };
      socket.addEventListener("message", receive);
      socket.send(JSON.stringify({ id: current, method, params }));
    });
  const inspect = async (expression: string) =>
    (await call("Runtime.evaluate", { expression, returnByValue: true })).result.value;
  const wait = (condition: string) =>
    vi.waitFor(
      async () => {
        if (!(await inspect(`Boolean(${condition})`))) throw new Error("Waiting for " + condition);
      },
      { interval: 150, timeout: 60000 },
    );
  return { call, inspect, wait, socket };
}

const live = process.env.FLUX_HARNESS_WEBVIEW === "native-live";
const geometry = process.env.FLUX_HARNESS_WEBVIEW === "geometry";
const linked = process.env.FLUX_HARNESS_WEBVIEW === "linked";
const packaged = process.env.FLUX_HARNESS_WEBVIEW === "packaged-classification";
const classification = packaged || process.env.FLUX_HARNESS_WEBVIEW === "classification";
const output = process.env.FLUX_HARNESS_METRICS;
it.runIf(live || geometry || linked || classification || process.env.FLUX_HARNESS_WEBVIEW === "isolated")(
  packaged
    ? "groups numbers and undoes the edit in the packaged application without Vite"
    : classification
      ? "groups one numeric batch and classifies 111 selected nodes on a larger canvas"
      : geometry
        ? "extends and undoes twelve radial branches in a saved page"
        : linked
          ? "orients only the linked 21-edge branch in under ten seconds per submission"
          : live
            ? "runs natural language tasks in the isolated WebView2 sidebar"
            : "inserts a native @ reference and undoes a local edit in WebView2",
  async () => {
    const binary = packaged
      ? process.env.FLUX_HARNESS_TEST_BINARY!
      : resolve(import.meta.dirname, "../../src-tauri/target/dev-test/debug/harness-check.exe");
    const identifier = packaged
      ? "liren.project-graph.dev-test.selection-check"
      : "liren.project-graph.dev-test.harness-check";
    const exe = await readFile(binary);
    if (!exe.includes(identifier) || (!packaged && !exe.includes("index.html?cli-desktop-acceptance=1")))
      throw new Error("Expected the isolated acceptance binary");
    const local = process.env.LOCALAPPDATA!;
    const runtime = join(local, "liren.project-graph.dev-test/harness/runtime");
    const home = join(local, identifier, "harness");
    await mkdir(join(local, identifier), { recursive: true });
    // Exclusive creation keeps the test out of any existing accounts and conversations.
    await mkdir(home);
    try {
      const root = await mkdtemp(join(tmpdir(), "flux-webview-"));
      const version = process.env.FLUX_HARNESS_TEST_VERSION ?? "0.4.0-rc.1";
      if (!/^\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(version)) throw new Error("Invalid test release");
      const node = "node-v26.15.1-win-x64";
      const profile = join(root, "WebView");
      const state = join(root, "state.json");
      const manifest = join(root, "manifest.json");
      let summaryAPI: Awaited<ReturnType<typeof startHarnessTestWeb>> | undefined;
      try {
        await mkdir(join(home, "runtime/releases"), { recursive: true });
        await mkdir(join(home, "runtime", node));
        await copyFile(join(runtime, node, "node.exe"), join(home, "runtime", node, "node.exe"));
        await symlink(join(runtime, "releases", version), join(home, "runtime/releases", version), "junction");
        await writeFile(join(home, "runtime/active"), version);
        await mkdir(join(root, "owners"));
        const testRoot = join(root, "sandbox");
        const tasks = (process.env.FLUX_HARNESS_CASES ?? "0,1,2,3,4").split(",").map(Number);
        const prepare = async (task: number) => {
          await writeFile(manifest + ".next", JSON.stringify({ nativeSidebar: true, testRoot, task }));
          await rename(manifest + ".next", manifest);
        };
        if (geometry) {
          await mkdir(join(testRoot, "test/草稿"), { recursive: true });
          await writeFile(manifest, JSON.stringify({ nativeSidebar: true, testRoot, task: 0, offline: true }));
        } else if (live) {
          if (
            !output ||
            tasks.some((t) => !Number.isInteger(t) || t < 0 || t > 4) ||
            new Set(tasks).size !== tasks.length
          )
            throw new Error("Invalid opt-in test cases or output");
          await writeFile(output, "[]", { flag: "wx" });
          await mkdir(join(testRoot, "test/草稿"), { recursive: true });
          await mkdir(join(home, "main/profiles/web"), { recursive: true });
          for (const file of [".credentials.yaml", "profiles/web/cordis.patch.yml"])
            await copyFile(join(runtime, "../main", file), join(home, "main", file));
          await writeFile(
            join(home, "main/cordis.patch.yml"),
            "- id: agent-preset-registry\n  config:\n    default: flux-graph\n",
          );
          await prepare(tasks[0]);
        } else if (linked) {
          await mkdir(join(testRoot, "临时草稿"), { recursive: true });
          await writeFile(manifest, JSON.stringify({ harnessWebview: true, testRoot }));
        } else await writeFile(manifest, JSON.stringify({ harnessWebview: true, classification }));
        if (packaged && process.env.FLUX_HARNESS_SCOPE_CHECK === "summary") {
          await mkdir(join(home, "main"), { recursive: true });
          summaryAPI = await startHarnessTestWeb(join(home, "main"), false, false, "packaged");
        }
        const started = Date.now();
        const app = spawn(binary, [], {
          windowsHide: true,
          stdio: "ignore",
          env: {
            ...process.env,
            ...(summaryAPI ? { FLUX_SYNTHETIC_TEST_KEY: "sk-" + crypto.randomUUID() } : {}),
            PROJECT_GRAPH_CLI_DESKTOP_ACCEPTANCE_MANIFEST_PATH: packaged ? undefined : manifest,
            PROJECT_GRAPH_CLI_DESKTOP_ACCEPTANCE_STATE_PATH: state,
            PROJECT_GRAPH_REFERENCE_STORE_PATH: join(root, "references.json"),
            PROJECT_GRAPH_OWNERSHIP_DIRECTORY: join(root, "owners"),
            WEBVIEW2_USER_DATA_FOLDER: profile,
            WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
              "--remote-debugging-port=0 --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows",
            NO_PROXY: "localhost,127.0.0.1",
            ...(live ? {} : { HTTPS_PROXY: "http://127.0.0.1:1", NODE_USE_ENV_PROXY: "1" }),
          },
        });
        const closed = once(app, "exit");
        try {
          if (geometry) {
            const result = await vi.waitFor(
              async () => {
                const s = JSON.parse(await readFile(state, "utf8"));
                if (s.phase === "initializing") throw new Error("Waiting for fixture");
                return s;
              },
              { timeout: 40000, interval: 150 },
            );
            expect(result.verified, result.message).toBe(true);
            return;
          }
          const main = packaged ? await connectWebview(profile, true) : undefined;
          if (main) {
            await main.wait('document.querySelector("[data-harness-toggle]")');
            await main.inspect("document.querySelector('[data-harness-toggle][aria-expanded=\"false\"]')?.click()");
            await main.wait('document.querySelector("[data-harness-pane] select")?.options.length === 3');
            await main.wait('document.querySelector("[data-harness-pane] select option[value=global]")');
            const options = await main.inspect(
              'Array.from(document.querySelectorAll("[data-harness-pane] select option")).map(o=>o.textContent)',
            );
            if (options.some((label: string) => label.includes(".prg"))) throw new Error("Expected only a fresh draft");
          }
          const { call, inspect, wait, socket } = await connectWebview(profile);
          try {
            await call("Emulation.setFocusEmulationEnabled", { enabled: true });
            const click = async (text: string) => {
              const button = `[...document.querySelectorAll("button")].find(b => /${text}/i.test(b.innerText) && !b.disabled)`;
              await wait(button);
              await inspect(`${button}.click()`);
            };
            const editor =
              '[...document.querySelectorAll("[data-composer-input]")].find(e=>e.isContentEditable && e.getClientRects().length)';
            await wait(
              `${editor} || [...document.querySelectorAll("button")].some(b => /继续|continue/i.test(b.innerText))`,
            );
            if (!(await inspect(`Boolean(${editor})`))) {
              await click("继续|continue");
              if (!live) {
                await click("添加 API Key|add api key");
                await wait('document.querySelector("input[type=password]")');
                await inspect('document.querySelector("input[type=password]").focus()');
                await call("Input.insertText", { text: "sk-" + crypto.randomUUID().replaceAll("-", "") });
                await click("保存并继续|save and continue");
              }
            }
            await wait(`${editor} && document.querySelector("[data-conversation-session],[data-composer-session]")`);
            if (classification) {
              const values = Array.from({ length: 100 }, (_, i) => (i === 99 ? 1000 : ((i * 37) % 99) * 10));
              const submit = async (text: string, expected: string, timeout = 10000) => {
                await inspect(`${editor}.focus(); window.getSelection().selectAllChildren(${editor})`);
                await call("Input.insertText", { text });
                await wait(`${editor}.textContent === ${JSON.stringify(text)}`);
                const start = performance.now();
                for (const type of ["keyDown", "keyUp"])
                  await call("Input.dispatchKeyEvent", {
                    type,
                    key: "Enter",
                    code: "Enter",
                    windowsVirtualKeyCode: 13,
                  });
                await vi.waitFor(
                  async () => {
                    const message = await inspect("document.body.innerText");
                    expect(message, message.slice(-320)).toContain(expected);
                  },
                  { interval: 10, timeout },
                );
                console.info("Enter to sidebar (ms)", expected, Math.round(performance.now() - start));
              };
              await submit("批量创建节点：" + values.join("、"), "已完成 100 项");
              if (!main)
                await vi.waitFor(async () =>
                  expect(JSON.parse(await readFile(state, "utf8")).step).toBe("awaiting intervals"),
                );
              await submit("进行分类，0-100一组 100-200一组，以此类推", "100 个数字已分为 10 组");
              if (main) {
                const panel = 'document.querySelector("[data-harness-pane]")';
                const undo = `[...${panel}.querySelectorAll('[role="status"] button')].find(b=>b.textContent.trim())`;
                await main.wait(`${panel}.querySelector('select').value && (${undo})`);
                const bound = await main.inspect(`${panel}.querySelector("select").value`);
                await main.inspect(`${undo}.click()`);
                await main.wait(`!(${undo})`);
                await wait('!document.body.innerText.includes("100 个数字已分为 10 组")');
                await submit("进行分类，0-100一组 100-200一组，以此类推", "100 个数字已分为 10 组");
                await main.wait(`(${undo})`);
                expect(await main.inspect(`${panel}.querySelector("select").value`)).toBe(bound);
                console.info("Verified packaged classification, undo, reclassification and stable binding");
                if (summaryAPI) {
                  const before = summaryAPI.paths.length;
                  await submit("你在画布里用节点摆出一个词：肥鱼", "个节点摆出「肥鱼」");
                  await main.wait(`(${undo})`);
                  expect(await main.inspect(`${panel}.querySelector("select").value`)).toBe(bound);
                  await delay(700);
                  if (output) {
                    const screen = await main.call("Page.captureScreenshot", { format: "png" });
                    await writeFile(output, Buffer.from(screen.data, "base64"), { flag: "wx" });
                  }
                  expect(summaryAPI.paths).toHaveLength(before);
                  expect(summaryAPI.sizes).toHaveLength(0);
                  console.info(
                    "Lettering",
                    await inspect("document.querySelector('[role=\"status\"]')?.textContent"),
                    "0 API calls",
                  );
                  await main.inspect(`${undo}.click()`);
                  await main.wait(`!(${undo})`);
                  await inspect(`${editor}.focus(); window.getSelection().selectAllChildren(${editor})`);
                  await call("Input.insertText", { text: "总结一下当前画布" });
                  await call("Input.dispatchKeyEvent", {
                    type: "keyDown",
                    key: "Enter",
                    code: "Enter",
                    windowsVirtualKeyCode: 13,
                  });
                  await call("Input.dispatchKeyEvent", {
                    type: "keyUp",
                    key: "Enter",
                    code: "Enter",
                    windowsVirtualKeyCode: 13,
                  });
                  await wait('document.body.innerText.includes("TEST_DONE_1")');
                  console.info("Packaged outline", summaryAPI.sizes);
                  expect(summaryAPI.sizes).toMatchObject([{ native: 3, catalog: false, outline: true }]);
                  expect(await main.inspect(`${panel}.querySelector("select").value`)).toBe(bound);
                  await waitForComposer();
                  await submit("在画布中创建两个节点作为起点和终点", "TEST_DONE_3");
                  await main.wait(`(${undo})`);
                  expect(summaryAPI.sizes.slice(1)).toMatchObject([
                    { native: 2, catalog: false },
                    { native: 2, catalog: false },
                  ]);
                  expect(summaryAPI.sizes[1].tools).toBeLessThan(9000);
                  await waitForComposer();
                  await submit("重新排版画布内的节点", "TEST_DONE_5");
                  console.info("Packaged task sizes", summaryAPI.sizes);
                  expect(summaryAPI.sizes[3]).toMatchObject({ native: 2, catalog: false });
                  expect(summaryAPI.sizes[4].native).toBeGreaterThan(2);
                  expect(summaryAPI.sizes[4].native).toBeLessThan(12);
                  await waitForComposer();
                  await submit("用联网搜索的结果创建画布节点", "TEST_DONE_6");
                  // The isolated package has no search login. Preserve whatever its full preset offers.
                  expect(summaryAPI.sizes[5]).toMatchObject({ native: 2, web: summaryAPI.sizes[4].web });
                  await waitForComposer();
                  await submit("参考本地文件在画布里创建节点", "TEST_DONE_7");
                  expect(summaryAPI.sizes[6]).toMatchObject({ native: 2, catalog: false });
                  await waitForComposer();
                  await submit("把所有文本节点的字体加粗", "TEST_DONE_8");
                  await waitForComposer();
                  await submit("整体向右平移30", "TEST_DONE_9");
                  expect(summaryAPI.sizes.slice(7)).toMatchObject([
                    { native: 2, catalog: false },
                    { native: 2, catalog: false },
                  ]);
                  expect(await main.inspect(`${panel}.querySelector("select").value`)).toBe(bound);
                  async function waitForComposer() {
                    await wait(`${editor} && !${editor}.textContent.trim()`);
                  }
                }
                const cli = async (...args: string[]) => {
                  const { stdout } = await promisify(execFile)(
                    process.execPath,
                    [
                      process.env.FLUX_HARNESS_TEST_CLI ??
                        resolve(import.meta.dirname, "../../../packages/project-graph-cli/src/cli.mjs"),
                      "app",
                      ...args,
                    ],
                    {
                      windowsHide: true,
                      timeout: 30000,
                      env: { ...process.env, PROJECT_GRAPH_OWNERSHIP_DIRECTORY: join(root, "owners") },
                    },
                  );
                  return JSON.parse(stdout);
                };
                const invoke = (name: string, input: object = {}, tab = false) =>
                  cli("invoke", name, ...(tab ? ["--tab", bound] : []), "--input", JSON.stringify(input));
                const tools = await cli("tools");
                expect(tools.map((t: { name: string }) => t.name)).toEqual(
                  expect.arrayContaining(["edit_sidebar", "app_settings", "shortcuts", "gui_command", "organize_tree"]),
                );
                expect((await cli("describe", "shortcuts")).inputSchema.properties.toCanvas.type).toBe("boolean");
                expect((await invoke("flux_context")).mode).toBe("global");
                await expect(invoke("create_nodes", { texts: ["forbidden"] })).rejects.toThrow("全局模式");
                const prefs = await invoke("app_settings", { query: "showGrid" });
                expect(prefs.items[0].key).toBe("showGrid");
                const sidebar = await invoke("edit_sidebar");
                const drawing = await invoke("app_settings", { topic: "drawing" });
                expect(drawing.title).toBe("绘图设置总览");
                const contents = JSON.stringify(drawing.cards);
                for (const pen of sidebar.pens) expect(contents).toContain(pen.color);
                expect(contents).toMatch(/压感/);
                expect(contents).toMatch(/alt/i);
                await expect(invoke("app_settings", { topic: "drawing", toCanvas: true })).rejects.toThrow("全局模式");
                if (summaryAPI) {
                  await wait(editor + " && !" + editor + ".textContent.trim()");
                  const requests = summaryAPI.paths.length;
                  const texts = async () =>
                    (await invoke("edit_nodes", {}, true)).nodes.map((n: { text: string }) => n.text);
                  const prior = await texts();
                  await submit("总结和绘图相关的设置到画布上", "本地完成，0 模型 token");
                  await main.wait(`(${undo})`);
                  const afterReport = await texts();
                  expect(afterReport).toHaveLength(prior.length + drawing.cards.length + 1);
                  for (const card of drawing.cards)
                    expect(afterReport).toContain(card.title + "\n\n" + card.lines.join("\n"));
                  expect(await invoke("edit_sidebar")).toEqual(sidebar);
                  expect(summaryAPI.paths).toHaveLength(requests);
                  if (output) {
                    const screen = await main.call("Page.captureScreenshot", { format: "png" });
                    await writeFile(output + ".settings.png", Buffer.from(screen.data, "base64"), { flag: "wx" });
                  }
                  await main.inspect(`${undo}.click()`);
                  await main.wait(`!(${undo})`);
                  expect(await texts()).toEqual(prior);
                  expect(await inspect(`${editor}?.textContent.trim()`)).toBe("");
                  console.info("Drawing settings", {
                    cards: drawing.cards.length,
                    modelRequests: summaryAPI.paths.length - requests,
                    undo: true,
                    readback: true,
                  });
                  const startRequests = summaryAPI.paths.length;
                  const readOpacity = async () =>
                    (await invoke("app_settings", { query: "windowBackgroundAlpha" })).items[0].value;
                  const alpha = await readOpacity();
                  await submit("调整画布透明度到50%", "窗口透明度 50%");
                  expect(await readOpacity()).toBe(0.5);
                  await invoke("app_settings", { set: { windowBackgroundAlpha: alpha } });
                  const brush = await invoke("edit_sidebar", {
                    brush: { index: 1, color: "#9250D4", width: 7, opacity: 0.5, activate: true },
                  });
                  expect(brush.pens[0]).toMatchObject({ color: "#9250D480", width: 7 });
                  expect(brush.left).toBe("draw");
                  expect(brush.active).toBe(brush.pens[0].id);
                  expect((await invoke("edit_sidebar", { useEraser: 1 })).active).toBe("eraser");
                  await invoke("edit_sidebar", { pens: [sidebar.pens[0]], select: sidebar.pen, open: sidebar.open });
                  await invoke("app_settings", { set: { mouseLeftMode: sidebar.left } });
                  const graph = () => invoke("design_canvas", {}, true);
                  const previous = await graph();
                  const ink = await invoke(
                    "draw_strokes",
                    {
                      layers: [
                        {
                          color: "#167AC4",
                          width: 5,
                          ellipses: [
                            [0, 90, 50, 50],
                            [180, 90, 50, 50],
                            [75, 90, 12, 12],
                          ],
                          paths: [
                            [0, 90, 60, 20, 75, 90, 0, 90],
                            [60, 20, 150, 20, 75, 90],
                            [180, 90, 142, 0, 163, 0],
                            [60, 20, 55, 5],
                            [39, 5, 73, 5],
                            [66, 80, 84, 100, 96, 100],
                          ],
                        },
                        {
                          color: "#EE641D",
                          width: 4,
                          curves: [
                            [-56, 72, -49, 16, 45, 16, 56, 72],
                            [124, 72, 132, 16, 225, 16, 236, 72],
                          ],
                        },
                      ],
                    },
                    true,
                  );
                  expect(ink.created).toBe(11);
                  expect((await graph()).objects.length).toBe(previous.objects.length + 11);
                  if (output) {
                    await delay(600);
                    const screen = await main.call("Page.captureScreenshot", { format: "png" });
                    await writeFile(output + ".ink.png", Buffer.from(screen.data, "base64"), { flag: "wx" });
                  }
                  await invoke("create_nodes", { texts: ["时间轴测试"] }, true);
                  const placeholders = Array.from({ length: 37 }, (_, i) => (i % 2 ? "..." : "…"));
                  await invoke("expand_branch", { parent: "时间轴测试", texts: ["甲", "乙", ...placeholders] }, true);
                  // Exercise a full 83-object batch alongside the existing grouped content.
                  const extras = Array.from({ length: 32 }, (_, i) => "节点" + i);
                  await invoke("create_nodes", { texts: extras }, true);
                  const initial = await graph();
                  expect(initial.objects).toHaveLength(previous.objects.length + 83);
                  expect(initial.edges).toHaveLength(39);
                  await submit("把这个会话的节点连线全部改成向下的", "条连线向下");
                  await main.wait(`(${undo})`);
                  const downward = await graph();
                  expect(
                    downward.edges.every(
                      (e: { sourceRate: number[]; targetRate: number[] }) =>
                        e.sourceRate[1] === 0.99 && e.targetRate[1] === 0.01,
                    ),
                  ).toBe(true);
                  await wait(editor + " && !" + editor + ".textContent.trim()");
                  await submit(
                    "这个画布解除所有连线，所有节点按创建时间排列在坐标轴上，空节点放在同一组里",
                    "剩余 0 条",
                  );
                  const sorted = await graph();
                  expect(sorted.edges.length).toBe(0);
                  const blanks = sorted.objects.filter((n: { label: string }) => ["...", "…"].includes(n.label));
                  expect(blanks).toHaveLength(37);
                  expect(blanks[0].parent).toBeTruthy();
                  expect(new Set(blanks.map((n: { parent: string }) => n.parent)).size).toBe(1);
                  const positions = (g: typeof sorted, label: string) =>
                    g.objects.find((n: { label: string }) => n.label === label).x;
                  expect(positions(sorted, "时间轴测试")).toBeLessThan(positions(sorted, "甲"));
                  expect(positions(sorted, "甲")).toBeLessThan(positions(sorted, extras[0]));
                  const strokes = downward.objects.filter((n: { type: string }) => n.type === "PenStroke");
                  expect(strokes).toHaveLength(11);
                  for (const stroke of strokes) {
                    expect(sorted.objects.find((n: { id: string }) => n.id === stroke.id)).toMatchObject({
                      x: stroke.x,
                      y: stroke.y,
                    });
                  }
                  await main.wait(`(${undo})`);
                  await main.inspect(`${undo}.click()`);
                  await main.wait(`!(${undo})`);
                  const restored = await graph();
                  expect(restored.edges.length).toBe(downward.edges.length);
                  expect(restored.objects.length).toBe(downward.objects.length);
                  expect(positions(restored, "甲")).toBe(positions(downward, "甲"));
                  expect(
                    restored.objects.filter(
                      (n: { label: string; parent?: string }) => ["...", "…"].includes(n.label) && n.parent,
                    ),
                  ).toHaveLength(0);
                  expect(summaryAPI.paths).toHaveLength(startRequests);
                  console.info("Batch verification", {
                    objects: initial.objects.length,
                    ink: ink.created,
                    oriented: downward.edges.length,
                    deleted: downward.edges.length - sorted.edges.length,
                    emptyGrouped: blanks.length,
                    undo: true,
                    modelRequests: summaryAPI.paths.length - startRequests,
                  });
                }
                const colors = ["#FF0000", "#FF8000", "#FFFF00", "#00FF00", "#00FFFF", "#0000FF", "#8000FF"];
                if (summaryAPI) {
                  await wait(`${editor} && !${editor}.textContent.trim()`);
                  await submit("用原生工具帮我总结一下设置里的快捷键在这个画布", "TEST_DONE_11");
                  await wait(`${editor} && !${editor}.textContent.trim()`);
                  await submit("用原生工具帮我在右侧边栏新建彩虹七种颜色的画笔", "TEST_DONE_13");
                }
                const after = summaryAPI
                  ? await invoke("edit_sidebar")
                  : await invoke("edit_sidebar", { pens: colors.map((color) => ({ color })) });
                expect(after.pens.slice(-7).map((p: { color: string }) => p.color)).toEqual(colors);
                expect(after.pens.slice(0, -7)).toEqual(sidebar.pens);
                await main.wait(
                  'document.querySelectorAll("[aria-label][aria-pressed] span[style*=background]").length >= 7',
                );
                expect((await invoke("edit_sidebar")).pens).toEqual(after.pens);
                await invoke("edit_sidebar", {
                  remove: after.pens.slice(-7).map((p: { id: string }) => p.id),
                  open: sidebar.open,
                });
                const keys = await invoke("shortcuts", { filter: "active", limit: 500 });
                expect(keys.total).toBeGreaterThan(150);
                expect(keys.items.find((r: { id: string }) => r.id === "saveFile").display).toMatch(/ctrl/i);
                const commands = await invoke("gui_command", { limit: 500 }, true);
                expect(commands.total).toBeGreaterThan(150);
                expect(commands.items.find((r: { id: string }) => r.id === "ribbonDrawCircle")?.available).toBe(true);
                expect((await invoke("gui_command", { execute: "ribbonDrawCircle" }, true)).dispatched).toBe(
                  "ribbonDrawCircle",
                );
                const chart = summaryAPI
                  ? (await invoke("header_table", {}, true)).headerTables.find((item: { title: string }) =>
                      item.title.includes("快捷键速查"),
                    )
                  : await invoke("shortcuts", { toCanvas: true }, true);
                if (summaryAPI) {
                  const { cells } = await invoke("header_table", { id: chart.id }, true);
                  chart.cellCount = cells.length;
                  expect(
                    cells.some((cell: { text: string }) => cell.text.includes("保存") && /ctrl/i.test(cell.text)),
                  ).toBe(true);
                }
                expect(chart.cellCount).toBe(keys.total);
                const folder = join(root, "file-tree");
                await mkdir(folder);
                const loose = ["缓存.prg", "test.prg", "11134.prg", "test02.prg"];
                await invoke("workspace_control", { action: "open", folder });
                try {
                  await invoke("organize_tree", {
                    folders: ["test", "test/草稿", "test/子目录"],
                    pages: [...loose.map((name) => "test/" + name), "test/子目录/保留.prg"],
                  });
                  if (summaryAPI) {
                    await wait(editor + " && !" + editor + ".textContent.trim()");
                    await submit(
                      "把文件树里的 test 文件夹下的散落的页面都放入 test 下的草稿文件夹",
                      "TEST_DONE_16",
                      30000,
                    );
                  } else {
                    const { ticket } = await invoke("organize_tree");
                    await invoke("organize_tree", { ticket, moveDirectPages: { from: "test", to: "test/草稿" } });
                  }
                  const { pages } = await invoke("organize_tree");
                  for (const name of loose) {
                    expect(pages).not.toContain("test/" + name);
                    expect((await stat(join(folder, "test", "草稿", name))).isFile()).toBe(true);
                  }
                  expect(pages).toContain("test/子目录/保留.prg");
                  console.info("Verified workspace tree", pages);
                } finally {
                  await invoke("workspace_control", { action: "close" });
                }
                console.info("Native CLI verification", {
                  tools: tools.length,
                  settings: (await invoke("app_settings")).total,
                  commands: commands.total,
                  shortcuts: keys.counts,
                  chart: chart.cellCount,
                  pens: after.pens.length,
                });
                await main.inspect(
                  `(() => {const select=${panel}.querySelector("select");select.value="global";select.dispatchEvent(new Event("change",{bubbles:true}));})()`,
                );
                await submit("批量创建节点：甲、乙", "全局模式");
                return;
              }
              await vi.waitFor(
                async () => {
                  const s = JSON.parse(await readFile(state, "utf8"));
                  expect(s, s.message).toMatchObject({ phase: "verified", groups: 10, selected: 111, undo: true });
                },
                { timeout: 12000 },
              );
              return;
            }
            if (live && output) {
              console.info("Sidebar startup ms", Date.now() - started);
              const results: object[] = [];
              const readState = async () => JSON.parse(await readFile(state, "utf8"));
              const current = `(() => {
                const e=${editor};
                const parent=e?.closest("[data-composer-session],[data-conversation-session]");
                return parent?.dataset.composerSession || parent?.dataset.conversationSession ||
                  [...document.querySelectorAll("[data-conversation-session]")].find(x=>x.getClientRects().length)?.dataset.conversationSession;
              })()`;
              let previous = "";
              for (const task of tasks) {
                if (previous) {
                  await prepare(task);
                  const button =
                    '[...document.querySelectorAll(\'button[aria-label="新建会话"],button[aria-label="New session"]\')].find(b=>b.getClientRects().length)';
                  await wait(button);
                  await inspect(button + ".click()");
                }
                const fixture = await vi.waitFor(
                  async () => {
                    const s = await readState();
                    expect(s.task === task && s.ready).toBe(true);
                    return s;
                  },
                  { timeout: 10000 },
                );
                await wait(`${current} && ${current} !== ${JSON.stringify(previous)}`);
                await delay(500);
                const session = await inspect(current);
                if (!session || session === previous) throw new Error("No new session");
                previous = session;
                const text = [
                  `prg://open?path=./test/草稿/看.prg&doc=${fixture.doc}&name=看&target=${fixture.target} 按照节点当前的规律，延每个子节点新建3个子节点`,
                  "吉娃娃的特点 这个节点帮我续写5个子节点",
                  "在当前画布的多维表格新增文本列“学科”，按每行练习名称开头的两个字填好三行。",
                  "把需求到验收这条连线反向，改成虚线，连线文字改为依赖。",
                  "在当前工作空间文件树根目录新建文件夹“归档”，并在里面新建页面“周报.prg”。",
                ][task];
                await inspect(editor + ".focus()");
                await call("Input.insertText", { text });
                await wait(`${editor}.textContent.includes(${JSON.stringify(text.slice(-10))})`);
                const sent = Date.now();
                console.info("Submitting case", task);
                for (const type of ["keyDown", "keyUp"])
                  await call("Input.dispatchKeyEvent", {
                    type,
                    key: "Enter",
                    code: "Enter",
                    windowsVirtualKeyCode: 13,
                  });
                const events = await vi.waitFor(
                  async () => {
                    const list = await readHarnessEvents(join(home, "main"), session);
                    if (!list.some((e) => e.type === "turn/end")) throw new Error("Awaiting model turn");
                    return list;
                  },
                  { timeout: 100000, interval: 200 },
                );
                await delay(500);
                const after = await readState();
                const find = (type: string) => events.find((e) => e.type === type);
                const start = find("turn/start")!.time;
                const headers = events.filter((e) => e.type === "request/header").map((e) => e.data.header);
                const header = headers[0];
                const calls = events.filter((e) => e.type === "tool/call").map((e) => e.data.name);
                const names: string[] = header?.tools.map((t: { name: string }) => t.name) ?? [];
                const sample = {
                  task,
                  model: header?.config?.model,
                  effort: header?.config?.reasoningEffort,
                  provider: header?.config?.provider,
                  tools: names.length,
                  foreign: names.filter((n) => !n.startsWith("mcp__flux_graph__")),
                  calls,
                  errors: events.filter((e) => e.type === "tool/result" && e.data.message.isError).length,
                  steps: events.filter((e) => e.type === "step/start").length,
                  turnMs: find("turn/end")!.time - start,
                  visibleMs: after.verified ? after.time - sent : null,
                  verified: after.verified === true && after.task === task,
                };
                console.info(JSON.stringify(sample));
                results.push(sample);
                await writeFile(output, JSON.stringify(results, null, 2));
                if (!sample.verified || sample.errors)
                  console.info(
                    events
                      .filter((e) => e.type === "tool/result" || e.type === "assistant/message")
                      .map((e) => e.data.message?.content?.[0]?.text?.slice(0, 200))
                      .slice(-6),
                  );
                if (task === 1) console.info(events.filter((e) => e.type === "tool/call").map((e) => e.data.arguments));
                expect(
                  headers.every(
                    (h) =>
                      h.tools.length === names.length && h.tools.every((t: { name: string }) => names.includes(t.name)),
                  ),
                ).toBe(true);
                expect(sample.foreign.sort()).toEqual(["web_fetch", "web_search"]);
                expect(names.length - sample.foreign.length).toBe(71);
                expect(calls.every((n) => n.startsWith("mcp__flux_graph__"))).toBe(true);
                expect(calls.length).toBeGreaterThan(0);
                expect(calls.every((n) => names.includes(n))).toBe(true);
                expect(sample.errors).toBe(0);
                if (task === 4 && sample.verified)
                  expect((await stat(join(testRoot, "归档/周报.prg"))).size).toBeGreaterThan(0);
              }
              expect(results).toEqual(tasks.map((task) => expect.objectContaining({ task, verified: true })));
              return;
            }
            await inspect(`${editor}.focus()`);
            await call("Input.dispatchKeyEvent", { type: "keyDown", key: "@", code: "Digit2", modifiers: 8 });
            await wait(
              `${editor}?.textContent.includes("@Flux[") && ${editor}.textContent.includes("reference-probe")`,
            );
            await inspect(`${editor}.focus(); window.getSelection().selectAllChildren(${editor})`);
            const command = "把全部节点改为#1256cd";
            await call("Input.insertText", { text: command });
            await wait(`${editor}.textContent === "${command}"`);
            await call("Input.dispatchKeyEvent", {
              type: "keyDown",
              key: "Enter",
              code: "Enter",
              windowsVirtualKeyCode: 13,
            });
            if (linked) {
              let previous = "";
              for (const [direction, label] of [
                ["down", "下"],
                ["left", "左"],
                ["up", "上"],
                ["right", "右"],
                ["down", "下"],
              ]) {
                const step = await vi.waitFor(
                  async () => {
                    const s = JSON.parse(await readFile(state, "utf8"));
                    expect(s.step, s.message).toMatch(new RegExp("^linked " + direction + " "));
                    expect(s.step).not.toBe(previous);
                    return s.step as string;
                  },
                  { interval: 40, timeout: 30000 },
                );
                previous = step;
                const link = step.slice(step.indexOf("prg://"));
                const text = link + " 把这个节点的连线改成向" + label;
                await inspect(`${editor}.focus(); window.getSelection().selectAllChildren(${editor})`);
                await call("Input.insertText", { text });
                await wait(`${editor}.textContent===${JSON.stringify(text)}`);
                const start = performance.now();
                for (const type of ["keyDown", "keyUp"])
                  await call("Input.dispatchKeyEvent", {
                    type,
                    key: "Enter",
                    code: "Enter",
                    windowsVirtualKeyCode: 13,
                  });
                await vi.waitFor(
                  async () => {
                    const message = await inspect("document.body.innerText");
                    expect(message, message.slice(-320)).toContain("21 条连线向" + label);
                  },
                  { timeout: 10000, interval: 10 },
                );
                const elapsed = Math.round(performance.now() - start);
                console.info("Linked branch Enter to sidebar result (ms)", direction, elapsed);
                expect(elapsed).toBeLessThan(10000);
              }
              await vi.waitFor(
                async () =>
                  expect(JSON.parse(await readFile(state, "utf8"))).toMatchObject({
                    phase: "verified",
                    linked: true,
                    undo: true,
                  }),
                { timeout: 15000 },
              );
              return;
            }
            await vi.waitFor(
              async () => expect(JSON.parse(await readFile(state, "utf8")).step).toBe("awaiting direction"),
              { timeout: 16000, interval: 100 },
            );
            const direction = "把这个画布的连线方向全部改成向下";
            await inspect(`${editor}.focus(); window.getSelection().selectAllChildren(${editor})`);
            await call("Input.insertText", { text: direction });
            await wait(`${editor}.textContent==="${direction}"`);
            const sent = performance.now();
            for (const type of ["keyDown", "keyUp"])
              await call("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
            await vi.waitFor(
              async () => expect(await inspect('document.body.innerText.includes("16 条连线向下")')).toBe(true),
              { timeout: 8000, interval: 10 },
            );
            console.info("Direction Enter to sidebar result (ms)", Math.round(performance.now() - sent));
            await vi.waitFor(
              async () => expect(JSON.parse(await readFile(state, "utf8")).step).toBe("awaiting map repair"),
              { timeout: 16000, interval: 100 },
            );
            await inspect(`${editor}.focus(); window.getSelection().selectAllChildren(${editor})`);
            await call("Input.insertText", { text: "整理选中节点的思维导图" });
            await wait(`${editor}.textContent==="整理选中节点的思维导图"`);
            for (const type of ["keyDown", "keyUp"])
              await call("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
            await vi.waitFor(async () => expect(JSON.parse(await readFile(state, "utf8")).step).toBe("awaiting grid"), {
              timeout: 16000,
              interval: 100,
            });
            const gridCommand = "把刚才生成的copilot梗图整理进一个表头节点";
            await inspect(`${editor}.focus(); window.getSelection().selectAllChildren(${editor})`);
            await call("Input.insertText", { text: gridCommand });
            await wait(`${editor}.textContent==="${gridCommand}"`);
            for (const type of ["keyDown", "keyUp"])
              await call("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
            await vi.waitFor(
              async () =>
                expect(JSON.parse(await readFile(state, "utf8"))).toEqual({
                  phase: "verified",
                  mention: true,
                  localColor: true,
                  undo: true,
                  canvasMenu: true,
                  direction: true,
                  repair: true,
                  grid: true,
                  dialogs: true,
                }),
              { timeout: 12000, interval: 150 },
            );
          } finally {
            socket.close();
            main?.socket.close();
          }
        } finally {
          if (!packaged) console.info("Native child", await readFile(state, "utf8").catch(() => "no acceptance state"));
          app.kill();
          await closed;
        }
      } finally {
        summaryAPI?.close();
        await unlink(join(home, "runtime/releases", version)).catch((error) => {
          if (error.code !== "ENOENT") throw error;
        });
        await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 });
      }
    } finally {
      await rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 });
    }
  },
  live ? 650000 : packaged ? 240000 : 160000,
);
