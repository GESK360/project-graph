import { fileURLToPath } from "node:url";
import type { ClosedProjectInvocationResult } from "./ClosedProjectInvocation";
import { createProjectGraphCliRuntime } from "./ProjectGraphCliRuntime";
import type { ClosedProjectRuntimeOptions } from "./ProjectGraphCliRuntime";
import {
  projectGraphCliRuntimeCompatibilityPlugin,
  projectGraphCliRuntimeStubDescriptors,
  resolveProjectGraphCliRuntimeStubs,
} from "./ProjectGraphCliRuntimeCompatibility";

async function invokeClosedProjectToolInDevelopment(
  options: ClosedProjectRuntimeOptions,
): Promise<ClosedProjectInvocationResult> {
  const [{ createServer }, { runClosedProjectRuntime }] = await Promise.all([
    import("vite"),
    import("./ProjectGraphCliClosedRuntime"),
  ]);
  if (options.abortSignal?.aborted) {
    return { ok: false, error: { code: "CANCELLED", message: "Project Graph CLI invocation was cancelled." } };
  }
  const appRoot = fileURLToPath(new URL("../..", import.meta.url));
  const stubs = resolveProjectGraphCliRuntimeStubs(import.meta.url);
  let server: Awaited<ReturnType<typeof createServer>> | undefined;
  return runClosedProjectRuntime(
    options.toolName,
    async () => {
      server = await createServer({
        configFile: false,
        root: appRoot,
        logLevel: "silent",
        optimizeDeps: { noDiscovery: true },
        ssr: { noExternal: ["@platejs/math"] },
        resolve: {
          alias: [
            ...projectGraphCliRuntimeStubDescriptors.map(({ matcher, stubKey }) => ({
              find: matcher,
              replacement: stubs[stubKey],
            })),
            { find: "@", replacement: `${appRoot}/src` },
          ],
        },
        // 每个 CLI 进程只执行一次命令，不需要监听整个工作区的文件变化。
        server: { middlewareMode: true, watch: null },
        plugins: [projectGraphCliRuntimeCompatibilityPlugin(stubs)],
      });
      const runtime = (await server.ssrLoadModule("/src/cli/ClosedProjectInvocation.ts")) as {
        invokeClosedProjectTool: (
          value: typeof options,
          loadModule: (id: string) => Promise<Record<string, unknown>>,
        ) => Promise<ClosedProjectInvocationResult>;
      };
      return runtime.invokeClosedProjectTool(options, (id) => server!.ssrLoadModule(id));
    },
    [async () => server?.close()],
  );
}

export const { runPathRoutedInvocation, runAppControlInvocation } = createProjectGraphCliRuntime(
  invokeClosedProjectToolInDevelopment,
);
