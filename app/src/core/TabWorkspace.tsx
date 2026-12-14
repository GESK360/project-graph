import {
  activeDockedTabAtom,
  activeGroupIdAtom,
  activeResourceTabAtom,
  activeTabAtom,
  store,
  tabDropTargetAtom,
  tabGroupRootAtom,
  tabsAtom,
  type TabDropTarget,
} from "@/state";
import { Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import { startTransition } from "react";
import { ComponentTab, ComponentTabOptions, isResourceTab, Tab } from "./Tab";
import {
  attachMainGroupToRoot,
  createTabGroup,
  findTabGroup,
  findTabGroupByTabId,
  FIXED_GROUP_LAYOUT,
  FIXED_SIDE_GROUP_IDS,
  getTabGroups,
  insertTabIntoGroup,
  isFixedSideGroupId,
  removeTabFromGroups,
  splitTabGroup,
  updateTabGroup,
  updateTabSplitSizes,
  type FixedSideEdge,
  type TabDropEdge,
  type TabGroup,
  type TabGroupNode,
} from "./TabGroup";

const outsideListeners = new Map<string, (event: PointerEvent) => void>();
const closeTasks = new Map<string, Promise<void>>();

function maxZIndex() {
  return store.get(tabsAtom).reduce((maximum, tab) => Math.max(maximum, tab.zIndex), 0);
}

/** 查找可用的主编辑组（永不回退到固定侧栏组，避免新标签挤进文件树/侧栏） */
function findMainGroup(root: TabGroupNode | null): TabGroup | undefined {
  const activeGroupId = store.get(activeGroupIdAtom) ?? "";
  if (activeGroupId && !isFixedSideGroupId(activeGroupId)) {
    const active = findTabGroup(root, activeGroupId);
    if (active) return active;
  }
  return getTabGroups(root).find((group) => !isFixedSideGroupId(group.id));
}

/** Prefer the main editor group over fixed side panels when creating a new side split. */
function preferMainGroup(root: TabGroupNode | null) {
  return findMainGroup(root) ?? getTabGroups(root)[0];
}

/**
 * Put a docked tab into the stable left/right side group (create the side group once if missing).
 * Subsequent default side windows stack as tabs in the same group instead of splitting again.
 * Caller should focus the tab afterwards.
 */
function dockToFixedGroup(tabId: string, fixedId: string) {
  const layout = FIXED_GROUP_LAYOUT[fixedId];
  if (!layout) return false;
  // 刚从主组创建出来的标签要先摘掉，否则会在两个组里各留一份
  if (findTabGroupByTabId(store.get(tabGroupRootAtom), tabId)) removeFromGroup(tabId);
  let root = store.get(tabGroupRootAtom);

  if (findTabGroup(root, fixedId)) {
    store.set(tabGroupRootAtom, insertTabIntoGroup(root, fixedId, tabId));
    store.set(activeGroupIdAtom, fixedId);
    return true;
  }

  const sideGroup = createTabGroup([tabId], fixedId);
  const target = preferMainGroup(root);
  if (!target) {
    store.set(tabGroupRootAtom, sideGroup);
    store.set(activeGroupIdAtom, fixedId);
    return true;
  }

  root = splitTabGroup(root, target.id, sideGroup, layout.edge, undefined, [layout.ratio, 100 - layout.ratio]);
  store.set(tabGroupRootAtom, root);
  store.set(activeGroupIdAtom, fixedId);
  return true;
}

function dockToSideGroup(tabId: string, edge: FixedSideEdge) {
  return dockToFixedGroup(tabId, FIXED_SIDE_GROUP_IDS[edge]);
}

/** 工作空间文件树固定停靠在自己的组里，点页面打开的新工程不会挤进这个组 */
export function dockWorkspacePanel(tabId: string) {
  const tab = store.get(tabsAtom).find((candidate) => candidate.id === tabId);
  if (tab?.layout !== "docked") {
    if (tab) tab.layout = "docked";
    store.set(tabsAtom, [...store.get(tabsAtom)]);
  }
  return dockToFixedGroup(tabId, FIXED_SIDE_GROUP_IDS.workspace);
}

function constrainRect(rect: Rectangle) {
  const result = rect.clone();
  if (result.width >= 0 && result.left + result.width > innerWidth) {
    result.location.x = Math.max(0, innerWidth - result.width);
  }
  if (result.height >= 0 && result.top + result.height > innerHeight) {
    result.location.y = Math.max(0, innerHeight - result.height);
  }
  result.location.x = Math.max(0, result.location.x);
  result.location.y = Math.max(0, result.location.y);
  return result;
}

function firstAvailableDockedTab() {
  const tabs = store.get(tabsAtom);
  for (const group of getTabGroups(store.get(tabGroupRootAtom))) {
    const tab =
      tabs.find((candidate) => candidate.id === group.activeTabId) ??
      tabs.find((candidate) => group.tabIds.includes(candidate.id));
    if (tab) return tab;
  }
}

function removeFromGroup(tabId: string) {
  const result = removeTabFromGroups(store.get(tabGroupRootAtom), tabId);
  store.set(tabGroupRootAtom, result.root);
  const groups = getTabGroups(result.root);
  if (!groups.some((group) => group.id === store.get(activeGroupIdAtom))) {
    store.set(activeGroupIdAtom, groups[0]?.id);
  }
  return result;
}

export namespace TabWorkspace {
  export function togglePinned(id: string) {
    const tab = get(id);
    if (!tab || tab.closing || tab.layout !== "docked") return;
    tab.pinned = !tab.pinned;
    store.set(tabsAtom, [...store.get(tabsAtom)]);
  }

  export function pinFirst(id: string) {
    const tab = get(id);
    if (!tab || tab.closing || tab.layout !== "docked") return;
    tab.pinned = true;
    synchronizeGroups();
    const root = store.get(tabGroupRootAtom);
    const group = findTabGroupByTabId(root, id);
    if (group && group.tabIds[0] !== id) {
      store.set(tabGroupRootAtom, insertTabIntoGroup(root, group.id, id, 0));
    }
    store.set(tabsAtom, [...store.get(tabsAtom)]);
  }

  export function canCloseInBulk(tab: Tab) {
    return tab.closable && !tab.pinned && !tab.closing;
  }

  export function getTabsToClose(id: string, direction: "left" | "others" | "right") {
    const group = findTabGroupByTabId(store.get(tabGroupRootAtom), id);
    if (!group) return [];
    const index = group.tabIds.indexOf(id);
    return group.tabIds
      .filter((tabId, i) => tabId !== id && (direction === "others" || (direction === "left" ? i < index : i > index)))
      .flatMap((tabId) => {
        const tab = get(tabId);
        return tab && canCloseInBulk(tab) ? [tab] : [];
      });
  }

  export function enforceTabLimit(limit: number, includePinned: boolean, canAutoClose: (tab: Tab) => boolean) {
    const mainTabIds = new Set(
      getTabGroups(store.get(tabGroupRootAtom))
        .filter((group) => !isFixedSideGroupId(group.id))
        .flatMap((group) => group.tabIds),
    );
    const counted = store
      .get(tabsAtom)
      .filter((tab) => mainTabIds.has(tab.id) && !tab.closing && (includePinned || !tab.pinned));
    const excess = counted.length - limit;
    if (excess <= 0) return;

    const active = store.get(activeDockedTabAtom);
    const candidates = counted.filter((tab) => tab !== active && canCloseInBulk(tab) && canAutoClose(tab));
    for (const tab of candidates.slice(0, excess)) void close(tab.id);
  }

  export function synchronizeGroups() {
    const dockedTabs = store.get(tabsAtom).filter((tab) => tab.layout === "docked" && !tab.closing);
    let root = store.get(tabGroupRootAtom);
    const knownIds = new Set(getTabGroups(root).flatMap((group) => group.tabIds));
    const missing = dockedTabs.filter((tab) => !knownIds.has(tab.id));
    if (missing.length === 0) return;
    const target = findMainGroup(root);
    if (!target) {
      const group = createTabGroup(missing.map((tab) => tab.id));
      store.set(tabGroupRootAtom, attachMainGroupToRoot(root, group));
      store.set(activeGroupIdAtom, group.id);
      return;
    }
    for (const tab of missing) root = insertTabIntoGroup(root, target.id, tab.id);
    store.set(tabGroupRootAtom, root);
  }

  export function open<T extends Tab>(tab: T, splitEdge?: TabDropEdge): T {
    tab.floatingRect = constrainRect(tab.floatingRect);
    tab.zIndex = maxZIndex() + 1;
    store.set(tabsAtom, [...store.get(tabsAtom), tab]);
    if (tab.layout === "docked" && (splitEdge === "left" || splitEdge === "right")) {
      dockToSideGroup(tab.id, splitEdge);
    } else if (tab.layout === "docked") {
      const root = store.get(tabGroupRootAtom);
      const target = findMainGroup(root);
      if (target) {
        store.set(
          tabGroupRootAtom,
          splitEdge
            ? splitTabGroup(root, target.id, createTabGroup([tab.id]), splitEdge)
            : insertTabIntoGroup(root, target.id, tab.id),
        );
      } else {
        const group = createTabGroup([tab.id]);
        store.set(tabGroupRootAtom, attachMainGroupToRoot(root, group));
        store.set(activeGroupIdAtom, group.id);
      }
    }
    focus(tab.id);

    if (tab.closeWhenClickOutside) {
      const listener = (event: PointerEvent) => {
        if (event.target instanceof HTMLElement && event.target.closest(`[data-pg-tab-id="${tab.id}"]`)) return;
        void close(tab.id);
      };
      outsideListeners.set(tab.id, listener);
      queueMicrotask(() => document.addEventListener("pointerdown", listener));
    }
    return tab;
  }

  export function create(options: ComponentTabOptions): ComponentTab {
    return open(
      new ComponentTab({
        ...options,
        contextResourceTab:
          options.contextResourceTab ??
          (options.contextTarget === "activeResourceTab" ? store.get(activeResourceTabAtom) : undefined),
      }),
      options.splitEdge,
    );
  }

  export function get(id: string) {
    return store.get(tabsAtom).find((tab) => tab.id === id);
  }

  export function update(id: string, options: Partial<Omit<ComponentTabOptions, "rect">> & { rect?: Rectangle }) {
    const tab = get(id);
    if (!tab) return;
    if (options.children !== undefined && tab instanceof ComponentTab) tab.children = options.children;
    if (options.layout !== undefined) tab.layout = options.layout;
    if (options.rect !== undefined) tab.floatingRect = constrainRect(options.rect);
    if (options.canDock !== undefined) tab.canDock = options.canDock;
    if (options.closable !== undefined) tab.closable = options.closable;
    if (options.closeOnEscape !== undefined) tab.closeOnEscape = options.closeOnEscape;
    if (options.closeWhenClickInside !== undefined) tab.closeWhenClickInside = options.closeWhenClickInside;
    if (options.titleBarOverlay !== undefined) tab.titleBarOverlay = options.titleBarOverlay;
    store.set(tabsAtom, [...store.get(tabsAtom)]);
  }

  export function focus(id: string) {
    const tab = get(id);
    if (!tab) return;
    if (tab.layout === "docked") {
      const root = store.get(tabGroupRootAtom);
      const group = findTabGroupByTabId(root, id);
      const alreadyActiveTab = store.get(activeTabAtom) === tab;
      const alreadyActiveInGroup = !group || group.activeTabId === id;
      const alreadyDocked = store.get(activeDockedTabAtom) === tab;
      const alreadyResource = !isResourceTab(tab) || store.get(activeResourceTabAtom) === tab;
      if (alreadyActiveTab && alreadyActiveInGroup && alreadyDocked && alreadyResource) {
        return;
      }
      tab.zIndex = maxZIndex() + 1;
      if (!alreadyActiveTab) {
        store.set(activeTabAtom, tab);
      }
      if (group) {
        if (group.activeTabId !== id) {
          store.set(
            tabGroupRootAtom,
            updateTabGroup(root, group.id, (candidate) => ({
              ...candidate,
              activeTabId: id,
            })),
          );
        }
        // 固定侧组只是“显示区”，不让它成为新标签的目标组
        if (!isFixedSideGroupId(group.id) && store.get(activeGroupIdAtom) !== group.id) {
          store.set(activeGroupIdAtom, group.id);
        }
      }
      if (!alreadyDocked) {
        store.set(activeDockedTabAtom, tab);
      }
      if (isResourceTab(tab) && !alreadyResource) {
        store.set(activeResourceTabAtom, tab);
      }
      return;
    }
    tab.zIndex = maxZIndex() + 1;
    store.set(activeTabAtom, tab);
    if (isResourceTab(tab)) store.set(activeResourceTabAtom, tab);
    store.set(tabsAtom, [...store.get(tabsAtom)]);
  }

  export function dock(id: string, index?: number, groupId?: string) {
    const tab = get(id);
    if (!tab?.canDock) return false;
    removeFromGroup(id);
    tab.layout = "docked";
    let root = store.get(tabGroupRootAtom);
    const explicitTarget = groupId && !isFixedSideGroupId(groupId) ? findTabGroup(root, groupId) : undefined;
    const target = explicitTarget ?? findMainGroup(root);
    if (target) {
      root = insertTabIntoGroup(root, target.id, id, index);
    } else {
      const group = createTabGroup([id]);
      root = attachMainGroupToRoot(root, group);
      store.set(activeGroupIdAtom, group.id);
    }
    store.set(tabGroupRootAtom, root);
    store.set(tabsAtom, [...store.get(tabsAtom)]);
    focus(id);
    return true;
  }

  export function moveTab(id: string, target: TabDropTarget) {
    const tab = get(id);
    if (!tab?.canDock) return false;
    const originalRoot = store.get(tabGroupRootAtom);
    const source = findTabGroupByTabId(originalRoot, id);
    const targetGroup = findTabGroup(originalRoot, target.groupId);
    if (!targetGroup) return false;
    if (target.edge && source?.id === targetGroup.id && source.tabIds.length === 1) return false;

    const adjustedIndex =
      !target.edge && source?.id === target.groupId && target.index !== undefined
        ? target.index - (source.tabIds.indexOf(id) < target.index ? 1 : 0)
        : target.index;
    removeFromGroup(id);
    tab.layout = "docked";
    let root = store.get(tabGroupRootAtom);
    if (target.edge) {
      if (!findTabGroup(root, target.groupId)) {
        store.set(tabGroupRootAtom, originalRoot);
        return false;
      }
      const group = createTabGroup([id]);
      root = splitTabGroup(root, target.groupId, group, target.edge);
      store.set(activeGroupIdAtom, group.id);
    } else {
      root = insertTabIntoGroup(root, target.groupId, id, adjustedIndex);
    }
    store.set(tabGroupRootAtom, root);
    store.set(tabsAtom, [...store.get(tabsAtom)]);
    focus(id);
    return true;
  }

  export function split(id: string, edge: TabDropEdge) {
    const group = findTabGroupByTabId(store.get(tabGroupRootAtom), id);
    if (!group) return false;
    return moveTab(id, { groupId: group.id, edge });
  }

  export function resizeSplit(id: string, sizes: [number, number]) {
    store.set(tabGroupRootAtom, updateTabSplitSizes(store.get(tabGroupRootAtom), id, sizes));
  }

  export function float(id: string, location?: Vector) {
    const tab = get(id);
    if (!tab) return;
    const wasDocked = tab.layout === "docked";
    if (wasDocked) removeFromGroup(id);
    tab.layout = "floating";
    if (location) {
      tab.floatingRect = constrainRect(new Rectangle(location, tab.floatingRect.size));
    }
    store.set(tabsAtom, [...store.get(tabsAtom)]);
    focus(id);
    if (wasDocked && !store.get(activeDockedTabAtom)) {
      const next = firstAvailableDockedTab();
      if (next) focus(next.id);
      focus(id);
    }
  }

  export async function close(id: string, { animate = true } = {}) {
    const existingClose = closeTasks.get(id);
    if (existingClose) return existingClose;
    const tab = get(id);
    if (!tab || tab.closing) return;
    const listener = outsideListeners.get(id);
    if (listener) {
      document.removeEventListener("pointerdown", listener);
      outsideListeners.delete(id);
    }
    tab.closing = true;
    if (tab.layout === "docked") {
      const result = removeFromGroup(id);
      if (store.get(activeTabAtom) === tab) {
        const next = (result.nextActiveTabId && get(result.nextActiveTabId)) ?? firstAvailableDockedTab();
        if (next) focus(next.id);
      }
    }
    if (store.get(activeResourceTabAtom) === tab) {
      const remainingResources = store
        .get(tabsAtom)
        .filter(isResourceTab)
        .filter((candidate) => !candidate.closing);
      const nextResource = remainingResources.reduce<(typeof remainingResources)[number] | undefined>(
        (highest, candidate) => (!highest || candidate.zIndex > highest.zIndex ? candidate : highest),
        undefined,
      );
      store.set(activeResourceTabAtom, nextResource);
    }
    store.set(tabsAtom, [...store.get(tabsAtom)]);

    const removeTab = () => {
      startTransition(() => {
        const remaining = store.get(tabsAtom).filter((candidate) => candidate !== tab);
        store.set(tabsAtom, remaining);
        if (store.get(activeTabAtom) === tab) {
          const next = remaining.reduce<Tab | undefined>(
            (highest, candidate) => (!highest || candidate.zIndex > highest.zIndex ? candidate : highest),
            undefined,
          );
          store.set(activeTabAtom, next);
        }
        const currentResource = store.get(activeResourceTabAtom);
        if (currentResource === tab) {
          const resourceCandidates = remaining.filter(isResourceTab);
          const nextResource = resourceCandidates.reduce<(typeof resourceCandidates)[number] | undefined>(
            (highest, candidate) => (!highest || candidate.zIndex > highest.zIndex ? candidate : highest),
            undefined,
          );
          store.set(activeResourceTabAtom, nextResource);
        }
        store.set(activeDockedTabAtom, firstAvailableDockedTab());
      });
    };
    const whenReady = (duration: number) =>
      animate ? new Promise<void>((resolve) => setTimeout(resolve, duration)) : Promise.resolve();
    const disposePromise = whenReady(450).then(() => tab.dispose());
    const removePromise = whenReady(500).then(removeTab);
    const closeTask = Promise.allSettled([disposePromise, removePromise]).then(([disposeResult]) => {
      if (disposeResult.status === "rejected") throw disposeResult.reason;
    });
    closeTasks.set(id, closeTask);
    try {
      await closeTask;
    } finally {
      closeTasks.delete(id);
    }
  }

  export async function closeMany(ids: string[], { animate = false } = {}) {
    const uniqueIds = [...new Set(ids)];
    const inFlight: Promise<void>[] = [];
    const targets: Tab[] = [];

    for (const id of uniqueIds) {
      const existing = closeTasks.get(id);
      if (existing) {
        inFlight.push(existing);
        continue;
      }
      const tab = get(id);
      if (tab && !tab.closing) {
        targets.push(tab);
      }
    }

    if (targets.length === 0) {
      await Promise.all(inFlight);
      return;
    }

    const closingSet = new Set(targets);
    const activeTab = store.get(activeTabAtom);
    let nextActiveDockedId: string | undefined;

    for (const tab of targets) {
      const listener = outsideListeners.get(tab.id);
      if (listener) {
        document.removeEventListener("pointerdown", listener);
        outsideListeners.delete(tab.id);
      }
      tab.closing = true;
    }

    let root = store.get(tabGroupRootAtom);
    let rootChanged = false;
    for (const tab of targets) {
      if (tab.layout !== "docked") continue;
      const result = removeTabFromGroups(root, tab.id);
      if (result.root !== root) {
        root = result.root;
        rootChanged = true;
      }
      if (activeTab && closingSet.has(activeTab) && result.nextActiveTabId) {
        const candidate = get(result.nextActiveTabId);
        if (candidate && !candidate.closing) {
          nextActiveDockedId = candidate.id;
        }
      }
    }

    if (rootChanged) {
      store.set(tabGroupRootAtom, root);
      const groups = getTabGroups(root);
      if (!groups.some((group) => group.id === store.get(activeGroupIdAtom))) {
        store.set(activeGroupIdAtom, groups[0]?.id);
      }
    }

    if (activeTab && closingSet.has(activeTab)) {
      const next = (nextActiveDockedId && get(nextActiveDockedId)) ?? firstAvailableDockedTab();
      if (next && !next.closing) focus(next.id);
    }

    store.set(tabsAtom, [...store.get(tabsAtom)]);

    const removeTabs = () => {
      const remaining = store.get(tabsAtom).filter((candidate) => !closingSet.has(candidate));
      store.set(tabsAtom, remaining);
      const currentActive = store.get(activeTabAtom);
      if (currentActive && closingSet.has(currentActive)) {
        const next = remaining.reduce<Tab | undefined>(
          (highest, candidate) => (!highest || candidate.zIndex > highest.zIndex ? candidate : highest),
          undefined,
        );
        store.set(activeTabAtom, next);
      }
      const currentResource = store.get(activeResourceTabAtom);
      if (currentResource && closingSet.has(currentResource)) {
        const resourceCandidates = remaining.filter(isResourceTab);
        const nextResource = resourceCandidates.reduce<(typeof resourceCandidates)[number] | undefined>(
          (highest, candidate) => (!highest || candidate.zIndex > highest.zIndex ? candidate : highest),
          undefined,
        );
        store.set(activeResourceTabAtom, nextResource);
      }
      store.set(activeDockedTabAtom, firstAvailableDockedTab());
    };

    const whenReady = (duration: number) =>
      animate ? new Promise<void>((resolve) => setTimeout(resolve, duration)) : Promise.resolve();

    const batchTask = (async () => {
      if (!animate) {
        removeTabs();
      }
      const disposeTask = whenReady(450).then(() => Promise.allSettled(targets.map((tab) => tab.dispose())));
      const removeTask = animate ? whenReady(500).then(() => startTransition(removeTabs)) : Promise.resolve();
      const [disposeResults] = await Promise.all([disposeTask, removeTask]);
      const firstRejected = disposeResults.find((res): res is PromiseRejectedResult => res.status === "rejected");
      if (firstRejected) throw firstRejected.reason;
    })();

    for (const tab of targets) {
      closeTasks.set(tab.id, batchTask);
    }
    try {
      await Promise.all([...inFlight, batchTask]);
    } finally {
      for (const tab of targets) {
        if (closeTasks.get(tab.id) === batchTask) {
          closeTasks.delete(tab.id);
        }
      }
    }
  }

  export function closeAllFloating() {
    for (const tab of store.get(tabsAtom)) {
      if (tab.layout === "floating" && tab.closeOnEscape) void close(tab.id);
    }
  }

  export function hasOpenFloatingTabs() {
    return store.get(tabsAtom).some((tab) => tab.layout === "floating" && !tab.closing);
  }

  export function getDropTarget(clientX: number, clientY: number, tabBarOnly = false): TabDropTarget | null {
    const containsPoint = (rect: DOMRect) =>
      clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
    const container = Array.from(document.querySelectorAll<HTMLElement>("[data-pg-tab-group-id]"))
      .filter((candidate) => containsPoint(candidate.getBoundingClientRect()))
      .sort((first, second) => {
        const firstRect = first.getBoundingClientRect();
        const secondRect = second.getBoundingClientRect();
        return firstRect.width * firstRect.height - secondRect.width * secondRect.height;
      })[0];
    if (!container) return null;
    const groupId = container.dataset.pgTabGroupId;
    if (!groupId) return null;
    const rect = container.getBoundingClientRect();
    const tabBar = container.querySelector<HTMLElement>("[data-pg-tab-bar]");
    const dropZone = container.querySelector<HTMLElement>("[data-pg-tab-bar-drop-zone]") ?? tabBar;
    const overTabBar = dropZone ? containsPoint(dropZone.getBoundingClientRect()) : false;
    if (tabBarOnly && !overTabBar) return null;
    const edgeWidth = Math.min(rect.width * 0.25, 100);
    const edgeHeight = Math.min(rect.height * 0.25, 100);
    let edge: TabDropEdge | undefined;
    if (!overTabBar) {
      if (clientX < rect.left + edgeWidth) edge = "left";
      else if (clientX > rect.right - edgeWidth) edge = "right";
      else if (clientY < rect.top + edgeHeight) edge = "top";
      else if (clientY > rect.bottom - edgeHeight) edge = "bottom";
    }
    if (edge) return { groupId, edge };

    const tabs = Array.from(tabBar?.querySelectorAll<HTMLElement>("[data-pg-docked-tab-id]") ?? []);
    const index = tabs.findIndex((candidate) => {
      const tabRect = candidate.getBoundingClientRect();
      return clientX < tabRect.left + tabRect.width / 2;
    });
    return { groupId, index: index === -1 ? tabs.length : index };
  }

  export function previewDrop(clientX: number, clientY: number, tabBarOnly = false) {
    const target = getDropTarget(clientX, clientY, tabBarOnly);
    store.set(tabDropTargetAtom, target);
    return target;
  }

  export function clearDropPreview() {
    store.set(tabDropTargetAtom, null);
  }
}
