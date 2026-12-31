import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { createConnection } from "node:net";
import { resolveProjectGraphAppControlPath } from "./ProjectGraphAppDataPath";
import { prepareBuiltInToolInvocation } from "../core/service/dataManageService/aiEngine/BuiltInToolRegistry";
import {
  canClosedProjectProvideCapabilities,
  canOpenProjectProvideCapabilities,
} from "../core/service/dataManageService/aiEngine/BuiltInToolRuntimeProfiles";
import type { ClosedProjectInvocationResult, ProjectGraphCliOperationalError } from "./ClosedProjectInvocation";
import {
  acquireProjectOwnership,
  OwnershipHelperError,
  type OwnershipHelperCliError,
  type ProjectOwner,
} from "./OwnershipHelper";

type RuntimeResult =
  | ClosedProjectInvocationResult
  | {
      ok: false;
      error:
        | ProjectGraphCliOperationalError
        | {
            code:
              | "PROJECT_NOT_FOUND"
              | "PROJECT_BUSY"
              | "PROJECT_MUST_BE_OPEN"
              | "RUNTIME_CLEANUP_FAILED"
              | "RUNTIME_HOST_UNAVAILABLE"
              | "APP_NOT_RUNNING"
              | "INVALID_COMMAND"
              | "CANCELLED";
            message: string;
          };
    }
  | { forwarded: true; exitCode: number };

export type AppControlAction =
  | "app_status"
  | "app_open_project"
  | "app_focus_project"
  | "app_save_project"
  | "app_close_project";

export type AppControlInvocationResult =
  | { ok: true; value: unknown }
  | {
      ok: false;
      error: {
        code:
          | "APP_NOT_RUNNING"
          | "PROJECT_NOT_FOUND"
          | "PROJECT_LOAD_FAILED"
          | "PROJECT_MUST_BE_OPEN"
          | "RUNTIME_HOST_UNAVAILABLE"
          | "INVALID_COMMAND";
        message: string;
      };
    };

export type ClosedProjectRuntimeOptions = {
  toolName: string;
  input: unknown;
  canonicalPath: string;
  allowUpgrade: boolean;
  abortSignal?: AbortSignal;
};

type ClosedProjectInvoker = (options: ClosedProjectRuntimeOptions) => Promise<ClosedProjectInvocationResult>;

export type ProjectGraphCliRuntime = {
  runPathRoutedInvocation(options: {
    toolName: string;
    input: unknown;
    projectPath: string;
    allowUpgrade: boolean;
    abortSignal?: AbortSignal;
  }): Promise<RuntimeResult>;
  runAppControlInvocation?(options: {
    action: AppControlAction;
    projectPath?: string;
    saveFirst?: boolean;
  }): Promise<AppControlInvocationResult>;
};

const cancelledResult = (): RuntimeResult => ({
  ok: false,
  error: { code: "CANCELLED", message: "Project Graph CLI invocation was cancelled." },
});

function canonicalizeProjectPath(
  projectPath: string,
):
  | { ok: true; canonicalPath: string }
  | { ok: false; error: { code: "PROJECT_NOT_FOUND" | "PROJECT_LOAD_FAILED"; message: string } } {
  try {
    const canonicalPath = realpathSync.native(projectPath);
    if (!statSync(canonicalPath).isFile() || !canonicalPath.toLowerCase().endsWith(".prg")) {
      return { ok: false, error: { code: "PROJECT_LOAD_FAILED", message: "Project file could not be loaded." } };
    }
    return { ok: true, canonicalPath };
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return { ok: false, error: { code: "PROJECT_NOT_FOUND", message: "Project file was not found." } };
    }
    return { ok: false, error: { code: "PROJECT_LOAD_FAILED", message: "Project file could not be loaded." } };
  }
}

function isStructuredCliError(output: string): boolean {
  try {
    const error: unknown = JSON.parse(output);
    return (
      !!error &&
      typeof error === "object" &&
      "code" in error &&
      typeof error.code === "string" &&
      "message" in error &&
      typeof error.message === "string"
    );
  } catch {
    return false;
  }
}

type OwnedWorkerResult = {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
  helperError?: OwnershipHelperCliError;
  owner?: ProjectOwner;
};

async function runOwnedWorker(
  args: readonly string[],
  canonicalPath: string,
  abortSignal?: AbortSignal,
): Promise<OwnedWorkerResult> {
  if (abortSignal?.aborted) return { status: null, stdout: "", stderr: "" };
  let acquisition;
  try {
    acquisition = await acquireProjectOwnership(canonicalPath, abortSignal);
  } catch (error) {
    if (abortSignal?.aborted) return { status: null, stdout: "", stderr: "" };
    if (error instanceof OwnershipHelperError) {
      return { status: null, stdout: "", stderr: "", helperError: error.cliError };
    }
    return { status: null, stdout: "", stderr: "", error: error as Error };
  }
  if (acquisition.status === "busy") {
    return { status: 75, stdout: "", stderr: "", owner: acquisition.owner };
  }
  const ownership = acquisition.lease;
  return new Promise<OwnedWorkerResult>((resolve) => {
    const worker = spawn(process.execPath, [process.argv[1], "--", ...args], {
      env: { ...process.env, PROJECT_GRAPH_CLI_OWNERSHIP_ACQUIRED: "1" },
      stdio: process.platform === "win32" ? ["ignore", "pipe", "pipe", "ipc"] : ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const stdoutStream = worker.stdout;
    const stderrStream = worker.stderr;
    if (!stdoutStream || !stderrStream) {
      worker.kill();
      ownership.terminate();
      return resolve({ status: null, stdout: "", stderr: "", error: new Error("CLI worker pipes are unavailable") });
    }
    let stdout = "";
    let stderr = "";
    let error: Error | undefined;
    let workerClosed = false;
    let ownershipExitedEarly = false;
    void ownership.exit.then(() => {
      if (workerClosed) return;
      ownershipExitedEarly = true;
      worker.kill();
    });
    stdoutStream.setEncoding("utf8");
    stderrStream.setEncoding("utf8");
    stdoutStream.on("data", (chunk) => {
      stdout += chunk;
    });
    stderrStream.on("data", (chunk) => {
      stderr += chunk;
    });
    worker.once("error", (workerError) => {
      error = workerError;
    });
    const cancelWorker = () => {
      const signal = abortSignal?.reason === "SIGINT" ? "SIGINT" : "SIGTERM";
      try {
        if (process.platform === "win32") {
          if (worker.connected) worker.send(signal);
        } else {
          worker.kill(signal);
        }
      } catch (workerError) {
        if ((workerError as NodeJS.ErrnoException).code !== "ESRCH") error = workerError as Error;
      }
    };
    abortSignal?.addEventListener("abort", cancelWorker, { once: true });
    worker.once("close", (status) => {
      workerClosed = true;
      abortSignal?.removeEventListener("abort", cancelWorker);
      void ownership
        .release()
        .then(() => {
          if (ownershipExitedEarly) {
            resolve({
              status,
              stdout,
              stderr,
              helperError: { code: "OWNERSHIP_HELPER_FAILED", message: "Project ownership helper failed." },
            });
          } else {
            resolve({ status, stdout, stderr, ...(error ? { error } : {}) });
          }
        })
        .catch((releaseError: unknown) => {
          if (releaseError instanceof OwnershipHelperError) {
            resolve({ status, stdout, stderr, helperError: releaseError.cliError });
          } else {
            resolve({ status, stdout, stderr, error: releaseError as Error });
          }
        });
    });
    if (abortSignal?.aborted) cancelWorker();
  });
}

function waitForOwnerRetry(abortSignal?: AbortSignal): Promise<void> {
  if (abortSignal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timeout);
      abortSignal?.removeEventListener("abort", finish);
      resolve();
    };
    const timeout = setTimeout(finish, 5000);
    abortSignal?.addEventListener("abort", finish, { once: true });
  });
}

export async function runDesktopTool(
  request: { action: "tools" | "describe" | "invoke"; name?: string; input: unknown; tabId?: string },
  projectPath?: string,
  signal?: AbortSignal,
): Promise<RuntimeResult> {
  if (signal?.aborted) return cancelledResult();
  const path = projectPath && canonicalizeProjectPath(projectPath);
  if (path && !path.ok) return path;
  let endpoint: string;
  let token: string;
  try {
    const record = JSON.parse(readFileSync(resolveProjectGraphAppControlPath(), "utf8"));
    if (
      typeof record.nativeToken !== "string" ||
      !record.nativeToken ||
      typeof record.endpoint !== "string" ||
      new URL(record.endpoint).hostname !== "127.0.0.1"
    )
      throw new Error("No native bridge");
    endpoint = record.endpoint;
    token = record.nativeToken;
  } catch {
    return {
      ok: false,
      error: { code: "APP_NOT_RUNNING", message: "Start a Flux Graph desktop build with native tool support." },
    };
  }
  return invokeOpenProjectTool(
    endpoint,
    {
      toolName: "__flux_native__",
      projectPath: path ? path.canonicalPath : "",
      input: { token, request },
    },
    signal,
  );
}

function invokeOpenProjectTool(
  endpoint: string,
  request: { projectPath: string; toolName: string; input: unknown },
  abortSignal?: AbortSignal,
): Promise<RuntimeResult> {
  return new Promise((resolve) => {
    let address: URL;
    try {
      address = new URL(endpoint);
      if (address.protocol !== "tcp:" || !address.hostname || !address.port) throw new Error("Invalid endpoint");
    } catch {
      resolve({
        ok: false,
        error: { code: "RUNTIME_HOST_UNAVAILABLE", message: "Open Project Runtime Host is unavailable." },
      });
      return;
    }

    let output = "";
    let settled = false;
    const requestId = randomUUID();
    const cancellationRequest = `${JSON.stringify({ cancelRequestId: requestId })}\n`;
    let connected = false;
    const sendCancellation = () => {
      if (connected) socket.write(cancellationRequest);
    };
    const finish = (result: RuntimeResult) => {
      if (settled) return;
      settled = true;
      abortSignal?.removeEventListener("abort", sendCancellation);
      resolve(abortSignal?.aborted ? cancelledResult() : result);
    };
    const unavailable = () =>
      finish({
        ok: false,
        error: { code: "RUNTIME_HOST_UNAVAILABLE", message: "Open Project Runtime Host is unavailable." },
      });
    const socket = createConnection({ host: address.hostname, port: Number(address.port) });
    if (request.toolName === "__flux_native__")
      socket.setTimeout(120000, () => {
        sendCancellation();
        socket.end();
        unavailable();
      });
    socket.setEncoding("utf8");
    socket.once("connect", () => {
      connected = true;
      socket.write(`${JSON.stringify({ requestId, ...request })}\n`);
      if (abortSignal?.aborted) sendCancellation();
    });
    abortSignal?.addEventListener("abort", sendCancellation, { once: true });
    socket.on("data", (chunk) => {
      output += chunk;
    });
    socket.once("error", unavailable);
    socket.once("end", () => {
      try {
        const response: unknown = JSON.parse(output);
        if (!response || typeof response !== "object" || !("ok" in response)) return unavailable();
        if (response.ok === true && "value" in response) return finish({ ok: true, value: response.value });
        if (
          response.ok === false &&
          "error" in response &&
          response.error &&
          typeof response.error === "object" &&
          "code" in response.error &&
          typeof response.error.code === "string" &&
          "message" in response.error &&
          typeof response.error.message === "string"
        ) {
          return finish({ ok: false, error: response.error as ProjectGraphCliOperationalError });
        }
        unavailable();
      } catch {
        unavailable();
      }
    });
  });
}

function invokeConnectableOwner(
  endpoint: string,
  canonicalPath: string,
  options: { toolName: string; input: unknown; abortSignal?: AbortSignal },
): Promise<RuntimeResult> {
  return invokeOpenProjectTool(
    endpoint,
    {
      projectPath: canonicalPath,
      toolName: options.toolName,
      input: options.input,
    },
    options.abortSignal,
  );
}

async function runPathRoutedInvocation(
  options: {
    toolName: string;
    input: unknown;
    projectPath: string;
    allowUpgrade: boolean;
    abortSignal?: AbortSignal;
  },
  invokeClosedProjectTool: ClosedProjectInvoker,
): Promise<RuntimeResult> {
  if (options.abortSignal?.aborted) return cancelledResult();
  let prepared;
  try {
    prepared = prepareBuiltInToolInvocation(
      options.toolName,
      options.input,
      (capabilities) => canClosedProjectProvideCapabilities(capabilities) || canOpenProjectProvideCapabilities(),
    );
  } catch {
    return {
      ok: false,
      error: { code: "TOOL_EXECUTION_FAILED", message: "Built-in tool execution failed." },
    };
  }
  const requiresOpenProject = !canClosedProjectProvideCapabilities(prepared.definition.capabilities);

  if (process.env.PROJECT_GRAPH_CLI_OWNERSHIP_ACQUIRED === "1" && requiresOpenProject) {
    return {
      ok: false,
      error: { code: "PROJECT_MUST_BE_OPEN", message: "This tool requires a matching Open Project." },
    };
  }

  const projectPathResult = canonicalizeProjectPath(options.projectPath);
  if (!projectPathResult.ok) return projectPathResult;

  if (process.env.PROJECT_GRAPH_CLI_OWNERSHIP_ACQUIRED === "1") {
    return invokeClosedProjectTool({ ...options, canonicalPath: projectPathResult.canonicalPath });
  }

  const args = [
    "tool",
    "invoke",
    options.toolName,
    "--project",
    projectPathResult.canonicalPath,
    "--input",
    JSON.stringify(options.input),
    ...(options.allowUpgrade ? ["--allow-upgrade"] : []),
  ];
  let worker = await runOwnedWorker(args, projectPathResult.canonicalPath, options.abortSignal);
  if (worker.status === 75 && worker.owner?.kind === "connectable") {
    return invokeConnectableOwner(worker.owner.endpoint, projectPathResult.canonicalPath, options);
  }
  if (worker.status === 75) {
    await waitForOwnerRetry(options.abortSignal);
    if (options.abortSignal?.aborted) return cancelledResult();
    worker = await runOwnedWorker(args, projectPathResult.canonicalPath, options.abortSignal);
  }
  if (worker.status === 75) {
    if (worker.owner?.kind === "connectable") {
      return invokeConnectableOwner(worker.owner.endpoint, projectPathResult.canonicalPath, options);
    }
    return { ok: false, error: { code: "PROJECT_BUSY", message: "Project is already owned by another runtime." } };
  }
  if (worker.helperError) return { ok: false, error: worker.helperError };
  if (worker.error || worker.status === null) {
    if (options.abortSignal?.aborted) return cancelledResult();
    return { ok: false, error: { code: "PROJECT_LOAD_FAILED", message: "Project file could not be loaded." } };
  }
  if (worker.status !== 0 && !isStructuredCliError(worker.stderr)) {
    return { ok: false, error: { code: "PROJECT_LOAD_FAILED", message: "Project file could not be loaded." } };
  }
  if (worker.stdout) process.stdout.write(worker.stdout);
  if (worker.stderr) process.stderr.write(worker.stderr);
  return { forwarded: true, exitCode: worker.status };
}

export async function runAppControlInvocation(options: {
  action: AppControlAction;
  projectPath?: string;
  saveFirst?: boolean;
}): Promise<AppControlInvocationResult> {
  let resolvedProjectPath = options.projectPath;
  if (options.action !== "app_status") {
    if (!options.projectPath) {
      return { ok: false, error: { code: "INVALID_COMMAND", message: "The --project path is required." } };
    }
    const pathResult = canonicalizeProjectPath(options.projectPath);
    if (!pathResult.ok) return pathResult;
    resolvedProjectPath = pathResult.canonicalPath;
  }

  let endpoint: string;
  try {
    const raw = readFileSync(resolveProjectGraphAppControlPath(), "utf8");
    const parsed = JSON.parse(raw) as { endpoint?: unknown };
    if (typeof parsed?.endpoint !== "string" || !parsed.endpoint) throw new Error("Missing endpoint");
    endpoint = parsed.endpoint;
  } catch {
    return {
      ok: false,
      error: { code: "APP_NOT_RUNNING", message: "Flux Graph desktop application is not running." },
    };
  }

  let address: URL;
  try {
    address = new URL(endpoint);
    if (address.protocol !== "tcp:" || !address.hostname || !address.port) throw new Error("Invalid endpoint");
  } catch {
    return {
      ok: false,
      error: { code: "APP_NOT_RUNNING", message: "Flux Graph desktop application is not running." },
    };
  }

  return await new Promise<AppControlInvocationResult>((resolve) => {
    let output = "";
    let settled = false;
    const socket = createConnection({ host: address.hostname, port: Number(address.port) });
    socket.setEncoding("utf8");

    const finish = (result: AppControlInvocationResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    socket.once("connect", () => {
      socket.write(
        `${JSON.stringify({
          action: options.action,
          requestId: randomUUID(),
          ...(resolvedProjectPath ? { projectPath: resolvedProjectPath } : {}),
          ...(options.saveFirst ? { saveFirst: true } : {}),
        })}\n`,
      );
    });
    socket.on("data", (chunk) => {
      output += chunk;
    });
    socket.once("error", () => {
      finish({
        ok: false,
        error: { code: "APP_NOT_RUNNING", message: "Flux Graph desktop application is not running." },
      });
    });
    socket.once("end", () => {
      try {
        const parsed = JSON.parse(output) as {
          ok?: boolean;
          value?: unknown;
          error?: { code?: string; message?: string };
        };
        if (parsed?.ok === true) {
          return finish({ ok: true, value: parsed.value ?? null });
        }
        if (parsed?.ok === false && parsed.error?.code && parsed.error?.message) {
          return finish({
            ok: false,
            error: parsed.error as Extract<AppControlInvocationResult, { ok: false }>["error"],
          });
        }
      } catch {
        // Ignore malformed response and return unavailable error below.
      }
      finish({
        ok: false,
        error: { code: "RUNTIME_HOST_UNAVAILABLE", message: "Open Project Runtime Host is unavailable." },
      });
    });
  });
}

export function createProjectGraphCliRuntime(invokeClosedProjectTool: ClosedProjectInvoker): ProjectGraphCliRuntime {
  return {
    runPathRoutedInvocation: (options) => runPathRoutedInvocation(options, invokeClosedProjectTool),
    runAppControlInvocation,
  };
}
