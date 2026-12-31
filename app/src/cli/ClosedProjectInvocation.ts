import { stat, writeFile } from "node:fs/promises";
import { Project, ProjectState } from "@/core/Project";
import { FileSystemProviderFile } from "./ClosedProjectFileSystemProvider";
import { ClosedProjectEffects } from "./ClosedProjectEffects";
import { finalizeRuntimeCleanup, runtimeCleanupFailure, RuntimeCleanupError } from "@/core/RuntimeCleanup";
import { compareProjectVersions, LATEST_PROJECT_VERSION, parseProjectFile } from "@/core/ProjectFile";
import {
  createClosedSqliteV3Project,
  getClosedArchiveAction,
  readClosedProjectSource,
  saveClosedV3SqliteProject,
} from "./ClosedProjectSqliteV3";
import {
  AIObjectReferenceRegistry,
  type AIObjectReferenceSnapshot,
} from "@/core/service/dataManageService/aiEngine/AIObjectReferenceRegistry";
import {
  BuiltInToolCapabilityUnavailableError,
  executePreparedBuiltInTool,
  prepareBuiltInToolInvocation,
  type AcquiredBuiltInToolCapabilities,
  type BuiltInToolCapability,
  type BuiltInToolRuntimeHost,
} from "@/core/service/dataManageService/aiEngine/BuiltInToolRegistry";
import { classifyBuiltInToolRuntimeError } from "@/core/service/dataManageService/aiEngine/BuiltInToolRuntimeError";
import { canClosedProjectProvideCapabilities } from "@/core/service/dataManageService/aiEngine/BuiltInToolRuntimeProfiles";
// The serializer registers decorated classes when their modules load.
import "@/core/stage/stageObject/association/LineEdge";
import { StageManager } from "@/core/stage/stageManager/StageManager";
import { deserialize } from "@graphif/serializer";
import { Decoder } from "@msgpack/msgpack";
import { URI } from "vscode-uri";
import {
  loadProjectReferences,
  OwnershipHelperError,
  saveProjectReferences,
  type OwnershipHelperCliError,
} from "./OwnershipHelper";

export type ProjectGraphCliOperationalError =
  | OwnershipHelperCliError
  | {
      code:
        | "PROJECT_UPGRADE_REQUIRED"
        | "PROJECT_VERSION_UNSUPPORTED"
        | "PROJECT_LOAD_FAILED"
        | "PROJECT_MUST_BE_OPEN"
        | "TOOL_EXECUTION_FAILED"
        | "PROJECT_SAVE_FAILED"
        | "CANCELLED";
      message: string;
    }
  | {
      code: "invalid_ref_format" | "unknown_ref" | "stale_ref" | "wrong_ref_kind";
      message: string;
      details: { ref: string };
    }
  | {
      code: "PROJECT_REFERENCE_SAVE_FAILED";
      message: string;
      details?: { projectSaved: true };
    }
  | {
      code: "RUNTIME_CLEANUP_FAILED";
      message: string;
      details?: {
        executionError: { code: string; message: string; details?: unknown };
      };
    };

export type ClosedProjectInvocationResult =
  | { ok: true; value: unknown }
  | { ok: false; error: ProjectGraphCliOperationalError };

type ServiceConstructor = { id?: string; new (...args: any[]): any };
type ClosedProjectModuleLoader = (id: string) => Promise<Record<string, unknown>>;

type ClosedProjectServiceDescriptor = {
  moduleId: string;
  exportName: string;
  load: () => Promise<unknown>;
};

const closedProjectServices = {
  history: {
    moduleId: "/src/core/stage/stageManager/StageHistoryManager.tsx",
    exportName: "HistoryManager",
    load: () => import("@/core/stage/stageManager/StageHistoryManager"),
  },
  section: {
    moduleId: "/src/core/stage/stageManager/basicMethods/SectionMethods.tsx",
    exportName: "SectionMethods",
    load: () => import("@/core/stage/stageManager/basicMethods/SectionMethods"),
  },
  sectionInOut: {
    moduleId: "/src/core/stage/stageManager/concreteMethods/StageSectionInOutManager.tsx",
    exportName: "SectionInOutManager",
    load: () => import("@/core/stage/stageManager/concreteMethods/StageSectionInOutManager"),
  },
  syncAssociation: {
    moduleId: "/src/core/stage/stageManager/concreteMethods/StageSyncAssociationManager.tsx",
    exportName: "StageSyncAssociationManager",
    load: () => import("@/core/stage/stageManager/concreteMethods/StageSyncAssociationManager"),
  },
  delete: {
    moduleId: "/src/core/stage/stageManager/concreteMethods/StageDeleteManager.tsx",
    exportName: "DeleteManager",
    load: () => import("@/core/stage/stageManager/concreteMethods/StageDeleteManager"),
  },
  text: {
    moduleId: "/src/core/render/canvas2d/basicRenderer/textRenderer.tsx",
    exportName: "TextRenderer",
    load: () => import("@/core/render/canvas2d/basicRenderer/textRenderer"),
  },
  graph: {
    moduleId: "/src/core/stage/stageManager/basicMethods/GraphMethods.tsx",
    exportName: "GraphMethods",
    load: () => import("@/core/stage/stageManager/basicMethods/GraphMethods"),
  },
  entityMove: {
    moduleId: "/src/core/stage/stageManager/concreteMethods/StageEntityMoveManager.tsx",
    exportName: "EntityMoveManager",
    load: () => import("@/core/stage/stageManager/concreteMethods/StageEntityMoveManager"),
  },
  layout: {
    moduleId: "/src/core/service/controlService/autoLayoutEngine/mainTick.tsx",
    exportName: "AutoLayout",
    load: () => import("@/core/service/controlService/autoLayoutEngine/mainTick"),
  },
  fastTreeLayout: {
    moduleId: "/src/core/service/controlService/autoLayoutEngine/autoLayoutFastTreeMode.tsx",
    exportName: "AutoLayoutFastTree",
    load: () => import("@/core/service/controlService/autoLayoutEngine/autoLayoutFastTreeMode"),
  },
  stageImport: {
    moduleId: "/src/core/service/dataGenerateService/stageImportEngine/stageImportEngine.tsx",
    exportName: "StageImport",
    load: () => import("@/core/service/dataGenerateService/stageImportEngine/stageImportEngine"),
  },
  nodeConnector: {
    moduleId: "/src/core/stage/stageManager/concreteMethods/StageNodeConnector.tsx",
    exportName: "NodeConnector",
    load: () => import("@/core/stage/stageManager/concreteMethods/StageNodeConnector"),
  },
  stageTable: {
    moduleId: "/src/core/service/dataManageService/stageTableService/StageTableService.tsx",
    exportName: "StageTableService",
    load: () => import("@/core/service/dataManageService/stageTableService/StageTableService"),
  },
} satisfies Record<string, ClosedProjectServiceDescriptor>;

export async function loadPrecompiledClosedProjectModule(id: string): Promise<Record<string, unknown>> {
  const service = Object.values(closedProjectServices).find(({ moduleId }) => moduleId === id);
  if (!service) throw new Error(`Closed Project module is unavailable: ${id}`);
  return (await service.load()) as Record<string, unknown>;
}

const closedProjectCapabilityServices: Partial<
  Record<BuiltInToolCapability, readonly ClosedProjectServiceDescriptor[]>
> = {
  history: [closedProjectServices.history],
  delete: [
    closedProjectServices.section,
    closedProjectServices.sectionInOut,
    closedProjectServices.syncAssociation,
    closedProjectServices.delete,
  ],
  text: [closedProjectServices.text, closedProjectServices.syncAssociation],
  graph: [closedProjectServices.graph],
  layout: [closedProjectServices.entityMove, closedProjectServices.layout],
  "tree-import": [
    closedProjectServices.entityMove,
    closedProjectServices.fastTreeLayout,
    closedProjectServices.stageImport,
  ],
  "node-connect": [closedProjectServices.nodeConnector, closedProjectServices.section, closedProjectServices.sectionInOut],
  table: [
    closedProjectServices.history,
    closedProjectServices.section,
    closedProjectServices.sectionInOut,
    closedProjectServices.syncAssociation,
    closedProjectServices.text,
    closedProjectServices.stageTable,
  ],
};

function loadServiceOnce(project: Project, service: ServiceConstructor): void {
  if (!service.id || !project.getService(service.id as keyof Project & string)) project.loadService(service);
}

async function loadClosedProjectCapability(
  project: Project,
  capability: BuiltInToolCapability,
  loadModule: ClosedProjectModuleLoader,
): Promise<void> {
  if (capability === "effects") loadServiceOnce(project, ClosedProjectEffects);
  for (const service of closedProjectCapabilityServices[capability] ?? []) {
    const loaded = (await loadModule(service.moduleId))[service.exportName];
    if (typeof loaded !== "function") throw new Error(`Closed Project service is unavailable: ${service.exportName}`);
    loadServiceOnce(project, loaded as ServiceConstructor);
  }
}

function createClosedProject(
  parsed: Awaited<ReturnType<typeof parseProjectFile>>,
  attachments: Map<string, Blob>,
  canonicalPath: string,
): {
  project: Project;
  dispose(): Promise<void>;
} {
  const project = new Project(URI.file(canonicalPath));
  project.isOffscreen = true;
  project.registerFileSystemProvider("file", FileSystemProviderFile);
  project.attachments = attachments;
  project.tags = parsed.tags;
  project.references = parsed.references;
  project.metadata = parsed.metadata;
  project.table = parsed.table;
  project.readme = parsed.readme;
  project.stage = deserialize(parsed.serializedStageObjects, project);
  project.loadService(StageManager);
  project.stageManager.updateReferences();
  project.projectState = ProjectState.Saved;
  return {
    project,
    async dispose() {
      await project.dispose();
      project.stage.length = 0;
    },
  };
}

function createClosedProjectRuntimeHost(
  project: Project,
  references: AIObjectReferenceRegistry,
  loadModule: ClosedProjectModuleLoader,
  beforeExecutorInvoke?: () => void | Promise<void>,
): BuiltInToolRuntimeHost {
  return {
    beforeExecutorInvoke,
    canProvideCapabilities: canClosedProjectProvideCapabilities,
    async acquireCapabilities(capabilities, context): Promise<AcquiredBuiltInToolCapabilities> {
      const acquired: Record<string, unknown> = {};
      for (const capability of capabilities) {
        if (capability === "project") acquired.project = project;
        else if (capability === "references") acquired.references = references;
        else if (capability === "abort-signal") acquired[capability] = context.abortSignal;
        else {
          await loadClosedProjectCapability(project, capability, loadModule);
          acquired[capability] = true;
        }
      }
      return acquired as AcquiredBuiltInToolCapabilities;
    },
  };
}

type ClosedProjectLifecycle = {
  attachments: Map<string, Blob>;
  disposeProject?: () => Promise<void>;
};

async function executeClosedProjectTool(
  options: {
    toolName: string;
    input: unknown;
    canonicalPath: string;
    allowUpgrade: boolean;
    abortSignal?: AbortSignal;
  },
  loadModule: ClosedProjectModuleLoader,
  lifecycle: ClosedProjectLifecycle,
): Promise<ClosedProjectInvocationResult> {
  const { attachments } = lifecycle;
  let prepared;
  try {
    prepared = prepareBuiltInToolInvocation(options.toolName, options.input, canClosedProjectProvideCapabilities);
  } catch (error) {
    if (error instanceof BuiltInToolCapabilityUnavailableError) {
      return {
        ok: false,
        error: { code: "PROJECT_MUST_BE_OPEN", message: "This tool requires a matching Open Project." },
      };
    }
    return { ok: false, error: { code: "TOOL_EXECUTION_FAILED", message: "Built-in tool execution failed." } };
  }
  let source: Awaited<ReturnType<typeof readClosedProjectSource>>;
  try {
    source = await readClosedProjectSource(options.canonicalPath);
  } catch {
    return { ok: false, error: { code: "PROJECT_LOAD_FAILED", message: "Project file could not be loaded." } };
  }

  let loadedProject: { project: Project; dispose(): Promise<void> };
  if (source.format === "sqlite") {
    try {
      const v3 = await createClosedSqliteV3Project(options.canonicalPath, attachments);
      const v3Cmp = compareProjectVersions(v3.formatVersion, LATEST_PROJECT_VERSION);
      if (v3Cmp > 0) {
        await v3.dispose();
        return {
          ok: false,
          error: {
            code: "PROJECT_VERSION_UNSUPPORTED",
            message: "Project version is newer than this Project Graph runtime.",
          },
        };
      }
      loadedProject = { project: v3.project, dispose: v3.dispose };
    } catch {
      return { ok: false, error: { code: "PROJECT_LOAD_FAILED", message: "Project file could not be loaded." } };
    }
  } else {
    let parsed;
    try {
      parsed = await parseProjectFile(source.bytes, new Decoder(), attachments);
    } catch {
      return { ok: false, error: { code: "PROJECT_LOAD_FAILED", message: "Project file could not be loaded." } };
    }

    const action = getClosedArchiveAction(parsed.metadata.version, options.allowUpgrade);
    if (action === "unsupported") {
      return {
        ok: false,
        error: {
          code: "PROJECT_VERSION_UNSUPPORTED",
          message: "Project version is newer than this Project Graph runtime.",
        },
      };
    }
    if (action === "upgrade_required") {
      return {
        ok: false,
        error: { code: "PROJECT_UPGRADE_REQUIRED", message: "Project must be upgraded before it can be invoked." },
      };
    }
    if (action === "upgrade") {
      try {
        const fileInfo = await stat(options.canonicalPath).catch(() => undefined);
        const { ProjectUpgrader } = await import("@/core/stage/ProjectUpgrader");
        [parsed.serializedStageObjects, parsed.metadata] = ProjectUpgrader.upgradeNAnyToNLatest(
          parsed.serializedStageObjects,
          parsed.metadata,
          {
            defaultCreatedAt:
              fileInfo && Number.isFinite(fileInfo.birthtimeMs) && fileInfo.birthtimeMs > 0
                ? Math.trunc(fileInfo.birthtimeMs)
                : undefined,
            defaultUpdatedAt:
              fileInfo && Number.isFinite(fileInfo.mtimeMs) && fileInfo.mtimeMs > 0
                ? Math.trunc(fileInfo.mtimeMs)
                : undefined,
          },
        );
      } catch {
        return { ok: false, error: { code: "PROJECT_LOAD_FAILED", message: "Project file could not be loaded." } };
      }
    }

    loadedProject = createClosedProject(parsed, attachments, options.canonicalPath);
  }
  const project = loadedProject.project;
  lifecycle.disposeProject = loadedProject.dispose;
  let pendingReferenceSnapshot: AIObjectReferenceSnapshot | undefined;
  const references = new AIObjectReferenceRegistry(project, (snapshot) => {
    pendingReferenceSnapshot = snapshot;
  });
  try {
    const storedReferences = await loadProjectReferences(project, options.abortSignal);
    if (storedReferences) references.restoreSnapshot(storedReferences);
  } catch (error) {
    if (options.abortSignal?.aborted) {
      return { ok: false, error: { code: "CANCELLED", message: "Project Graph CLI invocation was cancelled." } };
    }
    if (error instanceof OwnershipHelperError) return { ok: false, error: error.cliError };
    return { ok: false, error: { code: "PROJECT_LOAD_FAILED", message: "Project file could not be loaded." } };
  }

  const executorReadyPath = process.env.PROJECT_GRAPH_CLI_EXECUTOR_READY_PATH;
  let value: unknown;
  if (options.abortSignal?.aborted) {
    return { ok: false, error: { code: "CANCELLED", message: "Project Graph CLI invocation was cancelled." } };
  }
  try {
    value = await executePreparedBuiltInTool(
      prepared,
      createClosedProjectRuntimeHost(
        project,
        references,
        loadModule,
        executorReadyPath ? () => writeFile(executorReadyPath, process.hrtime.bigint().toString()) : undefined,
      ),
      { abortSignal: options.abortSignal },
    );
  } catch (error) {
    if (options.abortSignal?.aborted) {
      return { ok: false, error: { code: "CANCELLED", message: "Project Graph CLI invocation was cancelled." } };
    }
    const referenceError = classifyBuiltInToolRuntimeError(error);
    if (referenceError) return { ok: false, error: referenceError };
    return { ok: false, error: { code: "TOOL_EXECUTION_FAILED", message: "Built-in tool execution failed." } };
  }
  if (options.abortSignal?.aborted) {
    return { ok: false, error: { code: "CANCELLED", message: "Project Graph CLI invocation was cancelled." } };
  }

  let projectSaved = false;
  if (project.projectState === ProjectState.Unsaved) {
    try {
      if (source.format === "sqlite") {
        await saveClosedV3SqliteProject(options.canonicalPath, project);
      } else {
        await project.save({ includeThumbnail: false });
      }
      projectSaved = true;
    } catch (error) {
      if (error instanceof RuntimeCleanupError) {
        return runtimeCleanupFailure({ code: "PROJECT_SAVE_FAILED", message: "Project could not be saved." });
      }
      return { ok: false, error: { code: "PROJECT_SAVE_FAILED", message: "Project could not be saved." } };
    }
  }
  if (!projectSaved && options.abortSignal?.aborted) {
    return { ok: false, error: { code: "CANCELLED", message: "Project Graph CLI invocation was cancelled." } };
  }

  if (pendingReferenceSnapshot) {
    try {
      await saveProjectReferences(project, pendingReferenceSnapshot, options.abortSignal);
    } catch (error) {
      if (options.abortSignal?.aborted) {
        return { ok: false, error: { code: "CANCELLED", message: "Project Graph CLI invocation was cancelled." } };
      }
      if (error instanceof OwnershipHelperError) return { ok: false, error: error.cliError };
      if (error instanceof RuntimeCleanupError) {
        return runtimeCleanupFailure({
          code: "PROJECT_REFERENCE_SAVE_FAILED",
          message: "Project Object References could not be saved.",
          ...(projectSaved ? { details: { projectSaved: true as const } } : {}),
        });
      }
      return {
        ok: false,
        error: {
          code: "PROJECT_REFERENCE_SAVE_FAILED",
          message: "Project Object References could not be saved.",
          ...(projectSaved ? { details: { projectSaved: true as const } } : {}),
        },
      };
    }
  }
  return { ok: true, value };
}

export async function invokeClosedProjectTool(
  options: {
    toolName: string;
    input: unknown;
    canonicalPath: string;
    allowUpgrade: boolean;
    abortSignal?: AbortSignal;
  },
  loadModule: ClosedProjectModuleLoader,
): Promise<ClosedProjectInvocationResult> {
  const lifecycle: ClosedProjectLifecycle = { attachments: new Map() };
  let result: ClosedProjectInvocationResult;
  try {
    result = await executeClosedProjectTool(options, loadModule, lifecycle);
  } catch {
    result = { ok: false, error: { code: "TOOL_EXECUTION_FAILED", message: "Built-in tool execution failed." } };
  }
  return finalizeRuntimeCleanup(result, [
    async () => lifecycle.disposeProject?.(),
    () => lifecycle.attachments.clear(),
  ]);
}
