import { Project, ProjectState } from "@/core/Project";
import { onNewDraft, onOpenFile } from "@/core/service/GlobalMenu";
import { enableCliDesktopAcceptanceAdapter } from "@/core/service/dataManageService/aiEngine/CliDesktopAcceptanceAdapter";
import { CollisionBox } from "@/core/stage/stageObject/collisionBox/collisionBox";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { activeTabAtom, store, tabsAtom } from "@/state";
import { Vector } from "@graphif/data-structures";
import { Rectangle, SymmetryCurve } from "@graphif/shapes";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { URI } from "vscode-uri";
import type {
  CliDesktopAcceptanceCategory,
  CliDesktopAcceptanceManifest,
  CliDesktopAcceptanceState,
} from "./ProjectGraphCliDesktopAcceptanceProtocol";

async function writeState(state: CliDesktopAcceptanceState): Promise<void> {
  await invoke("write_cli_desktop_acceptance_state", { state });
}

async function renderSettled(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

async function checkHarnessBatches() {
  const { HarnessConversations, runHarnessTool } =
    await import("@/core/service/dataManageService/aiEngine/FluxHarness");
  const { TabWorkspace } = await import("@/core/TabWorkspace");
  const project = await onNewDraft({ inMemoryOnly: true });
  const session = new HarnessConversations({ getItem: () => null, setItem: () => undefined });
  const timings: { task: string; calls: number; commitMs: number; frameMs: number }[] = [];
  try {
    for (let i = 0; i < 100; i++) {
      const node = new TextNode(project, { text: "item-" + i });
      node.moveTo(new Vector((i % 10) * 240, Math.floor(i / 10) * 120));
      project.stageManager.add(node, true);
    }
    project.stageManager.updateReferences();
    project.historyManager.recordStep();
    await project.docCommandBus?.flush();
    session.start("batch");
    const target = session.capture("batch")!;
    const run = (name: string, args: Record<string, unknown>) => runHarnessTool(name, args, async () => false, target);
    const measure = async (task: string, calls: number, start: number) => {
      const commitMs = Math.round(performance.now() - start);
      await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
      timings.push({ task, calls, commitMs, frameMs: Math.round(performance.now() - start) });
    };
    const refs = await session.references("batch");
    if (refs.filter((r) => r.kind === "node").length !== 100) throw new Error("Missing @ references");
    let receipt: import("@/core/service/dataManageService/aiEngine/FluxHarness").HarnessReceipt | undefined;
    const start = performance.now();
    await runHarnessTool(
      "edit_nodes",
      { apply: { scope: "all", prefix: "batch-", color: "#1256cd" } },
      async () => false,
      target,
      (entry) => {
        receipt = entry;
      },
    );
    await measure("edit_nodes", 1, start);
    const entities = () => project.stageManager.getEntities().filter((e): e is TextNode => e instanceof TextNode);
    if (
      !receipt?.undo ||
      receipt.count !== 100 ||
      entities().length !== 100 ||
      entities().some((n) => !n.text.startsWith("batch-item-") || n.color.b !== 205)
    )
      throw new Error("Batch edit or undo receipt failed");
    await receipt.undo();
    if (entities().some((n) => !n.text.startsWith("item-"))) throw new Error("Receipt did not undo all edits");
    const tableStart = performance.now();
    const page = (await run("edit_table", {})) as { ticket: string; rows: { id: number; text: string }[] };
    if (page.rows.length !== 100) throw new Error("Expected a hundred rows");
    await run("edit_table", {
      ticket: page.ticket,
      add: [{ name: "Category", type: "text" }],
      updates: Array.from({ length: 5 }, (_, group) => ({
        rows: page.rows.filter((r) => Number(r.text.slice(5)) % 5 === group).map((r) => r.id),
        cells: { Category: "g" + group },
      })),
    });
    await measure("edit_table", 2, tableStart);
    const field = project.stageTable.getColumns().find((c) => c.name === "Category")!;
    const rows = project.stageTable.getRows();
    if (rows.length !== 100 || rows.some((r) => r.tableFields[field.id] !== "g" + (Number(r.primaryText.slice(5)) % 5)))
      throw new Error("Table classification mismatch");
    target.controller.abort();
    const cancelled = await run("edit_nodes", { apply: { scope: "all", prefix: "bad" } }).then(
      () => false,
      (error) => String(error).includes("Cancelled"),
    );
    if (!cancelled || entities().some((n) => n.text.startsWith("bad"))) throw new Error("Cancellation failed");
    return { timings, cancelled, undo: true, rows: rows.length, references: refs.length };
  } finally {
    await TabWorkspace.close(project.id, { animate: false });
  }
}

async function checkHarnessDesign() {
  const { Section } = await import("@/core/stage/stageObject/entity/Section");
  const { HarnessConversations, runHarnessTool } =
    await import("@/core/service/dataManageService/aiEngine/FluxHarness");
  const { TabWorkspace } = await import("@/core/TabWorkspace");
  const project = await onNewDraft({ inMemoryOnly: true });
  const stage = project.stageManager;
  const sessions = new HarnessConversations({ getItem: () => null, setItem: () => undefined });
  const run = (tool: string, input: Record<string, unknown> = {}) =>
    runHarnessTool(tool, input, async () => false, sessions.capture("design"));
  try {
    const nodes = Array.from(
      { length: 100 },
      (_, i) => new TextNode(project, { text: "item-" + i + "细节".repeat(i % 6) }),
    );
    const locked = new TextNode(project, { text: "protected" });
    locked.moveTo(new Vector(460, 0));
    const section = new Section(project, { text: "fixed", children: [locked], locked: true });
    for (const node of [...nodes, locked, section]) stage.add(node, true);
    stage.updateReferences();
    project.historyManager.recordStep();
    await project.docCommandBus?.flush();
    sessions.start("design");
    const snapshot = () =>
      JSON.stringify(
        stage
          .getEntities()
          .map((n) => {
            const r = n.collisionBox.getRectangle();
            return [
              n.uuid,
              "text" in n ? n.text : null,
              r.left,
              r.top,
              r.width,
              r.height,
              "color" in n ? n.color : null,
            ];
          })
          .sort(),
      );
    const original = snapshot();
    const before = project.historyManager.getHistoryState().undoCursor;
    const started = performance.now();
    const { ticket } = (await run("classify_canvas")) as { ticket: string };
    const groups = Array.from({ length: 5 }, (_, i) => [
      i + 2,
      ...nodes.map((_, k) => k + 1).filter((n) => n >= 7 && (n - 7) % 5 === i),
    ]);
    const result = (await run("classify_canvas", { ticket, root: 1, groups, frames: true })) as {
      frames: string[];
      nodes: number;
      edges: number;
      overlaps: number;
      skipped: number;
    };
    const elapsedMs = Math.round(performance.now() - started);
    if (
      result.nodes !== 100 ||
      result.edges !== 99 ||
      result.frames.length !== 5 ||
      stage
        .getSections()
        .filter((s) => s !== section)
        .flatMap((s) => s.children).length !== 99 ||
      result.overlaps ||
      result.skipped !== 2 ||
      !locked.collisionBox.getRectangle().location.equals(new Vector(460, 0)) ||
      project.historyManager.getHistoryState().undoCursor !== before + 1
    )
      throw new Error("Classification check failed " + JSON.stringify(result));
    await project.docCommandBus?.undo();
    if (stage.getEdges().length || original !== snapshot()) throw new Error("One undo did not restore the canvas");
    const first = stage.get(nodes[0].uuid) as TextNode;
    first.isSelected = true;
    sessions.start("design");
    await run("edit_nodes", {
      apply: {
        scope: "selected",
        style: { size: 42 },
        borderStyle: "dashed",
        ranges: [{ from: 0, to: 2, style: { fontWeight: "bold", hyperlink: "https://example.org" } }],
      },
    });
    if (first.getFontSize() !== 42 || first.textRuns[0]?.style.fontWeight !== "bold" || first.borderStyle !== "dashed")
      throw new Error("Rich text was not applied");
    const edge = project.nodeConnector.connectConnectableEntity(first, stage.get(nodes[1].uuid) as TextNode)!;
    project.historyManager.recordStep();
    await project.docCommandBus?.flush();
    const design = (await run("design_canvas")) as { ticket: string };
    await run("design_canvas", {
      ticket: design.ticket,
      layout: { mode: "grid", ids: nodes.slice(0, 6).map((n) => n.uuid), origin: [1500, 1000] },
      edges: [
        {
          id: edge.uuid,
          reverse: true,
          text: "verified",
          lineType: "dashed",
          sourceRate: [0.99, 0.5],
          targetRate: [0.01, 0.5],
        },
      ],
    });
    if (edge.target !== first || edge.text !== "verified" || edge.sourceRectangleRate.x !== 0.99)
      throw new Error("Edge change failed");
    const view = async (args: Record<string, unknown>) => {
      const { ticket } = (await run("manage_views")) as { ticket: string };
      return (await run("manage_views", { ticket, ...args })) as {
        active: { id: string; type: string };
        stats?: { widgets: { metric: number }[] };
      };
    };
    const table = await view({
      create: { type: "table", name: "Filtered" },
      conditions: [{ columnId: "name", operator: "eq", value: first.text }],
    });
    const page = (await run("edit_table")) as { ticket: string; rows: { uuid: string }[] };
    if (page.rows.length !== 1 || page.rows[0].uuid !== first.uuid) throw new Error("Filter did not isolate one row");
    await run("edit_table", {
      ticket: page.ticket,
      add: [{ name: "Score", type: "number" }],
      updates: [{ rows: [1], cells: { Score: 37 } }],
    });
    const score = project.stageTable.getColumns().find((c) => c.name === "Score")!;
    if (project.stageTable.getRows().filter((r) => r.tableFields[score.id] != null).length !== 1)
      throw new Error("Other rows were modified");
    for (const type of ["kanban", "gallery", "gantt", "calendar", "spaced_repetition"]) {
      const created = await view({ create: { type, name: "test-" + type } });
      if (created.active.type !== type) throw new Error("Invalid view " + type);
    }
    const dashboard = await view({
      create: { type: "dashboard", name: "Results" },
      widgets: [
        { type: "metric", title: "Score", columnId: score.id, aggregation: "sum", sourceViewId: table.active.id },
        { type: "metric", title: "Count", sourceViewId: table.active.id },
        { type: "bar", title: "Items", categoryColumnId: "name", sourceViewId: table.active.id },
      ],
    });
    if (dashboard.stats?.widgets[0].metric !== 37 || dashboard.stats.widgets[1].metric !== 1)
      throw new Error("Dashboard mismatch " + JSON.stringify(dashboard.stats));
    return {
      elapsedMs,
      nodes: result.nodes,
      edges: result.edges,
      frames: result.frames.length,
      skipped: result.skipped,
      undo: true,
      views: 7,
      stats: dashboard.stats,
    };
  } finally {
    await TabWorkspace.close(project.id, { animate: false });
  }
}

async function checkHarnessWindows(root: string, peer: boolean) {
  const { HarnessConversations, runHarnessTool } =
    await import("@/core/service/dataManageService/aiEngine/FluxHarness");
  const { TabWorkspace } = await import("@/core/TabWorkspace");
  const path = peer
    ? (await invoke<{ filePath: string } | null>("take_window_init_payload"))?.filePath
    : root + "/window-" + crypto.randomUUID() + ".prg";
  if (!path || !path.startsWith(root + "/") || !/^window-[a-f0-9-]{36}\.prg$/.test(path.slice(root.length + 1)))
    throw new Error("Missing isolated peer path");
  const key = "flux-test:" + path;
  const wait = async (check: () => boolean, phase: string) => {
    const deadline = Date.now() + 30000;
    while (!check()) {
      const status = localStorage.getItem(key);
      if (status?.startsWith("error:") || Date.now() > deadline) throw new Error("Window sync " + phase + " " + status);
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
  };
  try {
    if (!peer) {
      const draft = await onNewDraft({ inMemoryOnly: true });
      draft.stageManager.add(new TextNode(draft, { text: "sync" }));
      await draft.saveAs(URI.file(path), { includeThumbnail: false });
      await TabWorkspace.close(draft.id, { animate: false });
    }
    const project = await onOpenFile(URI.file(path), "AI isolated sync test");
    if (!project || !project.isSqliteV3) throw new Error("Expected a shared V3 canvas");
    TabWorkspace.focus(project.id);
    const node = project.stageManager.getEntities()[0];
    if (!(node instanceof TextNode) || node.text !== "sync") throw new Error("Unexpected sync fixture");
    const sessions = new HarnessConversations({ getItem: () => null, setItem: () => undefined });
    const edit = async (prefix: string) => {
      sessions.start("window-test");
      const target = sessions.capture("window-test");
      if (target?.project !== project) throw new Error("Wrong window target");
      await runHarnessTool("edit_nodes", { apply: { scope: "all", prefix } }, async () => false, target);
      await project.flushV3Persist();
    };
    if (peer) {
      node.isSelected = true;
      localStorage.setItem(key, "ready");
      await wait(() => node.text === "a-sync", "main to peer");
      if (!node.isSelected) throw new Error("Lost peer selection");
      await edit("b-");
      localStorage.setItem(key, "peer:" + project.v3Revision);
      return;
    }
    const label = await invoke<string>("create_new_window", { filePath: path });
    await wait(() => localStorage.getItem(key) === "ready", "opening " + label);
    const started = performance.now();
    await edit("a-");
    await wait(
      () => node.text === "b-a-sync" && localStorage.getItem(key) === "peer:" + project.v3Revision,
      "peer to main",
    );
    return {
      label,
      roundTripMs: Math.round(performance.now() - started),
      revision: project.v3Revision,
      text: node.text,
      selectionPreserved: true,
    };
  } catch (error) {
    if (peer) localStorage.setItem(key, "error:" + String(error));
    throw error;
  } finally {
    if (!peer) localStorage.removeItem(key);
  }
}

async function checkHarnessDrafts(root?: string, advanced = false, knowledge = false, windows = false) {
  const { HarnessConversations, runHarnessTool } =
    await import("@/core/service/dataManageService/aiEngine/FluxHarness");
  const { TabWorkspace } = await import("@/core/TabWorkspace");
  const session = new HarnessConversations({ getItem: () => null, setItem: () => undefined });
  const unsubscribe = session.subscribe(() => undefined);
  try {
    const design = advanced ? await checkHarnessDesign() : undefined;
    const batches = advanced ? await checkHarnessBatches() : undefined;
    const first = await onNewDraft({ inMemoryOnly: true });
    const node = new TextNode(first, { text: "alpha" });
    first.stageManager.add(node);
    node.isSelected = true;
    session.prepare("drafts");
    const second = await onNewDraft({ inMemoryOnly: true });
    const other = new TextNode(second, { text: "beta" });
    second.stageManager.add(other);
    other.isSelected = true;
    session.start("drafts");
    const target = session.capture("drafts");
    if (target?.project !== first) throw new Error("Lost submitted draft");
    const run = (tool: string, input: Record<string, unknown>) =>
      runHarnessTool(tool, input, async () => false, target);
    const context = (await run("flux_context", { include: ["selection", "viewport", "table"] })) as {
      selection: { objects: { uuid: string; style: { fontSize: number } }[] };
      activeTab: { tabId: string };
      table: { mode: string };
    };
    const selected = context.selection.objects;
    if (
      context.activeTab.tabId !== second.id ||
      selected.length !== 1 ||
      selected[0].uuid !== node.uuid ||
      !selected[0].style.fontSize ||
      context.table.mode !== "current_doc"
    )
      throw new Error("Incorrect draft context");
    const start = performance.now();
    const edit = () => run("edit_nodes", { apply: { scope: "selected", prefix: "checked-" } });
    await edit();
    const elapsedMs = Math.round(performance.now() - start);
    if (node.text !== "checked-alpha" || other.text !== "beta") throw new Error("Incorrect edit target");
    const tables = root ? await checkHarnessTables(root, first, second, advanced, knowledge) : undefined;
    await TabWorkspace.close(first.id, { animate: false });
    const rejected = await edit().then(
      () => false,
      () => true,
    );
    if (!rejected || other.text !== "beta") throw new Error("Closed draft accepted an edit");
    const sync = windows && root ? await checkHarnessWindows(root, false) : undefined;
    await invoke("write_cli_desktop_acceptance_state", {
      state: {
        phase: "verified",
        selected: selected.length,
        fontSize: selected[0].style.fontSize,
        tableMode: context.table.mode,
        elapsedMs,
        edited: node.text,
        foreground: other.text,
        rejected,
        tables,
        design,
        batches,
        sync,
      },
    });
  } finally {
    unsubscribe();
  }
}

async function checkKnowledge(first: Project, second: Project) {
  const { WorkspaceManager, WorkspacePaths } = await import("@/core/service/workspace/WorkspaceManager");
  const { WorkspaceClient } = await import("@/core/sqlite/WorkspaceClient");
  const { TabWorkspace } = await import("@/core/TabWorkspace");
  const { HarnessConversations, runHarnessTool } =
    await import("@/core/service/dataManageService/aiEngine/FluxHarness");
  const { projectAt } = await import("@/core/service/dataManageService/aiEngine/WorkspacePages");
  TabWorkspace.focus(first.id);
  const sessions = new HarnessConversations({ getItem: () => null, setItem: () => undefined });
  sessions.start("knowledge");
  const target = sessions.capture("knowledge")!;
  const run = async (name: string, input: Record<string, unknown>) => {
    await writeState({ phase: "initializing", step: name });
    return runHarnessTool(name, input, async () => false, target);
  };
  const source = WorkspacePaths.baseName(second.uri.fsPath);
  const docId = second.v3DocId;
  await TabWorkspace.close(second.id, { animate: false });
  const path = "Archive/Map.prg";
  sessions.select("interrupted", first.id);
  sessions.start("interrupted");
  const interrupted = sessions.capture("interrupted")!;
  const cancel = () => interrupted.controller.abort();
  WorkspaceManager.on("change", cancel);
  try {
    const stopped = await runHarnessTool(
      "organize_tree",
      { folders: ["Archive", "Archive/Notes"], pages: [path], moves: [{ paths: [source], to: "Archive/Notes" }] },
      async () => false,
      interrupted,
    ).then(
      () => false,
      (error: unknown) => String(error).includes("已执行 1") && interrupted.controller.signal.aborted,
    );
    if (!stopped) throw new Error("Expected interruption after the first folder");
  } finally {
    WorkspaceManager.off("change", cancel);
  }
  const { interrupted: journal } = (await run("organize_tree", {})) as {
    interrupted: { completed: number; resume: string; canResume: boolean };
  };
  if (!journal.canResume || journal.completed !== 1) throw new Error("Cannot resume at step two");
  const tree = (await run("organize_tree", { resume: journal.resume })) as { completed: number };
  if (tree.completed !== 4) throw new Error("Archive incomplete");
  await WorkspaceClient.syncIncremental();
  await run("workspace_page", { action: "open", path });
  const report = projectAt(WorkspacePaths.join(WorkspaceManager.root!, path))!;
  type Result = { total: number; nodes: { text: string; source: string; docId: string; uuid: string; link: string }[] };
  const search = (await run("workspace_knowledge", { scope: "folder", path: "Archive", query: "beta" })) as Result;
  if (search.total !== 1 || search.nodes[0].docId !== docId) throw new Error("Closed search " + JSON.stringify(search));
  const all = (await run("workspace_knowledge", { scope: "workspace" })) as Result;
  const alpha = all.nodes.find((n) => n.text === "checked-alpha");
  const beta = all.nodes.find((n) => n.text === "beta");
  if (!alpha || !beta || all.total !== 2 || beta.docId !== docId)
    throw new Error("Unexpected sources " + JSON.stringify(all));
  const result = (await run("workspace_report", {
    destination: "page",
    path,
    title: "Study",
    claims: [
      { kind: "fact", text: "First", sources: [alpha.source] },
      { kind: "inference", text: "Both", sources: [alpha.source, beta.source], parent: 1 },
    ],
  })) as { ids: string[] };
  await report.flushV3Persist();
  const conclusion = report.stageManager.get(result.ids[2]);
  if (
    !(conclusion instanceof TextNode) ||
    !JSON.stringify(conclusion.details).includes(beta.link) ||
    report.stageManager.getEdges().length !== 2
  )
    throw new Error("Missing source or edges");
  const transfer = { to: path, ids: [alpha.uuid], mode: "copy" };
  const snapshot = (await run("workspace_page", { action: "snapshot", path })) as { latest: string };
  const { ticket } = (await run("transfer_canvas", transfer)) as { ticket: string };
  await run("transfer_canvas", { ...transfer, ticket });
  if (report.stageManager.getEntities().length !== 4 || !first.stageManager.get(alpha.uuid))
    throw new Error("Incorrect copy");
  await run("organize_tree", { renames: { ["Archive/Notes/" + source]: "Renamed" } });
  await WorkspaceClient.syncIncremental();
  const located = (await run("workspace_locate", { docId, uuid: beta.uuid })) as { path: string };
  if (located.path !== "Archive/Notes/Renamed.prg") throw new Error("Lost source after rename");
  const { handleDeepLink } = await import("@/core/service/dataFileService/DeepLinkHandler");
  TabWorkspace.focus(report.id);
  await handleDeepLink([beta.link]);
  const active = store.get(activeTabAtom);
  if (!(active instanceof Project) || active.v3DocId !== docId) throw new Error("Stale deep link");
  await TabWorkspace.close(report.id, { animate: false });
  await new Promise((resolve) => setTimeout(resolve, 1100));
  const versions = (await run("workspace_page", { action: "versions", path })) as { ticket: string };
  const restored = (await run("workspace_page", {
    action: "restore",
    path,
    version: snapshot.latest,
    ticket: versions.ticket,
  })) as { backup: string };
  await run("workspace_page", { action: "open", path });
  const reopened = projectAt(WorkspacePaths.join(WorkspaceManager.root!, path))!;
  const persisted = reopened.stageManager.get(result.ids[2]);
  if (
    !restored.backup ||
    restored.backup === snapshot.latest ||
    reopened.stageManager.getEntities().length !== 3 ||
    !(persisted instanceof TextNode) ||
    !JSON.stringify(persisted.details).includes(beta.link)
  )
    throw new Error("Version or source lost");
  await run("organize_tree", { folders: ["Copy"], copies: [{ paths: [path], to: "Copy" }] });
  await run("workspace_page", { action: "trash", path: "Copy/Map.prg" });
  const trash = (await run("organize_tree", {})) as { pages: string[] };
  if (!trash.pages.includes("回收站/Map.prg")) throw new Error("Unable to recover copy");
  const fresh = (await run("workspace_knowledge", { scope: "page", path: located.path })) as Result;
  await run("workspace_report", {
    destination: "details",
    uuid: alpha.uuid,
    title: "Report",
    claims: [{ kind: "fact", text: "Verified", sources: [fresh.nodes[0].source] }],
  });
  const original = first.stageManager.get(alpha.uuid);
  if (
    !(original instanceof TextNode) ||
    original.text !== "checked-alpha" ||
    !JSON.stringify(original.details).includes(fresh.nodes[0].link)
  )
    throw new Error("Source details missing");
  const origin = (await run("workspace_knowledge", { scope: "page", path: located.path })) as Result;
  const tableResult = (await run("workspace_report", {
    destination: "table",
    title: "Tasks",
    claims: [{ kind: "todo", text: "Review", sources: [origin.nodes[0].source] }],
  })) as { ids: string[] };
  if (!first.stageTable.getRows().some((r) => r.uuid === tableResult.ids[0])) throw new Error("No report row");
  const moving = { to: path, ids: tableResult.ids, mode: "move" };
  const preview = (await run("transfer_canvas", moving)) as { ticket: string };
  const moved = (await run("transfer_canvas", { ...moving, ticket: preview.ticket })) as { ids: string[] };
  if (first.stageManager.get(tableResult.ids[0]) || !reopened.stageManager.get(moved.ids[0]))
    throw new Error("Move failed");
  const { Section } = await import("@/core/stage/stageObject/entity/Section");
  const parent = new TextNode(first, { text: "Chapter" });
  const child = new TextNode(first, { text: "Topic" });
  parent.moveTo(new Vector(1200, 800));
  child.moveTo(new Vector(1800, 800));
  const section = Section.fromEntities(first, [parent, child]);
  for (const obj of [parent, child, section]) first.stageManager.add(obj, true);
  first.nodeConnector.connectConnectableEntity(parent, child, "depends", [0.01, 0.5], [0.99, 0.5], true);
  first.stageManager.updateReferences();
  first.stageTable.notifyChange();
  first.historyManager.recordStep();
  await first.flushV3Persist();
  const contents = (await run("workspace_knowledge", { scope: "section", section: section.uuid })) as Result;
  if (contents.total !== 3) throw new Error("Section read lost descendants");
  const group = { to: path, ids: [section.uuid], mode: "copy" };
  const groupPreview = (await run("transfer_canvas", group)) as { ticket: string };
  const groupCopy = (await run("transfer_canvas", { ...group, ticket: groupPreview.ticket })) as { ids: string[] };
  const frame = reopened.stageManager.getSections().find((s) => groupCopy.ids.includes(s.uuid));
  if (
    frame?.children.length !== 2 ||
    !reopened.stageManager.getEdges().some((e) => e.source.parentSection === frame && e.target.parentSection === frame)
  )
    throw new Error("Section or internal connection lost");
  const { folders } = (await run("organize_tree", {})) as { folders: string[] };
  const sorted = (await run("workspace_page", {
    action: folders.indexOf("Archive") === 1 ? "down" : "up",
    path: "Archive",
  })) as { index: number };
  if (sorted.index < 0) throw new Error("Sort failed");
  return {
    archivedSteps: tree.completed,
    sources: all.total,
    closedSearch: search.total,
    mapNodes: result.ids.length,
    links: 2,
    locatedAfterRename: 1,
    resumedAfter: journal.completed,
    copied: 1,
    restored: 1,
    deepLink: 1,
    trashedCopy: 1,
    detailReport: 1,
    tableReport: 1,
    moved: 1,
    sectionMembers: frame.children.length,
    internalEdges: 1,
    sorted: 1,
  };
}

async function checkHarnessTables(
  root: string,
  first: Project,
  second: Project,
  advanced: boolean,
  knowledge: boolean,
) {
  const { WorkspaceClient } = await import("@/core/sqlite/WorkspaceClient");
  const { WorkspaceManager } = await import("@/core/service/workspace/WorkspaceManager");
  const { TabWorkspace } = await import("@/core/TabWorkspace");
  const { openWorkspaceTableTab } = await import("@/core/WorkspaceTableTab");
  const { HarnessConversations, runHarnessTool } =
    await import("@/core/service/dataManageService/aiEngine/FluxHarness");
  const { stageTableDockScopeAtom } = await import("@/state");
  const { createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { Provider } = await import("jotai");
  const { default: StageTablePanel } = await import("@/components/stage-table-panel");
  const { captureTablePanel } = await import("@/core/service/dataManageService/stageTableService/TablePanelContext");
  const host = document.createElement("div");
  document.body.append(host);
  const ui = createRoot(host);
  const counts: Record<string, number> = {};
  try {
    await first.saveAs(URI.file(root + "/notes/" + crypto.randomUUID() + ".prg"), { includeThumbnail: false });
    await second.saveAs(URI.file(root + "/" + crypto.randomUUID() + ".prg"), { includeThumbnail: false });
    await WorkspaceManager.openWorkspace(root);
    await WorkspaceClient.openWorkspace(root);
    for (const mode of ["current_doc", "current_folder", "workspace", "fullscreen"] as const) {
      await writeState({ phase: "initializing", step: mode });
      TabWorkspace.focus(first.id);
      const full = mode === "fullscreen" ? openWorkspaceTableTab() : undefined;
      if (mode !== "fullscreen") store.set(stageTableDockScopeAtom, mode);
      const props = full ? { dataSource: full.dataSource } : { project: first };
      ui.render(createElement(Provider, { store }, createElement(StageTablePanel, props)));
      await renderSettled();
      const capture = () => captureTablePanel(full?.dataSource ?? first);
      const deadline = Date.now() + 8000;
      while (
        capture().mode !== mode ||
        !capture().source ||
        (mode !== "current_doc" && capture().source?.getWorkspaceDocs?.().length !== 2)
      ) {
        if (Date.now() > deadline) throw new Error("Table not ready: " + mode);
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
      const sessions = new HarnessConversations({ getItem: () => null, setItem: () => undefined });
      sessions.start(mode);
      TabWorkspace.focus(second.id);
      const target = sessions.capture(mode);
      if (!target) throw new Error("Missing table target: " + mode);
      const run = (tool: string, input: Record<string, unknown>) =>
        runHarnessTool(tool, input, async () => false, target).catch((error) => {
          throw new Error(mode + " " + tool + " " + String(error));
        });
      const context = (await run("flux_context", { include: ["table", "tree"] })) as { tableMode: string };
      const { rows } = (await run("edit_table", {})) as { rows: { docId?: string; uuid: string; text: string }[] };
      const expected = mode === "current_doc" || mode === "current_folder" ? 1 : 2;
      const row = rows.find((item) => item.text === "checked-alpha");
      if (context.tableMode !== mode || rows.length !== expected || !row)
        throw new Error("Wrong table: " + JSON.stringify({ mode, context, rows }));
      if (advanced && (mode === "fullscreen" || mode === "current_folder")) {
        const view = async (patch: Record<string, unknown>) => {
          const { ticket } = (await run("manage_views", {})) as { ticket: string };
          return (await run("manage_views", { ticket, ...patch })) as {
            active: { id: string };
            column?: { id: string };
            stats?: { sourceRows: number; widgets: { metric: number }[] };
          };
        };
        const score = full && (await view({ addSharedColumn: { name: "Score", type: "number" } })).column;
        const filtered = await view({
          create: { name: "Filtered " + mode, type: "table" },
          conditions: [{ columnId: "name", operator: "eq", value: "checked-alpha" }],
        });
        const page = (await run("edit_table", {})) as { ticket: string; rows: { uuid: string; docId: string }[] };
        if (page.rows.length !== 1 || page.rows[0].uuid !== row.uuid || page.rows[0].docId !== row.docId)
          throw new Error("Failed to isolate workspace row: " + mode);
        if (score) {
          await run("edit_table", { ticket: page.ticket, updates: [{ rows: [1], cells: { Score: 37 } }] });
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
        const board = await view({
          create: { name: "Results " + mode, type: "dashboard" },
          widgets: [
            { type: "metric", title: "Matched", sourceViewId: filtered.active.id },
            ...(score
              ? [
                  { type: "metric", title: "Total", columnId: score.id, aggregation: "sum", sourceViewId: "all" },
                  {
                    type: "metric",
                    title: "Edited",
                    columnId: score.id,
                    aggregation: "count_non_empty",
                    sourceViewId: "all",
                  },
                ]
              : []),
          ],
        });
        const saved = (await WorkspaceClient.listViews()).find((v) => v.id === board.active.id);
        if (
          !saved ||
          saved.scope.kind !== (full ? "all" : "folders") ||
          board.stats?.sourceRows !== expected ||
          board.stats.widgets[0].metric !== 1 ||
          (full && (!score || board.stats.widgets[1].metric !== 37 || board.stats.widgets[2].metric !== 1))
        )
          throw new Error("Workspace dashboard mismatch: " + JSON.stringify(board.stats));
        counts[mode + "Matched"] = board.stats.widgets[0].metric;
        if (full) counts.workspaceSum = board.stats.widgets[1].metric;
      }
      await run("locate_table_row", { docId: row.docId ?? undefined, uuid: row.uuid });
      if (store.get(activeTabAtom) !== first) throw new Error("Row did not focus its original canvas: " + mode);
      counts[mode] = rows.length;
    }
    if (knowledge) Object.assign(counts, await checkKnowledge(first, second));
    return counts;
  } finally {
    ui.unmount();
    host.remove();
    await WorkspaceManager.closeWorkspace();
  }
}

async function checkSavedImageMap(root: string) {
  await writeState({ phase: "initializing", step: "saved image map" });
  const { createImageNodeFromBlob } = await import("@/core/service/dataManageService/imageNodeFactory");
  const { runHarnessTool } = await import("@/core/service/dataManageService/aiEngine/FluxHarness");
  const { createSelectedEntityDeepLink } = await import("@/core/service/dataFileService/DeepLinkHandler");
  const { TabWorkspace } = await import("@/core/TabWorkspace");
  const draft = await onNewDraft({ inMemoryOnly: true });
  const canvas = document.createElement("canvas");
  canvas.width = 450;
  canvas.height = 620;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, 450, 620);
  ctx.fillStyle = "black";
  ctx.font = "20px sans-serif";
  const branches = [2, 3, 3, 3, 4, 3, 2, 3].map((n, i) => ({
    text: "分支" + (i + 1) + "示例".repeat(i === 4 ? 8 : i % 4),
    children: Array.from({ length: n }, (_, k) => "要点 " + i + "." + (k + 1)),
  }));
  branches.forEach((b, i) => ctx.fillText(b.text, 10, 40 + i * 70));
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG fixture")))),
  );
  const { node } = await createImageNodeFromBlob(draft, blob, { location: new Vector(0, 0) });
  await draft.docCommandBus?.flush();
  await draft.saveAs(URI.file(root + "/图片 示例.prg"), { includeThumbnail: false });
  TabWorkspace.focus(draft.id);
  const stage = draft.stageManager;
  if (draft.attachments.has(node.attachmentId)) throw new Error("Expected SQLite-only attachment");
  node.isSelected = true;
  const parent = createSelectedEntityDeepLink(draft);
  if (!parent || parent.includes("&doc=")) throw new Error("Expected absolute link without doc");
  const run = (name: string, args: object) => runHarnessTool(name, args as Record<string, unknown>, async () => true);
  const info = (await run("flux_context", { include: ["selection"] })) as {
    selection: { objects: { ref: string; type: string }[] };
    projectId: string;
  };
  const image = info.selection.objects[0];
  if (!image || image.type !== "ImageNode") throw new Error("Missing image reference: " + image?.type);
  const read = (await run("recognize_image", {
    ref: image.ref,
    projectId: info.projectId,
    prompt: "识别图中分支",
  })) as { success: boolean; base64: string; error?: string };
  if (!read.success || !read.base64.startsWith("iVBOR")) throw new Error(read.error ?? "Image read failed");
  const original = node.collisionBox.getRectangle().clone();
  const before = draft.historyManager.getHistoryState().undoCursor;
  await run("expand_branch", { parent, title: "中心", branches });
  const edges = stage.getEdges();
  const center = stage.getEntities().find((n) => n instanceof TextNode && n.text === "中心");
  if (
    !center ||
    edges.length !== 31 ||
    stage.getEntities().length !== 33 ||
    !edges.every((e) => e.isLeftToRight()) ||
    draft.historyManager.getHistoryState().undoCursor !== before + 1 ||
    !node.collisionBox.getRectangle().location.equals(original.location)
  )
    throw new Error("Image map structure or history mismatch");
  let bottom = -Infinity;
  let left: number | undefined;
  const parents = edges.filter((e) => e.source === center).map((e) => e.target);
  if (parents.length !== 8) throw new Error("Missing branch");
  for (const [i, p] of parents.entries()) {
    const leaves = edges.filter((e) => e.source === p).map((e) => e.target.collisionBox.getRectangle());
    if (leaves.length !== branches[i].children.length) throw new Error("Incorrect subtree");
    for (const r of leaves) {
      left ??= r.left;
      if (r.top <= bottom || r.left !== left || r.left <= p.collisionBox.getRectangle().right)
        throw new Error("Crossed branches");
      bottom = r.bottom;
    }
  }
  const grid = (args: object) =>
    run("header_table", args) as Promise<{ id: string; ticket: string; sourceCount: number }>;
  await writeState({ phase: "initializing", step: "copying map to grid" });
  const copied = await grid({ from: center.uuid });
  const table = stage.getHeaderTables()[0];
  if (
    copied.sourceCount !== 32 ||
    table.grid.members.length !== 23 ||
    table.grid.rows.length !== 9 ||
    table.grid.columns.length !== 5 ||
    table.grid.rows[1].title !== branches[0].text ||
    stage.getEdges().length !== 31 ||
    !table.grid.members.every((m) => {
      const item = stage.get(m.uuid);
      return (
        item instanceof TextNode &&
        item.text === branches[m.row - 1].children[m.column - 1] &&
        table.bounds(m).isPointIn(item.rectangle.center) &&
        stage.tableFor(item) === table
      );
    })
  )
    throw new Error("Incorrect grid or source changed");
  const { id, ticket } = await grid({ id: copied.id });
  const update = {
    id,
    ticket,
    appendRows: ["补充"],
    appendColumns: ["备注"],
    borderStyle: "dashed",
    headers: [
      { axis: "row", index: 1, title: "首行" },
      { axis: "column", index: 2, title: "第二列", size: 300 },
    ],
    cells: [
      { row: 1, column: 1, text: "已修改" },
      { row: 9, column: 5, text: "新增" },
    ],
  };
  async function reject(args: object, reason: string) {
    try {
      await grid(args);
    } catch (e) {
      if (String(e).includes(reason)) return;
      throw e;
    }
    throw new Error("Expected grid rejection: " + reason);
  }
  await reject({ ...update, cells: [...update.cells, { row: 10, column: 5, text: "越界" }] }, "越界");
  if (table.grid.rows.length !== 9 || table.grid.members.length !== 23) throw new Error("Partial invalid edit");
  await grid(update);
  await reject(update, "ticket");
  const checkEdit = () => {
    const t = stage.getHeaderTables()[0];
    const first = t?.membersAt({ row: 1, column: 1 })[0];
    const last = t?.membersAt({ row: 9, column: 5 })[0];
    if (
      t?.grid.rows[1].title !== "首行" ||
      t.grid.columns[2].title !== "第二列" ||
      t.borderStyle !== "dashed" ||
      !(first instanceof TextNode) ||
      first.text !== "已修改" ||
      !(last instanceof TextNode) ||
      last.text !== "新增" ||
      !t.bounds({ row: 9, column: 5 }).isPointIn(last.rectangle.center)
    )
      throw new Error("Grid edit or persistence failed");
  };
  checkEdit();
  await draft.docCommandBus?.undo();
  if (stage.getHeaderTables()[0].grid.rows.length !== 9) throw new Error("Grid edit undo failed");
  await draft.docCommandBus?.redo();
  checkEdit();
  await writeState({ phase: "initializing", step: "moving grid rows and splitting cells" });
  const next = await grid({ id });
  await reject({ id, ticket: next.ticket, structure: [{ op: "removeEmpty", axis: "row", index: 1 }] }, "空行列");
  await grid({
    id,
    ticket: next.ticket,
    structure: [
      { op: "move", axis: "row", index: 9, to: 1 },
      { op: "insert", axis: "column", index: 2, title: "插入" },
      { op: "insert", axis: "row", index: 3, title: "空行" },
      { op: "removeEmpty", axis: "row", index: 3 },
    ],
    splits: [{ row: 1, column: 2, rows: 2, columns: 2 }],
    cells: [{ row: 1, column: 2, part: 3, text: "右下" }],
  });
  const moved = stage.getHeaderTables()[0];
  await writeState({ phase: "initializing", step: "checking split cells" });
  for (const [address, value] of [
    [{ row: 1, column: 6 }, "新增"],
    [{ row: 1, column: 2, part: 3 }, "右下"],
    [{ row: 2, column: 1 }, "已修改"],
  ] as const) {
    const member = moved.membersAt(address)[0];
    if (
      !(member instanceof TextNode) ||
      member.text !== value ||
      !moved.bounds(address).isPointIn(member.rectangle.center)
    )
      throw new Error("Grid content moved out of cell");
  }
  await draft.docCommandBus?.undo();
  checkEdit();
  await draft.docCommandBus?.undo();
  await draft.docCommandBus?.undo();
  if (stage.getHeaderTables().length || stage.getEntities().length !== 33 || stage.getEdges().length !== 31)
    throw new Error("Grid undo changed original");
  await grid({
    create: { title: "自定义", rows: ["行"], columns: ["列"] },
    cells: [{ row: 1, column: 1, text: "独立内容" }],
  });
  if (stage.getHeaderTables()[0].grid.title !== "自定义") throw new Error("Direct grid creation failed");
  await draft.docCommandBus?.undo();
  await draft.docCommandBus?.undo();
  if (stage.getEntities().length !== 1 || stage.getEdges().length) throw new Error("Incomplete image map undo");
  const restored = stage.get(node.uuid);
  if (!restored) throw new Error("Source image removed");
  restored.isSelected = true;
  await run("expand_branch", { texts: branches.map((b) => b.text) });
  if (stage.getEdges().length !== 8 || stage.getEntities().length !== 10)
    throw new Error("Selected image expansion failed");
  await draft.docCommandBus!.undo();
  await run("expand_branch", {
    parent,
    title: "100节点",
    branches: Array.from({ length: 9 }, (_, i) => ({
      text: "分支" + i,
      children: Array.from({ length: 10 }, (_, j) => "内容" + j + "宽".repeat(j)),
    })),
  });
  const timings = [];
  for (const [index, direction] of ["down", "left", "up", "right"].entries()) {
    const start = performance.now();
    const result = (await run("orient_edges", { scope: "all", direction })) as { edges: number };
    const commitMs = Math.round(performance.now() - start);
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    timings.push({ direction, commitMs, frameMs: Math.round(performance.now() - start) });
    const boxes = stage.getEntities().map((n) => n.collisionBox.getRectangle());
    if (
      result.edges !== 99 ||
      boxes.length !== 101 ||
      boxes.some((b, i) => boxes.slice(i + 1).some((r) => b.isCollideWith(r)))
    )
      throw new Error("100-node layout overlap or lost objects");
    for (const e of stage.getEdges()) {
      const a = e.source.collisionBox.getRectangle(),
        b = e.target.collisionBox.getRectangle();
      if (
        ![e.isTopToBottom(), e.isRightToLeft(), e.isBottomToTop(), e.isLeftToRight()][index] ||
        [b.top - a.bottom, a.left - b.right, a.top - b.bottom, b.left - a.right][index] <= 0
      )
        throw new Error("100-node orientation mismatch");
    }
  }
  await draft.docCommandBus!.undo();
  if (stage.getEdges().some((e) => !e.isBottomToTop())) throw new Error("Saved orientation undo failed");
  await draft.docCommandBus!.redo();
  if (stage.getEdges().some((e) => !e.isLeftToRight())) throw new Error("Saved orientation redo failed");
  return timings;
}

async function checkNativeSidebar(root: string, offline: boolean) {
  await writeState({ phase: "initializing", step: "native sidebar" });
  const { WorkspaceManager } = await import("@/core/service/workspace/WorkspaceManager");
  const { WorkspaceClient } = await import("@/core/sqlite/WorkspaceClient");
  const { TabWorkspace } = await import("@/core/TabWorkspace");
  const { createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { default: HarnessPanel } = await import("@/components/harness-panel");
  const { exists } = await import("@tauri-apps/plugin-fs");
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;width:520px";
  document.body.append(host);
  const ui = createRoot(host);
  const send = (state: object) => invoke("write_cli_desktop_acceptance_state", { state });
  let last = -1;
  let workspaceReady = false;
  let check: (() => Promise<boolean>) | undefined;
  const deadline = Date.now() + 600000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 40));
    const { task } = await invoke<{ task: number }>("load_cli_desktop_acceptance_manifest");
    if (task === last) {
      if (check && (await check())) {
        await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
        await send({ task, verified: true, time: Date.now() });
        check = undefined;
      }
      continue;
    }
    if (task < 0 || task > 4 || !Number.isInteger(task)) throw new Error("Invalid sidebar test");
    last = task;
    const draft = await onNewDraft({ inMemoryOnly: true });
    const stage = draft.stageManager;
    const add = (text: string, x = 0, y = 0) => {
      const n = new TextNode(draft, { text });
      const r = n.collisionBox.getRectangle();
      n.moveTo(new Vector(x - r.width / 2, y - r.height / 2));
      stage.add(n, true);
      return n;
    };
    const connect = (a: TextNode, b: TextNode) => {
      if (!draft.nodeConnector.connectConnectableEntity(a, b, "", undefined, undefined, true))
        throw new Error("Missing fixture edge");
    };
    const first = add(["中心", "吉娃娃的特点", "数学练习", "需求", "文件树测试"][task]);
    const spokes: TextNode[] = [];
    if (task === 0) {
      for (let i = 0; i < 12; i++) {
        const a = (i * Math.PI) / 6;
        const node = add("", 440 * Math.cos(a), 440 * Math.sin(a));
        spokes.push(node);
        connect(first, node);
      }
    }
    if (task === 2) {
      add("物理练习", 0, 160);
      add("化学练习", 0, 320);
    }
    const end = task === 3 ? add("验收", 440) : undefined;
    if (end) connect(first, end);
    stage.updateReferences();
    draft.historyManager.recordStep();
    await draft.docCommandBus?.flush();
    if (task === 0) {
      await draft.saveAs(URI.file(root + "/test/草稿/看.prg"), { includeThumbnail: false });
      if (!draft.v3DocId) throw new Error("Missing saved fixture");
    }
    if (!workspaceReady) {
      await WorkspaceManager.openWorkspace(root);
      await WorkspaceClient.openWorkspace(root);
      workspaceReady = true;
    }
    TabWorkspace.focus(draft.id);
    if (!offline && !host.childElementCount)
      ui.render(createElement(HarnessPanel, { visible: true, request: {}, close: () => undefined }));
    await renderSettled();
    const before = draft.historyManager.getHistoryState().undoCursor;
    const positions = [first, ...spokes].map((n) => n.collisionBox.getRectangle().location.clone());
    check = async () => {
      const nodes = stage.getEntities();
      const edges = stage.getEdges();
      if (task === 4) return exists(root + "/归档/周报.prg");
      if (task === 3)
        return (
          edges.length === 1 &&
          edges[0].source === end &&
          edges[0].target === first &&
          edges[0].text === "依赖" &&
          "lineType" in edges[0] &&
          edges[0].lineType === "dashed"
        );
      if (task === 2) {
        const field = draft.stageTable.getColumns().find((c) => c.name === "学科" && c.type === "text");
        const rows = draft.stageTable.getRows();
        return !!field && rows.length === 3 && rows.every((r) => r.tableFields[field.id] === r.primaryText.slice(0, 2));
      }
      if (
        nodes.length !== (task === 0 ? 49 : 6) ||
        edges.length !== nodes.length - 1 ||
        new Set(edges.map((e) => e.target.uuid)).size !== edges.length
      )
        return false;
      const boxes = nodes.map((n) => n.collisionBox.getRectangle());
      if (
        boxes.some((a, i) =>
          boxes.slice(i + 1).some((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom),
        )
      )
        return false;
      if (draft.historyManager.getHistoryState().undoCursor !== before + 1) return false;
      if (task === 1)
        return (
          edges.every(
            (e) =>
              e.source === first &&
              e.target instanceof TextNode &&
              !!e.target.text.trim() &&
              e.target.collisionBox.getRectangle().left > first.collisionBox.getRectangle().right,
          ) && new Set(edges.map((e) => (e.target as TextNode).text)).size === 5
        );
      return (
        [first, ...spokes].every((n, i) => positions[i].equals(n.collisionBox.getRectangle().location)) &&
        spokes.every((n) => {
          const c = n.collisionBox.getRectangle().center;
          const children = edges.filter((e) => e.source === n);
          return (
            edges.some((e) => e.source === first && e.target === n) &&
            children.length === 3 &&
            children.every((e) => {
              const d = e.target.collisionBox.getRectangle().center;
              return (d.x - c.x) * c.x + (d.y - c.y) * c.y > 0;
            })
          );
        })
      );
    };
    if (offline) {
      const { expandBranch } = await import("@/core/service/dataManageService/aiEngine/BranchLayout");
      const parent = `prg://open?path=./test/草稿/看.prg&doc=${draft.v3DocId}&name=看&target=${first.uuid}`;
      expandBranch(draft, { parent, perChild: 3 });
      await draft.docCommandBus?.flush();
      if (!(await check())) {
        const boxes = stage.getEntities().map((n) => n.collisionBox.getRectangle());
        throw new Error(
          JSON.stringify({
            count: boxes.length,
            edges: stage.getEdges().length,
            before,
            after: draft.historyManager.getHistoryState(),
            example: boxes.slice(0, 2).map((r) => [r.left, r.top, r.width, r.height]),
            moved: [first, ...spokes].filter((n, i) => !positions[i].equals(n.collisionBox.getRectangle().location))
              .length,
            overlap: boxes.filter((a, i) =>
              boxes
                .slice(i + 1)
                .some((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom),
            ).length,
            outgoing: spokes.map((n) => stage.getEdges().filter((e) => e.source === n).length),
          }),
        );
      }
      await draft.docCommandBus?.undo();
      if (stage.getEntities().length !== 13 || stage.getEdges().length !== 12)
        throw new Error("Incomplete branch undo");
      const timings = await checkSavedImageMap(root);
      await send({ verified: true, savedImage: true, treeUndo: true, timings });
      return;
    }
    await send({ task, ready: true, doc: draft.v3DocId, target: first.uuid });
  }
  throw new Error("Sidebar test timed out");
}

async function checkSelectedClassification(draft: Project, numbers: TextNode[]) {
  const { HarnessConversations, runHarnessTool } =
    await import("@/core/service/dataManageService/aiEngine/FluxHarness");
  const stage = draft.stageManager;
  const sessions = new HarnessConversations({ getItem: () => null, setItem: () => undefined });
  sessions.start("classify");
  const run = (name: string, args: Record<string, unknown>) =>
    runHarnessTool(name, args, async () => false, sessions.capture("classify"));
  const titles = Array.from({ length: 11 }, (_, i) => (i ? "区间 " + i : "分组中心"));
  await run("create_nodes", { texts: titles });
  const scope = (await run("classify_canvas", {})) as { scopeRequired: boolean; eligible: number; projectId: string };
  if (!scope.scopeRequired || scope.eligible !== 132 || scope.projectId !== draft.id)
    throw new Error("Large canvas did not return a scoped preview");
  const ids = new Set([
    ...numbers.map((n) => n.uuid),
    ...stage
      .getEntities()
      .filter((n) => n instanceof TextNode && titles.includes(n.text))
      .map((n) => n.uuid),
  ]);
  const refs: string[] = [];
  let offset: number | null = 0;
  do {
    const page = (await run("get_all_nodes", { offset })) as {
      objects: { uuid: string; ref: string }[];
      nextOffset: number | null;
    };
    refs.push(...page.objects.filter((n) => ids.has(n.uuid)).map((n) => n.ref));
    offset = page.nextOffset;
  } while (offset !== null);
  const projectId = draft.id;
  if (refs.length !== 111 || stage.getEntities().length <= 120) throw new Error("Invalid large canvas fixture");
  await run("select_objects", { projectId, refs, clearOthers: true });
  const selected = (await run("get_selected_refs", { projectId })) as { refs: string[] };
  const context = (await run("flux_context", { include: ["selection"], limit: 5 })) as { selectionCount: number };
  if (selected.refs.length !== 111 || context.selectionCount !== 111) throw new Error("Selection read failed");
  const read = (await run("classify_canvas", { selectedOnly: true })) as {
    ticket: string;
    root: number;
    centerText: string;
    nodes: [number, string][];
  };
  const all: [number, string][] = [...read.nodes, [read.root, read.centerText]];
  const title = (i: number) => all.find(([, text]) => text === titles[i])![0];
  const groups = titles
    .slice(1)
    .map((_, i) => [
      title(i + 1),
      ...all.filter(([, text]) => Math.min(9, Math.floor(Number(text) / 100)) === i).map(([id]) => id),
    ]);
  const before = draft.historyManager.getHistoryState().undoCursor;
  const result = (await run("classify_canvas", {
    selectedOnly: true,
    ticket: read.ticket,
    root: title(0),
    groups,
  })) as {
    verified: boolean;
    edges: number;
    nodes: number;
  };
  if (
    !result.verified ||
    result.edges !== 110 ||
    result.nodes !== 111 ||
    !draft.docCommandBus!.isSingleHistoryAppend(before, draft.historyManager.getHistoryState().undoCursor)
  )
    throw new Error("Selected classification failed");
  await draft.docCommandBus!.undo();
  if (stage.getEdges().length) throw new Error("Selected classification undo failed");
}

async function checkHarnessWebview(testRoot?: string, classification = false) {
  const { createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { default: HarnessPanel } = await import("@/components/harness-panel");
  const draft = await onNewDraft({ inMemoryOnly: true });
  const node = new TextNode(draft, { text: "reference-probe" });
  draft.stageManager.add(node);
  draft.historyManager.recordStep();
  await draft.docCommandBus?.flush();
  if (testRoot) {
    await draft.saveAs(URI.file(testRoot + "/临时草稿/草稿2026-12 01-31.prg"), { includeThumbnail: false });
    const { TabWorkspace } = await import("@/core/TabWorkspace");
    TabWorkspace.focus(draft.id);
  }
  const original = node.color.toString();
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;top:0;right:0;bottom:0;width:520px";
  host.dataset.harnessPane = "";
  document.body.append(host);
  const ui = createRoot(host);
  let closed = false;
  const render = (draft?: string) =>
    ui.render(
      createElement(HarnessPanel, {
        visible: !closed,
        request: { draft },
        close: () => {
          closed = true;
          render();
        },
      }),
    );
  const until = async (check: () => boolean, step: string) => {
    await writeState({ phase: "initializing", step });
    const deadline = Date.now() + 120000;
    while (!check()) {
      if (Date.now() > deadline) throw new Error("Timeout: " + step);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  const choice = () =>
    Array.from(host.querySelectorAll("button")).find((b) => b.textContent.includes("reference-probe"));
  const undo = () =>
    Array.from(host.querySelectorAll<HTMLButtonElement>('[role="status"] button')).find((b) => b.textContent.trim());
  let reference = false;
  const insert = (event: Event) => {
    const text = (event as CustomEvent<string>).detail;
    if (text?.includes("@Flux[") && text.includes(node.uuid)) {
      reference = true;
      render(text);
    }
  };
  window.addEventListener("flux-open-harness", insert);
  try {
    render();
    if (classification) {
      const stage = draft.stageManager;
      for (let i = 0; i < 20; i++) {
        const other = new TextNode(draft, { text: String(i) });
        other.moveTo(new Vector(-2000, 140 * i));
        stage.add(other, true);
      }
      stage.updateReferences();
      draft.historyManager.recordStep();
      await draft.docCommandBus!.flush();
      const fixed = new Map(stage.getEntities().map((n) => [n.uuid, n.collisionBox.getRectangle().location.clone()]));
      await until(() => stage.getEntities().length === 121 && !!undo(), "awaiting numbers");
      const numbers = stage.getEntities().filter((n): n is TextNode => !fixed.has(n.uuid) && n instanceof TextNode);
      const before = draft.historyManager.getHistoryState().undoCursor;
      const positions = numbers.map((n) => n.rectangle.location.clone());
      await until(() => stage.getSections().length === 10 && !!undo(), "awaiting intervals");
      await draft.docCommandBus!.flush();
      const frames = stage.getSections();
      if (
        numbers.length !== 100 ||
        frames.some((frame, i) => {
          const values = frame.children.map((n) => Number((n as TextNode).text));
          return (
            frame.borderStyle !== "dashed" ||
            values.some((v, j) => Math.min(9, Math.floor(v / 100)) !== i || (j > 0 && values[j - 1] > v)) ||
            frame.children.some((n) => n.collisionBox.getRectangle().top < frame.rectangle.top + 50)
          );
        }) ||
        numbers.some(
          (n, i) => !n.parentSection || numbers.slice(i + 1).some((b) => n.rectangle.isCollideWith(b.rectangle)),
        ) ||
        [...fixed].some(([id, pos]) => !stage.get(id)?.collisionBox.getRectangle().location.equals(pos)) ||
        !draft.docCommandBus!.isSingleHistoryAppend(before, draft.historyManager.getHistoryState().undoCursor)
      )
        throw new Error("Invalid interval grouping");
      await draft.docCommandBus!.undo();
      if (
        stage.getSections().length ||
        numbers.some((n, i) => !stage.get(n.uuid)?.collisionBox.getRectangle().location.equals(positions[i]))
      )
        throw new Error("Interval undo failed");
      await draft.docCommandBus!.redo();
      if (stage.getSections().length !== 10) throw new Error("Interval redo failed");
      await draft.docCommandBus!.undo();
      await checkSelectedClassification(draft, numbers);
      await invoke("write_cli_desktop_acceptance_state", {
        state: { phase: "verified", intervalNodes: numbers.length, groups: 10, selected: 111, undo: true },
      });
      return;
    }
    await until(() => !!choice(), "awaiting native mention");
    choice()!.click();
    await until(
      () => reference && node.color.b === 205 && node.color.r === 18 && node.color.g === 86 && !!undo(),
      "awaiting local color command",
    );
    undo()!.click();
    await until(() => {
      const restored = draft.stageManager.get(node.uuid);
      return restored instanceof TextNode && restored.color.toString() === original && !undo();
    }, "awaiting undo");
    const { ContextMenu, ContextMenuTrigger, ContextMenuContent, ContextMenuItem } =
      await import("@/components/ui/context-menu");
    const surface = document.createElement("div");
    document.body.append(surface);
    const menuRoot = createRoot(surface);
    try {
      menuRoot.render(
        createElement(ContextMenu, {
          canvas: true,
          modal: false,
          children: [
            createElement(ContextMenuTrigger, { key: "trigger", children: "Canvas" }),
            createElement(ContextMenuContent, {
              key: "menu",
              children: createElement(ContextMenuItem, null, "Canvas menu"),
            }),
          ],
        }),
      );
      const trigger = () => surface.querySelector("[data-slot=context-menu-trigger]");
      await until(() => !!trigger(), "awaiting canvas trigger");
      const x = host.getBoundingClientRect().left;
      trigger()!.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: x - 5, clientY: 240 }),
      );
      await until(() => {
        const rect = document.querySelector("[data-canvas-menu][data-state=open]")?.getBoundingClientRect();
        return !!rect && rect.width > 0 && rect.left > 0 && rect.right <= x && rect.top > 0;
      }, "awaiting menu beside sidebar");
      await new Promise((resolve) => setTimeout(resolve, 350));
    } finally {
      menuRoot.unmount();
      surface.remove();
    }
    const { expandBranch } = await import("@/core/service/dataManageService/aiEngine/BranchLayout");
    const stage = draft.stageManager;
    if (testRoot) {
      const { createSelectedEntityDeepLink } = await import("@/core/service/dataFileService/DeepLinkHandler");
      const { edgeDirection } = await import("@/core/service/dataManageService/aiEngine/TreeOrientation");
      const other = stage.get(node.uuid) as TextNode;
      expandBranch(draft, { parent: other.text, texts: ["其它主题一", "其它主题二"] });
      const fixed = new Map(stage.getEntities().map((n) => [n.uuid, n.collisionBox.getRectangle().location.clone()]));
      const target = new TextNode(draft, { text: "Copilot 哭诉梗图解读" });
      stage.add(target);
      target.moveTo(new Vector(0, 3500));
      draft.historyManager.recordStep();
      expandBranch(draft, {
        parent: target.text,
        branches: Array.from({ length: 7 }, (_, i) => ({ text: "分支" + i, children: ["含义", "示例"] })),
      });
      await draft.docCommandBus!.flush();
      for (const n of stage.getEntities()) n.isSelected = n === target;
      const link = createSelectedEntityDeepLink(draft);
      if (!link?.includes("%20") || !link.includes("&target=")) throw new Error("Missing absolute link");
      const branch = stage.getEdges().filter((e) => !fixed.has(e.source.uuid));
      const stable = () =>
        stage.getEdges().length === 23 &&
        branch.length === 21 &&
        stage
          .getEdges()
          .filter((e) => fixed.has(e.source.uuid))
          .every((e) => e.isLeftToRight()) &&
        [...fixed].every(([id, point]) => stage.get(id)?.collisionBox.getRectangle().location.equals(point));
      for (const direction of ["down", "left", "up", "right", "down"]) {
        const cursor = draft.historyManager.getHistoryState().undoCursor;
        await until(
          () =>
            branch.every((e) => edgeDirection(e) === direction) &&
            draft.docCommandBus!.isSingleHistoryAppend(cursor, draft.historyManager.getHistoryState().undoCursor),
          "linked " + direction + " " + cursor + " " + link,
        );
        if (!stable() || !target.isSelected || stage.getSelectedEntities().length !== 1)
          throw new Error("Linked direction changed unrelated content or selection");
        for (const edge of branch) {
          const a = edge.source.collisionBox.getRectangle(),
            b = edge.target.collisionBox.getRectangle();
          if (
            !{ down: b.top > a.bottom, left: b.right < a.left, up: b.bottom < a.top, right: b.left > a.right }[
              direction
            ]
          )
            throw new Error("Linked branch folded back");
        }
      }
      await draft.docCommandBus!.undo();
      if (!stable() || !stage.getEdges().every((e) => e.isLeftToRight())) throw new Error("Linked undo failed");
      await draft.docCommandBus!.redo();
      if (!stable() || stage.getEdges().filter((e) => e.isTopToBottom()).length !== 21)
        throw new Error("Linked redo failed");
      await invoke("write_cli_desktop_acceptance_state", { state: { phase: "verified", linked: true, undo: true } });
      return;
    }
    const initial = draft.historyManager.getHistoryState().undoCursor;
    expandBranch(draft, {
      parent: node.text,
      branches: Array.from({ length: 8 }, (_, i) => ({
        text: i === 2 ? "缓存" : "...",
        children: [i === 2 ? "1" : "..."],
      })),
    });
    await draft.docCommandBus!.flush();
    const positions = new Map(stage.getEntities().map((n) => [n.uuid, n.collisionBox.getRectangle().location.clone()]));
    const branchCursor = draft.historyManager.getHistoryState().undoCursor;
    if (!draft.docCommandBus!.isSingleHistoryAppend(initial, branchCursor))
      throw new Error("Missing branch append after undo");
    const endpoints = stage.getEdges().map((e) => [e.uuid, e.source.uuid, e.target.uuid]);
    const sameEdges = () =>
      stage.getEdges().length === 16 &&
      endpoints.every(([id, a, b]) =>
        stage.getEdges().some((e) => e.uuid === id && e.source.uuid === a && e.target.uuid === b),
      );
    await until(() => stage.getEdges().every((e) => e.isTopToBottom()) && !!undo(), "awaiting direction");
    const down = () =>
      stage
        .getEdges()
        .every(
          (e) =>
            e.isTopToBottom() && e.source.collisionBox.getRectangle().bottom < e.target.collisionBox.getRectangle().top,
        );
    if (
      !sameEdges() ||
      !down() ||
      !draft.docCommandBus!.isSingleHistoryAppend(branchCursor, draft.historyManager.getHistoryState().undoCursor)
    )
      throw new Error(
        JSON.stringify({
          sameEdges: sameEdges(),
          down: down(),
          initial,
          history: draft.historyManager.getHistoryState(),
          gaps: stage
            .getEdges()
            .map((e) => e.target.collisionBox.getRectangle().top - e.source.collisionBox.getRectangle().bottom),
        }),
      );
    const boxes = stage.getEntities().map((n) => n.collisionBox.getRectangle());
    if (boxes.some((r, i) => boxes.slice(i + 1).some((other) => r.isCollideWith(other))))
      throw new Error("Direction caused overlaps");
    for (const edge of stage.getEdges()) {
      const { start, end } = edge.bodyLine;
      const curve = new SymmetryCurve(start, new Vector(0, 1), end, new Vector(0, -1));
      const shape = edge.collisionBox.shapes[0];
      const path = (shape instanceof SymmetryCurve ? shape : curve).bezier;
      let previous = start.y;
      for (let step = 1; step < 64; step++) {
        const p = path.getPointByT(step / 64);
        if (p.y < previous || boxes.some((r) => p.x > r.left && p.x < r.right && p.y > r.top && p.y < r.bottom))
          throw new Error("Backward curve or edge through a node");
        previous = p.y;
      }
    }
    undo()!.click();
    await until(
      () =>
        sameEdges() &&
        stage.getEdges().every((e) => e.isLeftToRight()) &&
        stage.getEntities().every((n) => positions.get(n.uuid)?.equals(n.collisionBox.getRectangle().location)),
      "awaiting direction undo",
    );
    await draft.docCommandBus!.redo();
    if (!sameEdges() || !down()) throw new Error("Direction redo failed");
    expandBranch(draft, { parent: "缓存", texts: ["新增一", "新增二"] });
    await draft.docCommandBus!.flush();
    if (!down() || stage.getEdges().length !== 18) throw new Error("Expansion lost orientation");
    expandBranch(draft, { parent: node.text, perChild: 2 });
    await draft.docCommandBus!.flush();
    if (!down() || stage.getEdges().length !== 34) throw new Error("Batch expansion lost orientation");
    await draft.docCommandBus!.undo();
    await draft.docCommandBus!.undo();
    await draft.docCommandBus!.undo();
    await draft.docCommandBus!.undo();
    if (stage.getEntities().length !== 1 || stage.getEdges().length) throw new Error("Incomplete direction undo");
    const center = draft.stageManager.get(node.uuid) as TextNode;
    const counts = [2, 3, 3, 3, 4, 3, 2, 3];
    expandBranch(draft, { parent: center.text, texts: counts.map((_, i) => "分支" + i + "节点".repeat(i)) });
    const parents = draft.stageManager.getEdges().map((e) => e.target as TextNode);
    for (const [i, p] of parents.entries())
      expandBranch(draft, { parent: p.text, texts: Array.from({ length: counts[i] }, (_, j) => "内容" + i + "-" + j) });
    const leaves = draft.stageManager
      .getEdges()
      .filter((e) => e.source !== center)
      .map((e) => e.target);
    if (leaves.length !== 23) throw new Error("Missing leaves");
    const column = () => new Set(leaves.map((n) => n.collisionBox.getRectangle().left)).size;
    if (column() !== 1) throw new Error("Sequential expansion left uneven columns");
    for (const [i, n] of leaves.entries()) {
      n.moveTo(new Vector(1000 + 40 * i, 0));
      draft.docCommandBus?.markGeometryDirty(n);
    }
    center.isSelected = true;
    draft.historyManager.recordStep();
    await draft.docCommandBus?.flush();
    const before = draft.historyManager.getHistoryState().undoCursor;
    await until(
      () => column() === 1 && !!undo() && draft.historyManager.getHistoryState().undoCursor === before + 1,
      "awaiting map repair",
    );
    const rects = leaves.map((n) => n.collisionBox.getRectangle());
    if (rects.some((r, i) => i > 0 && r.top <= rects[i - 1].bottom)) throw new Error("Crossed branches after repair");
    undo()!.click();
    await until(
      () =>
        draft.historyManager.getHistoryState().undoCursor === before &&
        leaves.every((n, i) => draft.stageManager.get(n.uuid)?.collisionBox.getRectangle().left === 1000 + 40 * i),
      "awaiting map undo",
    );
    const { GlobalImageLightbox, openGlobalImageLightbox } = await import("@/components/image-lightbox");
    const { GlobalDashboardNodeEditor } = await import("@/components/dashboard-node-editor");
    const { DashboardNode, openDashboardNodeEditor } = await import("@/core/stage/stageObject/entity/DashboardNode");
    const side = () => !!host.querySelector("[data-harness-shown]");
    const container = document.createElement("div");
    document.body.append(container);
    const dialogs = createRoot(container);
    const { Provider } = await import("jotai");
    const { store } = await import("@/state");
    const chart = new DashboardNode(draft, { title: "原图表" });
    const config = JSON.stringify(chart.config);
    chart.moveTo(new Vector(-1500, -1500));
    draft.stageManager.add(chart, true);
    const entry = new TextNode(draft, { text: "Copilot 哭诉梗图解读" });
    entry.moveTo(new Vector(100, -4000));
    draft.stageManager.add(entry, true);
    const groups = ["画面主体", "对话框文字", "想表达的含义", "幽默/梗的解读", "整体风格"];
    expandBranch(draft, { parent: entry.text, texts: groups });
    for (const [i, size] of [5, 2, 3, 3, 3].entries())
      expandBranch(draft, {
        parent: groups[i],
        texts: Array.from({ length: size }, (_, j) => groups[i] + " 要点 " + (j + 1)),
      });
    const originalEdges = draft.stageManager.getEdges().length;
    draft.historyManager.recordStep();
    await draft.docCommandBus?.flush();
    try {
      dialogs.render(
        createElement(
          Provider,
          { store },
          createElement("div", null, createElement(GlobalDashboardNodeEditor), createElement(GlobalImageLightbox)),
        ),
      );
      await until(() => !!container.firstChild && side(), "awaiting dialog host");
      const photo = () =>
        openGlobalImageLightbox({
          project: draft,
          initialIndex: 0,
          items: [{ attachmentId: "demo" }],
          resolveMediaUrl: () => document.createElement("canvas").toDataURL(),
        });
      for (const escape of [false, true]) {
        photo();
        await until(() => !!document.querySelector("[data-lightbox-close]"), "awaiting lightbox");
        await until(() => !side(), "awaiting hide over image");
        if (escape) window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        else document.querySelector<HTMLButtonElement>("[data-lightbox-close]")!.click();
        await until(() => !document.querySelector("[data-image-lightbox]") && side(), "awaiting image exit");
        openDashboardNodeEditor(draft, chart);
        await until(() => !!document.querySelector("[data-dashboard-chart-dialog]") && !side(), "awaiting dashboard");
        if (escape)
          document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        else
          document.querySelector<HTMLButtonElement>('[data-dashboard-chart-dialog] button[aria-label="关闭"]')!.click();
        await until(
          () => !document.querySelector("[data-dashboard-chart-dialog]") && side(),
          "awaiting dashboard exit",
        );
      }
    } finally {
      dialogs.unmount();
      container.remove();
    }
    await until(() => draft.stageManager.getHeaderTables().length === 1 && !!undo(), "awaiting grid");
    const grid = draft.stageManager.getHeaderTables()[0];
    if (
      grid.grid.title !== entry.text ||
      grid.grid.members.length !== 16 ||
      grid.grid.columns.length !== 6 ||
      !groups.every((text, i) => grid.grid.rows[i + 1]?.title === text) ||
      draft.stageManager.getEdges().length !== originalEdges ||
      chart.title !== "原图表" ||
      JSON.stringify(chart.config) !== config ||
      draft.stageManager.get(chart.uuid) !== chart
    )
      throw new Error("Grid or dashboard mismatch");
    undo()!.click();
    await until(
      () => !draft.stageManager.getHeaderTables().length && draft.stageManager.getEdges().length === originalEdges,
      "awaiting grid undo",
    );
    host.querySelector<HTMLButtonElement>("header button:last-child")!.click();
    await until(() => closed && !side(), "awaiting sidebar close");
    await invoke("write_cli_desktop_acceptance_state", {
      state: {
        phase: "verified",
        mention: reference,
        localColor: true,
        undo: true,
        canvasMenu: true,
        direction: true,
        repair: true,
        grid: true,
        dialogs: true,
      },
    });
  } finally {
    window.removeEventListener("flux-open-harness", insert);
    ui.unmount();
    host.remove();
  }
}

async function runHarnessBenchmark() {
  const { HarnessConversations, runHarnessTool } =
    await import("@/core/service/dataManageService/aiEngine/FluxHarness");
  const { TabWorkspace } = await import("@/core/TabWorkspace");
  const subjects = ["数学", "物理", "化学", "英语", "历史"];
  const cases = [
    "edit_nodes",
    "classify_canvas",
    "edit_table",
    "create_nodes",
    "expand_branch",
    "design_canvas",
    "design_canvas",
    "header_table",
    "flux_context",
    "clear_edges",
    "edit_nodes",
    "edit_nodes",
    "edit_nodes",
    "edit_nodes",
    "design_canvas",
    "edit_nodes",
  ];
  let previous = "";
  let active = -1;
  const positions = new Map<string, Vector>();
  let draft: Project | undefined;
  let labels: string[] = [];
  let session: InstanceType<typeof HarnessConversations>;
  const send = (data: Record<string, unknown>) =>
    invoke("write_cli_desktop_acceptance_state", { state: { phase: "benchmark", id: previous, ...data } });
  await send({ ready: true });
  const deadline = Date.now() + 480000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    const msg = await invoke<{ id: string; task: number; name?: string; input?: Record<string, unknown> }>(
      "load_cli_desktop_acceptance_manifest",
    );
    if (!msg.id || msg.id === previous) continue;
    previous = msg.id;
    if (msg.task === -1) return;
    if (!msg.name && msg.task >= 11 && cases[msg.task]) {
      if (!draft?.isDraft || active !== (msg.task === 11 ? 0 : msg.task - 1))
        throw new Error("Missing benchmark history");
      active = msg.task;
      positions.clear();
      for (const n of draft.stageManager.getEntities())
        positions.set(n.uuid, n.collisionBox.getRectangle().location.clone());
      await send({ ready: true });
      continue;
    }
    if (!msg.name && cases[msg.task]) {
      if (draft) await TabWorkspace.close(draft.id, { animate: false });
      active = msg.task;
      draft = await onNewDraft({ inMemoryOnly: true });
      labels = Array.from({ length: 100 }, (_, i) => {
        if (active === 1 && i < 6) return i ? subjects[i - 1] : "复习";
        return subjects[i % 5] + "练习" + (i + 1);
      });
      if (active === 3 || active === 7) labels = [];
      if (active === 4) labels = ["吉娃娃的特点"];
      if (active === 5) labels = Array.from({ length: 12 }, (_, i) => "步骤" + (i + 1));
      if (active === 6 || active === 9) labels = ["需求", "验收"];
      if (active === 8) labels = ["春季项目", "预算5200元", "4月15日交付", "负责人林舟"];
      const created: TextNode[] = [];
      for (const [i, text] of labels.entries()) {
        const node = new TextNode(draft, { text });
        node.moveTo(new Vector((i % 10) * 280, Math.floor(i / 10) * 120));
        draft.stageManager.add(node, true);
        created.push(node);
      }
      if (active === 6 || active === 9)
        draft.nodeConnector.connectConnectableEntity(created[0], created[1], "", undefined, undefined, true);
      draft.stageManager.updateReferences();
      draft.historyManager.recordStep();
      await draft.docCommandBus?.flush();
      session = new HarnessConversations({ getItem: () => null, setItem: () => undefined });
      session.start("isolated");
      await send({ ready: true });
      continue;
    }
    if (!draft || msg.task !== active || (msg.name !== cases[active] && msg.name !== "flux_context") || !msg.input)
      throw new Error("Invalid benchmark request");
    const project = draft;
    const target = session!.capture("isolated");
    if (target?.project !== draft || !draft.isDraft) throw new Error("Benchmark requires an isolated draft");
    try {
      const output = await runHarnessTool(msg.name, msg.input, async () => true, target);
      const nodes = project.stageManager.getEntities().filter((item): item is TextNode => item instanceof TextNode);
      const edges = project.stageManager.getEdges();
      const column = project.stageTable.getColumns().find((c) => c.name === "学科");
      const rows = project.stageTable.getRows();
      if (active >= 3) {
        const texts = nodes.map((n) => n.text);
        const boxes = nodes.map((n) => n.collisionBox.getRectangle());
        const clear = boxes.every((a, i) =>
          boxes
            .slice(i + 1)
            .every((b) => a.right <= b.left || b.right <= a.left || a.top >= b.bottom || b.top >= a.bottom),
        );
        const grid = project.stageManager.getHeaderTables()[0]?.grid;
        if (active >= 11) {
          const verified =
            nodes.length === 100 &&
            nodes.every((node, i) => {
              const before = positions.get(node.uuid);
              const { left, top } = boxes[i];
              const recolored = active === 15 && labels[i].endsWith("7");
              return (
                before &&
                node.text === (active === 11 ? "已核-" : "完成-") + labels[i] &&
                node.getFontSize() === 40 &&
                node.fontWeight === "bold" &&
                node.color.r === (recolored ? 187 : 18) &&
                node.color.g === (recolored ? 50 : 86) &&
                node.color.b === (recolored ? 31 : 205) &&
                (active !== 13 || (Math.abs(left - before.x - 80) < 0.01 && Math.abs(top - before.y - 30) < 0.01)) &&
                (active !== 15 || (left === before.x && top === before.y))
              );
            });
          const spaced = (axis: number[], size: number) => {
            const values = [...new Set(axis)].sort((a, b) => a - b);
            return values.length === 10 && values.every((v, i) => !i || Math.abs(v - values[i - 1] - size - 60) < 0.01);
          };
          await send({
            output,
            verified:
              verified &&
              (active !== 14 ||
                (clear &&
                  spaced(
                    boxes.map((b) => b.left),
                    Math.max(...boxes.map((b) => b.width)),
                  ) &&
                  spaced(
                    boxes.map((b) => b.top),
                    Math.max(...boxes.map((b) => b.height)),
                  ))),
          });
          continue;
        }
        const checks: Record<number, () => boolean> = {
          3: () =>
            clear &&
            texts.length === 4 &&
            new Set(boxes.map((b) => b.center.y)).size === 1 &&
            nodes
              .slice()
              .sort((a, b) => a.rectangle.left - b.rectangle.left)
              .map((n) => n.text)
              .join() === "发现,定义,开发,交付",
          4: () =>
            clear &&
            nodes.length === 6 &&
            edges.length === 5 &&
            new Set(texts.filter(Boolean)).size === 6 &&
            new Set(edges.map((e) => e.target.uuid)).size === 5 &&
            edges.every((e) => e.source instanceof TextNode && e.source.text === labels[0]),
          5: () =>
            clear &&
            nodes.length === 12 &&
            new Set(boxes.map((r) => r.left.toFixed(2))).size === 4 &&
            new Set(boxes.map((r) => r.top.toFixed(2))).size === 3 &&
            Math.abs(
              (Math.max(...boxes.map((r) => r.left)) - Math.min(...boxes.map((r) => r.left))) / 3 -
                Math.max(...boxes.map((r) => r.width)) -
                60,
            ) < 0.01 &&
            Math.abs(
              (Math.max(...boxes.map((r) => r.top)) - Math.min(...boxes.map((r) => r.top))) / 2 -
                Math.max(...boxes.map((r) => r.height)) -
                60,
            ) < 0.01,
          6: () =>
            edges.length === 1 &&
            edges[0].source === nodes.find((n) => n.text === "验收") &&
            edges[0].target === nodes.find((n) => n.text === "需求") &&
            edges[0].text === "依赖" &&
            "lineType" in edges[0] &&
            edges[0].lineType === "dashed",
          7: () =>
            grid?.title === "周计划" &&
            grid.rows
              .slice(1)
              .map((r) => r.title)
              .join() === "周一,周二" &&
            grid.columns
              .slice(1)
              .map((c) => c.title)
              .join() === "任务,负责人" &&
            ["调研", "小李", "开发", "小王"].every((t, i) =>
              grid.members.some(
                (m) =>
                  m.row === 1 + Math.floor(i / 2) &&
                  m.column === 1 + (i % 2) &&
                  nodes.some((n) => n.uuid === m.uuid && n.text === t),
              ),
            ),
          8: () => msg.name === "flux_context" && nodes.length === 4 && labels.every((t) => texts.includes(t)),
          9: () => edges.length === 0 && nodes.length === 2 && labels.every((t) => texts.includes(t)),
          10: () => nodes.length === 100 && nodes.every((n) => n.fontWeight === "bold" && n.getFontSize() === 40),
        };
        await send({ verified: checks[active](), output });
        continue;
      }
      const verified =
        nodes.length === 100 &&
        (active === 0
          ? nodes.every(
              (n, i) => n.text === "已核-" + labels[i] && n.color.r === 18 && n.color.g === 86 && n.color.b === 205,
            )
          : active === 1
            ? edges.length === 99 &&
              edges.every(
                (edge) =>
                  edge.source instanceof TextNode &&
                  edge.target instanceof TextNode &&
                  (edge.source.text === "复习"
                    ? subjects.includes(edge.target.text)
                    : edge.target.text.startsWith(edge.source.text)),
              ) &&
              new Set(edges.map((edge) => edge.target.uuid)).size === 99
            : !!column &&
              rows.length === 100 &&
              rows.every((r) => r.tableFields[column.id] === r.primaryText.slice(0, 2)));
      if (verified) await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
      await send({ verified, output });
    } catch (error) {
      await send({ error: String(error) });
    }
  }
  throw new Error("Benchmark timed out");
}

export async function runProjectGraphCliDesktopAcceptanceHost(): Promise<void> {
  try {
    const manifest = await invoke<CliDesktopAcceptanceManifest>("load_cli_desktop_acceptance_manifest");
    if (
      "nativeSidebar" in manifest &&
      manifest.nativeSidebar === true &&
      "testRoot" in manifest &&
      typeof manifest.testRoot === "string"
    ) {
      await checkNativeSidebar(manifest.testRoot, "offline" in manifest && manifest.offline === true);
      return;
    }
    if ("harnessWebview" in manifest && manifest.harnessWebview === true) {
      await checkHarnessWebview(
        "testRoot" in manifest && typeof manifest.testRoot === "string" ? manifest.testRoot : undefined,
        "classification" in manifest && manifest.classification === true,
      );
      return;
    }
    if ("harnessBenchmark" in manifest && manifest.harnessBenchmark === true) {
      await runHarnessBenchmark();
      return;
    }
    if ("harnessDrafts" in manifest && manifest.harnessDrafts === true) {
      const windows = "harnessWindows" in manifest && manifest.harnessWindows === true;
      if (getCurrentWindow().label !== "main") {
        if (windows && "testRoot" in manifest && typeof manifest.testRoot === "string")
          await checkHarnessWindows(manifest.testRoot, true);
        return;
      }
      await checkHarnessDrafts(
        "testRoot" in manifest && typeof manifest.testRoot === "string" ? manifest.testRoot : undefined,
        "harnessDesign" in manifest && manifest.harnessDesign === true,
        "harnessKnowledge" in manifest && manifest.harnessKnowledge === true,
        windows,
      );
      return;
    }
    enableCliDesktopAcceptanceAdapter();
    const projects = new Map<string, Project>();
    for (const [index, invocation] of manifest.invocations.entries()) {
      const project = await onOpenFile(URI.file(invocation.projectPath), "CLI desktop acceptance");
      if (!project) throw new Error(`Could not open acceptance Project: ${invocation.projectPath}`);
      projects.set(invocation.projectPath, project);
      for (const object of project.stage) object.isSelected = true;
      if ((index + 1) % 5 === 0) {
        await writeState({ phase: "initializing", step: `opened-project-${index + 1}` });
      }
    }
    await renderSettled();

    const unsavedProject = projects.get(manifest.unsavedProjectPath);
    if (!unsavedProject) throw new Error("Unsaved acceptance Project was not opened");
    unsavedProject.stageManager.add(
      new TextNode(unsavedProject, {
        uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        text: "desktop-unsaved-sentinel",
        collisionBox: new CollisionBox([new Rectangle(new Vector(500, 200), new Vector(160, 60))]),
      }),
    );
    unsavedProject.projectState = ProjectState.Unsaved;

    const savedDraft = await onNewDraft({ inMemoryOnly: true });
    savedDraft.stageManager.add(
      new TextNode(savedDraft, {
        uuid: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        text: "desktop-saved-draft-sentinel",
        collisionBox: new CollisionBox([new Rectangle(new Vector(300, 100), new Vector(160, 60))]),
      }),
    );
    await savedDraft.saveAs(URI.file(manifest.savedDraftProjectPath), { includeThumbnail: false });

    const foreground = await onNewDraft({ inMemoryOnly: true });
    await renderSettled();
    const focusTarget = document.createElement("input");
    focusTarget.id = "cli-desktop-acceptance-focus";
    document.body.append(focusTarget);
    const currentWindow = getCurrentWindow();
    await currentWindow.setFocus();
    await renderSettled();
    focusTarget.focus();

    const tabsBefore = store.get(tabsAtom);
    const activeTabBefore = store.get(activeTabAtom);
    const activeElementBefore = document.activeElement;
    const windowFocusedBefore = await currentWindow.isFocused();
    if (!windowFocusedBefore) throw new Error("Could not focus the desktop acceptance window");
    const categories = manifest.invocations.reduce<Record<CliDesktopAcceptanceCategory, number>>(
      (counts, invocation) => ({ ...counts, [invocation.category]: counts[invocation.category] + 1 }),
      { project: 0, selection: 0, viewport: 0 },
    );
    await writeState({
      phase: "ready",
      projectCount: projects.size,
      foregroundTabId: foreground.id,
      categories,
    });

    await invoke("wait_for_cli_desktop_acceptance_completion");
    await renderSettled();
    await writeState({
      phase: "verified",
      activeTabUnchanged: store.get(activeTabAtom) === activeTabBefore,
      tabListUnchanged:
        store.get(tabsAtom).length === tabsBefore.length &&
        store.get(tabsAtom).every((tab, index) => tab === tabsBefore[index]),
      domFocusUnchanged: document.activeElement === activeElementBefore,
      windowFocusUnchanged: (await currentWindow.isFocused()) === windowFocusedBefore,
    });
  } catch (error) {
    await writeState({
      phase: "error",
      message: error instanceof Error ? (error.stack ?? error.message) : String(error),
    });
  }
}
