import { beforeEach, expect, it, vi } from "vitest";
import { readHarnessEvents } from "@/cli/HarnessTestEvents";
import { startHarnessTestWeb } from "@/cli/HarnessTestWeb";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Color, Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { builtInToolCatalog } from "./BuiltInToolRegistry";
import { registerTablePanel } from "../stageTableService/TablePanelContext";
import { SingleFileTableSource } from "../stageTableService/TableDataSource";
import { StageTableSelectionStore, EMPTY_TABLE_SELECTION } from "@/components/stage-table-selection-store";
import { captureHarnessTarget, harnessCatalog, HarnessConversations, runHarnessTool } from "./FluxHarness";
import { insertReference } from "./HarnessReferences";
import { toolResult } from "./HarnessToolResult";

const mock = vi.hoisted(() => {
  class Project {
    id = "active";
    title = "Map";
    stageManager = { getSelectedStageObjects: () => ["one"] };
  }
  return {
    Project,
    project: new Project(),
    focused: undefined as unknown,
    tabs: [] as unknown[],
    settings: { aiHarnessFullAccess: false, viewerMode: false, showGrid: true, autoSaveInterval: 10, token: "private" },
    fs: { open: vi.fn(), stat: vi.fn(), readDir: vi.fn(), readFile: vi.fn() },
    invoke: vi.fn(async () => ({ ok: true, value: "changed" as unknown })),
    workspace: {
      root: "d:/maps",
      readTree: vi.fn(
        async (): Promise<{ kind: string; path: string; children?: never[] }[]> => [
          { kind: "page", path: "d:/maps/map.prg" },
          { kind: "dir", path: "d:/maps/files", children: [] },
        ],
      ),
      createFolder: vi.fn(),
      isProtectedTempDraftDir: (path: string) => path === "d:/maps/草稿",
    },
    move: vi.fn(),
    rename: vi.fn(),
    docs: vi.fn(),
    indexedRows: vi.fn(),
    hits: vi.fn(),
  };
});
vi.mock("@/core/sqlite/WorkspaceClient", () => ({
  WorkspaceClient: {
    isAvailable: () => false,
    listDocs: mock.docs,
    queryTablePage: mock.indexedRows,
    searchFts: mock.hits,
    syncIncremental: vi.fn(),
  },
}));
vi.mock("@/core/sqlite/V3Serializer", () => ({ extractPlainTextFromDetails: (d: unknown) => JSON.stringify(d ?? []) }));
vi.mock("@/core/Project", () => ({ Project: mock.Project }));
vi.mock("@/core/TabWorkspace", () => ({ TabWorkspace: { focus: vi.fn() } }));
const jump = vi.hoisted(() => vi.fn(async () => true));
vi.mock("../stageTableService/WorkspaceTableSource", () => ({ jumpToWorkspaceNodeByPath: jump }));
vi.mock("@/core/stage/stageObject/entity/TextNode", () => ({
  TextNode: class {
    constructor(_project: unknown, options: { text: string }) {
      const rect = new Rectangle(Vector.getZero(), new Vector(100, 50));
      Object.assign(this, options, {
        collisionBox: { getRectangle: () => rect },
        moveTo: (p: Vector) => {
          rect.location = p;
        },
      });
    }
  },
}));
vi.mock("@tauri-apps/plugin-fs", () => mock.fs);
vi.mock("@/core/service/controlService/controller/concrete/MindMapDrag", () => ({}));
vi.mock("@/core/service/feedbackService/effectEngine/concrete/RectanglePushInEffect", () => ({}));
vi.mock("@/core/stage/stageObject/entity/Section", () => ({}));
vi.mock("@/core/stage/stageObject/entity/ImageNode", () => ({
  ImageNode: class {
    constructor(_project: unknown, options: { collisionBox: { shapes: Rectangle[] } }) {
      Object.assign(this, options, {
        moveTo: (p: Vector) => {
          options.collisionBox.shapes[0].location = p;
        },
      });
    }
  },
}));
vi.mock("@/core/OpenProjectRuntimeHost", () => ({ getProjectToolHost: () => ({ invoke: mock.invoke }) }));
vi.mock("@/state", () => ({
  activeResourceTabAtom: "project",
  activeDockedTabAtom: "focused",
  stageTableDockScopeAtom: "scope",
  stageTableOpenAtom: "open",
  tabsAtom: "tabs",
  store: {
    get: (key: string) =>
      key === "open"
        ? false
        : key === "tabs"
          ? mock.tabs
          : key === "project" && !(mock.focused instanceof mock.Project)
            ? mock.project
            : mock.focused,
  },
}));
vi.mock("@/core/service/Settings", () => ({ Settings: mock.settings }));
vi.mock("@/core/service/workspace/WorkspaceManager", () => ({
  WorkspaceManager: mock.workspace,
  WorkspacePaths: {
    normalize: (s: string) => s,
    join: (root: string, path: string) => root + "/" + path,
    isInside: (s: string, root: string) => s.startsWith(root + "/"),
  },
}));
vi.mock("@/core/service/workspace/WorkspacePageOps", () => ({
  moveWorkspaceNode: mock.move,
  renameWorkspaceNode: mock.rename,
}));

const approve = vi.fn(async () => true);
const move = { root: "d:/maps", action: "move", path: "d:/maps/map.prg", value: "d:/maps/files" };

beforeEach(() => {
  vi.clearAllMocks();
  mock.workspace.readTree.mockReset();
  mock.workspace.createFolder.mockReset();
  mock.move.mockImplementation(async (path: string, dir: string) => {
    const entries = await mock.workspace.readTree();
    const destination = dir + "/" + path.split("/").at(-1);
    mock.workspace.readTree.mockImplementation(async () =>
      entries.map((n) => (n.path === path ? { ...n, path: destination } : n)),
    );
    return destination;
  });
  mock.settings.aiHarnessFullAccess = false;
  mock.settings.viewerMode = false;
  mock.settings.showGrid = true;
  mock.workspace.root = "d:/maps";
  mock.focused = undefined;
  mock.tabs = [];
});

const labels = [
  "14312",
  "数字",
  "单词",
  "水果",
  "11",
  "143",
  "656",
  "86784",
  "fish",
  "cat",
  "dog",
  "苹果",
  "香蕉",
  "橘子",
];
const correct = [
  [2, 5, 6, 7, 8],
  [3, 9, 10, 11],
  [4, 12, 13, 14],
];
function fixture() {
  const nodes = labels.map((text, i) => {
    const rect = new Rectangle(new Vector(i * 25, i * 20), new Vector(32 + text.length * 22, 76));
    return Object.assign(Object.create(TextNode.prototype), {
      uuid: String(i + 1),
      text,
      rename(next: string) {
        Object.assign(this, { text: next });
      },
      color: Color.Transparent,
      collisionBox: { getRectangle: () => rect },
      moveTo(point: Vector) {
        rect.location = point;
      },
    });
  });
  const edges: { source: TextNode; target: TextNode }[] = [];
  const recordStep = vi.fn();
  const project = Object.assign(new mock.Project(), {
    stageManager: {
      getSelectedStageObjects: () => [],
      getEntities: () => nodes,
      getEdges: () => edges.slice(),
      updateReferences: vi.fn(),
      delete: (edge: (typeof edges)[number]) => edges.splice(edges.indexOf(edge), 1),
    },
    camera: { location: Vector.getZero(), resetByRectangle: vi.fn() },
    addAttachment: vi.fn(() => crypto.randomUUID()),
    historyManager: { recordStep },
    nodeConnector: { connectConnectableEntity: (source: TextNode, target: TextNode) => edges.push({ source, target }) },
  });
  mock.focused = project;
  return { nodes, edges, recordStep, project };
}

function outlineTables() {
  const blank = { title: "" };
  return [
    {
      grid: {
        title: "海洋物质",
        rows: [blank, ...Array.from({ length: 17 }, (_, i) => ({ title: "主题" + (i + 1) }))],
        columns: [blank, { title: "类别" }, { title: "含量" }],
        members: Array.from({ length: 34 }, (_, i) => ({
          uuid: "uuid-" + (i + 80),
          row: Math.floor(i / 2) + 1,
          column: (i % 2) + 1,
        })),
      },
    },
  ];
}

function outlinePage(offset: number, limit: number) {
  const items = [
    ...Array.from({ length: 123 }, (_, i) => ({
      uuid: "uuid-" + i,
      ref: "n" + (i + 1),
      color: [0, 0, 0, 1],
      position: { x: i * 431.721, y: i * 62.332 },
      size: { width: 96, height: 50 },
      ...(i < 3
        ? { type: "ImageNode", imageState: "loaded" }
        : i === 3
          ? { type: "HeaderTableNode", text: "海洋物质" }
          : { type: "TextNode", text: "outline-test-" + (i + 1) }),
    })),
    ...Array.from({ length: 80 }, (_, i) => ({
      uuid: "edge-" + i,
      type: "LineEdge",
      ref: "e" + i,
      sourceRef: "n1",
      targetRef: "n" + (i + 2),
      text: "",
    })),
  ];
  return {
    objects: items.slice(offset, offset + limit),
    total: items.length,
    nextOffset: offset + limit < items.length ? offset + limit : null,
  };
}

it("reads 123 objects and 80 links in one compact bound outline including the last links and 34 grid cells", async () => {
  const { project, recordStep } = fixture();
  Object.assign(project.stageManager, { getHeaderTables: outlineTables });
  const source = outlinePage(0, 400);
  mock.invoke
    .mockResolvedValueOnce({ ok: true, value: outlinePage(0, 200) })
    .mockResolvedValueOnce({ ok: true, value: outlinePage(200, 200) });
  const result = (await runHarnessTool("flux_context", { include: ["outline"] }, approve)) as any;
  expect(result).toMatchObject({
    nextOffset: null,
    clipped: false,
    totalObjects: 203,
    grids: [{ title: "海洋物质", size: [17, 2] }],
  });
  expect(result.nodes).toHaveLength(123);
  expect(result.nodes[0]).toEqual(["n1", "", { type: "ImageNode", image: "loaded" }]);
  expect(result.nodes[113][2].cell).toEqual([1, 17, 2]);
  expect(result.links).toHaveLength(80);
  expect(result.links.at(-1)).toEqual(["n1", "n81"]);
  expect(mock.invoke.mock.calls.map((args: unknown[]) => args[1])).toEqual([
    { offset: 0, limit: 200 },
    { offset: 200, limit: 200 },
  ]);
  const original = JSON.stringify(source).length;
  const compact = JSON.stringify(result).length;
  console.info("123 nodes, 80 edges, 34 table cells", { original, compact });
  expect(compact).toBeLessThan(original / 3);
  expect(recordStep).not.toHaveBeenCalled();
});

it("keeps bounded outline pages resumable and rejects mixed reads across canvas revisions", async () => {
  const { project } = fixture();
  Object.assign(project, { stageRevision: 1 });
  Object.assign(project.stageManager, { getHeaderTables: () => [] });
  const items = Array.from({ length: 100 }, (_, i) => ({
    type: "TextNode",
    uuid: "x" + i,
    ref: "n" + i,
    text: "长文字".repeat(2000),
  }));
  const read = (offset: number) => {
    mock.invoke.mockResolvedValueOnce({
      ok: true,
      value: { objects: items.slice(offset), total: 100, nextOffset: null },
    });
    return runHarnessTool("flux_context", { include: ["outline"], offset }, approve) as Promise<{
      nextOffset: number;
      clipped: boolean;
      nodes: string[][];
    }>;
  };
  const first = await read(0);
  expect(first.clipped).toBe(true);
  expect(first.nextOffset).toBe(first.nodes.length);
  expect(JSON.stringify(first).length).toBeLessThan(13000);
  const second = await read(first.nextOffset);
  expect(second.nodes[0][0]).toBe("n" + first.nextOffset);
  mock.invoke.mockImplementationOnce(async () => {
    Object.assign(project, { stageRevision: 2 });
    return { ok: true, value: outlinePage(0, 200) };
  });
  await expect(runHarnessTool("flux_context", { include: ["outline"] }, approve)).rejects.toThrow("已更新");
  await expect(runHarnessTool("flux_context", { include: ["outline", "visible"] }, approve)).rejects.toThrow("单独");
});

async function snapshot() {
  return (await runHarnessTool("classify_canvas", {}, approve)) as { ticket: string };
}

async function localCommand(text: string, options = {}) {
  const script = await readFile(
    resolve(import.meta.dirname, "../../../../../src-tauri/src/cmd/harness-quick.js"),
    "utf8",
  );
  const location = { hostname: "127.0.0.1", assign: vi.fn() };
  const handlers = new Map();
  const window = { addEventListener: (name: string, handler: unknown) => handlers.set(name, handler) };
  Object.assign(window, { top: window });
  runInNewContext(script, {
    location,
    window,
    URLSearchParams,
    crypto,
    performance,
    setTimeout: vi.fn(),
    clearTimeout: vi.fn(),
  });
  const editor = {
    textContent: text,
    querySelector: () => null,
    closest: () => ({ getAttribute: () => "session-one" }),
  };
  const event = {
    isTrusted: true,
    key: "Enter",
    target: { closest: () => editor },
    preventDefault: vi.fn(),
    stopImmediatePropagation: vi.fn(),
    ...options,
  };
  handlers.get("keydown")(event);
  if (location.assign.mock.calls[0]?.[0].includes("/mention?")) {
    expect(event.preventDefault).toHaveBeenCalledOnce();
    return "mention";
  }
  if (!location.assign.mock.calls.length || location.assign.mock.calls[0][0].includes("/prepare?")) {
    expect(event.preventDefault).not.toHaveBeenCalled();
    return;
  }
  handlers.get("keydown")(event);
  expect(location.assign).toHaveBeenCalledTimes(1);
  const url = new URL(location.assign.mock.calls[0][0], "http://127.0.0.1");
  expect(url.pathname).toBe("/__flux_graph__/quick");
  return JSON.parse(url.searchParams.get("request")!);
}

it("routes a folder request directly, decodes three images and creates a non-overlapping group in one undo step", async () => {
  const action = await localCommand("D:\\Pictures\\Samples 帮我把这的三张图放进来");
  expect(action).toMatchObject({
    name: "import_images",
    sessionId: "session-one",
    input: { folder: "D:\\Pictures\\Samples", expectedCount: 3 },
  });
  const { project, nodes, recordStep } = fixture();
  const add = vi.fn();
  Object.assign(project.stageManager, { add });
  mock.fs.readDir.mockResolvedValue(["z.jpeg", "10.PNG", "3.png", "skip.txt"].map((name) => ({ name, isFile: true })));
  mock.fs.stat.mockResolvedValue({ isFile: true, size: 20 });
  mock.fs.readFile.mockResolvedValue(new Uint8Array([1, 2]));
  const close = vi.fn();
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async () => ({ width: 1200, height: 800, close })),
  );
  try {
    await expect(runHarnessTool(action.name, action.input, approve)).resolves.toMatchObject({ created: 3 });
    expect(project.addAttachment).toHaveBeenCalledTimes(3);
    expect(mock.fs.readFile.mock.calls.map(([p]) => p.split("/").pop())).toEqual(["3.png", "10.PNG", "z.jpeg"]);
    expect(close).toHaveBeenCalledTimes(3);
    const rects: Rectangle[] = add.mock.calls.map(([n]) => n.collisionBox.getRectangle());
    expect(rects).toHaveLength(3);
    for (const [i, rect] of rects.entries()) {
      expect(rect.width).toBe(480);
      expect(rects.slice(i + 1).every((other) => !rect.isCollideWith(other))).toBe(true);
      expect(nodes.every((n) => !rect.isCollideWith(n.collisionBox.getRectangle()))).toBe(true);
    }
    expect(project.camera.resetByRectangle).toHaveBeenCalledOnce();
    expect(recordStep).toHaveBeenCalledOnce();
    expect(mock.invoke).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("leaves IME, questions, multiline instructions and untrusted input to the composer", async () => {
  expect(await localCommand("", { key: "@" })).toBe("mention");
  expect(await localCommand("引用 ", { key: "@" })).toBe("mention");
  expect(await localCommand("name", { key: "@" })).toBeUndefined();
  expect(await localCommand("", { key: "@", isComposing: true })).toBeUndefined();
  expect(await localCommand("关闭网格", { isComposing: true })).toBeUndefined();
  expect(await localCommand("关闭网格", { shiftKey: true })).toBeUndefined();
  expect(await localCommand("关闭网格", { isTrusted: false })).toBeUndefined();
  expect(await localCommand("如何关闭网格？")).toBeUndefined();
  expect(await localCommand("新建节点：A\n再建一张表")).toBeUndefined();
  expect(await localCommand("帮我把选中的节点改成红色")).toMatchObject({
    name: "edit_nodes",
    input: { apply: { scope: "selected", color: "#ff0000" } },
  });
  expect(await localCommand("多维表格新增单选列：进度")).toMatchObject({
    name: "edit_table",
    input: { add: [{ name: "进度", type: "select" }] },
  });
  expect(await localCommand("新建文件夹：归档")).toMatchObject({ name: "organize_tree", input: { folders: ["归档"] } });
});

it("checks the requested count, file path, cancellation, active document and decoding before adding anything", async () => {
  const { project, recordStep } = fixture();
  const args = { folder: "D:/Samples", expectedCount: 3 };
  await expect(runHarnessTool("import_images", { folder: "../maps" }, approve)).rejects.toThrow();
  await expect(runHarnessTool("import_images", args, async () => false)).rejects.toThrow("Cancelled");
  expect(mock.fs.readDir).not.toHaveBeenCalled();
  mock.fs.readDir.mockResolvedValue([{ name: "3.png", isFile: true }]);
  await expect(runHarnessTool("import_images", args, approve)).rejects.toThrow("匹配 1");
  expect(mock.fs.readFile).not.toHaveBeenCalled();
  mock.fs.stat.mockResolvedValue({ isFile: true, size: 20 });
  mock.fs.readFile.mockResolvedValue(new Uint8Array([1]));
  vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValue(new Error("bad image")));
  try {
    await expect(runHarnessTool("import_images", { paths: ["D:/bad.png"] }, approve)).rejects.toThrow("bad image");
  } finally {
    vi.unstubAllGlobals();
  }
  await expect(
    runHarnessTool("import_images", args, async () => {
      fixture();
      return true;
    }),
  ).rejects.toThrow("切换");
  expect(project.addAttachment).not.toHaveBeenCalled();
  expect(recordStep).not.toHaveBeenCalled();
});

it("imports UTF-8 lines and exports only selected text with exclusive create", async () => {
  const { project, nodes } = fixture();
  const add = vi.fn();
  Object.assign(project.stageManager, { add });
  mock.fs.stat.mockResolvedValue({ isFile: true, size: 20 });
  mock.fs.readFile.mockResolvedValue(new TextEncoder().encode("one\n\n二"));
  await expect(runHarnessTool("import_text", { path: "D:/a.md", splitLines: true }, approve)).resolves.toMatchObject({
    created: 2,
  });
  expect(add.mock.calls.map(([n]) => n.text)).toEqual(["one", "二"]);
  nodes[1].isSelected = true;
  const file = { write: vi.fn(async (data: Uint8Array) => data.length), close: vi.fn() };
  mock.fs.open.mockResolvedValue(file);
  await runHarnessTool("export_canvas", { path: "D:/b.txt", scope: "selected" }, approve);
  expect(mock.fs.open).toHaveBeenCalledWith("D:/b.txt", { write: true, createNew: true });
  expect(new TextDecoder().decode(file.write.mock.calls[0][0])).toBe("数字\n");
  expect(file.close).toHaveBeenCalledOnce();
  mock.fs.open.mockRejectedValueOnce(new Error("exists"));
  await expect(runHarnessTool("export_canvas", { path: "D:/b.txt" }, approve)).rejects.toThrow("exists");
  expect(file.write).toHaveBeenCalledOnce();
});

it("writes PNG data locally, handles short writes and keeps the image out of the model response", async () => {
  fixture();
  mock.invoke.mockResolvedValueOnce({ ok: true, value: { mimeType: "image/png", base64: "iVBORw==" } });
  const file = { write: vi.fn(async (data: Uint8Array) => Math.min(data.length, 2)), close: vi.fn() };
  mock.fs.open.mockResolvedValue(file);
  const result = await runHarnessTool("export_canvas", { path: "D:/canvas.png" }, approve);
  expect(result).toMatchObject({ success: true, bytes: 4 });
  expect(result).not.toHaveProperty("base64");
  expect(mock.invoke).toHaveBeenCalledWith("capture_canvas_image", { scope: "all", format: "png", maxDimension: 4096 });
  expect(file.write.mock.calls[1][0]).toEqual(new Uint8Array([78, 71]));
  expect(file.close).toHaveBeenCalledOnce();
});

it("rejects queued actions after a tab or workspace switch", () => {
  fixture();
  const first = captureHarnessTarget();
  expect(first()).toBe(true);
  fixture();
  expect(first()).toBe(false);
  const second = captureHarnessTarget();
  mock.workspace.root = "D:/other";
  expect(second()).toBe(false);
});

function sessionFixture() {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  };
  const graph = (id: string, path: string) => {
    const canvas = fixture();
    Object.assign(canvas.project, {
      id,
      title: path.split("/").at(-1),
      uri: { scheme: "file", fsPath: path, toString: () => path },
    });
    mock.tabs.push(canvas.project);
    return canvas;
  };
  return { storage, graph, sessions: new HarnessConversations(storage) };
}

it("never falls back to the foreground in global mode and allows a one-turn @ target", async () => {
  const { graph, sessions, storage } = sessionFixture();
  const a = graph("A", "d:/maps/a.prg");
  sessions.select("g", "A");
  sessions.start("g");
  sessions.select("g", "global");
  expect(sessions.capture("g")!.project).toBe(a.project);
  const restored = new HarnessConversations(storage);
  graph("B", "d:/maps/b.prg");
  expect(restored.selection("g")).toMatchObject({ fixed: "global", closed: false });
  restored.start("g");
  const target = restored.capture("g")!;
  expect(await runHarnessTool("flux_context", { include: ["tools"] }, approve, target)).toMatchObject({
    mode: "global",
    tools: expect.arrayContaining(["shortcuts", "organize_tree"]),
  });
  await expect(runHarnessTool("create_nodes", { texts: ["x"] }, approve, target)).rejects.toThrow("全局模式");
  await expect(runHarnessTool("flux_context", { include: ["outline"] }, approve, target)).rejects.toThrow("全局模式");
  await expect(runHarnessTool("shortcuts", { toCanvas: true }, approve, target)).rejects.toThrow("全局模式");
  await expect(runHarnessTool("app_settings", { topic: "drawing", toCanvas: true }, approve, target)).rejects.toThrow(
    "全局模式",
  );
  expect(mock.invoke).not.toHaveBeenCalled();
  const dispatchEvent = vi.fn();
  vi.stubGlobal("window", { dispatchEvent });
  try {
    const refs = await restored.references("g");
    insertReference(refs.find((r) => r.data.tabId === "A")!);
    restored.prepare("g", dispatchEvent.mock.calls[0][0].detail.split("]")[0].split("[")[1]);
    restored.start("g");
    expect(restored.capture("g")!.project).toBe(a.project);
    restored.start("g");
    expect(restored.capture("g")!.global).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps tree commands independent of a bound file closing, while pinning the workspace at submission", async () => {
  const { sessions, graph } = sessionFixture();
  graph("A", "d:/maps/map.prg");
  sessions.start("tree");
  const target = sessions.capture("tree", false, undefined, "organize_tree")!;
  expect(target.project).toBeUndefined();
  const { ticket } = (await runHarnessTool("organize_tree", {}, approve, target)) as { ticket: string };
  await expect(
    runHarnessTool(
      "organize_tree",
      { ticket, moveDirectPages: { from: ".", to: "files" } },
      async () => {
        mock.tabs = [];
        return true;
      },
      target,
    ),
  ).resolves.toMatchObject({ completed: 1 });
  await expect(runHarnessTool("create_nodes", { texts: ["x"] }, approve, sessions.capture("tree"))).rejects.toThrow(
    "关闭",
  );
  mock.workspace.root = "d:/elsewhere";
  await expect(
    runHarnessTool("organize_tree", {}, approve, sessions.capture("tree", false, undefined, "organize_tree")),
  ).rejects.toThrow("工作空间");
});

it("trashes ten numbered directories in a single request, keeping unrelated siblings and rejecting stale tickets", async () => {
  const paths = Array.from({ length: 10 }, (_, i) => "随笔/" + String(i + 1).padStart(2, "0"));
  const dirs = ["随笔", "随笔/1月", ...paths];
  mock.workspace.readTree.mockImplementation(async () =>
    dirs.map((path) => ({ kind: "dir", path: "d:/maps/" + path, children: [] as never[] })),
  );
  mock.workspace.createFolder.mockImplementation(async (base, name) => {
    dirs.push(name);
    return base + "/" + name;
  });
  const stale = await readQuick("organize_tree");
  dirs.push("其他");
  await expect(runHarnessTool("workspace_delete", { ticket: stale.ticket, paths }, approve)).rejects.toThrow();
  expect(mock.move).not.toHaveBeenCalled();
  const { ticket } = await readQuick("organize_tree");
  await expect(runHarnessTool("workspace_delete", { ticket, paths }, approve)).resolves.toMatchObject({
    deletedCount: 10,
  });
  expect(approve).toHaveBeenCalledOnce();
  expect(mock.workspace.createFolder).toHaveBeenCalledExactlyOnceWith("d:/maps", "回收站");
  expect(mock.move.mock.calls).toEqual(paths.map((path) => ["d:/maps/" + path, "d:/maps/回收站"]));
});

it("moves only the requested tree entries to trash with preview, collision handling and draft protection", async () => {
  const { sessions } = sessionFixture();
  sessions.select("files", "global");
  sessions.start("files");
  const run = (name: string, input = {}, review: () => Promise<boolean> = approve) =>
    runHarnessTool(name, input, review, sessions.capture("files", false, undefined, name));
  const dirs = ["随笔", "随笔/01", "随笔/02", "随笔/保留", "草稿", "回收站", "回收站/01"];
  mock.workspace.readTree.mockImplementation(async () => [
    ...dirs.map((path) => ({ kind: "dir", path: "d:/maps/" + path, children: [] as never[] })),
    { kind: "page", path: "d:/maps/旧.prg" },
  ]);
  mock.workspace.createFolder.mockImplementation(async (base, name) => {
    dirs.push(base.slice("d:/maps/".length) + "/" + name);
    return base + "/" + name;
  });
  const remove = async (paths: string[], review: () => Promise<boolean> = approve) => {
    const { ticket } = (await run("organize_tree")) as { ticket: string };
    return run("workspace_delete", { ticket, paths }, review);
  };
  for (const path of [".", "../随笔", "草稿", "回收站", "回收站/01"]) await expect(remove([path])).rejects.toThrow();
  await expect(remove(["随笔", "随笔/01"])).rejects.toThrow("嵌套");
  await expect(remove(["随笔/02"], async () => false)).rejects.toThrow("Cancelled");
  expect(mock.move).not.toHaveBeenCalled();
  await expect(remove(["随笔/01", "随笔/02", "旧.prg"])).resolves.toMatchObject({ completed: 4 });
  expect(mock.move.mock.calls).toEqual([
    ["d:/maps/随笔/01", "d:/maps/回收站/批次-1"],
    ["d:/maps/随笔/02", "d:/maps/回收站"],
    ["d:/maps/旧.prg", "d:/maps/回收站"],
  ]);
});

it("moves only loose pages into a child folder with no canvas open", async () => {
  const { sessions } = sessionFixture();
  sessions.select("files", "global");
  sessions.start("files");
  const run = (args: Record<string, unknown>) =>
    runHarnessTool("organize_tree", args, approve, sessions.capture("files"));
  const pages = ["test/a.prg", "test/b.prg", "test/草稿/c.prg", "other.prg"];
  mock.workspace.readTree.mockImplementation(async () => [
    ...["test", "test/草稿"].map((path) => ({ kind: "dir", path: "d:/maps/" + path, children: [] as never[] })),
    ...pages.map((path) => ({ kind: "page", path: "d:/maps/" + path })),
  ]);
  const { ticket } = (await run({})) as { ticket: string };
  expect(await run({ ticket, moveDirectPages: { from: "test", to: "test/草稿" } })).toMatchObject({ completed: 2 });
  expect(mock.move.mock.calls.map(([p]) => p)).toEqual(["d:/maps/test/a.prg", "d:/maps/test/b.prg"]);
});

it("keeps duplicate names distinct and blocks an expired @ reference or a rebind to another tab", async () => {
  const { graph, sessions } = sessionFixture();
  const a = graph("A", "file:///first/Map.prg");
  a.nodes[1].text = a.nodes[0].text;
  Object.assign(a.project.stageManager, {
    getSections: () => [],
    get: (id: string) => a.nodes.find((n) => n.uuid === id),
  });
  const options = await sessions.references("refs");
  const nodes = options.filter((item) => item.kind === "node");
  expect(nodes[0].label).not.toEqual(nodes[1].label);
  expect(options.map((r) => r.kind)).toEqual(expect.arrayContaining(["folder", "page", "canvas", "node"]));
  const dispatchEvent = vi.fn();
  vi.stubGlobal("window", { dispatchEvent });
  try {
    insertReference(nodes[0]);
    const draft = dispatchEvent.mock.calls[0][0].detail;
    const token = draft.match(/@Flux\[([^\]]+)\]/)[1];
    sessions.prepare("refs", token);
    sessions.start("refs");
    expect(sessions.capture("refs")?.valid()).toBe(true);
    graph("B", "file:///second/Map.prg");
    sessions.select("refs", "B");
    sessions.prepare("refs", token);
    sessions.start("refs");
    expect(() => sessions.capture("refs")).toThrow("引用失效");
    sessions.prepare("refs", "missing");
    sessions.start("refs");
    expect(() => sessions.capture("refs")).toThrow("引用失效");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps a canvas selection scoped even with full access and blocks generic write fallbacks", async () => {
  const { graph, sessions } = sessionFixture();
  const { nodes, project, recordStep } = graph("A", "file:///first/Map.prg");
  mock.settings.aiHarnessFullAccess = true;
  nodes[1].isSelected = true;
  Object.assign(project.stageManager, { getSelectedStageObjects: () => nodes.filter((n) => n.isSelected) });
  const dispatchEvent = vi.fn();
  vi.stubGlobal("window", { dispatchEvent });
  try {
    insertReference({
      kind: "selection",
      label: "selected node",
      data: { selectedOnly: true },
      valid: (owner) => owner === project,
    });
    const token = dispatchEvent.mock.calls[0][0].detail.match(/@Flux\[([^\]]+)\]/)[1];
    sessions.prepare("canvas", token);
    sessions.start("canvas");
    const bound = sessions.capture("canvas")!;
    const run = (name: string, input: Record<string, unknown>) => runHarnessTool(name, input, approve, bound);
    await expect(run("edit_nodes", { apply: { scope: "all", prefix: "bad" } })).rejects.toThrow("画布选区");
    await expect(run("clear_edges", { scope: "all" })).rejects.toThrow("画布选区");
    await expect(run("expand_branch", { parent: "other" })).rejects.toThrow("画布选区");
    await expect(run("design_canvas", {})).rejects.toThrow("画布选区");
    await expect(run("classify_canvas", {})).rejects.toThrow("画布选区");
    await expect(run("select_objects", { projectId: "A", refs: ["n2"], clearOthers: true })).rejects.toThrow(
      "画布选区",
    );
    await expect(run("delete_nodes", { projectId: "A", refs: ["n1"] })).rejects.toThrow("画布选区");
    expect(mock.invoke).not.toHaveBeenCalled();
    expect(recordStep).not.toHaveBeenCalled();
    await expect(run("edit_nodes", { apply: { scope: "selected", prefix: "ok-" } })).resolves.toMatchObject({
      updated: 1,
    });
    expect(nodes.map((n) => n.text)).toEqual(labels.map((t, i) => (i === 1 ? "ok-" : "") + t));
    nodes[2].isSelected = true;
    await expect(run("edit_nodes", { selectedOnly: true })).rejects.toThrow("选区已变化");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps a tool selection in its own turn, tolerates reordering and refuses manual changes during flush", async () => {
  const { graph, sessions } = sessionFixture();
  const { nodes, project } = graph("A", "file:///first/Map.prg");
  let live = [nodes[0]];
  Object.assign(project.stageManager, { getSelectedStageObjects: () => live });
  sessions.start("a");
  sessions.start("b");
  const captured = sessions.capture("a")!;
  const select = () =>
    runHarnessTool("select_objects", { projectId: "A", refs: ["n2", "n3"], clearOthers: true }, approve, captured);
  const apply = (manual: boolean) => {
    mock.invoke.mockImplementationOnce(async (...args: unknown[]) => {
      const snapshot = args[4] as (ids: Set<string>) => void;
      live = [nodes[1], nodes[2]];
      snapshot(new Set(live.map((n) => n.uuid)));
      if (manual) live = [nodes[4]];
      return { ok: true, value: { selectedCount: 2 } };
    });
  };
  apply(false);
  await select();
  live.reverse();
  expect(sessions.capture("a")!.selectionValid()).toBe(true);
  expect(sessions.capture("b")!.selectionValid()).toBe(false);
  await expect(runHarnessTool("get_selected_refs", { projectId: "A" }, approve, sessions.capture("b"))).rejects.toThrow(
    "选区已变化",
  );
  apply(true);
  await expect(select()).rejects.toThrow("再次变化");
  await expect(select()).rejects.toThrow("选区已变化");
  expect(mock.invoke).toHaveBeenCalledTimes(2);
});

it("isolates simultaneous window bindings and invalidates undo after a peer revision", async () => {
  const a = sessionFixture();
  const first = a.graph("A", "file:///first/Map.prg");
  const b = sessionFixture();
  const second = b.graph("B", "file:///second/Map.prg");
  a.sessions.select("same", "A");
  b.sessions.select("same", "B");
  a.sessions.start("same");
  b.sessions.start("same");
  const undo = vi.fn();
  Object.assign(first.project, {
    v3Revision: 1,
    stageRevision: 1,
    docCommandBus: {
      flush: vi.fn(),
      markGeometryDirty: vi.fn(),
      undo,
      getHistoryState: () => ({ undoCursor: first.recordStep.mock.calls.length, canUndo: true }),
      isSingleHistoryAppend: (before: number, after: number) => after === before + 1,
    },
  });
  const target = a.sessions.capture("same")!;
  const input = { apply: { scope: "all", prefix: "edited-" } };
  const report = vi.fn();
  await expect(runHarnessTool("edit_nodes", input, async () => false, target, report)).rejects.toThrow("Cancelled");
  expect(report.mock.calls[0][0].status).toBe("cancelled");
  expect(first.recordStep).not.toHaveBeenCalled();
  mock.settings.aiHarnessFullAccess = true;
  await runHarnessTool("edit_nodes", input, async () => false, target, report);
  expect(report.mock.calls[1][0]).toMatchObject({ status: "ok", count: labels.length });
  expect(second.nodes[0].text).toBe(labels[0]);
  Object.assign(first.project, { v3Revision: 2 });
  await expect(report.mock.calls[1][0].undo()).rejects.toThrow("画布已变化");
  expect(undo).not.toHaveBeenCalled();
  target.controller.abort();
  expect(b.sessions.capture("same")?.valid()).toBe(true);
});

it("pins the first submitted canvas for subsequent messages and local commands", async () => {
  const { graph, sessions } = sessionFixture();
  const a = graph("A", "file:///first/Map.prg");
  expect(sessions.selection("one")).toMatchObject({ fixed: "", title: "Map.prg" });
  sessions.prepare("one");
  expect(() => sessions.capture("one")).toThrow("尚未收到");
  const b = graph("B", "file:///second/Map.prg");
  sessions.start("one");
  sessions.start("two");
  const first = sessions.capture("one")!;
  expect(first.project).toBe(a.project);
  expect(sessions.selection("one").fixed).toBe("A");
  expect(sessions.capture("one", true)?.project).toBe(a.project);
  expect(sessions.capture("two")?.project).toBe(b.project);
  await expect(runHarnessTool("flux_context", {}, approve, first)).resolves.toMatchObject({ projectId: "A" });
  const { ticket } = (await runHarnessTool("edit_nodes", {}, approve, first)) as { ticket: string };
  await runHarnessTool("edit_nodes", { ticket, changes: [{ ids: [1], text: "first only" }] }, approve, first);
  expect(a.nodes[0].text).toBe("first only");
  expect(b.nodes[0].text).toBe(labels[0]);
  await expect(runHarnessTool("edit_text_node", { projectId: "B" }, approve, first)).rejects.toThrow("target canvas");
  expect(mock.invoke).not.toHaveBeenCalled();
  sessions.prepare("one");
  sessions.start("one");
  expect(sessions.capture("one")?.project).toBe(a.project);
});

it("follows until the first local or model message, then persists manual changes independently", () => {
  const { graph, sessions, storage } = sessionFixture();
  const a = graph("A", "file:///first/Map.prg");
  expect(sessions.selection("two")).toMatchObject({ fixed: "", title: "Map.prg" });
  const b = graph("B", "file:///second/Other.prg");
  expect(sessions.selection("two")).toMatchObject({ fixed: "", title: "Other.prg" });
  sessions.select("one", "A");
  expect(sessions.selection("one").fixed).toBe("A");
  expect(sessions.capture("two", true)?.project).toBe(b.project);
  const restored = new HarnessConversations(storage);
  mock.focused = a.project;
  expect(restored.capture("two", true)?.project).toBe(b.project);
  restored.start("one");
  expect(restored.capture("one")?.project).toBe(a.project);
  restored.select("one", "");
  expect(restored.selection("one").fixed).toBe("A");
  restored.select("one", "B");
  expect(restored.capture("one", true)?.project).toBe(b.project);
  expect(restored.capture("one")?.project).toBe(a.project);
  restored.prepare("one");
  restored.start("one");
  expect(restored.capture("one")?.project).toBe(b.project);
  expect(new HarnessConversations(storage).selection("one").fixed).toBe("B");
});

it("persists bindings by exact file URI and refuses a closed or replaced tab during review", async () => {
  const { graph, sessions, storage } = sessionFixture();
  const a = graph("A", "file:///first/Map.prg");
  sessions.select("one", "A");
  sessions.start("one");
  const target = sessions.capture("one")!;
  const b = graph("B", "file:///second/Map.prg");
  await expect(
    runHarnessTool(
      "import_text",
      { path: "D:/note.txt" },
      async () => {
        mock.tabs = [b.project];
        return true;
      },
      target,
    ),
  ).rejects.toThrow("切换");
  expect(mock.fs.readFile).not.toHaveBeenCalled();
  const restored = new HarnessConversations(storage);
  restored.start("one");
  expect(restored.capture("one")?.valid()).toBe(false);
  await expect(runHarnessTool("flux_context", {}, approve, restored.capture("one"))).rejects.toThrow("关闭");
  const reopened = graph("C", "file:///first/Map.prg");
  expect(restored.capture("one")?.project).toBe(reopened.project);
  expect(target.valid()).toBe(false);
  expect(a.recordStep).not.toHaveBeenCalled();
});

it("keeps the original workspace table and refuses changes to a different workspace", async () => {
  const { sessions, graph } = sessionFixture();
  const table = {
    id: "T",
    title: "table",
    isWorkspaceTableTab: true,
    dataSource: { getActiveView: () => ({ id: "view" }) },
  };
  mock.tabs.push(table);
  mock.focused = table;
  sessions.start("table-chat");
  graph("A", "file:///first/Map.prg");
  const target = sessions.capture("table-chat")!;
  await expect(runHarnessTool("flux_context", {}, approve, target)).resolves.toMatchObject({
    viewId: "view",
    projectId: undefined,
  });
  await expect(runHarnessTool("create_nodes", { texts: ["test"] }, approve, target)).rejects.toThrow("画布");
  mock.workspace.root = "d:/other";
  expect(target.valid()).toBe(false);
});

it.each(["current_folder", "workspace", "fullscreen"] as const)(
  "pins %s queries, selection and writes to the submitted view",
  async (mode) => {
    const { sessions, graph } = sessionFixture();
    const { project } = graph("A", "file:///d:/maps/A.prg");
    const selection = new StageTableSelectionStore();
    selection.setState({
      ...EMPTY_TABLE_SELECTION,
      mode: "cells",
      cells: new Set(["row\0count"]),
      activeCell: { rowId: "row", colId: "count" },
    });
    const scope = mode === "current_folder" ? { kind: "folders", paths: ["notes"] } : { kind: "all", paths: [] };
    const source = {
      getScope: () => scope,
      getWorkspaceDocs: () => [{ docId: "doc", absPath: "d:/maps/notes/one.prg" }],
      getActiveView: () => ({ id: "view", name: "Test", type: "table" }),
      getSort: () => null,
      getFilters: () => [{ columnId: "count" }],
      getFilterGroup: () => null,
      getColumns: () => [{ id: "count", type: "number", name: "Count" }],
      queryPage: vi.fn(async () => ({
        rows: [{ uuid: "row", docId: "doc", primaryText: "item", tableFields: {} }],
        totalCount: 1,
      })),
      updateRowCustomFields: vi.fn(async () => true),
    };
    if (mode === "fullscreen") {
      mock.focused = { id: "T", title: "Table", isWorkspaceTableTab: true, dataSource: source };
      mock.tabs.push(mock.focused);
    }
    const release = registerTablePanel(mode === "fullscreen" ? source : project, {
      mode,
      source: source as never,
      selection,
      root: mock.workspace.root,
    });
    sessions.prepare("chat");
    graph("B", "file:///d:/maps/B.prg");
    sessions.start("chat");
    const run = (name: string, input = {}) => runHarnessTool(name, input, approve, sessions.capture("chat"));
    await expect(run("flux_context", { include: ["table"] })).resolves.toMatchObject({
      viewId: "view",
      table: { mode, scope, selection: { cells: [{ rowId: "row", colId: "count" }] } },
    });
    const page = (await run("edit_table")) as { ticket: string };
    expect(page).toMatchObject({ workspace: true, rows: [{ uuid: "row", docId: "doc" }] });
    expect(source.queryPage).toHaveBeenCalledWith(expect.objectContaining({ filters: source.getFilters() }));
    await run("edit_table", { ticket: page.ticket, updates: [{ rows: [1], cells: { Count: 5 } }] });
    expect(source.updateRowCustomFields).toHaveBeenCalledWith("row", { count: 5 }, "doc");
    await expect(run("locate_table_row", { uuid: "row", docId: "wrong" })).rejects.toThrow("当前页");
    expect(jump).not.toHaveBeenCalled();
    await run("locate_table_row", { uuid: "row", docId: "doc" });
    expect(jump).toHaveBeenCalledWith("d:/maps/notes/one.prg", "row");
    const ticket = ((await run("edit_table")) as { ticket: string }).ticket;
    mock.settings.viewerMode = true;
    await expect(run("edit_table", { ticket, updates: [{ rows: [1], cells: { Count: 7 } }] })).rejects.toThrow(
      "Read-only",
    );
    mock.settings.viewerMode = false;
    expect(source.updateRowCustomFields).toHaveBeenCalledOnce();
    await expect(run("table_add_column", { projectId: "A" })).rejects.toThrow("工作空间");
    expect(mock.invoke).not.toHaveBeenCalled();
    scope.paths.push("other");
    await expect(run("edit_table")).rejects.toThrow("表格");
    release();
    await expect(run("edit_table")).rejects.toThrow("表格");
  },
);

it("rejects an entire batch outside the submitted cells and validates view permissions", async () => {
  const { sessions, graph } = sessionFixture();
  const { project } = graph("A", "file:///d:/maps/A.prg");
  const selection = new StageTableSelectionStore();
  selection.setState({ ...EMPTY_TABLE_SELECTION, mode: "cells", cells: new Set(["row1\0score"]) });
  const view = { id: "view", type: "table", name: "Results", visibleColumnIds: ["name", "score"] };
  const updateRowsCustomFields = vi.fn(() => ["row1"]);
  const renameView = vi.fn((_id: string, name: string) => {
    view.name = name;
  });
  Object.assign(project, {
    stageTable: {
      getActiveView: () => view,
      getViews: () => [view],
      getColumns: () => [
        { id: "score", type: "number", name: "Score" },
        { id: "note", type: "text", name: "Note" },
      ],
      getRows: () =>
        ["row1", "row2"].map((uuid) => ({
          uuid,
          primaryText: uuid,
          tableFields: { score: 3, note: "unselected note" },
        })),
      updateRowsCustomFields,
      renameView,
    },
  });
  const source = new SingleFileTableSource(project as never);
  const release = registerTablePanel(project, { mode: "current_doc", source, selection, root: null });
  const dispatchEvent = vi.fn();
  vi.stubGlobal("window", { dispatchEvent });
  try {
    insertReference({
      kind: "table",
      label: "Score",
      data: { selectedOnly: true },
      valid: (owner, _, panel) => owner === project && panel?.selection === selection.getState(),
    });
    const token = dispatchEvent.mock.calls[0][0].detail.match(/@Flux\[([^\]]+)\]/)[1];
    sessions.prepare("cell-reference", token);
    sessions.start("cell-reference");
    const bound = sessions.capture("cell-reference");
    await expect(runHarnessTool("edit_table", {}, approve, bound)).rejects.toThrow("selectedOnly");
    await expect(runHarnessTool("table_update_cells", {}, approve, bound)).rejects.toThrow("selectedOnly");
    await expect(
      runHarnessTool("edit_nodes", { apply: { scope: "all", prefix: "bad" } }, approve, bound),
    ).rejects.toThrow("selectedOnly");
    await expect(runHarnessTool("table_query_rows", {}, approve, bound)).rejects.toThrow("selectedOnly");
    const page = await runHarnessTool("edit_table", { selectedOnly: true }, approve, bound);
    expect(page).toMatchObject({ rows: [{ id: 1, selectedColumnIds: ["score"], cells: { Score: 3 } }] });
    expect(JSON.stringify(page)).not.toContain("unselected note");
    expect(JSON.stringify(page)).not.toContain("row2");
    const { tools } = (await runHarnessTool("flux_context", { include: ["tools"] }, approve, bound)) as {
      tools: string[];
    };
    expect(tools).toContain("edit_table");
    expect(tools).not.toContain("edit_nodes");
    expect(tools).not.toContain("table_query_rows");
  } finally {
    vi.unstubAllGlobals();
  }
  sessions.start("edit");
  const target = sessions.capture("edit");
  const cells = (args = {}) => runHarnessTool("edit_table", { selectedOnly: true, ...args }, approve, target);
  const read = (await cells()) as { ticket: string };
  expect(read).toMatchObject({ rows: [{ selectedColumnIds: ["score"] }] });
  await expect(cells({ ticket: read.ticket, updates: [{ rows: [1, 2], cells: { Score: 7 } }] })).rejects.toThrow(
    "选区",
  );
  expect(updateRowsCustomFields).not.toHaveBeenCalled();
  const fresh = (await cells()) as { ticket: string };
  await cells({ ticket: fresh.ticket, updates: [{ rows: [1], cells: { Score: 7 } }] });
  expect(updateRowsCustomFields).toHaveBeenCalledWith([{ uuid: "row1", patch: { score: 7 } }]);
  const { ticket } = (await runHarnessTool("manage_views", {}, approve, target)) as { ticket: string };
  const review = vi.fn(async () => false);
  const rename = () => runHarnessTool("manage_views", { ticket, rename: "New" }, review, target);
  mock.settings.viewerMode = true;
  await expect(rename()).rejects.toThrow("Read-only");
  mock.settings.viewerMode = false;
  await expect(rename()).rejects.toThrow("Cancelled");
  expect(renameView).not.toHaveBeenCalled();
  mock.settings.aiHarnessFullAccess = true;
  await rename();
  expect(review).toHaveBeenCalledOnce();
  expect(view.name).toBe("New");
  await expect(rename()).rejects.toThrow("凭据");
  selection.setState({ ...EMPTY_TABLE_SELECTION, mode: "cells", cells: new Set(["row2\0score"]) });
  sessions.start("second-row");
  const second = sessions.capture("second-row");
  const page = await runHarnessTool("edit_table", { selectedOnly: true }, approve, second);
  expect(page).toMatchObject({ rows: [{ id: 2, uuid: "row2", selectedColumnIds: ["score"] }] });
  release();
});

it("can open the same dock after submitting, but rejects a changed filter or selection before writing", async () => {
  const { sessions, graph } = sessionFixture();
  const { project, nodes } = graph("A", "file:///first/A.prg");
  const filters: string[] = [];
  const selected = [nodes[0]];
  const addCustomColumn = vi.fn(() => ({ id: "p", name: "Progress", type: "text" }));
  Object.assign(project, {
    stageTable: {
      getActiveView: () => ({ id: "v", type: "table" }),
      getFilters: () => filters,
      getColumns: () => [],
      addCustomColumn,
    },
  });
  Object.assign(project.stageManager, { getSelectedStageObjects: () => selected });
  sessions.start("chat");
  const release = registerTablePanel(project, {
    mode: "current_doc",
    source: new SingleFileTableSource(project as never),
    selection: new StageTableSelectionStore(),
    root: null,
  });
  const add = () =>
    runHarnessTool("edit_table", { add: [{ name: "Progress", type: "text" }] }, approve, sessions.capture("chat"));
  await expect(add()).resolves.toMatchObject({ added: 1 });
  filters.push("changed");
  await expect(add()).rejects.toThrow("表格");
  expect(addCustomColumn).toHaveBeenCalledOnce();
  selected[0] = nodes[1];
  await expect(
    runHarnessTool("delete_selected_nodes", { projectId: "A" }, approve, sessions.capture("chat")),
  ).rejects.toThrow("选区");
  expect(mock.invoke).not.toHaveBeenCalled();
  release();
});

it("keeps the submitted canvas table and selection when another tab takes over the dock", async () => {
  const { sessions, graph } = sessionFixture();
  const { project } = graph("A", "file:///first/A.prg");
  const selection = new StageTableSelectionStore();
  selection.setState({ ...EMPTY_TABLE_SELECTION, mode: "rows", rowIds: new Set(["r1"]) });
  const source = {
    getActiveView: () => ({ id: "view", type: "table" }),
    getFilters: () => [],
    getFilterGroup: () => null,
    getSort: () => null,
    getColumns: () => [],
    getDocId: () => "docA",
    queryPage: async () => ({ rows: [{ uuid: "r1", primaryText: "one", tableFields: {} }], totalCount: 1 }),
    jumpToNode: vi.fn(),
  };
  const release = registerTablePanel(project, { mode: "current_doc", source: source as never, selection, root: null });
  sessions.prepare("chat");
  graph("B", "file:///other/B.prg");
  release();
  sessions.start("chat");
  const target = sessions.capture("chat")!;
  const context = await runHarnessTool("flux_context", { include: ["table", "tree"], limit: 1 }, approve, target);
  expect(context).toMatchObject({
    projectId: "A",
    activeTab: { tabId: "B" },
    table: { mode: "current_doc", selection: { rowIds: ["r1"] } },
    tree: { total: 2, nextOffset: 1 },
  });
  await runHarnessTool("locate_table_row", { uuid: "r1" }, approve, target);
  expect(source.jumpToNode).toHaveBeenCalledWith("docA", "r1");
});

it("stops a superseded or cancelled turn, including during review, without affecting the next message", async () => {
  const { sessions, graph } = sessionFixture();
  graph("A", "file:///first/A.prg");
  sessions.start("chat", "old");
  const first = sessions.capture("chat", false, "old")!;
  sessions.start("chat");
  expect(() => sessions.capture("chat", false, "old")).toThrow("任务已更换");
  await expect(runHarnessTool("edit_settings", { showGrid: false }, approve, first)).rejects.toThrow("Cancelled");
  const second = sessions.capture("chat")!;
  await expect(
    runHarnessTool(
      "edit_settings",
      { showGrid: false },
      async () => {
        second.controller.abort();
        return true;
      },
      second,
    ),
  ).rejects.toThrow("Cancelled");
  expect(mock.settings.showGrid).toBe(true);
  sessions.start("chat");
  await expect(
    runHarnessTool("flux_context", { include: ["recent"] }, approve, sessions.capture("chat")),
  ).resolves.toMatchObject({ recent: [{ status: "cancelled" }, { status: "cancelled" }] });
});

it("keeps partial file operations traceable after an interruption", async () => {
  const { sessions, graph } = sessionFixture();
  graph("A", "file:///first/A.prg");
  sessions.start("tree");
  const target = sessions.capture("tree")!;
  const tree = await mock.workspace.readTree();
  mock.workspace.createFolder
    .mockImplementationOnce(async () => {
      mock.workspace.readTree.mockImplementation(async () => [
        ...tree,
        { kind: "dir", path: "d:/maps/one", children: [] },
      ]);
      return "d:/maps/one";
    })
    .mockRejectedValueOnce(new Error("busy"));
  await expect(runHarnessTool("organize_tree", { folders: ["one", "two", "three"] }, approve, target)).rejects.toThrow(
    /已执行 1.*busy/,
  );
  await expect(runHarnessTool("flux_context", { include: ["recent"] }, approve, target)).resolves.toMatchObject({
    recent: [
      {
        status: "failed",
        count: 1,
        steps: [
          { target: "one", status: "ok" },
          { target: "two", status: "failed" },
          { target: "three", status: "pending" },
        ],
      },
    ],
  });
  const { interrupted } = (await runHarnessTool("organize_tree", {}, approve, target)) as {
    interrupted: { resume: string; canResume: boolean };
  };
  expect(interrupted.canResume).toBe(true);
  const resume = { resume: interrupted.resume };
  const current = await mock.workspace.readTree();
  mock.workspace.readTree.mockImplementation(async () => current);
  current.push({ kind: "page", path: "d:/maps/else.prg" });
  await expect(runHarnessTool("organize_tree", resume, approve, target)).rejects.toThrow("续跑");
  current.pop();
  await expect(runHarnessTool("organize_tree", resume, async () => false, target)).rejects.toThrow("Cancelled");
  mock.workspace.createFolder.mockImplementation(async (root: string, name: string) => {
    current.push({ kind: "dir", path: root + "/" + name, children: [] });
    return root + "/" + name;
  });
  await expect(runHarnessTool("organize_tree", resume, approve, target)).resolves.toMatchObject({ completed: 3 });
  expect(mock.workspace.createFolder.mock.calls.map((c) => c[1])).toEqual(["one", "two", "two", "three"]);
  await expect(runHarnessTool("organize_tree", resume, approve, target)).rejects.toThrow("续跑");
});

it("does not replay an ambiguous file operation after the disk changed before the error", async () => {
  const tree = await mock.workspace.readTree();
  mock.workspace.readTree.mockImplementation(async () => tree);
  mock.workspace.createFolder.mockImplementation(async () => {
    tree.push({ kind: "dir", path: "d:/maps/D", children: [] });
    throw new Error("index failure");
  });
  await expect(runHarnessTool("organize_tree", { folders: ["D"] }, approve)).rejects.toThrow("index failure");
  await expect(runHarnessTool("organize_tree", {}, approve)).resolves.toMatchObject({
    interrupted: { canResume: false, steps: [{ status: "partial", actual: "d:/maps/D" }] },
  });
});

it("preflights nested paths, protected binding and child-page directories", async () => {
  const { graph, sessions } = sessionFixture();
  graph("A", "d:/maps/map.prg");
  sessions.start("archive");
  const run = (input: Record<string, unknown>) =>
    runHarnessTool("organize_tree", input, approve, sessions.capture("archive"));
  for (const input of [
    { folders: ["./bad"] },
    { folders: ["files/../bad"] },
    { pages: ["/bad.prg"] },
    { pages: ["files/aux.prg"] },
    { pages: ["files/bad.prg.prg"] },
    { folders: ["Files"] },
    { renames: { "map.prg": "Other" } },
    { copies: [{ paths: ["files"], to: "files" }] },
  ])
    await expect(run(input)).rejects.toThrow();
  await expect(run({ folders: ["map"], moves: [{ paths: ["map.prg"], to: "files" }] })).rejects.toThrow("子目录");
  expect(approve).not.toHaveBeenCalled();
});

function knowledgeFixture() {
  const { graph, sessions } = sessionFixture();
  const { project, nodes, recordStep } = graph("A", "d:/maps/map.prg");
  const live = nodes[0];
  const selected = [live];
  Object.assign(live, { details: [{ text: "original" }] });
  Object.assign(project.stageManager, {
    get: (uuid: string) => nodes.find((n) => n.uuid === uuid),
    isHiddenByBranchCollapse: () => false,
    getSelectedEntities: () => selected,
    getSelectedStageObjects: () => selected,
  });
  const row = { uuid: live.uuid, primaryText: live.text, kind: "text", parents: [], children: [], outer: null };
  Object.assign(project, {
    v3DocId: "A",
    flushV3Persist: vi.fn(),
    stageTable: {
      notifyChange: vi.fn(),
      getDataRevision: () => 0,
      getRows: () => [{ ...row, entity: live, primaryText: live.text }],
    },
  });
  const docs = ["map.prg", "other.prg"].map((relPath, i) => ({
    docId: i ? "B" : "A",
    relPath,
    absPath: "d:/maps/" + relPath,
    revision: 1,
  }));
  mock.docs.mockResolvedValue(docs);
  mock.workspace.readTree.mockImplementation(async () => docs.map((d) => ({ kind: "page", path: d.absPath })));
  mock.indexedRows.mockResolvedValue({ totalCount: 1, rows: [{ ...row, docId: "B" }] });
  sessions.start("analysis");
  const target = sessions.capture("analysis")!;
  const read = async (input: Record<string, unknown> = { scope: "workspace" }) =>
    (await runHarnessTool("workspace_knowledge", input, approve, target)) as {
      nodes: { source: string; docId: string; link: string }[];
      duplicates: string[][];
      nextOffset: number | null;
    };
  const write = (source: string, review = approve) =>
    runHarnessTool(
      "workspace_report",
      {
        destination: "details",
        title: "Summary",
        uuid: live.uuid,
        claims: [{ kind: "inference", text: "Check this", sources: [source] }],
      },
      review,
      target,
    );
  return { read, write, live, recordStep, selected, docs, graph, sessions };
}

it("paginates live and indexed rows and keeps equal UUIDs in separate documents distinct", async () => {
  const { read } = knowledgeFixture();
  const all = await read();
  expect(all.nodes.map((n) => n.docId)).toEqual(["A", "B"]);
  expect(all.duplicates).toEqual([all.nodes.map((n) => n.source)]);
  expect(mock.indexedRows).toHaveBeenCalledWith(expect.objectContaining({ scope: { kind: "docs", paths: ["B"] } }));
  const first = await read({ scope: "workspace", limit: 1 });
  expect(first.nextOffset).toBe(1);
  expect((await read({ scope: "workspace", offset: 1, limit: 1 })).nodes[0].link).toContain("&doc=B&target=1");
  expect((await read({ scope: "page", path: "map.prg" })).nodes).toHaveLength(1);
  await expect(read({ scope: "workspace", path: "map.prg" })).rejects.toThrow("范围");
  mock.hits.mockResolvedValue([{ docId: "A", relPath: "map.prg" }]);
  await expect(read({ scope: "page", path: "other.prg", query: "test" })).rejects.toThrow("范围");
});

it("requires original evidence and review, appends details once and preserves the original", async () => {
  const { read, write, recordStep, live } = knowledgeFixture();
  mock.settings.viewerMode = true;
  const source = (await read()).nodes[1].source;
  await expect(write(source)).rejects.toThrow("Read-only");
  mock.settings.viewerMode = false;
  await expect(write("made-up.1")).rejects.toThrow("source");
  await expect(
    write(
      source,
      vi.fn(async () => false),
    ),
  ).rejects.toThrow("Cancelled");
  await expect(write(source)).resolves.toMatchObject({ updated: 1 });
  expect(live.details[0]).toEqual({ text: "original" });
  expect(JSON.stringify(live.details)).toContain("doc=B&target=1");
  await expect(write(source)).rejects.toThrow("source");
  expect(recordStep).toHaveBeenCalledOnce();
});

it("rejects stale workspace data, changed selection, closed target and manual rebinding on later turns", async () => {
  const { read, write, recordStep, live, selected, graph, sessions } = knowledgeFixture();
  const selection = (await read({ scope: "selection" })).nodes[0].source;
  selected.pop();
  await expect(write(selection)).rejects.toThrow("选区");
  const source = (await read()).nodes[0].source;
  await expect(
    write(
      source,
      vi.fn(async () => {
        live.text = "edited";
        return true;
      }),
    ),
  ).rejects.toThrow("来源内容变化");
  graph("B", "d:/maps/other.prg");
  sessions.select("analysis", "B");
  const fresh = (await read({ scope: "page", path: "map.prg" })).nodes[0].source;
  mock.tabs = mock.tabs.slice(1);
  await expect(write(fresh)).rejects.toThrow("关闭");
  sessions.start("analysis");
  await expect(
    runHarnessTool(
      "workspace_report",
      { destination: "canvas", title: "Summary", claims: [{ kind: "fact", text: "x", sources: [fresh] }] },
      approve,
      sessions.capture("analysis"),
    ),
  ).rejects.toThrow("source");
  expect(recordStep).not.toHaveBeenCalled();
});

it("preflights linked branches and rolls back all insertions after a failed connection", async () => {
  const { nodes, edges, project, recordStep } = fixture();
  const [root, spoke] = nodes;
  Object.assign(project, { v3DocId: "document" });
  edges.push({ source: root, target: spoke });
  const original = nodes.slice();
  Object.assign(project.stageManager, {
    isHiddenByBranchCollapse: () => false,
    add: (node: TextNode) => nodes.push(node),
    delete: (item: unknown) => {
      if (item instanceof TextNode) nodes.splice(nodes.indexOf(item), 1);
      else
        edges.splice(
          edges.findIndex((e) => e === item),
          1,
        );
    },
  });
  let connected = 0;
  Object.assign(project.nodeConnector, {
    connectConnectableEntity: (source: TextNode, target: TextNode) => {
      if (connected++) return undefined;
      const edge = { source, target };
      edges.push(edge);
      return edge;
    },
  });
  const run = (doc: string) =>
    runHarnessTool("expand_branch", { parent: `prg://open?doc=${doc}&target=${root.uuid}`, perChild: 3 }, approve);
  await expect(run("other")).rejects.toThrow("绑定画布");
  Object.assign(spoke, { locked: true });
  await expect(run("document")).rejects.toThrow("锁定");
  Object.assign(spoke, { locked: false });
  await expect(run("document")).rejects.toThrow("创建分支连线");
  expect(nodes).toEqual(original);
  expect(edges).toEqual([{ source: root, target: spoke }]);
  expect(recordStep).not.toHaveBeenCalled();
});

it("arranges existing or supplied children locally and leaves content generation to the model", async () => {
  expect(await localCommand("整理选中节点的思维导图")).toMatchObject({
    name: "expand_branch",
    input: { reflow: true },
  });
  expect(await localCommand("重排「网络」的思维导图")).toMatchObject({
    name: "expand_branch",
    input: { parent: "网络", reflow: true },
  });
  expect(await localCommand("不要整理选中节点的思维导图")).toBeUndefined();
  expect(await localCommand("把刚才生成的copilot梗图整理进一个表头节点")).toMatchObject({
    name: "header_table",
    input: { from: "copilot梗图" },
  });
  expect(await localCommand("把选中的思维导图整理成一个表格节点")).toMatchObject({
    name: "header_table",
    input: { from: "selected" },
  });
  expect(await localCommand("不要把选中的思维导图整理成一个表头节点")).toBeUndefined();
  expect(await localCommand("把选中的思维导图整理进一个仪表节点")).toBeUndefined();
  expect(await localCommand("整理「狗的智商排名」的子节点")).toMatchObject({
    name: "expand_branch",
    input: { parent: "狗的智商排名" },
  });
  expect(await localCommand("在选中节点下添加子节点：甲、乙、丙")).toMatchObject({
    name: "expand_branch",
    input: { texts: ["甲", "乙", "丙"] },
  });
  expect(await localCommand("在 狗的智商排名 这个节点列出智商前10的狗")).toBeUndefined();
  mock.settings.viewerMode = true;
  await expect(runHarnessTool("expand_branch", { texts: ["x"] }, approve)).rejects.toThrow("Read-only");
});

it("routes explicit edge scopes locally and leaves ambiguous, negated or compound requests alone", async () => {
  for (const text of [
    "删除所有连线",
    "请帮我把当前画布上的全部连接线删掉",
    "把连线都去掉",
    "清空画布上的连线",
    "把所有连线都删了",
  ]) {
    expect(await localCommand(text)).toMatchObject({ name: "clear_edges", input: { scope: "all" } });
  }
  expect(await localCommand("删除选中的线")).toBeUndefined();
  expect(await localCommand("删除选中的连线")).toMatchObject({ input: { scope: "selected" } });
  expect(await localCommand("删除选中节点之间的连线")).toMatchObject({ input: { scope: "between_selected" } });
  expect(await localCommand("把选中的节点向左移动40像素")).toMatchObject({ input: { apply: { dx: -40 } } });
  for (const text of ["删除连线", "不要删除全部连线", "删除所有连线再重新排版", "如何删除所有连线？"])
    expect(await localCommand(text)).toBeUndefined();
});

it("sends only unambiguous settings-to-canvas commands to the local renderer", async () => {
  for (const text of [
    "总结和绘图相关的设置到画布上",
    "请帮我把绘图设置整理到这个画布",
    "在当前画布上汇总一下手写设置。",
  ]) {
    expect(await localCommand(text)).toMatchObject({
      name: "app_settings",
      input: { topic: "drawing", toCanvas: true },
    });
  }
  expect(await localCommand("把鼠标设置汇总到画布")).toMatchObject({ input: { topic: "mouse", toCanvas: true } });
  for (const text of [
    "绘图设置有哪些？",
    "仅总结绘图设置",
    "绘图设置在画布上",
    "不要总结绘图设置到画布上",
    "把绘图设置整理到画布然后更改画笔",
    "在画布上总结绘图设置好吗？",
    "把绘图设置汇总到另一张画布",
    "在画布上总结压感设置",
    "画布上添加绘图设置的教程",
  ]) {
    expect(await localCommand(text)).toBeUndefined();
  }
});

it("retains links, coordinates and edit tickets when compressing mixed design reads", () => {
  const objects = Array.from({ length: 83 }, (_, i) => ({
    id: "node-" + i,
    x: i,
    y: i * 2,
    width: 64,
    height: 60,
    movable: true,
    protected: false,
    label: i % 2 ? "..." : "值",
  }));
  const edges = Array.from({ length: 39 }, (_, i) => ({
    id: "e" + i,
    source: "node-" + i,
    target: "node-" + (i + 1),
    editable: true,
    sourceRate: [0.5, 0.99],
    targetRate: [0.5, 0.01],
  }));
  const value = { ticket: "current", objects, edges };
  const text = toolResult(value, "design_canvas").content[0].text!;
  expect(text.length).toBeLessThan(JSON.stringify(value).length * 0.6);
  const packed = JSON.parse(text);
  expect(packed.ticket).toBe("current");
  for (const key of ["objects", "edges"] as const) {
    const { columns, shared, rows } = packed[key];
    expect(
      rows.map((r: unknown[]) => ({
        ...shared,
        ...Object.fromEntries(columns.map((c: string, i: number) => [c, r[i]])),
      })),
    ).toEqual(value[key]);
  }
});

it("pages large model-facing preference catalogs without dropping ids or changing CLI results", () => {
  const items = Array.from({ length: 135 }, (_, i) => ({
    key: "item" + i,
    title: "设置" + i,
    value: i % 2 === 0,
    ...(i === 4 ? { options: [1, 2] } : {}),
  }));
  const original = { items, total: 135, nextOffset: null };
  const packed = JSON.parse(toolResult(original, "app_settings").content[0].text!);
  expect(packed.nextOffset).toBe(40);
  expect(packed.items[4]).toEqual(["item4", "设置4", true, [1, 2]]);
  expect(packed.fields).toEqual(["key", "title", "value", "options"]);
  expect(JSON.stringify(packed).length).toBeLessThan(JSON.stringify(original).length / 3);
  expect(
    JSON.parse(
      toolResult({ ...original, items: items.slice(40, 120), nextOffset: 120 }, "gui_command").content[0].text!,
    ).nextOffset,
  ).toBe(80);
  expect(JSON.parse(toolResult({ ...original, items: items.slice(80) }, "shortcuts").content[0].text!).nextOffset).toBe(
    120,
  );
  expect(original.items).toHaveLength(135);
});

it("renders explicit lettering locally in one edit and leaves ambiguous instructions to the model", async () => {
  const action = await localCommand("你在画布里用节点摆出一个词：肥鱼");
  expect(action).toMatchObject({ name: "create_nodes", input: { lettering: "肥鱼" } });
  expect(await localCommand("用方块节点拼出“AB12”")).toMatchObject({ input: { lettering: "AB12", symbol: "■" } });
  for (const text of [
    "你能用节点摆出一个词：肥鱼吗？",
    "用节点拼出爱心",
    "用节点摆出“肥鱼”并改色",
    "用节点摆出一个词：肥鱼再删除",
    "不要用节点摆出一个词：肥鱼",
    "用选中节点摆出一个词：肥鱼",
    "用节点摆出一个词：ABCDEFGHI",
  ])
    expect(await localCommand(text), text).toBeUndefined();
  const { project, recordStep } = fixture();
  const add = vi.fn();
  Object.assign(project.stageManager, { add });
  const pixels = new Uint8ClampedArray(24 * 24 * 4);
  for (const i of [1, 2, 26]) pixels[i * 4 + 3] = 255;
  const ctx = { clearRect: vi.fn(), fillText: vi.fn(), getImageData: () => ({ data: pixels }) };
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => ctx }) });
  try {
    await expect(runHarnessTool(action.name, { ...action.input, texts: ["bad"] }, approve)).rejects.toThrow();
    await expect(runHarnessTool(action.name, action.input, async () => false)).rejects.toThrow("Cancelled");
    expect(add).not.toHaveBeenCalled();
    await expect(runHarnessTool(action.name, action.input, approve)).resolves.toMatchObject({
      created: 6,
      lettering: "肥鱼",
    });
    const points = add.mock.calls.map(([node]) => node.collisionBox.getRectangle().location);
    expect(points).toHaveLength(6);
    expect(points[1].x - points[0].x).toBe(points[2].y - points[1].y);
    expect(points[2].x).toBe(points[1].x);
    expect(points[3].x - points[2].x).toBeGreaterThan(points[1].x - points[0].x);
    expect(recordStep).toHaveBeenCalledOnce();
    expect(project.camera.resetByRectangle).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("returns lean viewport objects by default and keeps styles available on demand", async () => {
  fixture();
  await runHarnessTool("flux_context", { include: ["visible"] }, approve);
  expect(mock.invoke).toHaveBeenLastCalledWith(
    "get_nodes_in_viewport",
    expect.objectContaining({ styles: false }),
    undefined,
  );
  await runHarnessTool("flux_context", { include: ["visible"], styles: true }, approve);
  expect(mock.invoke).toHaveBeenLastCalledWith(
    "get_nodes_in_viewport",
    expect.objectContaining({ styles: true }),
    undefined,
  );
});

it("routes explicit local batches and respects the review preference for independent nodes", async () => {
  expect(await localCommand("在画布上创建从8到11的数字节点")).toMatchObject({
    name: "create_nodes",
    input: { texts: ["8", "9", "10", "11"] },
  });
  for (const task of [
    "创建1到201的数字节点",
    "创建001到009的数字节点",
    "创建1到10的数字节点再分组",
    "生成1到100个数字节点",
  ])
    expect(await localCommand(task)).toBeUndefined();
  expect(await localCommand("给选中节点的每个子节点各添加两个空白子节点")).toMatchObject({
    name: "expand_branch",
    input: { perChild: 2 },
  });
  expect(await localCommand("批量新建文本节点：狗、猫、鱼")).toMatchObject({
    name: "create_nodes",
    input: { texts: ["狗", "猫", "鱼"] },
  });
  expect(await localCommand("给选中节点的每个子节点添加三个特点")).toBeUndefined();
  expect(await localCommand("批量新建节点：甲、乙，然后连线")).toBeUndefined();
  const { recordStep } = fixture();
  await expect(runHarnessTool("create_nodes", { texts: ["甲", "乙"] }, async () => false)).rejects.toThrow("Cancelled");
  expect(recordStep).not.toHaveBeenCalled();
});

it("recognizes scoped orientation requests without intercepting questions or unrelated edits", async () => {
  for (const text of [
    "把这个会话的节点连线全部改成向下的",
    "这个画布的节点连线全部改成向下的",
    "帮我将这张画布里的节点连接线统一改为朝下",
    "把这个画布的连线方向全部改成向下",
    "请帮我将当前画布上所有连线设置为从上到下。",
    "所有连线向下",
  ]) {
    expect(await localCommand(text)).toMatchObject({
      name: "orient_edges",
      input: { scope: "all", direction: "down" },
    });
  }
  expect(await localCommand("把选中节点之间的连线统一改成向左")).toMatchObject({
    input: { scope: "between_selected", direction: "left" },
  });
  expect(await localCommand("全部连线改为向上，不要移动节点")).toMatchObject({
    input: { direction: "up", anchorsOnly: true },
  });
  for (const text of [
    "不要把所有连线向下",
    "如何将所有连线向下？",
    "连线向右",
    "所有连线向下然后改色",
    "把甲到乙的连线改成向上",
    "将选中连线反向",
  ])
    expect(await localCommand(text)).toBeUndefined();
});

it("routes controls and independent arrangement clauses without guessing omitted or negated operations", async () => {
  for (const text of ["调整画布透明度到50%", "把窗口透明度设为0.5", "画布背景不透明度调到50％"])
    expect(await localCommand(text)).toMatchObject({
      name: "app_settings",
      input: { set: { windowBackgroundAlpha: 0.5 } },
    });
  expect(await localCommand("把第2支画笔的透明度调成40%")).toMatchObject({
    name: "edit_sidebar",
    input: { brush: { index: 2, opacity: 0.4 } },
  });
  expect(await localCommand("当前画笔粗细改成6px")).toMatchObject({ input: { brush: { width: 6 } } });
  expect(await localCommand("选择第三支画笔")).toMatchObject({ input: { brush: { index: 3, activate: true } } });
  expect((await localCommand("帮我在右侧边栏新建彩虹七种颜色的画笔")).input.pens).toHaveLength(7);
  expect(await localCommand("帮我总结一下设置里的快捷键在这个画布")).toMatchObject({
    name: "shortcuts",
    input: { toCanvas: true },
  });
  expect(
    await localCommand("这个画布解除所有连线，所有节点按创建时间排列在坐标轴上，空节点放在同一组里"),
  ).toMatchObject({
    name: "arrange_nodes",
    input: { order: "created", scope: "all", disconnect: true, groupEmpty: true, layout: "row" },
  });
  expect(await localCommand("全部节点按修改时间倒序排成一列")).toMatchObject({
    input: { order: "updated", layout: "column", descending: true },
  });
  expect(await localCommand("将这张画布的所有连接线断开")).toMatchObject({
    name: "clear_edges",
    input: { scope: "all" },
  });
  for (const text of [
    "不要解除所有连线",
    "画布透明度调到110%",
    "把这条连线向下移动",
    "如何设置窗口透明度50%",
    "所有节点按创建时间排列，别删除连线",
    "将全部节点连线朝下再删除所有节点",
    "调整透明度到50%然后画一辆车",
  ])
    expect(await localCommand(text)).toBeUndefined();
});

function orientedFixture() {
  const graph = fixture();
  const { nodes, project, edges } = graph;
  const link = (a: number, b: number) => {
    const edge = {
      uuid: crypto.randomUUID(),
      associationList: [nodes[a], nodes[b]],
      source: nodes[a],
      target: nodes[b],
      sourceRectangleRate: new Vector(0.5, 0.99),
      targetRectangleRate: new Vector(0.5, 0.01),
      text: "标注",
      lineType: "double",
    };
    edges.push(edge);
    return edge;
  };
  const lines = [link(0, 2), link(0, 1), link(1, 3), link(1, 4), link(2, 5)];
  nodes.splice(6);
  nodes.forEach((n, i) => {
    Object.assign(n, { fontScaleLevel: 0 });
    n.moveTo(new Vector(i === 0 ? 0 : i < 3 ? 300 : 600, i * 120));
  });
  Object.assign(project.stageManager, {
    getLineEdges: () => edges,
    getAssociations: () => edges,
    getHeaderTables: () => [],
    isHiddenByBranchCollapse: () => false,
  });
  return {
    ...graph,
    lines,
    link,
    run: (direction: string, opts = {}) =>
      runHarnessTool("orient_edges", { scope: "all", direction, ...opts }, approve),
  };
}

it("orients a mixed canvas in one pass while leaving table geometry intact", async () => {
  const { project, run, nodes, lines, recordStep } = orientedFixture();
  const fixed = nodes.slice(3, 5);
  const locations = fixed.map((n) => n.collisionBox.getRectangle().location.clone());
  Object.assign(project.stageManager, {
    getHeaderTables: () => [{ grid: { members: fixed.map((n) => ({ uuid: n.uuid })) } }],
  });
  await expect(run("right")).resolves.toMatchObject({ edges: 5, layoutEdges: 3, portsOnly: 2, verified: true });
  expect(fixed.map((n) => n.collisionBox.getRectangle().location)).toEqual(locations);
  expect(lines.every((e) => e.sourceRectangleRate.x === 0.99)).toBe(true);
  expect(recordStep).toHaveBeenCalledTimes(1);
});

it("sorts by actual creation time and never disconnects on an order-only request", async () => {
  const { project, nodes, edges, recordStep } = orientedFixture();
  nodes.forEach((n, i) => Object.assign(n, { createdAt: 200 - i }));
  const deleteEdges = vi.fn(() => edges.splice(0).length);
  Object.assign(project, { deleteManager: { deleteEdges } });
  await runHarnessTool("arrange_nodes", { scope: "all" }, approve);
  expect(deleteEdges).not.toHaveBeenCalled();
  expect(nodes[0].collisionBox.getRectangle().left).toBeGreaterThan(nodes[1].collisionBox.getRectangle().left);
  await expect(runHarnessTool("arrange_nodes", { scope: "all", disconnect: true }, async () => false)).rejects.toThrow(
    "Cancelled",
  );
  expect(edges).toHaveLength(5);
  await expect(runHarnessTool("arrange_nodes", { scope: "all", disconnect: true }, approve)).resolves.toMatchObject({
    arranged: 6,
    deletedCount: 5,
    remainingEdges: 0,
  });
  expect(recordStep).toHaveBeenCalledTimes(2);
});

it("routes pasted Windows links to one local branch without changing the neighbouring tree", async () => {
  const { project, nodes, run, link, edges, lines, recordStep } = orientedFixture();
  const path = "d:/Library Files D/flux graph/001/临时草稿/草稿2026-12 01-31.prg";
  Object.assign(project, { uri: { scheme: "file", fsPath: path }, v3DocId: "active-doc" });
  const parent = "prg://open?path=" + path.replaceAll(" ", "%20").replaceAll("/", "\\") + "&target=" + nodes[0].uuid;
  const command = await localCommand(parent + " 把这个节点的连线改成向下");
  expect(command).toMatchObject({ name: "orient_edges", input: { scope: "branch", parent, direction: "down" } });
  edges.splice(0, 1);
  nodes[2].isSelected = true;
  const locked = [nodes[2], nodes[5]].map((n) => n.collisionBox.getRectangle().location.clone());
  const untouched = lines[4].sourceRectangleRate;
  await expect(runHarnessTool(command.name, command.input, approve)).resolves.toMatchObject({
    edges: 3,
    orientation: "下",
  });
  expect([nodes[2], nodes[5]].map((n) => n.collisionBox.getRectangle().location)).toEqual(locked);
  expect(nodes[2].isSelected).toBe(true);
  expect(lines[4].sourceRectangleRate).toBe(untouched);
  await expect(run("down", { scope: "branch", parent })).resolves.toMatchObject({ updated: 0 });
  for (const invalid of [
    parent.replace("001", "002"),
    parent + "9",
    parent + "&target=1",
    "prg://open?doc=other&target=1",
  ]) {
    await expect(run("left", { scope: "branch", parent: invalid })).rejects.toThrow();
  }
  await expect(run("left", { parent })).rejects.toThrow("branch");
  link(2, 4);
  await expect(run("left", { scope: "branch", parent })).rejects.toThrow("完整");
  expect(recordStep).toHaveBeenCalledOnce();
});

it("keeps the incoming edge of a nested branch fixed and rejects leaf and cycle scopes", async () => {
  const { project, nodes, run, link, lines, recordStep } = orientedFixture();
  Object.assign(project, { metadata: { docId: "doc" } });
  const options = { scope: "branch", parent: "prg://open?path=./草稿.prg&doc=doc&target=" + nodes[1].uuid };
  nodes[2].moveTo(new Vector(3000, 0));
  nodes[5].moveTo(new Vector(3500, 0));
  const origin = nodes[1].collisionBox.getRectangle().location.clone();
  const ports = lines.map((e) => e.sourceRectangleRate);
  await expect(run("right", options)).resolves.toMatchObject({ edges: 2 });
  expect(nodes[1].collisionBox.getRectangle().location).toEqual(origin);
  expect(lines.map((e, i) => e.sourceRectangleRate !== ports[i])).toEqual([false, false, true, true, false]);
  nodes[3].isSelected = true;
  await expect(run("up", { scope: "branch" })).rejects.toThrow("下游");
  link(3, 1);
  await expect(run("down", options)).rejects.toThrow("环");
  expect(recordStep).toHaveBeenCalledOnce();
});

it("recognizes single-node direction commands and preserves questions and mixed requests", async () => {
  const parent = "prg://open?path=D:%5Ctest%20map.prg&target=" + crypto.randomUUID();
  expect(await localCommand(parent + "\n将该节点下面的全部连线统一改为向左")).toMatchObject({
    input: { scope: "branch", parent, direction: "left" },
  });
  expect(await localCommand("请把选中节点的连线改成向上")).toMatchObject({
    input: { scope: "branch", direction: "up" },
  });
  expect(await localCommand("把「含 空格」节点的连线改成向右")).toMatchObject({
    input: { parent: "含 空格", scope: "branch", direction: "right" },
  });
  expect(await localCommand(parent + " 把这个节点的连线改成向下，不要移动节点")).toMatchObject({
    input: { anchorsOnly: true },
  });
  expect(await localCommand(parent + " 整理这个节点的思维导图")).toMatchObject({ input: { parent, reflow: true } });
  expect(await localCommand(parent + " 给每个子节点各加三个特点")).toBeUndefined();
  for (const text of [
    "如何把这个节点的连线改成向下？",
    "不要把这个节点的连线改成向下",
    "把这个节点的连线改成向下然后联网搜索",
    "把整个画布的连线改成向下",
    parent + " 连线向下",
  ])
    expect(await localCommand(parent + " " + text)).toBeUndefined();
});

it("repairs anchor-only edits, rotates nonuniform subtrees in order and skips no-op history", async () => {
  const { nodes, lines, run, recordStep } = orientedFixture();
  const rect = (n: TextNode) => n.collisionBox.getRectangle();
  const origin = rect(nodes[0]).location.clone();
  for (const [i, dir] of ["down", "left", "up", "right"].entries()) {
    await expect(run(dir)).resolves.toMatchObject({ moved: 5, edges: 5 });
    expect(rect(nodes[0]).location).toEqual(origin);
    const across = i % 2 ? "y" : "x";
    expect(rect(nodes[1]).center[across]).toBeLessThan(rect(nodes[2]).center[across]);
    for (const { source, target, text, lineType, sourceRectangleRate: a, targetRectangleRate: b } of lines) {
      const p = rect(source),
        q = rect(target);
      expect([q.top - p.bottom, p.left - q.right, p.top - q.bottom, q.left - p.right][i]).toBeGreaterThan(0);
      expect(a.add(b)).toEqual(Vector.same(1));
      expect(a[across]).toBe(0.5);
      expect([text, lineType]).toEqual(["标注", "double"]);
    }
    expect(nodes.some((n, index) => nodes.slice(index + 1).some((other) => rect(n).isCollideWith(rect(other))))).toBe(
      false,
    );
    await expect(run(dir)).resolves.toMatchObject({ updated: 0 });
    expect(recordStep).toHaveBeenCalledTimes(i + 1);
  }
});

it("preflights partial selections, protected nodes, cycles and shared children without touching the stage", async () => {
  const { nodes, link, edges, run, recordStep } = orientedFixture();
  nodes[0].isSelected = nodes[1].isSelected = true;
  await expect(run("down", { scope: "between_selected" })).rejects.toThrow("完整");
  Object.assign(nodes[2], { locked: true });
  await expect(run("down")).rejects.toThrow("锁定");
  Object.assign(nodes[2], { locked: false });
  link(3, 0);
  await expect(run("down")).rejects.toThrow("环");
  edges.pop();
  link(2, 3);
  await expect(run("down")).rejects.toThrow("多父");
  expect(recordStep).not.toHaveBeenCalled();
  await expect(run("left", { anchorsOnly: true })).resolves.toMatchObject({ moved: 0, updated: 6 });
  mock.settings.viewerMode = true;
  await expect(run("up")).rejects.toThrow("Read-only");
});

it("keeps disjoint trees clear of each other and fixed objects at the 500-edge limit", async () => {
  const { nodes, edges, link, run, recordStep } = orientedFixture();
  for (let i = nodes.length; i < 503; i++) {
    const node = Object.assign(Object.create(TextNode.prototype), { ...nodes[0], uuid: String(i + 1) });
    const rect = new Rectangle(new Vector(0, 0), new Vector(50 + (i % 5), 50));
    node.collisionBox = { getRectangle: () => rect };
    node.moveTo = (point: Vector) => {
      rect.location = point;
    };
    nodes.push(node);
    if (i > 6 && i < 502) link(6, i);
  }
  expect(edges).toHaveLength(500);
  await expect(run("down")).resolves.toMatchObject({ edges: 500 });
  const rects = nodes.map((n) => n.collisionBox.getRectangle());
  expect(rects.at(-1)!.location).toEqual(Vector.getZero());
  expect(rects.some((r, i) => rects.slice(i + 1).some((s) => r.isCollideWith(s)))).toBe(false);
  await expect(run("down")).resolves.toMatchObject({ updated: 0 });
  link(6, 502);
  await expect(run("up")).rejects.toThrow("500");
  expect(recordStep).toHaveBeenCalledOnce();
});

it("rolls back geometry and ports on a failed orientation commit", async () => {
  const { nodes, lines, run, recordStep } = orientedFixture();
  const state = () =>
    JSON.stringify([
      nodes.map((n) => n.collisionBox.getRectangle().location),
      lines.map((e) => [e.sourceRectangleRate, e.targetRectangleRate]),
    ]);
  const before = state();
  recordStep.mockImplementationOnce(() => {
    throw new Error("failed commit");
  });
  await expect(run("left")).rejects.toThrow("failed commit");
  expect(state()).toBe(before);
});

it("reviews one scoped edge batch, checks the preview again and records one undo", async () => {
  const { nodes, edges, project, recordStep } = fixture();
  nodes[0].isSelected = nodes[1].isSelected = true;
  const first = { source: nodes[0], target: nodes[1], isSelected: false };
  const second = { source: nodes[1], target: nodes[2], isSelected: true };
  edges.push(first, second);
  const deleteEdges = vi.fn((items: unknown[]) => items.length);
  Object.assign(project, { deleteManager: { deleteEdges } });
  await expect(runHarnessTool("clear_edges", { scope: "all" }, async () => false)).rejects.toThrow("Cancelled");
  await expect(
    runHarnessTool("clear_edges", { scope: "selected" }, async () => {
      second.isSelected = false;
      return true;
    }),
  ).rejects.toThrow("变化");
  expect(deleteEdges).not.toHaveBeenCalled();
  await expect(runHarnessTool("clear_edges", { scope: "between_selected" }, approve)).resolves.toMatchObject({
    deletedCount: 1,
  });
  expect(deleteEdges).toHaveBeenCalledWith([first]);
  expect(approve).toHaveBeenCalledTimes(1);
  expect(recordStep).toHaveBeenCalledTimes(1);
  mock.settings.viewerMode = true;
  await expect(runHarnessTool("clear_edges", { scope: "all" }, approve)).rejects.toThrow("Read-only");
  expect(deleteEdges).toHaveBeenCalledTimes(1);
});

it("allows only reviewed preferences and rejects stale or invalid writes", async () => {
  const settings = (input: Record<string, unknown>, review: () => Promise<boolean> = approve) =>
    runHarnessTool("edit_settings", input, review);
  expect(await settings({})).not.toHaveProperty("token");
  await expect(settings({ viewerMode: true })).rejects.toThrow();
  await expect(settings({ autoSaveInterval: 0 })).rejects.toThrow();
  await expect(settings({ showGrid: false }, async () => false)).rejects.toThrow("Cancelled");
  expect(mock.settings.showGrid).toBe(true);
  await expect(
    settings({ showGrid: false, autoSaveInterval: 2 }, async () => {
      mock.settings.showGrid = false;
      return true;
    }),
  ).rejects.toThrow("变化");
  expect(mock.settings.autoSaveInterval).toBe(10);
  await expect(settings({ showGrid: true })).resolves.toMatchObject({ updated: 1 });
  expect(mock.settings.showGrid).toBe(true);
});

it("applies literal replacements to selected nodes without an inspection round trip", async () => {
  const { nodes, recordStep } = fixture();
  nodes[1].isSelected = true;
  const apply = { scope: "selected", find: "字", replacement: "$&", prefix: "!" };
  await expect(runHarnessTool("edit_nodes", { apply }, approve)).resolves.toMatchObject({ updated: 1 });
  expect(nodes[1].text).toBe("!数$&");
  expect(nodes[2].text).toBe("单词");
  expect(recordStep).toHaveBeenCalledOnce();
  mock.settings.viewerMode = true;
  await expect(runHarnessTool("edit_nodes", { apply }, approve)).rejects.toThrow("Read-only");
});
function verify({ edges, recordStep }: ReturnType<typeof fixture>) {
  expect(edges).toHaveLength(13);
  for (const [group, ...items] of correct) {
    for (const id of [group, ...items])
      expect(edges.find((e) => e.target.uuid === String(id))?.source.uuid).toBe(String(id === group ? 1 : group));
  }
  expect(recordStep).toHaveBeenCalledTimes(1);
}
it("retains a classification ticket across repeated reads and other scopes but consumes it only once", async () => {
  const graph = fixture();
  for (const n of graph.nodes.slice(0, 4)) n.isSelected = true;
  const { ticket } = await snapshot();
  await runHarnessTool("classify_canvas", { selectedOnly: true }, approve);
  expect((await snapshot()).ticket).toBe(ticket);
  const submit = () => runHarnessTool("classify_canvas", { ticket, root: 1, groups: correct }, approve);
  await submit();
  await expect(submit()).rejects.toThrow("已使用");
  verify(graph);
});

it("parses equal numeric groups only for complete commands and scopes them to one session and canvas", async () => {
  const text = "进行分类，0-100一组 100-200一组，以此类推";
  const quick = await localCommand(text);
  expect(quick).toMatchObject({
    name: "classify_canvas",
    input: { interval: { start: 0, step: 100 }, selectedOnly: false },
  });
  expect((await localCommand("把选中的数字" + text)).input.selectedOnly).toBe(true);
  for (const invalid of [
    "不要" + text,
    text + "？",
    text + "并连线",
    text.replace("200", "250"),
    text.replace("100-200", "101-201"),
  ])
    expect(await localCommand(invalid)).toBeUndefined();
  const { graph, sessions } = sessionFixture();
  const { nodes, recordStep } = graph("A", "file:///first/Map.prg");
  sessions.start("one");
  sessions.start("two");
  sessions.capture("one")!.rememberNumbers([nodes[4], nodes[5]]);
  const run = (id: string, review = approve) => runHarnessTool(quick.name, quick.input, review, sessions.capture(id));
  await expect(run("two")).rejects.toThrow("没有可确认");
  await expect(
    run(
      "one",
      vi.fn(async () => false),
    ),
  ).rejects.toThrow("Cancelled");
  mock.settings.viewerMode = true;
  await expect(run("one")).rejects.toThrow("Read-only");
  mock.settings.viewerMode = false;
  nodes[4].text = "12";
  await expect(run("one")).rejects.toThrow("未分组");
  graph("B", "file:///second/Map.prg");
  sessions.select("one", "B");
  sessions.start("one");
  await expect(run("one")).rejects.toThrow("没有可确认");
  expect(recordStep).not.toHaveBeenCalled();
});

it("classifies 14 nodes in one undo step and never duplicates existing links", async () => {
  const graph = fixture();
  graph.edges.push({ source: graph.nodes[0], target: graph.nodes[1] });
  const { ticket } = await snapshot();
  await expect(runHarnessTool("classify_canvas", { ticket, root: 1, groups: correct }, approve)).resolves.toMatchObject(
    { nodes: 14, edges: 13, verified: true, overlaps: 0 },
  );
  verify(graph);
  await expect(runHarnessTool("classify_canvas", { ticket, root: 1, groups: correct }, approve)).rejects.toThrow();
});
it("keeps the numeric center separate from shuffled members and follows an existing root", async () => {
  const { nodes, edges } = fixture();
  nodes.splice(1, 0, ...nodes.splice(9, 1));
  const first = (await runHarnessTool("classify_canvas", {}, approve)) as { root: number; nodes: [number, string][] };
  expect(first.root).toBe(1);
  expect(first.nodes).toHaveLength(13);
  expect(first.nodes.flat()).not.toContain("14312");
  edges.push({ source: nodes[2], target: nodes[0] });
  await expect(runHarnessTool("classify_canvas", {}, approve)).resolves.toMatchObject({ root: 3, centerText: "数字" });
});
it("restores coordinates, colors and prior edges if a connection fails", async () => {
  const { nodes, edges, project, recordStep } = fixture();
  const existing = { source: nodes[0], target: nodes[1] };
  edges.push(existing);
  const state = () => nodes.map((n) => [n.collisionBox.getRectangle().location.clone(), n.color.toArray()]);
  const before = state();
  const { ticket } = await snapshot();
  const connect = project.nodeConnector.connectConnectableEntity;
  project.nodeConnector.connectConnectableEntity = (source, target) => {
    if (edges.length > 2) throw new Error("connect failed");
    return connect(source, target);
  };
  await expect(runHarnessTool("classify_canvas", { ticket, root: 1, groups: correct }, approve)).rejects.toThrow(
    "connect failed",
  );
  expect(state()).toEqual(before);
  expect(edges).toEqual([existing]);
  expect(recordStep).not.toHaveBeenCalled();
});
it("refuses stale, incomplete and read-only classifications without changing the canvas", async () => {
  const graph = fixture();
  const { ticket } = await snapshot();
  const apply = (groups = correct) => runHarnessTool("classify_canvas", { ticket, root: 1, groups }, approve);
  await expect(apply([[2, 3, 4]])).rejects.toThrow();
  mock.settings.viewerMode = true;
  await expect(apply()).rejects.toThrow("Read-only");
  mock.settings.viewerMode = false;
  graph.nodes[3].text = "changed";
  await expect(apply()).rejects.toThrow();
  fixture();
  await expect(apply()).rejects.toThrow();
  expect(graph.edges).toHaveLength(0);
  expect(graph.recordStep).not.toHaveBeenCalled();
});

it("keeps search and web-to-canvas requests out of the local shortcut parser", async () => {
  for (const text of [
    "创建节点：联网搜索今日天气",
    "把网上查到的最新结果整理成表头节点",
    "新建节点：总结 https://example.org",
  ]) {
    expect(await localCommand(text)).toBeUndefined();
  }
  expect(await localCommand("创建节点：联网功能")).toMatchObject({ name: "create_nodes" });
});

it("requires an explicit, matching scope for direct layout, enforces read-only and records a single step", async () => {
  const { designCanvas } = await import("./CanvasDesign");
  const { project, nodes, recordStep } = fixture();
  Object.assign(project, { stage: nodes });
  const run = (ids: string, selectedOnly = false, readOnly = false) =>
    designCanvas(
      project as never,
      { selectedOnly, layout: { ids, mode: "row", origin: [1000, 1000] } },
      readOnly,
      class {} as never,
    );
  await expect(run("selected")).rejects.toThrow("整批布局");
  await expect(run("all", true)).rejects.toThrow("整批布局");
  await expect(run("selected", true)).rejects.toThrow("1 至 200");
  await expect(run("all", false, true)).rejects.toThrow("Read-only");
  expect(recordStep).not.toHaveBeenCalled();
  nodes[0].isSelected = true;
  nodes[1].isSelected = true;
  const third = nodes[2].collisionBox.getRectangle().left;
  await expect(run("selected", true)).resolves.toMatchObject({ moved: 2 });
  expect(nodes[2].collisionBox.getRectangle().left).toBe(third);
  expect(recordStep).toHaveBeenCalledOnce();
  await expect(run("all")).resolves.toMatchObject({ moved: nodes.length });
  expect(recordStep).toHaveBeenCalledTimes(2);
  nodes.push(...Array(201 - nodes.length).fill(nodes[0]));
  await expect(run("all")).rejects.toThrow("1 至 200");
  expect(recordStep).toHaveBeenCalledTimes(2);
});

it("packs repeated node properties without losing sparse styles, positions or row IDs", () => {
  const nodes = Array.from({ length: 100 }, (_, i) => ({
    id: i + 1,
    text: "测试" + i,
    selected: false,
    color: "#145bc0",
    x: i * 1.125,
    y: 0,
    width: 90,
    height: 60,
    style: { fontWeight: "normal", fontFamily: "Arial", size: 32, italic: false },
    ...(i === 5 ? { parent: "group-1", ranges: [{ from: 0, to: 2 }] } : {}),
  }));
  const original = { ticket: "single-use", nodes, skipped: 0 };
  const raw = JSON.stringify(original);
  const text = toolResult(original, "edit_nodes").content[0].text!;
  expect(text.length).toBeLessThan(raw.length / 3);
  const packed = JSON.parse(text);
  expect(packed.ticket).toBe(original.ticket);
  const fields: string[] = packed.nodeFields;
  expect(
    packed.nodes.map((row: unknown[]) => ({
      ...packed.shared,
      ...Object.fromEntries(fields.map((key, i) => [key, row[i]])),
      ...(row[fields.length] as object),
    })),
  ).toEqual(nodes);
  expect(toolResult(original, "other").content[0].text).toBe(raw);
  expect(JSON.stringify(original)).toBe(raw);
});

it("keeps file delivery and cross-page operations opt-in per claimed Flux Graph request", async () => {
  const plugin = await import(
    pathToFileURL(resolve(import.meta.dirname, "../../../../../src-tauri/src/cmd/harness-session.mjs")).href
  );
  const listeners = new Map();
  const guard = vi.fn();
  const context = vi.fn();
  const section = vi.fn();
  const ctx = {
    on: (event: string, listener: unknown) => listeners.set(event, listener),
    agents: {},
    tools: { guard },
    systemPrompt: { section, context },
  };
  const prefix = "mcp__flux_graph__";
  const allow = harnessCatalog().map((tool) => prefix + tool.name);
  await plugin.apply(ctx, { origin: "http://127.0.0.1:1", allow });
  const claim = (id: string, text: string, turn = 1, kind = "user") =>
    listeners.get("agent/inbox/claimed")({
      agent: { id },
      turn,
      message: { source: { kind }, content: [{ type: "text", text }] },
    });
  const check = (id: string, name: string, args = {}) =>
    guard.mock.calls[0][0]({ agent: { id }, name, arguments: args });
  const page = prefix + "workspace_page";
  const tree = prefix + "organize_tree";
  const file = prefix + "export_canvas";
  const report = prefix + "workspace_report";
  try {
    expect(section.mock.calls[0][0].text).toContain("Flux Graph 的内置 AI");
    expect(context.mock.calls[0][0].required).toBe(true);
    const prompt = (id: string) => context.mock.calls[0][0].text({ session: { id } });
    const restrict = vi.fn<(rules: { allow: string[] } | { deny: string[] }) => () => void>(() => vi.fn());
    const menu = () => {
      const rules = restrict.mock.calls.at(-1)![0];
      if ("allow" in rules) return rules.allow;
      return [...allow, "read", "skill", "web_search", "web_fetch", "pwsh"].filter(
        (name) => !rules.deny.includes(name),
      );
    };
    const restore = () => restrict.mock.results.at(-1)!.value;
    const agent = { id: "summary", ctx: { tools: { get: () => true, restrict } } };
    const request = (text: string, extra: object[] = []) =>
      listeners.get("agent/inbox/claimed")({
        agent,
        turn: 1,
        message: { source: { kind: "user" }, content: [{ type: "text", text }, ...extra] },
      });
    const preStep = () =>
      listeners.get("agent/pre-step")({ agent }, async () => ({
        kind: "enter",
        messages: ["user", "skill-catalog", "time-context"].map((kind) => ({ source: { kind } })),
      }));
    const idle = () => listeners.get("agent/status")({ agent, status: "idle" });
    request("帮我在画布上用画笔画一个自行车");
    expect(menu()).toEqual([prefix + "draw_strokes", prefix + "flux_context"]);
    request("用手绘的方式画一辆红色小车");
    expect(menu()).toContain(prefix + "draw_strokes");
    request("断开节点连接，把空节点放到一组，其他节点按创建时间排序");
    expect(menu()).toEqual(expect.arrayContaining([prefix + "clear_edges", prefix + "arrange_nodes"]));
    request("把背景调得透明一点");
    expect(menu()).toContain(prefix + "app_settings");
    request("把这个会话的节点连线全部改成向下的");
    expect(menu()).toEqual([prefix + "orient_edges", prefix + "flux_context"]);
    await listeners.get("tools/execute")(
      {
        agent,
        definition: { name: prefix + "flux_context" },
        arguments: { include: ["tools"], need: ["clear_edges", "draw_strokes", "invalid"] },
      },
      async () => ({}),
    );
    expect(menu()).toEqual([
      prefix + "orient_edges",
      prefix + "flux_context",
      prefix + "clear_edges",
      prefix + "draw_strokes",
    ]);
    idle();
    request("总结和绘图相关的设置到画布上");
    expect(menu()).toEqual([prefix + "app_settings", prefix + "flux_context"]);
    expect(prompt(agent.id)).toContain("topic:'drawing',toCanvas:true");
    request("汇总绘图设置，然后创建一张表格");
    expect(menu()).toEqual(expect.arrayContaining([prefix + "app_settings", prefix + "header_table"]));
    idle();
    request("帮我总结一下设置里的快捷键在这个画布");
    expect(menu()).toContain(prefix + "shortcuts");
    request("帮我在右侧边栏新建彩虹七种颜色的画笔");
    expect(menu()).toContain(prefix + "edit_sidebar");
    request("把文件树里的 test 文件夹下的散落的页面都放入 test 下的草稿文件夹");
    expect(menu()).toContain(tree);
    expect(check(agent.id, tree, { moves: [{ paths: ["test/a.prg"], to: "test/草稿" }] })).toBeUndefined();
    expect(check(agent.id, prefix + "workspace_change", { action: "move" })).toBeUndefined();
    const remove = prefix + "workspace_delete";
    expect(check(agent.id, remove)).toContain("明确指定");
    request("删掉文件树的草稿文件夹里只用数字命名的文件夹");
    expect(menu()).toEqual(expect.arrayContaining([tree, remove]));
    expect(check(agent.id, remove)).toBeUndefined();
    expect(check(agent.id, tree, { pages: ["新建.prg"] })).toContain("未执行跨页操作");
    for (const text of ["不要删除文件树的文件夹", "如何删除文件夹", "删除文件夹里的节点", "给我删除文件夹的示例", "打开页面"]) {
      request(text);
      expect(check(agent.id, remove)).toContain("明确指定");
    }
    request("删掉文件树中纯数字命名的文件夹");
    expect(check(agent.id, page, { action: "open" })).toContain("未执行跨页操作");
    expect(check(agent.id, file)).toContain("未执行外部操作");
    idle();
    request("把所有节点加粗");
    idle();
    request("再把前缀替换成确认");
    expect(menu()).toEqual([prefix + "edit_nodes", prefix + "flux_context"]);
    idle();
    request("整体向下平移 20");
    expect(menu()).toEqual([prefix + "edit_nodes", prefix + "flux_context"]);
    idle();
    request("再排成三列网格");
    expect(menu()).toEqual([prefix + "design_canvas", prefix + "flux_context"]);
    idle();
    restrict.mockClear();
    listeners.get("agent/inbox/claimed")({
      agent: { ...agent, id: "different" },
      turn: 1,
      message: { source: { kind: "user" }, content: [{ type: "text", text: "再排成三列网格" }] },
    });
    request("怎么替换本地文件中的字？");
    request("整体向下平移 20");
    expect(restrict).not.toHaveBeenCalled();
    request("修改所有文本节点");
    listeners.get("agent/disposed")({ agent });
    restrict.mockClear();
    request("再排成三列网格");
    expect(restrict).not.toHaveBeenCalled();
    request("总结一下当前画布，接着为每个节点添加备注");
    expect(menu()).toContain(prefix + "set_object_details");
    expect(prompt(agent.id)).not.toContain("只读总结");
    request("总结当前画布的选区");
    expect(menu()).toContain(prefix + "get_selected_nodes");
    expect(prompt(agent.id)).not.toContain("只读总结");
    request("总结一下当前画布", [{ type: "image" }]);
    expect(menu()).toContain("skill");
    request("根据文件和网页总结当前画布");
    expect(menu()).toEqual(expect.arrayContaining(["read", "web_fetch", "skill"]));
    expect((await preStep()).messages).toHaveLength(3);
    request("给选中的节点重新排版");
    const contextName = prefix + "flux_context";
    expect(restrict).toHaveBeenLastCalledWith({ allow: [prefix + "design_canvas", contextName] });
    expect((await preStep()).messages).toEqual([{ source: { kind: "user" } }, { source: { kind: "time-context" } }]);
    const prior = restore();
    request("你在画布里用节点摆出一个词：肥鱼");
    expect(restrict).toHaveBeenLastCalledWith({ allow: [prefix + "create_nodes", contextName] });
    expect(prior).toHaveBeenCalledOnce();
    const narrow = restore();
    const reveal = { agent, definition: { name: contextName }, arguments: { include: ["tools"] } };
    await listeners.get("tools/execute")({ ...reveal, arguments: { include: ["tools", "outline"] } }, async () => ({}));
    await listeners.get("tools/execute")(reveal, async () => ({ isError: true }));
    expect(narrow).not.toHaveBeenCalled();
    await listeners.get("tools/execute")(reveal, async () => ({}));
    expect(narrow).toHaveBeenCalledOnce();
    expect(menu()).toContain(prefix + "get_all_nodes");
    expect(menu().length).toBeLessThan(12);
    const expanded = restore();
    await listeners.get("tools/execute")(reveal, async () => ({}));
    expect(expanded).toHaveBeenCalledOnce();
    expect((await preStep()).messages).toHaveLength(3);
    request("用联网搜索的结果创建画布节点");
    expect(restrict).toHaveBeenLastCalledWith({
      allow: [prefix + "create_nodes", "web_search", "web_fetch", contextName],
    });
    request("根据本地文件创建画布节点");
    expect(menu()).toEqual(expect.arrayContaining([prefix + "create_nodes", "read", "skill"]));
    expect((await preStep()).messages).toHaveLength(2);
    for (const query of ["用技能读本地文件再创建节点", "根据本地文件清单.xlsx创建画布节点", "把画布导出为本地文件"]) {
      request(query);
      expect((await preStep()).messages).toHaveLength(3);
    }
    request("在新建画布上创建节点");
    expect(menu()).toEqual(expect.arrayContaining([prefix + "create_nodes", "skill"]));
    request("新建一张画布，然后创建节点");
    expect(menu()).toContain(prefix + "workspace_page");
    request("改动节点并导出为 PDF");
    expect(menu()).toContain(prefix + "export_canvas");
    request("给选中的节点重新排版", [{ type: "image" }]);
    expect(menu()).toEqual(expect.arrayContaining([prefix + "design_canvas", "skill"]));
    for (const name of allow) {
      request(name);
      expect(menu()).toContain(name);
      expect(menu().length).toBeLessThan(allow.length);
    }
    request("总结当前画布内容");
    const summaryRestore = restore();
    expect(prompt(agent.id)).toContain("只读总结");
    request("帮我修改节点并调用技能");
    expect(summaryRestore).toHaveBeenCalledOnce();
    expect((await preStep()).messages).toHaveLength(3);
    expect(prompt("unknown")).toContain("本会话顶部绑定的画布");
    expect(check("unknown", "pwsh")).toContain("未执行外部操作");
    for (const input of [
      "将角色页面制作成含封面图的表格",
      "我让你做在画布里，不是做到外面",
      "把导出的 Excel 文件导入并整理画布",
      "参考 D:/files/list.xlsx 在画布里制作图鉴，不需要另存为 PDF",
      "给当前画布创建一个表格，不新建画布，也别导出",
      "把“导出 Excel 和新建画布”做成标题",
      "参考 D:/资料/导出Excel/新建画布.xlsx 的数据",
      "创建一个节点：导出 Excel 并新建画布",
      "标题改成新建画布",
      "在绑定画布上做 Excel 样式的表格",
      "如何导出 PDF？",
      "设置一个定时任务，在画布里汇总每天的消息",
      "用 https://example.org/export 获取资料，写入当前画布",
      "整理选中的角色页面，输出到绑定画布",
      "把文件夹里的图片放进来",
      "不要做到外面去",
      "Don't export or open another page",
      "继续",
    ]) {
      claim("A", input);
      expect(check("A", file), input).toContain("未执行外部操作");
      expect(check("A", page, { action: "open" }), input).toContain("未执行跨页操作");
      expect(check("A", tree, { pages: ["图鉴.prg"] }), input).toContain("未执行跨页操作");
    }
    for (const tool of [
      "web_search",
      "web_fetch",
      "read",
      "read_image",
      "ask_user_question",
      prefix + "header_table",
      prefix + "create_nodes",
      prefix + "import_images",
      tree,
    ])
      expect(check("A", tool), tool).toBeUndefined();
    for (const tool of [
      "pwsh",
      "bash",
      "write",
      "apply_patch",
      "document_render",
      "present",
      "subagent",
      "cua_run_code",
      "unregistered_writer",
    ])
      expect(check("A", tool), tool).toContain("未执行外部操作");
    expect(check("A", report, { destination: "canvas" })).toBeUndefined();
    expect(check("A", report, { destination: "page" })).toContain("未执行跨页操作");
    expect(check("A", tree, { resume: "pending" })).toContain("未执行跨页操作");
    expect(check("A", tree, { renames: { "A.prg": "B" } })).toContain("未执行跨页操作");
    expect(check("A", page, { action: "versions" })).toBeUndefined();
    expect(check("A", prefix + "transfer_canvas")).toContain("未执行跨页操作");
    for (const input of [
      "做成 Excel 表格给我",
      "请把结果保存到桌面",
      "请把画布导出成 PNG",
      "做到画布外面去",
      "这次在外面做",
      "生成一份PDF",
      "export to CSV",
    ]) {
      claim("B", input);
      expect(check("B", file), input).toBeUndefined();
      expect(check("B", "write"), input).toBeUndefined();
      expect(check("B", page, { action: "open" }), input).toContain("未执行跨页操作");
    }
    claim("A", "创建一个定时任务");
    expect(check("A", "schedule_create")).toBeUndefined();
    expect(check("A", "write")).toContain("未执行外部操作");
    claim("A", "安装插件");
    expect(check("A", "plugin_manager")).toBeUndefined();
    expect(check("A", "write")).toContain("未执行外部操作");
    claim("B", "收到", 1, "time-context");
    expect(check("B", "present")).toBeUndefined();
    expect(prompt("B")).toContain("本轮明确指定的外部用途");
    expect(check("A", "present")).toContain("未执行外部操作");
    for (const input of [
      "新建一个独立画布来做",
      "复制到另一张画布",
      "放在新的页面里",
      "打开项目/图鉴.prg",
      "create a new page",
    ]) {
      claim("A", input);
      expect(check("A", tree, { pages: ["图鉴.prg"] }), input).toBeUndefined();
      expect(check("A", page, { action: "open" }), input).toBeUndefined();
      expect(check("A", "write"), input).toContain("未执行外部操作");
    }
    claim("B", "继续在画布里制作", 2);
    claim("B", "导出并新建画布", 2, "runtime-context");
    expect(check("B", "write")).toContain("未执行外部操作");
    expect(check("B", page, { action: "open" })).toContain("未执行跨页操作");
    listeners.get("agent/disposed")({ agent: { id: "A" } });
    expect(check("A", page, { action: "open" })).toContain("未执行跨页操作");
  } finally {
    listeners.get("dispose")();
  }
});

it("carries each concurrent tool's own session on local MCP requests only", async () => {
  const plugin = await import(
    pathToFileURL(resolve(import.meta.dirname, "../../../../../src-tauri/src/cmd/harness-session.mjs")).href
  );
  const listeners = new Map();
  const turns: string[] = [];
  const server = createServer((req, res) => {
    if (req.headers["x-flux-turn"]) turns.push(String(req.headers["x-flux-turn"]));
    res.end(req.headers["x-flux-session"] ?? "none");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test server");
  const origin = "http://127.0.0.1:" + address.port;
  try {
    const allow = ["mcp__flux_graph__expand_branch"];
    const tools = allow.map((name) => ({ name }));
    const ctx = {
      on: (event: string, listener: unknown) => listeners.set(event, listener),
      agents: { currentInitiator: () => ({ id: "other" }) },
      tools: { getAll: () => tools, guard: vi.fn() },
      systemPrompt: { section: vi.fn(), context: vi.fn() },
    };
    await plugin.apply(ctx, { origin, allow });
    const run = (id: string, path: string, definition = tools[0]) =>
      listeners.get("tools/execute")({ agent: { id }, definition }, async () => {
        await delay(id === "A" ? 10 : 1);
        return (await fetch(origin + path, { method: "POST" })).text();
      });
    expect(await Promise.all([run("A", "/mcp"), run("B", "/mcp"), run("C", "/other")])).toEqual(["A", "B", "none"]);
    for (const name of ["web_fetch", "web_search", "pwsh"]) {
      expect(await run("A", "/mcp", { name })).toBe("none");
    }
    listeners.get("agent/inbox/inserted")({ agent: { id: "A" } });
    const first = run("A", "/mcp");
    listeners.get("agent/inbox/inserted")({ agent: { id: "A" } });
    await Promise.all([first, run("A", "/mcp"), run("A", "/other")]);
    expect(turns).toHaveLength(2);
    expect(new Set(turns).size).toBe(2);
  } finally {
    listeners.get("dispose")?.();
    server.close();
  }
});

type LiveUI = {
  inspect: (expression: string) => Promise<any>;
  request: (method: string, params?: object) => Promise<any>;
  composer: string;
};

async function checkSessionUI(
  exe: string,
  cwd: string,
  url: string,
  live?: (ui: LiveUI) => Promise<void>,
  official = false,
) {
  const browser = spawn(
    exe,
    [
      "--headless=new",
      "--disable-gpu",
      "--disable-background-networking",
      "--no-first-run",
      "--no-default-browser-check",
      "--remote-debugging-pipe",
      "--user-data-dir=" + join(cwd, "browser"),
      "about:blank",
    ],
    {
      windowsHide: true,
      stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
    },
  );
  const ended = once(browser, "exit");
  let id = 0;
  let buffer = "";
  const waiting = new Map<number, (reply: any) => void>();
  browser.stdio[4]!.on("data", (chunk) => {
    buffer += chunk.toString();
    const messages = buffer.split("\0");
    buffer = messages.pop()!;
    for (const raw of messages) {
      const msg = JSON.parse(raw);
      waiting.get(msg.id)?.(msg);
      waiting.delete(msg.id);
    }
  });
  let sessionId: string | undefined;
  const request = (method: string, params = {}) =>
    new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timeout " + method)), 10000);
      waiting.set(++id, (msg) => {
        clearTimeout(timer);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      });
      (browser.stdio[3] as import("node:stream").Writable).write(
        JSON.stringify({ id, method, params, sessionId }) + "\0",
      );
    });
  try {
    const { targetId } = await request("Target.createTarget", { url: "about:blank" });
    sessionId = (await request("Target.attachToTarget", { targetId, flatten: true })).sessionId;
    await request("Page.enable");
    const quick = await readFile(
      resolve(import.meta.dirname, "../../../../../src-tauri/src/cmd/harness-quick.js"),
      "utf8",
    );
    if (!official)
      await request("Page.addScriptToEvaluateOnNewDocument", {
        source: `
      window.fluxActions = [];
      navigation.addEventListener("navigate", event => {
        const url = new URL(event.destination.url);
        if (url.pathname.startsWith("/__flux_graph__/")) {
          event.preventDefault();
          const action = JSON.parse(url.searchParams.get("request") || "null");
          window.fluxActions.push([url.pathname, action?.sessionId ?? url.searchParams.get("sessionId")]);
        }
      });
      ${quick}
    `,
      });
    await request("Page.navigate", { url });
    const inspect = async (expression: string) =>
      (await request("Runtime.evaluate", { expression, returnByValue: true })).result.value;
    const waitForPage = (condition: string) =>
      vi.waitFor(async () => expect(await inspect(`Boolean(${condition})`), condition).toBe(true), {
        timeout: 60000,
        interval: 150,
      });
    const button = (label: string) =>
      `Array.from(document.querySelectorAll('button')).find(b=>b.innerText.trim().includes("${label}")&&!b.disabled)`;
    const composer = `[...document.querySelectorAll('[data-composer-input][contenteditable="true"]')].find(e=>e.getClientRects().length)`;
    if (live) {
      await waitForPage(`(${composer}) || (${button("继续")})`);
      if (!(await inspect(`Boolean(${composer})`))) await inspect(`${button("继续")}.click()`);
      await waitForPage(official ? composer : `window.fluxActions.at(-1)?.[1] && ${composer}`);
      await live({ inspect, request, composer });
      return "";
    }
    await waitForPage(button("继续"));
    await inspect(`${button("继续")}.click()`);
    await waitForPage(button("添加 API Key"));
    await inspect(`${button("添加 API Key")}.click()`);
    await waitForPage(`document.querySelector('input[type=password]')`);
    await inspect(`document.querySelector('input[type=password]')?.focus()`);
    await request("Input.insertText", { text: "sk-" + crypto.randomUUID().replaceAll("-", "") });
    await waitForPage(button("保存并继续"));
    await inspect(`${button("保存并继续")}.click()`);
    const state = "window.fluxActions";
    await waitForPage(
      `window.fluxActions.at(-1)?.[1] && !document.querySelector('input[type=password]') && ${composer}`,
    );
    await delay(750);
    const preset = "document.querySelector('button[title=\"选择新任务使用的 Agent 预设\"]:not([disabled])')";
    await waitForPage(preset);
    await inspect(`${preset}.click()`);
    for (const mode of ["标准模式", "聊天模式", "创造模式", "Flux Graph 快速模式"])
      await waitForPage(`document.body.innerText.includes("${mode}")`);
    await inspect(`${preset}.click()`);
    const before = await inspect(state);
    expect(before.every(([kind]: string[]) => kind === "/__flux_graph__/conversation")).toBe(true);
    await inspect(`${composer}.focus()`);
    const task =
      process.env.FLUX_HARNESS_SCOPE_CHECK === "export"
        ? "请在完成后另存为 PNG 文件"
        : "将角色页面制作成含封面图的表格";
    const submittedText =
      process.env.FLUX_HARNESS_SCOPE_CHECK === "summary"
        ? "总结一下当前画布"
        : process.env.FLUX_HARNESS_SCOPE_CHECK === "menu-web"
          ? "用联网搜索的结果创建画布节点"
          : process.env.FLUX_HARNESS_SCOPE_CHECK === "menu-mixed"
            ? "参考本地文件和网页创建画布节点"
            : "Flux Graph binding test " + task;
    await request("Input.insertText", { text: submittedText });
    await waitForPage(
      `${composer}.textContent.includes(${JSON.stringify(submittedText)}) && ${composer} === document.activeElement`,
    );
    expect(await inspect(state)).toEqual(before);
    await request("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
    });
    await request("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await waitForPage('document.body.innerText.includes("TEST_DONE")');
    if (process.env.FLUX_HARNESS_SCOPE_CHECK === "summary") {
      await waitForPage(`${composer} && !${composer}.textContent.trim()`);
      await inspect(`${composer}.focus()`);
      await request("Input.insertText", { text: "请介绍你能使用哪些技能" });
      await request("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "Enter",
        code: "Enter",
        windowsVirtualKeyCode: 13,
      });
      await request("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: "Enter",
        code: "Enter",
        windowsVirtualKeyCode: 13,
      });
      await waitForPage('document.body.innerText.includes("TEST_DONE_2")');
    }
    const submitted = await inspect(state);
    const first = submitted.find(([kind]: string[]) => kind.endsWith("/prepare"))?.[1];
    expect(first, JSON.stringify(submitted)).toBeTruthy();
    await inspect(
      `[...document.querySelectorAll('button[aria-label="新建会话"]')].find(e=>e.getClientRects().length)?.click()`,
    );
    await waitForPage(
      `${state}.at(-1)?.[0].endsWith("/conversation") && ${state}.at(-1)[1] && ${state}.at(-1)[1] !== ${JSON.stringify(first)} && ${composer}`,
    );
    const second = (await inspect(state)).at(-1)?.[1];
    expect(second).toBeTruthy();
    expect(second).not.toEqual(first);
    await inspect(`${composer}.focus()`);
    await request("Input.dispatchKeyEvent", { type: "keyDown", key: "@", code: "Digit2", modifiers: 8 });
    await waitForPage("window.fluxActions.at(-1)?.[0].endsWith('/mention')");
    expect((await inspect(state)).at(-1)).toEqual(["/__flux_graph__/mention", second]);
    await inspect(
      `[...document.querySelectorAll('[data-composer-input]')].find(e=>e.getClientRects().length)?.focus()`,
    );
    await request("Input.insertText", { text: "删除选中节点之间的连线" });
    await request("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
    });
    await delay(300);
    expect((await inspect(state)).at(-1)).toEqual(["/__flux_graph__/quick", second]);
    await inspect(`document.querySelector('[data-row-key="session:${first}"]')?.click()`);
    await waitForPage(`${state}.at(-1)?.[1] === ${JSON.stringify(first)}`);
    expect((await inspect(state)).at(-1)).toEqual(["/__flux_graph__/conversation", first]);
    const point = await inspect(`(() => {
      const link = document.createElement("a");
      link.href = "https://example.org/source";
      link.textContent = "Source";
      link.style.cssText = "position:fixed;top:20px;left:20px;z-index:2147483647";
      document.body.append(link);
      const box = link.getBoundingClientRect();
      return { x: box.x + 4, y: box.y + 4, button: "left", clickCount: 1 };
    })()`);
    await request("Input.dispatchMouseEvent", { ...point, type: "mousePressed" });
    await request("Input.dispatchMouseEvent", { ...point, type: "mouseReleased" });
    await waitForPage('window.fluxActions.at(-1)?.[0].endsWith("/external")');
    return first;
  } finally {
    sessionId = undefined;
    await request("Browser.close");
    await ended;
  }
}

// Check saved measurements without starting a model or opening a user project.
it.runIf(process.env.FLUX_TOKEN_BENCH === "compare")(
  "checks each matched task against the official token budget",
  async () => {
    const loadResults = async (path: string, variant: string) => {
      const rows = JSON.parse(await readFile(path, "utf8"));
      expect(Array.isArray(rows)).toBe(true);
      const samples = new Map<number, { config: unknown; total: number }>();
      for (const row of rows) {
        const { version, index, prompt, preset, model, effort, provider, total, perStep, steps } = row;
        expect(row).toMatchObject({
          variant,
          verified: true,
          version: expect.any(String),
          prompt: expect.any(String),
          model: expect.any(String),
          preset: expect.any(String),
          effort: expect.any(String),
          provider: expect.any(String),
        });
        expect(Number.isInteger(index) && !samples.has(index)).toBe(true);
        expect(perStep).toHaveLength(steps);
        expect(perStep.every((n: number) => Number.isSafeInteger(n) && n > 0)).toBe(true);
        expect(total).toBeGreaterThan(0);
        expect(total).toBe(perStep.reduce((sum: number, n: number) => sum + n, 0));
        samples.set(index, {
          config: { version, prompt, preset, model, effort, provider, turn: row.turn ?? 1 },
          total,
        });
      }
      expect(samples.size).toBeGreaterThan(0);
      return samples;
    };
    const reference = await loadResults(process.env.FLUX_HARNESS_CONTROL!, "official");
    const embedded = await loadResults(process.env.FLUX_HARNESS_METRICS!, "embedded");
    expect(embedded.size).toBe(reference.size);
    for (const [index, control] of reference) {
      const row = embedded.get(index)!;
      expect(row.config).toEqual(control.config);
      expect.soft(row.total * 5, "Task " + index + " must be below 120% of DSH").toBeLessThan(control.total * 6);
    }
  },
);

it.runIf(["official", "embedded"].includes(process.env.FLUX_TOKEN_BENCH ?? ""))(
  "compares live canvas token usage",
  async () => {
    const { runTokenBenchmark } = await import("@/cli/HarnessTokenBenchmark");
    await runTokenBenchmark(checkSessionUI);
  },
  550000,
);

it.runIf(process.env.FLUX_HARNESS_LIVE === "three-synthetic-tasks")(
  "measures three opt-in model tasks against isolated desktop drafts",
  async () => {
    const base = join(process.env.LOCALAPPDATA!, "liren.project-graph.dev-test/harness");
    const output = process.env.FLUX_HARNESS_METRICS;
    const browser = process.env.FLUX_HARNESS_BROWSER;
    if (!output || !browser)
      throw new Error("Set FLUX_HARNESS_METRICS and FLUX_HARNESS_BROWSER before using the live profile.");
    const names = ["edit_nodes", "classify_canvas", "edit_table"];
    const firstTask = names.indexOf(process.env.FLUX_HARNESS_FROM ?? names[0]);
    const lastTask = names.indexOf(process.env.FLUX_HARNESS_TO ?? names[2]);
    if (firstTask < 0 || lastTask < firstTask) throw new Error("Invalid live test range");
    await writeFile(output, "[]", { flag: "wx" });
    const cwd = await mkdtemp(join(base, "bench-"));
    const runtime = join(base, "runtime");
    const node = join(runtime, "node-v26.15.1-win-x64/node.exe");
    const cli = join(runtime, "releases/0.4.0-rc.1/node_modules/@deepseek-ai/dsh/lib/bin.js");
    const cmd = resolve(import.meta.dirname, "../../../../../src-tauri");
    const manifest = join(cwd, "manifest.json");
    const state = join(cwd, "state.json");
    const samples: Record<string, unknown>[] = [];
    const save = () => writeFile(output, JSON.stringify(samples, null, 2), "utf8");
    const ask = async (data?: object) => {
      const id = data ? crypto.randomUUID() : "";
      if (data) {
        await writeFile(manifest + ".next", JSON.stringify({ ...data, id }));
        await rename(manifest + ".next", manifest);
      }
      return vi.waitFor(
        async () => {
          const response = JSON.parse(await readFile(state, "utf8"));
          if (response.phase === "error") throw new Error(response.message);
          if (response.phase !== "benchmark" || response.id !== id) throw new Error("Waiting for isolated draft");
          return response;
        },
        { interval: 25, timeout: 45000 },
      );
    };
    await writeFile(manifest, JSON.stringify({ harnessBenchmark: true }));
    await mkdir(join(cwd, "owners"));
    const app = spawn(join(cmd, "target/dev-test/debug/harness-check.exe"), [], {
      windowsHide: true,
      stdio: "ignore",
      env: {
        ...process.env,
        PROJECT_GRAPH_CLI_DESKTOP_ACCEPTANCE_MANIFEST_PATH: manifest,
        PROJECT_GRAPH_CLI_DESKTOP_ACCEPTANCE_STATE_PATH: state,
        PROJECT_GRAPH_REFERENCE_STORE_PATH: join(cwd, "references.json"),
        PROJECT_GRAPH_OWNERSHIP_DIRECTORY: join(cwd, "owners"),
        WEBVIEW2_USER_DATA_FOLDER: join(cwd, "WebView"),
      },
    });
    const closed = once(app, "exit");
    try {
      await ask();
      // Only the private dev-test profile is used. Never copy conversations or the user's workspace.
      await copyFile(join(base, "main/.credentials.yaml"), join(cwd, ".credentials.yaml"));
      await mkdir(join(cwd, "profiles/web"), { recursive: true });
      await copyFile(join(base, "main/profiles/web/cordis.patch.yml"), join(cwd, "profiles/web/cordis.patch.yml"));
      const start = performance.now();
      const host = spawn(node, [join(cmd, "src/cmd/harness-host.mjs"), cli], {
        cwd,
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
        env: { ...process.env, DSH_HOME: cwd, NO_PROXY: "localhost,127.0.0.1" },
      });
      const ended = once(host, "exit");
      try {
        const lines = createInterface({ input: host.stdout });
        const ready = once(lines, "line");
        host.stdin.write(JSON.stringify({ tools: harnessCatalog() }) + "\n");
        const [line] = await Promise.race([
          ready,
          ended.then(() => {
            throw new Error("Host exited");
          }),
        ]);
        const hello = JSON.parse(line);
        if (hello.type !== "ready") throw new Error("Host not ready");
        samples.push({ startupMs: Math.round(performance.now() - start) });
        await save();
        await checkSessionUI(browser, cwd, hello.url, async ({ inspect, request, composer }) => {
          samples.push({ composerMs: Math.round(performance.now() - start) });
          await save();
          const prompts = [
            "用 edit_nodes 一次把全部100个文本节点加前缀「已核-」并改色为 #1256cd，不改其他属性。",
            "用 classify_canvas 把全部100个节点按学科分类连线排版，以复习为根，数学、物理、化学、英语、历史五个已有节点为类别，练习按名称归类。",
            "用 edit_table 给100行新增文本列「学科」，按每行名称开头的学科名分类填入这两个汉字。一次读取后批量提交。",
          ];
          let queue = Promise.resolve();
          let current = "";
          let task = -1;
          let started = 0;
          let calls = 0,
            failures = 0,
            retries = 0,
            visible = 0;
          let failed = false;
          lines.on("line", (raw) => {
            const event = JSON.parse(raw);
            if (event.type !== "tool") return;
            queue = queue.then(async () => {
              calls++;
              if (failed) retries++;
              const result =
                event.sessionId === current && event.name === names[task] && !visible && calls <= 6
                  ? await ask({ task, name: event.name, input: event.input })
                  : { error: "Only the requested native tool is available. Do not repeat successful edits." };
              failed = !!result.error;
              if (failed) failures++;
              if (result.verified) visible = Math.round(performance.now() - started);
              host.stdin.write(
                JSON.stringify({
                  id: event.id,
                  result: {
                    isError: failed,
                    content: [{ type: "text", text: result.error || JSON.stringify(result.output) }],
                  },
                }) + "\n",
              );
            });
          });
          for (task = firstTask; task <= lastTask; task++) {
            if (task !== firstTask) {
              await inspect(
                `[...document.querySelectorAll('button[aria-label="新建会话"]')].find(e=>e.getClientRects().length)?.click()`,
              );
            }
            await vi.waitFor(
              async () => {
                const id = await inspect("window.fluxActions.at(-1)?.[1]");
                if (!id || id === current || !(await inspect(`Boolean(${composer})`)))
                  throw new Error("Waiting for fresh composer");
              },
              { timeout: 15000, interval: 150 },
            );
            const next = await inspect("window.fluxActions.at(-1)?.[1]");
            if (!next || next === current) throw new Error("Fresh conversation unavailable");
            current = next;
            await ask({ task });
            calls = failures = retries = visible = 0;
            failed = false;
            await inspect(`${composer}.focus()`);
            await request("Input.insertText", {
              text:
                prompts[task] +
                " 只调用对应的 flux_graph 工具，不访问外部数据或文件。完成后仅回复 OK_DONE，失败仅回复 TASK_FAILED。",
            });
            await vi.waitFor(
              async () => {
                expect(
                  await inspect(
                    `${composer} === document.activeElement && ${composer}.textContent.includes("TASK_FAILED") && window.fluxActions.at(-1)?.[1] === ${JSON.stringify(current)}`,
                  ),
                ).toBe(true);
              },
              { timeout: 5000 },
            );
            started = performance.now();
            await request("Input.dispatchKeyEvent", {
              type: "keyDown",
              key: "Enter",
              code: "Enter",
              windowsVirtualKeyCode: 13,
            });
            await request("Input.dispatchKeyEvent", {
              type: "keyUp",
              key: "Enter",
              code: "Enter",
              windowsVirtualKeyCode: 13,
            });
            let outcome = "";
            while (performance.now() - started < 110000) {
              await delay(120);
              outcome = await inspect(`(() => {
                const lines = document.body.innerText.split("\\n").map(t=>t.trim());
                if (lines.includes("OK_DONE")) return "ok";
                if (lines.includes("TASK_FAILED")) return "failed";
                if (lines.some(t=>/余额不足|认证失败|invalid api key|insufficient balance|未配置.*密钥|401 Unauthorized/i.test(t))) return "auth";
                if (window.fluxActions.at(-1)?.[0].endsWith("/settled")) return "settled";
                return "";
              })()`);
              if (outcome) break;
            }
            const diagnostic = await inspect(`(() => {
              const text = document.body.innerText;
              const markers = ["401", "403", "429", "502", "504", "400", "登录失败", "重新登录", "请求失败", "模型不可用",
                "余额不足", "错误", "凭据", "API Key", "超时", "认证", "授权", "fetch failed", "network", "error", "certificate",
                "connect", "unauthorized", "forbidden", "请求过于频繁", "权限", "允许一次", "deepseek-flash", "DeepSeek V4 Flash"];
              return markers.filter(t=>text.toLowerCase().includes(t.toLowerCase()));
            })()`);
            await queue;
            const elapsed = Math.round(performance.now() - started);
            samples.push({
              task: names[task],
              calls,
              failures,
              retries,
              verified: !!visible,
              visibleMs: visible || null,
              replyMs: outcome && visible ? elapsed - visible : null,
              elapsedMs: elapsed,
              outcome: outcome || "timeout",
              diagnostic,
            });
            await save();
            if (!outcome || outcome === "auth" || (!calls && outcome !== "ok")) break;
          }
        });
        expect(samples.filter((s) => s.verified && (s.outcome === "ok" || s.outcome === "settled"))).toHaveLength(
          lastTask - firstTask + 1,
        );
      } finally {
        host.stdin.end();
        await ended;
      }
    } finally {
      app.kill();
      await closed;
      await rm(cwd, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 });
    }
  },
  470000,
);

it.runIf(process.env.FLUX_HARNESS_SMOKE === "1")(
  "boots the private Harness with the full tool catalog and authenticates the UI",
  async () => {
    const cwd = await mkdtemp(join(tmpdir(), "flux-harness-"));
    const script = resolve(import.meta.dirname, "../../../../../src-tauri/src/cmd/harness-host.mjs");
    const runtime =
      process.env.FLUX_HARNESS_TEST_ROOT ||
      join(process.env.LOCALAPPDATA!, "liren.project-graph.dev-test/harness/runtime");
    const version = process.env.FLUX_HARNESS_TEST_VERSION || "0.3.0-rc.5";
    const node = join(runtime, "node-v26.15.1-win-x64/node.exe");
    const cli = join(runtime, "releases", version, "node_modules/@deepseek-ai/dsh/lib/bin.js");
    const fast = process.env.FLUX_HARNESS_FAST === "1";
    const publicPage = process.env.FLUX_HARNESS_PUBLIC_PAGE === "1";
    const exportRequested = process.env.FLUX_HARNESS_SCOPE_CHECK === "export";
    const summary = process.env.FLUX_HARNESS_SCOPE_CHECK === "summary";
    const api = await startHarnessTestWeb(cwd, fast, publicPage, process.env.FLUX_HARNESS_SCOPE_CHECK);
    const started = performance.now();
    const child = spawn(node, [script, cli], {
      cwd,
      env: {
        ...process.env,
        DSH_HOME: cwd,
        FLUX_DSH_CLI: "invalid",
        FLUX_DSH_NODE: "invalid",
        NODE_USE_ENV_PROXY: "1",
        HTTPS_PROXY: "http://127.0.0.1:1",
        HTTP_PROXY: "http://127.0.0.1:1",
        NO_PROXY: publicPage ? "localhost,127.0.0.1,example.com" : "localhost,127.0.0.1",
        DEEPSEEK_API_KEY: "",
        DEEPSEEK_BASE_URL: api.origin,
        DEEPSEEK_SEARCH_BASE_URL: api.origin,
      },
      windowsHide: true,
      stdio: ["pipe", "pipe", "inherit"],
    });
    const done = once(child, "exit");
    const timeout = setTimeout(() => child.stdin.end(), 240000);
    try {
      const lines = createInterface({ input: child.stdout });
      child.stdin.write(JSON.stringify({ tools: harnessCatalog() }) + "\n");
      for await (const line of lines) {
        const message = JSON.parse(line);
        expect(message.type).toBe("ready");
        expect(message.discovered).toBe(true);
        console.info("Harness ready (ms)", Math.round(performance.now() - started));
        const skill = await readFile(join(cwd, "workspace/.dsh/skills/flux-graph-native/SKILL.md"), "utf8");
        expect(await readFile(join(cwd, "workspace/AGENTS.md"), "utf8")).toContain("import_images");
        expect(skill).toContain("import_images");
        expect(skill).toContain("edit_settings");
        const url = new URL(message.url);
        expect(url.hostname).toBe("127.0.0.1");
        if (process.env.FLUX_HARNESS_BROWSER) {
          const { project, recordStep } = fixture();
          const add = vi.fn();
          Object.assign(project.stageManager, { add });
          if (summary) {
            Object.assign(project.stageManager, { getHeaderTables: outlineTables });
            mock.invoke
              .mockResolvedValueOnce({ ok: true, value: outlinePage(0, 200) })
              .mockResolvedValueOnce({ ok: true, value: outlinePage(200, 200) });
          }
          const starts: string[] = [];
          const calls: { name: string; input: unknown; sessionId: string; turnId: string }[] = [];
          lines.on("line", async (line) => {
            const event = JSON.parse(line);
            if (event.type === "session") starts.push(event.sessionId);
            if (event.type === "tool") {
              calls.push(event);
              let text = "flux-created";
              let isError = false;
              try {
                if (event.name === "flux_context" && summary)
                  text = JSON.stringify(await runHarnessTool("flux_context", event.input, approve));
                else if (event.name === "create_nodes") await runHarnessTool("create_nodes", event.input, approve);
                else if (!exportRequested || event.name !== "export_canvas") throw new Error("Unexpected canvas tool");
              } catch (error) {
                isError = true;
                text = String(error);
              }
              const result = { isError, content: [{ type: "text", text }] };
              child.stdin.write(JSON.stringify({ id: event.id, result }) + "\n");
            }
          });
          const first = await checkSessionUI(process.env.FLUX_HARNESS_BROWSER, cwd, message.url);
          expect(starts).toEqual(summary ? [first, first] : [first]);
          const events = await vi.waitFor(
            async () => {
              const entries = await readHarnessEvents(cwd, first);
              if (!entries.some((entry) => entry.type === "request/header")) {
                throw new Error(
                  "Waiting for request header: " +
                    entries
                      .map((e) => e.type)
                      .slice(-15)
                      .join(","),
                );
              }
              return entries;
            },
            { interval: 200, timeout: 12000 },
          );
          const header = events.find((e) => e.type === "request/header")?.data.header;
          const names = header?.tools.map((t: { name: string }) => t.name);
          const native = harnessCatalog().map((t) => "mcp__flux_graph__" + t.name);
          console.info(
            "Harness tools",
            native.length,
            names.filter((n: string) => !native.includes(n)),
          );
          const expected = [...native, "web_search", "web_fetch"];
          console.info("Request sizes", api.sizes, api.steps);
          if (summary) {
            console.info("Session tool definitions (chars)", JSON.stringify(header?.tools).length);
            expect(calls).toMatchObject([
              { name: "flux_context", sessionId: first, turnId: expect.any(String), input: { include: ["outline"] } },
            ]);
            expect(api.steps).toEqual(["end", "end"]);
            expect(api.guidance).toEqual([true, true]);
            expect(api.sizes[0].catalog).toBe(false);
            expect(api.sizes[0].outline).toBe(true);
            expect(api.sizes[1].native).toBe(native.length);
            if (!fast) expect(api.sizes[1].catalog).toBe(true);
            expect(names.filter((name: string) => native.includes(name))).toHaveLength(3);
            expect(recordStep).not.toHaveBeenCalled();
            return;
          }
          if (process.env.FLUX_HARNESS_SCOPE_CHECK === "menu-mixed") {
            expect(names).toEqual(
              expect.arrayContaining(["read", "web_search", "web_fetch", "mcp__flux_graph__create_nodes"]),
            );
            expect(api.sizes[0].native).toBe(2);
          } else if (process.env.FLUX_HARNESS_SCOPE_CHECK === "menu-web") {
            expect(api.sizes).toHaveLength(4);
            for (const size of api.sizes) {
              expect(size).toMatchObject({ native: 2, web: 2, catalog: false });
              expect(size.tools).toBeLessThan(12000);
            }
          } else if (fast) expect([...names].sort()).toEqual(expected.sort());
          else
            expect(names).toEqual(
              expect.arrayContaining([
                ...expected,
                "subagent",
                "read",
                "plugin_manager",
                process.platform === "win32" ? "pwsh" : "bash",
              ]),
            );
          console.info("Harness dispatch", api.paths, api.steps);
          for (const e of events.filter((e) => e.type === "tool/result" && e.data.message.isError))
            console.warn(e.data.message.content[0].text?.slice(0, 200));
          expect(api.guidance).toEqual(api.steps.map(() => true));
          expect(api.steps).toEqual([
            ...api.attempts.map((tool) => tool.name),
            "web_search",
            "web_fetch",
            "mcp__flux_graph__create_nodes",
            ...(exportRequested ? ["mcp__flux_graph__export_canvas"] : []),
            "end",
          ]);
          expect(add).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ text: publicPage ? "Example Domain" : "flux-page" }),
            true,
          );
          expect(recordStep).toHaveBeenCalledTimes(1);
          expect(api.paths.filter((p) => p.startsWith("/v1/tools/"))).toEqual(
            publicPage ? ["/v1/tools/search"] : ["/v1/tools/search", "/v1/tools/fetch"],
          );
          const denied = events.filter((e) => e.type === "tool/result" && e.data.message.isError);
          expect(denied).toHaveLength(api.attempts.length);
          for (const entry of denied) expect(JSON.stringify(entry.data.message.content)).toContain("本会话绑定画布");
          await expect(readFile(join(cwd, "unexpected.txt"))).rejects.toMatchObject({ code: "ENOENT" });
          expect(calls).toMatchObject([
            {
              sessionId: first,
              turnId: expect.any(String),
              name: "create_nodes",
              input: { texts: [publicPage ? "Example Domain" : "flux-page"] },
            },
            ...(exportRequested
              ? [
                  {
                    sessionId: first,
                    turnId: calls[0].turnId,
                    name: "export_canvas",
                    input: { path: join(cwd, "explicit.png") },
                  },
                ]
              : []),
          ]);
          return;
        }
        const response = await fetch(url, { redirect: "manual" });
        const cookie = response.headers.get("set-cookie")?.split(";")[0];
        if (!cookie) throw new Error("Harness did not issue a session cookie");
        const ui = await fetch(url.origin, { headers: { cookie } });
        expect(ui.status).toBe(200);
        expect((await ui.text()).includes("<html")).toBe(true);
        return;
      }
      throw new Error("Harness exited before it was ready");
    } finally {
      clearTimeout(timeout);
      api.close();
      child.stdin.end();
      await done;
      await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 });
    }
  },
  255000,
);

it("requires a project ID except for scoped context reads and shortcuts", () => {
  const catalog = harnessCatalog();
  expect(catalog).toHaveLength(builtInToolCatalog.length + 33);
  expect(catalog.map((entry) => entry.name)).toContain("workspace_delete");
  expect(catalog.find((entry) => entry.name === "orient_edges")?.inputSchema.required).toEqual(["scope", "direction"]);
  for (const name of ["import_images", "create_nodes", "import_text", "export_canvas", "edit_settings"])
    expect(catalog.find((entry) => entry.name === name)?.inputSchema.properties).toBeDefined();
  for (const tool of catalog) {
    expect(tool.inputSchema.type, tool.name).toBe("object");
    expect(tool.description).not.toContain("run_code");
  }
  for (const tool of builtInToolCatalog) {
    const schema = catalog.find((entry) => entry.name === tool.name)?.inputSchema;
    if (["get_all_nodes", "table_get_schema", "table_query_rows"].includes(tool.name)) {
      expect(schema?.required ?? []).not.toContain("projectId");
    } else expect(schema?.required).toContain("projectId");
    expect(schema).not.toHaveProperty("$schema");
  }
});

it("scopes implicit reads to the same recent canvas and never infers a project for writes", async () => {
  fixture();
  await runHarnessTool("flux_context", {}, approve);
  await expect(runHarnessTool("table_get_schema", {}, approve)).resolves.toBe("changed");
  await expect(runHarnessTool("edit_text_node", {}, approve)).rejects.toThrow("target canvas");
  await expect(runHarnessTool("table_query_rows", { projectId: "different" }, approve)).rejects.toThrow(
    "target canvas",
  );
  fixture();
  await expect(runHarnessTool("table_query_rows", {}, approve)).rejects.toThrow("target canvas");
  expect(mock.invoke).toHaveBeenCalledTimes(1);
});

async function readQuick(name: string, input = {}) {
  return (await runHarnessTool(name, input, approve)) as { ticket: string };
}

it("renames and recolors multiple nodes in one history step with a single-use ticket", async () => {
  const { nodes, recordStep } = fixture();
  const { ticket } = await readQuick("edit_nodes");
  const args = {
    ticket,
    changes: [
      { ids: [2], text: "数量" },
      { ids: [3, 4], color: "#1166ff80" },
    ],
  };
  await expect(runHarnessTool("edit_nodes", args, approve)).resolves.toMatchObject({ updated: 3 });
  expect(nodes[1].text).toBe("数量");
  expect(nodes[2].color.a).toBeCloseTo(128 / 255);
  expect(nodes[3].color.b).toBe(255);
  expect(recordStep).toHaveBeenCalledTimes(1);
  await expect(runHarnessTool("edit_nodes", args, approve)).rejects.toThrow();
});
it("rejects changed selections and duplicate ids before applying a partial edit", async () => {
  const { nodes, recordStep } = fixture();
  nodes[1].isSelected = true;
  const { ticket } = await readQuick("edit_nodes", { selectedOnly: true });
  nodes[3].isSelected = true;
  await expect(
    runHarnessTool("edit_nodes", { ticket, selectedOnly: true, changes: [{ ids: [1], text: "x" }] }, approve),
  ).rejects.toThrow();
  const next = await readQuick("edit_nodes");
  await expect(
    runHarnessTool("edit_nodes", { ticket: next.ticket, changes: [{ ids: [2, 2], text: "x" }] }, approve),
  ).rejects.toThrow();
  expect(nodes[1].text).toBe("数字");
  expect(recordStep).not.toHaveBeenCalled();
});
it("validates the whole tree plan before review and detects newly occupied paths", async () => {
  const apply = async (paths: string[], review = approve) => {
    const { ticket } = await readQuick("organize_tree");
    return runHarnessTool("organize_tree", { ticket, folders: ["Archive"], moves: [{ paths, to: "Archive" }] }, review);
  };
  await expect(apply(["../outside.prg"])).rejects.toThrow();
  await expect(apply(["map.prg", "map.prg"])).rejects.toThrow();
  expect(approve).not.toHaveBeenCalled();
  await expect(
    apply(
      ["map.prg"],
      vi.fn(async () => false),
    ),
  ).rejects.toThrow("Cancelled");
  const { ticket } = await readQuick("organize_tree");
  await expect(
    runHarnessTool("organize_tree", { ticket, folders: ["Archive"] }, async () => {
      mock.workspace.readTree.mockImplementation(async () => [
        { kind: "dir", path: move.root + "/Archive", children: [] },
      ]);
      return true;
    }),
  ).rejects.toThrow("文件树已变化");
  expect(mock.move).not.toHaveBeenCalled();
  expect(mock.workspace.createFolder).not.toHaveBeenCalled();
});

it("creates a column without reading table rows and reviews known tree paths in one call", async () => {
  const { project } = fixture();
  const addCustomColumn = vi.fn(() => ({ id: "progress", name: "进度", type: "select" }));
  const getRows = vi.fn();
  Object.assign(project, { stageTable: { getColumns: () => [], addCustomColumn, getRows } });
  await expect(
    runHarnessTool("edit_table", { add: [{ name: "进度", type: "select" }] }, approve),
  ).resolves.toMatchObject({ added: 1 });
  expect(addCustomColumn).toHaveBeenCalledOnce();
  expect(getRows).not.toHaveBeenCalled();
  await expect(runHarnessTool("organize_tree", { folders: ["归档"] }, async () => false)).rejects.toThrow("Cancelled");
  expect(mock.workspace.createFolder).not.toHaveBeenCalled();
  mock.settings.viewerMode = true;
  await expect(runHarnessTool("organize_tree", { folders: ["归档"] }, approve)).rejects.toThrow("Read-only");
});

it("keeps a node ticket valid across a table read on the same canvas", async () => {
  const { project } = fixture();
  Object.assign(project, {
    stageTable: { getRows: () => [], getColumns: () => [], getActiveView: () => ({ id: "test" }) },
  });
  const { ticket } = await readQuick("edit_nodes");
  await readQuick("edit_table");
  await expect(
    runHarnessTool("edit_nodes", { ticket, changes: [{ ids: [1], text: "new" }] }, approve),
  ).resolves.toMatchObject({ updated: 1 });
});

it("reads 100 canvas rows together and submits 100 distinct cell changes in one batch", async () => {
  const { project } = fixture();
  const rows = Array.from({ length: 100 }, (_, i) => ({
    uuid: "row-" + i,
    primaryText: "Item " + i,
    tableFields: {},
  }));
  const updateRowsCustomFields = vi.fn(() => rows.map((r) => r.uuid));
  Object.assign(project, {
    stageTable: {
      getRows: () => rows,
      getColumns: () => [{ id: "count", name: "Count", type: "number" }],
      getActiveView: () => ({ id: "v", type: "table" }),
      updateRowsCustomFields,
    },
  });
  const page = await readQuick("edit_table");
  expect(page).toMatchObject({ total: 100, nextOffset: null });
  expect((await readQuick("edit_table")).ticket).toBe(page.ticket);
  const updates = rows.map((_, i) => ({ rows: [i + 1], cells: { Count: i } }));
  await expect(runHarnessTool("edit_table", { ticket: page.ticket, updates }, approve)).resolves.toMatchObject({
    rows: 100,
  });
  expect(updateRowsCustomFields).toHaveBeenCalledTimes(1);
  expect(updateRowsCustomFields).toHaveBeenCalledWith(rows.map(({ uuid }, i) => ({ uuid, patch: { count: i } })));
  expect((await readQuick("edit_table")).ticket).not.toBe(page.ticket);
  rows.push(...rows.map((row) => ({ ...row, uuid: "more-" + row.uuid })), {
    uuid: "last",
    primaryText: "Last",
    tableFields: {},
  });
  const more = await readQuick("edit_table");
  expect(more).toMatchObject({ total: 201, nextOffset: 200 });
  const last = await readQuick("edit_table", { offset: 200 });
  expect(last).toMatchObject({ offset: 200, nextOffset: null, rows: [{ id: 1, text: "Last" }] });
  await expect(runHarnessTool("edit_table", { ticket: last.ticket, updates: [updates[0]] }, approve)).rejects.toThrow();
  expect(updateRowsCustomFields).toHaveBeenCalledTimes(1);
});

it("uses the focused workspace view and checks both document and row IDs before writing", async () => {
  const update = vi.fn(async () => true);
  const row = { docId: "A", uuid: "row", primaryText: "Example", tableFields: {} };
  const dataSource = {
    getActiveView: () => ({ id: "view" }),
    getFilters: () => [],
    getFilterGroup: () => null,
    getSort: () => null,
    getColumns: () => [{ id: "count", type: "number", name: "Count" }],
    queryPage: async () => ({ rows: [row], totalCount: 1 }),
    updateRowCustomFields: update,
  };
  mock.focused = { isWorkspaceTableTab: true, dataSource };
  const input = { root: move.root, viewId: "view" };
  await expect(runHarnessTool("flux_context", {}, approve)).resolves.toMatchObject({
    viewId: "view",
    projectId: undefined,
  });
  await expect(runHarnessTool("workspace_table", input, approve)).resolves.toMatchObject({ totalCount: 1 });
  const edits = { docId: "A", uuid: "row", cells: { count: 4 } };
  await expect(
    runHarnessTool("workspace_table", { ...input, updates: [{ ...edits, docId: "B" }] }, approve),
  ).rejects.toThrow("Invalid workspace table row");
  const args = { ...input, updates: [edits] };
  await expect(runHarnessTool("workspace_table", args, async () => false)).rejects.toThrow("Cancelled");
  expect(update).not.toHaveBeenCalled();
  await runHarnessTool("workspace_table", args, approve);
  expect(update).toHaveBeenCalledWith("row", { count: 4 }, "A");
  update.mockClear();
  const quick = async (review: () => Promise<boolean>) => {
    const { ticket } = await readQuick("edit_table");
    return runHarnessTool("edit_table", { ticket, updates: [{ rows: [1], cells: { Count: 9 } }] }, review);
  };
  await expect(quick(async () => false)).rejects.toThrow("Cancelled");
  await expect(
    quick(async () => {
      row.primaryText = "changed";
      return true;
    }),
  ).rejects.toThrow();
  expect(update).not.toHaveBeenCalled();
  await quick(approve);
  expect(update).toHaveBeenCalledWith("row", { count: 9 }, "A");
  expect(mock.invoke).not.toHaveBeenCalled();
});

it("routes node edits and table writes to the current project only", async () => {
  const context = await runHarnessTool("flux_context", {}, approve);
  expect(context).toMatchObject({ projectId: "active", selectionCount: 1 });
  for (const name of ["edit_text_node", "table_update_cells"]) {
    await expect(runHarnessTool(name, { projectId: "other" }, approve)).rejects.toThrow("target canvas");
    await expect(runHarnessTool(name, { projectId: "active", data: "input" }, approve)).resolves.toBe("changed");
    expect(mock.invoke).toHaveBeenLastCalledWith(name, { data: "input" });
  }
  expect(mock.invoke).toHaveBeenCalledTimes(2);
});

it("skips native approval with full access and respects changes to the preference immediately", async () => {
  mock.settings.aiHarnessFullAccess = true;
  const review = vi.fn(async () => false);
  const input = { projectId: "active", refs: ["n128", "n129"] };
  await expect(runHarnessTool("delete_nodes", input, review)).resolves.toBe("changed");
  expect(mock.invoke).toHaveBeenCalledWith("delete_nodes", { refs: input.refs });
  await runHarnessTool("edit_settings", { showGrid: false }, review);
  expect(mock.settings.showGrid).toBe(false);
  await runHarnessTool("workspace_change", move, review);
  expect(mock.move).toHaveBeenCalledOnce();
  await expect(runHarnessTool("delete_nodes", { ...input, projectId: "B" }, review)).rejects.toThrow("target canvas");
  mock.settings.viewerMode = true;
  await expect(runHarnessTool("delete_nodes", input, review)).rejects.toThrow("Read-only");
  expect(review).not.toHaveBeenCalled();
  mock.settings.viewerMode = false;
  mock.settings.aiHarnessFullAccess = false;
  await expect(runHarnessTool("delete_nodes", input, review)).rejects.toThrow("Cancelled");
  expect(review).toHaveBeenCalledOnce();
  expect(mock.invoke).toHaveBeenCalledOnce();
});

it("keeps viewer mode read-only and asks before deleting", async () => {
  const input = { projectId: "active" };
  mock.settings.viewerMode = true;
  await expect(runHarnessTool("table_update_cells", input, approve)).rejects.toThrow("Read-only");
  await expect(runHarnessTool("workspace_change", move, approve)).rejects.toThrow("Read-only");
  mock.settings.viewerMode = false;
  await expect(runHarnessTool("delete_all_nodes", input, async () => false)).rejects.toThrow("Cancelled");
  expect(mock.invoke).not.toHaveBeenCalled();
});

it("requires a reviewed tree item and checks the root again before changing it", async () => {
  await expect(runHarnessTool("workspace_change", { ...move, path: "d:/maps/../map.prg" }, approve)).rejects.toThrow();
  await expect(
    runHarnessTool("workspace_change", { ...move, action: "rename", value: "../outside" }, approve),
  ).rejects.toThrow();
  expect(approve).not.toHaveBeenCalled();
  await expect(runHarnessTool("workspace_change", move, async () => false)).rejects.toThrow("Cancelled");
  await expect(
    runHarnessTool("workspace_change", move, async () => {
      mock.workspace.root = "d:/other";
      return true;
    }),
  ).rejects.toThrow("Workspace changed");
  expect(mock.move).not.toHaveBeenCalled();
  mock.workspace.root = move.root;
  const original = await mock.workspace.readTree();
  await runHarnessTool("workspace_change", move, approve);
  expect(mock.move).toHaveBeenCalledWith(move.path, move.value);
  mock.workspace.readTree.mockReset();
  mock.rename.mockImplementationOnce(async () => {
    mock.workspace.readTree.mockImplementation(async () =>
      original.map((n) => (n.kind === "page" ? { ...n, path: move.root + "/Diagram.prg" } : n)),
    );
    return move.root + "/Diagram.prg";
  });
  await runHarnessTool("workspace_change", { ...move, action: "rename", value: "Diagram" }, approve);
  expect(mock.rename).toHaveBeenCalledWith(move.path, "Diagram");
  mock.workspace.readTree.mockReset();
  mock.workspace.createFolder.mockImplementationOnce(async () => {
    mock.workspace.readTree.mockImplementation(async () => [
      ...original,
      { kind: "dir", path: move.root + "/Notes", children: [] },
    ]);
    return move.root + "/Notes";
  });
  await runHarnessTool(
    "workspace_change",
    { ...move, path: move.root, action: "create_folder", value: "Notes" },
    approve,
  );
  expect(mock.workspace.createFolder).toHaveBeenCalledWith(move.root, "Notes");
});
