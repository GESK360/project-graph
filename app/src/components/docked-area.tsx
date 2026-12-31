import { ProjectTabs } from "@/ProjectTabs";
import { Project, ProjectState } from "@/core/Project";
import { isResourceTab, Tab } from "@/core/Tab";
import {
  attachMainGroupToRoot,
  createTabGroup,
  findTabGroup,
  FIXED_SIDE_GROUP_IDS,
  hasMainTabGroup,
  TabGroupNode,
} from "@/core/TabGroup";
import { TabWorkspace } from "@/core/TabWorkspace";
import {
  activeDockedTabAtom,
  activeResourceTabAtom,
  activeTabAtom,
  appStartupReadyAtom,
  stageTableOpenAtom,
  store,
  tabDropTargetAtom,
  tabGroupRootAtom,
  tabsAtom,
  workspaceReopeningAtom,
} from "@/state";
import WelcomeWindow from "@/sub/WelcomeWindow";
import { cn } from "@/utils/cn";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useAtom, useAtomValue } from "jotai";
import { Bot, ChevronLeft, ChevronRight } from "lucide-react";
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import HarnessPanel from "./harness-panel";
import StageTablePanel from "./stage-table-panel";
import WorkspaceOutlineRail from "./workspace/WorkspaceOutlineRail";
import { Button } from "./ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

const WORKSPACE_WIDTH_KEY = "workspace:sidebar-width";
const DEFAULT_WORKSPACE_WIDTH = 260;
const MIN_WORKSPACE_WIDTH = 160;
const MAX_WORKSPACE_WIDTH = 480;

const STAGE_TABLE_WIDTH_KEY = "stage-table:sidebar-width";
const DEFAULT_STAGE_TABLE_WIDTH = 480;
const MIN_STAGE_TABLE_WIDTH = 320;
const STAGE_TABLE_SEPARATOR_WIDTH = 4;

const EMPTY_MAIN_GROUP_ID = "pg-empty-main-welcome";
const EMPTY_MAIN_SPLIT_ID = "pg-empty-main-split";

type TabBarExtension = {
  leftPx: number;
  leftSeps: number;
  rightPx: number;
  rightSeps: number;
  includesPane?: boolean;
};

function extendTabBar(
  base: TabBarExtension | undefined,
  side: "left" | "right",
  px: number,
  seps = 1,
): TabBarExtension {
  const prev = base ?? { leftPx: 0, leftSeps: 0, rightPx: 0, rightSeps: 0 };
  if (side === "left") {
    return { ...prev, leftPx: prev.leftPx + px, leftSeps: prev.leftSeps + seps };
  }
  return { ...prev, rightPx: prev.rightPx + px, rightSeps: prev.rightSeps + seps };
}

function getTabExtensionStyle(ext: TabBarExtension | undefined): React.CSSProperties | undefined {
  if (!ext || (ext.leftPx === 0 && ext.leftSeps === 0 && ext.rightPx === 0 && ext.rightSeps === 0)) {
    return undefined;
  }
  const style: React.CSSProperties = {};
  if (ext.leftPx > 0 || ext.leftSeps > 0) {
    style.marginLeft = `calc(-${ext.leftPx}px - ${ext.leftSeps * 0.25}rem)`;
  }
  if (ext.rightPx > 0 || ext.rightSeps > 0) {
    const pane = ext.includesPane ? " - var(--pg-pane-width)" : "";
    style.marginRight = `calc(-${ext.rightPx}px - ${ext.rightSeps * 0.25}rem${pane})`;
  }
  return style;
}

function clampWorkspaceWidth(width: number) {
  return Math.max(MIN_WORKSPACE_WIDTH, Math.min(MAX_WORKSPACE_WIDTH, Math.round(width)));
}

function getMaxStageTableWidth(hostWidth?: number, reservedLeftWidth = 0) {
  if (hostWidth && hostWidth > 0) {
    return Math.max(MIN_STAGE_TABLE_WIDTH, Math.round(hostWidth - reservedLeftWidth - STAGE_TABLE_SEPARATOR_WIDTH));
  }
  return Math.max(MIN_STAGE_TABLE_WIDTH, 4096);
}

function clampStageTableWidth(width: number, hostWidth?: number, reservedLeftWidth = 0) {
  const rounded = Math.round(width);
  if (hostWidth && hostWidth > 0) {
    return Math.max(MIN_STAGE_TABLE_WIDTH, Math.min(getMaxStageTableWidth(hostWidth, reservedLeftWidth), rounded));
  }
  return Math.max(MIN_STAGE_TABLE_WIDTH, rounded);
}

function getTabGroupLayoutKey(node: TabGroupNode | null, tabs: Tab[]): string {
  if (!node) return "none";
  if (node.type === "split") {
    return `split(${node.id}:${node.direction}:${node.sizes[0]}:${getTabGroupLayoutKey(node.children[0], tabs)}|${getTabGroupLayoutKey(node.children[1], tabs)})`;
  }
  if (node.id === FIXED_SIDE_GROUP_IDS.workspace) {
    const dockedCount = node.tabIds.filter((id) => tabs.some((tab) => tab.id === id && tab.layout === "docked")).length;
    return `group(${node.id}:${dockedCount > 1 ? "multi" : "single"})`;
  }
  return `group(${node.id})`;
}

function ProjectStatus({ project, isClassroomMode }: { project: Project; isClassroomMode: boolean }) {
  const { t } = useTranslation("projectStatus");
  const [text, setText] = useState("");
  const [viewHint, setViewHint] = useState("");

  useEffect(() => {
    const update = () => {
      const manager = project.stageManager;
      const entities = manager.getEntities();
      const view = project.renderer.getCoverWorldRectangle();
      const hasVisibleNode = entities.some((entity) => {
        if (entity.isHiddenBySectionCollapse) return false;
        const rect = entity.collisionBox.getRectangle();
        return view.isCollideWith(rect) && Math.max(rect.width, rect.height) * project.camera.currentScale >= 1;
      });
      setViewHint(entities.length === 0 ? t("emptyCanvas") : hasVisibleNode ? "" : t("noVisibleNodes"));
      const state = {
        [ProjectState.Saved]: "saved",
        [ProjectState.Stashed]: "stashed",
        [ProjectState.Unsaved]: "unsaved",
      }[project.projectState];
      setText(
        `${t("nodes", { count: manager.getEntities().length })} · ${t("edges", { count: manager.getAssociations().length })} · ${t("selected", { count: manager.getSelectedStageObjects().length })}  |  ${Math.round(project.camera.currentScale * 100)}%  |  ${t(state)}`,
      );
    };
    update();
    const interval = window.setInterval(update, 250);
    return () => window.clearInterval(interval);
  }, [project, t]);

  return (
    <div
      className={cn(
        "bg-background text-muted-foreground absolute bottom-3 left-3 flex max-w-[calc(100%-1.5rem)] items-center gap-2 rounded-full px-3 py-1.5 text-xs shadow-xs transition-opacity hover:opacity-100",
        isClassroomMode && "opacity-0",
      )}
    >
      <span className="truncate">{viewHint || text}</span>
      <Button variant="ghost" size="sm" className="h-6 shrink-0 px-2 text-xs" onClick={() => project.camera.reset()}>
        {t("fitView")}
      </Button>
    </div>
  );
}

function SplitView({
  node,
  renderNode,
  workspaceWidth,
  resizeWorkspace,
  atWindowTop,
}: {
  node: Extract<TabGroupNode, { type: "split" }>;
  renderNode: (node: TabGroupNode) => React.ReactNode;
  workspaceWidth: number;
  resizeWorkspace: (width: number) => void;
  atWindowTop: boolean;
}) {
  const { t } = useTranslation("workspace");
  const horizontal = node.direction === "horizontal";
  const workspaceIndex = horizontal
    ? node.children.findIndex((child) => child.id === FIXED_SIDE_GROUP_IDS.workspace)
    : -1;
  const belowTitlebar = atWindowTop && workspaceIndex >= 0;
  const workspaceStyle: React.CSSProperties | undefined = belowTitlebar
    ? { alignSelf: "flex-end", height: "calc(100% - var(--pg-workspace-top))" }
    : undefined;
  const drag = useRef<{ id: number; startX: number; width: number; rect: DOMRect } | null>(null);

  function renderPanel(index: 0 | 1) {
    let flex = "1 1 0%";
    if (workspaceIndex === index) flex = `0 0 ${workspaceWidth}px`;
    else if (workspaceIndex < 0 && index === 0) flex = `0 1 ${node.sizes[0]}%`;
    return (
      <div className="min-h-0 min-w-0" style={{ flex, ...(workspaceIndex === index ? workspaceStyle : undefined) }}>
        {renderNode(node.children[index])}
      </div>
    );
  }

  return (
    <div
      className={cn(
        "flex size-full min-h-0 min-w-0",
        horizontal ? "flex-row" : "flex-col",
        belowTitlebar &&
          "[--pg-workspace-top:var(--pg-titlebar-band-h)] has-[[data-pg-tabs-separate-row]]:[--pg-workspace-top:calc(var(--pg-titlebar-band-h)+var(--pg-titlebar-tab-row-h))]",
      )}
    >
      {renderPanel(0)}
      <div
        className={cn(
          "bg-border hover:bg-primary/50 z-20 shrink-0 touch-none transition-colors",
          horizontal && atWindowTop && !belowTitlebar && "mt-[var(--pg-titlebar-band-h)]",
          horizontal ? "w-1 cursor-col-resize" : "h-1 cursor-row-resize",
        )}
        style={workspaceStyle}
        role={workspaceIndex >= 0 ? "separator" : undefined}
        tabIndex={workspaceIndex >= 0 ? 0 : undefined}
        aria-label={workspaceIndex >= 0 ? t("title") : undefined}
        aria-orientation={workspaceIndex >= 0 ? "vertical" : undefined}
        aria-valuemin={workspaceIndex >= 0 ? MIN_WORKSPACE_WIDTH : undefined}
        aria-valuemax={workspaceIndex >= 0 ? MAX_WORKSPACE_WIDTH : undefined}
        aria-valuenow={workspaceIndex >= 0 ? workspaceWidth : undefined}
        onKeyDown={(event) => {
          if (workspaceIndex < 0 || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
          event.preventDefault();
          event.stopPropagation();
          const delta = event.key === "ArrowLeft" ? -10 : 10;
          resizeWorkspace(workspaceWidth + (workspaceIndex === 0 ? delta : -delta));
        }}
        onPointerDown={(event) => {
          const handle = event.currentTarget;
          if (event.button !== 0 || drag.current || !handle.parentElement) return;
          handle.setPointerCapture(event.pointerId);
          drag.current = {
            id: event.pointerId,
            startX: event.clientX,
            width: workspaceWidth,
            rect: handle.parentElement.getBoundingClientRect(),
          };
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (!start || start.id !== event.pointerId) return;
          if (workspaceIndex >= 0) {
            const delta = event.clientX - start.startX;
            resizeWorkspace(start.width + (workspaceIndex === 0 ? delta : -delta));
            return;
          }
          const total = horizontal ? start.rect.width : start.rect.height;
          if (total <= 0) return;
          const position = horizontal ? event.clientX - start.rect.left : event.clientY - start.rect.top;
          const first = Math.max(10, Math.min(90, (position / total) * 100));
          TabWorkspace.resizeSplit(node.id, [first, 100 - first]);
        }}
        onLostPointerCapture={(event) => {
          if (drag.current?.id === event.pointerId) drag.current = null;
        }}
      >
        <div className="bg-border hover:bg-primary size-full cursor-[inherit] transition-colors" />
      </div>
      {renderPanel(1)}
    </div>
  );
}

function DropPreview({ groupId }: { groupId: string }) {
  const target = useAtomValue(tabDropTargetAtom);
  if (target?.groupId !== groupId) return null;
  if (target.edge) {
    const edgeClass = {
      left: "top-0 bottom-0 left-0 w-1/2",
      right: "top-0 right-0 bottom-0 w-1/2",
      top: "top-0 right-0 left-0 h-1/2",
      bottom: "right-0 bottom-0 left-0 h-1/2",
    }[target.edge];
    return <div className={cn("bg-primary/25 border-primary pointer-events-none absolute z-30 border-2", edgeClass)} />;
  }

  const group = Array.from(document.querySelectorAll<HTMLElement>("[data-pg-tab-group-id]")).find(
    (candidate) => candidate.dataset.pgTabGroupId === groupId,
  );
  const tabBar = group?.querySelector<HTMLElement>("[data-pg-tab-bar]");
  if (!group || !tabBar) return null;
  const tabs = Array.from(tabBar.querySelectorAll<HTMLElement>("[data-pg-docked-tab-id]"));
  const groupRect = group.getBoundingClientRect();
  const tabBarRect = tabBar.getBoundingClientRect();
  const nextTab = tabs[target.index ?? tabs.length];
  const previousTab = tabs[Math.min((target.index ?? tabs.length) - 1, tabs.length - 1)];
  const left = nextTab
    ? nextTab.getBoundingClientRect().left - groupRect.left
    : previousTab
      ? previousTab.getBoundingClientRect().right - groupRect.left
      : tabBarRect.left - groupRect.left;

  return (
    <div
      className="bg-primary pointer-events-none absolute z-30 w-0.5"
      style={{ left, top: tabBarRect.top - groupRect.top, height: tabBarRect.height }}
    />
  );
}

export default function DockedArea({
  viewerMode = false,
  onTabClick,
  onTabClose,
  onTabCloseMany,
  onTitleBarMouseDown,
  isClassroomMode,
}: {
  viewerMode?: boolean;
  onTabClick: (tab: Tab) => void;
  onTabClose: (tab: Tab) => void | boolean | Promise<void | boolean>;
  onTabCloseMany?: (tabs: Tab[]) => void | Promise<void>;
  onTitleBarMouseDown: (event: React.MouseEvent<HTMLDivElement>) => void;
  isClassroomMode: boolean;
}) {
  const { t: tTable } = useTranslation("stageTable");
  const { t: tRibbon } = useTranslation("ribbon");
  const [harness, setHarness] = useState<{ open: boolean; draft?: string }>();
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    void invoke<boolean>("harness_preloaded").then((preloaded) => {
      if (preloaded && !disposed) setHarness((current) => current ?? { open: false });
    });
    return () => {
      disposed = true;
    };
  }, []);
  useEffect(() => {
    const open = (event: Event) => setHarness({ open: true, draft: (event as CustomEvent<string>).detail });
    window.addEventListener("flux-open-harness", open);
    return () => window.removeEventListener("flux-open-harness", open);
  }, []);
  const root = useAtomValue(tabGroupRootAtom);
  const tabs = useAtomValue(tabsAtom);
  const activeResourceTab = useAtomValue(activeResourceTabAtom);
  const activeDockedTab = useAtomValue(activeDockedTabAtom);
  const startupReady = useAtomValue(appStartupReadyAtom);
  const workspaceReopening = useAtomValue(workspaceReopeningAtom);
  const [stageTableOpen, setStageTableOpen] = useAtom(stageTableOpenAtom);
  const containerRef = useRef<HTMLDivElement>(null);
  const harnessPane = useRef<HTMLElement>(null);
  const [hostWidth, setHostWidth] = useState(0);
  const stageTableDragRef = useRef<{
    id: number;
    startX: number;
    width: number;
    hostWidth: number;
    pending: number;
    frame?: number;
  } | null>(null);
  const [workspaceWidth, setWorkspaceWidth] = useState(() => {
    const saved = Number(localStorage.getItem(WORKSPACE_WIDTH_KEY));
    return Number.isFinite(saved) && saved > 0 ? clampWorkspaceWidth(saved) : DEFAULT_WORKSPACE_WIDTH;
  });
  const [paneWidth, setPaneWidth] = useState(() => {
    const saved = Number(localStorage.getItem(STAGE_TABLE_WIDTH_KEY));
    return Number.isFinite(saved) && saved > 0 ? clampStageTableWidth(saved) : DEFAULT_STAGE_TABLE_WIDTH;
  });

  const activeProject =
    activeResourceTab instanceof Project && !activeResourceTab.closing ? activeResourceTab : undefined;
  const isWorkspaceTableFocused = Boolean(activeDockedTab && "isWorkspaceTableTab" in activeDockedTab);
  const showAI = Boolean(harness?.open && !isClassroomMode);
  const showStageTable = Boolean(
    !showAI && activeProject && stageTableOpen && !isClassroomMode && !isWorkspaceTableFocused,
  );
  const showPane = showStageTable || showAI;
  // The table owns its screen selection and workspace source. Keep both while the assistant covers it.
  const lastTableProject = useRef<Project | undefined>(undefined);
  useLayoutEffect(() => {
    if (!showAI) lastTableProject.current = showStageTable ? activeProject : undefined;
  }, [showAI, showStageTable, activeProject]);
  const tableProject = showStageTable ? activeProject : showAI && stageTableOpen ? lastTableProject.current : undefined;
  const hasMainGroup = hasMainTabGroup(root);
  const hasOpenPageTab = tabs.some((tab) => !tab.closing && (isResourceTab(tab) || "isWorkspaceTableTab" in tab));
  const displayRoot = useMemo(
    () =>
      hasMainGroup ? root : attachMainGroupToRoot(root, createTabGroup([], EMPTY_MAIN_GROUP_ID), EMPTY_MAIN_SPLIT_ID),
    [hasMainGroup, root],
  );
  const rootLayoutKey = useMemo(() => getTabGroupLayoutKey(root, tabs), [root, tabs]);
  const hasWorkspaceSidebar = Boolean(displayRoot && findTabGroup(displayRoot, FIXED_SIDE_GROUP_IDS.workspace));
  const reservedLeftWidth = hasWorkspaceSidebar ? workspaceWidth + STAGE_TABLE_SEPARATOR_WIDTH : 0;
  const maxStageTableWidth = getMaxStageTableWidth(hostWidth, reservedLeftWidth);
  const effectiveStageTableWidth =
    hostWidth > 0
      ? clampStageTableWidth(paneWidth, hostWidth, reservedLeftWidth)
      : Math.max(MIN_STAGE_TABLE_WIDTH, Math.round(paneWidth));
  const tableCoversFullWidth =
    showPane && hostWidth > 0 && hostWidth - effectiveStageTableWidth - STAGE_TABLE_SEPARATOR_WIDTH < 24;

  useEffect(() => {
    localStorage.setItem(WORKSPACE_WIDTH_KEY, String(workspaceWidth));
  }, [workspaceWidth]);

  useEffect(() => {
    localStorage.setItem(STAGE_TABLE_WIDTH_KEY, String(paneWidth));
  }, [paneWidth]);

  // Keep the title bar and pane in sync without re-rendering the whole workspace on every drag frame.
  const applyPaneWidth = React.useCallback((width: number) => {
    containerRef.current?.style.setProperty("--pg-pane-width", `${width}px`);
  }, []);

  useLayoutEffect(() => {
    if (showPane) applyPaneWidth(effectiveStageTableWidth);
  }, [showPane, showAI, effectiveStageTableWidth, applyPaneWidth]);

  useLayoutEffect(() => {
    const pane = harnessPane.current;
    const container = containerRef.current;
    const cancel = () => {
      const drag = stageTableDragRef.current;
      if (drag?.frame !== undefined) cancelAnimationFrame(drag.frame);
      stageTableDragRef.current = null;
      if (drag) applyPaneWidth(drag.width);
      container?.style.removeProperty("--pg-drag-canvas-inset");
      pane?.removeAttribute("data-live-resize");
    };
    if (showAI) window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("blur", cancel);
      cancel();
    };
  }, [showPane, showAI, applyPaneWidth]);

  const finishDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = stageTableDragRef.current;
    if (!drag || drag.id !== event.pointerId) return;
    if (drag.frame !== undefined) cancelAnimationFrame(drag.frame);
    stageTableDragRef.current = null;
    applyPaneWidth(drag.pending);
    containerRef.current?.style.removeProperty("--pg-drag-canvas-inset");
    harnessPane.current?.removeAttribute("data-live-resize");
    setPaneWidth(drag.pending);
  };

  useLayoutEffect(() => {
    const container = containerRef.current;
    const tabSpace = document.querySelector<HTMLElement>("[data-pg-titlebar-tab-space]");
    if (!container || !tabSpace) return;
    const topBars = container.querySelectorAll<HTMLElement>("[data-pg-window-top-tabs]");
    const update = () => {
      const nextHostWidth = container.clientWidth;
      setHostWidth((prev) => (prev === nextHostWidth ? prev : nextHostWidth));
      const space = tabSpace.getBoundingClientRect();
      const minimumWidth = 96 * (Number(getComputedStyle(container).getPropertyValue("--pg-ui-scale")) || 1);
      for (const bar of topBars) {
        const rect = bar.getBoundingClientRect();
        const left = Math.min(rect.right, Math.max(rect.left, space.left));
        const right = Math.max(left, Math.min(rect.right, space.right));
        const separateRow = right - left < Math.min(rect.width, minimumWidth);
        bar.toggleAttribute("data-pg-tabs-separate-row", separateRow);
        bar.style.paddingLeft = separateRow ? "" : `${left - rect.left}px`;
        bar.style.paddingRight = separateRow ? "" : `${rect.right - right}px`;
      }
    };
    const observer = new ResizeObserver(update);
    observer.observe(container);
    observer.observe(tabSpace);
    for (const bar of topBars) observer.observe(bar);
    update();
    return () => observer.disconnect();
  }, [rootLayoutKey, showPane]);

  const renderNode = (node: TabGroupNode, atWindowTop = true, extendTabs?: TabBarExtension): React.ReactNode => {
    if (node.type === "split") {
      const hasWorkspaceChild =
        node.direction === "horizontal" &&
        node.children.some((child) => child.type === "group" && child.id === FIXED_SIDE_GROUP_IDS.workspace);
      return (
        <SplitView
          key={hasWorkspaceChild ? "pg-split-workspace" : node.id}
          atWindowTop={atWindowTop}
          node={node}
          workspaceWidth={workspaceWidth}
          resizeWorkspace={(width) => setWorkspaceWidth(clampWorkspaceWidth(width))}
          renderNode={(child) => {
            const first = child === node.children[0];
            const top = atWindowTop && (node.direction === "horizontal" || first);
            if (!top || child.id === FIXED_SIDE_GROUP_IDS.workspace) return renderNode(child, false);
            if (hasWorkspaceChild) {
              return renderNode(child, true, extendTabBar(extendTabs, first ? "right" : "left", workspaceWidth));
            }
            if (node.direction === "vertical") return renderNode(child, true, extendTabs);
            if (first) {
              return renderNode(
                child,
                true,
                extendTabs && (extendTabs.leftPx > 0 || extendTabs.leftSeps > 0)
                  ? { leftPx: extendTabs.leftPx, leftSeps: extendTabs.leftSeps, rightPx: 0, rightSeps: 0 }
                  : undefined,
              );
            }
            return renderNode(
              child,
              true,
              extendTabs && (extendTabs.rightPx > 0 || extendTabs.rightSeps > 0)
                ? { ...extendTabs, leftPx: 0, leftSeps: 0 }
                : undefined,
            );
          }}
        />
      );
    }
    // 文件树、多维表格和分隔条仅占画布高度，靠近它们的标签栏仍可使用完整的标题栏。
    const tabStyle = getTabExtensionStyle(extendTabs);
    const hasTabExtension = Boolean(tabStyle);
    if (node.id === EMPTY_MAIN_GROUP_ID) {
      return (
        <section
          key={node.id}
          data-pg-empty-main-area=""
          className={cn(
            "bg-background relative flex size-full min-h-0 min-w-0 flex-col",
            !hasTabExtension && "overflow-hidden",
          )}
        >
          {atWindowTop && (
            <div
              aria-hidden="true"
              className="bg-background relative h-[var(--pg-titlebar-band-h)] shrink-0 cursor-grab active:cursor-grabbing"
              style={tabStyle}
              onMouseDown={onTitleBarMouseDown}
            />
          )}
          <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
            {startupReady && !workspaceReopening && !hasOpenPageTab && <WelcomeWindow />}
          </div>
        </section>
      );
    }
    const groupTabs = node.tabIds.flatMap((id) => {
      const tab = tabs.find((candidate) => candidate.id === id && candidate.layout === "docked");
      return tab ? [tab] : [];
    });
    const activeTab = groupTabs.find((tab) => tab.id === node.activeTabId) ?? groupTabs.at(-1);
    return (
      <section
        key={node.id}
        data-pg-tab-group-id={node.id}
        className={cn(
          "relative flex size-full min-h-0 min-w-0 flex-col",
          !hasTabExtension && "overflow-hidden",
          activeTab &&
            !(activeTab instanceof Project) &&
            "bg-background has-[[data-pg-settings-view]]:bg-transparent has-[[data-pg-workspace-view]]:bg-transparent",
        )}
        onPointerDownCapture={(event) => {
          if (!event.currentTarget.contains(event.target as Node)) return;
          if ((event.target as Element).closest("[data-pg-docked-tab-id]")) return;
          if (activeTab && store.get(activeTabAtom) !== activeTab) TabWorkspace.focus(activeTab.id);
        }}
      >
        {(node.id !== FIXED_SIDE_GROUP_IDS.workspace || groupTabs.length > 1) && (
          <div
            data-pg-window-top-tabs={atWindowTop ? "" : undefined}
            style={tabStyle}
            className={cn(
              "pointer-events-none relative z-10 flex shrink-0 flex-col",
              !isClassroomMode && "bg-background",
              atWindowTop &&
                "group [&_[data-pg-tab-bar]]:cursor-inherit pointer-events-auto h-[var(--pg-titlebar-band-h)] cursor-grab active:cursor-grabbing data-[pg-tabs-separate-row]:h-auto",
            )}
            onMouseDown={(event) => {
              // React portals bubble here even when the menu is outside the title bar in the DOM.
              if (!event.currentTarget.contains(event.target as Node)) return;
              if (atWindowTop && !(event.target as Element).closest("[data-pg-docked-tab-id]")) {
                onTitleBarMouseDown(event);
              }
            }}
          >
            {atWindowTop && (
              <div
                aria-hidden="true"
                className="h-[var(--pg-titlebar-offset-h)] shrink-0 group-data-[pg-tabs-separate-row]:h-[var(--pg-titlebar-band-h)]"
              />
            )}
            <div
              className={cn("flex min-w-0 items-center", atWindowTop && "h-[var(--pg-titlebar-tab-row-h)] shrink-0")}
            >
              <div
                data-pg-tab-bar-drop-zone
                className="cursor-inherit min-w-0 flex-1"
                style={{ zoom: "var(--pg-ui-scale, 1)" }}
              >
                <ProjectTabs
                  groupId={node.id}
                  tabs={groupTabs}
                  activeTab={activeTab}
                  onTabClick={onTabClick}
                  onTabClose={onTabClose}
                  onTabCloseMany={onTabCloseMany}
                  isClassroomMode={isClassroomMode}
                />
              </div>
            </div>
          </div>
        )}
        <div
          className={cn(
            "min-h-0 min-w-0 overflow-hidden",
            isClassroomMode && activeTab instanceof Project ? "absolute inset-0" : "relative flex-1",
          )}
        >
          {activeTab && React.createElement(activeTab.getComponent())}
          {activeProject && activeTab === activeProject && !isClassroomMode && !isWorkspaceTableFocused && (
            <div className="pointer-events-none absolute top-0 bottom-14 left-2 z-10 w-40 max-w-[40%]">
              <WorkspaceOutlineRail key={activeProject.id} project={activeProject} viewerMode={viewerMode} />
            </div>
          )}
          {activeTab instanceof Project && (
            <ProjectStatus key={activeTab.id} project={activeTab} isClassroomMode={isClassroomMode} />
          )}
        </div>
        <DropPreview groupId={node.id} />
      </section>
    );
  };

  const stageTablePaneStyle: React.CSSProperties = {
    alignSelf: "flex-end",
    height: "calc(100% - var(--pg-stage-table-top))",
  };
  const paneStyle = { ...stageTablePaneStyle, flex: "0 0 var(--pg-pane-width)" };

  return (
    <div
      ref={containerRef}
      className={cn(
        "absolute inset-0 flex min-h-0 min-w-0 flex-row overflow-hidden",
        showPane &&
          "[--pg-stage-table-top:var(--pg-titlebar-band-h)] has-[[data-pg-tabs-separate-row]]:[--pg-stage-table-top:calc(var(--pg-titlebar-band-h)+var(--pg-titlebar-tab-row-h))]",
      )}
    >
      <div className={cn("relative min-h-0 min-w-0 flex-1", !showPane && "overflow-hidden")}>
        {displayRoot &&
          renderNode(
            displayRoot,
            true,
            showPane ? { leftPx: 0, leftSeps: 0, rightPx: 0, rightSeps: 1, includesPane: true } : undefined,
          )}
        {activeProject && !isClassroomMode && !isWorkspaceTableFocused && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                data-stage-table-toggle
                aria-label={showStageTable ? tTable("collapsePanel") : tTable("expandPanel")}
                onClick={() => {
                  if (showAI) setHarness({ open: false });
                  setStageTableOpen(!showStageTable);
                }}
                className={cn(
                  "bg-popover/95 hover:bg-accent text-foreground border-border/70 absolute top-1/2 z-30 flex h-14 w-6 -translate-y-1/2 cursor-pointer items-center justify-center border shadow-md transition-colors",
                  tableCoversFullWidth ? "left-0 rounded-r-xl border-l-0" : "right-0 rounded-l-xl border-r-0",
                )}
              >
                {showStageTable ? <ChevronRight className="size-4" /> : <ChevronLeft className="size-4" />}
              </button>
            </TooltipTrigger>
            <TooltipContent side={tableCoversFullWidth ? "right" : "left"}>
              {showStageTable ? tTable("collapsePanel") : tTable("expandPanel")}
            </TooltipContent>
          </Tooltip>
        )}
        {!isClassroomMode && (
          <button
            type="button"
            data-harness-toggle
            aria-label={tRibbon("aiTools.harness")}
            aria-expanded={showAI}
            title="DeepSeek Harness"
            onClick={() => setHarness({ open: !showAI })}
            className={cn(
              "bg-popover/95 hover:bg-accent border-border/70 absolute top-[calc(50%+2rem)] z-30 flex h-10 w-6 cursor-pointer items-center justify-center border shadow-md",
              tableCoversFullWidth ? "left-0 rounded-r-xl border-l-0" : "right-0 rounded-l-xl border-r-0",
              showAI && "text-primary bg-accent",
            )}
          >
            <Bot className="size-4" />
          </button>
        )}
      </div>

      {showPane && (
        <>
          <div
            className="bg-border hover:bg-primary/50 relative z-40 w-1 shrink-0 cursor-col-resize touch-none transition-colors"
            style={stageTablePaneStyle}
            role="separator"
            tabIndex={0}
            aria-label={showAI ? "DeepSeek Harness" : tTable("expandPanel")}
            aria-orientation="vertical"
            aria-valuemin={MIN_STAGE_TABLE_WIDTH}
            aria-valuemax={maxStageTableWidth}
            aria-valuenow={effectiveStageTableWidth}
            onKeyDown={(event) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              event.stopPropagation();
              const delta = event.key === "ArrowLeft" ? 16 : -16;
              setPaneWidth(
                clampStageTableWidth(
                  effectiveStageTableWidth + delta,
                  containerRef.current?.clientWidth,
                  reservedLeftWidth,
                ),
              );
            }}
            onPointerDown={(event) => {
              const handle = event.currentTarget;
              if (event.button !== 0 || stageTableDragRef.current) return;
              handle.setPointerCapture(event.pointerId);
              stageTableDragRef.current = {
                id: event.pointerId,
                startX: event.clientX,
                width: effectiveStageTableWidth,
                pending: effectiveStageTableWidth,
                hostWidth: containerRef.current?.clientWidth ?? window.innerWidth,
              };
            }}
            onPointerMove={(event) => {
              const start = stageTableDragRef.current;
              if (!start || start.id !== event.pointerId) return;
              const delta = start.startX - event.clientX;
              const width = clampStageTableWidth(start.width + delta, start.hostWidth, reservedLeftWidth);
              if (width === start.pending) return;
              start.pending = width;
              if (start.frame !== undefined) return;
              start.frame = requestAnimationFrame(() => {
                start.frame = undefined;
                if (stageTableDragRef.current !== start) return;
                if (showAI && !harnessPane.current?.hasAttribute("data-live-resize")) {
                  harnessPane.current?.toggleAttribute("data-live-resize", true);
                  // Clip a centered canvas during the drag so its backing bitmap stays the same size.
                  containerRef.current?.style.setProperty(
                    "--pg-drag-canvas-inset",
                    `calc((${MIN_STAGE_TABLE_WIDTH}px - var(--pg-pane-width)) / 2)`,
                  );
                }
                applyPaneWidth(start.pending);
              });
            }}
            onPointerUp={finishDrag}
            onPointerCancel={finishDrag}
            onLostPointerCapture={finishDrag}
          >
            <div className="bg-border hover:bg-primary size-full cursor-[inherit] transition-colors" />
          </div>

          {tableProject && !tableProject.closing && tabs.includes(tableProject) && (
            <aside
              data-stage-table-docked-pane={showStageTable || undefined}
              hidden={!showStageTable}
              style={showStageTable ? paneStyle : { display: "none" }}
              className="bg-background relative flex min-h-0 min-w-0 flex-col overflow-hidden"
            >
              <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
                <StageTablePanel project={tableProject} />
              </div>
            </aside>
          )}
        </>
      )}
      {harness && (
        <aside
          ref={harnessPane}
          data-harness-pane
          hidden={!showAI}
          style={paneStyle}
          className="bg-background relative min-h-0 min-w-0 overflow-hidden"
        >
          <HarnessPanel visible={showAI} request={harness} close={() => setHarness({ open: false })} />
        </aside>
      )}
    </div>
  );
}
