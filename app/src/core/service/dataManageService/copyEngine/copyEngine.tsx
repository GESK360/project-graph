import { Project, service } from "@/core/Project";
import { Settings } from "@/core/service/Settings";
import {
  hydrateStageSubgraphFromV3,
  serializeAssociationToV3Record,
  serializeEdgeToV3Record,
  serializeEntityToV3Record,
  type StageClipboardDocument,
  type StageClipboardEntityItem,
} from "@/core/sqlite/V3Serializer";
import type { V3AssociationRecord, V3EdgeRecord } from "@/core/sqlite/DocClient";
import { Entity } from "@/core/stage/stageObject/abstract/StageEntity";
import { ArcEdge } from "@/core/stage/stageObject/association/ArcEdge";
import { CubicCatmullRomSplineEdge } from "@/core/stage/stageObject/association/CubicCatmullRomSplineEdge";
import { LineEdge } from "@/core/stage/stageObject/association/LineEdge";
import { MultiTargetUndirectedEdge } from "@/core/stage/stageObject/association/MutiTargetUndirectedEdge";
import { SyncAssociation } from "@/core/stage/stageObject/association/SyncAssociation";
import { ImageNode } from "@/core/stage/stageObject/entity/ImageNode";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { Serialized } from "@/types/node";
import { cloneTableFields } from "@/types/table";
import { isLinux, isMac, isWindows } from "@/utils/platform";
import { Color, ProgressNumber, Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import { isTauri } from "@tauri-apps/api/core";
import { Image as TauriImage } from "@tauri-apps/api/image";
import { readText, writeImage, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { toast } from "sonner";
import { MouseLocation } from "../../controlService/MouseLocation";
import { RectangleNoteEffect } from "../../feedbackService/effectEngine/concrete/RectangleNoteEffect";
import { RectangleNoteReversedEffect } from "../../feedbackService/effectEngine/concrete/RectangleNoteReversedEffect";
import { VirtualClipboard, type StageClipboardState } from "./VirtualClipboard";
import { CopyEngineImage } from "./copyEngineImage";
import { CopyEngineText } from "./copyEngineText";
import { CopyEngineUtils } from "./copyEngineUtils";

/**
 * 专门用来管理节点复制粘贴的引擎：
 * - 支持跨标签页与跨窗口（Rust `SharedStageClipboard`）
 * - 支持粘贴到当前鼠标世界坐标（含右键菜单锚点与画布外视口中心回退）
 * - 完整保留连线、超边、同步关系、分组框层级与分支折叠状态
 */
@service("copyEngine")
export class CopyEngine {
  private copyEngineImage: CopyEngineImage;
  private copyEngineText: CopyEngineText;
  private lastContextMenuTargetUuid: string | null = null;
  private lastContextMenuWorldLocation: Vector | null = null;

  constructor(private readonly project: Project) {
    this.copyEngineImage = new CopyEngineImage(project);
    this.copyEngineText = new CopyEngineText(project);
  }

  /**
   * 将当前选中的实体（连同其框内子节点、折叠分支及内部所有关系）复制到跨窗口舞台剪贴板，
   * 并同步写入系统剪贴板。
   */
  copy(): Promise<void> {
    const task = this.performCopy();
    VirtualClipboard.trackPendingCopy(task);
    return task;
  }

  private async performCopy(): Promise<void> {
    const selectedEntities = this.project.stageManager.getSelectedEntities();
    if (selectedEntities.length === 0) {
      await VirtualClipboard.clearStageClipboard();
      toast.info("当前没有选中任何实体，已清空了剪贴板");
      return;
    }

    await this.copySelection(selectedEntities);
  }

  captureSubgraph(selectedEntities: Entity[]) {
    const selectionRect = Rectangle.getBoundingRectangle(selectedEntities.map((it) => it.collisionBox.getRectangle()));
    const anchorCenter: [number, number] = [selectionRect.center.x, selectionRect.center.y];
    const copiedStageObjects = CopyEngineUtils.getAllStageObjectFromEntities(this.project, selectedEntities, {
      includeCollapsedBranches: true,
    });

    const entities: StageClipboardEntityItem[] = [];
    const edges: V3EdgeRecord[] = [];
    const associations: V3AssociationRecord[] = [];
    const usedColumnIds = new Set<string>();

    for (let idx = 0; idx < copiedStageObjects.length; idx++) {
      const obj = copiedStageObjects[idx];
      const stageIdx = Array.isArray(this.project.stage) ? this.project.stage.indexOf(obj) : -1;
      const sortOrder = stageIdx >= 0 ? stageIdx : idx;

      if (obj instanceof Entity) {
        const record = serializeEntityToV3Record(obj, sortOrder);
        if (!record) continue;
        const tableFields = cloneTableFields(obj.tableFields);
        for (const colId of Object.keys(tableFields)) {
          usedColumnIds.add(colId);
        }
        entities.push({ record, tableFields });
      } else if (obj instanceof LineEdge || obj instanceof ArcEdge || obj instanceof CubicCatmullRomSplineEdge) {
        const record = serializeEdgeToV3Record(obj, sortOrder);
        if (record) {
          edges.push(record);
        }
      } else if (obj instanceof MultiTargetUndirectedEdge || obj instanceof SyncAssociation) {
        associations.push(serializeAssociationToV3Record(obj, sortOrder));
      }
    }

    const sourceColumns = (this.project.table?.columns ?? [])
      .filter((col) => usedColumnIds.has(col.id))
      .map((col) => structuredClone(col));

    const document: StageClipboardDocument = {
      version: 2,
      sourceDocId: this.project.v3DocId ?? this.project.docId ?? null,
      anchorCenter,
      entities,
      edges,
      associations,
      sourceColumns,
    };

    return { document, selectionRect, copiedStageObjects };
  }

  private async copySelection(selectedEntities: Entity[]) {
    const { document, selectionRect, copiedStageObjects } = this.captureSubgraph(selectedEntities);
    const attachmentMap = await CopyEngineUtils.collectAttachmentFromStageObjects(this.project, copiedStageObjects);
    this.project.effects.addEffect(
      new RectangleNoteReversedEffect(new ProgressNumber(0, 100), selectionRect, Color.Green),
    );

    let expectedSystemText: string | null = null;
    let expectedSystemKind: StageClipboardState["expectedSystemKind"] = "none";

    if (selectedEntities.length === 1 && selectedEntities[0] instanceof ImageNode) {
      const imageNode = selectedEntities[0];
      const att = attachmentMap.get(imageNode.attachmentId);
      if (att && isTauri()) {
        try {
          const tauriImage = await TauriImage.fromBytes(att.data);
          await writeImage(tauriImage);
        } catch (err) {
          toast.warning(`写入系统图片剪贴板失败：${err instanceof Error ? err.message : String(err)}`);
        }
      }
      expectedSystemKind = "image";
      toast.success("已将选中的图片复制到剪贴板");
    } else {
      const textNodes = copiedStageObjects.filter((it): it is TextNode => it instanceof TextNode);
      if (textNodes.length > 0) {
        const text = textNodes.map((it) => it.text).join("\n\n");
        expectedSystemText = text;
        expectedSystemKind = "text";
        if (isTauri()) {
          try {
            await writeText(text);
          } catch (err) {
            toast.warning(`写入系统文本剪贴板失败：${err instanceof Error ? err.message : String(err)}`);
          }
        }
        toast.success("已复制选中内容（含系统文本剪贴板）");
      } else {
        if (isTauri()) {
          try {
            expectedSystemText = await readText();
          } catch {
            expectedSystemText = null;
          }
        }
        toast.success("已复制选中内容");
      }
    }

    // 必须在系统剪贴板写入完成后再写入共享舞台剪贴板，避免自身的 writeText/writeImage 递增系统剪贴板序号导致刚写入的记录被判定为过期。
    await VirtualClipboard.setStageClipboard({
      document,
      attachments: Object.fromEntries(attachmentMap),
      expectedSystemText,
      expectedSystemKind,
    });
  }

  /**
   * 记录右键菜单打开瞬间命中的目标节点与世界坐标，避免鼠标移到菜单项上点击时位置偏移丢失目标。
   */
  captureContextMenuTargetAtWorldLocation(worldLocation: Vector): void {
    this.lastContextMenuWorldLocation = worldLocation.clone();
    const hovered = this.project.stageManager.findEntityByLocation(worldLocation);
    if (hovered instanceof TextNode || hovered instanceof Section) {
      this.lastContextMenuTargetUuid = hovered.uuid;
      return;
    }
    if (hovered instanceof ImageNode && hovered.parentSection) {
      this.lastContextMenuTargetUuid = hovered.parentSection.uuid;
      return;
    }
    const containingSections = this.project.sectionMethods.getSectionsByInnerLocation(worldLocation);
    this.lastContextMenuTargetUuid = containingSections.length > 0 ? containingSections[0].uuid : null;
  }

  clearContextMenuState(): void {
    this.lastContextMenuWorldLocation = null;
    this.lastContextMenuTargetUuid = null;
  }

  /**
   * 解析本次粘贴的目标世界坐标：
   * 1. 若刚通过画布右键菜单打开，优先使用右键点击瞬间的世界坐标（消费后清空）；
   * 2. 若指针曾在窗口内移动且当前位于画布内，转换为鼠标对应的画布世界坐标；
   * 3. 指针未进入画布或位于菜单栏等外部区域时，回退为当前视野中心；
   * 4. 无 DOM 矩形（测试/无头环境）回退为 `MouseLocation.vector()` 对应的世界坐标。
   */
  resolvePasteWorldLocation(): Vector {
    if (this.lastContextMenuWorldLocation) {
      const captured = this.lastContextMenuWorldLocation;
      this.lastContextMenuWorldLocation = null;
      return captured;
    }

    const canvasEl = this.project.canvas?.element;
    const rect = canvasEl?.getBoundingClientRect?.();
    if (rect && rect.width > 0 && rect.height > 0) {
      if (
        MouseLocation.hasPointerMoved &&
        MouseLocation.clientX >= rect.left &&
        MouseLocation.clientX <= rect.right &&
        MouseLocation.clientY >= rect.top &&
        MouseLocation.clientY <= rect.bottom
      ) {
        const viewLocation = this.project.canvas.clientToView(MouseLocation.clientX, MouseLocation.clientY);
        return this.project.renderer.transformView2World(viewLocation);
      }
      return this.project.camera.location.clone();
    }

    return this.project.renderer.transformView2World(MouseLocation.vector());
  }

  /**
   * 获取当前适合接收「粘贴图片到节点」的目标节点（TextNode 或 Section）
   */
  getPasteImageTargetNode(preferContextTarget = false): TextNode | Section | null {
    const selectedTarget = this.copyEngineImage.resolveTargetNodeForImagePaste(false);
    if (selectedTarget) return selectedTarget;
    if (preferContextTarget && this.lastContextMenuTargetUuid) {
      const captured = this.project.stageManager.get(this.lastContextMenuTargetUuid);
      if (captured instanceof TextNode || captured instanceof Section) {
        return captured;
      }
    }
    if (preferContextTarget) {
      return this.copyEngineImage.resolveTargetNodeForImagePaste(true);
    }
    return null;
  }

  /**
   * 从跨窗口舞台剪贴板（单张 ImageNode）或系统剪贴板读取图片 Blob 列表
   */
  async readClipboardImageBlobs(): Promise<Blob[]> {
    await VirtualClipboard.waitPendingCopy();
    const virtualBlob = await this.extractSingleImageBlobFromStageClipboard();
    if (virtualBlob) {
      return [virtualBlob];
    }
    return await this.copyEngineImage.readImageBlobsFromSystemClipboard();
  }

  private async extractSingleImageBlobFromStageClipboard(state?: StageClipboardState | null): Promise<Blob | null> {
    const clipboardState = state !== undefined ? state : await VirtualClipboard.getStageClipboard();
    if (!clipboardState) return null;
    const { document, attachments } = clipboardState;
    if (document.entities.length !== 1 || document.edges.length > 0 || document.associations.length > 0) {
      return null;
    }
    const onlyRecord = document.entities[0].record;
    if (onlyRecord.kind !== "image") return null;
    let attachmentId = "";
    try {
      const props = JSON.parse(onlyRecord.propsJson) as { attachmentId?: unknown };
      if (typeof props.attachmentId === "string") {
        attachmentId = props.attachmentId;
      }
    } catch {
      return null;
    }
    if (!attachmentId) return null;
    const info = attachments[attachmentId];
    if (!info) return null;
    return new Blob([info.data.slice(0)], { type: info.type });
  }

  /**
   * 右键菜单或快捷键调用：直接把剪贴板图片粘贴进目标节点（TextNode 自动无损升级为 Section）
   */
  async pasteImageIntoNode(explicitTarget?: TextNode | Section | null): Promise<boolean> {
    const target = explicitTarget ?? this.getPasteImageTargetNode(true);
    this.clearContextMenuState();
    if (!target) {
      toast.warning("请先选中或右键点击一个节点或分组框");
      return false;
    }
    await VirtualClipboard.waitPendingCopy();
    const virtualBlob = await this.extractSingleImageBlobFromStageClipboard();
    if (virtualBlob) {
      return await this.copyEngineImage.pasteImageBlobsIntoNode(target, [virtualBlob]);
    }
    const blobs = await this.copyEngineImage.readImageBlobsFromSystemClipboard();
    if (blobs.length === 0) {
      toast.warning("剪贴板中没有可粘贴的图片");
      return false;
    }
    return await this.copyEngineImage.pasteImageBlobsIntoNode(target, blobs);
  }

  /**
   * 粘贴入口：支持粘贴到鼠标当前位置，或按原画布坐标粘贴（`preserveOriginLocation: true`）。
   */
  async paste(options: { preserveOriginLocation?: boolean; targetWorldLocation?: Vector } = {}): Promise<void> {
    const targetWorldLocation = options.targetWorldLocation ?? this.resolvePasteWorldLocation();
    await VirtualClipboard.waitPendingCopy();
    let stageClipboard = await VirtualClipboard.getStageClipboard();

    // 非 Windows 平台无系统剪贴板序列号，通过比对文本兜底检测外部是否覆盖了系统剪贴板
    if (stageClipboard && isTauri() && !isWindows && stageClipboard.expectedSystemKind === "text") {
      try {
        const currentSystemText = await readText();
        if (currentSystemText !== (stageClipboard.expectedSystemText ?? "")) {
          await VirtualClipboard.clearStageClipboard();
          stageClipboard = null;
        }
      } catch {
        // 系统剪贴板非文本或不可读时保留舞台剪贴板
      }
    }

    if (stageClipboard) {
      if (!options.preserveOriginLocation) {
        const target = this.copyEngineImage.resolveTargetNodeForImagePaste(false);
        if (target) {
          const virtualImageBlob = await this.extractSingleImageBlobFromStageClipboard(stageClipboard);
          if (virtualImageBlob) {
            await this.copyEngineImage.pasteImageBlobsIntoNode(target, [virtualImageBlob]);
            return;
          }
        }
      }
      this.pasteStageClipboard(stageClipboard, {
        preserveOriginLocation: Boolean(options.preserveOriginLocation),
        targetWorldLocation,
      });
      return;
    }

    await this.readSystemClipboardAndPaste(targetWorldLocation);
  }

  private pasteStageClipboard(
    clipboardState: StageClipboardState,
    options: { preserveOriginLocation: boolean; targetWorldLocation: Vector },
  ): boolean {
    const { document: doc, attachments } = clipboardState;
    if (doc.entities.length === 0) {
      return false;
    }

    const attachmentIdMap = new Map<string, string>();
    for (const [oldAttachmentId, attachmentInfo] of Object.entries(attachments)) {
      const blob = new Blob([attachmentInfo.data.slice(0)], { type: attachmentInfo.type });
      const newAttachmentId = this.project.addAttachment(blob);
      attachmentIdMap.set(oldAttachmentId, newAttachmentId);
    }

    const delta = options.preserveOriginLocation
      ? Vector.getZero()
      : options.targetWorldLocation.subtract(new Vector(doc.anchorCenter[0], doc.anchorCenter[1]));

    const { objects, entities, topLevelEntities } = hydrateStageSubgraphFromV3(this.project, doc, {
      delta,
      attachmentIdMap,
      pasteTimestamp: Date.now(),
    });

    if (objects.length === 0) {
      return false;
    }

    this.project.stageManager.clearSelectAll();

    for (const obj of objects) {
      this.project.stageManager.add(obj, true);
    }

    // 重建 Section 父子层级树、LineEdge 几何组偏移与空间索引，不篡改已有或手动调整的 Section 尺寸
    this.project.stageManager.updateReferences({ skipSectionAdjust: true });

    for (const entity of entities) {
      if (entity instanceof ImageNode) {
        entity.ensureBitmapLoaded();
      }
    }

    const isHiddenBranch = (entity: Entity): boolean =>
      typeof this.project.stageManager.isHiddenByBranchCollapse === "function" &&
      this.project.stageManager.isHiddenByBranchCollapse(entity);

    const visibleTopLevel: Entity[] = [];
    for (const entity of topLevelEntities) {
      if (!entity.isHiddenBySectionCollapse && !isHiddenBranch(entity)) {
        entity.isSelected = true;
        visibleTopLevel.push(entity);
      }
    }
    this.project.controllerUtils.selectedEntityNormalizing();

    this.project.historyManager.recordStep("paste");

    const rectTargets = visibleTopLevel.length > 0 ? visibleTopLevel : entities;
    const effectRect = Rectangle.getBoundingRectangle(rectTargets.map((it) => it.collisionBox.getRectangle()));
    this.project.effects.addEffect(new RectangleNoteEffect(new ProgressNumber(0, 50), effectRect, Color.Green));

    toast.success(options.preserveOriginLocation ? "已按原位置粘贴" : "已粘贴到鼠标位置");
    return true;
  }

  /**
   * 剪切
   * 复制，然后删除选中的舞台对象
   */
  async cut() {
    await this.copy();
    this.project.stageManager.deleteSelectedStageObjects();
  }

  async readSystemClipboardAndPaste(targetWorldLocation?: Vector) {
    const mode = Settings.clipboardPasteMode;
    if (mode === "webview") {
      await this.pasteFromWebClipboard(targetWorldLocation);
    } else if (mode === "tauri") {
      await this.pasteFromTauriClipboard(targetWorldLocation);
    } else {
      if (isMac) {
        await this.pasteFromWebClipboard(targetWorldLocation);
      } else if (isWindows || isLinux) {
        await this.pasteFromTauriClipboard(targetWorldLocation);
      } else {
        await this.pasteFromTauriClipboard(targetWorldLocation);
      }
    }
  }

  private async pasteFromWebClipboard(targetWorldLocation?: Vector) {
    try {
      const pastedImage = await this.copyEngineImage.pasteImageFromWebClipboard(targetWorldLocation);
      if (pastedImage) return;

      try {
        const text = await navigator.clipboard.readText();
        if (text && text.length > 0) {
          await this.copyEngineText.copyEnginePastePlainText(text, targetWorldLocation);
        }
      } catch {
        toast.error("无法读取系统剪贴板");
      }
    } finally {
      setTimeout(() => {
        this.project.controller.pressingKeySet.clear();
      });
    }
  }

  private async pasteFromTauriClipboard(targetWorldLocation?: Vector) {
    let text = "";
    try {
      text = await readText();
    } catch (err) {
      if (err instanceof Error) toast.error(`Tauri文字粘贴板出错 ${err}`);
    }

    if (text && text.length > 0) {
      await this.copyEngineText.copyEnginePastePlainText(text, targetWorldLocation);
    } else {
      try {
        await this.copyEngineImage.pasteImageFromTauriClipboard(targetWorldLocation);
      } catch (err) {
        if (err instanceof Error) {
          toast.error(`Tauri模式粘贴图片失败，可尝试在设置中换用webview粘贴模式。报错信息：${err.message}`);
        } else if (typeof err === "string") {
          toast.error(`Tauri模式粘贴图片失败，可尝试在设置中换用webview粘贴模式。报错信息：${err}`);
        } else {
          toast.error(`Tauri模式粘贴图片失败，可尝试在设置中换用webview粘贴模式。报错信息：${err}, ${typeof err}`);
        }
      }
    }
  }
}

export function getRectangleFromSerializedEntities(serializedEntities: Serialized.Entity[]): Rectangle {
  const rectangles = [];
  for (const node of serializedEntities) {
    if (
      Serialized.isTextNode(node) ||
      Serialized.isSection(node) ||
      Serialized.isImageNode(node) ||
      Serialized.isUrlNode(node) ||
      Serialized.isPortalNode(node) ||
      Serialized.isSvgNode(node)
    ) {
      rectangles.push(new Rectangle(new Vector(...node.location), new Vector(...node.size)));
    }
    if (node.type === "core:connect_point") {
      rectangles.push(new Rectangle(new Vector(...node.location), new Vector(1, 1)));
    }
  }
  return Rectangle.getBoundingRectangle(rectangles);
}
