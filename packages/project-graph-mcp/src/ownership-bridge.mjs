import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createConnection } from "node:net";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SELF_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(SELF_DIR, "../../..");

export class FluxGraphMcpError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = "FluxGraphMcpError";
    this.code = code;
    this.details = details;
  }
}

export function resolveOwnershipHelperPath() {
  const candidates = [
    process.env.PROJECT_GRAPH_OWNERSHIP_HELPER_PATH,
    join(
      REPO_ROOT,
      "app/src-tauri/target/debug",
      process.platform === "win32" ? "project-graph-ownership-helper.exe" : "project-graph-ownership-helper",
    ),
    join(
      REPO_ROOT,
      "app/src-tauri/target/release",
      process.platform === "win32" ? "project-graph-ownership-helper.exe" : "project-graph-ownership-helper",
    ),
    ...(process.platform === "win32"
      ? ["D:\\Program Files D\\flux graph user\\project-graph-ownership-helper.exe"]
      : []),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new FluxGraphMcpError(
    "OWNERSHIP_HELPER_UNAVAILABLE",
    "Could not locate project-graph-ownership-helper binary. Set PROJECT_GRAPH_OWNERSHIP_HELPER_PATH or build the helper.",
  );
}

export function resolveCliEntryPath() {
  const candidates = [
    process.env.PROJECT_GRAPH_CLI_ENTRY,
    join(SELF_DIR, "../cli-runtime/project-graph.mjs"),
    join(REPO_ROOT, "packages/project-graph-cli/src/cli.mjs"),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new FluxGraphMcpError("CLI_UNAVAILABLE", "Could not locate Flux Graph CLI entry.");
}

export function canonicalizePrgPath(projectPath) {
  if (typeof projectPath !== "string" || !projectPath.trim()) {
    throw new FluxGraphMcpError("INVALID_INPUT", "projectPath must be a non-empty file path to a .prg file.");
  }
  let canonicalPath;
  try {
    canonicalPath = realpathSync.native(projectPath.trim());
  } catch (err) {
    if (err && typeof err === "object" && err.code === "ENOENT") {
      throw new FluxGraphMcpError("PROJECT_NOT_FOUND", `Project file was not found: ${projectPath}`);
    }
    throw new FluxGraphMcpError("PROJECT_LOAD_FAILED", `Unable to resolve project path: ${projectPath}`);
  }
  if (!statSync(canonicalPath).isFile() || !canonicalPath.toLowerCase().endsWith(".prg")) {
    throw new FluxGraphMcpError("PROJECT_LOAD_FAILED", `Target path is not a .prg file: ${canonicalPath}`);
  }
  return canonicalPath;
}

export function normalizeWindowsVerbatimPath(pathValue) {
  if (pathValue.startsWith("\\\\?\\UNC\\")) return `\\\\${pathValue.slice(8)}`;
  return pathValue.startsWith("\\\\?\\") ? pathValue.slice(4) : pathValue;
}

export function toProjectFileUri(canonicalPath) {
  const normalized = normalizeWindowsVerbatimPath(canonicalPath).replace(/\\/g, "/");
  const withLeading = normalized.startsWith("/") ? normalized : `/${normalized}`;
  return `file://${encodeURI(withLeading)
    .replace(/#/g, "%23")
    .replace(/\?/g, "%3F")
    .replace(/^\/([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}%3A`)}`;
}

async function runOwnershipHelperJson(args, stdinText = "") {
  const helperPath = resolveOwnershipHelperPath();
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(helperPath, args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.once("error", (err) => {
      rejectRun(new FluxGraphMcpError("OWNERSHIP_HELPER_UNAVAILABLE", `Ownership helper failed: ${err.message}`));
    });
    child.once("close", (code) => {
      const line = stdout.split(/\r?\n/).find((l) => l.trim().length > 0);
      if (line) {
        try {
          resolveRun({ code, payload: JSON.parse(line), stderr });
          return;
        } catch {}
      }
      rejectRun(
        new FluxGraphMcpError(
          "OWNERSHIP_HELPER_INVALID_RESPONSE",
          stderr.trim() || `Ownership helper exited (${code}) without valid JSON.`,
        ),
      );
    });
    child.stdin.end(stdinText);
  });
}

export async function loadProjectReferencesViaHelper(canonicalPath) {
  const { code, payload } = await runOwnershipHelperJson(["load-project-references", toProjectFileUri(canonicalPath)]);
  if (code === 0 && payload?.status === "loaded") {
    return payload.snapshot ?? null;
  }
  throw new FluxGraphMcpError(
    payload?.code || "OWNERSHIP_HELPER_FAILED",
    "Project Object Reference store could not be loaded.",
  );
}

export async function saveProjectReferencesViaHelper(canonicalPath, snapshot) {
  const { code, payload } = await runOwnershipHelperJson(
    ["save-project-references", toProjectFileUri(canonicalPath)],
    JSON.stringify(snapshot),
  );
  if (code === 0 && payload?.status === "saved") {
    return;
  }
  throw new FluxGraphMcpError(
    payload?.code || "PROJECT_REFERENCE_SAVE_FAILED",
    "Project Object References could not be saved.",
  );
}

export async function tryHoldProject(projectPath) {
  const canonicalPath = canonicalizePrgPath(projectPath);
  const helperPath = resolveOwnershipHelperPath();

  const child = spawn(helperPath, ["try-hold-project", canonicalPath], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  child.stderr.resume();

  const exitPromise = new Promise((resolveExit) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolveExit({ code: child.exitCode, signal: child.signalCode });
      return;
    }
    child.once("close", (code, signal) => resolveExit({ code, signal }));
  });

  const response = await new Promise((resolveResp, rejectResp) => {
    let output = "";
    const cleanup = () => {
      child.stdout.off("data", onData);
      child.off("error", onError);
      child.off("close", onClose);
    };
    const onData = (chunk) => {
      output += chunk.toString("utf8");
      const newline = output.indexOf("\n");
      if (newline === -1) return;
      cleanup();
      try {
        resolveResp(JSON.parse(output.slice(0, newline)));
      } catch {
        child.kill();
        rejectResp(new FluxGraphMcpError("OWNERSHIP_HELPER_INVALID_RESPONSE", "Invalid JSON from ownership helper."));
      }
    };
    const onError = (err) => {
      cleanup();
      rejectResp(new FluxGraphMcpError("OWNERSHIP_HELPER_UNAVAILABLE", `Ownership helper failed: ${err.message}`));
    };
    const onClose = () => {
      cleanup();
      rejectResp(new FluxGraphMcpError("OWNERSHIP_HELPER_INVALID_RESPONSE", "Ownership helper exited unexpectedly."));
    };
    child.stdout.on("data", onData);
    child.once("error", onError);
    child.once("close", onClose);
  });

  if (response?.status === "acquired") {
    let released = false;
    return {
      status: "acquired",
      canonicalPath,
      async release() {
        if (released) return;
        released = true;
        try {
          child.stdin.end();
        } catch {}
        await exitPromise;
      },
      terminate() {
        if (!released) {
          released = true;
          try {
            child.kill();
          } catch {}
        }
      },
    };
  }

  if (response?.status === "busy") {
    try {
      child.stdin.end();
    } catch {}
    await exitPromise;
    return {
      status: "busy",
      canonicalPath,
      owner: response.owner,
    };
  }

  try {
    child.kill();
  } catch {}
  throw new FluxGraphMcpError(
    response?.code || "OWNERSHIP_HELPER_FAILED",
    `Failed to probe project ownership for ${canonicalPath}`,
  );
}

export async function invokeOpenProjectTcp(endpoint, { projectPath, toolName, input }, options = {}) {
  let address;
  try {
    address = new URL(endpoint);
    if (address.protocol !== "tcp:" || !address.hostname || !address.port) {
      throw new Error("Invalid endpoint");
    }
  } catch {
    throw new FluxGraphMcpError("RUNTIME_HOST_UNAVAILABLE", `Invalid runtime host endpoint: ${endpoint}`);
  }

  const timeoutMs = Number(options.timeoutMs ?? 30_000);
  return sendSingleLineTcpJson(
    address,
    { requestId: randomUUID(), projectPath, toolName, input },
    {
      timeoutMs,
      unavailableCode: "RUNTIME_HOST_UNAVAILABLE",
      connectFailMessage: "Open Project Runtime Host connection failed",
      invalidResponseMessage: "Invalid response from Open Project Runtime Host.",
    },
  );
}

function sendSingleLineTcpJson(
  address,
  payload,
  { timeoutMs, unavailableCode, connectFailMessage, invalidResponseMessage },
) {
  return new Promise((resolveTcp, rejectTcp) => {
    let output = "";
    let settled = false;
    const socket = createConnection({ host: address.hostname, port: Number(address.port) });
    socket.setEncoding("utf8");
    if (timeoutMs > 0) socket.setTimeout(timeoutMs);

    const finishError = (code, message, details) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      rejectTcp(new FluxGraphMcpError(code, message, details));
    };

    const tryParseAndFinish = (raw) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      try {
        const parsed = JSON.parse(raw);
        if (parsed?.ok === true) {
          resolveTcp(parsed.value ?? null);
          return;
        }
        if (parsed?.ok === false && parsed.error) {
          rejectTcp(
            new FluxGraphMcpError(
              parsed.error.code || "TOOL_EXECUTION_FAILED",
              parsed.error.message || "Request failed.",
              parsed.error.details,
            ),
          );
          return;
        }
        rejectTcp(new FluxGraphMcpError(unavailableCode, invalidResponseMessage));
      } catch {
        rejectTcp(new FluxGraphMcpError(unavailableCode, invalidResponseMessage));
      }
    };

    socket.once("connect", () => {
      socket.write(`${JSON.stringify(payload)}\n`);
    });
    socket.on("data", (chunk) => {
      output += chunk;
      const nl = output.indexOf("\n");
      if (nl !== -1) {
        tryParseAndFinish(output.slice(0, nl));
      }
    });
    socket.once("timeout", () => {
      finishError(unavailableCode, `${connectFailMessage}: timed out after ${timeoutMs}ms`);
    });
    socket.once("error", (err) => {
      finishError(unavailableCode, `${connectFailMessage}: ${err.message}`);
    });
    socket.once("end", () => {
      if (!settled) tryParseAndFinish(output);
    });
  });
}

export async function invokeClosedProjectCli(toolName, canonicalPath, input, options = {}) {
  const cliEntry = resolveCliEntryPath();
  const helperPath = resolveOwnershipHelperPath();
  const args = [
    cliEntry,
    "tool",
    "invoke",
    toolName,
    "--project",
    canonicalPath,
    "--input",
    JSON.stringify(input ?? {}),
    ...(options.allowUpgrade ? ["--allow-upgrade"] : []),
  ];

  return new Promise((resolveCli, rejectCli) => {
    const child = spawn(process.execPath, args, {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        PROJECT_GRAPH_OWNERSHIP_HELPER_PATH: helperPath,
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.once("error", (err) => {
      rejectCli(new FluxGraphMcpError("CLI_EXECUTION_FAILED", `Failed to spawn CLI: ${err.message}`));
    });
    child.once("close", (code) => {
      if (code === 0) {
        try {
          resolveCli(stdout.trim() ? JSON.parse(stdout) : null);
        } catch {
          rejectCli(new FluxGraphMcpError("CLI_INVALID_OUTPUT", `CLI returned non-JSON stdout: ${stdout.slice(0, 400)}`));
        }
        return;
      }
      try {
        const parsedErr = JSON.parse(stderr.trim());
        rejectCli(
          new FluxGraphMcpError(
            parsedErr?.code || "TOOL_EXECUTION_FAILED",
            parsedErr?.message || stderr.trim() || `CLI exited with code ${code}`,
            parsedErr?.details,
          ),
        );
      } catch {
        rejectCli(
          new FluxGraphMcpError(
            "TOOL_EXECUTION_FAILED",
            stderr.trim() || stdout.trim() || `CLI exited with code ${code}`,
          ),
        );
      }
    });
  });
}

export async function invokeCanvasTool(toolName, args = {}, options = {}) {
  const { projectPath, allowUpgrade = false, ...input } = args ?? {};
  const probe = await tryHoldProject(projectPath);

  if (probe.status === "busy") {
    if (probe.owner?.kind === "connectable") {
      return await invokeOpenProjectTcp(probe.owner.endpoint, {
        projectPath: probe.canonicalPath,
        toolName,
        input,
      });
    }
    await new Promise((r) => setTimeout(r, 800));
    const retryProbe = await tryHoldProject(probe.canonicalPath);
    if (retryProbe.status === "busy") {
      if (retryProbe.owner?.kind === "connectable") {
        return await invokeOpenProjectTcp(retryProbe.owner.endpoint, {
          projectPath: retryProbe.canonicalPath,
          toolName,
          input,
        });
      }
      throw new FluxGraphMcpError("PROJECT_BUSY", "Project is currently owned by another process.");
    }
    try {
      if (options.fastClosedHandler && !allowUpgrade) {
        const fastResult = await options.fastClosedHandler(retryProbe.canonicalPath, input);
        if (fastResult !== undefined) return fastResult;
      }
    } finally {
      await retryProbe.release();
    }
    return await invokeClosedProjectCli(toolName, retryProbe.canonicalPath, input, { allowUpgrade });
  }

  try {
    if (options.fastClosedHandler && !allowUpgrade) {
      const fastResult = await options.fastClosedHandler(probe.canonicalPath, input);
      if (fastResult !== undefined) return fastResult;
    }
  } finally {
    await probe.release();
  }
  return await invokeClosedProjectCli(toolName, probe.canonicalPath, input, { allowUpgrade });
}

export function resolveAppControlPath() {
  if (process.env.PROJECT_GRAPH_OWNERSHIP_DIRECTORY) {
    return join(dirname(process.env.PROJECT_GRAPH_OWNERSHIP_DIRECTORY), "app-control.json");
  }
  const appData =
    process.platform === "win32"
      ? (process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"))
      : process.platform === "darwin"
        ? join(homedir(), "Library", "Application Support")
        : (process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"));
  return join(appData, "liren.project-graph", "app-control.json");
}

export async function invokeAppControl({ action, projectPath, saveFirst = false }) {
  let resolvedProjectPath;
  if (action !== "app_status") {
    resolvedProjectPath = canonicalizePrgPath(projectPath);
  }
  let endpoint;
  try {
    const raw = readFileSync(resolveAppControlPath(), "utf8");
    const parsed = JSON.parse(raw);
    if (typeof parsed?.endpoint !== "string" || !parsed.endpoint) {
      throw new Error("Missing endpoint");
    }
    endpoint = parsed.endpoint;
  } catch {
    throw new FluxGraphMcpError("APP_NOT_RUNNING", "Flux Graph desktop application is not running.");
  }

  let address;
  try {
    address = new URL(endpoint);
    if (address.protocol !== "tcp:" || !address.hostname || !address.port) throw new Error("Invalid endpoint");
  } catch {
    throw new FluxGraphMcpError("APP_NOT_RUNNING", "Flux Graph desktop application is not running.");
  }

  return await sendSingleLineTcpJson(
    address,
    {
      action,
      requestId: randomUUID(),
      ...(resolvedProjectPath ? { projectPath: resolvedProjectPath } : {}),
      ...(saveFirst ? { saveFirst: true } : {}),
    },
    {
      timeoutMs: 15_000,
      unavailableCode: "APP_NOT_RUNNING",
      connectFailMessage: "Flux Graph desktop application is not running",
      invalidResponseMessage: "Invalid response from Flux Graph app control.",
    },
  );
}

let cachedCatalog = null;

export function loadBuiltInCanvasToolCatalog() {
  if (cachedCatalog) return cachedCatalog;
  const cacheFile = join(SELF_DIR, "builtin-tools-cache.json");
  if (existsSync(cacheFile)) {
    try {
      const parsed = JSON.parse(readFileSync(cacheFile, "utf8"));
      if (Array.isArray(parsed) && parsed.length > 0) {
        cachedCatalog = parsed;
        return cachedCatalog;
      }
    } catch {}
  }

  const cliEntry = resolveCliEntryPath();
  const res = spawnSync(process.execPath, [cliEntry, "tool", "list"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    windowsHide: true,
  });
  if (res.status !== 0) {
    throw new FluxGraphMcpError("CLI_UNAVAILABLE", res.stderr || "Failed to load built-in tool catalog from CLI.");
  }
  cachedCatalog = JSON.parse(res.stdout);
  return cachedCatalog;
}
