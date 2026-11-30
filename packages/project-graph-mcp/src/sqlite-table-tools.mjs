import { openSync, readSync, closeSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { FluxGraphMcpError, canonicalizePrgPath, tryHoldProject } from "./ownership-bridge.mjs";

const SQLITE_MAGIC = Buffer.from("SQLite format 3\0", "ascii");
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

const SELECT_OPTION_COLORS = ["gray", "purple", "blue", "green", "amber", "rose", "cyan", "orange"];
const FORBIDDEN_COLUMN_ID_RE = /^(?:_|\$|\$u|__.*)$/;

export function detectPrgFormat(filePath) {
  const fd = openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(16);
    const bytesRead = readSync(fd, buf, 0, 16, 0);
    if (bytesRead >= 16 && buf.subarray(0, 16).equals(SQLITE_MAGIC)) return "v3_sqlite";
    if (bytesRead >= 4 && buf.subarray(0, 4).equals(ZIP_MAGIC)) return "v2_zip";
    return "unknown";
  } finally {
    closeSync(fd);
  }
}

function safeJsonParse(raw, fallback) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function computeCanonicalKey(col) {
  if (col.protectedRole) return `role:sr:${col.protectedRole}`;
  if (col.canonicalKey && col.canonicalKey.startsWith("ws:")) return col.canonicalKey;
  return `auto:${col.type}:${String(col.name || "").trim().toLowerCase()}`;
}

function pickNextOptionColor(existingOptions = []) {
  const counts = new Map(SELECT_OPTION_COLORS.map((c) => [c, 0]));
  for (const opt of existingOptions) {
    if (counts.has(opt.color)) counts.set(opt.color, counts.get(opt.color) + 1);
  }
  let best = SELECT_OPTION_COLORS[0];
  let bestCount = Number.POSITIVE_INFINITY;
  for (const c of SELECT_OPTION_COLORS) {
    if (counts.get(c) < bestCount) {
      best = c;
      bestCount = counts.get(c);
    }
  }
  return best;
}

function getRowPrimaryTextFromDbRow(row) {
  const props = safeJsonParse(row.props_json, {});
  if (row.kind === "url" || row.kind === "media") {
    return typeof props.title === "string" && props.title ? props.title : String(row.text ?? "");
  }
  if (row.kind === "latex") {
    return typeof props.latexSource === "string" ? props.latexSource : String(row.text ?? "");
  }
  return String(row.text ?? "");
}

function assertV3SqliteFile(canonicalPath) {
  const fmt = detectPrgFormat(canonicalPath);
  if (fmt === "v2_zip") {
    throw new FluxGraphMcpError(
      "PROJECT_UPGRADE_REQUIRED",
      `File is legacy v2 ZIP format (${canonicalPath}). Open it in Flux Graph to upgrade to v3.0.0 SQLite first.`,
    );
  }
  if (fmt !== "v3_sqlite") {
    throw new FluxGraphMcpError("PROJECT_LOAD_FAILED", `Unrecognized .prg format: ${canonicalPath}`);
  }
}

async function withReadOnlyDb(projectPath, fn) {
  const probe = await tryHoldProject(projectPath);
  const canonicalPath = probe.canonicalPath;
  const isOpenInDesktop = probe.status === "busy";
  if (probe.status === "acquired") {
    await probe.release();
  }

  assertV3SqliteFile(canonicalPath);
  const db = new DatabaseSync(canonicalPath, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000;");
    return fn(db, { canonicalPath, isOpenInDesktop, owner: probe.owner ?? null });
  } finally {
    db.close();
  }
}

export async function withExclusiveWriteDb(projectPath, fn) {
  const probe = await tryHoldProject(projectPath);
  if (probe.status === "busy") {
    throw new FluxGraphMcpError(
      "PROJECT_OPEN_TABLE_WRITE_UNSUPPORTED",
      `Cannot write multi-dimensional table SQLite directly while ${probe.canonicalPath} is open in Flux Graph desktop (${probe.owner?.kind ?? "busy"}). Save and close that tab in Flux Graph first, or use canvas tools (create_text_node, edit_text_node, delete_node, etc.) which operate live over the desktop runtime bridge.`,
      { canonicalPath: probe.canonicalPath, owner: probe.owner ?? null },
    );
  }

  const canonicalPath = probe.canonicalPath;
  try {
    assertV3SqliteFile(canonicalPath);
    const db = new DatabaseSync(canonicalPath, { readOnly: false });
    try {
      db.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
      db.exec("BEGIN IMMEDIATE;");
      try {
        const result = fn(db, { canonicalPath });
        const revRow = db.prepare("SELECT value FROM metadata WHERE key = 'revision'").get();
        const nextRev = (Number(revRow?.value ?? "0") || 0) + 1;
        db.prepare(
          "INSERT INTO metadata(key, value) VALUES ('revision', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        ).run(String(nextRev));
        db.exec("COMMIT;");
        try {
          db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
        } catch {}
        return { ...result, revision: nextRev, canonicalPath };
      } catch (err) {
        try {
          db.exec("ROLLBACK;");
        } catch {}
        throw err;
      }
    } finally {
      db.close();
    }
  } finally {
    await probe.release();
  }
}

function loadSchemaFromDb(db) {
  const metaRows = db.prepare("SELECT key, value FROM metadata").all();
  const meta = new Map(metaRows.map((r) => [String(r.key), String(r.value ?? "")]));
  const tableMeta = safeJsonParse(meta.get("table_meta_json"), {});

  const columns = db
    .prepare("SELECT id, canonical_key, name, type, position, config_json FROM table_columns ORDER BY position ASC")
    .all()
    .map((r) => {
      const cfg = safeJsonParse(r.config_json, {});
      return {
        id: String(r.id),
        canonicalKey: String(r.canonical_key),
        name: String(r.name),
        type: String(r.type),
        position: Number(r.position ?? 0),
        ...cfg,
        ...(String(r.canonical_key).startsWith("ws:") ? { isShared: true } : {}),
      };
    });

  const views = db
    .prepare("SELECT id, name, type, deletable, position, config_json FROM table_views ORDER BY position ASC")
    .all()
    .map((r) => {
      const cfg = safeJsonParse(r.config_json, {});
      return {
        ...cfg,
        id: String(r.id),
        name: String(r.name),
        type: String(r.type),
        deletable: Number(r.deletable ?? 1) !== 0,
        position: Number(r.position ?? 0),
        visibleColumnIds: Array.isArray(cfg.visibleColumnIds) ? cfg.visibleColumnIds : ["name"],
      };
    });

  return {
    docId: meta.get("docId") || meta.get("doc_id") || "",
    formatVersion: meta.get("format_version") || "3.0.0",
    revision: Number(meta.get("revision") ?? "1") || 1,
    activeViewId: tableMeta.activeViewId ?? views[0]?.id ?? null,
    systemColumnNames: tableMeta.systemColumnNames ?? {},
    columns,
    views,
  };
}

export async function tableGetSchema(args = {}) {
  return await withReadOnlyDb(args.projectPath, (db, ctx) => {
    const schema = loadSchemaFromDb(db);
    return {
      canonicalPath: ctx.canonicalPath,
      isOpenInDesktop: ctx.isOpenInDesktop,
      systemColumns: [
        { id: "name", defaultName: "名称", type: "system" },
        { id: "images", defaultName: "图片", type: "system" },
        { id: "createdAt", defaultName: "创建时间", type: "system" },
        { id: "updatedAt", defaultName: "更新时间", type: "system" },
        { id: "parents", defaultName: "前置节点", type: "system" },
        { id: "children", defaultName: "后继节点", type: "system" },
        { id: "outer", defaultName: "所属分组", type: "system" },
        { id: "inner", defaultName: "包含节点", type: "system" },
      ],
      ...schema,
    };
  });
}

export async function tableQueryRows(args = {}) {
  const {
    projectPath,
    viewId,
    search,
    kind,
    offset = 0,
    limit = 100,
    includeDetails = false,
    includeRelations = true,
  } = args;

  const clampedOffset = Math.max(0, Math.trunc(Number(offset) || 0));
  const clampedLimit = Math.max(1, Math.min(500, Math.trunc(Number(limit) || 100)));

  return await withReadOnlyDb(projectPath, (db, ctx) => {
    const schema = loadSchemaFromDb(db);
    const activeView =
      (viewId ? schema.views.find((v) => v.id === viewId) : null) ??
      schema.views.find((v) => v.id === schema.activeViewId) ??
      schema.views[0] ??
      null;

    const allEntities = db
      .prepare(
        `SELECT uuid, kind, parent_section_uuid, text, details_plain, x, y, w, h, props_json, created_at, updated_at, is_row, sort_order
         FROM entities
         ORDER BY sort_order ASC, uuid ASC`,
      )
      .all();

    const entityByUuid = new Map();
    const imagesByParent = new Map();
    const innerByParent = new Map();

    for (const e of allEntities) {
      const uuid = String(e.uuid);
      entityByUuid.set(uuid, e);
      const parentUuid = e.parent_section_uuid ? String(e.parent_section_uuid) : null;
      if (parentUuid) {
        if (e.kind === "image") {
          const props = safeJsonParse(e.props_json, {});
          const arr = imagesByParent.get(parentUuid) ?? [];
          arr.push({ uuid, attachmentId: String(props.attachmentId ?? "") });
          imagesByParent.set(parentUuid, arr);
        } else if (Number(e.is_row ?? 1) !== 0) {
          const arr = innerByParent.get(parentUuid) ?? [];
          arr.push({ uuid, label: getRowPrimaryTextFromDbRow(e), kind: String(e.kind) });
          innerByParent.set(parentUuid, arr);
        }
      }
    }

    let parentsByUuid = new Map();
    let childrenByUuid = new Map();
    if (includeRelations) {
      const edges = db.prepare("SELECT source_uuid, target_uuid FROM edges ORDER BY sort_order ASC").all();
      for (const edge of edges) {
        const src = String(edge.source_uuid);
        const tgt = String(edge.target_uuid);
        if (src === tgt) continue;
        const srcEntity = entityByUuid.get(src);
        const tgtEntity = entityByUuid.get(tgt);
        if (!srcEntity || !tgtEntity) continue;
        if (Number(srcEntity.is_row ?? 1) === 0 || Number(tgtEntity.is_row ?? 1) === 0) continue;

        const ch = childrenByUuid.get(src) ?? [];
        if (!ch.some((x) => x.uuid === tgt)) {
          ch.push({ uuid: tgt, label: getRowPrimaryTextFromDbRow(tgtEntity), kind: String(tgtEntity.kind) });
          childrenByUuid.set(src, ch);
        }

        const pr = parentsByUuid.get(tgt) ?? [];
        if (!pr.some((x) => x.uuid === src)) {
          pr.push({ uuid: src, label: getRowPrimaryTextFromDbRow(srcEntity), kind: String(srcEntity.kind) });
          parentsByUuid.set(tgt, pr);
        }
      }
    }

    const colById = new Map(schema.columns.map((c) => [c.id, c]));

    const multiByCell = new Map();
    for (const r of db.prepare("SELECT entity_uuid, col_id, option_id, option_name FROM cell_multi_options").all()) {
      const key = `${String(r.entity_uuid)}\u0000${String(r.col_id)}`;
      const arr = multiByCell.get(key) ?? [];
      arr.push({ id: String(r.option_id), name: String(r.option_name) });
      multiByCell.set(key, arr);
    }

    const cellsByEntity = new Map();
    const cellDisplayByEntity = new Map();
    for (const r of db
      .prepare("SELECT entity_uuid, col_id, val_type, val_text, val_num, val_date, val_json FROM cell_values")
      .all()) {
      const uuid = String(r.entity_uuid);
      const colId = String(r.col_id);
      const col = colById.get(colId);
      const fields = cellsByEntity.get(uuid) ?? {};
      const display = cellDisplayByEntity.get(uuid) ?? {};

      if (r.val_type === "number") {
        const num = r.val_num !== null && r.val_num !== undefined ? Number(r.val_num) : null;
        fields[colId] = num;
        display[colId] = num;
      } else if (r.val_type === "date") {
        const d = r.val_date ?? r.val_text ?? null;
        fields[colId] = d;
        display[colId] = d;
      } else if (r.val_type === "select") {
        const optId = r.val_text ?? null;
        fields[colId] = optId;
        const opt = col?.options?.find((o) => o.id === optId);
        display[colId] = opt ? { id: opt.id, name: opt.name, color: opt.color } : optId;
      } else if (r.val_type === "multi_select") {
        const parsed = safeJsonParse(r.val_json, []);
        const ids = Array.isArray(parsed) ? parsed.filter((v) => typeof v === "string") : [];
        fields[colId] = ids;
        const multiMeta = multiByCell.get(`${uuid}\u0000${colId}`) ?? [];
        const optMap = new Map((col?.options ?? []).map((o) => [o.id, o]));
        display[colId] = ids.map((id) => {
          const opt = optMap.get(id);
          if (opt) return { id: opt.id, name: opt.name, color: opt.color };
          const m = multiMeta.find((x) => x.id === id);
          return m ? { id: m.id, name: m.name } : { id, name: id };
        });
      } else {
        fields[colId] = r.val_text ?? null;
        display[colId] = r.val_text ?? null;
      }

      cellsByEntity.set(uuid, fields);
      cellDisplayByEntity.set(uuid, display);
    }

    const formulaByEntity = new Map();
    for (const r of db
      .prepare("SELECT entity_uuid, col_id, kind, display_text, val_num, val_date_ms FROM formula_cache")
      .all()) {
      const uuid = String(r.entity_uuid);
      const map = formulaByEntity.get(uuid) ?? {};
      map[String(r.col_id)] = {
        kind: String(r.kind),
        displayText: String(r.display_text ?? ""),
        numberValue: r.val_num !== null && r.val_num !== undefined ? Number(r.val_num) : null,
        dateMs: r.val_date_ms !== null && r.val_date_ms !== undefined ? Number(r.val_date_ms) : null,
      };
      formulaByEntity.set(uuid, map);
    }

    const searchNeedle = typeof search === "string" ? search.trim().toLowerCase() : "";
    const filtered = allEntities.filter((e) => {
      if (Number(e.is_row ?? 1) === 0) return false;
      if (kind && String(e.kind) !== kind) return false;
      if (searchNeedle) {
        const primary = getRowPrimaryTextFromDbRow(e).toLowerCase();
        const details = String(e.details_plain ?? "").toLowerCase();
        const uuid = String(e.uuid).toLowerCase();
        const fields = cellsByEntity.get(String(e.uuid)) ?? {};
        const display = cellDisplayByEntity.get(String(e.uuid)) ?? {};
        const cellMatch =
          JSON.stringify(fields).toLowerCase().includes(searchNeedle) ||
          JSON.stringify(display).toLowerCase().includes(searchNeedle);
        if (
          !primary.includes(searchNeedle) &&
          !details.includes(searchNeedle) &&
          !uuid.includes(searchNeedle) &&
          !cellMatch
        ) {
          return false;
        }
      }
      return true;
    });

    const paged = filtered.slice(clampedOffset, clampedOffset + clampedLimit).map((e) => {
      const uuid = String(e.uuid);
      const parentUuid = e.parent_section_uuid ? String(e.parent_section_uuid) : null;
      const outerEntity = parentUuid ? entityByUuid.get(parentUuid) : null;
      return {
        uuid,
        kind: String(e.kind),
        primaryText: getRowPrimaryTextFromDbRow(e),
        ...(includeDetails ? { detailsPlain: String(e.details_plain ?? "") } : {}),
        createdAt: Number(e.created_at ?? 0),
        updatedAt: Number(e.updated_at ?? 0),
        position: { x: Number(e.x), y: Number(e.y), w: Number(e.w), h: Number(e.h) },
        parentSectionUuid: parentUuid,
        images: imagesByParent.get(uuid) ?? [],
        ...(includeRelations
          ? {
              outer: outerEntity
                ? { uuid: String(outerEntity.uuid), label: getRowPrimaryTextFromDbRow(outerEntity), kind: String(outerEntity.kind) }
                : null,
              inner: innerByParent.get(uuid) ?? [],
              parents: parentsByUuid.get(uuid) ?? [],
              children: childrenByUuid.get(uuid) ?? [],
            }
          : {}),
        cells: cellsByEntity.get(uuid) ?? {},
        cellDisplay: cellDisplayByEntity.get(uuid) ?? {},
        formulaValues: formulaByEntity.get(uuid) ?? {},
      };
    });

    return {
      canonicalPath: ctx.canonicalPath,
      isOpenInDesktop: ctx.isOpenInDesktop,
      totalCount: filtered.length,
      offset: clampedOffset,
      limit: clampedLimit,
      returnedCount: paged.length,
      activeView,
      columns: schema.columns,
      rows: paged,
    };
  });
}

function resolveColumnForEdit(columns, columnKey) {
  let col = columns.find((c) => c.id === columnKey);
  if (!col) {
    const matches = columns.filter((c) => c.name === columnKey);
    if (matches.length === 1) col = matches[0];
    else if (matches.length > 1) {
      throw new FluxGraphMcpError("AMBIGUOUS_COLUMN", `Multiple columns share the name "${columnKey}"; pass column id instead.`);
    }
  }
  if (!col) {
    throw new FluxGraphMcpError("COLUMN_NOT_FOUND", `Table column not found: ${columnKey}`);
  }
  return col;
}

function resolveOrCreateSelectOption(col, rawToken, createMissingOptions, mutatedColumns) {
  const token = String(rawToken).trim();
  if (!token) return null;
  if (!Array.isArray(col.options)) col.options = [];
  const byId = col.options.find((o) => o.id === token);
  if (byId) return byId;
  const byName = col.options.find((o) => o.name === token);
  if (byName) return byName;
  if (!createMissingOptions) {
    throw new FluxGraphMcpError(
      "OPTION_NOT_FOUND",
      `Option "${token}" does not exist in column "${col.name}" (${col.id}). Set createMissingOptions: true to auto-create it.`,
    );
  }
  const newOption = {
    id: `opt_${randomUUID()}`,
    name: token,
    color: pickNextOptionColor(col.options),
  };
  col.options.push(newOption);
  mutatedColumns.add(col.id);
  return newOption;
}

function applyCellUpdatesInTx(db, schema, entityUuid, cells, createMissingOptions, mutatedColumns) {
  const deleteCell = db.prepare("DELETE FROM cell_values WHERE entity_uuid = ? AND col_id = ?");
  const deleteMulti = db.prepare("DELETE FROM cell_multi_options WHERE entity_uuid = ? AND col_id = ?");
  const upsertCell = db.prepare(
    `INSERT INTO cell_values(entity_uuid, col_id, canonical_key, val_type, val_text, val_num, val_date, val_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(entity_uuid, col_id) DO UPDATE SET
       canonical_key = excluded.canonical_key,
       val_type = excluded.val_type,
       val_text = excluded.val_text,
       val_num = excluded.val_num,
       val_date = excluded.val_date,
       val_json = excluded.val_json`,
  );
  const insertMulti = db.prepare(
    "INSERT OR IGNORE INTO cell_multi_options(entity_uuid, col_id, option_id, option_name) VALUES (?, ?, ?, ?)",
  );

  for (const [colKey, rawVal] of Object.entries(cells)) {
    const col = resolveColumnForEdit(schema.columns, colKey);
    if (col.type === "formula") {
      throw new FluxGraphMcpError("READONLY_FORMULA_COLUMN", `Cannot write directly to formula column "${col.name}" (${col.id}).`);
    }
    const canonicalKey = col.canonicalKey || computeCanonicalKey(col);

    if (
      rawVal === null ||
      rawVal === undefined ||
      rawVal === "" ||
      (Array.isArray(rawVal) && rawVal.length === 0)
    ) {
      deleteMulti.run(entityUuid, col.id);
      deleteCell.run(entityUuid, col.id);
      continue;
    }

    if (col.type === "number") {
      const num = typeof rawVal === "number" ? rawVal : Number(rawVal);
      if (!Number.isFinite(num)) {
        throw new FluxGraphMcpError("INVALID_CELL_VALUE", `Column "${col.name}" expects a finite number, got: ${rawVal}`);
      }
      deleteMulti.run(entityUuid, col.id);
      upsertCell.run(entityUuid, col.id, canonicalKey, "number", String(num), num, null, null);
      continue;
    }

    if (col.type === "date") {
      const dateStr = String(rawVal).trim();
      deleteMulti.run(entityUuid, col.id);
      upsertCell.run(entityUuid, col.id, canonicalKey, "date", dateStr, null, dateStr, null);
      continue;
    }

    if (col.type === "select") {
      const opt = resolveOrCreateSelectOption(col, rawVal, createMissingOptions, mutatedColumns);
      deleteMulti.run(entityUuid, col.id);
      if (!opt) {
        deleteCell.run(entityUuid, col.id);
      } else {
        upsertCell.run(entityUuid, col.id, canonicalKey, "select", opt.id, null, null, null);
      }
      continue;
    }

    if (col.type === "multi_select") {
      const rawArr = Array.isArray(rawVal) ? rawVal : [rawVal];
      const resolvedOpts = [];
      const seenIds = new Set();
      for (const item of rawArr) {
        const opt = resolveOrCreateSelectOption(col, item, createMissingOptions, mutatedColumns);
        if (opt && !seenIds.has(opt.id)) {
          seenIds.add(opt.id);
          resolvedOpts.push(opt);
        }
      }
      deleteMulti.run(entityUuid, col.id);
      if (resolvedOpts.length === 0) {
        deleteCell.run(entityUuid, col.id);
      } else {
        const ids = resolvedOpts.map((o) => o.id);
        const names = resolvedOpts.map((o) => o.name);
        upsertCell.run(entityUuid, col.id, canonicalKey, "multi_select", names.join(","), null, null, JSON.stringify(ids));
        for (const opt of resolvedOpts) {
          insertMulti.run(entityUuid, col.id, opt.id, opt.name);
        }
      }
      continue;
    }

    deleteMulti.run(entityUuid, col.id);
    upsertCell.run(entityUuid, col.id, canonicalKey, "text", String(rawVal), null, null, null);
  }
}

function persistMutatedColumnConfigs(db, schema, mutatedColumns) {
  if (mutatedColumns.size === 0) return;
  const updateCol = db.prepare("UPDATE table_columns SET config_json = ? WHERE id = ?");
  for (const colId of mutatedColumns) {
    const col = schema.columns.find((c) => c.id === colId);
    if (!col) continue;
    const cfg = {};
    if (col.width !== undefined) cfg.width = col.width;
    if (col.options !== undefined) cfg.options = col.options;
    if (col.format !== undefined) cfg.format = col.format;
    if (col.formula !== undefined) cfg.formula = col.formula;
    if (col.protectedRole !== undefined) cfg.protectedRole = col.protectedRole;
    if (col.canonicalKey && col.canonicalKey.startsWith("ws:")) cfg.canonicalKey = col.canonicalKey;
    updateCol.run(JSON.stringify(cfg), col.id);
  }
}

export async function tableUpdateCells(args = {}) {
  const { projectPath, updates, createMissingOptions = true, touchUpdatedAt = true } = args;
  if (!Array.isArray(updates) || updates.length === 0) {
    throw new FluxGraphMcpError("INVALID_INPUT", "updates must be a non-empty array.");
  }

  return await withExclusiveWriteDb(projectPath, (db) => {
    const schema = loadSchemaFromDb(db);
    const mutatedColumns = new Set();
    const now = Date.now();
    const updatedUuids = [];

    const getEntity = db.prepare(
      "SELECT uuid, kind, text, details_plain, props_json, updated_at, is_row FROM entities WHERE uuid = ?",
    );
    const updateEntityText = db.prepare("UPDATE entities SET text = ?, props_json = ?, updated_at = ? WHERE uuid = ?");
    const updateEntityTimestamp = db.prepare("UPDATE entities SET updated_at = ? WHERE uuid = ?");
    const deleteFts = db.prepare("DELETE FROM entities_fts WHERE uuid = ?");
    const insertFts = db.prepare("INSERT INTO entities_fts(uuid, text, details_plain) VALUES (?, ?, ?)");

    for (const item of updates) {
      if (!item || typeof item.uuid !== "string" || !item.uuid.trim()) {
        throw new FluxGraphMcpError("INVALID_INPUT", "Each update entry requires a valid row uuid.");
      }
      const entity = getEntity.get(item.uuid);
      if (!entity || Number(entity.is_row ?? 1) === 0) {
        throw new FluxGraphMcpError("ROW_NOT_FOUND", `Table row entity not found: ${item.uuid}`);
      }

      let touched = false;
      if (item.primaryText !== undefined) {
        const nextText = String(item.primaryText);
        const props = safeJsonParse(entity.props_json, {});
        let nextPropsJson = String(entity.props_json ?? "{}");
        let persistedText = nextText;
        if (entity.kind === "url" || entity.kind === "media") {
          props.title = nextText;
          nextPropsJson = JSON.stringify(props);
          persistedText = nextText;
        } else if (entity.kind === "latex") {
          props.latexSource = nextText;
          nextPropsJson = JSON.stringify(props);
          persistedText = nextText;
        }
        updateEntityText.run(persistedText, nextPropsJson, touchUpdatedAt ? now : Number(entity.updated_at ?? now), entity.uuid);
        deleteFts.run(entity.uuid);
        insertFts.run(entity.uuid, persistedText, String(entity.details_plain ?? ""));
        touched = true;
      }

      if (item.cells && typeof item.cells === "object") {
        applyCellUpdatesInTx(db, schema, entity.uuid, item.cells, createMissingOptions, mutatedColumns);
        touched = true;
      }

      if (touched && item.primaryText === undefined && touchUpdatedAt) {
        updateEntityTimestamp.run(now, entity.uuid);
      }
      if (touched) updatedUuids.push(entity.uuid);
    }

    persistMutatedColumnConfigs(db, schema, mutatedColumns);

    return {
      updatedCount: updatedUuids.length,
      updatedUuids,
      createdOptionColumns: [...mutatedColumns],
    };
  });
}

export async function tableCreateRow(args = {}) {
  const {
    projectPath,
    primaryText = "",
    kind = "text",
    parentSectionUuid = null,
    x,
    y,
    w,
    h,
    color = [0, 0, 0, 0],
    cells = {},
    createMissingOptions = true,
  } = args;

  if (kind !== "text" && kind !== "section") {
    throw new FluxGraphMcpError("INVALID_INPUT", `Unsupported row kind "${kind}". Use "text" or "section".`);
  }

  return await withExclusiveWriteDb(projectPath, (db) => {
    const schema = loadSchemaFromDb(db);
    if (parentSectionUuid) {
      const parent = db.prepare("SELECT uuid, kind, props_json FROM entities WHERE uuid = ?").get(parentSectionUuid);
      if (!parent || parent.kind !== "section") {
        throw new FluxGraphMcpError("INVALID_PARENT_SECTION", `Parent section not found: ${parentSectionUuid}`);
      }
      const parentProps = safeJsonParse(parent.props_json, {});
      const childOrder = Array.isArray(parentProps.childOrder) ? [...parentProps.childOrder] : [];
      parentProps._pendingChildOrder = childOrder;
      db._pendingParentSection = { uuid: parent.uuid, props: parentProps };
    }

    const stats = db
      .prepare("SELECT COALESCE(MAX(sort_order), -1) AS max_sort, COALESCE(MAX(y + h), 0) AS max_bottom, COALESCE(MIN(x), 0) AS min_x FROM entities")
      .get();

    const width = Number.isFinite(Number(w)) ? Number(w) : kind === "section" ? 320 : 180;
    const height = Number.isFinite(Number(h)) ? Number(h) : kind === "section" ? 200 : 76;
    const posX = Number.isFinite(Number(x)) ? Number(x) : Number(stats?.min_x ?? 0);
    const posY = Number.isFinite(Number(y)) ? Number(y) : Number(stats?.max_bottom ?? 0) + 60;
    const sortOrder = Number(stats?.max_sort ?? -1) + 1;
    const uuid = randomUUID();
    const now = Date.now();
    const text = String(primaryText);

    const props =
      kind === "section"
        ? {
            color,
            isCollapsed: false,
            locked: false,
            borderStyle: "solid",
            sizeAdjust: "auto",
            childOrder: [],
          }
        : {
            color,
            fontScaleLevel: 0,
            sizeAdjust: "auto",
            fontFamily: "",
            fontWeight: "",
            borderStyle: "solid",
          };

    db.prepare(
      `INSERT INTO entities(
         uuid, kind, parent_section_uuid, text, details_json, details_plain,
         x, y, w, h, props_json, created_at, updated_at, is_row, sort_order
       ) VALUES (?, ?, ?, ?, '[]', '', ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    ).run(uuid, kind, parentSectionUuid || null, text, posX, posY, width, height, JSON.stringify(props), now, now, sortOrder);

    db.prepare("INSERT INTO entity_rtree_map(uuid) VALUES (?)").run(uuid);
    const rtreeRow = db.prepare("SELECT rtree_id FROM entity_rtree_map WHERE uuid = ?").get(uuid);
    if (rtreeRow?.rtree_id !== undefined) {
      db.prepare("INSERT INTO entities_rtree(id, min_x, max_x, min_y, max_y) VALUES (?, ?, ?, ?, ?)").run(
        Number(rtreeRow.rtree_id),
        posX,
        posX + Math.max(0, width),
        posY,
        posY + Math.max(0, height),
      );
    }
    db.prepare("INSERT INTO entities_fts(uuid, text, details_plain) VALUES (?, ?, '')").run(uuid, text);

    if (db._pendingParentSection) {
      const { uuid: parentUuid, props: parentProps } = db._pendingParentSection;
      delete db._pendingParentSection;
      const nextOrder = [...(parentProps._pendingChildOrder || []), uuid];
      delete parentProps._pendingChildOrder;
      parentProps.childOrder = nextOrder;
      db.prepare("UPDATE entities SET props_json = ? WHERE uuid = ?").run(JSON.stringify(parentProps), parentUuid);
    }

    const mutatedColumns = new Set();
    if (cells && typeof cells === "object" && Object.keys(cells).length > 0) {
      applyCellUpdatesInTx(db, schema, uuid, cells, createMissingOptions, mutatedColumns);
      persistMutatedColumnConfigs(db, schema, mutatedColumns);
    }

    return {
      uuid,
      kind,
      primaryText: text,
      position: { x: posX, y: posY, w: width, h: height },
      parentSectionUuid: parentSectionUuid || null,
      createdAt: now,
      updatedAt: now,
    };
  });
}

export async function tableAddColumn(args = {}) {
  const { projectPath, name, type, options, formula, format, width, viewIds } = args;
  const allowedTypes = ["text", "number", "date", "select", "multi_select", "formula"];
  if (!allowedTypes.includes(type)) {
    throw new FluxGraphMcpError("INVALID_INPUT", `Unsupported column type "${type}". Must be one of: ${allowedTypes.join(", ")}`);
  }
  const trimmedName = String(name ?? "").trim();
  if (!trimmedName) {
    throw new FluxGraphMcpError("INVALID_INPUT", "Column name must not be empty.");
  }

  return await withExclusiveWriteDb(projectPath, (db) => {
    const schema = loadSchemaFromDb(db);
    const id = `col_${randomUUID()}`;
    if (FORBIDDEN_COLUMN_ID_RE.test(id)) {
      throw new FluxGraphMcpError("INVALID_INPUT", "Generated column id violated safety guard.");
    }

    const col = { id, name: trimmedName, type };
    if (width !== undefined) col.width = Number(width);
    if (type === "select" || type === "multi_select") {
      const normalizedOptions = [];
      for (const rawOpt of Array.isArray(options) ? options : []) {
        const optName = typeof rawOpt === "string" ? rawOpt.trim() : String(rawOpt?.name ?? "").trim();
        if (!optName) continue;
        const optColor =
          typeof rawOpt === "object" && rawOpt?.color && SELECT_OPTION_COLORS.includes(rawOpt.color)
            ? rawOpt.color
            : pickNextOptionColor(normalizedOptions);
        normalizedOptions.push({ id: `opt_${randomUUID()}`, name: optName, color: optColor });
      }
      col.options = normalizedOptions;
    }
    if (type === "formula") {
      col.formula = String(formula ?? "");
      if (format) col.format = String(format);
    }

    const canonicalKey = computeCanonicalKey(col);
    const position = schema.columns.length;
    const cfg = {};
    if (col.width !== undefined) cfg.width = col.width;
    if (col.options !== undefined) cfg.options = col.options;
    if (col.format !== undefined) cfg.format = col.format;
    if (col.formula !== undefined) cfg.formula = col.formula;

    db.prepare(
      "INSERT INTO table_columns(id, canonical_key, name, type, position, config_json) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(id, canonicalKey, trimmedName, type, position, JSON.stringify(cfg));

    const targetViews = Array.isArray(viewIds) && viewIds.length > 0 ? new Set(viewIds) : null;
    const updateView = db.prepare("UPDATE table_views SET config_json = ? WHERE id = ?");
    for (const v of schema.views) {
      if (targetViews && !targetViews.has(v.id)) continue;
      const visible = Array.isArray(v.visibleColumnIds) ? [...v.visibleColumnIds] : ["name"];
      if (!visible.includes(id)) visible.push(id);
      const { id: _vid, name: _vname, type: _vtype, deletable: _vdel, position: _vpos, ...rest } = v;
      updateView.run(JSON.stringify({ ...rest, visibleColumnIds: visible }), v.id);
    }

    return {
      column: { ...col, canonicalKey, position },
    };
  });
}

export async function tableUpdateColumn(args = {}) {
  const { projectPath, columnId, name, width, format, formula, addOptions, renameOptions, removeOptionIds } = args;
  if (!columnId) {
    throw new FluxGraphMcpError("INVALID_INPUT", "columnId is required.");
  }

  return await withExclusiveWriteDb(projectPath, (db) => {
    const schema = loadSchemaFromDb(db);
    const col = resolveColumnForEdit(schema.columns, columnId);

    if (col.protectedRole && (formula !== undefined || format !== undefined)) {
      throw new FluxGraphMcpError("PROTECTED_COLUMN", `Cannot modify formula/format of protected spaced-repetition column "${col.name}".`);
    }

    if (name !== undefined) {
      const nextName = String(name).trim();
      if (!nextName) throw new FluxGraphMcpError("INVALID_INPUT", "Column name must not be empty.");
      col.name = nextName;
    }
    if (width !== undefined) col.width = Math.max(48, Math.min(800, Number(width)));
    if (format !== undefined) col.format = String(format);
    if (formula !== undefined) {
      if (col.type !== "formula") {
        throw new FluxGraphMcpError("INVALID_INPUT", `Column "${col.name}" is type "${col.type}", not "formula".`);
      }
      col.formula = String(formula);
    }

    if (col.type === "select" || col.type === "multi_select") {
      if (!Array.isArray(col.options)) col.options = [];

      if (renameOptions && typeof renameOptions === "object") {
        for (const [optKey, newNameRaw] of Object.entries(renameOptions)) {
          const newOptName = String(newNameRaw).trim();
          if (!newOptName) continue;
          const opt = col.options.find((o) => o.id === optKey || o.name === optKey);
          if (opt) {
            opt.name = newOptName;
            db.prepare("UPDATE cell_multi_options SET option_name = ? WHERE col_id = ? AND option_id = ?").run(
              newOptName,
              col.id,
              opt.id,
            );
          }
        }
      }

      if (Array.isArray(removeOptionIds) && removeOptionIds.length > 0) {
        const removeSet = new Set(removeOptionIds);
        col.options = col.options.filter((o) => !removeSet.has(o.id));
      }

      if (Array.isArray(addOptions)) {
        for (const rawOpt of addOptions) {
          const optName = typeof rawOpt === "string" ? rawOpt.trim() : String(rawOpt?.name ?? "").trim();
          if (!optName || col.options.some((o) => o.name === optName)) continue;
          const optColor =
            typeof rawOpt === "object" && rawOpt?.color && SELECT_OPTION_COLORS.includes(rawOpt.color)
              ? rawOpt.color
              : pickNextOptionColor(col.options);
          col.options.push({ id: `opt_${randomUUID()}`, name: optName, color: optColor });
        }
      }
    }

    const canonicalKey = computeCanonicalKey(col);
    const cfg = {};
    if (col.width !== undefined) cfg.width = col.width;
    if (col.options !== undefined) cfg.options = col.options;
    if (col.format !== undefined) cfg.format = col.format;
    if (col.formula !== undefined) cfg.formula = col.formula;
    if (col.protectedRole !== undefined) cfg.protectedRole = col.protectedRole;
    if (col.canonicalKey && col.canonicalKey.startsWith("ws:")) cfg.canonicalKey = col.canonicalKey;

    db.prepare("UPDATE table_columns SET canonical_key = ?, name = ?, config_json = ? WHERE id = ?").run(
      canonicalKey,
      col.name,
      JSON.stringify(cfg),
      col.id,
    );

    return { column: { ...col, canonicalKey } };
  });
}

export async function tableDeleteColumn(args = {}) {
  const { projectPath, columnId } = args;
  if (!columnId) {
    throw new FluxGraphMcpError("INVALID_INPUT", "columnId is required.");
  }

  return await withExclusiveWriteDb(projectPath, (db) => {
    const schema = loadSchemaFromDb(db);
    const col = resolveColumnForEdit(schema.columns, columnId);
    if (col.protectedRole) {
      throw new FluxGraphMcpError("PROTECTED_COLUMN", `Cannot delete protected spaced-repetition column "${col.name}" (${col.id}).`);
    }

    db.prepare("DELETE FROM cell_multi_options WHERE col_id = ?").run(col.id);
    db.prepare("DELETE FROM cell_values WHERE col_id = ?").run(col.id);
    db.prepare("DELETE FROM formula_cache WHERE col_id = ?").run(col.id);
    db.prepare("DELETE FROM table_columns WHERE id = ?").run(col.id);

    const remaining = schema.columns.filter((c) => c.id !== col.id);
    const updatePos = db.prepare("UPDATE table_columns SET position = ? WHERE id = ?");
    remaining.forEach((c, idx) => updatePos.run(idx, c.id));

    const updateView = db.prepare("UPDATE table_views SET config_json = ? WHERE id = ?");
    for (const v of schema.views) {
      const { id: _vid, name: _vname, type: _vtype, deletable: _vdel, position: _vpos, ...rest } = v;
      if (Array.isArray(rest.visibleColumnIds)) {
        rest.visibleColumnIds = rest.visibleColumnIds.filter((cid) => cid !== col.id);
      }
      if (Array.isArray(rest.filters)) {
        rest.filters = rest.filters.filter((f) => f?.columnId !== col.id);
      }
      if (rest.sort?.columnId === col.id) {
        delete rest.sort;
      }
      if (Array.isArray(rest.columnGroups)) {
        rest.columnGroups = rest.columnGroups.map((g) => ({
          ...g,
          columnIds: Array.isArray(g.columnIds) ? g.columnIds.filter((cid) => cid !== col.id) : [],
        }));
      }
      updateView.run(JSON.stringify(rest), v.id);
    }

    return { deletedColumnId: col.id, deletedColumnName: col.name };
  });
}

export async function tableManageView(args = {}) {
  const { projectPath, action, viewId, name, type = "table", configPatch } = args;
  const allowedActions = ["create", "rename", "set_active", "update_config", "delete"];
  if (!allowedActions.includes(action)) {
    throw new FluxGraphMcpError("INVALID_INPUT", `action must be one of: ${allowedActions.join(", ")}`);
  }

  return await withExclusiveWriteDb(projectPath, (db) => {
    const schema = loadSchemaFromDb(db);

    if (action === "create") {
      const allowedViewTypes = ["table", "kanban", "gantt", "gallery", "calendar", "spaced_repetition"];
      if (!allowedViewTypes.includes(type)) {
        throw new FluxGraphMcpError("INVALID_INPUT", `Invalid view type: ${type}`);
      }
      const newId = `view_${randomUUID()}`;
      const viewName = String(name ?? "").trim() || `${type} 视图`;
      const visibleColumnIds = ["name", ...schema.columns.map((c) => c.id)];
      const cfg = {
        visibleColumnIds,
        ...(configPatch && typeof configPatch === "object" ? configPatch : {}),
      };
      const position = schema.views.length;
      db.prepare(
        "INSERT INTO table_views(id, name, type, deletable, position, config_json) VALUES (?, ?, ?, 1, ?, ?)",
      ).run(newId, viewName, type, position, JSON.stringify(cfg));
      return { view: { id: newId, name: viewName, type, deletable: true, position, ...cfg } };
    }

    if (!viewId) {
      throw new FluxGraphMcpError("INVALID_INPUT", `viewId is required for action "${action}".`);
    }
    const target = schema.views.find((v) => v.id === viewId);
    if (!target) {
      throw new FluxGraphMcpError("VIEW_NOT_FOUND", `Table view not found: ${viewId}`);
    }

    if (action === "set_active") {
      const nextMeta = {
        activeViewId: target.id,
        systemColumnNames: schema.systemColumnNames,
      };
      db.prepare(
        "INSERT INTO metadata(key, value) VALUES ('table_meta_json', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(JSON.stringify(nextMeta));
      return { activeViewId: target.id };
    }

    if (action === "rename") {
      const nextName = String(name ?? "").trim();
      if (!nextName) throw new FluxGraphMcpError("INVALID_INPUT", "New view name must not be empty.");
      db.prepare("UPDATE table_views SET name = ? WHERE id = ?").run(nextName, target.id);
      return { viewId: target.id, name: nextName };
    }

    if (action === "update_config") {
      if (!configPatch || typeof configPatch !== "object") {
        throw new FluxGraphMcpError("INVALID_INPUT", "configPatch object is required for update_config.");
      }
      const { id: _vid, name: _vname, type: _vtype, deletable: _vdel, position: _vpos, ...rest } = target;
      const merged = { ...rest, ...configPatch };
      db.prepare("UPDATE table_views SET config_json = ? WHERE id = ?").run(JSON.stringify(merged), target.id);
      return { view: { id: target.id, name: target.name, type: target.type, deletable: target.deletable, position: target.position, ...merged } };
    }

    if (action === "delete") {
      if (!target.deletable) {
        throw new FluxGraphMcpError("PROTECTED_VIEW", `Cannot delete protected default view "${target.name}" (${target.id}).`);
      }
      db.prepare("DELETE FROM table_views WHERE id = ?").run(target.id);
      const remaining = schema.views.filter((v) => v.id !== target.id);
      const updatePos = db.prepare("UPDATE table_views SET position = ? WHERE id = ?");
      remaining.forEach((v, idx) => updatePos.run(idx, v.id));
      if (schema.activeViewId === target.id && remaining[0]) {
        db.prepare(
          "INSERT INTO metadata(key, value) VALUES ('table_meta_json', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        ).run(JSON.stringify({ activeViewId: remaining[0].id, systemColumnNames: schema.systemColumnNames }));
      }
      return { deletedViewId: target.id };
    }
  });
}
