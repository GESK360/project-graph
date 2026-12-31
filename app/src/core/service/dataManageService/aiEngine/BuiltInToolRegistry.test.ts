import { describe, expect, it, vi } from "vitest";

const executorModule = vi.hoisted(() => ({ loaded: false }));

vi.mock("./BuiltInToolExecutors", () => {
  executorModule.loaded = true;
  return { loadBuiltInToolExecutor: () => undefined };
});

import { builtInToolCatalog, classifyBuiltInToolProjectContext } from "./BuiltInToolRegistry";

const expectedToolNames = [
  "get_all_nodes",
  "delete_node",
  "delete_nodes",
  "delete_selected_nodes",
  "delete_all_nodes",
  "edit_text_node",
  "edit_image_node",
  "auto_layout_dag",
  "create_text_node",
  "generate_node_tree_by_text",
  "expand_node_tree_from_node",
  "search_text_nodes_by_regex",
  "get_children",
  "get_parents",
  "batch_change_color",
  "get_object_details",
  "check_connections",
  "create_edges",
  "change_edge_text",
  "select_objects",
  "get_selected_nodes",
  "get_nodes_in_viewport",
  "get_selected_refs",
  "breadth_expand_node",
  "depth_expand_node",
  "sort_selected_nodes_by_y",
  "sort_selected_nodes_by_x",
  "search_and_add_image_node",
  "recognize_image",
  "delete_edges",
  "create_section",
  "create_sections",
  "edit_section",
  "move_entities",
  "set_object_details",
  "get_viewport_state",
  "set_viewport",
  "capture_canvas_image",
  "table_get_schema",
  "table_query_rows",
  "table_update_cells",
  "table_create_row",
  "table_add_column",
  "table_update_column",
  "table_delete_column",
  "table_manage_view",
] as const;

function expectDeepFrozen(value: unknown, seen = new WeakSet<object>()): void {
  if (value === null || typeof value !== "object" || value instanceof RegExp || seen.has(value)) return;
  seen.add(value);
  expect(Object.isFrozen(value)).toBe(true);
  for (const key of Reflect.ownKeys(value)) {
    expectDeepFrozen((value as Record<PropertyKey, unknown>)[key], seen);
  }
}

describe("Built-in Tool Registry catalog", () => {
  it("exposes the closed, ordered set of 46 built-in tools without loading executors", () => {
    expect(builtInToolCatalog.map(({ name }) => name)).toEqual(expectedToolNames);
    expect(new Set(expectedToolNames).size).toBe(expectedToolNames.length);
    expect(executorModule.loaded).toBe(false);
  });

  it("keeps every definition and its metadata immutable and complete", () => {
    expect(Object.isFrozen(builtInToolCatalog)).toBe(true);

    for (const definition of builtInToolCatalog) {
      expect(Object.isFrozen(definition)).toBe(true);
      expect(Object.isFrozen(definition.capabilities)).toBe(true);
      expect(Object.isFrozen(definition.projectReferences)).toBe(true);
      expectDeepFrozen(definition.inputSchema);
      expect(Object.isFrozen(definition.output)).toBe(true);
      expect(definition.name).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(definition.description.length).toBeGreaterThan(0);
      expect(definition.inputSchema).toBeDefined();
      expect(definition.output).toEqual({ contract: "existing-handler-result" });
      expect(definition.capabilities.length).toBeGreaterThan(0);
      expect(definition.projectReferences).toEqual({
        reads: expect.any(Boolean),
        allocates: expect.any(Boolean),
      });
      expect(definition.cancellation).toMatch(/^(none|cooperative)$/);
      expect(definition.transaction).toMatch(/^(none|atomic|rollback-on-error|partial-success|non-transactional)$/);
      expect(definition.persistence).toMatch(/^(none|project|project-references|project-and-references)$/);
      expect(definition.loadExecutor).toBeTypeOf("function");
    }
  });

  it("declares the established live-runtime and cancellation boundaries", () => {
    expect(
      builtInToolCatalog
        .filter(({ capabilities }) => capabilities.includes("selection") || capabilities.includes("viewport"))
        .map(({ name }) => name),
    ).toEqual([
      "delete_selected_nodes",
      "create_text_node",
      "generate_node_tree_by_text",
      "select_objects",
      "get_selected_nodes",
      "get_nodes_in_viewport",
      "get_selected_refs",
      "sort_selected_nodes_by_y",
      "sort_selected_nodes_by_x",
      "search_and_add_image_node",
      "get_viewport_state",
      "set_viewport",
      "capture_canvas_image",
    ]);
    expect(
      builtInToolCatalog.filter(({ cancellation }) => cancellation === "cooperative").map(({ name }) => name),
    ).toEqual(["search_and_add_image_node"]);
  });

  it("classifies the complete catalog into 33 closed, 6 live-selection, and 7 live-viewport tools", () => {
    const namesFor = (projectContext: ReturnType<typeof classifyBuiltInToolProjectContext>) =>
      builtInToolCatalog
        .filter((definition) => classifyBuiltInToolProjectContext(definition) === projectContext)
        .map(({ name }) => name);

    expect(namesFor("closed-capable")).toEqual([
      "get_all_nodes",
      "delete_node",
      "delete_nodes",
      "delete_all_nodes",
      "edit_text_node",
      "edit_image_node",
      "auto_layout_dag",
      "expand_node_tree_from_node",
      "search_text_nodes_by_regex",
      "get_children",
      "get_parents",
      "batch_change_color",
      "get_object_details",
      "check_connections",
      "create_edges",
      "change_edge_text",
      "breadth_expand_node",
      "depth_expand_node",
      "recognize_image",
      "delete_edges",
      "create_section",
      "create_sections",
      "edit_section",
      "move_entities",
      "set_object_details",
      "table_get_schema",
      "table_query_rows",
      "table_update_cells",
      "table_create_row",
      "table_add_column",
      "table_update_column",
      "table_delete_column",
      "table_manage_view",
    ]);
    expect(namesFor("live-selection")).toEqual([
      "delete_selected_nodes",
      "select_objects",
      "get_selected_nodes",
      "get_selected_refs",
      "sort_selected_nodes_by_y",
      "sort_selected_nodes_by_x",
    ]);
    expect(namesFor("live-viewport")).toEqual([
      "create_text_node",
      "generate_node_tree_by_text",
      "get_nodes_in_viewport",
      "search_and_add_image_node",
      "get_viewport_state",
      "set_viewport",
      "capture_canvas_image",
    ]);
  });

  it("routes a Registry-only fixture from its declared capabilities", () => {
    const fixture = {
      ...builtInToolCatalog[0],
      name: "fixture_tool",
      capabilities: ["project", "references"] as const,
    };

    expect(classifyBuiltInToolProjectContext(fixture)).toBe("closed-capable");
    expect(
      classifyBuiltInToolProjectContext({ ...fixture, capabilities: [...fixture.capabilities, "selection"] }),
    ).toBe("live-selection");
    expect(classifyBuiltInToolProjectContext({ ...fixture, capabilities: [...fixture.capabilities, "viewport"] })).toBe(
      "live-viewport",
    );
  });

  it("returns an image to the caller without a second model or network service", () => {
    const definition = builtInToolCatalog.find(({ name }) => name === "recognize_image");

    expect(definition).toMatchObject({
      capabilities: expect.arrayContaining([
        "project",
        "references",
        "attachments",
        "dom",
        "image",
        "settings",
      ]),
    });
    expect(definition?.capabilities).not.toContain("model");
    expect(definition?.capabilities).not.toContain("network");
  });
});
