// @vitest-environment jsdom

import { createTabGroup, FIXED_SIDE_GROUP_IDS, removeTabFromGroups, splitTabGroup } from "@/core/TabGroup";
import { activeTabAtom, stageTableOpenAtom, store, tabGroupRootAtom, tabsAtom } from "@/state";
import { Provider } from "jotai";
import React from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const MockProjectClass = vi.hoisted(
  () =>
    class MockProject {
      id: string;
      layout = "docked" as const;
      closing = false;
      stageManager = {
        getEntities: () => [],
        getAssociations: () => [],
        getSelectedStageObjects: () => [],
      };
      renderer = { getCoverWorldRectangle: () => ({ isCollideWith: () => true }) };
      camera = { currentScale: 1, reset: vi.fn() };
      projectState = 0;

      constructor(id = "proj-a") {
        this.id = id;
      }

      getComponent() {
        const id = this.id;
        return function MockCanvasView() {
          return <div data-mock-canvas={id} />;
        };
      }
    },
);

const native = vi.hoisted(() => ({ invoke: vi.fn().mockResolvedValue(false), isTauri: () => true }));
vi.mock("@tauri-apps/api/core", () => native);
vi.mock("@/core/Project", () => ({ Project: MockProjectClass, ProjectState: { Saved: 0, Stashed: 1, Unsaved: 2 } }));
vi.mock("./stage-table-panel", () => ({ default: () => <div data-mock-stage-table-panel="" /> }));
vi.mock("./harness-panel", () => ({
  default: ({ request }: { request: { draft?: string } }) => <div>{request.draft}</div>,
}));
vi.mock("./workspace/WorkspaceOutlineRail", () => ({ default: () => null }));
vi.mock("@/core/Tab", () => ({ isResourceTab: (tab: unknown) => tab instanceof MockProjectClass }));
vi.mock("@/core/TabWorkspace", () => ({ TabWorkspace: {} }));
vi.mock("@/sub/WelcomeWindow", () => ({ default: () => <div data-pg-welcome-view="" /> }));
vi.mock("@/utils/platform", () => ({ isMac: false }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/ProjectTabs", () => ({
  ProjectTabs: () => (
    <div data-pg-tab-bar>
      <button data-pg-docked-tab-id="test-tab">Tab</button>
      {createPortal(<div role="menuitem" data-test-tab-menu-item />, document.body)}
    </div>
  ),
}));

import DockedArea from "./docked-area";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let space: DOMRect;
let groupRects: Record<string, DOMRect>;
let updateLayout: () => void;
const disconnect = vi.fn();
const onTitleBarMouseDown = vi.fn();

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear();
  space = new DOMRect(120, 8, 760, 40);
  groupRects = { main: new DOMRect(0, 0, 1000, 56) };
  store.set(stageTableOpenAtom, false);
  store.set(activeTabAtom, undefined);
  store.set(tabsAtom, []);
  store.set(tabGroupRootAtom, createTabGroup([], "main"));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        updateLayout = callback;
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute("data-pg-titlebar-tab-space")) return space;
    return groupRects[this.closest<HTMLElement>("[data-pg-tab-group-id]")?.dataset.pgTabGroupId ?? "main"];
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await React.act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function render() {
  await React.act(async () =>
    root.render(
      <Provider store={store}>
        <DockedArea
          onTabClick={vi.fn()}
          onTabClose={vi.fn()}
          onTitleBarMouseDown={onTitleBarMouseDown}
          isClassroomMode={false}
        />
        <div data-pg-titlebar-tab-space />
      </Provider>,
    ),
  );
}

it("reserves the menu and controls' actual bounds and updates when the titlebar resizes", async () => {
  await render();
  const bar = container.querySelector<HTMLElement>("[data-pg-window-top-tabs]")!;
  expect([bar.style.paddingLeft, bar.style.paddingRight]).toEqual(["120px", "120px"]);

  space = new DOMRect(150, 12, 670, 60);
  await React.act(async () => updateLayout());
  expect([bar.style.paddingLeft, bar.style.paddingRight]).toEqual(["150px", "180px"]);
  await React.act(async () => root.unmount());
  expect(disconnect).toHaveBeenCalledOnce();
});

it("only insets top groups and gives narrow splits their own row to keep tabs accessible", async () => {
  const horizontal = splitTabGroup(createTabGroup([], "main"), "main", createTabGroup([], "right"), "right");
  store.set(tabGroupRootAtom, splitTabGroup(horizontal, "right", createTabGroup([], "bottom"), "bottom"));
  groupRects = {
    main: new DOMRect(0, 0, 500, 56),
    right: new DOMRect(500, 0, 500, 56),
    bottom: new DOMRect(500, 400, 500, 32),
  };
  await render();
  const bars = container.querySelectorAll<HTMLElement>("[data-pg-window-top-tabs]");
  expect(bars).toHaveLength(2);
  expect([bars[0].style.paddingLeft, bars[0].style.paddingRight]).toEqual(["120px", "0px"]);
  expect([bars[1].style.paddingLeft, bars[1].style.paddingRight]).toEqual(["0px", "120px"]);

  space = new DOMRect(600, 8, 100, 40);
  await React.act(async () => updateLayout());
  expect(bars[0].hasAttribute("data-pg-tabs-separate-row")).toBe(true);
  expect([bars[0].style.paddingLeft, bars[0].style.paddingRight]).toEqual(["", ""]);
  expect([bars[1].style.paddingLeft, bars[1].style.paddingRight]).toEqual(["100px", "300px"]);

  space = new DOMRect(120, 8, 760, 40);
  await React.act(async () => updateLayout());
  expect(bars[0].hasAttribute("data-pg-tabs-separate-row")).toBe(false);
  expect(bars[0].style.paddingLeft).toBe("120px");
});

it("drags the window from titlebar space while leaving tab mouse events alone", async () => {
  await render();
  const bar = container.querySelector<HTMLElement>("[data-pg-window-top-tabs]")!;
  await React.act(async () =>
    bar.querySelector("button")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })),
  );
  expect(onTitleBarMouseDown).not.toHaveBeenCalled();
  await React.act(async () =>
    document.querySelector("[data-test-tab-menu-item]")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })),
  );
  expect(onTitleBarMouseDown).not.toHaveBeenCalled();
  await React.act(async () => bar.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
  expect(onTitleBarMouseDown).toHaveBeenCalledOnce();
});

it("keeps the dragged workspace width at different window sizes and restores it after closing", async () => {
  const id = FIXED_SIDE_GROUP_IDS.workspace;
  const tree = splitTabGroup(createTabGroup(["canvas"], "main"), "main", createTabGroup(["tree"], id), "left");
  store.set(tabGroupRootAtom, tree);
  groupRects[id] = new DOMRect(0, 0, 260, 600);
  await render();

  const workspace = () => container.querySelector<HTMLElement>(`[data-pg-tab-group-id="${id}"]`);
  expect(workspace()!.querySelector("[data-pg-tab-bar]")).toBeNull();
  expect(workspace()!.className).not.toContain("outline-primary");
  expect(workspace()!.className).not.toContain("outline-border");
  const pane = workspace()!.parentElement!;
  const handle = container.querySelector<HTMLElement>('[role="separator"]')!;
  expect(handle.style.height).toBe("calc(100% - var(--pg-workspace-top))");
  expect(pane.style.height).toBe(handle.style.height);
  expect(handle.style.alignSelf).toBe("flex-end");
  expect(pane.style.alignSelf).toBe("flex-end");
  expect(workspace()!.querySelector("[data-pg-window-top-tabs]")).toBeNull();
  const bar = () => container.querySelector<HTMLElement>('[data-pg-tab-group-id="main"] [data-pg-window-top-tabs]')!;
  expect(bar().style.marginLeft).toContain("-260px");
  handle.setPointerCapture = vi.fn();
  expect(pane.style.flex).toBe("0 0 260px");
  const drag = (type: string, x: number) =>
    handle.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: x }));
  await React.act(async () => {
    drag("pointerdown", 262);
    drag("pointermove", 342);
    drag("lostpointercapture", 342);
  });
  expect(pane.style.flex).toBe("0 0 340px");
  expect(localStorage.getItem("workspace:sidebar-width")).toBe("340");
  expect(bar().style.marginLeft).toContain("-340px");

  groupRects.main = new DOMRect(340, 0, 360, 600);
  space = new DOMRect(120, 8, 460, 40);
  await React.act(async () => updateLayout());
  expect(pane.style.flex).toBe("0 0 340px");

  await React.act(async () => store.set(tabGroupRootAtom, removeTabFromGroups(tree, "tree").root));
  expect(workspace()).toBeNull();
  expect(bar().style.marginLeft).toBe("");
  expect(container.querySelector('[data-pg-tab-group-id="main"]')?.parentElement?.firstElementChild).toBe(
    container.querySelector('[data-pg-tab-group-id="main"]'),
  );
  await React.act(async () => store.set(tabGroupRootAtom, tree));
  expect(workspace()!.parentElement!.style.flex).toBe("0 0 340px");
});

it("keeps the workspace sidebar pinned at its width and renders WelcomeWindow without remounting sidebar", async () => {
  const id = FIXED_SIDE_GROUP_IDS.workspace;
  const fullTree = splitTabGroup(createTabGroup(["canvas"], "main"), "main", createTabGroup(["tree"], id), "left");
  const sidebarOnlyTree = removeTabFromGroups(fullTree, "canvas").root;
  store.set(tabGroupRootAtom, fullTree);
  groupRects[id] = new DOMRect(0, 0, 260, 600);
  groupRects.main = new DOMRect(260, 0, 740, 600);
  await render();

  const workspaceBefore = container.querySelector<HTMLElement>(`[data-pg-tab-group-id="${id}"]`)!;

  await React.act(async () => store.set(tabGroupRootAtom, sidebarOnlyTree));
  const workspaceAfter = container.querySelector<HTMLElement>(`[data-pg-tab-group-id="${id}"]`)!;
  const welcomeBefore = container.querySelector("[data-pg-welcome-view]");
  expect(workspaceAfter).toBe(workspaceBefore);
  expect(workspaceAfter.parentElement!.style.flex).toBe("0 0 260px");
  expect(container.querySelector("[data-pg-empty-main-area]")).not.toBeNull();
  expect(welcomeBefore).not.toBeNull();

  // 后续 tabsAtom 变化（如动画结束移除关闭 tab）时，欢迎页与工作空间侧栏都不应重建
  await React.act(async () => store.set(tabsAtom, []));
  expect(container.querySelector("[data-pg-welcome-view]")).toBe(welcomeBefore);
  expect(container.querySelector<HTMLElement>(`[data-pg-tab-group-id="${id}"]`)).toBe(workspaceBefore);

  await React.act(async () => store.set(tabGroupRootAtom, fullTree));
  expect(container.querySelector("[data-pg-empty-main-area]")).toBeNull();
  expect(container.querySelector("[data-pg-welcome-view]")).toBeNull();
  expect(container.querySelector<HTMLElement>(`[data-pg-tab-group-id="${id}"]`)).toBe(workspaceBefore);
});

it("keeps Harness mounted across sidebar switches and accepts ribbon drafts", async () => {
  const project = new MockProjectClass();
  store.set(tabsAtom, [project as never]);
  store.set(activeTabAtom, project as never);
  store.set(tabGroupRootAtom, createTabGroup([project.id], "main"));
  store.set(stageTableOpenAtom, true);
  await render();
  const toggle = container.querySelector<HTMLButtonElement>("[data-harness-toggle]")!;
  await React.act(async () => toggle.click());
  const pane = container.querySelector<HTMLElement>("[data-harness-pane]")!;
  expect(pane.hidden).toBe(false);
  expect(container.querySelector("[data-stage-table-docked-pane]")).toBeNull();
  await React.act(async () => toggle.click());
  expect(pane.hidden).toBe(true);
  expect(container.querySelector("[data-stage-table-docked-pane]")).not.toBeNull();
  await React.act(async () => {
    window.dispatchEvent(new CustomEvent("flux-open-harness", { detail: "draft" }));
  });
  expect(pane.hidden).toBe(false);
  expect(pane.textContent).toBe("draft");
});

it("resizes the AI pane once per frame and shares the final width with the table", async () => {
  const a = new MockProjectClass("a");
  const b = new MockProjectClass("b");
  store.set(tabsAtom, [a, b] as never);
  store.set(activeTabAtom, a as never);
  store.set(tabGroupRootAtom, { ...createTabGroup(["a", "b"], "main"), activeTabId: "a" });
  await render();
  const host = container.firstElementChild as HTMLElement;
  Object.defineProperty(host, "clientWidth", { configurable: true, get: () => 1000 });
  await React.act(async () => container.querySelector<HTMLButtonElement>("[data-harness-toggle]")!.click());
  const pane = container.querySelector<HTMLElement>("[data-harness-pane]")!;
  const separator = container.querySelector<HTMLElement>('[aria-label="DeepSeek Harness"][role="separator"]')!;
  const canvas = container.querySelector('[data-mock-canvas="a"]');
  expect(canvas).not.toBeNull();
  expect(pane.style.flex).toContain("var(--pg-pane-width)");
  separator.setPointerCapture = vi.fn();
  const raf = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(77);
  const drag = (type: string, x: number) =>
    separator.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: x }));
  await React.act(async () => {
    drag("pointerdown", 520);
    drag("pointermove", 470);
    drag("pointermove", 430);
    drag("pointermove", 380);
  });
  expect(raf).toHaveBeenCalledTimes(1);
  await React.act(async () => raf.mock.calls[0][0](0));
  expect(pane.hasAttribute("data-live-resize")).toBe(true);
  expect(host.style.getPropertyValue("--pg-drag-canvas-inset")).toContain("--pg-pane-width");
  expect(host.style.getPropertyValue("--pg-pane-width")).toBe("620px");
  expect(container.querySelector('[data-mock-canvas="a"]')).toBe(canvas);
  await React.act(async () => {
    drag("pointermove", 610);
    raf.mock.calls[1][0](16);
  });
  expect(host.style.getPropertyValue("--pg-pane-width")).toBe("390px");
  expect(localStorage.getItem("stage-table:sidebar-width")).toBe("480");
  await React.act(async () => {
    drag("pointermove", 0);
    drag("pointerup", 0);
    store.set(tabGroupRootAtom, { ...createTabGroup(["a", "b"], "main"), activeTabId: "b" });
    store.set(activeTabAtom, b as never);
  });
  expect(host.style.getPropertyValue("--pg-pane-width")).toBe("996px");
  expect(pane.hasAttribute("data-live-resize")).toBe(false);
  expect(host.style.getPropertyValue("--pg-drag-canvas-inset")).toBe("");
  expect(container.querySelector('[data-mock-canvas="b"]')).not.toBeNull();
  expect(container.querySelector("[data-harness-pane]")).toBe(pane);
  await React.act(async () => container.querySelector<HTMLButtonElement>("[data-stage-table-toggle]")!.click());
  expect(container.querySelector("[data-stage-table-docked-pane]")).not.toBeNull();
  expect(host.style.getPropertyValue("--pg-pane-width")).toBe("996px");
  await React.act(async () => {
    drag("pointerdown", 0);
    drag("pointermove", 316);
    raf.mock.calls.at(-1)![0](32);
    expect(host.style.getPropertyValue("--pg-pane-width")).toBe("680px");
    drag("pointerup", 316);
  });
  const table = container.querySelector("[data-mock-stage-table-panel]");
  expect(table).not.toBeNull();
  await React.act(async () => container.querySelector<HTMLButtonElement>("[data-harness-toggle]")!.click());
  expect(pane.hidden).toBe(false);
  expect(container.querySelector("[data-mock-stage-table-panel]")).toBe(table);
  expect(table?.closest("aside")?.hidden).toBe(true);
  expect(host.style.getPropertyValue("--pg-pane-width")).toBe("680px");
  expect(localStorage.getItem("stage-table:sidebar-width")).toBe("680");
  await React.act(async () => {
    drag("pointerdown", 300);
    drag("pointermove", 420);
    raf.mock.calls.at(-1)![0](48);
    window.dispatchEvent(new Event("blur"));
    drag("lostpointercapture", 420);
  });
  expect(pane.hasAttribute("data-live-resize")).toBe(false);
  expect(host.style.getPropertyValue("--pg-drag-canvas-inset")).toBe("");
  expect(host.style.getPropertyValue("--pg-pane-width")).toBe("680px");
});

it("confines docked stage table expansion below the titlebar without affecting top tabs or workspace sidebar", async () => {
  const id = FIXED_SIDE_GROUP_IDS.workspace;
  const project = new MockProjectClass("proj-a");
  const tree = splitTabGroup(createTabGroup(["proj-a"], "main"), "main", createTabGroup(["tree"], id), "left");
  store.set(tabsAtom, [project as never]);
  store.set(tabGroupRootAtom, tree);
  store.set(activeTabAtom, project as never);
  store.set(stageTableOpenAtom, true);
  groupRects[id] = new DOMRect(0, 0, 260, 600);
  groupRects.main = new DOMRect(260, 0, 740, 600);
  await render();

  const dockedPane = container.querySelector<HTMLElement>("[data-stage-table-docked-pane]")!;
  expect(dockedPane).not.toBeNull();
  expect(dockedPane.style.alignSelf).toBe("flex-end");
  expect(dockedPane.style.height).toBe("calc(100% - var(--pg-stage-table-top))");
  expect(dockedPane.querySelector("[data-pg-window-top-tabs]")).toBeNull();

  const separators = container.querySelectorAll<HTMLElement>('[role="separator"]');
  const stageTableSep = separators[separators.length - 1];
  expect(stageTableSep.style.alignSelf).toBe("flex-end");
  expect(stageTableSep.style.height).toBe("calc(100% - var(--pg-stage-table-top))");

  const bar = () => container.querySelector<HTMLElement>('[data-pg-tab-group-id="main"] [data-pg-window-top-tabs]')!;
  expect(bar().style.marginLeft).toContain("-260px");
  const host = container.firstElementChild as HTMLElement;
  expect(bar().style.marginRight).toContain("var(--pg-pane-width)");
  expect(host.style.getPropertyValue("--pg-pane-width")).toBe("480px");

  stageTableSep.setPointerCapture = vi.fn();
  const drag = (type: string, x: number) =>
    stageTableSep.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 2, clientX: x }));
  await React.act(async () => {
    drag("pointerdown", 520);
    drag("pointermove", 460);
    drag("lostpointercapture", 460);
  });
  expect(dockedPane.style.flex).toContain("var(--pg-pane-width)");
  expect(host.style.getPropertyValue("--pg-pane-width")).toBe("540px");
  expect(bar().style.marginRight).toContain("var(--pg-pane-width)");

  await React.act(async () => store.set(stageTableOpenAtom, false));
  expect(container.querySelector("[data-stage-table-docked-pane]")).toBeNull();
  expect(bar().style.marginLeft).toContain("-260px");
  expect(bar().style.marginRight).toBe("");
});

it("allows dragging docked stage table past 960px to cover the entire canvas area and keeps collapse button accessible", async () => {
  const id = FIXED_SIDE_GROUP_IDS.workspace;
  const project = new MockProjectClass("proj-a");
  const withWorkspace = splitTabGroup(createTabGroup(["proj-a"], "main"), "main", createTabGroup(["tree"], id), "left");
  store.set(tabsAtom, [project as never]);
  store.set(tabGroupRootAtom, withWorkspace);
  store.set(activeTabAtom, project as never);
  store.set(stageTableOpenAtom, true);
  groupRects[id] = new DOMRect(0, 0, 260, 600);
  groupRects.main = new DOMRect(260, 0, 1140, 600);
  await render();

  const host = container.firstElementChild as HTMLElement;
  Object.defineProperty(host, "clientWidth", { configurable: true, get: () => 1400 });
  await React.act(async () => updateLayout());

  const dockedPane = () => container.querySelector<HTMLElement>("[data-stage-table-docked-pane]")!;
  const stageTableSep = () => {
    const seps = container.querySelectorAll<HTMLElement>('[role="separator"]');
    return seps[seps.length - 1];
  };
  // 有文件树时，最大宽度 = 1400 - (260 + 4) - 4 = 1132
  expect(stageTableSep().getAttribute("aria-valuemax")).toBe("1132");

  stageTableSep().setPointerCapture = vi.fn();
  const drag = (type: string, x: number) =>
    stageTableSep().dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 3, clientX: x }));
  await React.act(async () => {
    drag("pointerdown", 920);
    drag("pointermove", 0);
    drag("lostpointercapture", 0);
  });
  expect(dockedPane().style.flex).toContain("var(--pg-pane-width)");
  expect(host.style.getPropertyValue("--pg-pane-width")).toBe("1132px");

  // 关闭文件树后，可继续拖到覆盖整个窗口画布（1400 - 4 = 1396），且折叠按钮切换至 left-0 保持可见
  await React.act(async () => store.set(tabGroupRootAtom, createTabGroup(["proj-a"], "main")));
  expect(stageTableSep().getAttribute("aria-valuemax")).toBe("1396");
  await React.act(async () => {
    drag("pointerdown", 268);
    drag("pointermove", -100);
    drag("lostpointercapture", -100);
  });
  expect(host.style.getPropertyValue("--pg-pane-width")).toBe("1396px");
  const toggleBtn = container.querySelector<HTMLButtonElement>("[data-stage-table-toggle]")!;
  expect(toggleBtn.className).toContain("left-0");
});
