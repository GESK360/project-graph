import type { TableColumnGroup } from "@/types/table";

export type ColumnGroupTreeMoveTarget =
  | { kind: "column"; colId: string; position: "before" | "after"; groupId: string | null }
  | { kind: "group_into"; groupId: string }
  | { kind: "group_edge"; groupId: string; position: "before" | "after" };

export type ColumnGroupReorderTarget =
  | { kind: "group"; groupId: string; position: "before" | "after" }
  | { kind: "column"; colId: string; position: "before" | "after" };

/**
 * 将 `groupColIds` 中的可见列在 `visible` 中对齐为连续区间；
 * 若包含 `"name"` 列，`"name"` 固定保持在索引 0，其余成员紧随其后。
 */
export function alignGroupColumnsContiguously(visible: readonly string[], groupColIds: ReadonlySet<string>): string[] {
  const membersInOrder = visible.filter((id) => groupColIds.has(id));
  if (membersInOrder.length <= 1) {
    return [...visible];
  }
  if (groupColIds.has("name")) {
    return ["name", ...membersInOrder.filter((id) => id !== "name"), ...visible.filter((id) => !groupColIds.has(id))];
  }
  const firstIdx = visible.findIndex((id) => groupColIds.has(id));
  const nonMembers = visible.filter((id) => !groupColIds.has(id));
  const insertAt = Math.max(1, Math.min(firstIdx, nonMembers.length));
  const result = [...nonMembers];
  result.splice(insertAt, 0, ...membersInOrder);
  return result;
}

/**
 * 根据 `visible` 列顺序同步每个编组内部可见列的相对顺序与编组列表顺序，
 * 同时保留编组中当前已隐藏成员的相对位置。
 */
export function syncColumnGroupsWithVisibleOrder(
  visible: readonly string[],
  groups: readonly TableColumnGroup[],
): TableColumnGroup[] {
  const visIndex = new Map<string, number>();
  visible.forEach((id, idx) => visIndex.set(id, idx));

  const normalized: Array<{ group: TableColumnGroup; firstVisIdx: number; origIdx: number }> = [];

  groups.forEach((grp, origIdx) => {
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const id of grp.columnIds) {
      if (!seen.has(id)) {
        seen.add(id);
        deduped.push(id);
      }
    }
    if (deduped.length === 0) return;

    const visibleMembers = deduped.filter((id) => visIndex.has(id));
    const sortedVisible = [...visibleMembers].sort((a, b) => (visIndex.get(a) ?? 0) - (visIndex.get(b) ?? 0));

    let vCursor = 0;
    const syncedColIds = deduped.map((id) => (visIndex.has(id) ? sortedVisible[vCursor++] : id));
    const firstVisIdx = sortedVisible.length > 0 ? (visIndex.get(sortedVisible[0]) ?? Infinity) : Infinity;

    normalized.push({
      group: {
        id: grp.id,
        name: grp.name,
        columnIds: syncedColIds,
      },
      firstVisIdx,
      origIdx,
    });
  });

  normalized.sort((a, b) => {
    if (a.firstVisIdx !== b.firstVisIdx) return a.firstVisIdx - b.firstVisIdx;
    return a.origIdx - b.origIdx;
  });

  return normalized.map((item) => item.group);
}

/**
 * 切换单列显隐时维护所属编组连续性：
 * 重新显示属于某编组的列时，按 `group.columnIds` 插回该组可见区间内而非追加到表尾。
 */
export function computeColumnVisibleWithGroups(
  currentVisible: readonly string[],
  columnGroups: readonly TableColumnGroup[],
  columnId: string,
  visible: boolean,
  currentFrozenId?: string | null,
): { visibleColumnIds: string[]; frozenColumnId: string | undefined } {
  if (columnId === "name") {
    return {
      visibleColumnIds: [...currentVisible],
      frozenColumnId: currentFrozenId ?? undefined,
    };
  }

  if (!visible) {
    const idx = currentVisible.indexOf(columnId);
    const nextVisible = currentVisible.filter((id) => id !== columnId);
    let nextFrozen = currentFrozenId ?? undefined;
    if (nextFrozen === columnId) {
      nextFrozen = idx > 0 ? currentVisible[idx - 1] : undefined;
    }
    return { visibleColumnIds: nextVisible, frozenColumnId: nextFrozen };
  }

  if (currentVisible.includes(columnId)) {
    return {
      visibleColumnIds: [...currentVisible],
      frozenColumnId: currentFrozenId ?? undefined,
    };
  }

  const ownerGroup = columnGroups.find((g) => g.columnIds.includes(columnId));
  if (ownerGroup) {
    const posInGroup = ownerGroup.columnIds.indexOf(columnId);
    const currentSet = new Set(currentVisible);

    for (let i = posInGroup + 1; i < ownerGroup.columnIds.length; i++) {
      const nextMember = ownerGroup.columnIds[i];
      if (currentSet.has(nextMember)) {
        const targetIdx = currentVisible.indexOf(nextMember);
        const nextVisible = [...currentVisible];
        nextVisible.splice(Math.max(1, targetIdx), 0, columnId);
        return { visibleColumnIds: nextVisible, frozenColumnId: currentFrozenId ?? undefined };
      }
    }

    for (let i = posInGroup - 1; i >= 0; i--) {
      const prevMember = ownerGroup.columnIds[i];
      if (currentSet.has(prevMember)) {
        const targetIdx = currentVisible.indexOf(prevMember);
        const nextVisible = [...currentVisible];
        nextVisible.splice(targetIdx + 1, 0, columnId);
        return { visibleColumnIds: nextVisible, frozenColumnId: currentFrozenId ?? undefined };
      }
    }
  }

  return {
    visibleColumnIds: [...currentVisible, columnId],
    frozenColumnId: currentFrozenId ?? undefined,
  };
}

/**
 * 在表头拖拽重排列时，同步更新 `visibleColumnIds` 与 `columnGroups`：
 * - 拖入某个编组内部（左右邻居同属该组）-> 自动归入该编组；
 * - 拖离原编组且不再相邻（且原编组仍有其他可见列）-> 移出原编组；
 * - 单列编组整体拖动或仍与原编组相邻 -> 保留在原编组。
 */
export function computeReorderColumnWithGroups(
  currentVisible: readonly string[],
  currentGroups: readonly TableColumnGroup[],
  draggedColumnId: string,
  targetColumnId: string,
  position: "before" | "after",
): { visibleColumnIds: string[]; columnGroups: TableColumnGroup[] } | null {
  if (draggedColumnId === "name" || draggedColumnId === targetColumnId) {
    return null;
  }
  if (!currentVisible.includes(draggedColumnId) || !currentVisible.includes(targetColumnId)) {
    return null;
  }

  const withoutDragged = currentVisible.filter((id) => id !== draggedColumnId);
  const targetIdx = withoutDragged.indexOf(targetColumnId);
  if (targetIdx === -1) return null;

  const insertIdx = targetColumnId === "name" ? 1 : position === "before" ? Math.max(1, targetIdx) : targetIdx + 1;
  const nextVisible = [...withoutDragged];
  nextVisible.splice(insertIdx, 0, draggedColumnId);

  if (nextVisible.every((id, idx) => id === currentVisible[idx])) {
    return null;
  }

  const groupByCol = new Map<string, TableColumnGroup>();
  for (const grp of currentGroups) {
    for (const cid of grp.columnIds) {
      if (!groupByCol.has(cid)) {
        groupByCol.set(cid, grp);
      }
    }
  }

  const oldGroup = groupByCol.get(draggedColumnId) ?? null;
  const leftNeighbor = insertIdx > 0 ? nextVisible[insertIdx - 1] : undefined;
  const rightNeighbor = insertIdx < nextVisible.length - 1 ? nextVisible[insertIdx + 1] : undefined;
  const leftGroup = leftNeighbor ? (groupByCol.get(leftNeighbor) ?? null) : null;
  const rightGroup = rightNeighbor ? (groupByCol.get(rightNeighbor) ?? null) : null;

  let nextGroupId: string | null = null;
  if (leftGroup && rightGroup && leftGroup.id === rightGroup.id) {
    nextGroupId = leftGroup.id;
  } else if (oldGroup) {
    const withoutDraggedSet = new Set(withoutDragged);
    const hasOtherVisibleInOld = oldGroup.columnIds.some((id) => id !== draggedColumnId && withoutDraggedSet.has(id));
    if (!hasOtherVisibleInOld || leftGroup?.id === oldGroup.id || rightGroup?.id === oldGroup.id) {
      nextGroupId = oldGroup.id;
    } else {
      nextGroupId = null;
    }
  }

  let updatedGroups: TableColumnGroup[];
  if (nextGroupId === (oldGroup?.id ?? null)) {
    updatedGroups = currentGroups.map((grp) => ({ ...grp, columnIds: [...grp.columnIds] }));
  } else {
    updatedGroups = currentGroups
      .map((grp) => ({
        ...grp,
        columnIds: grp.columnIds.filter((id) => id !== draggedColumnId),
      }))
      .map((grp) => {
        if (grp.id !== nextGroupId) return grp;
        const nextColIds = [...grp.columnIds];
        if (rightNeighbor && nextColIds.includes(rightNeighbor)) {
          nextColIds.splice(nextColIds.indexOf(rightNeighbor), 0, draggedColumnId);
        } else if (leftNeighbor && nextColIds.includes(leftNeighbor)) {
          nextColIds.splice(nextColIds.indexOf(leftNeighbor) + 1, 0, draggedColumnId);
        } else {
          nextColIds.push(draggedColumnId);
        }
        return { ...grp, columnIds: nextColIds };
      })
      .filter((grp) => grp.columnIds.length > 0);
  }

  return {
    visibleColumnIds: nextVisible,
    columnGroups: syncColumnGroupsWithVisibleOrder(nextVisible, updatedGroups),
  };
}

/**
 * 在字段编组树菜单内拖拽移动单列（支持组内排序、跨组移动、拖入编组、拖到编组外成为未分组列），
 * 同步更新表格 `visibleColumnIds` 与 `columnGroups`。
 */
export function computeMoveColumnInGroupTree(
  currentVisible: readonly string[],
  currentGroups: readonly TableColumnGroup[],
  validColumnIds: ReadonlySet<string>,
  dragColId: string,
  target: ColumnGroupTreeMoveTarget,
): { visibleColumnIds: string[]; columnGroups: TableColumnGroup[] } | null {
  if (dragColId === "name" || !validColumnIds.has(dragColId)) {
    return null;
  }
  if (target.kind === "column") {
    if (target.colId === dragColId || !validColumnIds.has(target.colId)) {
      return null;
    }
    if (target.groupId !== null && !currentGroups.some((g) => g.id === target.groupId)) {
      return null;
    }
  } else if (!currentGroups.some((g) => g.id === target.groupId)) {
    return null;
  }

  const targetGroupId: string | null =
    target.kind === "column" ? target.groupId : target.kind === "group_into" ? target.groupId : null;

  if (target.kind === "group_into") {
    const grp = currentGroups.find((g) => g.id === target.groupId);
    if (grp && grp.columnIds.length === 1 && grp.columnIds[0] === dragColId) {
      return null;
    }
  }

  const edgeSourceGroup = target.kind === "group_edge" ? currentGroups.find((g) => g.id === target.groupId) : undefined;

  let nextGroups = currentGroups.map((grp) => ({
    ...grp,
    columnIds: grp.columnIds.filter((id) => id !== dragColId),
  }));

  if (targetGroupId !== null) {
    nextGroups = nextGroups.map((grp) => {
      if (grp.id !== targetGroupId) return grp;
      const nextColIds = [...grp.columnIds];
      if (target.kind === "column") {
        const idx = nextColIds.indexOf(target.colId);
        if (idx !== -1) {
          const ins = target.colId === "name" ? 1 : target.position === "before" ? idx : idx + 1;
          nextColIds.splice(ins, 0, dragColId);
        } else {
          nextColIds.push(dragColId);
        }
      } else {
        nextColIds.push(dragColId);
      }
      return { ...grp, columnIds: nextColIds };
    });
  }

  nextGroups = nextGroups.filter((grp) => grp.columnIds.length > 0);

  let nextVisible = [...currentVisible];
  if (currentVisible.includes(dragColId)) {
    const withoutDragged = currentVisible.filter((id) => id !== dragColId);
    let insertIdx = withoutDragged.length;

    if (target.kind === "column") {
      const tIdx = withoutDragged.indexOf(target.colId);
      if (tIdx !== -1) {
        insertIdx = target.colId === "name" ? 1 : target.position === "before" ? Math.max(1, tIdx) : tIdx + 1;
      } else if (targetGroupId !== null) {
        const targetGrp = nextGroups.find((g) => g.id === targetGroupId);
        if (targetGrp) {
          const pos = targetGrp.columnIds.indexOf(dragColId);
          const visSet = new Set(withoutDragged);
          let resolved = false;
          for (let i = pos + 1; i < targetGrp.columnIds.length; i++) {
            if (visSet.has(targetGrp.columnIds[i])) {
              insertIdx = Math.max(1, withoutDragged.indexOf(targetGrp.columnIds[i]));
              resolved = true;
              break;
            }
          }
          if (!resolved) {
            for (let i = pos - 1; i >= 0; i--) {
              if (visSet.has(targetGrp.columnIds[i])) {
                insertIdx = withoutDragged.indexOf(targetGrp.columnIds[i]) + 1;
                break;
              }
            }
          }
        }
      }
    } else if (target.kind === "group_into") {
      const targetGrp = nextGroups.find((g) => g.id === target.groupId);
      const memberIndices = (targetGrp?.columnIds ?? [])
        .filter((id) => id !== dragColId)
        .map((id) => withoutDragged.indexOf(id))
        .filter((idx) => idx !== -1);
      if (memberIndices.length > 0) {
        insertIdx = Math.max(...memberIndices) + 1;
      } else {
        const prevIdx = currentVisible.indexOf(dragColId);
        insertIdx = Math.max(1, Math.min(prevIdx, withoutDragged.length));
      }
    } else if (target.kind === "group_edge" && edgeSourceGroup) {
      const memberIndices = edgeSourceGroup.columnIds
        .filter((id) => id !== dragColId)
        .map((id) => withoutDragged.indexOf(id))
        .filter((idx) => idx !== -1);
      if (memberIndices.length > 0) {
        const firstIdx = Math.min(...memberIndices);
        const lastIdx = Math.max(...memberIndices);
        if (target.position === "before") {
          insertIdx = edgeSourceGroup.columnIds.includes("name") ? lastIdx + 1 : Math.max(1, firstIdx);
        } else {
          insertIdx = lastIdx + 1;
        }
      }
    }

    nextVisible = [...withoutDragged];
    nextVisible.splice(Math.max(1, Math.min(insertIdx, nextVisible.length)), 0, dragColId);

    if (targetGroupId !== null) {
      const targetGrp = nextGroups.find((g) => g.id === targetGroupId);
      if (targetGrp) {
        nextVisible = alignGroupColumnsContiguously(nextVisible, new Set(targetGrp.columnIds));
      }
    }
  }

  return {
    visibleColumnIds: nextVisible,
    columnGroups: syncColumnGroupsWithVisibleOrder(nextVisible, nextGroups),
  };
}

/**
 * 在字段编组树菜单内整体拖拽移动整个编组，同步更新表格 `visibleColumnIds` 与 `columnGroups`。
 */
export function computeReorderColumnGroup(
  currentVisible: readonly string[],
  currentGroups: readonly TableColumnGroup[],
  dragGroupId: string,
  target: ColumnGroupReorderTarget,
): { visibleColumnIds: string[]; columnGroups: TableColumnGroup[] } | null {
  const dragGroup = currentGroups.find((g) => g.id === dragGroupId);
  if (!dragGroup || dragGroup.columnIds.includes("name")) {
    return null;
  }
  if (target.kind === "group" && target.groupId === dragGroupId) {
    return null;
  }

  const dragColSet = new Set(dragGroup.columnIds);
  const dragVisibleCols = currentVisible.filter((id) => dragColSet.has(id));
  const remaining = currentVisible.filter((id) => !dragColSet.has(id));

  let nextVisible = [...currentVisible];
  if (dragVisibleCols.length > 0) {
    let insertIdx = remaining.length;
    if (target.kind === "group") {
      const targetGroup = currentGroups.find((g) => g.id === target.groupId);
      if (!targetGroup) return null;
      const targetIndices = targetGroup.columnIds.map((id) => remaining.indexOf(id)).filter((idx) => idx !== -1);
      if (targetIndices.length > 0) {
        const firstIdx = Math.min(...targetIndices);
        const lastIdx = Math.max(...targetIndices);
        const effPos = targetGroup.columnIds.includes("name") ? "after" : target.position;
        insertIdx = effPos === "before" ? Math.max(1, firstIdx) : lastIdx + 1;
      }
    } else {
      const tIdx = remaining.indexOf(target.colId);
      if (tIdx !== -1) {
        insertIdx = target.colId === "name" ? 1 : target.position === "before" ? Math.max(1, tIdx) : tIdx + 1;
      }
    }

    nextVisible = [...remaining];
    nextVisible.splice(Math.max(1, Math.min(insertIdx, nextVisible.length)), 0, ...dragVisibleCols);
  }

  const groupsWithoutDrag = currentGroups.filter((g) => g.id !== dragGroupId);
  if (target.kind === "group") {
    const tIdx = groupsWithoutDrag.findIndex((g) => g.id === target.groupId);
    if (tIdx !== -1) {
      const tGrp = groupsWithoutDrag[tIdx];
      const effPos = tGrp.columnIds.includes("name") ? "after" : target.position;
      groupsWithoutDrag.splice(effPos === "before" ? tIdx : tIdx + 1, 0, dragGroup);
    } else {
      groupsWithoutDrag.push(dragGroup);
    }
  } else {
    groupsWithoutDrag.push(dragGroup);
  }

  return {
    visibleColumnIds: nextVisible,
    columnGroups: syncColumnGroupsWithVisibleOrder(nextVisible, groupsWithoutDrag),
  };
}

/**
 * 批量切换某个编组内所有（除 `"name"` 外）字段的显隐状态。
 */
export function computeSetColumnGroupVisible(
  currentVisible: readonly string[],
  currentGroups: readonly TableColumnGroup[],
  groupId: string,
  visible: boolean,
  currentFrozenId?: string | null,
): { visibleColumnIds: string[]; frozenColumnId: string | undefined } | null {
  const grp = currentGroups.find((g) => g.id === groupId);
  if (!grp) return null;

  if (!visible) {
    const toHide = new Set(grp.columnIds.filter((id) => id !== "name"));
    if (toHide.size === 0) return null;
    const nextVisible = currentVisible.filter((id) => !toHide.has(id));
    if (nextVisible.length === currentVisible.length) return null;

    let nextFrozen = currentFrozenId ?? undefined;
    if (nextFrozen && toHide.has(nextFrozen)) {
      const frozenIdx = currentVisible.indexOf(nextFrozen);
      nextFrozen = undefined;
      for (let i = frozenIdx - 1; i >= 0; i--) {
        if (!toHide.has(currentVisible[i])) {
          nextFrozen = currentVisible[i];
          break;
        }
      }
    }
    return { visibleColumnIds: nextVisible, frozenColumnId: nextFrozen };
  }

  const currentSet = new Set(currentVisible);
  const missingCols = grp.columnIds.filter((id) => !currentSet.has(id));
  if (missingCols.length === 0) return null;

  const grpSet = new Set(grp.columnIds);
  const existingVisibleIndices = currentVisible
    .map((id, idx) => (grpSet.has(id) ? idx : -1))
    .filter((idx) => idx !== -1);

  let nextVisible: string[];
  if (existingVisibleIndices.length > 0) {
    const hasName = grp.columnIds.includes("name");
    const firstNonNameIdx = currentVisible.findIndex((id) => id !== "name" && grpSet.has(id));
    const withoutGroupNonName = currentVisible.filter((id) => id === "name" || !grpSet.has(id));
    const membersToInsert = grp.columnIds.filter((id) => id !== "name");

    if (hasName) {
      nextVisible = ["name", ...membersToInsert, ...withoutGroupNonName.filter((id) => id !== "name")];
    } else {
      const insertAt = firstNonNameIdx !== -1 ? Math.max(1, firstNonNameIdx) : withoutGroupNonName.length;
      nextVisible = [...withoutGroupNonName];
      nextVisible.splice(Math.min(insertAt, nextVisible.length), 0, ...membersToInsert);
    }
  } else {
    nextVisible = [...currentVisible, ...grp.columnIds.filter((id) => id !== "name")];
  }

  return {
    visibleColumnIds: nextVisible,
    frozenColumnId: currentFrozenId ?? undefined,
  };
}

/**
 * 根据编组在可见表头中的目标覆盖列集合更新该编组的范围（支持左右边缘拖拽扩缩）：
 * - 保留编组中原有已隐藏列；
 * - 自动从其他编组移除被新范围覆盖的列（若其他编组变空则自动解散）。
 */
export function computeSetColumnGroupSpan(
  currentVisible: readonly string[],
  currentGroups: readonly TableColumnGroup[],
  groupId: string,
  targetVisibleColIds: readonly string[],
): { visibleColumnIds: string[]; columnGroups: TableColumnGroup[] } | null {
  if (!currentGroups.some((g) => g.id === groupId)) {
    return null;
  }

  const visibleSet = new Set(currentVisible);
  const rawTargetSet = new Set(targetVisibleColIds.filter((id) => visibleSet.has(id)));
  const targetCols = currentVisible.filter((id) => rawTargetSet.has(id));
  if (targetCols.length === 0) {
    return null;
  }
  const targetSet = new Set(targetCols);

  const updatedGroups = currentGroups
    .map((grp) => {
      if (grp.id === groupId) {
        const hiddenMembers = grp.columnIds.filter((id) => !visibleSet.has(id));
        return {
          ...grp,
          columnIds: [...targetCols, ...hiddenMembers],
        };
      }
      return {
        ...grp,
        columnIds: grp.columnIds.filter((id) => !targetSet.has(id)),
      };
    })
    .filter((grp) => grp.columnIds.length > 0);

  const synced = syncColumnGroupsWithVisibleOrder(currentVisible, updatedGroups);
  const unchanged =
    synced.length === currentGroups.length &&
    synced.every((grp, idx) => {
      const prev = currentGroups[idx];
      return (
        prev &&
        grp.id === prev.id &&
        grp.name === prev.name &&
        grp.columnIds.length === prev.columnIds.length &&
        grp.columnIds.every((id, cIdx) => id === prev.columnIds[cIdx])
      );
    });
  if (unchanged) {
    return null;
  }

  return {
    visibleColumnIds: [...currentVisible],
    columnGroups: synced,
  };
}
