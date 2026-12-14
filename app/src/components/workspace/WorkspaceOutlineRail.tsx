import type { Project } from "@/core/Project";
import type { Entity } from "@/core/stage/stageObject/abstract/StageEntity";
import type { Section } from "@/core/stage/stageObject/entity/Section";
import type { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { cn } from "@/utils/cn";
import { insertAtGap, selectListItem, type ListSelection } from "@/utils/listSelection";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { INDENT, IndentGuides, InsertionLine } from "./TreeGuides";

type OutlineNode = TextNode | Section;

interface OutlineRow {
  entity: OutlineNode;
  depth: number;
  index: number;
  siblings: OutlineNode[];
}

const isOutlineNode = (entity: Entity): entity is OutlineNode => entity.outlineMarked && "text" in entity;

export function buildOutlineRows(project: Project): OutlineRow[] {
  const marked = project.stageManager.getEntities().filter(isOutlineNode);
  if (!marked.length) return [];
  const incoming = new Map<Entity, Entity | null>();
  for (const { source, target, lineType } of project.stageManager.getLineEdges()) {
    if (lineType === "dashed" || source === target || source.parentSection !== target.parentSection) continue;
    const previous = incoming.get(target);
    incoming.set(target, previous === undefined || previous === source ? source : null);
  }

  // 缓存每段路径最近的大纲项。遇到环就回到所属分组，深层导图也无需递归。
  const nearest = new Map<Entity, OutlineNode | null>();
  const parents = new Map<OutlineNode, OutlineNode | null>();
  for (const entity of marked) {
    if (nearest.has(entity)) continue;
    const path: Entity[] = [];
    const seen = new Set<Entity>();
    let cursor: Entity | null = entity;
    while (cursor && !nearest.has(cursor)) {
      if (seen.has(cursor)) {
        const section: Section | null = cursor.parentSection;
        cursor = section && !seen.has(section) ? section : null;
        continue;
      }
      path.push(cursor);
      seen.add(cursor);
      cursor = incoming.get(cursor) ?? cursor.parentSection;
    }
    let anchor = cursor ? (nearest.get(cursor) ?? null) : null;
    for (const item of path.reverse()) {
      if (isOutlineNode(item)) {
        parents.set(item, anchor);
        anchor = item;
      }
      nearest.set(item, anchor);
    }
  }
  const children = new Map<OutlineNode | null, OutlineNode[]>();
  for (const entity of marked) {
    const parent = parents.get(entity) ?? null;
    const siblings = children.get(parent) ?? [];
    siblings.push(entity);
    children.set(parent, siblings);
  }
  const rows: OutlineRow[] = [];
  const pending: OutlineRow[] = [];
  const queueChildren = (parent: OutlineNode | null, depth: number) => {
    const siblings = children.get(parent);
    if (!siblings) return;
    siblings.sort((a, b) => (a.outlineOrder || Number.MAX_VALUE) - (b.outlineOrder || Number.MAX_VALUE));
    for (let index = siblings.length - 1; index >= 0; index--) {
      pending.push({ entity: siblings[index], depth, index, siblings });
    }
  };
  queueChildren(null, 0);
  while (pending.length) {
    const row = pending.pop()!;
    rows.push(row);
    queueChildren(row.entity, row.depth + 1);
  }
  return rows;
}

type OutlineDrag = { x: number; y: number; pointerId: number; ids: Set<string>; active: boolean };
type OutlineDrop = { uuid: string; side: "before" | "after"; depth: number; gap: number };

function outlineDropAt(rows: OutlineRow[], source: OutlineRow, x: number, y: number): OutlineDrop | undefined {
  const target = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-outline-uuid]");
  if (!target) return;
  const targetIndex = rows.findIndex((row) => row.entity.uuid === target.dataset.outlineUuid);
  const row = rows[targetIndex];
  if (!row || row.siblings !== source.siblings) return;
  const rect = target.getBoundingClientRect();
  const after = y >= rect.top + rect.height / 2;
  let lineIndex = targetIndex;
  if (after) {
    while (rows[lineIndex + 1]?.depth > row.depth) lineIndex++;
  }
  return {
    uuid: rows[lineIndex].entity.uuid,
    side: after ? "after" : "before",
    depth: row.depth,
    gap: row.index + Number(after),
  };
}

export default function WorkspaceOutlineRail({ project, viewerMode }: { project: Project; viewerMode: boolean }) {
  const { t } = useTranslation("ribbon");
  const [revision, setRevision] = useState(0);
  const drag = useRef<OutlineDrag | null>(null);
  const suppressClick = useRef(false);
  const [selection, setSelection] = useState<ListSelection<string>>();
  const [dropAt, setDropAt] = useState<OutlineDrop>();
  const [dragging, setDragging] = useState(false);
  useEffect(() => project.stageTable.subscribe(() => setRevision((v) => v + 1)), [project]);
  const rows = useMemo(() => buildOutlineRows(project), [project, revision]);
  if (!rows.length) return null;

  const cancelDrag = () => {
    drag.current = null;
    setDropAt(undefined);
    setDragging(false);
  };
  const move = (siblings: OutlineNode[], ids: ReadonlySet<string>, gap: number) => {
    if (viewerMode) return;
    const moving = new Set(siblings.filter((node) => ids.has(node.uuid)));
    const next = insertAtGap(siblings, moving, gap);
    if (!next) return;
    next.forEach((node, position) => {
      if (node.outlineOrder === position + 1) return;
      node.outlineOrder = position + 1;
      project.docCommandBus?.markStyleDirty(node);
    });
    project.historyManager.recordStep(t("outlineOrder"));
  };

  return (
    <aside
      data-pg-workspace-outline
      aria-label={t("outlineTitle")}
      className="pointer-events-none flex max-h-full flex-col items-start overflow-y-auto overscroll-contain pt-1"
    >
      {rows.map((row) => {
        const { entity, depth, siblings } = row;
        const label = entity.text.trim() || t("untitledOutlineNode");
        const selected = !!selection?.selected.has(entity.uuid);
        const movingIds = () =>
          new Set(
            selected
              ? siblings.filter((node) => selection?.selected.has(node.uuid)).map((node) => node.uuid)
              : [entity.uuid],
          );
        const indent = Math.min(7, depth);
        return (
          <button
            type="button"
            key={entity.uuid}
            title={label}
            data-outline-uuid={entity.uuid}
            aria-pressed={selected}
            className={cn(
              "text-foreground/80 hover:text-foreground pointer-events-auto relative h-6 max-w-full shrink-0 touch-none rounded-sm pr-1 text-left text-xs hover:underline",
              dragging && "w-full cursor-grabbing",
              selected && "bg-primary/10 text-foreground ring-primary/40 ring-1 ring-inset",
              selected && selection && selection.selected.size > 1 && "ring-emerald-500",
            )}
            style={{ paddingLeft: 4 + indent * INDENT }}
            onPointerDown={(event) => {
              suppressClick.current = false;
              if (viewerMode || event.button !== 0 || siblings.length < 2) return;
              drag.current = {
                x: event.clientX,
                y: event.clientY,
                pointerId: event.pointerId,
                ids: movingIds(),
                active: false,
              };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              const start = drag.current;
              if (!start || start.pointerId !== event.pointerId) return;
              if (!start.active && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5) return;
              if (!start.active) {
                start.active = true;
                setDragging(true);
                setSelection({ selected: start.ids, anchor: entity.uuid });
              }
              suppressClick.current = true;
              const rail = event.currentTarget.parentElement;
              if (rail) {
                const bounds = rail.getBoundingClientRect();
                if (event.clientY < bounds.top + 14) rail.scrollTop -= 12;
                else if (event.clientY > bounds.bottom - 14) rail.scrollTop += 12;
              }
              setDropAt(outlineDropAt(rows, row, event.clientX, event.clientY));
            }}
            onLostPointerCapture={cancelDrag}
            onPointerCancel={cancelDrag}
            onPointerUp={(event) => {
              const start = drag.current;
              if (!start || start.pointerId !== event.pointerId) return;
              cancelDrag();
              if (!start.active && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5) return;
              suppressClick.current = true;
              const drop = outlineDropAt(rows, row, event.clientX, event.clientY);
              if (drop) move(siblings, start.ids, drop.gap);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                cancelDrag();
                setSelection(undefined);
                return;
              }
              if (viewerMode || !event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
              event.preventDefault();
              event.stopPropagation();
              const ids = movingIds();
              const first = siblings.findIndex((node) => ids.has(node.uuid));
              const last = siblings.findLastIndex((node) => ids.has(node.uuid));
              move(siblings, ids, event.key === "ArrowUp" ? first - 1 : last + 2);
            }}
            onClick={(event) => {
              if (suppressClick.current && event.detail) return;
              setSelection(
                selectListItem(
                  siblings.map((node) => node.uuid),
                  selection,
                  entity.uuid,
                  event,
                ),
              );
              if (event.ctrlKey || event.metaKey || event.shiftKey) return;
              project.controller.resetCountdownTimer();
              if (!viewerMode) project.stageManager.revealBranch(entity);
              project.stageTable.focusRowOnCanvas(entity.uuid);
            }}
          >
            <IndentGuides depth={indent} />
            <span className="block truncate">{label}</span>
            {dropAt?.uuid === entity.uuid && <InsertionLine side={dropAt.side} depth={Math.min(7, dropAt.depth)} />}
          </button>
        );
      })}
    </aside>
  );
}
