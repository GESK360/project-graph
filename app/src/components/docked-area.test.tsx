// @vitest-environment jsdom

import { createTabGroup, FIXED_SIDE_GROUP_IDS, removeTabFromGroups, splitTabGroup } from "@/core/TabGroup";
import { store, tabGroupRootAtom, tabsAtom } from "@/state";
import { Provider } from "jotai";
import React from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/core/Project", () => ({ Project: class {}, ProjectState: {} }));
vi.mock("@/core/Tab", () => ({ isResourceTab: () => false }));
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
  updateLayout();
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
  updateLayout();
  expect(bars[0].hasAttribute("data-pg-tabs-separate-row")).toBe(true);
  expect([bars[0].style.paddingLeft, bars[0].style.paddingRight]).toEqual(["", ""]);
  expect([bars[1].style.paddingLeft, bars[1].style.paddingRight]).toEqual(["100px", "300px"]);

  space = new DOMRect(120, 8, 760, 40);
  updateLayout();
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
  updateLayout();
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
