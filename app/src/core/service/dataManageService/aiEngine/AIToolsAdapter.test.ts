import { beforeEach, describe, expect, it, vi } from "vitest";
import z from "zod/v4";

const mocks = vi.hoisted(() => {
  class ReferenceError extends Error {
    readonly name = "AIObjectReferenceError";

    constructor(
      readonly code: string,
      readonly ref: string,
      message: string,
    ) {
      super(message);
    }
  }

  return {
    ReferenceError,
    executorModuleLoaded: false,
    executorCalls: [] as Array<{ index: number; input: unknown; references: unknown; context: unknown }>,
    loaderCalls: [] as string[],
    rawResult: { kind: "raw-result" },
    executors: {} as Record<string, (...args: any[]) => Promise<unknown>>,
  };
});

vi.mock("@/core/service/dataManageService/aiEngine/AIObjectReferenceRegistry", () => ({
  AIObjectReferenceError: mocks.ReferenceError,
  AIObjectReferenceRegistry: class AIObjectReferenceRegistry {},
}));
vi.mock("./BuiltInToolExecutors", () => {
  mocks.executorModuleLoaded = true;
  return {
    loadBuiltInToolExecutor: vi.fn((name: string) => {
      mocks.loaderCalls.push(name);
      const executor = mocks.executors[name];
      if (!executor) throw new Error(`Missing built-in tool executor: ${name}`);
      return executor;
    }),
  };
});

import { builtInToolCatalog, invokeBuiltInTool } from "./BuiltInToolRegistry";

mocks.executors = Object.fromEntries(
  builtInToolCatalog.map(({ name }, index) => [
    name,
    vi.fn(async (_project, input, references, context) => {
      mocks.executorCalls.push({ index, input, references, context });
      if (index === 1) throw new mocks.ReferenceError("stale_ref", input.ref, "引用已失效");
      if (index === 0) return mocks.rawResult;
      return { index, input };
    }),
  ]),
);

function createRuntimeHost() {
  const project = {};
  const references = {};
  return {
    project,
    references,
    host: {
      canProvideCapabilities: vi.fn(() => true),
      acquireCapabilities: vi.fn(async (capabilities: string[], context: { abortSignal?: AbortSignal }) =>
        Object.fromEntries(
          capabilities.map((capability) => [
            capability,
            capability === "project"
              ? project
              : capability === "references"
                ? references
                : capability === "abort-signal"
                  ? context.abortSignal
                  : true,
          ]),
        ),
      ),
    },
  };
}

describe("Built-in Tool consumer adapters", () => {
  beforeEach(() => {
    mocks.executorCalls.length = 0;
    mocks.loaderCalls.length = 0;
  });

  it("exports the native schemas without loading executors", () => {
    expect(() => builtInToolCatalog.map(({ inputSchema }) => z.toJSONSchema(inputSchema))).not.toThrow();
    expect(mocks.executorModuleLoaded).toBe(false);
  });

  it("validates input before loading an executor", async () => {
    const { host } = createRuntimeHost();

    await expect(invokeBuiltInTool("delete_node", { ref: "e1" }, host as never)).rejects.toThrow();

    expect(host.acquireCapabilities).not.toHaveBeenCalled();
    expect(mocks.executorModuleLoaded).toBe(false);
  });

  it("rejects an unknown stable tool name before acquiring host capabilities", async () => {
    const { host } = createRuntimeHost();

    await expect(invokeBuiltInTool("missing_tool", {}, host as never)).rejects.toThrow(
      "Unknown built-in tool: missing_tool",
    );

    expect(host.acquireCapabilities).not.toHaveBeenCalled();
    expect(mocks.executorModuleLoaded).toBe(false);
  });

  it("rejects unavailable capabilities before acquiring them or loading an executor", async () => {
    const { host } = createRuntimeHost();
    host.canProvideCapabilities.mockReturnValue(false);

    await expect(invokeBuiltInTool("get_all_nodes", {}, host as never)).rejects.toThrow(
      "Runtime host cannot provide required capabilities",
    );

    expect(host.canProvideCapabilities).toHaveBeenCalledWith(builtInToolCatalog[0].capabilities);
    expect(host.acquireCapabilities).not.toHaveBeenCalled();
    expect(mocks.loaderCalls).toEqual([]);
  });

  it("does not acquire capabilities or load an executor after cancellation", async () => {
    const { host } = createRuntimeHost();
    const controller = new AbortController();
    controller.abort();

    await expect(
      invokeBuiltInTool("search_and_add_image_node", { query: "diagram" }, host as never, {
        abortSignal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(host.acquireCapabilities).not.toHaveBeenCalled();
    expect(mocks.loaderCalls).toEqual([]);
  });

  it("does not enter the executor when cancellation wins after lazy loading", async () => {
    const { host } = createRuntimeHost();
    const controller = new AbortController();
    Object.assign(host, { beforeExecutorInvoke: () => controller.abort() });

    await expect(
      invokeBuiltInTool("get_all_nodes", {}, host as never, { abortSignal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(mocks.loaderCalls).toEqual(["get_all_nodes"]);
    expect(mocks.executorCalls).toEqual([]);
  });

  it("acquires only the selected tool capabilities and preserves its raw result", async () => {
    const { host } = createRuntimeHost();

    const result = await invokeBuiltInTool("get_all_nodes", {}, host as never);

    expect(host.acquireCapabilities).toHaveBeenCalledOnce();
    expect(host.acquireCapabilities).toHaveBeenCalledWith(builtInToolCatalog[0].capabilities, {});
    expect(result).toBe(mocks.rawResult);
    expect(mocks.loaderCalls).toEqual(["get_all_nodes"]);
    expect(mocks.executorCalls).toEqual([{ index: 0, input: {}, references: expect.any(Object), context: {} }]);
  });

  it("passes references and cancellation only to tools declaring them", async () => {
    const { host } = createRuntimeHost();
    const abortSignal = new AbortController().signal;
    await invokeBuiltInTool("delete_all_nodes", {}, host as never, { abortSignal });
    await invokeBuiltInTool("search_and_add_image_node", { query: "diagram" }, host as never, { abortSignal });
    expect(mocks.executorCalls[0]).toMatchObject({ references: undefined, context: {} });
    expect(mocks.executorCalls[1]).toMatchObject({ references: expect.any(Object), context: { abortSignal } });
  });
});
