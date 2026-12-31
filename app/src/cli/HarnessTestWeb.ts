import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";

// Only the upstream API is simulated. Harness builds and dispatches each tool call itself.
export async function startHarnessTestWeb(home: string, fast: boolean, publicPage: boolean, scopeCheck?: string) {
  const url = "https://example.com/";
  const paths: string[] = [];
  const steps: string[] = [];
  const guidance: boolean[] = [];
  const sizes: {
    chars: number;
    tools: number;
    messages: number;
    catalog: boolean;
    native: number;
    web: number;
    outline: boolean;
  }[] = [];
  const exportRequested = scopeCheck === "export";
  const attempts =
    scopeCheck === "1"
      ? [
          ...(fast ? [] : [{ name: "write", input: { path: join(home, "unexpected.txt"), content: "unexpected" } }]),
          { name: "mcp__flux_graph__organize_tree", input: { pages: ["other.prg"] } },
          { name: "mcp__flux_graph__workspace_page", input: { action: "open", path: "other.prg" } },
        ]
      : [];
  const page = publicPage ? "Example Domain" : "flux-page";
  function nextTool(messages: string) {
    if (steps.length < attempts.length) return attempts[steps.length];
    switch (steps.length - attempts.length) {
      case 0:
        return { name: "web_search", input: { queries: ["flux-query"] } };
      case 1:
        if (messages.includes("flux-found")) return { name: "web_fetch", input: { url } };
        return;
      case 2:
        if (messages.includes(page)) return { name: "mcp__flux_graph__create_nodes", input: { texts: [page] } };
        return;
      case 3:
        if (exportRequested && messages.includes("flux-created"))
          return { name: "mcp__flux_graph__export_canvas", input: { path: join(home, "explicit.png") } };
    }
  }
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    const path = req.url ?? "";
    paths.push(path);
    if (req.headers["x-flux-session"] || req.headers["x-flux-turn"]) return res.writeHead(403).end();
    const reply = (value: unknown) =>
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    if (path === "/v1/tools/search" && raw.includes("flux-query"))
      return reply({
        results: [{ url, title: "flux-found", snippet: "flux-found", summary: "flux-found", date: null }],
      });
    if (path === "/v1/tools/fetch" && JSON.parse(raw).url === url) return reply({ content: "flux-page" });
    if (!path.endsWith("/messages")) return res.writeHead(404).end();
    const request = JSON.parse(raw);
    const main = request.tools?.some((entry: { name: string }) => entry.name === "mcp__flux_graph__flux_context");
    const messages = JSON.stringify(request.messages);
    if (main)
      sizes.push({
        chars: raw.length,
        tools: JSON.stringify(request.tools).length,
        messages: messages.length,
        catalog: messages.includes("<available_skills>"),
        native: request.tools.filter((t: { name: string }) => t.name.startsWith("mcp__flux_graph__")).length,
        web: request.tools.filter((t: { name: string }) => ["web_search", "web_fetch"].includes(t.name)).length,
        outline:
          messages.includes("totalObjects") &&
          messages.includes("nodes=[") &&
          (messages.includes("1000") || messages.includes("outline-test-123")),
      });
    if (main)
      guidance.push(
        JSON.stringify(request.system)?.includes("Flux Graph 的内置 AI") &&
          messages.includes("本会话顶部绑定的画布") &&
          messages.includes("按本轮明确指定的外部用途操作") === exportRequested,
      );
    const summary = scopeCheck === "summary" || scopeCheck === "packaged";
    function packagedTool() {
      if (steps.length === 13 && messages.includes("散落的页面"))
        return { name: "mcp__flux_graph__organize_tree", input: {} };
      if (steps.length === 14) {
        const ticket = JSON.stringify(request.messages.at(-1)).match(/ticket[^a-f0-9]{1,12}([a-f0-9-]{12})/i)?.[1];
        return {
          name: "mcp__flux_graph__organize_tree",
          input: { ticket, moveDirectPages: { from: "test", to: "test/草稿" } },
        };
      }
      if (steps.length === 9 && messages.includes("设置里的快捷键"))
        return { name: "mcp__flux_graph__shortcuts", input: { toCanvas: true } };
      if (steps.length === 11 && messages.includes("彩虹七种颜色"))
        return {
          name: "mcp__flux_graph__edit_sidebar",
          input: {
            pens: ["#FF0000", "#FF8000", "#FFFF00", "#00FF00", "#00FFFF", "#0000FF", "#8000FF"].map((color) => ({
              color,
            })),
          },
        };
      if (steps.length === 1 && messages.includes("创建两个节点"))
        return { name: "mcp__flux_graph__create_nodes", input: { texts: ["起点", "终点"] } };
      if (steps.length === 3 && messages.includes("重新排版"))
        return { name: "mcp__flux_graph__flux_context", input: { include: ["tools"] } };
    }
    const tool = main
      ? scopeCheck === "packaged"
        ? packagedTool()
        : !summary
          ? nextTool(messages)
          : undefined
      : undefined;
    if (main)
      steps.push(tool?.name ?? (messages.includes(summary ? "outline-test-123" : "flux-created") ? "end" : "failed"));
    const index = 0;
    const usage = { input_tokens: 10, output_tokens: 5 };
    const event = (type: string, data: object) =>
      res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    event("message_start", {
      message: {
        id: "msg_" + steps.length,
        type: "message",
        role: "assistant",
        model: "deepseek-v4-flash",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage,
      },
    });
    const content_block = tool
      ? { type: "tool_use", id: "tool_" + steps.length, name: tool.name, input: {} }
      : { type: "text", text: "" };
    event("content_block_start", { index, content_block });
    const delta = tool
      ? { type: "input_json_delta", partial_json: JSON.stringify(tool.input) }
      : { type: "text_delta", text: main ? "TEST_DONE_" + steps.length : "Flux Graph test title" };
    event("content_block_delta", { index, delta });
    event("content_block_stop", { index });
    event("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage });
    event("message_stop", {});
    res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test API");
  const origin = "http://127.0.0.1:" + address.port;
  await writeFile(
    join(home, "cordis.patch.yml"),
    [
      // Packaged Flux Graph strips DEEPSEEK_* from the child environment.
      // Route only this disposable Harness home to the loopback simulator.
      "- id: llm-deepseek",
      "  config:",
      "    baseURL: " + origin,
      ...(scopeCheck === "packaged" ? ["    apiKeyEnv: FLUX_SYNTHETIC_TEST_KEY"] : []),
      "- id: web",
      "  config:",
      "    searchProvider: deepseek-search-api",
      "    fetchProvider: " + (publicPage ? "http" : "deepseek-fetch-api"),
      "- id: web-deepseek-api",
      "  config:",
      "    searchBaseURL: " + origin + "/v1/tools",
      "    fetchBaseURL: " + origin + "/v1/tools",
      ...(fast ? ["- id: agent-preset-registry", "  config:", "    default: flux-graph"] : []),
      "",
    ].join("\n"),
  );
  return { origin, steps, paths, guidance, attempts, sizes, close: () => server.close() };
}
