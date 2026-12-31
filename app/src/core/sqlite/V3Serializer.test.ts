// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { Color, Vector } from "@graphif/data-structures";
import { Line, Rectangle } from "@graphif/shapes";

vi.mock("@/core/Project", () => ({
  Project: class Project {},
  service: (id: string) => (target: { id?: string }) => {
    target.id = id;
    return target;
  },
}));
vi.mock("@/core/service/dataGenerateService/generateScreenshot", () => ({
  GenerateScreenshot: { generateSection: vi.fn(), generateFullView: vi.fn() },
}));
vi.mock("@/core/service/GlobalMenu", () => ({ onOpenFile: vi.fn() }));
vi.mock("@/core/render/canvas2d/renderer", () => ({
  Renderer: { FONT_SIZE: 24, NODE_PADDING: 10, NODE_ROUNDED_RADIUS: 8 },
}));
vi.mock("@/core/service/Settings", () => ({
  Settings: {
    isEnableEntityCollision: false,
    sectionInitBorderStyle: "solid",
    textNodeInitBorderStyle: "solid",
    enableAutoEdgeWidth: false,
  },
}));
vi.mock("@/utils/font", () => ({
  getMultiLineTextSize: () => new Vector(80, 32),
  getTextSize: () => new Vector(80, 32),
}));

import { CollisionBox } from "@/core/stage/stageObject/collisionBox/collisionBox";
import { ArcEdge } from "@/core/stage/stageObject/association/ArcEdge";
import { LineEdge } from "@/core/stage/stageObject/association/LineEdge";
import { MultiTargetUndirectedEdge } from "@/core/stage/stageObject/association/MutiTargetUndirectedEdge";
import { SyncAssociation } from "@/core/stage/stageObject/association/SyncAssociation";
import { ConnectPoint } from "@/core/stage/stageObject/entity/ConnectPoint";
import { ImageNode } from "@/core/stage/stageObject/entity/ImageNode";
import { PenStroke, PenStrokeSegment } from "@/core/stage/stageObject/entity/PenStroke";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { HeaderTableNode } from "@/core/stage/stageObject/entity/HeaderTableNode";
import type { PrgTableData } from "@/types/table";
import {
  computeColumnCanonicalKey,
  decodePenStrokeSegments,
  encodePenStrokeSegments,
  extractPlainTextFromDetails,
  hydrateV3OpenResult,
  serializeProjectToV3Payload,
} from "./V3Serializer";
import { applyDocChangeSet } from "./V3PatchApplier";
import type { V3DocumentOpenResult, V3PackedDocumentOpenResult } from "./DocClient";
import { StageManager } from "@/core/stage/stageManager/StageManager";
import {
  insertHeaderGrid,
  extendHeaderGrid,
  findGridControl,
  gridControls,
} from "@/core/stage/stageManager/concreteMethods/HeaderGrid";
import { SectionInOutManager } from "@/core/stage/stageManager/concreteMethods/StageSectionInOutManager";

function makeStubProject() {
  const project: any = {
    docId: "doc-v3-roundtrip",
    stage: [] as any[],
    tags: ["tag-alpha"],
    references: { sections: { secA: ["a.prg"] }, files: ["b.prg"] },
    metadata: { version: "3.0.0", docId: "doc-v3-roundtrip" },
    table: {
      columns: [],
      views: [],
      activeViewId: "default-table-view",
    } as PrgTableData,
    readme: "# Test Board",
    attachments: new Map<string, Blob>(),
    v3AttachmentMetas: new Map(),
    getAttachmentMediaUrl: vi.fn(() => null),
    stageManager: {
      getAssociations: () => project.stage.filter((o: any) => "associationList" in o),
    },
    stageStyleManager: {
      currentStyle: { StageObjectBorder: Color.Black },
    },
    textRenderer: {
      measureMultiLineTextSize: () => new Vector(100, 30),
    },
    sectionMethods: {
      isEntityInSection: () => false,
    },
    sectionCollisionSolver: {
      solveOverlaps: vi.fn(),
    },
    effects: {
      addMoveShadow: vi.fn(),
      addEffect: vi.fn(),
    },
    syncAssociationManager: {
      syncFrom: vi.fn(),
    },
    sectionMoveDepth: 0,
  };
  return project;
}

describe("V3Serializer", () => {
  it("round-trips app deep links in node and inline hyperlinks without escaping them twice", () => {
    const project = makeStubProject();
    const hyperlink = "prg://open?path=./示例/notes.prg&doc=test&name=notes&target=123";
    const textRuns = [
      { from: 1, to: 3, style: { hyperlink: "onenote:///D:\\OneNote%20笔记本\\示例\\导图.one#页&id={123}" } },
    ];
    project.stage = [new TextNode(project, { text: "图笔记", hyperlink, textRuns })];
    const reopened = hydrateV3OpenResult(makeStubProject(), {
      ...serializeProjectToV3Payload(project),
      canonicalPath: "/tmp/deeplinks.prg",
      revision: 2,
      attachments: [],
    });
    expect(reopened.stage[0]).toMatchObject({ hyperlink, textRuns });
  });

  it("restores local hyperlinks on whole nodes and partial text", () => {
    const project = makeStubProject();
    const node = new TextNode(project, {
      text: "路径和视频",
      hyperlink: "D:\\本地文件",
      textRuns: [{ from: 3, to: 5, style: { hyperlink: "D:\\本地文件\\审核 02.mp4" } }],
    });
    project.stage = [node];
    const reopened = hydrateV3OpenResult(makeStubProject(), {
      ...serializeProjectToV3Payload(project),
      canonicalPath: "/tmp/links.prg",
      revision: 2,
      attachments: [],
    });
    expect(reopened.stage[0]).toMatchObject({ hyperlink: node.hyperlink, textRuns: node.textRuns });
  });

  it("reopens independent headers, body membership and partial text styles", () => {
    const project = makeStubProject();
    const table = new HeaderTableNode(project, { origin: new Vector(-100, 53) });
    const text = new TextNode(project, {
      text: "前三后",
      textRuns: [{ from: 1, to: 2, style: { italic: true, size: 33, hyperlink: "https://example.org" } }],
    });
    table.grid.columns[1].title = "计划\n详情";
    table.borderStyle = "dashed";
    table.grid.splits = [{ row: 1, column: 1, rows: 2, columns: 2 }];
    table.grid.members.push({ row: 1, column: 1, part: 3, uuid: text.uuid });
    project.stage = [table, text];
    const payload = serializeProjectToV3Payload(project);
    expect(payload.entities[0]).toMatchObject({ kind: "header_table", isRow: false });
    const reopened = hydrateV3OpenResult(makeStubProject(), {
      ...payload,
      canonicalPath: "/tmp/table.prg",
      revision: 2,
      attachments: [],
    });
    expect(reopened.stage[0]).toBeInstanceOf(HeaderTableNode);
    expect(reopened.stage[0]).toMatchObject({ grid: table.grid, origin: table.origin });
    expect(reopened.stage[1]).toMatchObject({ textRuns: text.textRuns });

    const packed: V3PackedDocumentOpenResult = {
      packed: true,
      canonicalPath: "/tmp/table.prg",
      docId: "doc-header-table",
      formatVersion: "3.0.0",
      revision: 2,
      tags: [],
      references: { sections: {}, files: [] },
      tableMeta: {},
      tableColumns: [],
      tableViews: [],
      entities: payload.entities.map((rec) => [
        rec.uuid,
        rec.kind === "header_table" ? 11 : 0,
        0,
        rec.text,
        rec.x,
        rec.y,
        rec.w,
        rec.h,
        rec.createdAt,
        rec.updatedAt,
        rec.sortOrder,
        JSON.parse(rec.propsJson),
        0,
      ]),
      edges: [],
      associations: [],
      cellValues: [],
      attachments: [],
    };
    const desktop = hydrateV3OpenResult(makeStubProject(), packed);
    expect(desktop.stage[0]).toBeInstanceOf(HeaderTableNode);
    expect(desktop.stage[0]).toMatchObject({ grid: table.grid, origin: table.origin });
    expect(desktop.stage[1]).toMatchObject({ textRuns: text.textRuns });
  });
  it("keeps grid cells aligned, replaces empty slots after projection, and restores the grid on reopen", () => {
    const project = makeStubProject();
    project.camera = { location: Vector.getZero() };
    project.renderer = { transformWorld2View: (v: Vector) => v };
    project.sectionMethods.isEntityHiddenByBigTitleSection = () => false;
    project.stageManager = new StageManager(project);
    project.sectionInOutManager = new SectionInOutManager(project);
    project.historyManager = { recordStep: () => project.stageManager.reconcileHeaderGrids() };
    const root = insertHeaderGrid(project);
    expect(root.children).toHaveLength(12);
    expect(findGridControl(project, gridControls(project, root).column)?.axis).toBe("column");
    const cell = root.children[4] as Section;
    expect(cell.gridCell).toEqual({ row: 1, column: 1 });
    const placeholder = cell.children[0];
    const incoming = new TextNode(project, { text: "保留内容", spacedRepetitionMarked: true });
    project.stageManager.add(incoming);
    project.sectionInOutManager.goInSection([incoming], cell);
    project.historyManager.recordStep();
    expect(cell.children).toEqual([incoming]);
    expect(project.stageManager.get(placeholder.uuid)).toBeUndefined();
    expect(cell.rectangle.center).toEqual(incoming.rectangle.center);
    project.sectionInOutManager.goOutSection([incoming], cell);
    project.historyManager.recordStep();
    expect(cell.children[0]).toMatchObject({ gridPlaceholder: true });
    expect(incoming.parentSection).toBeNull();
    expect(incoming.spacedRepetitionMarked).toBe(true);
    extendHeaderGrid(project, root, "row");
    extendHeaderGrid(project, root, "column");
    expect(root.children).toHaveLength(20);
    expect(cell.rectangle.left).toBe((root.children[1] as Section).rectangle.left);
    const payload = serializeProjectToV3Payload(project);
    const reopened = hydrateV3OpenResult(makeStubProject(), {
      ...payload,
      canonicalPath: "/tmp/grid.prg",
      revision: 2,
      attachments: [],
    });
    const restored = reopened.stage.find((item) => item.uuid === root.uuid) as Section;
    expect(restored.headerGrid).toEqual({ rows: 5, columns: 4 });
    expect(restored.children).toHaveLength(20);
    const restoredCell = restored.children.find((entry) => entry.uuid === cell.uuid) as Section;
    expect(restoredCell.gridCell).toEqual({ row: 1, column: 1 });
    expect(restoredCell.collisionBox.shapes).toHaveLength(4);
    expect(restored.collisionBox.shapes[4]).toMatchObject({ size: { y: 14 } });
    expect(restored.children[0].collisionBox.getRectangle()).toEqual(root.children[0].collisionBox.getRectangle());
  });

  it("reads an old URL record as ordinary linked text and restores marks on undo", () => {
    const project = makeStubProject();
    project.stageManager = new StageManager(project);
    project.stage = [new TextNode(project, { text: "Title", uuid: "old-url" })];
    const payload = serializeProjectToV3Payload(project);
    const record = payload.entities[0];
    record.kind = "url";
    record.propsJson = JSON.stringify({ title: "Title", url: "https://example.com" });
    project.stage = hydrateV3OpenResult(project, {
      ...payload,
      canonicalPath: "/tmp/legacy.prg",
      revision: 1,
      attachments: [],
    }).stage;
    expect(project.stage[0]).toBeInstanceOf(TextNode);
    expect(project.stage[0]).toMatchObject({ text: "Title", hyperlink: "https://example.com" });
    const saved = serializeProjectToV3Payload(project).entities[0];
    expect(saved.kind).toBe("text");
    project.stage[0].italic = true;
    project.stage[0].spacedRepetitionMarked = true;
    project.stage[0].outlineMarked = true;
    applyDocChangeSet(
      project,
      {
        docId: project.docId,
        canonicalPath: "/tmp/legacy.prg",
        revision: 2,
        originWindow: "main",
        source: "undo",
        dirtyEntities: [saved],
        deletedEntityUuids: [],
        dirtyEdges: [],
        deletedEdgeUuids: [],
        dirtyAssociations: [],
        deletedAssociationUuids: [],
        dirtyCells: [],
        deletedCells: [],
        schemaChanged: false,
        metadataChanged: false,
        canUndo: false,
        canRedo: true,
        undoCursor: 0,
      },
      { notifyTable: false },
    );
    expect(project.stage[0]).toMatchObject({ italic: false, spacedRepetitionMarked: false, outlineMarked: false });
  });

  it("extracts plain text from PlateJS rich details without instantiating editor", () => {
    const details = [
      { type: "h1", children: [{ text: "标题" }] },
      { type: "p", children: [{ text: "第一段 " }, { text: "加粗", bold: true }] },
    ];
    expect(extractPlainTextFromDetails(details)).toBe("标题\n第一段 加粗");
    expect(extractPlainTextFromDetails([])).toBe("");
  });

  it("computes canonical_key for protected SR roles and custom columns", () => {
    expect(
      computeColumnCanonicalKey({
        id: "col_1",
        name: "下次复习时间",
        type: "formula",
        protectedRole: "nextDueDate",
      }),
    ).toBe("role:sr:nextDueDate");

    expect(
      computeColumnCanonicalKey({
        id: "col_2",
        name: "  Priority ",
        type: "select",
      }),
    ).toBe("auto:select:priority");
  });

  it("losslessly roundtrips entities, sections, edges, associations, and typed table cells", () => {
    const srcProject = makeStubProject();
    const table: PrgTableData = {
      columns: [
        { id: "col_note", name: "备注", type: "text", width: 200 },
        { id: "col_score", name: "权重", type: "number" },
        { id: "col_due", name: "截止", type: "date" },
        {
          id: "col_status",
          name: "状态",
          type: "select",
          options: [{ id: "opt_done", name: "完成", color: "green" }],
        },
        {
          id: "col_tags",
          name: "标签",
          type: "multi_select",
          options: [
            { id: "opt_a", name: "重点", color: "rose" },
            { id: "opt_b", name: "复习", color: "blue" },
          ],
        },
      ],
      views: [
        {
          id: "default-table-view",
          name: "原始表",
          type: "table",
          deletable: false,
          visibleColumnIds: ["name", "col_note", "col_score", "col_tags"],
          columnWidths: { name: 240 },
        },
      ],
      activeViewId: "default-table-view",
      systemColumnNames: { name: "标题" },
    };
    srcProject.table = table;

    const childText = new TextNode(srcProject, {
      uuid: "node-child",
      text: "子节点",
      details: [{ type: "p", children: [{ text: "富文本详情" }] }],
      collisionBox: new CollisionBox([new Rectangle(new Vector(40, 80), new Vector(100, 50))]),
      color: new Color(10, 20, 30, 1),
      fontScaleLevel: 2,
      borderStyle: "dashed",
      createdAt: 1700000100000,
      updatedAt: 1700000200000,
      tableFields: {
        col_note: "重要笔记",
        col_score: 42.5,
        col_due: "2026-11-27",
        col_status: "opt_done",
        col_tags: ["opt_a", "opt_b"],
      },
    });
    const childImage = new ImageNode(srcProject, {
      uuid: "img-inside",
      attachmentId: "att-1",
      scale: 0.75,
      isBackground: false,
      collisionBox: new CollisionBox([new Rectangle(new Vector(160, 80), new Vector(120, 90))]),
    });
    const section = new Section(srcProject, {
      uuid: "sec-1",
      text: "主分组",
      children: [childText, childImage],
      locked: true,
      borderStyle: "none",
      sizeAdjust: "manual",
      _collisionBoxNormal: new CollisionBox(new Rectangle(new Vector(0, 0), new Vector(360, 240)).getBoundingLines()),
      createdAt: 1700000000000,
      updatedAt: 1700000050000,
    });
    const urlNode = new TextNode(srcProject, {
      uuid: "url-1",
      text: "Flux Docs",
      hyperlink: "https://example.com",
      italic: true,
      underline: true,
      strikethrough: true,
      outlineMarked: true,
      outlineOrder: 2,
      spacedRepetitionMarked: true,
      collisionBox: new CollisionBox([new Rectangle(new Vector(500, 100), new Vector(300, 150))]),
    });
    const cp = new ConnectPoint(srcProject, {
      uuid: "cp-1",
      collisionBox: new CollisionBox([new Rectangle(new Vector(420, 100), new Vector(30, 30))]),
    });
    const stroke = new PenStroke(srcProject, {
      uuid: "pen-1",
      segments: [new PenStrokeSegment(new Vector(1, 2), 0.5), new PenStrokeSegment(new Vector(11, 22), 0.9)],
      width: 6,
      color: new Color(255, 0, 0, 1),
    });
    const lineEdge = new LineEdge(srcProject, {
      uuid: "edge-1",
      associationList: [childText, urlNode],
      text: "关联",
      lineType: "dashed",
      arrowType: "double",
      isBranchCollapsed: true,
    });
    const arcEdge = new ArcEdge(srcProject, {
      uuid: "edge-2",
      associationList: [urlNode, childText],
      text: "回边",
      offset: 45,
      textPosition: 0.3,
    });
    const hyper = new MultiTargetUndirectedEdge(srcProject, {
      uuid: "assoc-1",
      associationList: [childText, urlNode],
      text: "超边",
      renderType: "convex",
      padding: 16,
    });
    const sync = new SyncAssociation(srcProject, {
      uuid: "sync-1",
      keys: ["text", "details"],
      associationList: [childText, urlNode],
    });

    srcProject.stage = [section, childText, childImage, urlNode, cp, stroke, lineEdge, arcEdge, hyper, sync];

    const payload = serializeProjectToV3Payload(srcProject);
    expect(payload.entities).toHaveLength(6);
    expect(payload.edges).toHaveLength(2);
    expect(payload.associations).toHaveLength(2);
    expect(payload.tableColumns).toHaveLength(5);
    expect(payload.cellValues).toHaveLength(5);

    const imgRec = payload.entities.find((e) => e.uuid === "img-inside")!;
    const cpRec = payload.entities.find((e) => e.uuid === "cp-1")!;
    const penRec = payload.entities.find((e) => e.uuid === "pen-1")!;
    const textRec = payload.entities.find((e) => e.uuid === "node-child")!;
    expect(imgRec.isRow).toBe(false);
    expect(cpRec.isRow).toBe(false);
    expect(penRec.isRow).toBe(false);
    expect(textRec.isRow).toBe(true);
    expect(textRec.parentSectionUuid).toBe("sec-1");
    expect(textRec.detailsPlain).toBe("富文本详情");

    const multiCell = payload.cellValues.find((c) => c.colId === "col_tags")!;
    expect(multiCell.multiOptions).toEqual([
      { optionId: "opt_a", optionName: "重点" },
      { optionId: "opt_b", optionName: "复习" },
    ]);

    // 反向水合验证
    const dstProject = makeStubProject();
    const openResult: V3DocumentOpenResult = {
      ...payload,
      canonicalPath: "/tmp/board.prg",
      revision: 3,
      attachments: [{ id: "att-1", mime: "image/png", width: 120, height: 90, sizeBytes: 1234, hasThumb: true }],
    };
    const hydrated = hydrateV3OpenResult(dstProject, openResult);
    expect(hydrated.stage).toHaveLength(10);
    expect(hydrated.metadata.version).toBe("3.0.0");
    expect(hydrated.metadata.docId).toBe("doc-v3-roundtrip");
    expect(hydrated.table.systemColumnNames?.name).toBe("标题");

    const restoredSection = hydrated.stage[0] as Section;
    const restoredText = hydrated.stage[1] as TextNode;
    const restoredEdge = hydrated.stage[6] as LineEdge;
    const restoredArc = hydrated.stage[7] as ArcEdge;
    expect(restoredSection).toBeInstanceOf(Section);
    expect(restoredSection.locked).toBe(true);
    expect(restoredSection.children.map((c) => c.uuid)).toEqual(["node-child", "img-inside"]);
    expect(restoredText.text).toBe("子节点");
    expect(hydrated.stage[3]).toMatchObject({
      hyperlink: "https://example.com",
      italic: true,
      underline: true,
      strikethrough: true,
      outlineMarked: true,
      outlineOrder: 2,
      spacedRepetitionMarked: true,
    });
    expect(restoredText.tableFields).toEqual({
      col_note: "重要笔记",
      col_score: 42.5,
      col_due: "2026-11-27",
      col_status: "opt_done",
      col_tags: ["opt_a", "opt_b"],
    });
    expect(restoredEdge.lineType).toBe("dashed");
    expect(restoredEdge.isBranchCollapsed).toBe(true);
    expect(restoredArc.offset).toBe(45);
  });

  it("hydrates packed 2000-node + 1999-edge + 100-section + 6000-cell wire payload fast and accurately", () => {
    const packed: V3PackedDocumentOpenResult = {
      packed: true,
      canonicalPath: "/tmp/large-2000.prg",
      docId: "doc-packed-2000",
      formatVersion: "3.0.0",
      revision: 1,
      tags: ["t1"],
      references: { sections: {}, files: [] },
      tableMeta: { activeViewId: "default-table-view" },
      tableColumns: [
        ["col_note", "auto:text:note", "备注", "text", 0, { width: 200 }],
        ["col_score", "auto:number:score", "权重", "number", 1, 0],
        ["col_tags", "auto:multi_select:tags", "标签", "multi_select", 2, 0],
      ],
      tableViews: [["default-table-view", "原始表", "table", 0, 0, { visibleColumnIds: ["name", "col_note"] }]],
      entities: Array.from({ length: 2000 }, (_, i) => [
        `n-${i}`,
        i < 100 ? 1 : 0,
        i >= 100 ? `n-${i % 100}` : 0,
        `节点标题 #${i}`,
        (i % 40) * 180,
        Math.floor(i / 40) * 100,
        160,
        64,
        1700000000000 + i,
        1700000001000 + i,
        i,
        i % 4 === 0 ? { color: [10, 20, 30, 1], borderStyle: "solid" } : 0,
        i % 5 === 0 ? [{ type: "p", children: [{ text: "详情" }] }] : 0,
      ]),
      edges: Array.from({ length: 1999 }, (_, i) => [
        `e-${i}`,
        0,
        `n-${i}`,
        `n-${i + 1}`,
        i % 10 === 0 ? `连线 ${i}` : "",
        2000 + i,
        0,
      ]),
      associations: [],
      cellValues: Array.from({ length: 2000 }, (_, i) => [
        [`n-${i}`, "col_note", 0, `备注 ${i}`],
        [`n-${i}`, "col_score", 1, i * 0.5],
        [`n-${i}`, "col_tags", 4, ["o1"]],
      ]).flat() as V3PackedDocumentOpenResult["cellValues"],
      attachments: [],
      needsFormulaRecompute: false,
    };

    // 预热 V8 JIT 后统计稳态耗时
    const warmupProject = makeStubProject();
    warmupProject.stageManager = new StageManager(warmupProject);
    hydrateV3OpenResult(warmupProject, packed);
    warmupProject.stageManager.updateReferences({ skipIndexRebuild: true, skipSectionAdjust: true });

    const project = makeStubProject();
    project.stageManager = new StageManager(project);
    const t0 = performance.now();
    const hydrated = hydrateV3OpenResult(project, packed);
    const tHydrate = performance.now() - t0;
    project.stage = hydrated.stage;
    const t1 = performance.now();
    project.stageManager.updateReferences({ skipIndexRebuild: true, skipSectionAdjust: true });
    const tIndex = performance.now() - t1;
    const t2 = performance.now();
    const bounds = project.stageManager.getBoundingRectangle();
    const tBounds = performance.now() - t2;

    console.log(
      `[perf JS 2000-node+1999-edge+100-sec+6000-cell] hydrate=${tHydrate.toFixed(2)}ms, updateRefs+RTree=${tIndex.toFixed(2)}ms, bounds=${tBounds.toFixed(3)}ms, total=${(tHydrate + tIndex + tBounds).toFixed(2)}ms`,
    );

    expect(hydrated.stage).toHaveLength(3999);
    expect(project.stageManager.getSections()).toHaveLength(100);
    expect((hydrated.stage[0] as Section).children).toHaveLength(19);
    expect((hydrated.stage[100] as TextNode).tableFields).toEqual({
      col_note: "备注 100",
      col_score: 50,
      col_tags: ["o1"],
    });
    expect(bounds.width).toBeGreaterThan(0);
    expect(bounds.height).toBeGreaterThan(0);
    // 独立单跑实测 ~21ms；留足并行测试 CPU 竞争余量防止偶发抖动
    expect(tHydrate + tIndex).toBeLessThan(350);
  });

  it("encodes PenStroke segments compactly while decoding legacy object arrays and fixing V3PatchApplier collisionBox", () => {
    const segs = [
      new PenStrokeSegment(new Vector(12.3456, -7.8912), 0.65432),
      new PenStrokeSegment(new Vector(100.123, 50.987), 0.91234),
    ];
    const encoded = encodePenStrokeSegments(segs);
    expect(encoded).toEqual([12.35, -7.89, 0.654, 100.12, 50.99, 0.912]);
    const decodedCompact = decodePenStrokeSegments(encoded);
    expect(decodedCompact).toHaveLength(2);
    expect(decodedCompact[0].location.x).toBe(12.35);
    expect(decodedCompact[0].pressure).toBe(0.654);

    // 兼容旧版 [{ x, y, pressure }] 格式
    const decodedLegacy = decodePenStrokeSegments([
      { x: 1, y: 2, pressure: 0.4 },
      { x: 30, y: 40, pressure: 0.8 },
    ]);
    expect(decodedLegacy).toHaveLength(2);
    expect(decodedLegacy[1].location.x).toBe(30);
    expect(decodedLegacy[1].pressure).toBe(0.8);

    // 验证 V3PatchApplier 更新 PenStroke 后 collisionBox 保持 Line[]（而非退化为 Rectangle）
    const project = makeStubProject();
    project.stageManager = new StageManager(project);
    const stroke = new PenStroke(project, {
      uuid: "pen-patch-1",
      segments: [new PenStrokeSegment(new Vector(0, 0), 1), new PenStrokeSegment(new Vector(10, 0), 1)],
      color: new Color(255, 0, 0, 1),
      width: 5,
    });
    project.stage = [stroke];
    project.stageManager.rebuildAllIndexes();

    applyDocChangeSet(
      project,
      {
        docId: "doc-v3-roundtrip",
        canonicalPath: "/tmp/board.prg",
        revision: 2,
        originWindow: "main",
        source: "command",
        dirtyEntities: [
          {
            uuid: "pen-patch-1",
            kind: "pen_stroke",
            parentSectionUuid: null,
            text: "",
            detailsJson: "[]",
            detailsPlain: "",
            x: 20,
            y: 30,
            w: 40,
            h: 50,
            propsJson: JSON.stringify({
              color: [0, 255, 0, 1],
              width: 8,
              segments: [20, 30, 0.5, 60, 80, 1.0],
            }),
            createdAt: 100,
            updatedAt: 200,
            isRow: false,
            sortOrder: 0,
          },
        ],
        deletedEntityUuids: [],
        dirtyEdges: [],
        deletedEdgeUuids: [],
        dirtyAssociations: [],
        deletedAssociationUuids: [],
        dirtyCells: [],
        deletedCells: [],
        schemaChanged: false,
        metadataChanged: false,
        canUndo: true,
        canRedo: false,
        undoCursor: 1,
      },
      { notifyTable: false },
    );

    expect(stroke.width).toBe(8);
    expect(stroke.segments).toHaveLength(2);
    expect(stroke.segments[1].location.x).toBe(60);
    expect(stroke.collisionBox.shapes).toHaveLength(1);
    expect(stroke.collisionBox.shapes[0]).toBeInstanceOf(Line);
  });
});
