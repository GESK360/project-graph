import type { Project } from "@/core/Project";
import { finalizeRuntimeCleanup } from "@/core/RuntimeCleanup";
import { AIProjectReferenceStore } from "@/core/service/dataManageService/aiEngine/AIProjectReferenceStore";
import {
  createLiveProjectBuiltInToolRuntimeHost,
  invokeBuiltInTool,
} from "@/core/service/dataManageService/aiEngine/BuiltInToolRegistry";
import { classifyBuiltInToolRuntimeError } from "@/core/service/dataManageService/aiEngine/BuiltInToolRuntimeError";
import type { AIObjectReferenceErrorCode } from "@/core/service/dataManageService/aiEngine/AIObjectReferenceRegistry";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

type RuntimeInvocation =
  | {
      kind?: "invoke";
      requestId: string;
      projectPath: string;
      toolName: string;
      input: unknown;
    }
  | { kind: "cancel"; requestId: string };

type RuntimeResponse =
  | { ok: true; value: unknown }
  | {
      ok: false;
      error: {
        code:
          | "RUNTIME_HOST_UNAVAILABLE"
          | "TOOL_EXECUTION_FAILED"
          | "PROJECT_REFERENCE_SAVE_FAILED"
          | "RUNTIME_CLEANUP_FAILED"
          | "CANCELLED"
          | AIObjectReferenceErrorCode;
        message: string;
        details?: { ref: string } | { executionError: { code: string; message: string; details?: unknown } };
      };
    };

const unavailableResponse = (): RuntimeResponse => ({
  ok: false,
  error: { code: "RUNTIME_HOST_UNAVAILABLE", message: "Open Project Runtime Host is unavailable." },
});

const cancelledResponse = (): RuntimeResponse => ({
  ok: false,
  error: { code: "CANCELLED", message: "Project Graph CLI invocation was cancelled." },
});

function failedInvocationResponse(error: unknown, abortSignal: AbortSignal): RuntimeResponse {
  if (abortSignal.aborted) return cancelledResponse();
  const referenceError = classifyBuiltInToolRuntimeError(error);
  return referenceError
    ? { ok: false, error: referenceError }
    : {
        ok: false,
        error: { code: "TOOL_EXECUTION_FAILED", message: "Built-in tool execution failed." },
      };
}

export class OpenProjectRuntimeHost {
  private readonly activeInvocations = new Set<Promise<RuntimeResponse>>();
  private readonly activeAbortControllers = new Set<AbortController>();
  private invocationQueue = Promise.resolve();
  private referencesNeedSave = false;
  private closing = false;

  constructor(private readonly project: Project) {}

  getProject(): Project {
    return this.project;
  }

  invoke(
    toolName: string,
    input: unknown,
    abortSignal?: AbortSignal,
    beforeInvoke?: () => void,
    onSelection?: (ids: Set<string>) => void,
  ): Promise<RuntimeResponse> {
    if (this.closing) return Promise.resolve(unavailableResponse());
    const abortController = new AbortController();
    const abort = () => abortController.abort(abortSignal?.reason);
    if (abortSignal?.aborted) abort();
    else abortSignal?.addEventListener("abort", abort, { once: true });
    this.activeAbortControllers.add(abortController);
    const invocation = this.invocationQueue.then(() =>
      abortController.signal.aborted
        ? cancelledResponse()
        : this.invokeLiveProject(toolName, input, abortController.signal, beforeInvoke, onSelection),
    );
    this.invocationQueue = invocation.then(() => undefined);
    this.activeInvocations.add(invocation);
    void invocation.finally(() => {
      abortSignal?.removeEventListener("abort", abort);
      this.activeAbortControllers.delete(abortController);
      this.activeInvocations.delete(invocation);
    });
    return invocation;
  }

  async dispose(): Promise<void> {
    this.closing = true;
    for (const controller of this.activeAbortControllers) controller.abort();
    await Promise.allSettled(this.activeInvocations);
  }

  private async invokeLiveProject(
    toolName: string,
    input: unknown,
    abortSignal: AbortSignal,
    beforeInvoke?: () => void,
    onSelection?: (ids: Set<string>) => void,
  ): Promise<RuntimeResponse> {
    let unsubscribe: (() => void) | undefined;
    let response: RuntimeResponse;
    try {
      if (abortSignal.aborted) return cancelledResponse();
      const references = await this.project.toolReferences.prepareProjectReferences(this.project);
      if (abortSignal.aborted) return cancelledResponse();
      const host = createLiveProjectBuiltInToolRuntimeHost(this.project, references);
      host.beforeExecutorInvoke = beforeInvoke;
      unsubscribe = references.subscribe(() => {
        this.referencesNeedSave = true;
      });
      try {
        const value = await invokeBuiltInTool(toolName, input, host, { abortSignal, onSelection });
        await this.project.docCommandBus?.flush();
        response = abortSignal.aborted ? cancelledResponse() : { ok: true, value: value === undefined ? null : value };
      } catch (error) {
        response = failedInvocationResponse(error, abortSignal);
      }
      const after = references.exportSnapshot();
      if (this.referencesNeedSave) {
        try {
          await AIProjectReferenceStore.save(this.project, after);
          this.referencesNeedSave = false;
        } catch {
          response = {
            ok: false,
            error: {
              code: "PROJECT_REFERENCE_SAVE_FAILED",
              message: "Project Object References could not be saved.",
            },
          };
        }
      }
    } catch (error) {
      response = failedInvocationResponse(error, abortSignal);
    }
    return finalizeRuntimeCleanup(response, [() => unsubscribe?.()]);
  }
}

const runtimeHosts = new Map<string, OpenProjectRuntimeHost>();
const draftHosts = new WeakMap<Project, OpenProjectRuntimeHost>();

export function getProjectToolHost(project: Project) {
  const registered = project.canonicalProjectPath && runtimeHosts.get(project.canonicalProjectPath);
  if (registered && registered.getProject() === project) return registered;
  let host = draftHosts.get(project);
  if (!host) {
    host = new OpenProjectRuntimeHost(project);
    draftHosts.set(project, host);
  }
  return host;
}
const bridgeInvocationControllers = new Map<string, AbortController>();
let bridgeListenerPromise: Promise<void> | undefined;

export function ensureOpenProjectRuntimeBridgeListener(): Promise<void> {
  bridgeListenerPromise ??= listen<RuntimeInvocation>("project-runtime-invocation", async ({ payload }) => {
    try {
      if (payload.kind === "cancel") {
        bridgeInvocationControllers.get(payload.requestId)?.abort();
        return;
      }
      let input = payload.input;
      if (payload.toolName === "__flux_native__") {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        const envelope = payload.input as { window: string; request: unknown };
        if (envelope?.window !== getCurrentWindow().label || bridgeInvocationControllers.has(payload.requestId)) return;
        input = envelope.request;
      }
      const host = runtimeHosts.get(payload.projectPath);
      const abortController = new AbortController();
      bridgeInvocationControllers.set(payload.requestId, abortController);
      let response: RuntimeResponse;
      try {
        if (payload.toolName === "__flux_native__" && (!payload.projectPath || host)) {
          try {
            const { invokeDesktopTool } = await import("./service/dataManageService/aiEngine/FluxHarness");
            const value = await invokeDesktopTool(input, host?.getProject(), abortController);
            response = { ok: true, value: value ?? null };
          } catch (error) {
            response = abortController.signal.aborted
              ? cancelledResponse()
              : {
                  ok: false,
                  error: {
                    code: "TOOL_EXECUTION_FAILED",
                    message: error instanceof Error ? error.message : String(error),
                  },
                };
          }
        } else if (!host) {
          response = unavailableResponse();
        } else if (payload.toolName === "__app_focus_project__") {
          const { TabWorkspace } = await import("@/core/TabWorkspace");
          TabWorkspace.focus(host.getProject().id);
          response = { ok: true, value: { focused: true, projectId: host.getProject().id } };
        } else if (payload.toolName === "__app_save_project__") {
          await host.getProject().save({ createSnapshot: true });
          response = { ok: true, value: { saved: true } };
        } else if (payload.toolName === "__app_close_project__") {
          const saveFirst = Boolean((payload.input as { saveFirst?: boolean } | undefined)?.saveFirst);
          if (saveFirst) {
            await host.getProject().save({ createSnapshot: true });
          }
          const { TabWorkspace } = await import("@/core/TabWorkspace");
          await TabWorkspace.close(host.getProject().id, { animate: false });
          response = { ok: true, value: { closed: true, saved: saveFirst } };
        } else {
          response = await host.invoke(payload.toolName, payload.input, abortController.signal);
        }
      } finally {
        bridgeInvocationControllers.delete(payload.requestId);
      }
      const delivered = await invoke<boolean>("respond_project_runtime_bridge", {
        requestId: payload.requestId,
        response,
      });
      if (!delivered) return;
    } catch (error) {
      window.dispatchEvent(new ErrorEvent("error", { error }));
    }
  }).then(() => undefined);
  return bridgeListenerPromise;
}

export type OpenProjectRuntimeHostRegistration = {
  rebind(canonicalPath: string): void;
  dispose(): Promise<void>;
};

export function registerOpenProjectRuntimeHost(project: Project): OpenProjectRuntimeHostRegistration {
  const initialCanonicalPath = project.canonicalProjectPath;
  if (!initialCanonicalPath) throw new Error("Open Project Runtime Host requires a canonical Project Path");
  let canonicalPath = initialCanonicalPath;
  const host = new OpenProjectRuntimeHost(project);
  const existingHost = runtimeHosts.get(canonicalPath);
  if (existingHost && existingHost !== host) throw new Error("Open Project Runtime Host already exists for this path");
  runtimeHosts.set(canonicalPath, host);
  return {
    rebind(nextCanonicalPath) {
      if (nextCanonicalPath === canonicalPath) return;
      const nextHost = runtimeHosts.get(nextCanonicalPath);
      if (nextHost && nextHost !== host) throw new Error("Open Project Runtime Host already exists for this path");
      if (runtimeHosts.get(canonicalPath) === host) runtimeHosts.delete(canonicalPath);
      runtimeHosts.set(nextCanonicalPath, host);
      canonicalPath = nextCanonicalPath;
    },
    async dispose() {
      if (runtimeHosts.get(canonicalPath) === host) runtimeHosts.delete(canonicalPath);
      await host.dispose();
    },
  };
}
