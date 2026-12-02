// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { exists } from "@tauri-apps/plugin-fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkspaceManager, type WorkspaceNode } from "@/core/service/workspace/WorkspaceManager";
import WorkspaceTree, { requestFocusedWorkspaceRename, type WorkspaceTreeActions } from "./WorkspaceTree";
import { flattenWorkspaceTree } from "./workspaceFlat";

vi.mock("@/core/loadAllServices", () => ({}));
vi.mock("@/core/Project", () => ({}));
vi.mock("@/core/stage/stageObject/entity/TextNode", () => ({}));
vi.mock("@/core/service/Settings", () => ({ Settings: { activeWorkspaceRoot: "c:/workspace" } }));
vi.mock("@tauri-apps/plugin-fs", () => ({ exists: vi.fn() }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const parent = "c:/workspace";
const node: WorkspaceNode = { kind: "dir", path: `${parent}/笔记`, name: "笔记", children: [] };
const actions = {} as WorkspaceTreeActions;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("numbers default names independently for pages and folders in the target directory", async () => {
  const disk = new Set([
    `${parent}/新建文件夹`,
    `${parent}/新建文件夹（1）`,
    `${parent}/新建页面.prg`,
    `${parent}/新建页面（1）.prg`,
  ]);
  vi.mocked(exists).mockImplementation(async (path) => disk.has(String(path)));
  await expect(WorkspaceManager.suggestNewName(parent, "dir", "新建文件夹")).resolves.toBe("新建文件夹（2）");
  await expect(WorkspaceManager.suggestNewName(parent, "page", "新建页面")).resolves.toBe("新建页面（2）");
  await expect(WorkspaceManager.suggestNewName(node.path, "page", "新建页面")).resolves.toBe("新建页面");
});

it("places the pending row under its parent, selects its name, and confirms Enter only once", async () => {
  const page: WorkspaceNode = { kind: "page", path: `${node.path}/.pending`, name: "新建页面" };
  const rows = flattenWorkspaceTree([node], new Set(), parent, { dirPath: node.path, node: page });
  expect(rows[1]).toMatchObject({ node: page, dirPath: node.path, depth: 1 });
  const finishEdit = vi.fn(async () => undefined);
  await act(async () =>
    root.render(
      <WorkspaceTree
        nodes={[node]}
        rows={rows}
        root={parent}
        actions={actions}
        collapsedDirs={new Set()}
        selectedPaths={new Set()}
        activeFsPath={undefined}
        clipboard={null}
        versionCounts={new Map()}
        dropTarget={null}
        manualOrder={false}
        renameOnDoubleClick={true}
        editingPath={page.path}
        focusRequest={null}
        finishEdit={finishEdit}
      />,
    ),
  );
  const input = container.querySelector("input")!;
  await vi.waitFor(() => expect(document.activeElement).toBe(input));
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, page.name.length]);
  input.value = "作业记录";
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true }));
    expect(finishEdit).not.toHaveBeenCalled();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    input.blur();
  });
  expect(finishEdit).toHaveBeenCalledExactlyOnceWith("作业记录", true);
});

it("routes the rename shortcut only to a single selected row with focus", async () => {
  const renameNode = vi.fn();
  const rows = flattenWorkspaceTree([node], new Set(), parent);
  await act(async () =>
    root.render(
      <WorkspaceTree
        nodes={[node]}
        rows={rows}
        root={parent}
        actions={{ ...actions, renameNode }}
        collapsedDirs={new Set()}
        selectedPaths={new Set([node.path])}
        activeFsPath={undefined}
        clipboard={null}
        versionCounts={new Map()}
        dropTarget={null}
        manualOrder={false}
        renameOnDoubleClick={true}
        focusRequest={null}
        finishEdit={vi.fn()}
      />,
    ),
  );
  requestFocusedWorkspaceRename();
  expect(renameNode).not.toHaveBeenCalled();
  container.querySelector<HTMLButtonElement>("[data-pg-workspace-row]")!.focus();
  requestFocusedWorkspaceRename();
  expect(renameNode).toHaveBeenCalledExactlyOnceWith(node);
});

it("renames a page on the second click only when enabled", async () => {
  const entry: WorkspaceNode = { kind: "page", name: "作业", path: `${parent}/作业.prg` };
  const renameNode = vi.fn();
  const activate = vi.fn();
  const shouldIgnoreClick = vi.fn(() => false);
  const rows = flattenWorkspaceTree([entry], new Set(), parent);
  const render = async (enabled: boolean, selectedPaths: ReadonlySet<string>) =>
    act(async () =>
      root.render(
        <WorkspaceTree
          nodes={[entry]}
          rows={rows}
          root={parent}
          actions={{
            ...actions,
            renameNode,
            shouldIgnoreClick,
            clickRow: vi.fn(),
            openPage: activate,
            toggleDir: activate,
          }}
          collapsedDirs={new Set()}
          selectedPaths={selectedPaths}
          activeFsPath={undefined}
          clipboard={null}
          versionCounts={new Map()}
          dropTarget={null}
          manualOrder={false}
          renameOnDoubleClick={enabled}
          focusRequest={null}
          finishEdit={vi.fn()}
        />,
      ),
    );
  const click = (detail: number) =>
    act(async () => {
      const button = container.querySelector("[data-pg-workspace-row]")!;
      button.dispatchEvent(new MouseEvent("click", { detail, bubbles: true }));
    });

  await render(true, new Set());
  await click(1);
  expect(activate).toHaveBeenCalledOnce();
  expect(renameNode).not.toHaveBeenCalled();

  const selected = new Set([entry.path]);
  await render(true, selected);
  shouldIgnoreClick.mockReturnValueOnce(true);
  await click(2);
  expect(renameNode).not.toHaveBeenCalled();
  await click(2);
  expect(renameNode).toHaveBeenCalledExactlyOnceWith(entry);
  expect(activate).toHaveBeenCalledOnce();

  await render(false, selected);
  await click(2);
  expect(renameNode).toHaveBeenCalledOnce();
  expect(activate).toHaveBeenCalledTimes(2);
});

it("renames folders only when clicking right of the folder icon within 500ms", async () => {
  vi.useFakeTimers();
  try {
    const renameNode = vi.fn();
    const toggleDir = vi.fn();
    const shouldIgnoreClick = vi.fn(() => false);
    const rows = flattenWorkspaceTree([node], new Set(), parent);
    const render = async (enabled: boolean, selectedPaths: ReadonlySet<string>) =>
      act(async () =>
        root.render(
          <WorkspaceTree
            nodes={[node]}
            rows={rows}
            root={parent}
            actions={{
              ...actions,
              renameNode,
              shouldIgnoreClick,
              clickRow: vi.fn(),
              toggleDir,
            }}
            collapsedDirs={new Set()}
            selectedPaths={selectedPaths}
            activeFsPath={undefined}
            clipboard={null}
            versionCounts={new Map()}
            dropTarget={null}
            manualOrder={false}
            renameOnDoubleClick={enabled}
            focusRequest={null}
            finishEdit={vi.fn()}
          />,
        ),
      );

    await render(true, new Set([node.path]));
    const button = container.querySelector<HTMLButtonElement>("[data-pg-workspace-row]")!;
    const nameSpan = button.querySelector<HTMLElement>("[data-pg-workspace-dir-name]")!;
    const folderSvg = button.querySelector("svg")!;
    vi.spyOn(folderSvg, "getBoundingClientRect").mockReturnValue(new DOMRect(4, 4, 14, 14));

    // 点击合并后的文件夹图标及其左侧：500ms 内连点两次不触发重命名，按两次单击展开/折叠处理
    await act(async () => {
      folderSvg.dispatchEvent(new MouseEvent("click", { detail: 1, clientX: 10, bubbles: true }));
      vi.advanceTimersByTime(150);
      button.dispatchEvent(new MouseEvent("click", { detail: 2, clientX: 2, bubbles: true }));
    });
    expect(renameNode).not.toHaveBeenCalled();
    expect(toggleDir).toHaveBeenCalledTimes(2);

    // 两次点击间隔超过 500ms：判定为两次独立单击，不触发重命名
    await act(async () => {
      nameSpan.dispatchEvent(new MouseEvent("click", { detail: 1, clientX: 50, bubbles: true }));
      vi.advanceTimersByTime(501);
      nameSpan.dispatchEvent(new MouseEvent("click", { detail: 2, clientX: 50, bubbles: true }));
    });
    expect(renameNode).not.toHaveBeenCalled();
    expect(toggleDir).toHaveBeenCalledTimes(4);

    // 500ms 内连续点击文件夹名称区域：触发重命名
    await act(async () => {
      vi.advanceTimersByTime(200);
      nameSpan.dispatchEvent(new MouseEvent("click", { detail: 2, clientX: 50, bubbles: true }));
    });
    expect(renameNode).toHaveBeenCalledExactlyOnceWith(node);
    expect(toggleDir).toHaveBeenCalledTimes(4);

    // 关闭双击重命名设置时，不再触发重命名
    await render(false, new Set([node.path]));
    await act(async () => {
      nameSpan.dispatchEvent(new MouseEvent("click", { detail: 1, clientX: 50, bubbles: true }));
      vi.advanceTimersByTime(100);
      nameSpan.dispatchEvent(new MouseEvent("click", { detail: 2, clientX: 50, bubbles: true }));
    });
    expect(renameNode).toHaveBeenCalledOnce();
    expect(toggleDir).toHaveBeenCalledTimes(6);
  } finally {
    vi.useRealTimers();
  }
});

it("applies selected styling only to selectedPaths even when another page is active", async () => {
  const page: WorkspaceNode = { kind: "page", name: "为什么", path: `${parent}/为什么.prg` };
  const dir: WorkspaceNode = { kind: "dir", name: "时间草稿", path: `${parent}/时间草稿`, children: [] };
  const rows = flattenWorkspaceTree([page, dir], new Set([dir.path]), parent);

  await act(async () =>
    root.render(
      <WorkspaceTree
        nodes={[page, dir]}
        rows={rows}
        root={parent}
        actions={actions}
        collapsedDirs={new Set([dir.path])}
        selectedPaths={new Set([dir.path])}
        activeFsPath={page.path}
        clipboard={null}
        versionCounts={new Map()}
        dropTarget={null}
        manualOrder={false}
        renameOnDoubleClick={true}
        focusRequest={null}
        finishEdit={vi.fn()}
      />,
    ),
  );

  const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>("[data-pg-workspace-row]"));
  const pageButton = buttons.find((button) => button.dataset.pgWorkspacePath === page.path)!;
  const dirButton = buttons.find((button) => button.dataset.pgWorkspacePath === dir.path)!;

  expect(pageButton.getAttribute("aria-current")).toBe("page");
  expect(pageButton.className).not.toContain("bg-accent/60");
  expect(dirButton.className).toContain("bg-accent/60");
});

it("places pending created entries right after the anchor page or at the start of a folder", () => {
  const firstPage: WorkspaceNode = { kind: "page", name: "06生", path: `${parent}/06生.prg` };
  const anchorPage: WorkspaceNode = { kind: "page", name: "为什么", path: `${parent}/为什么.prg` };
  const childA: WorkspaceNode = { kind: "page", name: "子页A", path: `${parent}/时间草稿/子页A.prg` };
  const childB: WorkspaceNode = { kind: "page", name: "子页B", path: `${parent}/时间草稿/子页B.prg` };
  const dir: WorkspaceNode = { kind: "dir", name: "时间草稿", path: `${parent}/时间草稿`, children: [childA, childB] };
  const pendingPage: WorkspaceNode = { kind: "page", name: "新建页面", path: `${parent}/.pending` };

  const afterPageRows = flattenWorkspaceTree([firstPage, anchorPage, dir], new Set([dir.path]), parent, {
    dirPath: parent,
    node: pendingPage,
    placement: { type: "after", fileName: "为什么.prg" },
  });
  expect(afterPageRows.map((row) => row.node.path)).toEqual([
    firstPage.path,
    anchorPage.path,
    pendingPage.path,
    dir.path,
  ]);

  const pendingChild: WorkspaceNode = { kind: "page", name: "新建页面", path: `${dir.path}/.pending` };
  const insideDirRows = flattenWorkspaceTree([firstPage, anchorPage, dir], new Set(), parent, {
    dirPath: dir.path,
    node: pendingChild,
    placement: { type: "start" },
  });
  expect(insideDirRows.map((row) => row.node.path)).toEqual([
    firstPage.path,
    anchorPage.path,
    dir.path,
    pendingChild.path,
    childA.path,
    childB.path,
  ]);
});

it("highlights all displayed tabs, shows indent guides for expanded folders, and draws green borders on multi-select", async () => {
  const leaf: WorkspaceNode = { kind: "page", name: "叶子", path: `${parent}/笔记/子目录/叶子.prg` };
  const subDir: WorkspaceNode = { kind: "dir", name: "子目录", path: `${parent}/笔记/子目录`, children: [leaf] };
  const rootPage: WorkspaceNode = { kind: "page", name: "总览", path: `${parent}/总览.prg` };
  const hiddenPage: WorkspaceNode = { kind: "page", name: "未展示", path: `${parent}/未展示.prg` };
  const expandedDir: WorkspaceNode = { kind: "dir", name: "笔记", path: `${parent}/笔记`, children: [subDir] };
  const rows = flattenWorkspaceTree([rootPage, hiddenPage, expandedDir], new Set(), parent);

  await act(async () =>
    root.render(
      <WorkspaceTree
        nodes={[rootPage, hiddenPage, expandedDir]}
        rows={rows}
        root={parent}
        actions={actions}
        collapsedDirs={new Set()}
        selectedPaths={new Set([hiddenPage.path, expandedDir.path])}
        activeFsPath={rootPage.path}
        displayedFsPaths={new Set([rootPage.path.toLowerCase(), leaf.path.toLowerCase()])}
        clipboard={null}
        versionCounts={new Map()}
        dropTarget={null}
        manualOrder={false}
        renameOnDoubleClick={true}
        focusRequest={null}
        finishEdit={vi.fn()}
      />,
    ),
  );

  const rowFor = (path: string) =>
    Array.from(container.querySelectorAll<HTMLButtonElement>("[data-pg-workspace-row]")).find(
      (button) => button.dataset.pgWorkspacePath === path,
    )!;

  // 1. 当前窗口展示的两个分屏标签页均亮起，未展示页面保持暗色
  expect(rowFor(rootPage.path).getAttribute("aria-current")).toBe("page");
  expect(rowFor(rootPage.path).className).toContain("bg-primary/20");
  expect(rowFor(leaf.path).getAttribute("aria-current")).toBe("page");
  expect(rowFor(leaf.path).className).toContain("bg-primary/20");
  expect(rowFor(hiddenPage.path).getAttribute("aria-current")).toBeNull();
  expect(rowFor(hiddenPage.path).className).not.toContain("bg-primary/20");

  // 2. 展开文件夹时按层级渲染左侧竖线，且同层级文件夹与页面图标位置对齐
  expect(rowFor(rootPage.path).style.paddingLeft).toBe("4px");
  expect(rowFor(expandedDir.path).style.paddingLeft).toBe("4px");
  expect(rowFor(subDir.path).style.paddingLeft).toBe("18px");
  expect(rowFor(leaf.path).style.paddingLeft).toBe("32px");
  expect(rowFor(rootPage.path).querySelectorAll("[data-pg-workspace-indent-guide]")).toHaveLength(0);
  expect(rowFor(expandedDir.path).querySelectorAll("[data-pg-workspace-indent-guide]")).toHaveLength(0);
  expect(rowFor(subDir.path).querySelectorAll("[data-pg-workspace-indent-guide]")).toHaveLength(1);
  expect(rowFor(leaf.path).querySelectorAll("[data-pg-workspace-indent-guide]")).toHaveLength(2);

  // 3. 多选时页面与文件夹均带有绿色边框
  expect(rowFor(hiddenPage.path).className).toContain("ring-emerald-500");
  expect(rowFor(expandedDir.path).className).toContain("ring-emerald-500");
  expect(rowFor(rootPage.path).className).not.toContain("ring-emerald-500");
});

it("renders drop indicator lines indented according to target row depth", async () => {
  const leaf: WorkspaceNode = { kind: "page", name: "叶子", path: `${parent}/笔记/子目录/叶子.prg` };
  const subDir: WorkspaceNode = { kind: "dir", name: "子目录", path: `${parent}/笔记/子目录`, children: [leaf] };
  const expandedDir: WorkspaceNode = { kind: "dir", name: "笔记", path: `${parent}/笔记`, children: [subDir] };
  const rootPage: WorkspaceNode = { kind: "page", name: "总览", path: `${parent}/总览.prg` };
  const rows = flattenWorkspaceTree([rootPage, expandedDir], new Set(), parent);

  const renderWithTarget = (dropTarget: NonNullable<Parameters<typeof WorkspaceTree>[0]["dropTarget"]>) =>
    act(async () =>
      root.render(
        <WorkspaceTree
          nodes={[rootPage, expandedDir]}
          rows={rows}
          root={parent}
          actions={actions}
          collapsedDirs={new Set()}
          selectedPaths={new Set()}
          activeFsPath={undefined}
          clipboard={null}
          versionCounts={new Map()}
          dropTarget={dropTarget}
          manualOrder={true}
          renameOnDoubleClick={true}
          focusRequest={null}
          finishEdit={vi.fn()}
        />,
      ),
    );

  await renderWithTarget({
    type: "before",
    path: rootPage.path,
    dirPath: parent,
    beforeFileName: "总览.prg",
    depth: 0,
  });
  let line = container.querySelector<HTMLElement>("[data-pg-workspace-drop-line]")!;
  expect(line.dataset.pgWorkspaceDropLine).toBe("before");
  expect(line.dataset.pgWorkspaceDropDepth).toBe("0");
  expect(line.style.left).toBe("4px");

  await renderWithTarget({
    type: "after",
    path: subDir.path,
    dirPath: expandedDir.path,
    depth: 1,
  });
  line = container.querySelector<HTMLElement>("[data-pg-workspace-drop-line]")!;
  expect(line.dataset.pgWorkspaceDropLine).toBe("after");
  expect(line.dataset.pgWorkspaceDropDepth).toBe("1");
  expect(line.style.left).toBe("18px");

  await renderWithTarget({
    type: "before",
    path: leaf.path,
    dirPath: subDir.path,
    beforeFileName: "叶子.prg",
    depth: 2,
  });
  line = container.querySelector<HTMLElement>("[data-pg-workspace-drop-line]")!;
  expect(line.dataset.pgWorkspaceDropDepth).toBe("2");
  expect(line.style.left).toBe("32px");

  await renderWithTarget({ type: "drop", path: expandedDir.path });
  expect(container.querySelector("[data-pg-workspace-drop-line]")).toBeNull();
  const dirRow = Array.from(container.querySelectorAll<HTMLElement>("[data-pg-workspace-row]")).find(
    (el) => el.dataset.pgWorkspacePath === expandedDir.path,
  )!;
  expect(dirRow.className).toContain("ring-primary");
});
