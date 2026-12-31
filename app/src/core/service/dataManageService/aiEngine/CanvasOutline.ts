import type { Project } from "@/core/Project";

interface Item {
  uuid: string;
  ref: string;
  type: string;
  text?: string;
  detailsPlain?: string;
  parentRef?: string;
  sourceRef?: string;
  targetRef?: string;
  imageState?: string;
  url?: string;
}

interface Page {
  objects: Item[];
  total: number;
  nextOffset: number | null;
  penStrokeSummary?: { count: number };
}

// Keep the original reference registry and order. Only the projection sent to
// the model changes. Budgets are measured on serialized records, not estimates
// of provider-specific tokens.
export async function canvasOutline(
  project: Project,
  offset: number,
  read: (name: string, args: { offset: number; limit: number }) => Promise<unknown>,
) {
  const revision = project.stageRevision;
  const cells = new Map<string, number[]>();
  const tables = project.stageManager.getHeaderTables();
  for (const [index, table] of tables.entries()) {
    for (const cell of table.grid.members) {
      cells.set(cell.uuid, [index + 1, cell.row, cell.column, ...(cell.part ? [cell.part] : [])]);
    }
  }
  let clipped = false;
  const clip = (text = "", max = 480) => {
    if (text.length <= max) return text;
    clipped = true;
    return text.slice(0, max) + "…";
  };
  const nodes: unknown[][] = [];
  const links: unknown[][] = [];
  let remaining = 12000;
  let cursor = offset;
  let page: Page;
  do {
    page = (await read("get_all_nodes", { offset: cursor, limit: 200 })) as Page;
    if (revision !== project.stageRevision) throw new Error("读取期间内容已更新，请重新获取画布提纲。");
    for (const item of page.objects) {
      const link = item.sourceRef && item.targetRef;
      const previous: boolean = clipped;
      const text = clip(item.text);
      const cell = cells.get(item.uuid);
      const info = {
        ...(item.type !== "TextNode" && { type: item.type }),
        ...(item.parentRef && { group: item.parentRef }),
        ...(cell && { cell }),
        ...(item.detailsPlain && { note: clip(item.detailsPlain, 300) }),
        ...(item.url && { url: clip(item.url, 160) }),
        ...(item.imageState && { image: item.imageState }),
      };
      const line = link
        ? [item.sourceRef!, item.targetRef!, ...(text ? [text] : [])]
        : [item.ref, text, ...(Object.keys(info).length ? [info] : [])];
      remaining -= JSON.stringify(line).length + 1;
      if (remaining < 0 && cursor > offset) {
        clipped = previous;
        break;
      }
      if (link) links.push(line);
      else nodes.push(line);
      cursor++;
    }
    if (remaining < 0 || page.nextOffset === null || !page.objects.length) break;
  } while (cursor - offset < 400);

  const grids = [];
  let headerBudget = 2400;
  for (const [index, table] of tables.entries()) {
    if (headerBudget <= 0) {
      clipped = true;
      break;
    }
    const labels = (axis: { title: string }[]) => {
      const result = [];
      for (let i = 1; i < axis.length; i++) {
        if (headerBudget <= 0) {
          clipped = true;
          break;
        }
        const label = clip(axis[i].title, 64);
        headerBudget -= JSON.stringify(label).length + 1;
        result.push(label);
      }
      return result;
    };
    const grid = table.grid;
    const title = clip(grid.title, 100);
    headerBudget -= title.length + 64;
    grids.push({
      table: index + 1,
      title,
      size: [grid.rows.length - 1, grid.columns.length - 1],
      rows: labels(grid.rows),
      columns: labels(grid.columns),
    });
  }
  return {
    projectId: project.id,
    title: project.title,
    totalObjects: page.total,
    strokes: page.penStrokeSummary?.count ?? 0,
    offset,
    nextOffset: cursor < page.total && cursor > offset ? cursor : null,
    clipped,
    format:
      "nodes=[引用,文字,可选属性]，links=[起点,终点,可选标签]，cell=[表号,行,列,可选分格]，从1计行列。图片只列引用，非识图结果。",
    nodes,
    links,
    grids,
  };
}
