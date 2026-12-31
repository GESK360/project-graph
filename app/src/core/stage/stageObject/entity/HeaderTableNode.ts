import type { Project } from "@/core/Project";
import { Settings } from "@/core/service/Settings";
import { getTextSize } from "@/utils/font";
import { insertAtGap, type ListSelection } from "@/utils/listSelection";
import { Entity } from "@/core/stage/stageObject/abstract/StageEntity";
import { ConnectableAssociation } from "@/core/stage/stageObject/abstract/Association";
import { ConnectableEntity } from "@/core/stage/stageObject/abstract/ConnectableEntity";
import { CollisionBox } from "@/core/stage/stageObject/collisionBox/collisionBox";
import { Vector } from "@graphif/data-structures";
import { Rectangle, type Line } from "@graphif/shapes";
import { id, passExtraAtArg1, passObject, serializable } from "@graphif/serializer";
import i18next from "i18next";
import { toast } from "sonner";

export type TableAddress = { row: number; column: number; part?: number };
export type TableAxis = "row" | "column";
type Member = TableAddress & { uuid: string };
type AxisEntry = { title: string; size: number; minimum?: number };
type Split = { row: number; column: number; rows: number; columns: number };
type GridData = {
  title: string;
  rows: AxisEntry[];
  columns: AxisEntry[];
  members: Member[];
  borderStyle?: "solid" | "dashed" | "none";
  splits?: Split[];
};

function sameCell(a: TableAddress, b: TableAddress) {
  return a.row === b.row && a.column === b.column && (a.part ?? 0) === (b.part ?? 0);
}

function entry(axis: TableAxis, index: number): AxisEntry {
  return {
    title:
      index === 0
        ? ""
        : (i18next.t(axis === "row" ? "ribbon:rowLabel" : "ribbon:columnLabel", { index }) ?? String(index)),
    size: axis === "row" ? (index === 0 ? 64 : 130) : index === 0 ? 160 : 260,
  };
}

function readAxis(raw: unknown, axis: TableAxis, count: number) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 10001)
    return Array.from({ length: count }, (_, i) => entry(axis, i));
  return raw.map((e, i) =>
    Number.isFinite(e?.size) && e.size >= 40
      ? {
          title: typeof e.title === "string" ? e.title : entry(axis, i).title,
          size: e.size as number,
          ...(Number.isFinite(e.minimum) && e.minimum >= 40 && e.minimum <= e.size ? { minimum: e.minimum } : {}),
        }
      : entry(axis, i),
  );
}

function readGrid(data?: Partial<GridData>): GridData {
  const rows = readAxis(data?.rows, "row", 4);
  const columns = readAxis(data?.columns, "column", 3);
  if ((rows.length - 1) * (columns.length - 1) > 10000) return readGrid();
  const splits = new Map<string, Split>();
  if (Array.isArray(data?.splits)) {
    for (const s of data.splits) {
      if (
        !s ||
        !Number.isInteger(s.row) ||
        !Number.isInteger(s.column) ||
        s.row < 1 ||
        s.column < 1 ||
        s.row >= rows.length ||
        s.column >= columns.length ||
        ![1, 2].includes(s.rows) ||
        ![1, 2].includes(s.columns) ||
        s.rows * s.columns === 1
      )
        continue;
      splits.set(s.row + "/" + s.column, { row: s.row, column: s.column, rows: s.rows, columns: s.columns });
    }
  }
  const members = Array.isArray(data?.members)
    ? data.members
        .filter(
          (m) =>
            typeof m?.uuid === "string" &&
            Number.isInteger(m.row) &&
            Number.isInteger(m.column) &&
            m.row > 0 &&
            m.row < rows.length &&
            m.column > 0 &&
            m.column < columns.length,
        )
        .map((m) => {
          const split = splits.get(m.row + "/" + m.column);
          const part = m.part ?? 0;
          return {
            uuid: m.uuid,
            row: m.row,
            column: m.column,
            ...(split && Number.isInteger(part) && part > 0 && part < split.rows * split.columns ? { part } : {}),
          };
        })
    : [];
  return {
    title: typeof data?.title === "string" ? data.title : (i18next.t("ribbon:headerGrid") ?? ""),
    rows,
    columns,
    members,
    ...(splits.size ? { splits: [...splits.values()] } : {}),
    ...(data?.borderStyle === "dashed" || data?.borderStyle === "none" ? { borderStyle: data.borderStyle } : {}),
  };
}

function offsets(start: number, entries: AxisEntry[]) {
  const result = [start];
  for (const { size } of entries) result.push(result[result.length - 1] + size);
  return result;
}

@passExtraAtArg1
@passObject
export class HeaderTableNode extends ConnectableEntity {
  get geometryCenter() {
    return this.rectangle.center;
  }
  override get clipConnectionToBoundary() {
    return true;
  }
  get borderStyle() {
    return this.grid.borderStyle ?? "solid";
  }
  set borderStyle(style: NonNullable<GridData["borderStyle"]>) {
    this.grid.borderStyle = style;
  }
  override get receivesCollisionPush() {
    return false;
  }
  @id @serializable uuid: string;
  @serializable origin: Vector;
  @serializable grid: GridData;
  isHiddenBySectionCollapse = false;
  collisionBox = new CollisionBox([]);
  xs: number[] = [];
  ys: number[] = [];
  private cell?: TableAddress;
  headerSelection?: ListSelection<number> & { axis: TableAxis };
  get activeCell() {
    return this.cell;
  }
  set activeCell(value: TableAddress | undefined) {
    this.cell = value;
    this.headerSelection = undefined;
  }
  get selectedAxis() {
    return this.headerSelection?.selected.size ? this.headerSelection.axis : undefined;
  }
  selectHeaders(axis: TableAxis, selection: ListSelection<number>) {
    this.cell = undefined;
    this.headerSelection = { axis, ...selection };
  }
  get selectedHeaders(): TableAddress[] {
    if (!this.headerSelection) return [];
    const { axis, selected } = this.headerSelection;
    return Array.from(selected, (index) => (axis === "row" ? { row: index, column: 0 } : { row: 0, column: index }));
  }
  constructor(
    protected readonly project: Project,
    {
      uuid = crypto.randomUUID() as string,
      origin = Vector.getZero(),
      grid = undefined as Partial<GridData> | undefined,
      createdAt = undefined as number | undefined,
      updatedAt = undefined as number | undefined,
    } = {},
  ) {
    super();
    this.uuid = uuid;
    this.origin = origin;
    this.grid = readGrid(grid);
    this.restoreEntityTableMetadata({ createdAt, updatedAt });
    this.refreshBounds();
  }
  restore(origin: Vector, grid: Partial<GridData>) {
    this.origin = origin;
    this.grid = readGrid(grid);
    this.activeCell = undefined;
    this.refreshBounds();
  }
  get rectangle() {
    return new Rectangle(this.origin, new Vector(this.xs.at(-1)! - this.origin.x, this.ys.at(-1)! - this.origin.y));
  }
  private refreshBounds() {
    this.xs = offsets(this.origin.x, this.grid.columns);
    this.ys = offsets(this.origin.y, this.grid.rows);
    const rect = this.rectangle;
    // 只有标题和外框响应表格拖动，空白表体让画布原有的点选、框选和双击新建穿透。
    this.collisionBox = new CollisionBox([
      ...rect.getBoundingLines(),
      new Rectangle(this.origin, new Vector(rect.width, this.grid.rows[0].size)),
      new Rectangle(this.origin, new Vector(this.grid.columns[0].size, rect.height)),
    ]);
  }
  cellAt(point: Vector): TableAddress | undefined {
    if (!this.rectangle.isPointIn(point)) return;
    const column = this.xs.findIndex((x) => x > point.x) - 1;
    const row = this.ys.findIndex((y) => y > point.y) - 1;
    if (row < 0 || column < 0) return;
    const cell = { row, column };
    const split = this.splitAt(cell);
    if (!split) return cell;
    const x = Math.floor(((point.x - this.xs[column]) * split.columns) / this.grid.columns[column].size);
    const y = Math.floor(((point.y - this.ys[row]) * split.rows) / this.grid.rows[row].size);
    const part = x + y * split.columns;
    return part ? { ...cell, part } : cell;
  }
  splitAt({ row, column }: TableAddress) {
    return this.grid.splits?.find((s) => s.row === row && s.column === column);
  }
  membersAt(cell: TableAddress) {
    return this.grid.members
      .filter((m) => sameCell(m, cell))
      .map((m) => this.project.stageManager.get(m.uuid))
      .filter(
        (item): item is Entity =>
          item instanceof Entity && !(item instanceof HeaderTableNode) && !item.nearestLockedAncestorSection,
      );
  }
  moveBranchWithinCell(cell: TableAddress, roots: ConnectableEntity[], delta: Vector, skipDashed = true) {
    if (!roots.length) return false;
    const members = new Set(this.membersAt(cell));
    if (!roots.every((root) => members.has(root))) return false;

    // 连线可以跨格，拖动只沿当前格内的连线传递。
    const moving = new Set(roots);
    for (const node of moving) {
      for (const child of this.project.graphMethods.nodeChildrenArray(node, skipDashed)) {
        if (members.has(child)) moving.add(child);
      }
    }
    const box = Rectangle.getBoundingRectangle([...moving].map((node) => node.collisionBox.getRectangle()));
    const rect = this.bounds(cell);
    const offset = delta
      .limitX(rect.left + 10 - box.left, rect.right - 10 - box.right)
      .limitY(rect.top + 10 - box.top, rect.bottom - 10 - box.bottom);
    if (!offset.isZero()) {
      this.project.sectionMoveDepth++;
      try {
        for (const node of moving) this.project.entityMoveManager.moveEntityUtils(node, offset, false, false);
      } finally {
        this.project.sectionMoveDepth--;
      }
    }
    return true;
  }
  bounds(cell: TableAddress) {
    const { row, column, part = 0 } = cell;
    const split = this.splitAt(cell);
    const columns = split?.columns ?? 1;
    const width = this.grid.columns[column].size / columns;
    const height = this.grid.rows[row].size / (split?.rows ?? 1);
    return new Rectangle(
      new Vector(this.xs[column] + (part % columns) * width, this.ys[row] + Math.floor(part / columns) * height),
      new Vector(width, height),
    );
  }
  splitCell({ row, column }: TableAddress, rows: 1 | 2, columns: 1 | 2) {
    if (!row || !column) return;
    const splits = (this.grid.splits ?? []).filter((s) => s.row !== row || s.column !== column);
    if (rows * columns > 1) splits.push({ row, column, rows, columns });
    this.grid.splits = splits;
    for (const member of this.grid.members) {
      if (member.row !== row || member.column !== column) continue;
      const entity = this.project.stageManager.get(member.uuid);
      const center = entity instanceof Entity ? entity.collisionBox.getRectangle().center : undefined;
      const target = center && this.cellAt(center);
      if (target?.row === row && target.column === column && target.part) member.part = target.part;
      else delete member.part;
    }
    this.activeCell = { row, column };
    this.fitContents();
    this.project.docCommandBus?.markSemanticDirty(this);
    this.project.historyManager.recordStep(i18next.t(rows * columns > 1 ? "ribbon:cells.split" : "ribbon:cells.merge"));
  }
  *gridLines() {
    const rect = this.rectangle;
    for (const x of this.xs) yield [x, rect.top, x, rect.bottom];
    for (const y of this.ys) yield [rect.left, y, rect.right, y];
    for (const split of this.grid.splits ?? []) {
      const { row, column } = split;
      if (split.rows === 2) {
        const y = (this.ys[row] + this.ys[row + 1]) / 2;
        yield [this.xs[column], y, this.xs[column + 1], y];
      }
      if (split.columns === 2) {
        const x = (this.xs[column] + this.xs[column + 1]) / 2;
        yield [x, this.ys[row], x, this.ys[row + 1]];
      }
    }
  }
  axisBounds(axis: TableAxis, index: number) {
    const rect = this.rectangle;
    return axis === "row"
      ? new Rectangle(new Vector(rect.left, this.ys[index]), new Vector(rect.width, this.grid.rows[index].size))
      : new Rectangle(new Vector(this.xs[index], rect.top), new Vector(this.grid.columns[index].size, rect.height));
  }
  cutHeaders(line: Line) {
    const cells: TableAddress[] = [];
    if (this.bounds({ row: 0, column: 0 }).isCollideWithLine(line)) return [{ row: 0, column: 0 }];
    for (let row = 1; row < this.grid.rows.length; row++) {
      if (this.bounds({ row, column: 0 }).isCollideWithLine(line)) cells.push({ row, column: 0 });
    }
    for (let column = 1; column < this.grid.columns.length; column++) {
      if (this.bounds({ row: 0, column }).isCollideWithLine(line)) cells.push({ row: 0, column });
    }
    return cells;
  }
  private applyOrder(rows: number[], columns: number[]) {
    const rowMap = new Map(rows.map((value, index) => [value, index]));
    const columnMap = new Map(columns.map((value, index) => [value, index]));
    const { xs, ys } = this;
    this.grid.rows = rows.map((i) => this.grid.rows[i] ?? entry("row", this.grid.rows.length));
    this.grid.columns = columns.map((i) => this.grid.columns[i] ?? entry("column", this.grid.columns.length));
    if (this.grid.splits)
      this.grid.splits = this.grid.splits.flatMap((s) => {
        const row = rowMap.get(s.row),
          column = columnMap.get(s.column);
        return row && column ? [{ ...s, row, column }] : [];
      });
    this.refreshBounds();
    const removed: Entity[] = [];
    this.grid.members = this.grid.members.flatMap((m) => {
      const entity = this.project.stageManager.get(m.uuid);
      if (!(entity instanceof Entity) || entity instanceof HeaderTableNode) return [];
      const row = rowMap.get(m.row);
      const column = columnMap.get(m.column);
      if (row === undefined || column === undefined) {
        removed.push(entity);
        return [];
      }
      const delta = new Vector(this.xs[column] - xs[m.column], this.ys[row] - ys[m.row]);
      if (!delta.isZero()) entity.move(delta);
      return [{ ...m, row, column }];
    });
    this.activeCell = undefined;
    this.updateFatherSectionByMove();
    this.project.docCommandBus?.markSemanticDirty(this);
    return removed;
  }
  removeHeaders(cells: TableAddress[]) {
    const removedRows = new Set(cells.map((cell) => cell.row).filter(Boolean));
    const removedColumns = new Set(cells.map((cell) => cell.column).filter(Boolean));
    return this.applyOrder(
      [...this.grid.rows.keys()].filter((i) => !removedRows.has(i)),
      [...this.grid.columns.keys()].filter((i) => !removedColumns.has(i)),
    );
  }
  moveHeaders(axis: TableAxis, gap: number) {
    if (!this.headerSelection || this.headerSelection.axis !== axis) return;
    const { selected, anchor } = this.headerSelection;
    const rows = [...this.grid.rows.keys()],
      columns = [...this.grid.columns.keys()];
    const order = insertAtGap((axis === "row" ? rows : columns).slice(1), selected, gap);
    if (!order) return;
    const indices = [0, ...order];
    this.applyOrder(axis === "row" ? indices : rows, axis === "column" ? indices : columns);
    const moved = new Set<number>();
    indices.forEach((old, index) => {
      if (selected.has(old)) moved.add(index);
    });
    this.selectHeaders(axis, { selected: moved, anchor: anchor === undefined ? undefined : indices.indexOf(anchor) });
    this.project.historyManager.recordStep(i18next.t("ribbon:headerGrid"));
  }
  title({ row, column }: TableAddress) {
    return row ? this.grid.rows[row].title : column ? this.grid.columns[column].title : this.grid.title;
  }
  private titleMinimum(axis: TableAxis, index: number, editing?: { cell: TableAddress; text: string }) {
    const measure = (cell: TableAddress) => {
      const title = editing && sameCell(cell, editing.cell) ? editing.text : this.title(cell);
      const lines = title.split("\n");
      return axis === "row"
        ? lines.length * 30 + 14
        : lines.reduce((width, line) => Math.max(width, getTextSize(line, 24, "", "bold").x + 24), 0);
    };
    if (index) return measure(axis === "row" ? { row: index, column: 0 } : { row: 0, column: index });
    const other = axis === "row" ? this.grid.columns : this.grid.rows;
    return other.reduce(
      (min, _, i) => Math.max(min, measure(axis === "row" ? { row: 0, column: i } : { row: i, column: 0 })),
      0,
    );
  }
  fitHeader(cell: TableAddress, text = this.title(cell)) {
    for (const axis of ["row", "column"] as const) {
      const target = (axis === "row" ? this.grid.rows : this.grid.columns)[cell[axis]];
      this.resize(axis, cell[axis], target.minimum ?? target.size, true, { cell, text });
    }
  }
  setTitle(cell: TableAddress, value: string) {
    const { row, column } = cell;
    if ((row && column) || this.title(cell) === value) return;
    if (row) this.grid.rows[row].title = value;
    else if (column) this.grid.columns[column].title = value;
    else this.grid.title = value;
    this.fitHeader(cell);
    this.project.docCommandBus?.markSemanticDirty(this);
    this.project.historyManager.recordStep(i18next.t("ribbon:editText"));
  }
  async editHeader(cell: TableAddress) {
    if (cell.row && cell.column) return;
    const rect = this.project.renderer.transformWorld2View(this.bounds(cell));
    const scale = this.project.canvas.viewToClientScale();
    const column = this.grid.columns[cell.column];
    const row = this.grid.rows[cell.row];
    const pos = this.project.canvas.viewToClient(rect.location);
    const initial = this.title(cell);
    const value = await this.project.inputElement.textarea(
      initial,
      (text, input) => {
        if (this.grid.columns[cell.column] !== column || this.grid.rows[cell.row] !== row) return;
        this.fitHeader(cell, text);
        input.style.width = column.size * this.project.camera.currentScale * scale.x + "px";
        input.style.height = row.size * this.project.camera.currentScale * scale.y + "px";
      },
      {
        position: "fixed",
        left: pos.x + "px",
        top: pos.y + "px",
        resize: "none",
        whiteSpace: "pre",
        lineHeight: "1.25",
        width: rect.width * scale.x + "px",
        height: rect.height * scale.y + "px",
        textAlign: "center",
        fontWeight: "bold",
        boxSizing: "border-box",
        fontSize: Math.max(12, 24 * this.project.camera.currentScale * scale.x) + "px",
        background: "var(--background)",
        color: "var(--foreground)",
      },
      true,
      true,
      rect.width * scale.x,
    );
    if (
      this.project.stageManager.get(this.uuid) === this &&
      this.grid.rows[cell.row] === row &&
      this.grid.columns[cell.column] === column
    )
      this.setTitle(cell, value);
  }
  move(delta: Vector) {
    this.origin = this.origin.add(delta);
    this.refreshBounds();
    for (const { uuid } of this.grid.members) {
      if (this.parentSection && this.project.sectionMoveDepth > 0) break;
      const item = this.project.stageManager.get(uuid);
      if (
        item instanceof Entity &&
        !(item instanceof HeaderTableNode) &&
        !(this.isSelected && item.isSelected) &&
        !item.nearestLockedAncestorSection
      )
        item.move(delta);
    }
    this.updateFatherSectionByMove();
  }
  moveTo(location: Vector) {
    this.move(location.subtract(this.origin));
  }
  extend(axis: TableAxis, at?: number) {
    const rows = this.grid.rows.length - 1,
      columns = this.grid.columns.length - 1;
    if (Math.max(1, rows + Number(axis === "row")) * Math.max(1, columns + Number(axis === "column")) > 10000) {
      toast.warning(i18next.t("ribbon:gridLimit"));
      return;
    }
    const rowOrder = [...this.grid.rows.keys()],
      columnOrder = [...this.grid.columns.keys()];
    const order = axis === "row" ? rowOrder : columnOrder;
    order.splice(Math.max(1, at ?? order.length), 0, -1);
    this.applyOrder(rowOrder, columnOrder);
    this.project.historyManager.recordStep(i18next.t(axis === "row" ? "ribbon:addRow" : "ribbon:addColumn"));
  }
  resize(
    axis: TableAxis,
    index: number,
    requested: number,
    automatic = false,
    editing?: { cell: TableAddress; text: string },
  ) {
    const target = axis === "row" ? this.grid.rows[index] : this.grid.columns[index];
    if (!target || !Number.isFinite(requested)) return;
    let size = Math.max(axis === "row" ? 44 : 72, requested, this.titleMinimum(axis, index, editing));
    const fractions = new Map<string, number>();
    for (const member of this.grid.members) {
      if (member[axis] !== index) continue;
      const entity = this.project.stageManager.get(member.uuid);
      if (!(entity instanceof Entity)) continue;
      const box = entity.collisionBox.getRectangle();
      const bounds = this.bounds(member);
      const split = this.splitAt(member);
      const count = axis === "row" ? (split?.rows ?? 1) : (split?.columns ?? 1);
      const offset = axis === "row" ? bounds.top - this.ys[index] : bounds.left - this.xs[index];
      if (offset) fractions.set(member.uuid, offset / target.size);
      size = Math.max(size, ((axis === "row" ? box.bottom - bounds.top : box.right - bounds.left) + 10) * count);
    }
    const delta = size - target.size;
    if (!automatic) delete target.minimum;
    if (!delta) return;
    if (automatic) target.minimum ??= target.size;
    target.size = size;
    this.refreshBounds();
    for (const member of this.grid.members) {
      const shift = member[axis] > index ? delta : delta * (fractions.get(member.uuid) ?? 0);
      if (!shift) continue;
      const entity = this.project.stageManager.get(member.uuid);
      if (entity instanceof Entity && !(entity instanceof HeaderTableNode))
        entity.move(axis === "row" ? new Vector(0, shift) : new Vector(shift, 0));
    }
    this.project.docCommandBus?.markStyleDirty(this);
    this.updateFatherSectionByMove();
  }
  detach(uuid: string) {
    const i = this.grid.members.findIndex((m) => m.uuid === uuid);
    if (i < 0) return;
    this.grid.members.splice(i, 1);
    this.project.docCommandBus?.markStyleDirty(this);
  }
  inheritCell(source: Entity, child: Entity) {
    const cell = this.grid.members.find((m) => m.uuid === source.uuid);
    if (!cell || child.parentSection !== this.parentSection || child instanceof HeaderTableNode) return;
    const previous = this.project.stageManager.tableFor(child);
    if (previous && previous !== this) return;
    this.detach(child.uuid);
    this.grid.members.push({ ...cell, uuid: child.uuid });
    this.project.docCommandBus?.markStyleDirty(this);
  }

  private contentGroups(only?: TableAddress) {
    const groups = new Map<string, { cell: TableAddress; items: Entity[] }>();
    for (const member of this.grid.members) {
      const { row, column } = member;
      if (only && !sameCell(only, member)) continue;
      const item = this.project.stageManager.get(member.uuid);
      if (!(item instanceof Entity) || item instanceof HeaderTableNode || item.isHiddenBySectionCollapse) continue;
      const key = row + "/" + column + "/" + (member.part ?? 0);
      const group = groups.get(key) ?? { cell: member, items: [] as Entity[] };
      group.items.push(item);
      groups.set(key, group);
    }
    return groups.values();
  }

  private connectedBlocks(items: Entity[]) {
    const members = new Set(items);
    const visited = new Set<Entity>();
    const edges = new Set<ConnectableAssociation>();
    const blocks: { nodes: Entity[]; box: Rectangle }[] = [];
    for (const start of items) {
      if (visited.has(start)) continue;
      const nodes = [start];
      visited.add(start);
      // Follow links in both directions, including shared children and cycles.
      for (const node of nodes) {
        for (const edge of this.project.stageManager.getIncidentAssociations(node.uuid)) {
          if (!(edge instanceof ConnectableAssociation) || edges.has(edge)) continue;
          edges.add(edge);
          for (const endpoint of edge.associationList) {
            if (!members.has(endpoint)) return;
            if (visited.has(endpoint)) continue;
            nodes.push(endpoint);
            visited.add(endpoint);
          }
        }
      }
      const box = Rectangle.getBoundingRectangle(nodes.map((node) => node.collisionBox.getRectangle()));
      blocks.push({ nodes, box });
    }
    return blocks.sort((a, b) => a.box.top - b.box.top || a.box.left - b.box.left);
  }

  compact() {
    if (Settings.viewerMode || this.nearestLockedAncestorSection || this.isHiddenBySectionCollapse) return;
    const gap = 10;
    const widths = this.grid.columns.map((_, i) => Math.max(72, this.titleMinimum("column", i)));
    const heights = this.grid.rows.map((_, i) => Math.max(44, this.titleMinimum("row", i)));
    const placements: { cell: TableAddress; nodes: Entity[]; origin: Vector; offset: Vector }[] = [];
    let fixedColumn = -1,
      fixedRow = -1;
    for (const { cell, items } of this.contentGroups()) {
      if (items.some((item) => item.nearestLockedAncestorSection)) return;
      const blocks = this.connectedBlocks(items);
      // A link leaving this cell cannot move rigidly with it. Keep both the cell
      // and its preceding grid lines in place so neither endpoint drifts.
      if (!blocks) {
        fixedColumn = Math.max(fixedColumn, cell.column);
        fixedRow = Math.max(fixedRow, cell.row);
        continue;
      }
      const split = this.splitAt(cell);
      const rect = this.bounds(cell);
      const first = placements.length;
      let x = gap,
        y = gap,
        lineHeight = 0,
        width = 0;
      for (const { nodes, box } of blocks) {
        if (x > gap && x + box.width + gap > rect.width + 1e-6) {
          x = gap;
          y += lineHeight + gap;
          lineHeight = 0;
        }
        placements.push({ cell, nodes, origin: box.location, offset: new Vector(x, y) });
        x += box.width + gap;
        width = Math.max(width, x);
        lineHeight = Math.max(lineHeight, box.height);
      }
      let height = y + lineHeight + gap;
      // Interleaved branches may fit together even though their bounding boxes do not.
      if (height > rect.height + 1e-6) {
        placements.length = first;
        const box = Rectangle.getBoundingRectangle(blocks.map((block) => block.box));
        placements.push({ cell, nodes: items, origin: box.location, offset: Vector.same(gap) });
        width = box.width + 2 * gap;
        height = box.height + 2 * gap;
      }
      widths[cell.column] = Math.max(widths[cell.column], width * (split?.columns ?? 1));
      heights[cell.row] = Math.max(heights[cell.row], height * (split?.rows ?? 1));
    }
    for (const [entries, sizes, fixed] of [
      [this.grid.columns, widths, fixedColumn],
      [this.grid.rows, heights, fixedRow],
    ] as const) {
      entries.forEach((entry, i) => {
        if (i <= fixed) return;
        entry.size = sizes[i];
        delete entry.minimum;
      });
    }
    this.refreshBounds();
    const moved = new Map<Entity, Vector>();
    this.project.sectionMoveDepth++;
    try {
      for (const { cell, nodes, origin, offset } of placements) {
        const delta = this.bounds(cell).location.add(offset).subtract(origin);
        if (delta.isZero()) continue;
        for (const node of nodes) {
          node.move(delta);
          moved.set(node, delta);
        }
      }
      for (const edge of this.project.stageManager.getCrEdges()) {
        const delta = moved.get(edge.source);
        if (!delta || moved.get(edge.target) !== delta) continue;
        const points = edge.getControlPoints();
        for (let i = 2; i < points.length - 2; i++) points[i] = points[i].add(delta);
        edge.autoUpdateControlPoints();
        this.project.docCommandBus?.markEdgeStyleDirty(edge);
        this.project.stageManager.updateSpatialIndex(edge);
      }
    } finally {
      this.project.sectionMoveDepth--;
    }
    this.project.docCommandBus?.markStyleDirty(this);
    this.updateFatherSectionByMove();
    this.project.historyManager.recordStep(i18next.t("ribbon:cells.compact"));
  }

  fitContents(only?: TableAddress) {
    for (const { cell, items } of this.contentGroups(only)) {
      const bounds = Rectangle.getBoundingRectangle(items.map((item) => item.collisionBox.getRectangle()));
      const rect = this.bounds(cell);
      const dx = Math.max(0, rect.left + 10 - bounds.left);
      const dy = Math.max(0, rect.top + 10 - bounds.top);
      // 布局会向左或向上展开。整组平移，避免逐个限制坐标导致树的间距被压扁。
      if (dx > 1e-6 || dy > 1e-6) {
        const delta = new Vector(dx, dy);
        for (const item of items) item.move(delta);
      }
      const width = bounds.right + dx + 10 - rect.left;
      const height = bounds.bottom + dy + 10 - rect.top;
      const split = this.splitAt(cell);
      if (width > rect.width + 1e-6) this.resize("column", cell.column, width * (split?.columns ?? 1), true);
      if (height > rect.height + 1e-6) this.resize("row", cell.row, height * (split?.rows ?? 1), true);
    }
  }
  settle(entity: Entity, mode: "drag" | "edit" | "drop", previous?: Vector) {
    const cell = this.grid.members.find((m) => m.uuid === entity.uuid);
    if (!cell) return;
    const rect = this.bounds(cell);
    const box = entity.collisionBox.getRectangle();
    const minX = rect.left + 10,
      minY = rect.top + 10;
    const pos = new Vector(
      Math.max(minX, mode === "drag" ? Math.min(box.left, rect.right - 10 - box.width) : box.left),
      Math.max(minY, mode === "drag" ? Math.min(box.top, rect.bottom - 10 - box.height) : box.top),
    );
    if (mode !== "edit" && !pos.equals(box.location)) entity.moveTo(pos);
    if (!Settings.persistentDragToConnectMindMap && !Settings.persistentDragToConnectMindMapAligned) {
      const fixed = [entity.collisionBox.getRectangle()];
      const others = this.grid.members
        .filter((m) => sameCell(m, cell) && m.uuid !== entity.uuid)
        .map((m) => this.project.stageManager.get(m.uuid))
        .filter(
          (item): item is Entity =>
            item instanceof Entity && !(item instanceof HeaderTableNode) && !item.isHiddenBySectionCollapse,
        );
      const placements = new Map<Entity, Vector>();
      for (const other of others) {
        const b = other.collisionBox.getRectangle();
        const blocked = (p: Vector) =>
          fixed.some(
            (f) => p.x < f.right + 6 && p.x + b.width + 6 > f.left && p.y < f.bottom + 6 && p.y + b.height + 6 > f.top,
          );
        if (blocked(b.location) && !other.nearestLockedAncestorSection) {
          const candidates = fixed.flatMap((f) => [
            new Vector(f.right + 6, b.top),
            new Vector(f.left - b.width - 6, b.top),
            new Vector(b.left, f.bottom + 6),
            new Vector(b.left, f.top - b.height - 6),
          ]);
          const cost = (p: Vector) =>
            p.distance(b.location) +
            2 * Math.max(0, p.x + b.width + 10 - rect.right, p.y + b.height + 10 - rect.bottom);
          const next = candidates
            .filter((p) => p.x >= minX && p.y >= minY)
            .filter((p) => mode !== "drag" || (p.x + b.width <= rect.right - 10 && p.y + b.height <= rect.bottom - 10))
            .sort((a, b) => cost(a) - cost(b))
            .find((p) => !blocked(p));
          if (next) {
            placements.set(other, next);
            fixed.push(new Rectangle(next, b.size));
            continue;
          }
          if (mode === "drag" && previous) {
            entity.moveTo(previous);
            return cell;
          }
        }
        fixed.push(b);
      }
      for (const [other, next] of placements) other.moveTo(next);
    }
    if (mode !== "drag") this.fitContents(cell);
    if (mode === "edit") {
      const row = this.grid.rows[cell.row],
        column = this.grid.columns[cell.column];
      if (row.minimum !== undefined) this.resize("row", cell.row, row.minimum, true);
      if (column.minimum !== undefined) this.resize("column", cell.column, column.minimum, true);
    }
    return cell;
  }
  place(entity: Entity, cell: TableAddress) {
    if (!cell.row || !cell.column || entity instanceof HeaderTableNode || entity.nearestLockedAncestorSection) return;
    const box = entity.collisionBox.getRectangle();
    const rect = this.bounds(cell);
    const split = this.splitAt(cell);
    if (box.width + 20 > rect.width) this.resize("column", cell.column, (box.width + 20) * (split?.columns ?? 1), true);
    if (box.height + 20 > rect.height) this.resize("row", cell.row, (box.height + 20) * (split?.rows ?? 1), true);
    const bounds = this.bounds(cell);
    const location = new Vector(
      Math.max(bounds.left + 10, Math.min(box.left, bounds.right - box.width - 10)),
      Math.max(bounds.top + 10, Math.min(box.top, bounds.bottom - box.height - 10)),
    );
    if (!box.location.equals(location)) entity.moveTo(location);
    this.detach(entity.uuid);
    this.grid.members.push({ ...cell, uuid: entity.uuid });
    this.activeCell = { ...cell };
    this.settle(entity, "drop");
    this.project.docCommandBus?.markStyleDirty(this);
  }
}

export function insertHeaderTable(project: Project) {
  const node = new HeaderTableNode(project, { origin: project.camera.location.subtract(new Vector(340, 227)) });
  project.stageManager.clearSelectAll();
  project.stageManager.add(node);
  node.isSelected = true;
  project.historyManager.recordStep(i18next.t("ribbon:headerGrid"));
  return node;
}

export function tableAt(project: Project, point: Vector) {
  return project.stageManager
    .getHeaderTables?.()
    .findLast(
      (t) =>
        !t.isHiddenBySectionCollapse &&
        !project.stageManager.isHiddenByBranchCollapse(t) &&
        !project.sectionMethods.isEntityHiddenByBigTitleSection?.(t) &&
        !!t.cellAt(point),
    );
}

export function constrainTableDrag(project: Project, entities: Entity[], origins: Map<Entity, Vector>) {
  const tables = project.stageManager.getHeaderTables?.();
  if (!tables?.length || Settings.persistentDragToConnectMindMap || Settings.persistentDragToConnectMindMapAligned)
    return false;
  let withinTableCell = entities.length > 0;
  let dragTable: HeaderTableNode | undefined;
  let dragCell: TableAddress | undefined;
  for (const entity of entities) {
    if (entity instanceof HeaderTableNode || entity.nearestLockedAncestorSection) {
      withinTableCell = false;
      continue;
    }
    const owner = project.stageManager.tableFor(entity);
    if (owner) {
      if (!entities.includes(owner)) {
        const cell = owner.settle(entity, "drag", origins.get(entity));
        dragTable ??= owner;
        dragCell ??= cell;
        if (owner !== dragTable || !cell || !dragCell || !sameCell(cell, dragCell)) withinTableCell = false;
        origins.set(entity, entity.collisionBox.getRectangle().location.clone());
      }
      continue;
    }
    withinTableCell = false;
    for (const table of tables) {
      if (
        entities.includes(table) ||
        table.isHiddenBySectionCollapse ||
        project.stageManager.isHiddenByBranchCollapse(table) ||
        project.sectionMethods.isEntityHiddenByBigTitleSection?.(table)
      )
        continue;
      let parent = table.parentSection;
      while (parent && parent !== entity) parent = parent.parentSection;
      if (parent) continue;
      const rect = table.rectangle;
      const box = entity.collisionBox.getRectangle();
      if (!box.isCollideWith(rect)) continue;
      const start = origins.get(entity) ?? box.location;
      const options = [
        { position: new Vector(rect.left - box.width - 1, box.top), before: start.x + box.width <= rect.left },
        { position: new Vector(rect.right + 1, box.top), before: start.x >= rect.right },
        { position: new Vector(box.left, rect.top - box.height - 1), before: start.y + box.height <= rect.top },
        { position: new Vector(box.left, rect.bottom + 1), before: start.y >= rect.bottom },
      ];
      options.sort(
        (a, b) =>
          Number(b.before) - Number(a.before) || a.position.distance(box.location) - b.position.distance(box.location),
      );
      entity.moveTo(options[0].position);
    }
  }
  return withinTableCell;
}

export function dropTableBranch(project: Project, point: Vector, branch: Entity[]) {
  const tables = project.stageManager.getHeaderTables?.();
  if (!tables?.length) return;
  const table = tableAt(project, point);
  const cell = table?.cellAt(point);
  const items = branch.filter((item) => !item.parentSection || !branch.includes(item.parentSection));
  for (const item of items) for (const t of tables) t.detach(item.uuid);
  if (!table || !cell?.row || !cell.column || !items.length || items.some((item) => item instanceof HeaderTableNode))
    return;
  for (const item of items) {
    table.grid.members.push({ uuid: item.uuid, ...cell });
  }
  table.fitContents(cell);
  table.activeCell = cell;
  project.docCommandBus?.markStyleDirty(table);
}

export function dropTableNodes(project: Project, point: Vector, entities: Entity[], restore?: Map<Entity, Vector>) {
  const tables = project.stageManager.getHeaderTables?.();
  if (!tables?.length || entities.some((entity) => entity instanceof HeaderTableNode)) return false;
  const table = tableAt(project, point);
  const cell = table?.cellAt(point);
  for (let parent = table?.parentSection; parent; parent = parent.parentSection)
    if (entities.includes(parent)) return false;
  if (table && cell && (!cell.row || !cell.column || table.nearestLockedAncestorSection)) {
    for (const entity of entities) {
      const original = restore?.get(entity);
      if (original) entity.moveTo(original);
    }
    return true;
  }
  let detached = false;
  for (const entity of entities) {
    if (entity.nearestLockedAncestorSection || (entity.parentSection && entities.includes(entity.parentSection)))
      continue;
    for (const t of tables) t.detach(entity.uuid);
    if (table && cell) {
      if (entity.parentSection && entity.parentSection !== table.parentSection)
        detached = project.sectionInOutManager.entityDropParent(entity) || detached;
      if (table.parentSection && !entity.parentSection)
        project.sectionInOutManager.goInSection([entity], table.parentSection);
      table.place(entity, cell);
    }
  }
  if (detached) project.stageManager.updateReferences();
  return !!table;
}

export function projectIntoTable(project: Project, point: Vector, entities: Entity[]) {
  const table = tableAt(project, point);
  if (!table || !entities.length || entities.includes(table)) return false;
  const cell = table.cellAt(point);
  if (
    !cell?.column ||
    !cell.row ||
    table.nearestLockedAncestorSection ||
    entities.some((n) => !!n.nearestLockedAncestorSection)
  )
    return true;
  for (let parent = table.parentSection; parent; parent = parent.parentSection)
    if (entities.includes(parent)) return true;
  const bounds = Rectangle.getBoundingRectangle(entities.map((n) => n.collisionBox.getRectangle()));
  const delta = point.subtract(bounds.center);
  for (const item of entities) item.move(delta);
  dropTableNodes(project, point, entities);
  project.stageManager.updateReferences();
  project.historyManager.recordStep();
  return true;
}
