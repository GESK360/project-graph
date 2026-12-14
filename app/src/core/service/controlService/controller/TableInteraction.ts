import type { Project } from "@/core/Project";
import { Settings } from "@/core/service/Settings";
import {
  HeaderTableNode,
  tableAt,
  type TableAxis,
  type TableAddress,
} from "@/core/stage/stageObject/entity/HeaderTableNode";
import { selectListItem, type SelectionModifiers } from "@/utils/listSelection";
import { Vector } from "@graphif/data-structures";
import i18next from "i18next";

export function tableButtons(project: Project, table: HeaderTableNode) {
  return {
    column: project.renderer.transformWorld2View(table.rectangle.rightTop.add(new Vector(16, 13))),
    row: project.renderer.transformWorld2View(table.rectangle.leftBottom.add(new Vector(13, 16))),
  };
}

type Control = { table: HeaderTableNode; axis: TableAxis; index?: number; reorder?: boolean };
export type TableMenuTarget = { table: HeaderTableNode; cell: TableAddress; onMember: boolean };

export class TableInteraction {
  private press?: Control;
  private headerPress?: { origin: Vector; modified: boolean; dragging: boolean };
  private guide?: Vector;
  constructor(private project: Project) {}

  contextAt(view: Vector): TableMenuTarget | undefined {
    if (Settings.viewerMode) return;
    const point = this.project.renderer.transformView2World(view);
    const table = tableAt(this.project, point);
    const cell = table?.cellAt(point);
    if (!table || !cell || table.nearestLockedAncestorSection) return;
    const stage = this.project.stageManager;
    const hit = stage.findEntityByLocation(point);
    const onMember = !!hit && hit !== table;
    if (onMember && stage.tableFor(hit) !== table) return;
    if (cell.row && cell.column) {
      if (!onMember) stage.clearSelectAll();
      table.activeCell = cell;
    } else if (cell.row || cell.column) {
      const axis = cell.row ? "row" : "column";
      const index = cell[axis];
      if (table.selectedAxis !== axis || !table.headerSelection?.selected.has(index)) {
        stage.clearSelectAll();
        table.selectHeaders(axis, { selected: new Set([index]), anchor: index });
      }
    } else {
      stage.clearSelectAll();
      table.isSelected = true;
    }
    return { table, cell, onMember };
  }

  private hit(view: Vector): Control | undefined {
    if (Settings.viewerMode || Settings.mouseLeftMode !== "selectAndMove") return;
    const tables = this.project.stageManager.getHeaderTables?.();
    if (!tables?.length) return;
    for (const table of tables) {
      if (
        table.isHiddenBySectionCollapse ||
        table.nearestLockedAncestorSection ||
        this.project.stageManager.isHiddenByBranchCollapse(table) ||
        this.project.sectionMethods.isEntityHiddenByBigTitleSection(table)
      )
        continue;
      const buttons = tableButtons(this.project, table);
      const top = this.project.renderer.transformWorld2View(table.origin);
      const scale = this.project.camera.currentScale;
      for (const axis of ["column", "row"] as const) {
        if (buttons[axis].distance(view) <= 11 * scale) return { table, axis };
        const horizontal = axis === "column";
        const cross = horizontal ? view.y - top.y : view.x - top.x;
        const thickness = horizontal ? table.grid.rows[0].size : table.grid.columns[0].size;
        if (cross < 0 || cross > thickness * scale) continue;
        const offset = horizontal ? view.x - top.x : view.y - top.y;
        const edges = horizontal ? table.xs : table.ys;
        const index = edges.findIndex(
          (v, i) => i > 0 && Math.abs((v - edges[0]) * scale - offset) < Math.min(4, 8 * scale),
        );
        if (index > 0) return { table, axis, index: index - 1 };
      }
    }
    const point = this.project.renderer.transformView2World(view);
    const target = this.project.stageManager.findEntityByLocation(point);
    if (!(target instanceof HeaderTableNode) || target.nearestLockedAncestorSection) return;
    const cell = target.cellAt(point);
    if (cell && !!cell.row !== !!cell.column)
      return { table: target, axis: cell.row ? "row" : "column", index: cell.row || cell.column, reorder: true };
  }
  cursor(view: Vector) {
    const control = this.press ?? this.hit(view);
    if (!control) return;
    if (control.reorder) return this.press ? "grabbing" : "grab";
    return control.index === undefined ? "pointer" : control.axis === "column" ? "col-resize" : "row-resize";
  }
  down(view: Vector, modifiers: SelectionModifiers = {}) {
    this.press = this.hit(view);
    if (this.press?.reorder && this.press.index !== undefined) {
      const { table, axis, index } = this.press;
      const current = table.headerSelection?.axis === axis ? table.headerSelection : undefined;
      const modified = !!(modifiers.ctrlKey || modifiers.metaKey || modifiers.shiftKey);
      const order = [...(axis === "row" ? table.grid.rows : table.grid.columns).keys()].slice(1);
      const next =
        !modified && current?.selected.has(index) ? current : selectListItem(order, current, index, modifiers);
      this.project.stageManager.clearSelectAll();
      table.selectHeaders(axis, next);
      this.headerPress = { origin: view, modified, dragging: false };
    }
    if (this.press) return true;
    const world = this.project.renderer.transformView2World(view);
    for (const table of this.project.stageManager.getHeaderTables?.() ?? []) table.activeCell = table.cellAt(world);
    return false;
  }
  move(view: Vector) {
    if (!this.press) return false;
    if (this.headerPress) {
      if (!this.headerPress.dragging && this.headerPress.origin.distance(view) < 5) return true;
      this.headerPress.dragging = true;
    }
    this.guide = view;
    return true;
  }
  private gapAt(table: HeaderTableNode, axis: TableAxis, view: Vector) {
    const point = this.project.renderer.transformView2World(view);
    const rect = table.rectangle;
    if (!rect.expandFromCenter(6 / this.project.camera.currentScale).isPointIn(point)) return;
    const edges = axis === "column" ? table.xs : table.ys;
    const position = axis === "column" ? point.x : point.y;
    if (position < edges[1] - 6 / this.project.camera.currentScale) return;
    for (let i = 1; i < edges.length - 1; i++) {
      if (position < (edges[i] + edges[i + 1]) / 2) return i - 1;
    }
    return edges.length - 2;
  }
  cancel() {
    const active = !!this.press;
    this.press = undefined;
    this.headerPress = undefined;
    this.guide = undefined;
    return active;
  }
  up(view: Vector) {
    if (!this.press) return false;
    const { table, axis, index, reorder } = this.press;
    const header = this.headerPress;
    this.cancel();
    if (
      Settings.viewerMode ||
      table.nearestLockedAncestorSection ||
      this.project.stageManager.get(table.uuid) !== table
    )
      return true;
    if (index === undefined) {
      if (tableButtons(this.project, table)[axis].distance(view) <= 11 * this.project.camera.currentScale)
        table.extend(axis);
    } else if (reorder && header) {
      if (!header.dragging && header.origin.distance(view) < 5) {
        if (header.modified) return true;
        table.selectHeaders(axis, { selected: new Set([index]), anchor: index });
        return "title";
      }
      if (table.headerSelection?.selected.has(index)) {
        const gap = this.gapAt(table, axis, view);
        if (gap !== undefined) table.moveHeaders(axis, gap);
      }
    } else {
      const pt = this.project.renderer.transformView2World(view);
      table.resize(axis, index, axis === "column" ? pt.x - table.xs[index] : pt.y - table.ys[index]);
      this.project.historyManager.recordStep(i18next.t("ribbon:headerGrid"));
    }
    return true;
  }
  doubleClick(view: Vector) {
    if (
      Settings.viewerMode ||
      Settings.mouseLeftMode !== "selectAndMove" ||
      !this.project.stageManager.getHeaderTables?.().length
    )
      return false;
    const point = this.project.renderer.transformView2World(view);
    const table = this.project.stageManager.findEntityByLocation(point);
    if (!(table instanceof HeaderTableNode) || table.nearestLockedAncestorSection) return false;
    const cell = table.cellAt(point);
    if (cell) void table.editHeader(cell);
    return true;
  }
  renderGuide() {
    if (this.press?.index === undefined || !this.guide) return;
    const { table, axis, index } = this.press;
    const rect = this.project.renderer.transformWorld2View(table.rectangle);
    const col = axis === "column";
    let { x, y } = this.guide;
    const color = this.project.stageStyleManager.currentStyle.CollideBoxSelected;
    if (this.press.reorder) {
      const gap = this.gapAt(table, axis, this.guide);
      if (gap === undefined || !table.headerSelection?.selected.has(index)) return;
      const start = this.project.renderer.transformWorld2View(
        col ? new Vector(table.xs[gap + 1], table.origin.y) : new Vector(table.origin.x, table.ys[gap + 1]),
      );
      x = start.x;
      y = start.y;
      this.project.shapeRenderer.renderCircle(start, 3, color, color, 0);
    }
    this.project.curveRenderer.renderSolidLine(
      col ? new Vector(x, rect.top) : new Vector(rect.left, y),
      col ? new Vector(x, rect.bottom) : new Vector(rect.right, y),
      color,
      2,
    );
  }
}
