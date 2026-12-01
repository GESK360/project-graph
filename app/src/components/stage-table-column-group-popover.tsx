import { StageTableColumnIcon } from "@/components/stage-table-views-shared";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type {
  ColumnGroupReorderTarget,
  ColumnGroupTreeMoveTarget,
  TableDataSource,
} from "@/core/service/dataManageService/stageTableService/TableDataSource";
import { isProtectedTableColumn, type TableColumnGroup, type TableColumnSchema } from "@/types/table";
import { cn } from "@/utils/cn";
import {
  ChevronDown,
  ChevronRight,
  CopyPlus,
  Eye,
  EyeOff,
  FolderPlus,
  ListTree,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

type TranslateFn = (key: string, opts?: Record<string, unknown>) => string;

type TreeEntry =
  | {
      kind: "group";
      group: TableColumnGroup;
      members: Array<{ colId: string; visible: boolean }>;
    }
  | {
      kind: "column";
      colId: string;
      visible: boolean;
    };

type DragState =
  | {
      dragKind: "column";
      dragId: string;
      target: ColumnGroupTreeMoveTarget | null;
    }
  | {
      dragKind: "group";
      dragId: string;
      target: ColumnGroupReorderTarget | null;
    };

export interface StageTableColumnGroupPopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  allPropertyIds: readonly string[];
  visibleColumnIds: readonly string[];
  columnGroups: readonly TableColumnGroup[];
  customColumnMap: ReadonlyMap<string, TableColumnSchema>;
  dataSource: TableDataSource;
  getColumnLabel: (colId: string) => string;
  onOpenEditField: (colId: string) => void;
  onAddField: () => void;
  t: TranslateFn;
}

export function StageTableColumnGroupPopover({
  open,
  onOpenChange,
  allPropertyIds,
  visibleColumnIds,
  columnGroups,
  customColumnMap,
  dataSource,
  getColumnLabel,
  onOpenEditField,
  onAddField,
  t,
}: StageTableColumnGroupPopoverProps) {
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const [renamingGroupId, setRenamingGroupId] = useState<string | null>(null);
  const [renamingGroupDraft, setRenamingGroupDraft] = useState("");
  const renameInputRef = useRef<HTMLInputElement>(null);

  const [sessionHiddenCols, setSessionHiddenCols] = useState<Array<{ colId: string; prevColId: string | null }>>([]);

  const [createPanelOpen, setCreatePanelOpen] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupSelectedIds, setNewGroupSelectedIds] = useState<string[]>([]);

  const treeListRef = useRef<HTMLDivElement>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const [dragState, setDragState] = useState<DragState | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!open) {
      setSessionHiddenCols([]);
      setCreatePanelOpen(false);
      setRenamingGroupId(null);
      setDragState(null);
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    }
  }, [open]);

  useEffect(() => {
    if (renamingGroupId) {
      const id = requestAnimationFrame(() => {
        renameInputRef.current?.focus();
        renameInputRef.current?.select();
      });
      return () => cancelAnimationFrame(id);
    }
  }, [renamingGroupId]);

  const validPropertySet = useMemo(() => new Set(allPropertyIds), [allPropertyIds]);
  const visibleSet = useMemo(() => new Set(visibleColumnIds), [visibleColumnIds]);

  const groupByColId = useMemo(() => {
    const map = new Map<string, TableColumnGroup>();
    for (const grp of columnGroups) {
      for (const cid of grp.columnIds) {
        if (validPropertySet.has(cid) && !map.has(cid)) {
          map.set(cid, grp);
        }
      }
    }
    return map;
  }, [columnGroups, validPropertySet]);

  const treeEntries = useMemo<TreeEntry[]>(() => {
    const entries: TreeEntry[] = [];
    const emittedGroups = new Set<string>();

    const buildGroupMembers = (grp: TableColumnGroup): Array<{ colId: string; visible: boolean }> => {
      const members: Array<{ colId: string; visible: boolean }> = [];
      const seen = new Set<string>();
      for (const cid of grp.columnIds) {
        if (validPropertySet.has(cid) && !seen.has(cid)) {
          seen.add(cid);
          members.push({ colId: cid, visible: visibleSet.has(cid) });
        }
      }
      return members;
    };

    for (const colId of visibleColumnIds) {
      const grp = groupByColId.get(colId);
      if (grp) {
        if (!emittedGroups.has(grp.id)) {
          emittedGroups.add(grp.id);
          const members = buildGroupMembers(grp);
          if (members.length > 0) {
            entries.push({ kind: "group", group: grp, members });
          }
        }
      } else {
        entries.push({ kind: "column", colId, visible: true });
      }
    }

    for (const grp of columnGroups) {
      if (!emittedGroups.has(grp.id)) {
        emittedGroups.add(grp.id);
        const members = buildGroupMembers(grp);
        if (members.length > 0) {
          entries.push({ kind: "group", group: grp, members });
        }
      }
    }

    for (const hiddenItem of sessionHiddenCols) {
      if (!validPropertySet.has(hiddenItem.colId)) continue;
      if (visibleSet.has(hiddenItem.colId)) continue;
      if (groupByColId.has(hiddenItem.colId)) continue;
      if (entries.some((e) => e.kind === "column" && e.colId === hiddenItem.colId)) continue;

      const newEntry: TreeEntry = { kind: "column", colId: hiddenItem.colId, visible: false };
      if (hiddenItem.prevColId) {
        const anchorIdx = entries.findIndex(
          (e) =>
            (e.kind === "column" && e.colId === hiddenItem.prevColId) ||
            (e.kind === "group" && e.members.some((m) => m.colId === hiddenItem.prevColId)),
        );
        if (anchorIdx !== -1) {
          entries.splice(anchorIdx + 1, 0, newEntry);
          continue;
        }
      }
      entries.push(newEntry);
    }

    return entries;
  }, [visibleColumnIds, columnGroups, groupByColId, validPropertySet, visibleSet, sessionHiddenCols]);

  const toggleGroupCollapsed = (groupId: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  };

  const commitGroupRename = (groupId: string) => {
    if (renamingGroupDraft.trim()) {
      dataSource.renameColumnGroup(groupId, renamingGroupDraft);
    }
    setRenamingGroupId(null);
  };

  const toggleSingleColumnVisible = (colId: string) => {
    if (colId === "name") return;
    if (visibleSet.has(colId)) {
      if (!groupByColId.has(colId)) {
        const idx = visibleColumnIds.indexOf(colId);
        const prevColId = idx > 0 ? visibleColumnIds[idx - 1] : null;
        setSessionHiddenCols((prev) => [...prev.filter((item) => item.colId !== colId), { colId, prevColId }]);
      }
      dataSource.setColumnVisible(colId, false);
    } else {
      setSessionHiddenCols((prev) => prev.filter((item) => item.colId !== colId));
      dataSource.setColumnVisible(colId, true);
    }
  };

  const toggleGroupVisible = (grp: TableColumnGroup) => {
    const hideableMembers = grp.columnIds.filter((id) => id !== "name" && validPropertySet.has(id));
    if (hideableMembers.length === 0) return;
    const hasVisibleHideable = hideableMembers.some((id) => visibleSet.has(id));
    const nextVisible = !hasVisibleHideable;
    if (dataSource.setColumnGroupVisible) {
      dataSource.setColumnGroupVisible(grp.id, nextVisible);
    } else {
      for (const id of hideableMembers) {
        dataSource.setColumnVisible(id, nextVisible);
      }
    }
  };

  const openCreateGroupPanel = () => {
    if (createPanelOpen) {
      setCreatePanelOpen(false);
      return;
    }
    const defaultCol =
      visibleColumnIds.find((id) => id !== "name" && !groupByColId.has(id)) ??
      visibleColumnIds.find((id) => id !== "name") ??
      visibleColumnIds[0];
    setNewGroupName("");
    setNewGroupSelectedIds(defaultCol ? [defaultCol] : []);
    setCreatePanelOpen(true);
  };

  const submitCreateGroup = () => {
    if (newGroupSelectedIds.length === 0) return;
    const created = dataSource.createColumnGroup(
      newGroupName.trim() || t("columnGroups.defaultName"),
      newGroupSelectedIds,
    );
    setCreatePanelOpen(false);
    setNewGroupName("");
    setNewGroupSelectedIds([]);
    if (created) {
      setCollapsedGroups((prev) => {
        const next = new Set(prev);
        next.delete(created.id);
        return next;
      });
    }
  };

  const computeColumnDropTarget = useCallback(
    (dragColId: string, clientY: number): ColumnGroupTreeMoveTarget | null => {
      const container = treeListRef.current;
      if (!container) return null;
      const items = Array.from(container.querySelectorAll<HTMLElement>("[data-group-drop-item]"));
      if (items.length === 0) return null;

      let matchedEl: HTMLElement | null = null;
      for (const el of items) {
        const rect = el.getBoundingClientRect();
        if (clientY >= rect.top && clientY <= rect.bottom) {
          matchedEl = el;
          break;
        }
      }

      if (!matchedEl) {
        const firstRect = items[0].getBoundingClientRect();
        const lastRect = items[items.length - 1].getBoundingClientRect();
        if (clientY < firstRect.top) {
          matchedEl = items[0];
        } else if (clientY > lastRect.bottom) {
          matchedEl = items[items.length - 1];
        } else {
          let bestDist = Infinity;
          for (const el of items) {
            const rect = el.getBoundingClientRect();
            const mid = rect.top + rect.height / 2;
            const dist = Math.abs(clientY - mid);
            if (dist < bestDist) {
              bestDist = dist;
              matchedEl = el;
            }
          }
        }
      }

      if (!matchedEl) return null;
      const dropKind = matchedEl.dataset.groupDropKind;
      const dropId = matchedEl.dataset.groupDropId;
      if (!dropId) return null;

      const rect = matchedEl.getBoundingClientRect();
      const height = Math.max(rect.height, 1);

      if (dropKind === "column") {
        if (dropId === dragColId) return null;
        const parentGroupId = matchedEl.dataset.groupParentId || null;
        const rawPos: "before" | "after" = clientY < rect.top + height / 2 ? "before" : "after";
        const effPos: "before" | "after" = dropId === "name" ? "after" : rawPos;
        return { kind: "column", colId: dropId, position: effPos, groupId: parentGroupId };
      }

      if (dropKind === "group") {
        const hasName = matchedEl.dataset.groupHasName === "true";
        const isCollapsed = matchedEl.dataset.groupCollapsed === "true";
        const firstColId = matchedEl.dataset.groupFirstCol || "";
        const relY = (clientY - rect.top) / height;
        if (relY < 0.25) {
          return hasName
            ? { kind: "group_into", groupId: dropId }
            : { kind: "group_edge", groupId: dropId, position: "before" };
        }
        if (relY <= 0.75) {
          return { kind: "group_into", groupId: dropId };
        }
        if (isCollapsed || !firstColId) {
          return { kind: "group_edge", groupId: dropId, position: "after" };
        }
        return {
          kind: "column",
          colId: firstColId,
          position: firstColId === "name" ? "after" : "before",
          groupId: dropId,
        };
      }

      return null;
    },
    [],
  );

  const computeGroupDropTarget = useCallback(
    (dragGroupId: string, clientY: number): ColumnGroupReorderTarget | null => {
      const container = treeListRef.current;
      if (!container) return null;
      const topItems = Array.from(container.querySelectorAll<HTMLElement>("[data-group-top-item]")).filter(
        (el) => !(el.dataset.groupTopKind === "group" && el.dataset.groupTopId === dragGroupId),
      );
      if (topItems.length === 0) return null;

      let matchedEl: HTMLElement | null = null;
      for (const el of topItems) {
        const rect = el.getBoundingClientRect();
        if (clientY >= rect.top && clientY <= rect.bottom) {
          matchedEl = el;
          break;
        }
      }
      if (!matchedEl) {
        const firstRect = topItems[0].getBoundingClientRect();
        const lastRect = topItems[topItems.length - 1].getBoundingClientRect();
        if (clientY < firstRect.top) {
          matchedEl = topItems[0];
        } else if (clientY > lastRect.bottom) {
          matchedEl = topItems[topItems.length - 1];
        } else {
          let bestDist = Infinity;
          for (const el of topItems) {
            const rect = el.getBoundingClientRect();
            const dist = Math.abs(clientY - (rect.top + rect.height / 2));
            if (dist < bestDist) {
              bestDist = dist;
              matchedEl = el;
            }
          }
        }
      }
      if (!matchedEl) return null;

      const topKind = matchedEl.dataset.groupTopKind;
      const topId = matchedEl.dataset.groupTopId;
      if (!topId) return null;

      const rect = matchedEl.getBoundingClientRect();
      const rawPos: "before" | "after" = clientY < rect.top + Math.max(rect.height, 1) / 2 ? "before" : "after";

      if (topKind === "group") {
        const hasName = matchedEl.dataset.groupHasName === "true";
        return { kind: "group", groupId: topId, position: hasName ? "after" : rawPos };
      }
      if (topKind === "column") {
        return { kind: "column", colId: topId, position: topId === "name" ? "after" : rawPos };
      }
      return null;
    },
    [],
  );

  const startItemDrag = useCallback(
    (dragKind: "column" | "group", dragId: string, event: React.PointerEvent) => {
      if (event.button !== 0) return;
      const targetEl = event.target as HTMLElement | null;
      if (targetEl && !event.currentTarget.contains(targetEl)) return;
      if (targetEl?.closest("button, input, [data-no-drag]")) return;
      if (dragKind === "column" && dragId === "name") return;
      if (dragKind === "group") {
        const grp = columnGroups.find((g) => g.id === dragId);
        if (!grp || grp.columnIds.includes("name")) return;
      }

      event.stopPropagation();
      dragCleanupRef.current?.();

      const startX = event.clientX;
      const startY = event.clientY;
      let isDragging = false;
      let latestTarget: ColumnGroupTreeMoveTarget | ColumnGroupReorderTarget | null = null;

      const onPointerMove = (moveEvent: PointerEvent) => {
        if (!isDragging) {
          if (Math.abs(moveEvent.clientY - startY) < 5 && Math.abs(moveEvent.clientX - startX) < 5) {
            return;
          }
          isDragging = true;
        }
        if (dragKind === "column") {
          const next = computeColumnDropTarget(dragId, moveEvent.clientY);
          latestTarget = next;
          setDragState({ dragKind: "column", dragId, target: next });
        } else {
          const next = computeGroupDropTarget(dragId, moveEvent.clientY);
          latestTarget = next;
          setDragState({ dragKind: "group", dragId, target: next });
        }
      };

      const cleanup = () => {
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerCancel);
      };

      const onPointerUp = () => {
        cleanup();
        dragCleanupRef.current = null;
        setDragState(null);
        if (!isDragging || !latestTarget) return;
        if (dragKind === "column") {
          dataSource.moveColumnInGroupTree?.(dragId, latestTarget as ColumnGroupTreeMoveTarget);
        } else {
          dataSource.reorderColumnGroup?.(dragId, latestTarget as ColumnGroupReorderTarget);
        }
      };

      const onPointerCancel = () => {
        cleanup();
        dragCleanupRef.current = null;
        setDragState(null);
      };

      dragCleanupRef.current = cleanup;
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerCancel);
    },
    [columnGroups, computeColumnDropTarget, computeGroupDropTarget, dataSource],
  );

  const renderColumnRow = (colId: string, isVisible: boolean, parentGroupId: string | null) => {
    const customCol = customColumnMap.get(colId);
    const isPrimary = colId === "name";
    const isDraggingThis = dragState?.dragKind === "column" && dragState.dragId === colId;
    const isColumnDropTarget =
      dragState?.dragKind === "column" && dragState.target?.kind === "column" && dragState.target.colId === colId;
    const dropPos = isColumnDropTarget && dragState?.target?.kind === "column" ? dragState.target.position : null;
    const isGroupReorderColTarget =
      dragState?.dragKind === "group" && dragState.target?.kind === "column" && dragState.target.colId === colId;
    const groupDropPos =
      isGroupReorderColTarget && dragState?.target?.kind === "column" ? dragState.target.position : null;
    const showBefore = dropPos === "before" || groupDropPos === "before";
    const showAfter = dropPos === "after" || groupDropPos === "after";

    return (
      <div
        key={colId}
        data-group-panel-col={colId}
        data-group-panel-parent-group={parentGroupId ?? ""}
        data-group-drop-item
        data-group-drop-kind="column"
        data-group-drop-id={colId}
        data-group-parent-id={parentGroupId ?? ""}
        {...(parentGroupId === null
          ? {
              "data-group-top-item": "",
              "data-group-top-kind": "column",
              "data-group-top-id": colId,
            }
          : {})}
        onPointerDown={(e) => startItemDrag("column", colId, e)}
        className={cn(
          "hover:bg-accent/70 group/item relative flex h-7 items-center gap-1.5 rounded-sm px-1.5 text-xs transition-colors select-none",
          !isPrimary ? "cursor-grab active:cursor-grabbing" : "cursor-default",
          !isVisible && "text-muted-foreground/60",
          isDraggingThis && "ring-primary/40 opacity-45 ring-1",
        )}
      >
        {showBefore && (
          <div className="bg-primary pointer-events-none absolute top-0 right-1 left-1 z-10 h-0.5 rounded-full" />
        )}
        {showAfter && (
          <div className="bg-primary pointer-events-none absolute right-1 bottom-0 left-1 z-10 h-0.5 rounded-full" />
        )}

        <StageTableColumnIcon columnId={colId} customColumn={customCol} />
        <span className="min-w-0 flex-1 truncate">{getColumnLabel(colId)}</span>

        <button
          type="button"
          data-group-panel-col-visibility={colId}
          aria-label={isVisible ? t("columnGroups.hideField") : t("columnGroups.showField")}
          disabled={isPrimary}
          onClick={(e) => {
            e.stopPropagation();
            toggleSingleColumnVisible(colId);
          }}
          className={cn(
            "text-muted-foreground hover:bg-background hover:text-foreground flex size-5 shrink-0 items-center justify-center rounded transition-colors",
            isPrimary ? "cursor-not-allowed opacity-35" : "cursor-pointer",
          )}
        >
          {isVisible ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5 opacity-60" />}
        </button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-group-panel-col-more={colId}
              aria-label={t("columnGroups.moreActions")}
              onClick={(e) => e.stopPropagation()}
              className="text-muted-foreground hover:bg-background hover:text-foreground flex size-5 shrink-0 cursor-pointer items-center justify-center rounded transition-colors"
            >
              <MoreHorizontal className="size-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="w-44"
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
          >
            <DropdownMenuItem
              onSelect={() => {
                onOpenChange(false);
                onOpenEditField(colId);
              }}
              className="text-xs"
            >
              <Pencil className="size-3.5" />
              <span>{t("headerMenu.editField")}</span>
            </DropdownMenuItem>

            {parentGroupId !== null ? (
              <DropdownMenuItem onSelect={() => dataSource.setColumnInGroup(colId, null)} className="text-xs">
                <X className="size-3.5" />
                <span>{t("columnGroups.removeFromGroup")}</span>
              </DropdownMenuItem>
            ) : (
              <>
                <DropdownMenuItem
                  onSelect={() => {
                    const created = dataSource.createColumnGroup(t("columnGroups.defaultName"), [colId]);
                    if (created) {
                      setRenamingGroupId(created.id);
                      setRenamingGroupDraft(created.name);
                    }
                  }}
                  className="text-xs"
                >
                  <FolderPlus className="size-3.5" />
                  <span>{t("columnGroups.createGroup")}</span>
                </DropdownMenuItem>
                {columnGroups.length > 0 && (
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger className="text-xs">
                      <ListTree className="size-3.5" />
                      <span>{t("columnGroups.moveToGroup")}</span>
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent
                      className="w-40"
                      onPointerDown={(e) => e.stopPropagation()}
                      onMouseDown={(e) => e.stopPropagation()}
                      onWheel={(e) => e.stopPropagation()}
                    >
                      {columnGroups.map((grp) => (
                        <DropdownMenuItem
                          key={grp.id}
                          onSelect={() => dataSource.setColumnInGroup(colId, grp.id)}
                          className="text-xs"
                        >
                          <span className="truncate">{grp.name}</span>
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                )}
              </>
            )}

            {customCol && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={() => dataSource.duplicateCustomColumn?.(colId, t("headerMenu.copySuffix"))}
                  className="text-xs"
                >
                  <CopyPlus className="size-3.5" />
                  <span>{t("headerMenu.duplicate")}</span>
                </DropdownMenuItem>
                {!isProtectedTableColumn(customCol) && (
                  <DropdownMenuItem
                    variant="destructive"
                    onSelect={() => dataSource.deleteCustomColumn(colId)}
                    className="text-xs"
                  >
                    <Trash2 className="size-3.5" />
                    <span>{t("headerMenu.delete")}</span>
                  </DropdownMenuItem>
                )}
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
  };

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-stage-table-group-toolbar
          className={cn(
            "hover:bg-accent data-[state=open]:bg-accent inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded px-2 transition-colors",
            columnGroups.length > 0
              ? "bg-primary/10 text-primary font-medium"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <ListTree className="size-3.5" />
          <span>{t("toolbar.group")}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        data-stage-table-group-popover
        className="w-72 p-0 select-none"
        onWheel={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        onPointerDownOutside={(e) => {
          const target = e.target as Element | null;
          if (target?.closest?.("[data-slot='dropdown-menu-content'], [data-slot='dropdown-menu-sub-content']")) {
            e.preventDefault();
          }
        }}
        onFocusOutside={(e) => {
          const target = e.target as Element | null;
          if (target?.closest?.("[data-slot='dropdown-menu-content'], [data-slot='dropdown-menu-sub-content']")) {
            e.preventDefault();
          }
        }}
      >
        <div className="border-border/60 border-b px-3 py-2 text-xs font-semibold">{t("columnGroups.panelTitle")}</div>

        <div ref={treeListRef} className="max-h-[min(60vh,420px)] space-y-0.5 overflow-y-auto p-1.5">
          {treeEntries.map((entry) => {
            if (entry.kind === "column") {
              return renderColumnRow(entry.colId, entry.visible, null);
            }

            const { group: grp, members } = entry;
            const isCollapsed = collapsedGroups.has(grp.id);
            const hasName = grp.columnIds.includes("name");
            const hideableMembers = members.filter((m) => m.colId !== "name");
            const hasVisibleHideable = hideableMembers.some((m) => m.visible);
            const isRenaming = renamingGroupId === grp.id;
            const isDraggingGroup = dragState?.dragKind === "group" && dragState.dragId === grp.id;

            const isGroupIntoTarget =
              dragState?.dragKind === "column" &&
              dragState.target?.kind === "group_into" &&
              dragState.target.groupId === grp.id;
            const showEdgeBefore =
              (dragState?.dragKind === "column" &&
                dragState.target?.kind === "group_edge" &&
                dragState.target.groupId === grp.id &&
                dragState.target.position === "before") ||
              (dragState?.dragKind === "group" &&
                dragState.target?.kind === "group" &&
                dragState.target.groupId === grp.id &&
                dragState.target.position === "before");
            const showEdgeAfter =
              (dragState?.dragKind === "column" &&
                dragState.target?.kind === "group_edge" &&
                dragState.target.groupId === grp.id &&
                dragState.target.position === "after") ||
              (dragState?.dragKind === "group" &&
                dragState.target?.kind === "group" &&
                dragState.target.groupId === grp.id &&
                dragState.target.position === "after");

            return (
              <div
                key={grp.id}
                data-group-panel-group={grp.id}
                data-group-top-item
                data-group-top-kind="group"
                data-group-top-id={grp.id}
                data-group-has-name={hasName ? "true" : "false"}
                className={cn(
                  "relative space-y-0.5",
                  isDraggingGroup && "ring-primary/40 rounded-sm opacity-45 ring-1",
                )}
              >
                {showEdgeBefore && (
                  <div className="bg-primary pointer-events-none absolute top-0 right-1 left-1 z-10 h-0.5 rounded-full" />
                )}
                {showEdgeAfter && (
                  <div className="bg-primary pointer-events-none absolute right-1 bottom-0 left-1 z-10 h-0.5 rounded-full" />
                )}

                <div
                  data-group-drop-item
                  data-group-drop-kind="group"
                  data-group-drop-id={grp.id}
                  data-group-has-name={hasName ? "true" : "false"}
                  data-group-collapsed={isCollapsed ? "true" : "false"}
                  data-group-first-col={members[0]?.colId ?? ""}
                  onPointerDown={(e) => startItemDrag("group", grp.id, e)}
                  className={cn(
                    "hover:bg-accent/70 flex h-7 items-center gap-1 rounded-sm px-1 text-xs font-medium transition-colors select-none",
                    !hasName && !isRenaming ? "cursor-grab active:cursor-grabbing" : "cursor-default",
                    isGroupIntoTarget && "ring-primary bg-primary/10 ring-1",
                  )}
                >
                  <button
                    type="button"
                    data-group-panel-collapse={grp.id}
                    aria-expanded={!isCollapsed}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleGroupCollapsed(grp.id);
                    }}
                    className="text-muted-foreground hover:text-foreground flex size-5 shrink-0 cursor-pointer items-center justify-center rounded"
                  >
                    {isCollapsed ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
                  </button>

                  {isRenaming ? (
                    <Input
                      ref={renameInputRef}
                      data-group-panel-rename-input={grp.id}
                      value={renamingGroupDraft}
                      onChange={(e) => setRenamingGroupDraft(e.target.value)}
                      onBlur={() => commitGroupRename(grp.id)}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === "Enter") {
                          e.preventDefault();
                          commitGroupRename(grp.id);
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          setRenamingGroupId(null);
                        }
                      }}
                      className="h-5 flex-1 px-1.5 py-0 text-xs font-normal"
                    />
                  ) : (
                    <span
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        setRenamingGroupId(grp.id);
                        setRenamingGroupDraft(grp.name);
                      }}
                      className="min-w-0 flex-1 truncate"
                    >
                      {grp.name}
                    </span>
                  )}

                  <button
                    type="button"
                    data-group-panel-group-visibility={grp.id}
                    aria-label={hasVisibleHideable ? t("columnGroups.hideGroup") : t("columnGroups.showGroup")}
                    disabled={hideableMembers.length === 0}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleGroupVisible(grp);
                    }}
                    className={cn(
                      "text-muted-foreground hover:bg-background hover:text-foreground flex size-5 shrink-0 items-center justify-center rounded transition-colors",
                      hideableMembers.length === 0 ? "cursor-not-allowed opacity-35" : "cursor-pointer",
                    )}
                  >
                    {hasVisibleHideable ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5 opacity-60" />}
                  </button>

                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        data-group-panel-group-more={grp.id}
                        aria-label={t("columnGroups.moreActions")}
                        onClick={(e) => e.stopPropagation()}
                        className="text-muted-foreground hover:bg-background hover:text-foreground flex size-5 shrink-0 cursor-pointer items-center justify-center rounded transition-colors"
                      >
                        <MoreHorizontal className="size-3.5" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="end"
                      className="w-40"
                      onPointerDown={(e) => e.stopPropagation()}
                      onMouseDown={(e) => e.stopPropagation()}
                      onWheel={(e) => e.stopPropagation()}
                    >
                      <DropdownMenuItem
                        onSelect={() => {
                          setRenamingGroupId(grp.id);
                          setRenamingGroupDraft(grp.name);
                        }}
                        className="text-xs"
                      >
                        <Pencil className="size-3.5" />
                        <span>{t("columnGroups.renameGroup")}</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        variant="destructive"
                        onSelect={() => dataSource.dissolveColumnGroup(grp.id)}
                        className="text-xs"
                      >
                        <Trash2 className="size-3.5" />
                        <span>{t("columnGroups.dissolveGroup")}</span>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>

                {!isCollapsed && (
                  <div className="border-border/60 ml-3 space-y-0.5 border-l pl-2">
                    {members.map((m) => renderColumnRow(m.colId, m.visible, grp.id))}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {createPanelOpen && (
          <div className="border-border/60 bg-muted/30 space-y-2 border-t p-2 text-xs">
            <Input
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") {
                  e.preventDefault();
                  submitCreateGroup();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setCreatePanelOpen(false);
                }
              }}
              placeholder={t("columnGroups.groupNameLabel")}
              className="h-7 text-xs"
            />
            <div className="max-h-36 space-y-0.5 overflow-y-auto">
              {allPropertyIds.map((cid) => {
                const checked = newGroupSelectedIds.includes(cid);
                return (
                  <label
                    key={cid}
                    className="hover:bg-accent flex cursor-pointer items-center gap-2 rounded-sm px-1.5 py-1"
                  >
                    <Checkbox
                      checked={checked}
                      onCheckedChange={(val) => {
                        setNewGroupSelectedIds((prev) =>
                          val ? (prev.includes(cid) ? prev : [...prev, cid]) : prev.filter((id) => id !== cid),
                        );
                      }}
                    />
                    <StageTableColumnIcon columnId={cid} customColumn={customColumnMap.get(cid)} />
                    <span className="min-w-0 flex-1 truncate">{getColumnLabel(cid)}</span>
                  </label>
                );
              })}
            </div>
            <div className="flex items-center justify-between gap-1.5">
              <span className="text-muted-foreground truncate text-[11px]">
                {newGroupSelectedIds.length === 0 ? t("columnGroups.selectColumnsHint") : ""}
              </span>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setCreatePanelOpen(false)}
                  className="h-6 px-2 text-xs"
                >
                  {t("fieldDialog.cancel")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  data-group-panel-create-submit
                  disabled={newGroupSelectedIds.length === 0}
                  onClick={submitCreateGroup}
                  className="h-6 px-2 text-xs"
                >
                  {t("columnGroups.createGroupSubmit")}
                </Button>
              </div>
            </div>
          </div>
        )}

        <div className="border-border/60 flex items-center justify-between gap-1 border-t p-1.5">
          <button
            type="button"
            data-group-panel-add-field
            onClick={() => {
              onOpenChange(false);
              onAddField();
            }}
            className="text-muted-foreground hover:bg-accent hover:text-foreground inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-sm px-2 text-xs transition-colors"
          >
            <Plus className="size-3.5" />
            <span>{t("columnGroups.addField")}</span>
          </button>

          <button
            type="button"
            data-group-panel-create-group
            onClick={openCreateGroupPanel}
            className="text-muted-foreground hover:bg-accent hover:text-foreground inline-flex h-7 cursor-pointer items-center gap-1 rounded-sm px-2 text-xs transition-colors"
          >
            <FolderPlus className="size-3.5" />
            <span>{t("columnGroups.createGroup")}</span>
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
