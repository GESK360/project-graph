import { randomUUID } from "node:crypto";
import { FluxGraphMcpError } from "./ownership-bridge.mjs";
import { withExclusiveWriteDb } from "./sqlite-table-tools.mjs";

function safeJsonParse(raw, fallback) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function syncEntityRtree(db, uuid, x, y, w, h) {
  const rtreeRow = db.prepare("SELECT rtree_id FROM entity_rtree_map WHERE uuid = ?").get(uuid);
  if (rtreeRow?.rtree_id !== undefined) {
    db.prepare("DELETE FROM entities_rtree WHERE id = ?").run(Number(rtreeRow.rtree_id));
    db.prepare("INSERT INTO entities_rtree(id, min_x, max_x, min_y, max_y) VALUES (?, ?, ?, ?, ?)").run(
      Number(rtreeRow.rtree_id),
      x,
      x + Math.max(0, w),
      y,
      y + Math.max(0, h),
    );
  }
}

export async function canvasEditSection(args = {}) {
  const { projectPath, sectionUuid, title, childUuids, bounds } = args;
  if (!sectionUuid || typeof sectionUuid !== "string") {
    throw new FluxGraphMcpError("INVALID_INPUT", "sectionUuid is required.");
  }

  return await withExclusiveWriteDb(projectPath, (db) => {
    const sec = db
      .prepare("SELECT uuid, kind, text, details_plain, x, y, w, h, props_json, updated_at FROM entities WHERE uuid = ?")
      .get(sectionUuid);
    if (!sec || sec.kind !== "section") {
      throw new FluxGraphMcpError("SECTION_NOT_FOUND", `Section not found: ${sectionUuid}`);
    }

    const now = Date.now();
    const nextText = title !== undefined ? String(title) : String(sec.text ?? "");
    const props = safeJsonParse(sec.props_json, {});
    if (Array.isArray(childUuids)) {
      props.childOrder = childUuids;
      const updateChildParent = db.prepare("UPDATE entities SET parent_section_uuid = ? WHERE uuid = ?");
      for (const cid of childUuids) {
        updateChildParent.run(sec.uuid, cid);
      }
    }

    const nextX = bounds?.x !== undefined ? Number(bounds.x) : Number(sec.x);
    const nextY = bounds?.y !== undefined ? Number(bounds.y) : Number(sec.y);
    const nextW = bounds?.w !== undefined ? Number(bounds.w) : Number(sec.w);
    const nextH = bounds?.h !== undefined ? Number(bounds.h) : Number(sec.h);

    db.prepare(
      "UPDATE entities SET text = ?, x = ?, y = ?, w = ?, h = ?, props_json = ?, updated_at = ? WHERE uuid = ?",
    ).run(nextText, nextX, nextY, nextW, nextH, JSON.stringify(props), title !== undefined ? now : Number(sec.updated_at ?? now), sec.uuid);

    syncEntityRtree(db, sec.uuid, nextX, nextY, nextW, nextH);
    if (title !== undefined) {
      db.prepare("DELETE FROM entities_fts WHERE uuid = ?").run(sec.uuid);
      db.prepare("INSERT INTO entities_fts(uuid, text, details_plain) VALUES (?, ?, ?)").run(
        sec.uuid,
        nextText,
        String(sec.details_plain ?? ""),
      );
    }

    return {
      sectionUuid: sec.uuid,
      title: nextText,
      bounds: { x: nextX, y: nextY, w: nextW, h: nextH },
      childCount: Array.isArray(props.childOrder) ? props.childOrder.length : 0,
    };
  });
}

export async function canvasArrangeEntities(args = {}) {
  const { projectPath, positions } = args;
  if (!Array.isArray(positions) || positions.length === 0) {
    throw new FluxGraphMcpError("INVALID_INPUT", "positions must be a non-empty array.");
  }

  return await withExclusiveWriteDb(projectPath, (db) => {
    const getEnt = db.prepare("SELECT uuid, kind, x, y, w, h, props_json FROM entities WHERE uuid = ?");
    const updateEnt = db.prepare("UPDATE entities SET x = ?, y = ?, w = ?, h = ? WHERE uuid = ?");
    const updateEntWithProps = db.prepare("UPDATE entities SET x = ?, y = ?, w = ?, h = ?, props_json = ? WHERE uuid = ?");
    const updated = [];

    for (const item of positions) {
      if (!item || typeof item.uuid !== "string") {
        throw new FluxGraphMcpError("INVALID_INPUT", "Each position item requires uuid.");
      }
      const ent = getEnt.get(item.uuid);
      if (!ent) {
        throw new FluxGraphMcpError("ENTITY_NOT_FOUND", `Entity not found: ${item.uuid}`);
      }
      const nextX = item.x !== undefined ? Number(item.x) : Number(ent.x);
      const nextY = item.y !== undefined ? Number(item.y) : Number(ent.y);
      const nextW = item.w !== undefined ? Number(item.w) : Number(ent.w);
      const nextH = item.h !== undefined ? Number(item.h) : Number(ent.h);
      if (ent.kind === "pen_stroke") {
        const dx = nextX - Number(ent.x);
        const dy = nextY - Number(ent.y);
        const props = safeJsonParse(ent.props_json, {});
        if ((dx !== 0 || dy !== 0) && Array.isArray(props.segments)) {
          props.segments = props.segments.map((seg) =>
            seg && typeof seg === "object"
              ? { ...seg, x: Number(seg.x ?? 0) + dx, y: Number(seg.y ?? 0) + dy }
              : seg,
          );
        }
        updateEntWithProps.run(nextX, nextY, nextW, nextH, JSON.stringify(props), ent.uuid);
      } else {
        updateEnt.run(nextX, nextY, nextW, nextH, ent.uuid);
      }
      syncEntityRtree(db, ent.uuid, nextX, nextY, nextW, nextH);
      updated.push({ uuid: ent.uuid, x: nextX, y: nextY, w: nextW, h: nextH });
    }

    return { updatedCount: updated.length, updated };
  });
}

export async function canvasManageEdges(args = {}) {
  const { projectPath, deleteEdgeUuids = [], createEdges = [] } = args;
  if ((!Array.isArray(deleteEdgeUuids) || deleteEdgeUuids.length === 0) && (!Array.isArray(createEdges) || createEdges.length === 0)) {
    throw new FluxGraphMcpError("INVALID_INPUT", "Provide deleteEdgeUuids and/or createEdges.");
  }

  return await withExclusiveWriteDb(projectPath, (db) => {
    let deletedCount = 0;
    const delStmt = db.prepare("DELETE FROM edges WHERE uuid = ?");
    for (const edgeUuid of deleteEdgeUuids) {
      const info = delStmt.run(String(edgeUuid));
      deletedCount += Number(info?.changes ?? 0);
    }

    const maxSortRow = db.prepare("SELECT COALESCE(MAX(sort_order), -1) AS max_sort FROM edges").get();
    let nextSort = Number(maxSortRow?.max_sort ?? -1) + 1;

    const checkEntity = db.prepare("SELECT uuid FROM entities WHERE uuid = ?");
    const insertEdge = db.prepare(
      "INSERT INTO edges(uuid, kind, source_uuid, target_uuid, text, props_json, sort_order) VALUES (?, 'line', ?, ?, ?, ?, ?)",
    );

    const created = [];
    for (const edge of createEdges) {
      if (!edge?.sourceUuid || !edge?.targetUuid) {
        throw new FluxGraphMcpError("INVALID_INPUT", "Each edge requires sourceUuid and targetUuid.");
      }
      if (!checkEntity.get(edge.sourceUuid) || !checkEntity.get(edge.targetUuid)) {
        throw new FluxGraphMcpError("ENTITY_NOT_FOUND", `Edge endpoint missing: ${edge.sourceUuid} -> ${edge.targetUuid}`);
      }
      const edgeUuid = randomUUID();
      const props = {
        color: [0, 0, 0, 0],
        lineType: "solid",
        arrowType: "default",
        isBranchCollapsed: false,
        sourceRectangleRate: Array.isArray(edge.sourceRate) ? edge.sourceRate : [0.99, 0.5],
        targetRectangleRate: Array.isArray(edge.targetRate) ? edge.targetRate : [0.01, 0.5],
      };
      insertEdge.run(edgeUuid, edge.sourceUuid, edge.targetUuid, String(edge.text ?? ""), JSON.stringify(props), nextSort++);
      created.push({ uuid: edgeUuid, sourceUuid: edge.sourceUuid, targetUuid: edge.targetUuid });
    }

    return { deletedCount, createdCount: created.length, created };
  });
}
