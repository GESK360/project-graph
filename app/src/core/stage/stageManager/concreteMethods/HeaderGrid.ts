import type { Project } from "@/core/Project";
import type { Entity } from "@/core/stage/stageObject/abstract/StageEntity";
import { CollisionBox } from "@/core/stage/stageObject/collisionBox/collisionBox";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { Color, Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import i18next from "i18next";
import { toast } from "sonner";

const gap = 2;
const padding = 18;
export type GridAxis = "row" | "column";

export function insertHeaderGrid(project: Project) {
  const root = new Section(project, {
    sizeAdjust: "manual",
    headerGrid: { rows: 4, columns: 3 },
    collisionBox: new CollisionBox([
      new Rectangle(project.camera.location.subtract(new Vector(352, 243)), new Vector(704, 486)),
    ]),
  });
  project.stageManager.clearSelectAll();
  project.stageManager.add(root, true);
  root.isSelected = true;
  project.historyManager.recordStep(i18next.t("ribbon:headerGrid"));
  return root;
}

export function extendHeaderGrid(project: Project, root: Section, axis: GridAxis) {
  const grid = root.headerGrid;
  if (!grid || root.locked || root.nearestLockedAncestorSection || root.isCollapsed) return;
  const rows = grid.rows + Number(axis === "row");
  const columns = grid.columns + Number(axis === "column");
  if (rows * columns > 10000) {
    toast.warning(i18next.t("ribbon:gridLimit"));
    return;
  }
  root.headerGrid = { rows, columns };
  project.docCommandBus?.markSemanticDirty(root);
  project.historyManager.recordStep(i18next.t(axis === "row" ? "ribbon:addRow" : "ribbon:addColumn"));
}

export function gridControls(project: Project, root: Section) {
  const rect = root.rectangle;
  const column = project.renderer.transformWorld2View(rect.rightTop).add(new Vector(16, 12));
  const row = project.renderer.transformWorld2View(rect.leftBottom).add(new Vector(12, 16));
  return { column, row };
}

export function findGridControl(project: Project, view: Vector) {
  for (const root of project.stageManager.getSections()) {
    if (
      !root.headerGrid ||
      root.locked ||
      root.isCollapsed ||
      root.nearestLockedAncestorSection ||
      root.isHiddenBySectionCollapse ||
      project.stageManager.isHiddenByBranchCollapse(root) ||
      project.sectionMethods.isEntityHiddenByBigTitleSection(root)
    )
      continue;
    const controls = gridControls(project, root);
    for (const axis of ["row", "column"] as const) {
      if (controls[axis].distance(view) <= 12) return { root, axis };
    }
  }
}

function addChild(project: Project, parent: Section, child: Entity) {
  parent.children.push(child);
  child.parentSection = parent;
  project.stageManager.add(child, true);
  project.docCommandBus?.markStyleDirty(parent);
}

function fillCell(project: Project, cell: Section) {
  const { row, column } = cell.gridCell!;
  const header = row === 0 || column === 0;
  const text = !header
    ? ""
    : row === column
      ? i18next.t("ribbon:headerGrid")
      : i18next.t(row === 0 ? "ribbon:columnLabel" : "ribbon:rowLabel", { index: row || column });
  const node = new TextNode(project, {
    text,
    fontWeight: header ? "bold" : "",
    borderStyle: header ? "none" : "solid",
    gridPlaceholder: !header,
  });
  addChild(project, cell, node);
}

export function isEmptyGridSlot(project: Project, node: Entity): boolean {
  return (
    node instanceof TextNode &&
    node.gridPlaceholder &&
    !node.text &&
    !node.details.length &&
    !node.outlineMarked &&
    !node.spacedRepetitionMarked &&
    !node.hyperlink &&
    !node.italic &&
    !node.underline &&
    !node.strikethrough &&
    !node.fontWeight &&
    !node.fontFamily &&
    !node.fontScaleLevel &&
    !node.color.a &&
    node.borderStyle === "solid" &&
    node.sizeAdjust === "auto" &&
    !Object.keys(node.tableFields).length &&
    !project.stageManager.getIncidentAssociations(node.uuid).length
  );
}

function layoutGrid(project: Project, root: Section) {
  const { rows, columns } = root.headerGrid!;
  const cells = new Map<number, Section>();
  for (const child of root.children) {
    if (child instanceof Section && child.gridCell) {
      const { row, column } = child.gridCell;
      if (row < rows && column < columns) cells.set(row * columns + column, child);
    }
  }
  const widths = Array<number>(columns).fill(260);
  const heights = Array<number>(rows).fill(130);
  widths[0] = 180;
  heights[0] = 90;
  const contents: Rectangle[] = [];
  let changed = false;
  for (let index = 0; index < rows * columns; index++) {
    const row = Math.floor(index / columns);
    const column = index % columns;
    let cell = cells.get(index);
    if (!cell) {
      cell = new Section(project, {
        gridCell: { row, column },
        sizeAdjust: "manual",
        color: new Color(125, 135, 155, row === 0 || column === 0 ? 0.26 : 0.06),
      });
      cells.set(index, cell);
      addChild(project, root, cell);
      changed = true;
    }
    for (const node of [...cell.children]) {
      if (cell.children.length <= 1) break;
      if (!isEmptyGridSlot(project, node)) continue;
      cell.children.splice(cell.children.indexOf(node), 1);
      project.stageManager.delete(node);
      project.docCommandBus?.markStyleDirty(cell);
      changed = true;
    }
    if (!cell.children.length) {
      fillCell(project, cell);
      changed = true;
    }
    const bounds = Rectangle.getBoundingRectangle(cell.children.map((child) => child.collisionBox.getRectangle()));
    contents.push(bounds);
    widths[column] = Math.max(widths[column], bounds.width + padding * 2);
    heights[row] = Math.max(heights[row], bounds.height + padding * 2);
  }
  const origin = root.rectangle.location;
  let y = origin.y + (root.text ? 56 : 0);
  for (let row = 0; row < rows; row++) {
    let x = origin.x;
    for (let column = 0; column < columns; column++) {
      const index = row * columns + column;
      const cell = cells.get(index)!;
      const rect = new Rectangle(new Vector(x, y), new Vector(widths[column], heights[row]));
      const delta = rect.center.subtract(contents[index].center);
      if (delta.magnitude() > 0.001) {
        for (const child of cell.children) {
          if (child instanceof Section) child.move(delta, false);
          else child.moveTo(child.collisionBox.getRectangle().location.add(delta));
        }
      }
      if (!sameRect(cell.rectangle, rect)) cell.setGridBounds(rect);
      x += widths[column] + gap;
    }
    y += heights[row] + gap;
  }
  const width = widths.reduce((sum, value) => sum + value, 0) + (columns - 1) * gap;
  const bounds = new Rectangle(origin, new Vector(width, y - origin.y - gap));
  if (!sameRect(root.rectangle, bounds)) root.setGridBounds(bounds);
  return changed;
}

function sameRect(a: Rectangle, b: Rectangle) {
  return a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
}

// 在同一次历史提交中补格，撤销和重做只需回放保存的实体，无需再生成 UUID。
export function reconcileHeaderGrids(project: Project, roots: Section[]) {
  if (!roots.length) return;
  let changed = false;
  project.sectionMoveDepth++;
  try {
    for (const root of roots.sort((a, b) => b.sectionDepth - a.sectionDepth)) {
      if (!root.isCollapsed && !root.isHiddenBySectionCollapse) changed = layoutGrid(project, root) || changed;
    }
  } finally {
    project.sectionMoveDepth--;
  }
  if (changed) project.stageManager.updateReferences();
}
