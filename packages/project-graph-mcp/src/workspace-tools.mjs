import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { FluxGraphMcpError, tryHoldProject } from "./ownership-bridge.mjs";
import { detectPrgFormat } from "./sqlite-table-tools.mjs";

const DEFAULT_USER_WORKSPACE = "D:\\Library Files D\\flux graph";
const IGNORED_DIRS = new Set([".git", ".flux-graph", "node_modules", "dist", "target", "__pycache__"]);

function resolveWorkspaceRoot(workspacePath) {
  const candidate =
    typeof workspacePath === "string" && workspacePath.trim()
      ? workspacePath.trim()
      : existsSync(DEFAULT_USER_WORKSPACE)
        ? DEFAULT_USER_WORKSPACE
        : null;
  if (!candidate) {
    throw new FluxGraphMcpError("INVALID_INPUT", "workspacePath is required.");
  }
  const resolved = resolve(candidate);
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new FluxGraphMcpError("WORKSPACE_NOT_FOUND", `Workspace directory not found: ${resolved}`);
  }
  return resolved;
}

function collectPrgFiles(dir, rootDir, out = [], maxFiles = 300) {
  if (out.length >= maxFiles) return out;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (out.length >= maxFiles) break;
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectPrgFiles(full, rootDir, out, maxFiles);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".prg")) {
      out.push({
        absPath: full,
        relPath: relative(rootDir, full).replace(/\\/g, "/"),
      });
    }
  }
  return out;
}

export async function workspaceListProjects(args = {}) {
  const root = resolveWorkspaceRoot(args.workspacePath);
  const checkOpenStatus = args.checkOpenStatus !== false;
  const files = collectPrgFiles(root, root, [], Math.min(500, Math.max(1, Number(args.limit) || 200)));

  const results = [];
  for (const file of files) {
    const format = detectPrgFormat(file.absPath);
    let stat;
    try {
      stat = statSync(file.absPath);
    } catch {
      continue;
    }

    const item = {
      absPath: file.absPath,
      relPath: file.relPath,
      format,
      sizeBytes: stat.size,
      mtimeMs: Math.trunc(stat.mtimeMs),
    };

    if (format === "v3_sqlite") {
      try {
        const db = new DatabaseSync(file.absPath, { readOnly: true });
        try {
          db.exec("PRAGMA busy_timeout = 1500;");
          const docIdRow = db.prepare("SELECT value FROM metadata WHERE key IN ('docId', 'doc_id') LIMIT 1").get();
          const revRow = db.prepare("SELECT value FROM metadata WHERE key = 'revision'").get();
          const rowCount = db.prepare("SELECT COUNT(*) AS cnt FROM entities WHERE is_row = 1").get();
          const colCount = db.prepare("SELECT COUNT(*) AS cnt FROM table_columns").get();
          item.docId = docIdRow ? String(docIdRow.value) : null;
          item.revision = revRow ? Number(revRow.value) : null;
          item.rowCount = Number(rowCount?.cnt ?? 0);
          item.columnCount = Number(colCount?.cnt ?? 0);
        } finally {
          db.close();
        }
      } catch {}
    }

    if (checkOpenStatus && files.length <= 50) {
      try {
        const probe = await tryHoldProject(file.absPath);
        if (probe.status === "busy") {
          item.isOpenInDesktop = true;
          item.ownerKind = probe.owner?.kind ?? "unknown";
        } else {
          item.isOpenInDesktop = false;
          await probe.release();
        }
      } catch {
        item.isOpenInDesktop = false;
      }
    }

    results.push(item);
  }

  return {
    workspaceRoot: root,
    hasWorkspaceIndex: existsSync(join(root, ".flux-graph", "index.sqlite")),
    totalProjects: results.length,
    projects: results,
  };
}

export async function workspaceSearchFts(args = {}) {
  const root = resolveWorkspaceRoot(args.workspacePath);
  const query = String(args.query ?? "").trim();
  if (!query) {
    throw new FluxGraphMcpError("INVALID_INPUT", "query must not be empty.");
  }
  const limit = Math.max(1, Math.min(200, Math.trunc(Number(args.limit) || 40)));
  const indexPath = join(root, ".flux-graph", "index.sqlite");

  if (existsSync(indexPath)) {
    const db = new DatabaseSync(indexPath, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout = 3000;");
      let hits = [];
      try {
        hits = db
          .prepare(
            `SELECT d.doc_id, d.rel_path, d.folder_path, d.title, e.uuid, e.kind, e.text, e.details_plain
             FROM entities_fts f
             JOIN entities e ON e.doc_id = f.doc_id AND e.uuid = f.uuid
             JOIN docs d ON d.doc_id = f.doc_id
             WHERE entities_fts MATCH ?
             LIMIT ?`,
          )
          .all(query, limit);
      } catch {
        hits = [];
      }
      if (hits.length === 0) {
        const like = `%${query}%`;
        hits = db
          .prepare(
            `SELECT d.doc_id, d.rel_path, d.folder_path, d.title, e.uuid, e.kind, e.text, e.details_plain
             FROM entities e
             JOIN docs d ON d.doc_id = e.doc_id
             WHERE e.is_row = 1 AND (e.text LIKE ? OR e.details_plain LIKE ?)
             ORDER BY e.updated_at DESC
             LIMIT ?`,
          )
          .all(like, like, limit);
      }
      return {
        workspaceRoot: root,
        source: "workspace_index",
        count: hits.length,
        hits: hits.map((h) => ({
          docId: String(h.doc_id),
          relPath: String(h.rel_path),
          absPath: join(root, String(h.rel_path)),
          folderPath: String(h.folder_path),
          title: String(h.title),
          uuid: String(h.uuid),
          kind: String(h.kind),
          text: String(h.text ?? ""),
          detailsPlain: String(h.details_plain ?? ""),
        })),
      };
    } finally {
      db.close();
    }
  }

  // Fallback: scan v3_sqlite .prg files directly
  const files = collectPrgFiles(root, root, [], 100);
  const hits = [];
  const like = `%${query}%`;
  for (const file of files) {
    if (hits.length >= limit) break;
    if (detectPrgFormat(file.absPath) !== "v3_sqlite") continue;
    const db = new DatabaseSync(file.absPath, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout = 1500;");
      const rows = db
        .prepare(
          `SELECT uuid, kind, text, details_plain
           FROM entities
           WHERE is_row = 1 AND (text LIKE ? OR details_plain LIKE ?)
           ORDER BY updated_at DESC
           LIMIT ?`,
        )
        .all(like, like, limit - hits.length);
      for (const r of rows) {
        hits.push({
          relPath: file.relPath,
          absPath: file.absPath,
          uuid: String(r.uuid),
          kind: String(r.kind),
          text: String(r.text ?? ""),
          detailsPlain: String(r.details_plain ?? ""),
        });
      }
    } catch {
    } finally {
      db.close();
    }
  }

  return {
    workspaceRoot: root,
    source: "direct_prg_scan",
    count: hits.length,
    hits,
  };
}

export async function workspaceTableOverview(args = {}) {
  const root = resolveWorkspaceRoot(args.workspacePath);
  const indexPath = join(root, ".flux-graph", "index.sqlite");
  if (!existsSync(indexPath)) {
    throw new FluxGraphMcpError(
      "WORKSPACE_INDEX_NOT_FOUND",
      `Workspace index not found at ${indexPath}. Open the folder as a Workspace in Flux Graph first, or use workspace_list_projects + table_get_schema per .prg file.`,
    );
  }

  const db = new DatabaseSync(indexPath, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 3000;");
    const docs = db
      .prepare("SELECT doc_id, rel_path, folder_path, title, mtime_ms, file_size, revision, format_version FROM docs ORDER BY rel_path ASC")
      .all()
      .map((d) => ({
        docId: String(d.doc_id),
        relPath: String(d.rel_path),
        absPath: join(root, String(d.rel_path)),
        folderPath: String(d.folder_path),
        title: String(d.title),
        revision: Number(d.revision ?? 1),
        formatVersion: String(d.format_version ?? "3.0.0"),
      }));

    const columns = db
      .prepare("SELECT canonical_key, name, type, is_shared, config_json FROM workspace_columns ORDER BY is_shared DESC, name ASC")
      .all()
      .map((c) => ({
        canonicalKey: String(c.canonical_key),
        name: String(c.name),
        type: String(c.type),
        isShared: Number(c.is_shared ?? 0) !== 0,
        config: (() => {
          try {
            return JSON.parse(String(c.config_json ?? "{}"));
          } catch {
            return {};
          }
        })(),
      }));

    const views = db
      .prepare("SELECT id, name, type, position, scope_json, config_json FROM workspace_views ORDER BY position ASC")
      .all()
      .map((v) => ({
        id: String(v.id),
        name: String(v.name),
        type: String(v.type),
        position: Number(v.position ?? 0),
        scope: (() => {
          try {
            return JSON.parse(String(v.scope_json ?? '{"kind":"all","paths":[]}'));
          } catch {
            return { kind: "all", paths: [] };
          }
        })(),
        config: (() => {
          try {
            return JSON.parse(String(v.config_json ?? "{}"));
          } catch {
            return {};
          }
        })(),
      }));

    return {
      workspaceRoot: root,
      indexPath,
      docCount: docs.length,
      docs,
      columns,
      views,
    };
  } finally {
    db.close();
  }
}
