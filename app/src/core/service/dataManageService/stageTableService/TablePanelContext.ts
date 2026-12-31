import type { StageTableSelectionStore, TableSelectionState } from "@/components/stage-table-selection-store";
import type { StageTableDockScopeMode } from "@/state";
import type { TableDataSource } from "./TableDataSource";

type TablePanel = {
  mode: StageTableDockScopeMode | "fullscreen";
  source: TableDataSource | null;
  selection: StageTableSelectionStore;
  root: string | null;
};

// A dock belongs to its canvas. Fullscreen tabs own their data source independently.
const panels = new WeakMap<object, TablePanel>();

export function registerTablePanel(owner: object, panel: TablePanel) {
  panels.set(owner, panel);
  return () => {
    if (panels.get(owner) === panel) panels.delete(owner);
  };
}

// SQLite returns JSON with reordered object keys. Field and row arrays must still compare in order.
export function tableSignature(value: unknown) {
  return JSON.stringify(value, (_, item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(
      Object.keys(item)
        .sort()
        .map((key) => [key, item[key]]),
    );
  });
}

function queryState(source: TableDataSource) {
  const view = source.getActiveView();
  return tableSignature([
    source.getDocId?.(),
    source.getScope?.(),
    view.id,
    view.type,
    source.getFilters?.(),
    source.getFilterGroup?.(),
    source.getSort?.(),
    view.kanban?.groupByColumnId,
    view.gantt?.groupByColumnId,
  ]);
}

export function captureTablePanel(
  owner: object,
  full?: TableDataSource,
  expectedMode: StageTableDockScopeMode = "current_doc",
  canvas?: TableDataSource,
) {
  const panel = panels.get(owner);
  const mode = full ? "fullscreen" : (panel?.mode ?? expectedMode);
  const source = full ?? (panel ? panel.source : mode === "current_doc" ? canvas : undefined);
  let signature = source && queryState(source);
  const selection = panel?.selection.getState();
  return {
    mode,
    source,
    selection,
    // Only advance after a synchronous native view change on this exact source.
    acceptViewChange: (changed: TableDataSource) => {
      if (changed === source) signature = queryState(changed);
    },
    valid: (root: string | undefined) => {
      const live = panels.get(owner);
      // A hidden dock can unmount on tab switch. Never adopt the replacement dock's query or selection.
      if (live && live !== panel) {
        if (panel || !source || !live.source || live.mode !== mode || queryState(live.source) !== signature)
          return false;
      }
      if (!source && (panel || mode !== "current_doc")) return false;
      if (mode !== "current_doc" && (!root || (panel?.root && panel.root !== root))) return false;
      if (source?.scopeKind && (source.scopeKind === "single_doc") !== (mode === "current_doc")) return false;
      return (!source || queryState(source) === signature) && panel?.selection.getState() === selection;
    },
  };
}

export function describeTableSelection(state: TableSelectionState | undefined, offset: number, limit: number) {
  if (!state) return { mode: "none" };
  const page = (values: Set<string>) => Array.from(values).slice(offset, offset + limit);
  const count = Math.max(state.rowIds.size, state.colIds.size, state.cells.size);
  return {
    mode: state.mode,
    counts: { rows: state.rowIds.size, columns: state.colIds.size, cells: state.cells.size },
    activeCell: state.activeCell,
    rowIds: page(state.rowIds),
    colIds: page(state.colIds),
    cells: page(state.cells).map((key) => {
      const [rowId, colId] = key.split("\0");
      return { rowId, colId };
    }),
    nextOffset: offset + limit < count ? offset + limit : null,
  };
}
