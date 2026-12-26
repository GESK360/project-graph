import { getBuiltInToolDefinition } from "../core/service/dataManageService/aiEngine/BuiltInToolRegistry";
import { finalizeRuntimeCleanup } from "../core/RuntimeCleanup";
import type { ClosedProjectInvocationResult } from "./ClosedProjectInvocation";

async function installDocument() {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost" });
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  Object.assign(globalThis, { window: dom.window, document: dom.window.document });
  Object.defineProperty(dom.window.HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => ({ measureText: (text: string) => ({ width: text.length * 50 }) }),
  });

  return () => {
    dom.window.close();
    Object.assign(globalThis, { window: previousWindow, document: previousDocument });
  };
}

export async function runClosedProjectRuntime(
  toolName: string,
  execute: () => Promise<ClosedProjectInvocationResult>,
  cleanupTasks: readonly (() => void | Promise<void>)[] = [],
): Promise<ClosedProjectInvocationResult> {
  const cleanup = [...cleanupTasks];
  let result: ClosedProjectInvocationResult;
  try {
    if (getBuiltInToolDefinition(toolName)?.capabilities.includes("dom")) cleanup.push(await installDocument());
    result = await execute();
  } catch {
    result = {
      ok: false,
      error: { code: "TOOL_EXECUTION_FAILED", message: "Built-in tool execution failed." },
    };
  }
  return finalizeRuntimeCleanup(result, cleanup);
}
