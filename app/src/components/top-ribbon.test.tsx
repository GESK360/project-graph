// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Project } from "@/core/Project";
import { InkTransform } from "@/core/service/controlService/controller/InkTransform";
import {
  bindTextSelection,
  styledRanges,
  formatText,
  layoutText,
  highlightedSpan,
} from "@/core/stage/stageObject/entity/TextFormatting";
import { PenStroke } from "@/core/stage/stageObject/entity/PenStroke";
import { Settings } from "@/core/service/Settings";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import {
  applyLink,
  detectWebLink,
  linkAt,
  normalizeWebLink,
  normalizeLinkAddress,
  type LinkTarget,
} from "@/core/stage/stageObject/entity/TextLinks";
import { RibbonKeybindDialog } from "./ribbon-keybind-dialog";
import { OverlayHost } from "@/components/overlay-host";
import { Dialog } from "@/components/ui/dialog";
import { onOpenFile } from "@/core/service/GlobalMenu";
import { handleDeepLink } from "@/core/service/dataFileService/DeepLinkHandler";
import {
  findKeyBindConflicts,
  isKeyBindOverlap,
  KeyBindsUI,
} from "@/core/service/controlService/shortcutKeysEngine/KeyBindsUI";
import {
  cycleRibbonBackgroundGrid,
  getActiveRibbonBackgroundMode,
  RIBBON_SHORTCUT_SECTIONS,
} from "@/core/service/controlService/shortcutKeysEngine/ribbonShortcuts";
import { allKeyBinds } from "@/core/service/controlService/shortcutKeysEngine/shortcutKeysRegister";
import { LinkEditor, openWebLink } from "./link-editor";
import { open } from "@tauri-apps/plugin-shell";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { Vector } from "@graphif/data-structures";
import TopRibbon, { type RibbonSectionId } from "./top-ribbon";
import WorkspaceOutlineRail, { buildOutlineRows } from "./workspace/WorkspaceOutlineRail";

const mock = vi.hoisted(() => ({
  tab: undefined as Project | undefined,
  readOnly: false,
  run: vi.fn(),
  storeData: new Map<string, unknown>(),
}));
vi.mock("@/utils/store", () => ({
  createStore: async () => ({
    get: async (key: string) => mock.storeData.get(key),
    set: async (key: string, value: unknown) => {
      mock.storeData.set(key, value);
    },
    clear: async () => {
      mock.storeData.clear();
    },
    save: async () => {},
  }),
}));
vi.mock("./global-menu-content", () => ({
  chooseWorkspace: () => mock.run("openSpace"),
  menuAction: (id: string) => ({ disabled: false, onClick: () => mock.run(id) }),
  WorkspaceToggleButton: () => <button>workspace</button>,
}));
vi.mock("jotai", () => ({ useAtomValue: () => mock.tab }));
vi.mock("@/state", () => ({ activeResourceTabAtom: {}, activeDockedTabAtom: {} }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/core/Project", () => ({ Project: class {}, service: () => (target: unknown) => target }));
vi.mock("@/core/service/Settings", () => ({
  Settings: {
    mouseLeftMode: "selectAndMove",
    use: (key: string) => [
      key === "globalMenuConfig"
        ? [{ id: "file", children: ["importSub", "exportSub"].map((id) => ({ id, children: [{ type: "item", id }] })) }]
        : key === "viewerMode"
          ? mock.readOnly
          : key === "windowBackgroundAlpha"
            ? 1
            : false,
    ],
  },
  getSelectedHandwritingPen: () => ({ width: 4, color: "#234567" }),
}));
vi.mock("@/core/service/GlobalMenu", () => ({ GlobalMenu: () => <nav>Original menu</nav>, onOpenFile: vi.fn() }));
vi.mock("@/core/service/dataFileService/DeepLinkHandler", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/core/service/dataFileService/DeepLinkHandler")>()),
  handleDeepLink: vi.fn(),
}));
vi.mock("@/components/overlay-host", () => ({ OverlayHost: { open: vi.fn(), close: vi.fn() } }));
vi.mock("@tauri-apps/plugin-shell", () => ({ open: vi.fn() }));
vi.mock("@/utils/externalOpen", () => ({ openBrowserOrFileByEntity: vi.fn() }));
vi.mock("@/utils/font", () => ({
  getMultiLineTextSize: () => new Vector(100, 30),
  getTextSize: () => new Vector(100, 30),
}));
vi.mock("@/core/render/canvas2d/renderer", () => ({ Renderer: { FONT_SIZE: 32, NODE_PADDING: 12 } }));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let project: Project;
let first: TextNode;
let second: TextNode;
let parent: Section;
const edges: { source: TextNode; target: TextNode; lineType: string }[] = [];
const listeners = new Set<() => void>();

function Shell() {
  const [section, setSection] = useState<RibbonSectionId | null>("view");
  return (
    <>
      <TopRibbon section={section} onSectionChange={setSection} />
      <WorkspaceOutlineRail project={project} viewerMode={mock.readOnly} />
    </>
  );
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  mock.readOnly = false;
  edges.length = 0;
  project = Object.assign(Object.create(Project.prototype), {
    camera: { location: Vector.getZero(), currentScale: 1, targetScale: 1, addScaleFollowMouseLocationTime: vi.fn() },
    stageManager: {
      getSelectedEntities: () => [first, second],
      tableFor: () => undefined,
      getSingleSelectedStroke: () => project.stageManager.getSelectedEntities().find((n) => n instanceof PenStroke),
      getEntities: () => [first, second, parent],
      get: (uuid: string) => [first, second, parent].find((n) => n.uuid === uuid),
      findEntityByLocation: () => first,
      getLineEdges: () => edges,
      isHiddenByBranchCollapse: () => false,
      revealBranch: vi.fn(),
      clearSelectAll: vi.fn(),
      add: vi.fn(),
    },
    controller: { resetCountdownTimer: vi.fn(), setHandwritingMode: vi.fn(), syncCanvasCursor: vi.fn() },
    renderer: { transformView2World: (pt: Vector) => pt, transformWorld2View: (pt: Vector) => pt },
    syncAssociationManager: { syncFrom: vi.fn() },
    historyManager: { recordStep: vi.fn(() => listeners.forEach((refresh) => refresh())) },
    stageTable: {
      subscribeSelection: () => () => {},
      subscribe: (refresh: () => void) => {
        listeners.add(refresh);
        return () => listeners.delete(refresh);
      },
      focusRowOnCanvas: vi.fn(),
    },
  });
  Object.assign(project.controller, { ink: new InkTransform(project) });
  mock.tab = project;
  first = new TextNode(project, { text: "First" });
  second = new TextNode(project, { text: "Second" });
  parent = new Section(project, { text: "Group", skipInitialAdjust: true });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const button = (name: string) =>
  Array.from(host.querySelectorAll("button")).find(
    (element) => element.textContent === name || element.getAttribute("aria-label") === name,
  )!;
const click = async (name: string) =>
  act(async () => {
    button(name).click();
  });
const outline = () => Array.from(host.querySelectorAll("[data-outline-uuid]"), (node) => node.textContent);

it("opens one tab at a time, collapses on double click and restores the last tab", async () => {
  act(() => root.render(<Shell />));
  expect(Array.from(host.querySelectorAll('[role="tab"]'), (item) => item.textContent)).toEqual([
    "sections.file",
    "sections.view",
    "sections.node",
    "sections.text",
    "sections.insert",
    "sections.drawing",
    "sections.ai",
    "sections.legacy",
  ]);
  expect(host.querySelector("nav")).toBeNull();
  await click("sections.file");
  expect(button("workspace")).toBeTruthy();
  for (const id of ["saveFile", "saveAs", "manualBackup", "openCustomBackupFolder", "openDefaultBackupFolder"]) {
    await click(id + ".title");
    expect(mock.run).toHaveBeenLastCalledWith(id);
  }
  await click("openSpace");
  expect(mock.run).toHaveBeenLastCalledWith("openSpace");
  await click("settings");
  expect(mock.run).toHaveBeenLastCalledWith("clickAppMenuSettingsButton");
  await click("sections.node");
  await click("border.dashed");
  expect([first.borderStyle, second.borderStyle]).toEqual(["dashed", "dashed"]);
  await click("wrap");
  expect(mock.run).toHaveBeenLastCalledWith("toggleTextNodeSizeMode");
  await click("mergeNodes");
  expect(mock.run).toHaveBeenLastCalledWith("mergeTextNodes");
  await click("splitNodes");
  expect(mock.run).toHaveBeenLastCalledWith("splitTextNodes");
  await click("sections.legacy");
  expect(host.querySelector("nav")?.textContent).toBe("Original menu");
  act(() => {
    button("sections.legacy").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  expect(host.querySelector('[role="tabpanel"]')).toBeNull();
  await click("expand");
  expect(host.querySelector("nav")).toBeTruthy();
  await click("sections.ai");
  const openHarness = vi.fn();
  window.addEventListener("flux-open-harness", openHarness, { once: true });
  await click("aiTools.cells");
  expect(openHarness.mock.calls[0][0].detail).toBe("aiTools.prompts.cells");
  await click("sections.drawing");
  await click("triangle");
  const ink = project.controller.ink;
  expect(ink.cursor(Vector.getZero())).toBe("crosshair");
  expect(project.stageManager.add).not.toHaveBeenCalled();
  act(() => {
    ink.down(new Vector(-44, -40));
    ink.move(new Vector(62, 78));
    expect(project.stageManager.add).not.toHaveBeenCalled();
    ink.up(new Vector(68, 80));
  });
  expect(ink.shape).toBeUndefined();
  expect(project.stageManager.add).toHaveBeenCalledWith(
    expect.objectContaining({
      segments: [
        new Vector(12, -40),
        new Vector(68, 80),
        new Vector(68, 80),
        new Vector(-44, 80),
        new Vector(-44, 80),
        new Vector(12, -40),
      ].map((location) => expect.objectContaining({ location })),
    }),
  );
});

it("resizes a single stroke from its corners, translates from center and restores cancelled drags", () => {
  const ink = project.controller.ink;
  ink.arm("rectangle");
  ink.down(Vector.getZero());
  ink.up(new Vector(100, 60));
  const stroke = vi.mocked(project.stageManager.add).mock.calls[0][0] as PenStroke;
  expect(stroke).toBeInstanceOf(PenStroke);
  vi.spyOn(project.stageManager, "getSelectedEntities").mockReturnValue([stroke]);
  for (const x of [-4, 50, 104]) for (const y of [-4, 30, 64]) expect(ink.cursor(new Vector(x, y))).toBeTruthy();
  ink.down(new Vector(104, 64));
  ink.up(new Vector(154, 84));
  expect(stroke.getBoundsTuple()).toEqual([0, 0, 150, 80]);
  ink.down(new Vector(75, 40));
  ink.up(new Vector(85, 60));
  expect(stroke.getBoundsTuple()).toEqual([10, 20, 160, 100]);
  ink.down(new Vector(6, 16));
  ink.move(new Vector(-50, -50));
  ink.cancel();
  expect(stroke.getBoundsTuple()).toEqual([10, 20, 160, 100]);
});

it("keeps the highlighted selection aligned across wrapped emoji, line breaks and font sizes", () => {
  first.rename("甲🙂\n乙丙");
  formatText(first, { size: 48 }, { from: 1, to: 5 });
  const { fragments } = layoutText(first, 1);
  expect(fragments.map(({ from, text }) => [from, text])).toEqual([
    [0, "甲"],
    [1, "🙂"],
    [4, "乙"],
    [5, "丙"],
  ]);
  const selection = { from: 1, to: 5 };
  expect(fragments.filter((fragment) => highlightedSpan(fragment, selection)).map((fragment) => fragment.text)).toEqual(
    ["🙂", "乙"],
  );
});

function lastLinkTarget() {
  const editor = vi.mocked(OverlayHost.open).mock.calls.at(-1)![0] as { props: { target: LinkTarget } };
  return editor.props.target;
}

it("recognizes one link, rejects multiple links and opens shorthand domains through the system shell", () => {
  expect(detectWebLink("我的视频 https://www.bilibili.com/video/abc?x=2")).toEqual({
    label: "我的视频",
    address: "https://www.bilibili.com/video/abc?x=2",
  });
  expect(detectWebLink("[文档](example.org/page)")).toEqual({ label: "文档", address: "example.org/page" });
  expect(detectWebLink("甲 example.com 乙 www.example.org")).toEqual({ error: "multipleLinks" });
  expect(normalizeWebLink("example.com/path")).toBe("https://example.com/path");
  expect(normalizeWebLink("http://example.com")).toBe("http://example.com/");
  expect(normalizeWebLink("javascript:alert(1)")).toBeUndefined();
  expect(normalizeWebLink("file:///c:/dir")).toBeUndefined();
  openWebLink("www.example.org");
  expect(open).toHaveBeenCalledWith("https://www.example.org/");
});

it("recognizes local paths with spaces and opens them without URL conversion", async () => {
  const path = "D:\\示例项目\\视频\\演示 02.mp4";
  expect(detectWebLink('"' + path + '"')).toEqual({ label: path, address: path });
  expect(detectWebLink("[视频](" + path + ")")).toEqual({ label: "视频", address: path });
  expect(normalizeLinkAddress("file:///D:/My%20Videos/1.mp4")).toBe("D:/My Videos/1.mp4");
  expect(normalizeLinkAddress("file://server/share")).toBeUndefined();
  expect(normalizeLinkAddress("D:\\a\nD:\\b")).toBeUndefined();
  expect(normalizeLinkAddress("javascript:alert(1)")).toBeUndefined();
  await openWebLink('"' + path + '"');
  expect(open).toHaveBeenCalledWith(path);
  await openWebLink("D:\\我的视频");
  expect(open).toHaveBeenCalledWith("D:\\我的视频");
  await act(async () =>
    root.render(<LinkEditor project={project} target={{ node: first, range: { from: 1, to: 4 } }} />),
  );
  const dialog = document.querySelector('[role="dialog"]')!;
  const address = dialog.querySelector<HTMLInputElement>('[aria-label="link"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(address, path);
    address.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  expect(first.textRuns).toEqual([{ from: 1, to: 4, style: { hyperlink: path } }]);
});

it("preserves app deep links and routes Flux links to the current instance", async () => {
  const note =
    "onenote:///D:\\OneNote%20笔记本\\示例\\第一章%20导图.one#Example&section-id={11111111-1111-4111-8111-111111111111}&page-id={22222222-2222-4222-8222-222222222222}&object-id={33333333-3333-4333-8333-333333333333}&21";
  const graph =
    "prg://open?path=./示例/notes.prg&doc=44444444-4444-4444-8444-444444444444&name=notes&target=55555555-5555-4555-8555-555555555555";
  for (const url of [note, graph, "obsidian://open?vault=笔记&file=第一章"]) {
    expect(normalizeLinkAddress("  " + url + "  ")).toBe(url);
    expect(detectWebLink(url)).toEqual({ label: url, address: url });
    expect(detectWebLink("链接 " + url)).toEqual({ label: "链接", address: url });
    expect(detectWebLink("[笔记](" + url + ")")).toEqual({ label: "笔记", address: url });
  }
  expect(detectWebLink(note + "\n" + graph)).toEqual({ error: "multipleLinks" });
  for (const invalid of ["javascript://example.org", "data://text/html", "file://server/x", "shell://open", "prg://"])
    expect(normalizeLinkAddress(invalid)).toBeUndefined();
  await openWebLink(note);
  expect(open).toHaveBeenCalledWith(note);
  await openWebLink(graph);
  expect(handleDeepLink).toHaveBeenCalledWith([graph]);
  expect(open).not.toHaveBeenCalledWith(graph);
  const alias = graph.replace("prg:", "flux:");
  await openWebLink(alias);
  expect(handleDeepLink).toHaveBeenCalledWith([alias]);
});

it("opens linked projects in Flux Graph and honors cancellation for executable links", async () => {
  await openWebLink("D:/项目/笔记.prg");
  expect(onOpenFile).toHaveBeenCalledWith(
    expect.objectContaining({ scheme: "file", path: "/D:/项目/笔记.prg" }),
    "node-link",
  );
  const confirm = vi.spyOn(Dialog, "confirm").mockResolvedValueOnce(false);
  try {
    await openWebLink("D:/tools/start.cmd");
    expect(confirm).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalledWith("D:/tools/start.cmd");
  } finally {
    confirm.mockRestore();
  }
});

it("creates links in free space, appends to one node and edits the exact clicked span", async () => {
  const selected = vi.spyOn(project.stageManager, "getSelectedEntities").mockReturnValue([]);
  act(() => root.render(<Shell />));
  await click("sections.text");
  await click("link");
  expect(lastLinkTarget().node).toBeUndefined();
  act(() => applyLink(project, lastLinkTarget(), "新建", "https://example.org/"));
  const created = vi.mocked(project.stageManager.add).mock.calls[0][0] as TextNode;
  expect(created).toBeInstanceOf(TextNode);
  expect(created.hyperlink).toBe("https://example.org/");
  expect(created.rectangle.isCollideWith(first.rectangle)).toBe(false);
  selected.mockReturnValue([first]);
  act(() => root.render(<Shell />));
  await click("link");
  expect(lastLinkTarget().node).toBe(first);
  act(() => applyLink(project, lastLinkTarget(), "文档", "https://example.org/"));
  expect(first.text).toBe("First文档");
  expect(first.hyperlink).toBe("");
  const hit = linkAt(project, new Vector(first.getPadding() + 120, first.getPadding() + 12));
  expect(hit?.range).toEqual({ from: 5, to: 7 });
  expect(linkAt(project, new Vector(first.getPadding() + 10, first.getPadding() + 12))).toBeUndefined();
  act(() => applyLink(project, hit!, "链接文字", "https://example.net/"));
  expect(first.text).toBe("First链接文字");
  expect(first.textRuns).toEqual([{ from: 5, to: 9, style: { hyperlink: "https://example.net/" } }]);
});

it("preserves the selected label when detecting a link in pasted text", async () => {
  const target = { node: first, range: { from: 1, to: 4 } };
  await act(async () => root.render(<LinkEditor project={project} target={target} overlayId="link-form" />));
  const dialog = document.querySelector('[role="dialog"]')!;
  const label = dialog.querySelector<HTMLInputElement>('[aria-label="linkLabel"]')!;
  expect(label.value).toBe("irs");
  const source = dialog.querySelector("textarea")!;
  const detect = async (value: string) => {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(source, value);
      source.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => dialog.querySelector<HTMLButtonElement>('button[type="button"]')!.click());
  };
  await detect("a.com b.com");
  expect(dialog.querySelector('[role="alert"]')?.textContent).toBe("multipleLinks");
  const address = "https://pan.baidu.com/s/" + "a".repeat(90) + "?pwd=2kv2";
  await detect("梦魔之音 SOS\n" + address + " 提取码: 2kv2");
  expect(label.value).toBe("irs");
  expect(dialog.querySelector<HTMLInputElement>('[aria-label="link"]')?.value).toBe(address);
  await act(async () => dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  expect(first.text).toBe("First");
  expect(first.textRuns).toEqual([{ from: 1, to: 4, style: { hyperlink: address } }]);
  expect(OverlayHost.close).toHaveBeenCalledWith("link-form");
});

it("still fills both fields for a new link without a text selection", async () => {
  await act(async () => root.render(<LinkEditor project={project} target={{}} overlayId="link-form" />));
  const dialog = document.querySelector('[role="dialog"]')!;
  const source = dialog.querySelector("textarea")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(source, "主页 example.org");
    source.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => dialog.querySelector<HTMLButtonElement>('button[type="button"]')!.click());
  expect(dialog.querySelector<HTMLInputElement>('[aria-label="linkLabel"]')?.value).toBe("主页");
  expect(dialog.querySelector<HTMLInputElement>('[aria-label="link"]')?.value).toBe("example.org");
});

it("preserves the textarea range across ribbon clicks and edits just that range", async () => {
  vi.spyOn(project.stageManager, "getSelectedEntities").mockReturnValue([first]);
  first.rename("甲乙丙丁");
  const editor = document.createElement("textarea");
  document.body.append(editor);
  editor.value = first.text;
  editor.focus();
  editor.setSelectionRange(1, 3);
  bindTextSelection(project, first, editor);
  act(() => root.render(<Shell />));
  await click("sections.text");
  act(() => {
    editor.blur();
    editor.remove();
  });
  await click("bold");
  await click("italic");
  await click("link");
  expect(lastLinkTarget().range).toEqual({ from: 1, to: 3 });
  act(() => applyLink(project, lastLinkTarget(), "乙丙", "https://example.org"));
  expect(first.textRuns).toEqual([
    { from: 1, to: 3, style: { fontWeight: "bold", italic: true, hyperlink: "https://example.org" } },
  ]);
  expect(first.fontWeight).toBe("");
  expect(first.hyperlink).toBe("");
  formatText(first, { underline: true, size: 48 }, { from: 2, to: 4 });
  expect(styledRanges(first).map((p) => [p.from, p.to, p.style.italic, p.style.size])).toEqual([
    [0, 1, false, 32],
    [1, 2, true, 32],
    [2, 3, true, 48],
    [3, 4, false, 48],
  ]);
  first.rename("零甲乙丙丁");
  expect(first.textRuns[0].from).toBe(2);
  act(() => {
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  });
});

it("offers five grid choices and clears every background layer with None", async () => {
  act(() => root.render(<Shell />));
  const trigger = button("grid");
  await act(async () => {
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
  });
  const items = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'));
  expect(items.map((el) => el.textContent)).toEqual(
    ["horizontal", "vertical", "dots", "cartesian", "none"].map((id) => "background." + id),
  );
  await act(async () => {
    items[4].click();
  });
  expect([
    Settings.showBackgroundHorizontalLines,
    Settings.showBackgroundVerticalLines,
    Settings.showBackgroundDots,
    Settings.showBackgroundCartesian,
  ]).toEqual([false, false, false, false]);
});

it("sets exact sizes, text emphasis, web links and markers on the selected nodes", async () => {
  act(() => root.render(<Shell />));
  const change = async (label: string, value: string) => {
    const input = host.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
    act(() => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.blur();
    });
  };
  await change("zoom", "125%");
  expect(project.camera.targetScale).toBe(1.25);
  await click("sections.text");
  await change("textSize", "27");
  for (const key of ["bold", "italic", "underline", "strikethrough"]) await click(key);
  expect(button("link").disabled).toBe(true);
  await click("sections.insert");
  await click("outlineMark");
  await click("repeatMark");
  for (const node of [first, second]) {
    expect(node.getFontSize()).toBe(27);
    expect(node).toMatchObject({
      fontWeight: "bold",
      italic: true,
      underline: true,
      strikethrough: true,
      hyperlink: "",
      spacedRepetitionMarked: true,
      outlineMarked: true,
    });
  }
  expect(outline()).toEqual(["First", "Second"]);
  await click("repeatMark");
  await click("outlineMark");
  expect(outline()).toEqual([]);
  expect(first.spacedRepetitionMarked).toBe(false);
});

it("shows only outline text, restricts drag to siblings and navigates to a nested node", async () => {
  parent.outlineMarked = first.outlineMarked = second.outlineMarked = true;
  first.parentSection = second.parentSection = parent;
  first.text = "A long outline entry ".repeat(10).trim();
  act(() => root.render(<Shell />));
  expect(outline()).toEqual(["Group", first.text, "Second"]);
  expect(button(first.text).title).toBe(first.text);
  expect(host.querySelector("aside svg")).toBeNull();
  const from = button(first.text);
  from.setPointerCapture = vi.fn();
  const dragTo = (target: HTMLElement) => {
    document.elementFromPoint = () => target;
    act(() => {
      from.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientY: 30 }));
      from.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientY: 70 }));
      from.dispatchEvent(new MouseEvent("lostpointercapture", { bubbles: true }));
    });
  };
  dragTo(button("Group"));
  expect(project.historyManager.recordStep).not.toHaveBeenCalled();
  dragTo(button("Second"));
  expect(outline()).toEqual(["Group", "Second", first.text]);
  await click("Second");
  expect(project.stageTable.focusRowOnCanvas).toHaveBeenCalledWith(second.uuid);
});

it("multi-selects only siblings and draws the insertion line after the entire target subtree", () => {
  const fourth = new TextNode(project, { text: "Fourth" });
  const nested = new TextNode(project, { text: "Child" });
  const entries = [first, parent, nested, second, fourth];
  for (const node of entries) node.outlineMarked = true;
  nested.parentSection = parent;
  vi.spyOn(project.stageManager, "getEntities").mockReturnValue(entries);
  act(() => root.render(<Shell />));
  const pick = (name: string, modifiers: MouseEventInit = {}) =>
    act(() => {
      button(name).dispatchEvent(new MouseEvent("click", { bubbles: true, ...modifiers }));
    });
  const picked = () => Array.from(host.querySelectorAll('aside [aria-pressed="true"]'), (n) => n.textContent);
  expect(button("Child").querySelectorAll("[data-pg-workspace-indent-guide]")).toHaveLength(1);
  expect(button("Group").querySelectorAll("[data-pg-workspace-indent-guide]")).toHaveLength(0);
  pick("First");
  pick("Second", { shiftKey: true });
  expect(picked()).toEqual(["First", "Group", "Second"]);
  pick("Child", { ctrlKey: true });
  expect(picked()).toEqual(["Child"]);
  pick("Fourth", { ctrlKey: true });
  pick("First", { ctrlKey: true });
  expect(picked()).toEqual(["First", "Fourth"]);
  expect(project.stageTable.focusRowOnCanvas).toHaveBeenCalledTimes(1);

  const from = button("Fourth");
  from.setPointerCapture = vi.fn();
  const target = button("Group");
  target.getBoundingClientRect = () => new DOMRect(0, 50, 160, 24);
  document.elementFromPoint = () => target;
  const pointer = (type: string, y: number) =>
    act(() => {
      from.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, clientX: 20, clientY: y }));
    });
  pointer("pointerdown", 130);
  pointer("pointermove", 52);
  expect(target.querySelector('[data-pg-workspace-drop-line="before"]')).toBeTruthy();
  pointer("pointermove", 71);
  const line = button("Child").querySelector('[data-pg-workspace-drop-line="after"]');
  expect(line?.getAttribute("data-pg-workspace-drop-depth")).toBe("0");
  pointer("pointerup", 71);
  expect(outline()).toEqual(["Group", "Child", "First", "Fourth", "Second"]);
  expect(picked()).toEqual(["First", "Fourth"]);
  expect(host.querySelector("[data-pg-workspace-drop-line]")).toBeNull();
  expect(project.historyManager.recordStep).toHaveBeenCalledTimes(1);
  expect(nested.parentSection).toBe(parent);
});

it("walks a deep outline iteratively, skipping unmarked intermediates", () => {
  const chain = Array.from({ length: 12000 }, (_, index) =>
    Object.assign(Object.create(TextNode.prototype) as TextNode, {
      text: String(index),
      outlineMarked: index % 2 === 0,
      parentSection: null,
    }),
  );
  for (let i = 1; i < chain.length; i++) {
    edges.push({ source: chain[i - 1], target: chain[i], lineType: "solid" });
  }
  vi.spyOn(project.stageManager, "getEntities").mockReturnValue([...chain].reverse());
  const rows = buildOutlineRows(project);
  expect(rows).toHaveLength(6000);
  expect(rows[0].entity).toBe(chain[0]);
  expect(rows.at(-1)?.depth).toBe(5999);
  expect(rows.at(-1)?.entity).toBe(chain[11998]);
});

it("keeps a cyclic graph navigable and blocks editing in viewer mode", async () => {
  mock.readOnly = true;
  first.outlineMarked = second.outlineMarked = true;
  edges.push(
    { source: first, target: second, lineType: "solid" },
    { source: second, target: first, lineType: "solid" },
  );
  act(() => root.render(<Shell />));
  expect(outline().sort()).toEqual(["First", "Second"]);
  await click("sections.insert");
  expect(button("repeatMark").disabled).toBe(true);
  expect(button("headerGrid").disabled).toBe(true);
});

it("registers every ribbon section keybind with empty defaults for new items and avoids empty conflicts", () => {
  expect(isKeyBindOverlap("", "")).toBe(false);
  expect(isKeyBindOverlap("", "C-b")).toBe(false);
  expect(
    findKeyBindConflicts(
      [
        { id: "ribbonToggleBold", key: "", isEnabled: true },
        { id: "ribbonToggleItalic", key: "", isEnabled: true },
        { id: "saveFile", key: "C-s", isEnabled: true },
      ],
      "",
      "ribbonToggleBold",
    ),
  ).toEqual([]);
  expect(
    findKeyBindConflicts(
      [
        { id: "ribbonToggleBold", key: "C-b", isEnabled: true },
        { id: "ribbonToggleItalic", key: "C-b", isEnabled: false },
        { id: "ribbonToggleUnderline", key: "C-b x", isEnabled: true },
      ],
      "C-b",
      "ribbonToggleStrikethrough",
    ).map((item) => item.id),
  ).toEqual(["ribbonToggleBold", "ribbonToggleUnderline"]);

  for (const group of RIBBON_SHORTCUT_SECTIONS) {
    for (const id of group.keys) {
      const def = allKeyBinds.find((kb) => kb.id === id);
      expect(def, `missing keybind ${id}`).toBeTruthy();
      if (id.startsWith("ribbon")) {
        expect(def!.defaultKey, `expected empty defaultKey for ${id}`).toBe("");
      }
    }
  }
});

it("wraps all ribbon controls in matching section order and opens shortcut dialog on right-click even when disabled", async () => {
  const expectedBySection = new Map<string, readonly string[]>(
    RIBBON_SHORTCUT_SECTIONS.map((item) => [item.section, item.keys]),
  );
  act(() => root.render(<Shell />));

  for (const sectionId of ["file", "view", "node", "text", "insert", "drawing"] as const) {
    await click(`sections.${sectionId}`);
    const ids = Array.from(host.querySelectorAll<HTMLElement>("[data-ribbon-keybind-id]")).map((el) =>
      el.getAttribute("data-ribbon-keybind-id"),
    );
    const expected = expectedBySection.get(sectionId)!;
    // ribbonOpenLink is conditional on having a selected web link
    const filteredExpected = sectionId === "text" ? expected.filter((id) => id !== "ribbonOpenLink") : expected;
    expect(ids).toEqual([...filteredExpected]);
  }

  // Test disabled button (outlineMark with no selection) still exposes context menu and shortcut dialog
  vi.spyOn(project.stageManager, "getSelectedEntities").mockReturnValue([]);
  await click("sections.insert");
  expect(button("outlineMark").disabled).toBe(true);
  const wrapper = host.querySelector<HTMLElement>('[data-ribbon-keybind-id="ribbonToggleOutlineMark"]')!;
  await act(async () => {
    wrapper.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 100, clientY: 50 }),
    );
  });
  const menuItem = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) =>
    el.textContent?.includes("setShortcut"),
  );
  expect(menuItem).toBeTruthy();
  await act(async () => {
    menuItem!.click();
  });
  expect(OverlayHost.open).toHaveBeenCalled();
  const opened = vi.mocked(OverlayHost.open).mock.calls.at(-1)![0] as { props: { keybindId: string } };
  expect(opened.props.keybindId).toBe("ribbonToggleOutlineMark");
});

it("updates shortcuts immediately via RibbonKeybindDialog and executes ribbon keybinds identically", async () => {
  mock.storeData.clear();
  KeyBindsUI.registerOneUIKeyBind("ribbonToggleBold", "", true, () => {});
  KeyBindsUI.registerOneUIKeyBind("ribbonToggleOutlineMark", "", true, () => {});
  KeyBindsUI.registerOneUIKeyBind("ribbonNodeBorderDashed", "", true, () => {});
  KeyBindsUI.registerOneUIKeyBind("ribbonDrawTriangle", "", true, () => {});
  KeyBindsUI.registerOneUIKeyBind("ribbonCycleBackgroundGrid", "", true, () => {});

  // Render dialog directly and save a new shortcut
  await act(async () => {
    root.render(<RibbonKeybindDialog keybindId="ribbonToggleBold" label="Bold" overlayId="kb-dlg" />);
  });
  const dialog = document.querySelector('[role="dialog"]')!;
  // Click the KeyBind button to start recording and press Ctrl+B
  const recordBtn = Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === "none")!;
  await act(async () => {
    recordBtn.click();
  });
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "b", ctrlKey: true, bubbles: true }));
  });
  const saveBtn = Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === "shortcutSave")!;
  await act(async () => {
    saveBtn.click();
  });
  expect(KeyBindsUI.getUIKeyBind("ribbonToggleBold")?.key).toBe("C-b");
  expect(mock.storeData.get("ribbonToggleBold")).toEqual({ key: "C-b", isEnabled: true });
  expect(OverlayHost.close).toHaveBeenCalledWith("kb-dlg");

  // Clear shortcut to empty string via KeyBindsUI.updateOneUIKeyBind & toggleEnabled preserves ""
  await KeyBindsUI.updateOneUIKeyBind("ribbonToggleBold", "", true);
  expect(KeyBindsUI.getUIKeyBind("ribbonToggleBold")?.key).toBe("");
  await KeyBindsUI.toggleEnabled("ribbonToggleBold");
  expect(mock.storeData.get("ribbonToggleBold")).toEqual({ key: "", isEnabled: false });

  // Verify newly registered keybind handlers mutate project state
  vi.spyOn(project.stageManager, "getSelectedEntities").mockReturnValue([first, second]);
  allKeyBinds.find((kb) => kb.id === "ribbonToggleBold")!.onPress(project);
  expect([first.fontWeight, second.fontWeight]).toEqual(["bold", "bold"]);

  allKeyBinds.find((kb) => kb.id === "ribbonToggleOutlineMark")!.onPress(project);
  expect([first.outlineMarked, second.outlineMarked]).toEqual([true, true]);

  allKeyBinds.find((kb) => kb.id === "ribbonNodeBorderDashed")!.onPress(project);
  expect([first.borderStyle, second.borderStyle]).toEqual(["dashed", "dashed"]);

  allKeyBinds.find((kb) => kb.id === "ribbonDrawTriangle")!.onPress(project);
  expect(project.controller.ink.shape).toBe("triangle");

  Settings.showBackgroundHorizontalLines = true;
  Settings.showBackgroundVerticalLines = false;
  Settings.showBackgroundDots = false;
  Settings.showBackgroundCartesian = false;
  cycleRibbonBackgroundGrid();
  expect(getActiveRibbonBackgroundMode()).toBe("vertical");
  cycleRibbonBackgroundGrid();
  expect(getActiveRibbonBackgroundMode()).toBe("dots");
  cycleRibbonBackgroundGrid();
  expect(getActiveRibbonBackgroundMode()).toBe("cartesian");
  cycleRibbonBackgroundGrid();
  expect(getActiveRibbonBackgroundMode()).toBe("none");
  cycleRibbonBackgroundGrid();
  expect(getActiveRibbonBackgroundMode()).toBe("horizontal");
});
