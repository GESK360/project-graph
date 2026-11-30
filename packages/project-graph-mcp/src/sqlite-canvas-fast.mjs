import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  FluxGraphMcpError,
  REPO_ROOT,
  loadProjectReferencesViaHelper,
  saveProjectReferencesViaHelper,
} from "./ownership-bridge.mjs";
import { detectPrgFormat } from "./sqlite-table-tools.mjs";

const REF_RE = /^(?:n|e)[1-9]\d*$/;

const ENTITY_TYPE_MAP = {
  text: "TextNode",
  section: "Section",
  image: "ImageNode",
  url: "UrlNode",
  media: "MediaNode",
  latex: "LatexNode",
  svg: "SvgNode",
  reference: "ReferenceBlockNode",
  extension: "ExtensionEntity",
  connect_point: "ConnectPoint",
  pen_stroke: "PenStroke",
};

const EDGE_TYPE_MAP = {
  line: "LineEdge",
  arc: "ArcEdge",
  cubic: "CubicCatmullRomSplineEdge",
};

let cachedSharp = null;

function getSharp() {
  if (cachedSharp) return cachedSharp;
  const candidates = [
    join(REPO_ROOT, "app/package.json"),
    join(REPO_ROOT, "packages/project-graph-mcp/cli-runtime/package.json"),
  ];
  for (const pkgJson of candidates) {
    if (!existsSync(pkgJson)) continue;
    try {
      const req = createRequire(pkgJson);
      cachedSharp = req("sharp");
      return cachedSharp;
    } catch {}
  }
  throw new FluxGraphMcpError("CAPTURE_UNAVAILABLE", "sharp dependency could not be loaded for offline capture.");
}

function safeJsonParse(raw, fallback) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function detailsJsonToMarkdown(rawDetailsJson, detailsPlain) {
  const details = safeJsonParse(rawDetailsJson, null);
  if (!Array.isArray(details) || details.length === 0) {
    return typeof detailsPlain === "string" ? detailsPlain : "";
  }
  const extractText = (node) => {
    if (!node || typeof node !== "object") return "";
    if (typeof node.text === "string") return node.text;
    if (Array.isArray(node.children)) return node.children.map(extractText).join("");
    return "";
  };
  const blocks = [];
  for (const item of details) {
    const text = extractText(item).trimEnd();
    if (text.length > 0) blocks.push(text);
  }
  return blocks.join("\n\n");
}

function withReadOnlyV3Db(canonicalPath, fn) {
  if (detectPrgFormat(canonicalPath) !== "v3_sqlite") {
    return undefined;
  }
  const db = new DatabaseSync(canonicalPath, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000;");
    return fn(db);
  } finally {
    db.close();
  }
}

async function createReferenceTracker(canonicalPath, entitySet, edgeSet) {
  const snapshot = await loadProjectReferencesViaHelper(canonicalPath);
  const refToUuid = new Map();
  const uuidToRef = new Map();
  let nextNodeRef = 1;
  let nextEdgeRef = 1;
  let dirty = false;

  if (snapshot && Array.isArray(snapshot.entries)) {
    nextNodeRef = Math.max(1, Number(snapshot.nextNodeRef) || 1);
    nextEdgeRef = Math.max(1, Number(snapshot.nextEdgeRef) || 1);
    for (const entry of snapshot.entries) {
      if (entry && typeof entry.ref === "string" && typeof entry.uuid === "string") {
        refToUuid.set(entry.ref, entry.uuid);
        uuidToRef.set(entry.uuid, entry.ref);
      }
    }
  }

  return {
    getOrCreateRef(uuid, isEdge = false) {
      const existing = uuidToRef.get(uuid);
      if (existing) return existing;
      const ref = isEdge ? `e${nextEdgeRef++}` : `n${nextNodeRef++}`;
      refToUuid.set(ref, uuid);
      uuidToRef.set(uuid, ref);
      dirty = true;
      return ref;
    },
    resolveRef(ref, expectedKind) {
      if (typeof ref !== "string" || !REF_RE.test(ref)) {
        throw new FluxGraphMcpError("invalid_ref_format", `对象引用格式无效：${ref}`, { ref });
      }
      const isEdge = ref.startsWith("e");
      if (expectedKind && ((expectedKind === "node" && isEdge) || (expectedKind === "edge" && !isEdge))) {
        throw new FluxGraphMcpError("wrong_ref_kind", `对象引用 ${ref} 类型不匹配`, { ref });
      }
      const uuid = refToUuid.get(ref);
      if (!uuid) {
        throw new FluxGraphMcpError("unknown_ref", `未知对象引用：${ref}`, { ref });
      }
      const exists = isEdge ? edgeSet.has(uuid) : entitySet.has(uuid);
      if (!exists) {
        throw new FluxGraphMcpError("stale_ref", `对象引用 ${ref} 已失效`, { ref });
      }
      return { uuid, isEdge };
    },
    async flush() {
      if (!dirty) return;
      await saveProjectReferencesViaHelper(canonicalPath, {
        entries: [...refToUuid.entries()].map(([ref, uuid]) => ({ ref, uuid })),
        nextNodeRef,
        nextEdgeRef,
      });
      dirty = false;
    },
  };
}

function loadGraphSnapshot(db) {
  const entities = db
    .prepare(
      `SELECT uuid, kind, parent_section_uuid, text, details_json, details_plain, x, y, w, h, props_json, sort_order
       FROM entities
       ORDER BY sort_order ASC, rowid ASC`,
    )
    .all();
  const edges = db
    .prepare(
      `SELECT uuid, kind, source_uuid, target_uuid, text, props_json, sort_order
       FROM edges
       ORDER BY sort_order ASC, rowid ASC`,
    )
    .all();

  const entityByUuid = new Map();
  const edgeByUuid = new Map();
  const childrenBySection = new Map();

  for (const row of entities) {
    const uuid = String(row.uuid);
    row._props = safeJsonParse(row.props_json, {});
    entityByUuid.set(uuid, row);
    if (row.parent_section_uuid) {
      const parentUuid = String(row.parent_section_uuid);
      const list = childrenBySection.get(parentUuid) ?? [];
      list.push(uuid);
      childrenBySection.set(parentUuid, list);
    }
  }
  for (const row of edges) {
    row._props = safeJsonParse(row.props_json, {});
    edgeByUuid.set(String(row.uuid), row);
  }

  return { entities, edges, entityByUuid, edgeByUuid, childrenBySection };
}

function toEntityInfo(row, tracker, childrenBySection) {
  const props = row._props;
  const info = {
    ref: tracker.getOrCreateRef(String(row.uuid), false),
    uuid: String(row.uuid),
    type: ENTITY_TYPE_MAP[row.kind] ?? String(row.kind),
    position: { x: Number(row.x ?? 0), y: Number(row.y ?? 0) },
    size: { width: Number(row.w ?? 0), height: Number(row.h ?? 0) },
  };
  if (row.kind === "text") info.text = String(row.text ?? "");
  else if (row.kind === "url") {
    info.text = String(props.title ?? row.text ?? "");
    info.url = String(props.url ?? "");
  } else if (row.kind === "media") {
    info.text = String(props.title ?? row.text ?? "");
  } else if (row.kind === "latex") {
    info.text = String(props.latexSource ?? row.text ?? "");
  } else if (row.kind === "image") {
    info.isBackground = Boolean(props.isBackground);
    if (props.state !== undefined) info.imageState = props.state;
  }
  if (Array.isArray(props.color)) info.color = props.color;
  if (row.parent_section_uuid) {
    info.parentRef = tracker.getOrCreateRef(String(row.parent_section_uuid), false);
  }
  if (row.details_plain) info.detailsPlain = String(row.details_plain);
  if (row.kind === "section") {
    info.text = String(row.text ?? "");
    info.isCollapsed = Boolean(props.isCollapsed);
    info.locked = Boolean(props.locked);
    const childOrder = Array.isArray(props.childOrder)
      ? props.childOrder.filter((id) => typeof id === "string")
      : (childrenBySection.get(String(row.uuid)) ?? []);
    info.childRefs = childOrder.map((cid) => tracker.getOrCreateRef(cid, false));
  }
  return info;
}

function toEdgeInfo(row, tracker) {
  const props = row._props;
  const info = {
    ref: tracker.getOrCreateRef(String(row.uuid), true),
    uuid: String(row.uuid),
    type: EDGE_TYPE_MAP[row.kind] ?? String(row.kind),
    position: { x: 0, y: 0 },
    size: { width: 0, height: 0 },
    sourceRef: tracker.getOrCreateRef(String(row.source_uuid), false),
    targetRef: tracker.getOrCreateRef(String(row.target_uuid), false),
    text: String(row.text ?? ""),
  };
  if (Array.isArray(props.color)) info.color = props.color;
  return info;
}

function clusterPenStrokeItems(items, options = {}) {
  if (items.length === 0) return [];
  const rawPad = Number(options.padding);
  const padding = Math.min(500, Math.max(0, Number.isFinite(rawPad) ? rawPad : 30));
  const splitByColor = options.splitByColor ?? true;

  const visited = new Uint8Array(items.length);
  const clusters = [];

  for (let i = 0; i < items.length; i++) {
    if (visited[i]) continue;
    visited[i] = 1;
    const queue = [i];
    const members = [];
    const seedColorKey = items[i].colorKey;

    while (queue.length > 0) {
      const idx = queue.shift();
      const b1 = items[idx];
      members.push(b1);
      for (let j = 0; j < items.length; j++) {
        if (visited[j]) continue;
        const b2 = items[j];
        if (splitByColor && b2.colorKey !== seedColorKey) continue;
        if (b1.x2 + padding < b2.x1 || b2.x2 + padding < b1.x1 || b1.y2 + padding < b2.y1 || b2.y2 + padding < b1.y1) {
          continue;
        }
        visited[j] = 1;
        queue.push(j);
      }
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const refs = [];
    for (const m of members) {
      minX = Math.min(minX, m.x1);
      minY = Math.min(minY, m.y1);
      maxX = Math.max(maxX, m.x2);
      maxY = Math.max(maxY, m.y2);
      refs.push(m.ref);
    }

    const cluster = {
      count: refs.length,
      bounds: {
        x: Math.round(minX * 100) / 100,
        y: Math.round(minY * 100) / 100,
        width: Math.round(Math.max(0, maxX - minX) * 100) / 100,
        height: Math.round(Math.max(0, maxY - minY) * 100) / 100,
      },
      refs,
    };
    if (Array.isArray(members[0].color)) {
      cluster.color = members[0].color;
    }
    clusters.push(cluster);
  }

  clusters.sort((a, b) => a.bounds.y - b.bounds.y || a.bounds.x - b.bounds.x);
  return clusters;
}

export async function sqliteGetAllNodes(canonicalPath, input = {}) {
  const snap = withReadOnlyV3Db(canonicalPath, loadGraphSnapshot);
  if (!snap) return undefined;

  const includePenStrokes = Boolean(input?.includePenStrokes);
  const wantClusters = !includePenStrokes && Boolean(input?.clusterPenStrokes);
  const tracker = await createReferenceTracker(canonicalPath, snap.entityByUuid, snap.edgeByUuid);

  const objects = [];
  const strokeItems = [];
  let penStrokeCount = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const row of snap.entities) {
    if (!includePenStrokes && row.kind === "pen_stroke") {
      penStrokeCount += 1;
      const x = Number(row.x ?? 0);
      const y = Number(row.y ?? 0);
      const w = Number(row.w ?? 0);
      const h = Number(row.h ?? 0);
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + w);
      maxY = Math.max(maxY, y + h);
      if (wantClusters) {
        const color = Array.isArray(row._props?.color) ? row._props.color : undefined;
        strokeItems.push({
          ref: tracker.getOrCreateRef(String(row.uuid), false),
          x1: x,
          y1: y,
          x2: x + w,
          y2: y + h,
          color,
          colorKey: color ? color.join(",") : "",
        });
      }
      continue;
    }
    objects.push(toEntityInfo(row, tracker, snap.childrenBySection));
  }

  for (const edge of snap.edges) {
    objects.push(toEdgeInfo(edge, tracker));
  }

  await tracker.flush();
  if (!includePenStrokes && penStrokeCount > 0) {
    const penStrokeSummary = {
      count: penStrokeCount,
      bounds: {
        x: minX,
        y: minY,
        width: Math.max(0, maxX - minX),
        height: Math.max(0, maxY - minY),
      },
    };
    if (wantClusters) {
      penStrokeSummary.clusters = clusterPenStrokeItems(strokeItems, {
        padding: input?.penStrokeClusterPadding,
        splitByColor: input?.splitPenStrokesByColor,
      });
    }
    return {
      objects,
      penStrokeSummary,
    };
  }
  return { objects };
}

export async function sqliteGetObjectDetails(canonicalPath, input = {}) {
  const refs = Array.isArray(input?.refs) ? input.refs : [];
  const data = withReadOnlyV3Db(canonicalPath, (db) => {
    const snap = loadGraphSnapshot(db);
    const cellRows = db.prepare("SELECT entity_uuid, col_id, val_type, val_text, val_num, val_date, val_json FROM cell_values").all();
    return { snap, cellRows };
  });
  if (!data) return undefined;

  const { snap, cellRows } = data;
  const tracker = await createReferenceTracker(canonicalPath, snap.entityByUuid, snap.edgeByUuid);
  const tableFieldsByEntity = new Map();
  for (const cell of cellRows) {
    const uuid = String(cell.entity_uuid);
    const fields = tableFieldsByEntity.get(uuid) ?? {};
    if (cell.val_type === "number") fields[cell.col_id] = cell.val_num !== null ? Number(cell.val_num) : null;
    else if (cell.val_type === "date") fields[cell.col_id] = cell.val_date ?? cell.val_text ?? null;
    else if (cell.val_type === "multi_select") fields[cell.col_id] = safeJsonParse(cell.val_json, []);
    else fields[cell.col_id] = cell.val_text ?? null;
    tableFieldsByEntity.set(uuid, fields);
  }

  const results = refs.map((ref) => {
    const resolved = tracker.resolveRef(ref);
    if (resolved.isEdge) {
      return toEdgeInfo(snap.edgeByUuid.get(resolved.uuid), tracker);
    }
    const row = snap.entityByUuid.get(resolved.uuid);
    const info = toEntityInfo(row, tracker, snap.childrenBySection);
    info.detailsMarkdown = detailsJsonToMarkdown(row.details_json, row.details_plain);
    const tf = tableFieldsByEntity.get(resolved.uuid);
    if (tf && Object.keys(tf).length > 0) info.tableFields = tf;
    return info;
  });
  await tracker.flush();
  return results;
}

export async function sqliteSearchTextNodesByRegex(canonicalPath, input = {}) {
  const snap = withReadOnlyV3Db(canonicalPath, loadGraphSnapshot);
  if (!snap) return undefined;
  const regexObj = new RegExp(String(input?.regex ?? ""));
  const tracker = await createReferenceTracker(canonicalPath, snap.entityByUuid, snap.edgeByUuid);
  const results = [];
  for (const row of snap.entities) {
    if (row.kind === "text") {
      const text = String(row.text ?? "");
      if (regexObj.test(text)) {
        results.push({ text, ref: tracker.getOrCreateRef(String(row.uuid), false) });
      }
    }
  }
  await tracker.flush();
  return results;
}

export async function sqliteGetChildren(canonicalPath, input = {}) {
  const snap = withReadOnlyV3Db(canonicalPath, loadGraphSnapshot);
  if (!snap) return undefined;
  const tracker = await createReferenceTracker(canonicalPath, snap.entityByUuid, snap.edgeByUuid);
  const { uuid } = tracker.resolveRef(input?.ref, "node");
  const seen = new Set();
  const results = [];
  for (const edge of snap.edges) {
    if (String(edge.source_uuid) !== uuid) continue;
    const targetUuid = String(edge.target_uuid);
    if (seen.has(targetUuid)) continue;
    seen.add(targetUuid);
    const child = snap.entityByUuid.get(targetUuid);
    if (child && child.kind === "text") {
      results.push({ text: String(child.text ?? ""), ref: tracker.getOrCreateRef(targetUuid, false) });
    }
  }
  await tracker.flush();
  return results;
}

export async function sqliteGetParents(canonicalPath, input = {}) {
  const snap = withReadOnlyV3Db(canonicalPath, loadGraphSnapshot);
  if (!snap) return undefined;
  const tracker = await createReferenceTracker(canonicalPath, snap.entityByUuid, snap.edgeByUuid);
  const { uuid } = tracker.resolveRef(input?.ref, "node");
  const seen = new Set();
  const results = [];
  for (const edge of snap.edges) {
    if (String(edge.target_uuid) !== uuid) continue;
    const sourceUuid = String(edge.source_uuid);
    if (seen.has(sourceUuid)) continue;
    seen.add(sourceUuid);
    const parent = snap.entityByUuid.get(sourceUuid);
    if (parent && parent.kind === "text") {
      results.push({ text: String(parent.text ?? ""), ref: tracker.getOrCreateRef(sourceUuid, false) });
    }
  }
  await tracker.flush();
  return results;
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function rgbaFromColor(arr, fallback) {
  if (!Array.isArray(arr) || arr.length < 4) return fallback;
  const [r, g, b, a] = arr.map(Number);
  if (!Number.isFinite(a) || a <= 0) return fallback;
  return `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${Math.max(0, Math.min(1, a))})`;
}

export async function sqliteCaptureCanvasImage(canonicalPath, input = {}) {
  const snap = withReadOnlyV3Db(canonicalPath, loadGraphSnapshot);
  if (!snap) return undefined;

  const pad = Math.max(0, Math.min(500, Number(input?.padding ?? 60)));
  const maxDim = Math.max(128, Math.min(4096, Number(input?.maxDimension ?? 2048)));
  const imageFormat = input?.format === "jpeg" ? "jpeg" : input?.format === "webp" ? "webp" : "png";
  const mimeType = `image/${imageFormat}`;

  let targetRect;
  if (Array.isArray(input?.refs) && input.refs.length > 0) {
    const tracker = await createReferenceTracker(canonicalPath, snap.entityByUuid, snap.edgeByUuid);
    const rects = input.refs.map((ref) => {
      const { uuid } = tracker.resolveRef(ref, "node");
      const ent = snap.entityByUuid.get(uuid);
      return { x: Number(ent.x ?? 0), y: Number(ent.y ?? 0), w: Number(ent.w ?? 0), h: Number(ent.h ?? 0) };
    });
    const minX = Math.min(...rects.map((r) => r.x)) - pad;
    const minY = Math.min(...rects.map((r) => r.y)) - pad;
    const maxX = Math.max(...rects.map((r) => r.x + r.w)) + pad;
    const maxY = Math.max(...rects.map((r) => r.y + r.h)) + pad;
    targetRect = { x: minX, y: minY, width: Math.max(64, maxX - minX), height: Math.max(64, maxY - minY) };
  } else if (input?.bounds && typeof input.bounds === "object") {
    targetRect = {
      x: Number(input.bounds.x) - pad,
      y: Number(input.bounds.y) - pad,
      width: Math.max(64, Number(input.bounds.width) + pad * 2),
      height: Math.max(64, Number(input.bounds.height) + pad * 2),
    };
  } else if (snap.entities.length > 0) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const ent of snap.entities) {
      const x = Number(ent.x ?? 0);
      const y = Number(ent.y ?? 0);
      const w = Number(ent.w ?? 0);
      const h = Number(ent.h ?? 0);
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + w);
      maxY = Math.max(maxY, y + h);
    }
    targetRect = {
      x: minX - pad,
      y: minY - pad,
      width: Math.max(64, maxX - minX + pad * 2),
      height: Math.max(64, maxY - minY + pad * 2),
    };
  } else {
    targetRect = { x: 0, y: 0, width: 800, height: 600 };
  }

  const scaleFactor = Math.max(0.05, Math.min(2, maxDim / targetRect.width, maxDim / targetRect.height));
  const canvasWidth = Math.max(64, Math.round(targetRect.width * scaleFactor));
  const canvasHeight = Math.max(64, Math.round(targetRect.height * scaleFactor));

  const svgParts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${canvasWidth}" height="${canvasHeight}" viewBox="${targetRect.x} ${targetRect.y} ${targetRect.width} ${targetRect.height}">`,
    `<defs><marker id="fg-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="#b8bfd0"/></marker></defs>`,
    `<rect x="${targetRect.x}" y="${targetRect.y}" width="${targetRect.width}" height="${targetRect.height}" fill="#434552"/>`,
  ];

  // 1. Sections (sorted shallow -> deep by area desc so outer sections render beneath inner ones)
  const sections = snap.entities
    .filter((e) => e.kind === "section")
    .sort((a, b) => Number(b.w ?? 0) * Number(b.h ?? 0) - Number(a.w ?? 0) * Number(a.h ?? 0));
  for (const sec of sections) {
    const x = Number(sec.x ?? 0);
    const y = Number(sec.y ?? 0);
    const w = Math.max(40, Number(sec.w ?? 100));
    const h = Math.max(40, Number(sec.h ?? 60));
    const fill = rgbaFromColor(sec._props?.color, "rgba(255,255,255,0.04)");
    svgParts.push(
      `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="${fill}" stroke="#9aa3b8" stroke-width="2.5"/>`,
    );
    if (sec.text) {
      svgParts.push(
        `<text x="${x + 14}" y="${y + 30}" fill="#f3f4f6" font-size="22" font-weight="600" font-family="Microsoft YaHei, PingFang SC, Segoe UI, sans-serif">${escapeXml(sec.text)}</text>`,
      );
    }
  }

  // 2. Edges
  for (const edge of snap.edges) {
    const src = snap.entityByUuid.get(String(edge.source_uuid));
    const dst = snap.entityByUuid.get(String(edge.target_uuid));
    if (!src || !dst) continue;
    const x1 = Number(src.x ?? 0) + Number(src.w ?? 0) * 0.5;
    const y1 = Number(src.y ?? 0) + Number(src.h ?? 0) * 0.5;
    const x2 = Number(dst.x ?? 0) + Number(dst.w ?? 0) * 0.5;
    const y2 = Number(dst.y ?? 0) + Number(dst.h ?? 0) * 0.5;
    const stroke = rgbaFromColor(edge._props?.color, "#b8bfd0");
    svgParts.push(
      `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="2.5" marker-end="url(#fg-arrow)"/>`,
    );
    if (edge.text) {
      svgParts.push(
        `<text x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 - 6}" text-anchor="middle" fill="#e5e7eb" font-size="18" font-family="Microsoft YaHei, PingFang SC, Segoe UI, sans-serif">${escapeXml(edge.text)}</text>`,
      );
    }
  }

  // 3. Non-section, non-pen entities
  for (const ent of snap.entities) {
    if (ent.kind === "section" || ent.kind === "pen_stroke" || ent.kind === "connect_point") continue;
    const x = Number(ent.x ?? 0);
    const y = Number(ent.y ?? 0);
    const w = Math.max(24, Number(ent.w ?? 80));
    const h = Math.max(24, Number(ent.h ?? 40));
    const fill = rgbaFromColor(ent._props?.color, "rgba(35, 37, 45, 0.85)");
    svgParts.push(
      `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="${fill}" stroke="#cbd5e1" stroke-width="2"/>`,
    );
    const label =
      ent.kind === "url"
        ? String(ent._props?.title || ent.text || ent._props?.url || "")
        : ent.kind === "latex"
          ? String(ent._props?.latexSource || ent.text || "")
          : ent.kind === "image"
            ? `[Image]`
            : String(ent.text ?? "");
    if (label) {
      const lines = label.split(/\r?\n/).slice(0, 6);
      const fontSize = Math.max(14, Math.min(26, Math.round(h * 0.42)));
      const startY = y + h / 2 - ((lines.length - 1) * fontSize * 1.2) / 2 + fontSize * 0.35;
      for (let i = 0; i < lines.length; i++) {
        svgParts.push(
          `<text x="${x + 12}" y="${startY + i * fontSize * 1.2}" fill="#f8fafc" font-size="${fontSize}" font-family="Microsoft YaHei, PingFang SC, Segoe UI, sans-serif">${escapeXml(lines[i])}</text>`,
        );
      }
    }
  }

  // 4. PenStrokes
  for (const pen of snap.entities) {
    if (pen.kind !== "pen_stroke") continue;
    const segs = Array.isArray(pen._props?.segments) ? pen._props.segments : [];
    if (segs.length === 0) continue;
    const stroke = rgbaFromColor(pen._props?.color, "#f8fafc");
    const width = Math.max(1.5, Number(pen._props?.width ?? 4));
    if (segs.length === 1) {
      const p0 = segs[0];
      svgParts.push(
        `<circle cx="${Number(p0.x ?? 0)}" cy="${Number(p0.y ?? 0)}" r="${width * 0.5}" fill="${stroke}"/>`,
      );
      continue;
    }
    const d = segs
      .map((s, idx) => `${idx === 0 ? "M" : "L"} ${Number(s.x ?? 0).toFixed(1)} ${Number(s.y ?? 0).toFixed(1)}`)
      .join(" ");
    svgParts.push(
      `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`,
    );
  }

  svgParts.push("</svg>");
  const svgBuffer = Buffer.from(svgParts.join(""));
  const sharp = getSharp();
  let pipeline = sharp(svgBuffer, { limitInputPixels: false }).resize(canvasWidth, canvasHeight);
  if (imageFormat === "jpeg") pipeline = pipeline.jpeg({ quality: 90 });
  else if (imageFormat === "webp") pipeline = pipeline.webp({ quality: 90 });
  else pipeline = pipeline.png();

  const outBuf = await pipeline.toBuffer();
  return {
    success: true,
    width: canvasWidth,
    height: canvasHeight,
    mimeType,
    worldBounds: targetRect,
    base64: outBuf.toString("base64"),
    offlineFallback: true,
  };
}
