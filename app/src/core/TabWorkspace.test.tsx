// @vitest-environment jsdom

import {
  activeDockedTabAtom,
  activeGroupIdAtom,
  activeResourceTabAtom,
  activeTabAtom,
  store,
  tabGroupRootAtom,
  tabsAtom,
} from "@/state";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { URI } from "vscode-uri";

vi.mock("./service/Settings", () => ({ Settings: { maxFps: 60, maxFpsUnfocused: 60 } }));
vi.mock("./service/Telemetry", () => ({ Telemetry: { event: vi.fn() } }));
vi.mock("@/components/ui/dialog", () => ({ Dialog: { buttons: vi.fn() } }));

import { Tab } from "./Tab";
import { createTabGroup, findTabGroupByTabId, FIXED_SIDE_GROUP_IDS } from "./TabGroup";
import { dockWorkspacePanel, TabWorkspace } from "./TabWorkspace";

class TestTab extends Tab {
  getComponent() {
    return () => null;
  }
}

function openTestTab() {
  const tab = new TestTab({});
  const group = createTabGroup([tab.id], "test-group");
  store.set(tabsAtom, [tab]);
  store.set(activeTabAtom, tab);
  store.set(activeDockedTabAtom, tab);
  store.set(tabGroupRootAtom, group);
  store.set(activeGroupIdAtom, group.id);
  return tab;
}

describe("TabWorkspace", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    store.set(tabsAtom, []);
    store.set(activeTabAtom, undefined);
    store.set(activeDockedTabAtom, undefined);
    store.set(activeResourceTabAtom, undefined);
    store.set(tabGroupRootAtom, null);
    store.set(activeGroupIdAtom, undefined);
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it("skips fixed tabs across all three context-menu close actions", () => {
    const left = TabWorkspace.open(new TestTab({}));
    const pinned = TabWorkspace.open(new TestTab({}));
    const anchor = TabWorkspace.open(new TestTab({}));
    const right = TabWorkspace.open(new TestTab({}));
    TabWorkspace.togglePinned(pinned.id);

    expect(TabWorkspace.canCloseInBulk(pinned)).toBe(false);
    expect(TabWorkspace.getTabsToClose(anchor.id, "left")).toEqual([left]);
    expect(TabWorkspace.getTabsToClose(anchor.id, "others")).toEqual([left, right]);
    expect(TabWorkspace.getTabsToClose(anchor.id, "right")).toEqual([right]);

    TabWorkspace.togglePinned(pinned.id);
    expect(TabWorkspace.getTabsToClose(anchor.id, "left")).toEqual([left, pinned]);
  });

  it("docks a floating tab in the editor when the active group is the workspace sidebar", () => {
    const editor = openTestTab();
    const sidebar = TabWorkspace.open(new TestTab({}));
    dockWorkspacePanel(sidebar.id);
    const floating = new TestTab({});
    floating.layout = "floating";
    TabWorkspace.open(floating);

    expect(store.get(activeGroupIdAtom)).toBe(FIXED_SIDE_GROUP_IDS.workspace);
    expect(TabWorkspace.dock(floating.id)).toBe(true);
    const groups = store.get(tabGroupRootAtom);
    expect(findTabGroupByTabId(groups, floating.id)?.id).toBe(findTabGroupByTabId(groups, editor.id)?.id);
    expect(findTabGroupByTabId(groups, sidebar.id)?.tabIds).toEqual([sidebar.id]);
  });

  it.each([false, true])("closes old eligible tabs when count pinned is %s", async (includePinned) => {
    const pinned = TabWorkspace.open(new TestTab({}));
    TabWorkspace.togglePinned(pinned.id);
    const unsaved = TabWorkspace.open(new TestTab({}));
    const oldest = TabWorkspace.open(new TestTab({}));
    const second = TabWorkspace.open(new TestTab({}));
    const active = TabWorkspace.open(new TestTab({}));

    TabWorkspace.enforceTabLimit(3, includePinned, (tab) => tab !== unsaved);
    await vi.advanceTimersByTimeAsync(500);

    expect(store.get(tabsAtom)).toEqual([pinned, unsaved, ...(includePinned ? [] : [second]), active]);
    expect(store.get(tabsAtom)).not.toContain(oldest);
    expect(store.get(activeTabAtom)).toBe(active);
  });

  it.each(["horizontal", "vertical"] as const)(
    "accepts drops after compact tabs without changing edge splits in a %s layout",
    (direction) => {
      for (let i = 0; i < 2; i++) {
        const left = direction === "horizontal" ? i * 600 : 0;
        const top = direction === "vertical" ? i * 400 : 0;
        const group = document.createElement("section");
        group.dataset.pgTabGroupId = `group-${i}`;
        group.innerHTML = `
          <div data-pg-tab-bar-drop-zone>
            <div data-pg-tab-bar><button data-pg-docked-tab-id="tab-${i}">Tab</button></div>
          </div>
        `;
        document.body.append(group);
        vi.spyOn(group, "getBoundingClientRect").mockReturnValue(new DOMRect(left, top, 600, 400));
        vi.spyOn(group.querySelector("[data-pg-tab-bar-drop-zone]")!, "getBoundingClientRect").mockReturnValue(
          new DOMRect(left + 20, top + 24, 560, 32),
        );
        vi.spyOn(group.querySelector("[data-pg-tab-bar]")!, "getBoundingClientRect").mockReturnValue(
          new DOMRect(left + 20, top + 24, 160, 32),
        );
        vi.spyOn(group.querySelector("button")!, "getBoundingClientRect").mockReturnValue(
          new DOMRect(left + 32, top + 28, 136, 24),
        );
      }

      for (let i = 0; i < 2; i++) {
        const left = direction === "horizontal" ? i * 600 : 0;
        const top = direction === "vertical" ? i * 400 : 0;
        const groupId = `group-${i}`;
        expect(TabWorkspace.getDropTarget(left + 50, top + 40)).toEqual({ groupId, index: 0 });
        expect(TabWorkspace.getDropTarget(left + 400, top + 40)).toEqual({ groupId, index: 1 });
        expect(TabWorkspace.getDropTarget(left + 400, top + 40, true)).toEqual({ groupId, index: 1 });
        expect(TabWorkspace.getDropTarget(left + 300, top + 80)).toEqual({ groupId, edge: "top" });
        expect(TabWorkspace.getDropTarget(left + 300, top + 80, true)).toBeNull();
        expect(TabWorkspace.getDropTarget(left + 10, top + 200)).toEqual({ groupId, edge: "left" });
        expect(TabWorkspace.getDropTarget(left + 590, top + 200)).toEqual({ groupId, edge: "right" });
        expect(TabWorkspace.getDropTarget(left + 300, top + 390)).toEqual({ groupId, edge: "bottom" });
      }
    },
  );

  it.each(["left", "right", "top", "bottom"] as const)(
    "keeps the selected file when opening a %s panel",
    (splitEdge) => {
      const first = TabWorkspace.open(Object.assign(new TestTab({}), { uri: URI.file("/first.prg") }));
      const second = TabWorkspace.open(Object.assign(new TestTab({}), { uri: URI.file("/second.prg") }));
      TabWorkspace.focus(first.id);

      const panel = TabWorkspace.create({ layout: "docked", splitEdge });
      const root = store.get(tabGroupRootAtom);

      expect(findTabGroupByTabId(root, first.id)).toMatchObject({
        tabIds: [first.id, second.id],
        activeTabId: first.id,
      });
      expect(findTabGroupByTabId(root, panel.id)?.activeTabId).toBe(panel.id);
      expect(store.get(activeTabAtom)).toBe(panel);
      expect(store.get(activeResourceTabAtom)).toBe(first);
    },
  );

  it.each(["left", "right"] as const)("keeps the selected file when reusing the %s panel group", (splitEdge) => {
    const first = TabWorkspace.open(Object.assign(new TestTab({}), { uri: URI.file("/first.prg") }));
    const second = TabWorkspace.open(Object.assign(new TestTab({}), { uri: URI.file("/second.prg") }));
    const existingPanel = TabWorkspace.create({ layout: "docked", splitEdge });
    TabWorkspace.focus(first.id);

    const panel = TabWorkspace.create({ layout: "docked", splitEdge });
    const root = store.get(tabGroupRootAtom);

    expect(findTabGroupByTabId(root, first.id)).toMatchObject({
      tabIds: [first.id, second.id],
      activeTabId: first.id,
    });
    expect(findTabGroupByTabId(root, panel.id)).toMatchObject({
      id: FIXED_SIDE_GROUP_IDS[splitEdge],
      tabIds: [existingPanel.id, panel.id],
      activeTabId: panel.id,
    });
    expect(store.get(activeTabAtom)).toBe(panel);
    expect(store.get(activeResourceTabAtom)).toBe(first);
  });

  it("can remove a relocating tab without animation while awaiting disposal", async () => {
    const tab = openTestTab();
    const disposal = Promise.withResolvers<void>();
    const dispose = vi.spyOn(tab, "dispose").mockReturnValue(disposal.promise);
    let closed = false;
    const closing = TabWorkspace.close(tab.id, { animate: false }).then(() => {
      closed = true;
    });

    await Promise.resolve();
    expect(dispose).toHaveBeenCalledOnce();
    expect(store.get(tabsAtom)).not.toContain(tab);
    expect(closed).toBe(false);

    disposal.resolve();
    await closing;
    expect(closed).toBe(true);
  });

  it("waits for disposal after removing the closing tab", async () => {
    const tab = openTestTab();
    let finishDisposal!: () => void;
    const dispose = vi.spyOn(tab, "dispose").mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishDisposal = resolve;
        }),
    );
    let closed = false;

    const closePromise = TabWorkspace.close(tab.id).then(() => {
      closed = true;
    });
    await Promise.resolve();

    expect(closed).toBe(false);
    await vi.advanceTimersByTimeAsync(449);
    expect(dispose).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(dispose).toHaveBeenCalledOnce();
    expect(store.get(tabsAtom)).toContain(tab);

    await vi.advanceTimersByTimeAsync(50);
    expect(store.get(tabsAtom)).not.toContain(tab);
    expect(closed).toBe(false);

    finishDisposal();
    await closePromise;
    expect(closed).toBe(true);
  });

  it("waits for tab removal when disposal finishes first", async () => {
    const tab = openTestTab();
    const dispose = vi.spyOn(tab, "dispose").mockResolvedValue();
    let closed = false;

    const closePromise = TabWorkspace.close(tab.id).then(() => {
      closed = true;
    });
    await vi.advanceTimersByTimeAsync(450);

    expect(dispose).toHaveBeenCalledOnce();
    expect(closed).toBe(false);
    expect(store.get(tabsAtom)).toContain(tab);

    await vi.advanceTimersByTimeAsync(50);
    await closePromise;
    expect(closed).toBe(true);
    expect(store.get(tabsAtom)).not.toContain(tab);
  });

  it("returns the in-flight close task when the tab is already closing", async () => {
    const tab = openTestTab();
    let finishDisposal!: () => void;
    vi.spyOn(tab, "dispose").mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishDisposal = resolve;
        }),
    );
    let duplicateClosed = false;

    const firstClose = TabWorkspace.close(tab.id);
    const duplicateClose = TabWorkspace.close(tab.id).then(() => {
      duplicateClosed = true;
    });
    await vi.advanceTimersByTimeAsync(500);

    expect(duplicateClosed).toBe(false);
    finishDisposal();
    await Promise.all([firstClose, duplicateClose]);
    expect(duplicateClosed).toBe(true);
  });

  it("removes the tab before reporting a disposal failure", async () => {
    const tab = openTestTab();
    const cleanupError = new Error("cleanup failed");
    vi.spyOn(tab, "dispose").mockRejectedValue(cleanupError);

    const closeResult = TabWorkspace.close(tab.id).then(
      () => undefined,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(500);

    await expect(closeResult).resolves.toBe(cleanupError);
    expect(store.get(tabsAtom)).not.toContain(tab);
  });

  it("pins a tab at index 0 and keeps subsequent opened tabs after it", () => {
    const first = TabWorkspace.open(new TestTab({}));
    const second = TabWorkspace.open(new TestTab({}));
    TabWorkspace.pinFirst(second.id);

    const group = findTabGroupByTabId(store.get(tabGroupRootAtom), second.id);
    expect(second.pinned).toBe(true);
    expect(group?.tabIds).toEqual([second.id, first.id]);

    const third = TabWorkspace.open(new TestTab({}));
    const updatedGroup = findTabGroupByTabId(store.get(tabGroupRootAtom), second.id);
    expect(updatedGroup?.tabIds).toEqual([second.id, first.id, third.id]);
  });

  it("closes multiple tabs simultaneously via closeMany without per-tab animation delay", async () => {
    const t1 = TabWorkspace.open(new TestTab({}));
    const t2 = TabWorkspace.open(new TestTab({}));
    const t3 = TabWorkspace.open(new TestTab({}));
    const t4 = TabWorkspace.open(new TestTab({}));
    const d1 = vi.spyOn(t1, "dispose").mockResolvedValue();
    const d2 = vi.spyOn(t2, "dispose").mockResolvedValue();
    const d4 = vi.spyOn(t4, "dispose").mockResolvedValue();

    await TabWorkspace.closeMany([t1.id, t2.id, t4.id], { animate: false });

    expect(d1).toHaveBeenCalledOnce();
    expect(d2).toHaveBeenCalledOnce();
    expect(d4).toHaveBeenCalledOnce();
    expect(store.get(tabsAtom)).toEqual([t3]);
    expect(findTabGroupByTabId(store.get(tabGroupRootAtom), t3.id)?.tabIds).toEqual([t3.id]);
    expect(store.get(activeTabAtom)).toBe(t3);
  });

  it("clears all tabs and groups immediately when closeMany closes every tab", async () => {
    const t1 = TabWorkspace.open(new TestTab({}));
    const t2 = TabWorkspace.open(new TestTab({}));
    const d1 = vi.spyOn(t1, "dispose").mockResolvedValue();
    const d2 = vi.spyOn(t2, "dispose").mockResolvedValue();

    await TabWorkspace.closeMany([t1.id, t2.id], { animate: false });

    expect(d1).toHaveBeenCalledOnce();
    expect(d2).toHaveBeenCalledOnce();
    expect(store.get(tabsAtom)).toEqual([]);
    expect(store.get(tabGroupRootAtom)).toBeNull();
    expect(store.get(activeTabAtom)).toBeUndefined();
  });

  it("keeps new docked tabs out of the workspace sidebar group when no main group exists", async () => {
    const sidebar = TabWorkspace.open(new TestTab({}));
    dockWorkspacePanel(sidebar.id);

    const editor = TabWorkspace.open(new TestTab({}));
    const rootAfterOpen = store.get(tabGroupRootAtom);
    expect(findTabGroupByTabId(rootAfterOpen, sidebar.id)?.tabIds).toEqual([sidebar.id]);
    expect(findTabGroupByTabId(rootAfterOpen, editor.id)?.id).not.toBe(FIXED_SIDE_GROUP_IDS.workspace);

    await TabWorkspace.close(editor.id, { animate: false });
    expect(store.get(activeResourceTabAtom)).toBeUndefined();

    const synced = new TestTab({});
    store.set(tabsAtom, [...store.get(tabsAtom), synced]);
    TabWorkspace.synchronizeGroups();
    const rootAfterSync = store.get(tabGroupRootAtom);
    expect(findTabGroupByTabId(rootAfterSync, sidebar.id)?.tabIds).toEqual([sidebar.id]);
    expect(findTabGroupByTabId(rootAfterSync, synced.id)?.id).not.toBe(FIXED_SIDE_GROUP_IDS.workspace);

    const floating = new TestTab({});
    floating.layout = "floating";
    TabWorkspace.open(floating);
    await TabWorkspace.close(synced.id, { animate: false });
    expect(TabWorkspace.dock(floating.id)).toBe(true);
    const rootAfterDock = store.get(tabGroupRootAtom);
    expect(findTabGroupByTabId(rootAfterDock, sidebar.id)?.tabIds).toEqual([sidebar.id]);
    expect(findTabGroupByTabId(rootAfterDock, floating.id)?.id).not.toBe(FIXED_SIDE_GROUP_IDS.workspace);
  });

  it("focuses docked tabs without cloning tabsAtom and skips redundant updates when already focused", () => {
    const first = TabWorkspace.open(Object.assign(new TestTab({}), { uri: URI.file("/first.prg") }));
    const second = TabWorkspace.open(Object.assign(new TestTab({}), { uri: URI.file("/second.prg") }));
    const tabsBefore = store.get(tabsAtom);

    TabWorkspace.focus(first.id);
    expect(store.get(activeTabAtom)).toBe(first);
    expect(store.get(activeResourceTabAtom)).toBe(first);
    expect(findTabGroupByTabId(store.get(tabGroupRootAtom), first.id)?.activeTabId).toBe(first.id);
    expect(store.get(tabsAtom)).toBe(tabsBefore);

    const rootAfterFirst = store.get(tabGroupRootAtom);
    TabWorkspace.focus(first.id);
    expect(store.get(tabGroupRootAtom)).toBe(rootAfterFirst);
    expect(store.get(tabsAtom)).toBe(tabsBefore);

    TabWorkspace.focus(second.id);
    expect(store.get(activeTabAtom)).toBe(second);
    expect(store.get(tabsAtom)).toBe(tabsBefore);
  });
});
