import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FluxGraphMcpError,
  invokeAppControl,
  invokeCanvasTool,
  invokeOpenProjectTcp,
  loadBuiltInCanvasToolCatalog,
  tryHoldProject,
} from "./ownership-bridge.mjs";
import {
  tableAddColumn,
  tableCreateRow,
  tableDeleteColumn,
  tableGetSchema,
  tableManageView,
  tableQueryRows,
  tableUpdateCells,
  tableUpdateColumn,
} from "./sqlite-table-tools.mjs";
import {
  canvasArrangeEntities,
  canvasEditSection,
  canvasManageEdges,
} from "./sqlite-canvas-tools.mjs";
import {
  sqliteCaptureCanvasImage,
  sqliteGetAllNodes,
  sqliteGetChildren,
  sqliteGetObjectDetails,
  sqliteGetParents,
  sqliteSearchTextNodesByRegex,
} from "./sqlite-canvas-fast.mjs";
import {
  workspaceListProjects,
  workspaceSearchFts,
  workspaceTableOverview,
} from "./workspace-tools.mjs";

const PROTOCOL_VERSION = "2024-11-05";
const SERVER_INFO = {
  name: "flux-graph",
  version: "1.0.0",
};

function sanitizeJsonSchemaForMcp(schema) {
  if (!schema || typeof schema !== "object") return { type: "object", properties: {} };
  const copy = structuredClone(schema);
  delete copy.$schema;
  return copy;
}

const LIVE_ONLY_CANVAS_TOOLS = new Set([
  "delete_selected_nodes",
  "select_objects",
  "get_selected_nodes",
  "get_selected_refs",
  "sort_selected_nodes_by_y",
  "sort_selected_nodes_by_x",
  "create_text_node",
  "generate_node_tree_by_text",
  "get_nodes_in_viewport",
  "search_and_add_image_node",
  "get_viewport_state",
  "set_viewport",
]);

const FAST_CLOSED_SQLITE_TOOLS = {
  get_all_nodes: sqliteGetAllNodes,
  get_object_details: sqliteGetObjectDetails,
  search_text_nodes_by_regex: sqliteSearchTextNodesByRegex,
  get_children: sqliteGetChildren,
  get_parents: sqliteGetParents,
  capture_canvas_image: sqliteCaptureCanvasImage,
};

const TABLE_TOOLS_COVERED_BY_SQLITE = new Set([
  "table_get_schema",
  "table_query_rows",
  "table_update_cells",
  "table_create_row",
  "table_add_column",
  "table_update_column",
  "table_delete_column",
  "table_manage_view",
]);

function buildCanvasTools() {
  const catalog = loadBuiltInCanvasToolCatalog();
  return catalog
    .filter((entry) => !TABLE_TOOLS_COVERED_BY_SQLITE.has(entry.name))
    .map((entry) => {
      const baseSchema = sanitizeJsonSchemaForMcp(entry.inputSchema);
      const properties = {
        projectPath: {
          type: "string",
          description:
            "Absolute path to the target .prg file. Routed live to an open Flux Graph window if open, or executed against the file on disk if closed.",
        },
        ...(baseSchema.properties ?? {}),
      };
      const required = ["projectPath", ...(Array.isArray(baseSchema.required) ? baseSchema.required : [])];
      const scopeTag =
        entry.name === "capture_canvas_image"
          ? "[Canvas · Live + Closed (v3 SQLite)]"
          : LIVE_ONLY_CANVAS_TOOLS.has(entry.name)
            ? "[Canvas · Live Open Window]"
            : "[Canvas · Live + Closed]";
      const fastClosedHandler = FAST_CLOSED_SQLITE_TOOLS[entry.name];
      return {
        name: entry.name,
        description: `${scopeTag} ${entry.description}`,
        inputSchema: {
          type: "object",
          properties,
          required: [...new Set(required)],
        },
        handler: (args) => invokeCanvasTool(entry.name, args, fastClosedHandler ? { fastClosedHandler } : undefined),
      };
    });
}

async function routeTableTool(toolName, sqliteFallback, args = {}) {
  const probe = await tryHoldProject(args.projectPath);
  if (probe.status === "busy" && probe.owner?.kind === "connectable") {
    const { projectPath: _p, ...input } = args;
    try {
      return await invokeOpenProjectTcp(probe.owner.endpoint, {
        projectPath: probe.canonicalPath,
        toolName,
        input,
      });
    } catch (err) {
      if (err instanceof FluxGraphMcpError && err.code === "TOOL_EXECUTION_FAILED") {
        // Fallback to fast read-only SQLite when connected to an older release desktop binary without live table tools.
        return await sqliteFallback(args);
      }
      throw err;
    }
  }
  if (probe.status === "acquired") {
    await probe.release();
  }
  return await sqliteFallback(args);
}

function buildTableAndWorkspaceTools() {
  const projectPathProp = {
    type: "string",
    description: "Absolute path to the .prg v3.0.0 SQLite file.",
  };

  return [
    {
      name: "app_status",
      description:
        "[App] Check whether Flux Graph desktop is running and list open windows and currently open .prg project paths.",
      inputSchema: { type: "object", properties: {} },
      handler: () => invokeAppControl({ action: "app_status" }),
    },
    {
      name: "app_open_project",
      description:
        "[App] Open a .prg file in the running Flux Graph desktop window (or focus it if already open).",
      inputSchema: {
        type: "object",
        properties: { projectPath: projectPathProp },
        required: ["projectPath"],
      },
      handler: (args) => invokeAppControl({ action: "app_open_project", projectPath: args.projectPath }),
    },
    {
      name: "app_focus_project",
      description: "[App] Bring the Flux Graph window/tab holding a .prg file to focus.",
      inputSchema: {
        type: "object",
        properties: { projectPath: projectPathProp },
        required: ["projectPath"],
      },
      handler: (args) => invokeAppControl({ action: "app_focus_project", projectPath: args.projectPath }),
    },
    {
      name: "app_save_project",
      description: "[App] Trigger save + history snapshot on a currently open .prg file in Flux Graph desktop.",
      inputSchema: {
        type: "object",
        properties: { projectPath: projectPathProp },
        required: ["projectPath"],
      },
      handler: (args) => invokeAppControl({ action: "app_save_project", projectPath: args.projectPath }),
    },
    {
      name: "app_close_project",
      description: "[App] Close a currently open .prg tab in Flux Graph desktop (optionally saving first).",
      inputSchema: {
        type: "object",
        properties: {
          projectPath: projectPathProp,
          saveFirst: { type: "boolean", description: "Save before closing (default false)." },
        },
        required: ["projectPath"],
      },
      handler: (args) =>
        invokeAppControl({ action: "app_close_project", projectPath: args.projectPath, saveFirst: Boolean(args.saveFirst) }),
    },
    {
      name: "workspace_list_projects",
      description:
        "[Workspace] List .prg files in a Flux Graph workspace directory (defaults to D:\\Library Files D\\flux graph if omitted), including format, row/column counts, and whether each file is currently open in Flux Graph desktop.",
      inputSchema: {
        type: "object",
        properties: {
          workspacePath: { type: "string", description: "Workspace folder path (optional)." },
          checkOpenStatus: { type: "boolean", description: "Probe live desktop ownership lock per file (default true when <= 50 files)." },
          limit: { type: "integer", minimum: 1, maximum: 500 },
        },
      },
      handler: workspaceListProjects,
    },
    {
      name: "workspace_search_fts",
      description:
        "[Workspace] Search nodes/text across a Flux Graph workspace (.flux-graph/index.sqlite FTS5 with CJK LIKE fallback, or direct .prg scan).",
      inputSchema: {
        type: "object",
        properties: {
          workspacePath: { type: "string", description: "Workspace folder path (optional)." },
          query: { type: "string", description: "Search keyword." },
          limit: { type: "integer", minimum: 1, maximum: 200 },
        },
        required: ["query"],
      },
      handler: workspaceSearchFts,
    },
    {
      name: "workspace_table_overview",
      description:
        "[Workspace] Inspect workspace-level .flux-graph/index.sqlite metadata: indexed docs, shared/aligned workspace columns, and workspace table views.",
      inputSchema: {
        type: "object",
        properties: {
          workspacePath: { type: "string", description: "Workspace folder path (optional)." },
        },
      },
      handler: workspaceTableOverview,
    },
    {
      name: "table_get_schema",
      description:
        "[Table] Read multi-dimensional table schema from a .prg v3.0.0 file: custom columns (types, options, formulas), views, activeViewId, and system column names.",
      inputSchema: {
        type: "object",
        properties: { projectPath: projectPathProp },
        required: ["projectPath"],
      },
      handler: (args) => routeTableTool("table_get_schema", tableGetSchema, args),
    },
    {
      name: "table_query_rows",
      description:
        "[Table] Query multi-dimensional table rows from a .prg v3.0.0 file, returning row uuids, primaryText, canvas positions, images, relations (outer/inner/parents/children), custom cell values, decoded select/multi_select labels, and cached formula values.",
      inputSchema: {
        type: "object",
        properties: {
          projectPath: projectPathProp,
          viewId: { type: "string" },
          search: { type: "string", description: "Case-insensitive filter across primaryText, details, uuid, and cell values." },
          kind: { type: "string", description: "Filter by entity kind (text, section, url, media, latex, etc.)." },
          offset: { type: "integer", minimum: 0 },
          limit: { type: "integer", minimum: 1, maximum: 500 },
          includeDetails: { type: "boolean" },
          includeRelations: { type: "boolean" },
        },
        required: ["projectPath"],
      },
      handler: (args) => routeTableTool("table_query_rows", tableQueryRows, args),
    },
    {
      name: "table_update_cells",
      description:
        "[Table] Batch update or clear custom cell values and/or row primaryText in a .prg v3.0.0 file (live window when supported, or closed SQLite). Accepts column id or unique column name, and select/multi_select option ids or names (auto-creating options by default).",
      inputSchema: {
        type: "object",
        properties: {
          projectPath: projectPathProp,
          updates: {
            type: "array",
            minItems: 1,
            items: {
              type: "object",
              properties: {
                uuid: { type: "string", description: "Row entity UUID (from table_query_rows)." },
                primaryText: { type: "string", description: "Optional new primary text for the row/node." },
                cells: {
                  type: "object",
                  description: "Map of columnId (or unique column name) -> value (string | number | string[] | null to clear).",
                },
              },
              required: ["uuid"],
            },
          },
          createMissingOptions: { type: "boolean", description: "Auto-create missing select/multi_select options (default true)." },
          touchUpdatedAt: { type: "boolean", description: "Refresh entity updatedAt timestamp (default true)." },
        },
        required: ["projectPath", "updates"],
      },
      handler: (args) => routeTableTool("table_update_cells", tableUpdateCells, args),
    },
    {
      name: "table_create_row",
      description:
        "[Table] Create a new row (TextNode or Section) with optional initial custom cell values in a .prg v3.0.0 file.",
      inputSchema: {
        type: "object",
        properties: {
          projectPath: projectPathProp,
          primaryText: { type: "string" },
          kind: { type: "string", enum: ["text", "section"] },
          parentSectionUuid: { type: ["string", "null"] },
          x: { type: "number" },
          y: { type: "number" },
          w: { type: "number" },
          h: { type: "number" },
          color: { type: "array", items: { type: "number" }, description: "[R,G,B,A]" },
          cells: { type: "object", description: "Initial cell values keyed by columnId or unique column name." },
          createMissingOptions: { type: "boolean" },
        },
        required: ["projectPath"],
      },
      handler: (args) =>
        routeTableTool(
          "table_create_row",
          tableCreateRow,
          args,
        ),
    },
    {
      name: "table_add_column",
      description:
        "[Table] Add a new custom column (text, number, date, select, multi_select, formula) to a .prg v3.0.0 multi-dimensional table.",
      inputSchema: {
        type: "object",
        properties: {
          projectPath: projectPathProp,
          name: { type: "string" },
          type: { type: "string", enum: ["text", "number", "date", "select", "multi_select", "formula"] },
          options: {
            type: "array",
            description: "Initial options for select/multi_select (strings or { name, color }).",
          },
          formula: { type: "string", description: "Formula expression when type is formula." },
          format: { type: "string" },
          width: { type: "number" },
          viewIds: { type: "array", items: { type: "string" }, description: "Views to make column visible in (defaults to all views)." },
        },
        required: ["projectPath", "name", "type"],
      },
      handler: (args) => routeTableTool("table_add_column", tableAddColumn, args),
    },
    {
      name: "table_update_column",
      description:
        "[Table] Update a custom column's name, width, format, formula, or select/multi_select options in a .prg v3.0.0 file.",
      inputSchema: {
        type: "object",
        properties: {
          projectPath: projectPathProp,
          columnId: { type: "string", description: "Column id (col_...) or unique column name." },
          name: { type: "string" },
          width: { type: "number" },
          format: { type: "string" },
          formula: { type: "string" },
          addOptions: { type: "array", description: "Options to add (strings or { name, color })." },
          renameOptions: { type: "object", description: "Map of existing option id/name -> new name." },
          removeOptionIds: { type: "array", items: { type: "string" } },
        },
        required: ["projectPath", "columnId"],
      },
      handler: (args) => routeTableTool("table_update_column", tableUpdateColumn, args),
    },
    {
      name: "table_delete_column",
      description:
        "[Table] Delete a non-protected custom column and its cell data from a .prg v3.0.0 file.",
      inputSchema: {
        type: "object",
        properties: {
          projectPath: projectPathProp,
          columnId: { type: "string", description: "Column id (col_...) or unique column name." },
        },
        required: ["projectPath", "columnId"],
      },
      handler: (args) => routeTableTool("table_delete_column", tableDeleteColumn, args),
    },
    {
      name: "table_manage_view",
      description:
        "[Table] Create, rename, activate, update config, or delete a multi-dimensional table view in a .prg v3.0.0 file.",
      inputSchema: {
        type: "object",
        properties: {
          projectPath: projectPathProp,
          action: { type: "string", enum: ["create", "rename", "set_active", "update_config", "delete"] },
          viewId: { type: "string" },
          name: { type: "string" },
          type: { type: "string", enum: ["table", "kanban", "gantt", "gallery", "calendar", "spaced_repetition"] },
          configPatch: { type: "object", description: "Partial config object (visibleColumnIds, rowHeight, kanban, gantt, gallery, calendar, sort, filters, etc.)." },
        },
        required: ["projectPath", "action"],
      },
      handler: (args) => routeTableTool("table_manage_view", tableManageView, args),
    },
    {
      name: "canvas_edit_section",
      description:
        "[Canvas · Closed SQLite] Rename a Section, update its childOrder/membership, and/or resize/move its bounds in a closed .prg v3.0.0 file.",
      inputSchema: {
        type: "object",
        properties: {
          projectPath: projectPathProp,
          sectionUuid: { type: "string" },
          title: { type: "string" },
          childUuids: { type: "array", items: { type: "string" } },
          bounds: {
            type: "object",
            properties: {
              x: { type: "number" },
              y: { type: "number" },
              w: { type: "number" },
              h: { type: "number" },
            },
          },
        },
        required: ["projectPath", "sectionUuid"],
      },
      handler: canvasEditSection,
    },
    {
      name: "canvas_arrange_entities",
      description:
        "[Canvas · Closed SQLite] Move or resize entities cleanly (updating R-Tree spatial index) in a closed .prg v3.0.0 file.",
      inputSchema: {
        type: "object",
        properties: {
          projectPath: projectPathProp,
          positions: {
            type: "array",
            minItems: 1,
            items: {
              type: "object",
              properties: {
                uuid: { type: "string" },
                x: { type: "number" },
                y: { type: "number" },
                w: { type: "number" },
                h: { type: "number" },
              },
              required: ["uuid"],
            },
          },
        },
        required: ["projectPath", "positions"],
      },
      handler: canvasArrangeEntities,
    },
    {
      name: "canvas_manage_edges",
      description:
        "[Canvas · Closed SQLite] Delete specific edges by UUID and/or create line edges between entities in a closed .prg v3.0.0 file.",
      inputSchema: {
        type: "object",
        properties: {
          projectPath: projectPathProp,
          deleteEdgeUuids: { type: "array", items: { type: "string" } },
          createEdges: {
            type: "array",
            items: {
              type: "object",
              properties: {
                sourceUuid: { type: "string" },
                targetUuid: { type: "string" },
                text: { type: "string" },
                sourceRate: { type: "array", items: { type: "number" } },
                targetRate: { type: "array", items: { type: "number" } },
              },
              required: ["sourceUuid", "targetUuid"],
            },
          },
        },
        required: ["projectPath"],
      },
      handler: canvasManageEdges,
    },
  ];
}

export function createFluxGraphMcpServer() {
  const allTools = [...buildCanvasTools(), ...buildTableAndWorkspaceTools()];
  const toolMap = new Map(allTools.map((t) => [t.name, t]));

  async function handleMessage(msg) {
    if (!msg || typeof msg !== "object") return null;
    const { id, method, params } = msg;
    const isRequest = id !== undefined && id !== null;

    if (method === "notifications/initialized" || method === "notifications/cancelled") {
      return null;
    }

    if (!isRequest) return null;

    try {
      if (method === "initialize") {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: params?.protocolVersion || PROTOCOL_VERSION,
            capabilities: {
              tools: { listChanged: false },
            },
            serverInfo: SERVER_INFO,
          },
        };
      }

      if (method === "ping") {
        return { jsonrpc: "2.0", id, result: {} };
      }

      if (method === "tools/list") {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            tools: allTools.map(({ name, description, inputSchema }) => ({
              name,
              description,
              inputSchema,
            })),
          },
        };
      }

      if (method === "tools/call") {
        const toolName = params?.name;
        const toolArgs = params?.arguments ?? {};
        const tool = toolMap.get(toolName);
        if (!tool) {
          return {
            jsonrpc: "2.0",
            id,
            error: {
              code: -32601,
              message: `Unknown tool: ${toolName}`,
            },
          };
        }
        try {
          const result = await tool.handler(toolArgs);
          if (
            toolName === "capture_canvas_image" &&
            result &&
            typeof result === "object" &&
            typeof result.base64 === "string" &&
            result.base64.length > 0
          ) {
            const { base64, ...meta } = result;
            return {
              jsonrpc: "2.0",
              id,
              result: {
                content: [
                  { type: "image", data: base64, mimeType: result.mimeType || "image/png" },
                  { type: "text", text: JSON.stringify(meta, null, 2) },
                ],
              },
            };
          }
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            },
          };
        } catch (err) {
          const errorPayload =
            err instanceof FluxGraphMcpError
              ? { ok: false, error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) } }
              : { ok: false, error: { code: "INTERNAL_ERROR", message: err instanceof Error ? err.message : String(err) } };
          return {
            jsonrpc: "2.0",
            id,
            result: {
              isError: true,
              content: [{ type: "text", text: JSON.stringify(errorPayload, null, 2) }],
            },
          };
        }
      }

      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
      };
    }
  }

  function listen(input = process.stdin, output = process.stdout, onClose = () => process.exit(0)) {
    const rl = createInterface({ input, crlfDelay: Infinity });
    let pending = Promise.resolve();

    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      pending = pending.then(async () => {
        let msg;
        try {
          msg = JSON.parse(trimmed);
        } catch {
          output.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`);
          return;
        }
        const response = await handleMessage(msg);
        if (response) {
          output.write(`${JSON.stringify(response)}\n`);
        }
      });
    });

    rl.on("close", () => {
      void pending.finally(onClose);
    });
  }

  return { handleMessage, listen, tools: allTools };
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]).toLowerCase() === resolve(fileURLToPath(import.meta.url)).toLowerCase();

if (isDirectRun) {
  process.stdout.on("error", (err) => {
    if (err && (err.code === "EPIPE" || err.code === "ERR_STREAM_DESTROYED")) return;
  });
  const server = createFluxGraphMcpServer();
  const exitNow = () => process.exit(0);
  process.on("SIGINT", exitNow);
  process.on("SIGTERM", exitNow);
  if (process.platform === "win32") process.on("SIGBREAK", exitNow);
  server.listen(process.stdin, process.stdout, exitNow);
}
