import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createFluxGraphMcpServer } from "../src/mcp.mjs";
import { invokeCanvasTool, invokeOpenProjectTcp } from "../src/ownership-bridge.mjs";
import {
  tableAddColumn,
  tableCreateRow,
  tableDeleteColumn,
  tableGetSchema,
  tableManageView,
  tableQueryRows,
  tableUpdateCells,
  tableUpdateColumn,
} from "../src/sqlite-table-tools.mjs";
import { canvasArrangeEntities, canvasEditSection, canvasManageEdges } from "../src/sqlite-canvas-tools.mjs";
import { workspaceListProjects, workspaceSearchFts, workspaceTableOverview } from "../src/workspace-tools.mjs";

const MCP_ENTRY = resolve(fileURLToPath(new URL("../src/mcp.mjs", import.meta.url)));
const tempDirs = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function createTempDir(prefix = "fg-mcp-test-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createMinimalV3Prg(filePath, options = {}) {
  const db = new DatabaseSync(filePath);
  try {
    db.exec(`
      PRAGMA user_version = 3;
      PRAGMA foreign_keys = ON;
      CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE entities (
        uuid TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        parent_section_uuid TEXT,
        text TEXT NOT NULL DEFAULT '',
        details_json TEXT NOT NULL DEFAULT '[]',
        details_plain TEXT NOT NULL DEFAULT '',
        x REAL NOT NULL DEFAULT 0,
        y REAL NOT NULL DEFAULT 0,
        w REAL NOT NULL DEFAULT 100,
        h REAL NOT NULL DEFAULT 50,
        props_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        is_row INTEGER NOT NULL DEFAULT 1,
        sort_order INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE entity_rtree_map (
        rtree_id INTEGER PRIMARY KEY AUTOINCREMENT,
        uuid TEXT UNIQUE NOT NULL REFERENCES entities(uuid) ON DELETE CASCADE
      );
      CREATE VIRTUAL TABLE entities_rtree USING rtree(id, min_x, max_x, min_y, max_y);
      CREATE VIRTUAL TABLE entities_fts USING fts5(uuid UNINDEXED, text, details_plain, tokenize='unicode61');
      CREATE TABLE edges (
        uuid TEXT PRIMARY KEY, kind TEXT NOT NULL, source_uuid TEXT NOT NULL, target_uuid TEXT NOT NULL,
        text TEXT NOT NULL DEFAULT '', props_json TEXT NOT NULL DEFAULT '{}', sort_order INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE associations (
        uuid TEXT PRIMARY KEY, kind TEXT NOT NULL, member_uuids_json TEXT NOT NULL,
        props_json TEXT NOT NULL DEFAULT '{}', sort_order INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE table_columns (
        id TEXT PRIMARY KEY, canonical_key TEXT NOT NULL, name TEXT NOT NULL,
        type TEXT NOT NULL, position INTEGER NOT NULL, config_json TEXT NOT NULL DEFAULT '{}'
      );
      CREATE TABLE table_views (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL,
        deletable INTEGER NOT NULL DEFAULT 1, position INTEGER NOT NULL, config_json TEXT NOT NULL
      );
      CREATE TABLE cell_values (
        entity_uuid TEXT NOT NULL REFERENCES entities(uuid) ON DELETE CASCADE,
        col_id TEXT NOT NULL REFERENCES table_columns(id) ON DELETE CASCADE,
        canonical_key TEXT NOT NULL, val_type TEXT NOT NULL, val_text TEXT, val_num REAL, val_date TEXT, val_json TEXT,
        PRIMARY KEY (entity_uuid, col_id)
      );
      CREATE TABLE cell_multi_options (
        entity_uuid TEXT NOT NULL REFERENCES entities(uuid) ON DELETE CASCADE,
        col_id TEXT NOT NULL REFERENCES table_columns(id) ON DELETE CASCADE,
        option_id TEXT NOT NULL, option_name TEXT NOT NULL,
        PRIMARY KEY (entity_uuid, col_id, option_id)
      );
      CREATE TABLE formula_cache (
        entity_uuid TEXT NOT NULL REFERENCES entities(uuid) ON DELETE CASCADE,
        col_id TEXT NOT NULL REFERENCES table_columns(id) ON DELETE CASCADE,
        canonical_key TEXT NOT NULL, kind TEXT NOT NULL, display_text TEXT NOT NULL DEFAULT '',
        val_num REAL, val_date_ms INTEGER, val_json TEXT, is_volatile INTEGER NOT NULL DEFAULT 0, computed_day TEXT,
        PRIMARY KEY (entity_uuid, col_id)
      );
      CREATE TABLE attachments (
        id TEXT PRIMARY KEY, mime TEXT NOT NULL, width INTEGER, height INTEGER,
        size_bytes INTEGER NOT NULL, thumb_blob BLOB, data_blob BLOB NOT NULL
      );
      CREATE TABLE history_ops (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, tx_id TEXT NOT NULL, label TEXT NOT NULL DEFAULT '',
        undo_ops_json TEXT NOT NULL, redo_ops_json TEXT NOT NULL, created_at INTEGER NOT NULL
      );
    `);

    const docId = options.docId ?? "doc-test-1";
    const insertMeta = db.prepare("INSERT INTO metadata(key, value) VALUES (?, ?)");
    insertMeta.run("schema_version", "3");
    insertMeta.run("docId", docId);
    insertMeta.run("format_version", "3.0.0");
    insertMeta.run("revision", "1");
    insertMeta.run("tags_json", "[]");
    insertMeta.run("references_json", '{"sections":{},"files":[]}');
    insertMeta.run("table_meta_json", JSON.stringify({ activeViewId: "view_default", systemColumnNames: {} }));

    db.prepare(
      "INSERT INTO table_views(id, name, type, deletable, position, config_json) VALUES (?, ?, ?, 0, 0, ?)",
    ).run("view_default", "默认表格", "table", JSON.stringify({ visibleColumnIds: ["name", "updatedAt"] }));

    if (options.includeProtectedSrCol) {
      db.prepare(
        "INSERT INTO table_columns(id, canonical_key, name, type, position, config_json) VALUES (?, ?, ?, ?, 0, ?)",
      ).run("col_sr_mastery", "role:sr:mastery", "掌握程度", "select", JSON.stringify({ protectedRole: "mastery", options: [] }));
    }
  } finally {
    db.close();
  }
}

describe("project-graph-mcp", () => {
  it("performs stdio MCP initialize and tools/list handshake", async () => {
    const child = spawn(process.execPath, [MCP_ENTRY], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    const responses = [];
    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) responses.push(JSON.parse(line));
      }
    });

    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
    child.stdin.end();

    const exitCode = await new Promise((resolveExit) => child.once("close", resolveExit));
    assert.equal(exitCode, 0);
    assert.equal(responses.length, 2);
    assert.equal(responses[0].id, 1);
    assert.equal(responses[0].result.serverInfo.name, "flux-graph");

    const tools = responses[1].result.tools;
    assert.equal(tools.length, 57);
    assert.ok(tools.some((t) => t.name === "app_status"));
    assert.ok(tools.some((t) => t.name === "capture_canvas_image"));
    assert.ok(tools.some((t) => t.name === "create_section"));
    assert.ok(tools.some((t) => t.name === "create_sections"));
    assert.ok(tools.some((t) => t.name === "edit_section"));
    assert.ok(tools.some((t) => t.name === "delete_edges"));
    assert.ok(tools.some((t) => t.name === "move_entities"));
    assert.ok(tools.some((t) => t.name === "set_object_details"));
    assert.ok(tools.some((t) => t.name === "canvas_edit_section"));
    assert.ok(tools.some((t) => t.name === "get_all_nodes" && t.inputSchema.required.includes("projectPath")));
    assert.ok(tools.some((t) => t.name === "table_query_rows"));
    assert.ok(tools.some((t) => t.name === "table_update_cells"));
    assert.ok(tools.some((t) => t.name === "workspace_list_projects"));
  });

  it("supports full multi-dimensional table schema, rows, cells, columns, and views lifecycle", async () => {
    const dir = createTempDir();
    const prgPath = join(dir, "table-demo.prg");
    createMinimalV3Prg(prgPath, { includeProtectedSrCol: true });

    const priorityCol = await tableAddColumn({
      projectPath: prgPath,
      name: "优先级",
      type: "select",
      options: [{ name: "高", color: "rose" }, "中"],
    });
    assert.ok(priorityCol.column.id.startsWith("col_"));
    assert.equal(priorityCol.column.options.length, 2);

    const tagsCol = await tableAddColumn({
      projectPath: prgPath,
      name: "标签",
      type: "multi_select",
      options: ["SQLite", "MCP"],
    });

    const scoreCol = await tableAddColumn({
      projectPath: prgPath,
      name: "评分",
      type: "number",
    });

    const row1 = await tableCreateRow({
      projectPath: prgPath,
      primaryText: "节点 A",
      cells: {
        优先级: "高",
        标签: ["SQLite", "新增标签"],
        评分: 95,
      },
    });
    assert.ok(row1.uuid);

    const queried = await tableQueryRows({ projectPath: prgPath, search: "节点" });
    assert.equal(queried.totalCount, 1);
    assert.equal(queried.rows[0].primaryText, "节点 A");
    assert.equal(queried.rows[0].cellDisplay[priorityCol.column.id].name, "高");
    assert.equal(queried.rows[0].cellDisplay[tagsCol.column.id].length, 2);
    assert.equal(queried.rows[0].cells[scoreCol.column.id], 95);

    const updated = await tableUpdateCells({
      projectPath: prgPath,
      updates: [
        {
          uuid: row1.uuid,
          primaryText: "节点 A-已修改",
          cells: {
            优先级: "中",
            评分: 100,
          },
        },
      ],
    });
    assert.equal(updated.updatedCount, 1);

    const afterUpdate = await tableQueryRows({ projectPath: prgPath });
    assert.equal(afterUpdate.rows[0].primaryText, "节点 A-已修改");
    assert.equal(afterUpdate.rows[0].cellDisplay[priorityCol.column.id].name, "中");
    assert.equal(afterUpdate.rows[0].cells[scoreCol.column.id], 100);

    await tableUpdateColumn({
      projectPath: prgPath,
      columnId: tagsCol.column.id,
      name: "主题标签",
      renameOptions: { SQLite: "SQLite v3" },
    });

    const afterColRename = await tableQueryRows({ projectPath: prgPath });
    assert.ok(afterColRename.columns.some((c) => c.name === "主题标签"));
    assert.ok(afterColRename.rows[0].cellDisplay[tagsCol.column.id].some((o) => o.name === "SQLite v3"));

    const kanbanView = await tableManageView({
      projectPath: prgPath,
      action: "create",
      name: "进度看板",
      type: "kanban",
      configPatch: { kanban: { groupByColumnId: priorityCol.column.id } },
    });
    await tableManageView({ projectPath: prgPath, action: "set_active", viewId: kanbanView.view.id });
    const schemaAfterView = await tableGetSchema({ projectPath: prgPath });
    assert.equal(schemaAfterView.activeViewId, kanbanView.view.id);
    assert.equal(schemaAfterView.views.length, 2);

    await assert.rejects(
      () => tableDeleteColumn({ projectPath: prgPath, columnId: "col_sr_mastery" }),
      (err) => err.code === "PROTECTED_COLUMN",
    );

    await assert.rejects(
      () => tableManageView({ projectPath: prgPath, action: "delete", viewId: "view_default" }),
      (err) => err.code === "PROTECTED_VIEW",
    );

    await tableDeleteColumn({ projectPath: prgPath, columnId: scoreCol.column.id });
    const finalSchema = await tableGetSchema({ projectPath: prgPath });
    assert.ok(!finalSchema.columns.some((c) => c.id === scoreCol.column.id));
  });

  it("invokes closed-project canvas tools via Flux Graph CLI and live TCP bridge", async () => {
    const dir = createTempDir();
    const prgPath = join(dir, "canvas-demo.prg");
    createMinimalV3Prg(prgPath);

    await tableCreateRow({
      projectPath: prgPath,
      primaryText: "Hello MCP Canvas",
    });

    const allNodes = await invokeCanvasTool("get_all_nodes", { projectPath: prgPath });
    assert.equal(allNodes.objects.length, 1);
    assert.equal(allNodes.objects[0].text, "Hello MCP Canvas");

    const ref = allNodes.objects[0].ref;
    await invokeCanvasTool("edit_text_node", {
      projectPath: prgPath,
      ref,
      data: { text: "Edited via MCP" },
    });

    const afterEdit = await invokeCanvasTool("get_all_nodes", { projectPath: prgPath });
    assert.equal(afterEdit.objects[0].text, "Edited via MCP");

    await invokeCanvasTool("breadth_expand_node", {
      projectPath: prgPath,
      ref,
      texts: ["Child 1", "Child 2"],
    });
    const afterExpand = await invokeCanvasTool("get_all_nodes", { projectPath: prgPath });
    assert.ok(afterExpand.objects.length >= 5);

    await assert.rejects(
      () => invokeCanvasTool("create_text_node", { projectPath: prgPath, text: "Requires viewport" }),
      (err) => err.code === "PROJECT_MUST_BE_OPEN",
    );

    const secRow = await tableCreateRow({
      projectPath: prgPath,
      primaryText: "原分组",
      kind: "section",
    });
    const aRow = await tableCreateRow({ projectPath: prgPath, primaryText: "A" });
    const bRow = await tableCreateRow({ projectPath: prgPath, primaryText: "B" });
    await canvasManageEdges({
      projectPath: prgPath,
      createEdges: [{ sourceUuid: aRow.uuid, targetUuid: bRow.uuid }],
    });
    await canvasArrangeEntities({
      projectPath: prgPath,
      positions: [
        { uuid: aRow.uuid, x: 100, y: 100 },
        { uuid: bRow.uuid, x: 300, y: 100 },
      ],
    });
    const secUpdated = await canvasEditSection({
      projectPath: prgPath,
      sectionUuid: secRow.uuid,
      title: "新分组",
      childUuids: [aRow.uuid, bRow.uuid],
      bounds: { x: 80, y: 40, w: 400, h: 200 },
    });
    assert.equal(secUpdated.title, "新分组");
    assert.equal(secUpdated.childCount, 2);

    // Verify TCP Open Project Runtime Host bridge directly
    const mockServer = createServer((socket) => {
      let buf = "";
      socket.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        if (buf.includes("\n")) {
          const req = JSON.parse(buf.trim());
          socket.end(`${JSON.stringify({ ok: true, value: { echoedTool: req.toolName, path: req.projectPath } })}\n`);
        }
      });
    });
    await new Promise((resolveListen) => mockServer.listen(0, "127.0.0.1", resolveListen));
    try {
      const { port } = mockServer.address();
      const tcpResult = await invokeOpenProjectTcp(`tcp://127.0.0.1:${port}`, {
        projectPath: prgPath,
        toolName: "get_selected_nodes",
        input: {},
      });
      assert.deepEqual(tcpResult, { echoedTool: "get_selected_nodes", path: prgPath });
    } finally {
      mockServer.close();
    }
  });

  it("discovers workspace .prg projects and searches via FTS/LIKE fallback", async () => {
    const wsDir = createTempDir("fg-ws-");
    const subDir = join(wsDir, "notes");
    mkdirSync(subDir, { recursive: true });
    const prgPath = join(subDir, "mindmap.prg");
    createMinimalV3Prg(prgPath, { docId: "doc-ws-1" });

    await tableCreateRow({ projectPath: prgPath, primaryText: "多维表格架构重构" });

    const listed = await workspaceListProjects({ workspacePath: wsDir, checkOpenStatus: false });
    assert.equal(listed.totalProjects, 1);
    assert.equal(listed.projects[0].relPath, "notes/mindmap.prg");
    assert.equal(listed.projects[0].format, "v3_sqlite");
    assert.equal(listed.projects[0].rowCount, 1);

    const hits = await workspaceSearchFts({ workspacePath: wsDir, query: "多维表格" });
    assert.equal(hits.count, 1);
    assert.equal(hits.hits[0].text, "多维表格架构重构");

    await assert.rejects(
      () => workspaceTableOverview({ workspacePath: wsDir }),
      (err) => err.code === "WORKSPACE_INDEX_NOT_FOUND",
    );

    const server = createFluxGraphMcpServer();
    const errRes = await server.handleMessage({
      jsonrpc: "2.0",
      id: 99,
      method: "tools/call",
      params: { name: "table_get_schema", arguments: { projectPath: join(wsDir, "missing.prg") } },
    });
    assert.equal(errRes.result.isError, true);
    assert.ok(errRes.result.content[0].text.includes("PROJECT_NOT_FOUND"));

    // Verify CLI built-in new closed tools (create_section, edit_section, move_entities, set_object_details, create_edges, delete_edges)
    const secCreated = await invokeCanvasTool("create_section", {
      projectPath: prgPath,
      title: "CLI Section",
      x: 50,
      y: 50,
      w: 300,
      h: 200,
    });
    assert.equal(secCreated.text, "CLI Section");
    const editedSec = await invokeCanvasTool("edit_section", {
      projectPath: prgPath,
      ref: secCreated.ref,
      title: "CLI Section Renamed",
    });
    assert.equal(editedSec.text, "CLI Section Renamed");
    await invokeCanvasTool("set_object_details", {
      projectPath: prgPath,
      ref: secCreated.ref,
      markdown: "Details from CLI",
    });
    const details = await invokeCanvasTool("get_object_details", {
      projectPath: prgPath,
      refs: [secCreated.ref],
    });
    assert.equal(details[0].detailsMarkdown, "Details from CLI");
  });

  it("fast-paths closed SQLite read tools, renders headless capture_canvas_image, and times out stalled TCP sockets", async () => {
    const dir = createTempDir("fg-fast-");
    const prgPath = join(dir, "sketch.prg");
    createMinimalV3Prg(prgPath, { docId: "doc-fast-1" });

    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(prgPath);
    try {
      db.prepare(
        `INSERT INTO entities(uuid, kind, parent_section_uuid, text, details_json, details_plain, x, y, w, h, props_json, created_at, updated_at, is_row, sort_order)
         VALUES (?, 'text', NULL, 'Root Sketch', '[{"type":"p","children":[{"text":"Hello MD"}]}]', 'Hello MD', 100, 100, 160, 60, '{}', 1, 1, 1, 0)`,
      ).run("u-root");
      db.prepare(
        `INSERT INTO entities(uuid, kind, parent_section_uuid, text, details_json, details_plain, x, y, w, h, props_json, created_at, updated_at, is_row, sort_order)
         VALUES (?, 'text', NULL, 'Child Note', '[]', '', 360, 100, 140, 60, '{}', 1, 1, 1, 1)`,
      ).run("u-child");
      db.prepare(
        `INSERT INTO entities(uuid, kind, parent_section_uuid, text, details_json, details_plain, x, y, w, h, props_json, created_at, updated_at, is_row, sort_order)
         VALUES (?, 'pen_stroke', NULL, '', '[]', '', 100, 220, 120, 40, ?, 1, 1, 0, 2)`,
      ).run(
        "u-pen",
        JSON.stringify({
          color: [255, 80, 80, 1],
          width: 4,
          segments: [
            { x: 100, y: 220, pressure: 0.5 },
            { x: 220, y: 260, pressure: 0.5 },
          ],
        }),
      );
      db.prepare(
        `INSERT INTO edges(uuid, kind, source_uuid, target_uuid, text, props_json, sort_order)
         VALUES (?, 'line', 'u-root', 'u-child', 'links', '{}', 0)`,
      ).run("u-edge");
    } finally {
      db.close();
    }

    const server = createFluxGraphMcpServer();

    const allRes = await server.handleMessage({
      jsonrpc: "2.0",
      id: 201,
      method: "tools/call",
      params: { name: "get_all_nodes", arguments: { projectPath: prgPath } },
    });
    assert.equal(allRes.result.isError, undefined);
    const parsedAll = JSON.parse(allRes.result.content[0].text);
    assert.equal(parsedAll.objects.length, 3); // 2 text + 1 edge, pen_stroke omitted
    assert.equal(parsedAll.penStrokeSummary.count, 1);
    assert.equal(parsedAll.penStrokeSummary.clusters, undefined);

    const clusterRes = await server.handleMessage({
      jsonrpc: "2.0",
      id: 2011,
      method: "tools/call",
      params: { name: "get_all_nodes", arguments: { projectPath: prgPath, clusterPenStrokes: true } },
    });
    assert.equal(clusterRes.result.isError, undefined);
    const parsedClustered = JSON.parse(clusterRes.result.content[0].text);
    assert.equal(parsedClustered.penStrokeSummary.clusters.length, 1);
    assert.equal(parsedClustered.penStrokeSummary.clusters[0].count, 1);
    assert.deepEqual(parsedClustered.penStrokeSummary.clusters[0].bounds, { x: 100, y: 220, width: 120, height: 40 });
    assert.equal(parsedClustered.penStrokeSummary.clusters[0].refs.length, 1);

    const rootObj = parsedAll.objects.find((o) => o.uuid === "u-root");
    const detRes = await server.handleMessage({
      jsonrpc: "2.0",
      id: 202,
      method: "tools/call",
      params: { name: "get_object_details", arguments: { projectPath: prgPath, refs: [rootObj.ref] } },
    });
    const parsedDet = JSON.parse(detRes.result.content[0].text);
    assert.equal(parsedDet[0].detailsMarkdown, "Hello MD");

    const searchRes = await server.handleMessage({
      jsonrpc: "2.0",
      id: 203,
      method: "tools/call",
      params: { name: "search_text_nodes_by_regex", arguments: { projectPath: prgPath, regex: "^Root" } },
    });
    assert.equal(JSON.parse(searchRes.result.content[0].text).length, 1);

    const childrenRes = await server.handleMessage({
      jsonrpc: "2.0",
      id: 204,
      method: "tools/call",
      params: { name: "get_children", arguments: { projectPath: prgPath, ref: rootObj.ref } },
    });
    assert.equal(JSON.parse(childrenRes.result.content[0].text)[0].text, "Child Note");

    const capRes = await server.handleMessage({
      jsonrpc: "2.0",
      id: 205,
      method: "tools/call",
      params: { name: "capture_canvas_image", arguments: { projectPath: prgPath, scope: "all", format: "webp" } },
    });
    assert.equal(capRes.result.isError, undefined);
    assert.equal(capRes.result.content[0].type, "image");
    assert.equal(capRes.result.content[0].mimeType, "image/webp");
    assert.ok(capRes.result.content[0].data.length > 50);
    const capMeta = JSON.parse(capRes.result.content[1].text);
    assert.equal(capMeta.offlineFallback, true);

    // Timeout test against silent TCP socket
    const silentServer = createServer(() => {});
    await new Promise((resolveListen) => silentServer.listen(0, "127.0.0.1", resolveListen));
    try {
      const { port } = silentServer.address();
      await assert.rejects(
        () =>
          invokeOpenProjectTcp(
            `tcp://127.0.0.1:${port}`,
            { projectPath: prgPath, toolName: "get_all_nodes", input: {} },
            { timeoutMs: 150 },
          ),
        (err) => err.code === "RUNTIME_HOST_UNAVAILABLE",
      );
    } finally {
      silentServer.close();
    }
  });
});
