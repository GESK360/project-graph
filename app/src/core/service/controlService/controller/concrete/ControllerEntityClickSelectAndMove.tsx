import { ControllerClass } from "@/core/service/controlService/controller/ControllerClass";
import { ShakeDetector } from "@/core/service/controlService/controller/utils/ShakeDetector";
import { KeyBindsUI } from "@/core/service/controlService/shortcutKeysEngine/KeyBindsUI";
import { ConnectNodeSmartTools } from "@/core/service/dataManageService/connectNodeSmartTools";
import { RectangleNoteEffect } from "@/core/service/feedbackService/effectEngine/concrete/RectangleNoteEffect";
import { RectangleRenderEffect } from "@/core/service/feedbackService/effectEngine/concrete/RectangleRenderEffect";
import { Settings } from "@/core/service/Settings";
import { Association } from "@/core/stage/stageObject/abstract/Association";
import { ConnectableEntity } from "@/core/stage/stageObject/abstract/ConnectableEntity";
import { constrainTableDrag, dropTableNodes, HeaderTableNode } from "@/core/stage/stageObject/entity/HeaderTableNode";
import { Entity } from "@/core/stage/stageObject/abstract/StageEntity";
import { Edge } from "@/core/stage/stageObject/association/Edge";
import { ImageNode } from "@/core/stage/stageObject/entity/ImageNode";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { parseSingleEmacsKey, transformedKeys } from "@/utils/emacs";
import { isMac } from "@/utils/platform";
import { Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import { MindMapDrag, type MindMapDragMode } from "./MindMapDrag";

const mindMapDragKeyBinds = {
  preserve: "dragToConnectMindMap",
  align: "dragToConnectMindMapAligned",
} satisfies Record<MindMapDragMode, string>;

/**
 * 拖拽节点使其移动的控制器
 *
 */
export class ControllerEntityClickSelectAndMoveClass extends ControllerClass {
  protected get allowViewerModeInteraction(): boolean {
    return true;
  }

  private isMovingEntity = false;
  private tableOrigins?: Map<Entity, Vector>;
  private mindMapDrag: MindMapDrag | null = null;
  private mindMapCandidate: { node: ConnectableEntity; selected: ConnectableEntity[]; startWorld: Vector } | null =
    null;
  private beforeMovePositions: Map<Entity, Vector> | null = null;
  private currentViewLocation = Vector.getZero();
  private hasMovedEntity = false;

  public get isMindMapDragging(): boolean {
    return this.mindMapDrag !== null;
  }

  public get mindMapDragPreview() {
    const drag = this.mindMapDrag;
    if (!drag?.preview || Settings.viewerMode || Settings.mouseLeftMode !== "selectAndMove") return null;
    return { node: drag.node, ...drag.preview };
  }

  private isMindMapShortcutHeld(event: MouseEvent | KeyboardEvent, mode: MindMapDragMode) {
    const binding = KeyBindsUI.getUIKeyBind(mindMapDragKeyBinds[mode]);
    if (!binding?.isEnabled || !binding.key || binding.key.includes(" ")) return false;
    const key = parseSingleEmacsKey(binding.key);
    const pressedKeys = this.project.controller.pressingKeySet;
    return (
      key.control === event.ctrlKey &&
      key.alt === event.altKey &&
      key.shift === event.shiftKey &&
      key.meta === event.metaKey &&
      (pressedKeys.has(key.key) ||
        Object.entries(transformedKeys).some(([raw, normalized]) => normalized === key.key && pressedKeys.has(raw)))
    );
  }

  private isAltLayerMovingActive(event: MouseEvent | KeyboardEvent) {
    const isAltHeld = event.altKey || this.project.controller.pressingKeySet.has("alt");
    if (!isAltHeld) return false;
    const pinnedDrag = Settings.persistentDragToConnectMindMap || Settings.persistentDragToConnectMindMapAligned;
    if (pinnedDrag) return true;
    return !this.isMindMapShortcutHeld(event, "align") && !this.isMindMapShortcutHeld(event, "preserve");
  }

  private isMindMapKeyHeld(event: MouseEvent | KeyboardEvent, mode: MindMapDragMode) {
    const pinnedMode = Settings.persistentDragToConnectMindMapAligned
      ? "align"
      : Settings.persistentDragToConnectMindMap
        ? "preserve"
        : null;
    if (pinnedMode) {
      if (this.isAltLayerMovingActive(event)) return false;
      return pinnedMode === mode && !this.isMindMapShortcutHeld(event, pinnedMode);
    }
    return this.isMindMapShortcutHeld(event, mode);
  }

  private startMindMapDrag(event: MouseEvent | KeyboardEvent) {
    const candidate = this.mindMapCandidate;
    if (!candidate || Settings.viewerMode || Settings.mouseLeftMode !== "selectAndMove") return;
    const mode = this.isMindMapKeyHeld(event, "align") ? "align" : "preserve";
    if (!this.isMindMapKeyHeld(event, mode)) return;
    if (this.mindMapDrag?.node === candidate.node && this.mindMapDrag.mode === mode) return;

    const { stageManager } = this.project;
    if (this.beforeMovePositions) {
      // Normal movement can also move peers via collision handling and section resizing.
      this.project.sectionMoveDepth++;
      try {
        for (const [entity, location] of this.beforeMovePositions) {
          if (entity instanceof Section && entity.children.length > 0) continue;
          if (!entity.collisionBox.getRectangle().location.equals(location)) entity.moveTo(location);
        }
      } finally {
        this.project.sectionMoveDepth--;
      }
      stageManager.updateReferences();
    }

    this.beforeMovePositions = null;
    this.isMovingEntity = false;
    const drag = new MindMapDrag(this.project, candidate.node, candidate.startWorld, mode, candidate.selected);
    const selected = new Set(drag.roots);
    for (const object of stageManager.getStageObjects()) {
      object.isSelected = object instanceof ConnectableEntity && selected.has(object);
    }
    this.mindMapDrag = drag;
    if (this.currentViewLocation.distance(this.mouseDownViewLocation) > 5) {
      drag.update(this.project.renderer.transformView2World(this.currentViewLocation));
    }
  }

  public keydown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      this.mindMapDrag = null;
      this.mindMapCandidate = null;
      this.beforeMovePositions = null;
      this.hasMovedEntity = false;
      return;
    }
    if (this.mindMapDrag && !this.isMindMapKeyHeld(event, this.mindMapDrag.mode)) {
      this.mindMapDrag = null;
      this.isMovingEntity =
        !this.isAltLayerMovingActive(event) &&
        (Settings.persistentDragToConnectMindMap || Settings.persistentDragToConnectMindMapAligned);
      if (this.isMovingEntity) {
        this.lastMoveLocation = this.project.renderer.transformView2World(this.currentViewLocation);
      }
    }
    this.startMindMapDrag(event);
  };

  public keyup = (event: KeyboardEvent) => {
    if (this.mindMapDrag && !this.isMindMapKeyHeld(event, this.mindMapDrag.mode)) {
      this.mindMapDrag = null;
      this.isMovingEntity =
        !this.isAltLayerMovingActive(event) &&
        (Settings.persistentDragToConnectMindMap || Settings.persistentDragToConnectMindMapAligned);
    }
    this.startMindMapDrag(event);
  };

  private mouseDownViewLocation = Vector.getZero();
  private shakeDetector = new ShakeDetector();
  /** 按住 Shift 拖拽时锁定的移动轴，null 表示尚未确定 */
  private shiftAxisLock: "x" | "y" | null = null;
  /** 按住 Shift 拖拽时，相对于按下时世界坐标的累计位移，用于确定锁定轴 */
  private shiftAccumulatedDelta = Vector.getZero();

  public mousedown: (event: MouseEvent) => void = (event: MouseEvent) => {
    if (Settings.viewerMode) {
      this.isMovingEntity = false;
    }
    if (event.button !== 0) {
      return;
    }
    this.mindMapDrag = null;
    this.mindMapCandidate = null;
    this.tableOrigins = undefined;
    this.beforeMovePositions = null;
    this.hasMovedEntity = false;
    if (Settings.mouseLeftMode !== "selectAndMove") {
      return;
    }
    if (this.project.controller.camera.isPreGrabbingWhenSpace) {
      return;
    }
    this.mouseDownViewLocation = new Vector(event.clientX, event.clientY);
    this.currentViewLocation = this.mouseDownViewLocation;

    const pressWorldLocation = this.project.renderer.transformView2World(this.mouseDownViewLocation);
    this.lastMoveLocation = pressWorldLocation.clone();

    // 检查是否点击了缩放控制点，如果是，就不要触发移动事件
    if (this.project.controllerUtils.isClickedResizeRect(pressWorldLocation)) {
      return;
    }

    // 防止跳跃式移动（Alt 投射）时触发拖拽自动连接或改变选中内容
    if (this.isAltLayerMovingActive(event)) {
      return;
    }

    const clickedStageObject = this.project.controllerUtils.getClickedStageObject(pressWorldLocation);
    if (clickedStageObject instanceof HeaderTableNode) {
      const cell = clickedStageObject.cellAt(pressWorldLocation);
      if (!cell || cell.row || cell.column) return;
    }

    // 检查点击的物体是否在锁定的 section 内
    if (clickedStageObject && clickedStageObject instanceof Entity) {
      if (clickedStageObject instanceof Section) {
        const outermostLockedAncestor =
          this.project.sectionMethods.getOutermostLockedAncestorSection(clickedStageObject);
        if (outermostLockedAncestor) {
          this.project.stageManager.getStageObjects().forEach((obj) => {
            obj.isSelected = false;
          });
          outermostLockedAncestor.isSelected = true;
          this.isMovingEntity = !Settings.viewerMode;
          return;
        }
      } else {
        // 对于其他实体：如果有锁定的祖先section，转而选中并拖动最外层锁定section
        if (this.project.sectionMethods.isObjectBeLockedBySection(clickedStageObject)) {
          const outermostLockedSection =
            this.project.sectionMethods.getOutermostLockedAncestorSection(clickedStageObject);
          if (outermostLockedSection) {
            this.project.stageManager.getStageObjects().forEach((obj) => {
              obj.isSelected = false;
            });
            outermostLockedSection.isSelected = true;
            this.isMovingEntity = !Settings.viewerMode;
          }
          return;
        }
      }
    }

    const pinnedDrag = Settings.persistentDragToConnectMindMap || Settings.persistentDragToConnectMindMapAligned;
    const selectingWithModifier = pinnedDrag && (event.shiftKey || (isMac ? event.metaKey : event.ctrlKey));
    if (!Settings.viewerMode && !selectingWithModifier && !(clickedStageObject instanceof HeaderTableNode)) {
      const node =
        clickedStageObject instanceof ConnectableEntity && !(clickedStageObject instanceof Section)
          ? clickedStageObject
          : clickedStageObject instanceof Section || clickedStageObject === null
            ? (this.project.stageManager.findBranchDragNodeByLocation(pressWorldLocation) ?? clickedStageObject)
            : null;
      if (node && node.nearestLockedAncestorSection === null && !(node instanceof Section && node.locked)) {
        const selected = node.isSelected
          ? this.project.stageManager.getConnectableEntity().filter((entity) => entity.isSelected)
          : [node];
        this.mindMapCandidate = { node, selected, startWorld: pressWorldLocation };
        this.startMindMapDrag(event);
        if (this.mindMapDrag) return;
      }
    }

    // 防止跳跃式移动的时候改变选中内容
    if (this.project.controller.pressingKeySet.has("alt")) {
      return;
    }

    // 单击选中
    if (clickedStageObject !== null) {
      this.isMovingEntity = !Settings.viewerMode;
      this.shakeDetector.reset(); // 开始拖拽时重置摇晃检测器
      this.shiftAxisLock = null;
      this.shiftAccumulatedDelta = Vector.getZero();

      if (
        this.project.controller.pressingKeySet.has("shift") &&
        (isMac
          ? this.project.controller.pressingKeySet.has("meta")
          : this.project.controller.pressingKeySet.has("control"))
      ) {
        // ctrl + shift 同时按下
        clickedStageObject.isSelected = !clickedStageObject.isSelected;
      } else if (this.project.controller.pressingKeySet.has("shift")) {
        // shift 按下，只选中节点
        clickedStageObject.isSelected = true;
        // 没有实体被选中则return
        if (this.project.stageManager.getSelectedEntities().length === 0) return;
        const rectangles = this.project.stageManager
          .getSelectedEntities()
          .map((entity) => entity.collisionBox.getRectangle());
        const boundingRectangle = Rectangle.getBoundingRectangle(rectangles);
        this.project.effects.addEffect(RectangleRenderEffect.fromShiftClickSelect(boundingRectangle));
        this.project.effects.addEffect(RectangleNoteEffect.fromShiftClickSelect(this.project, boundingRectangle));
        for (const entity of this.project.stageManager.getStageObjects()) {
          if (
            !this.project.stageManager.isHiddenByBranchCollapse(entity) &&
            !(entity instanceof ImageNode && entity.isBackground) &&
            !(
              entity instanceof Entity &&
              (entity.isHiddenBySectionCollapse || this.project.sectionMethods.isEntityCoveredByBigTitleSection(entity))
            ) &&
            !(
              entity instanceof Association &&
              ((entity instanceof Edge && entity.isHiddenBySectionCollapse) ||
                this.project.sectionMethods.isAssociationCoveredByBigTitleSection(entity))
            ) &&
            entity.collisionBox.isIntersectsWithRectangle(boundingRectangle)
          ) {
            entity.isSelected = true;
          }
        }
        this.project.controllerUtils.selectedEntityNormalizing();
      } else if (
        isMac
          ? this.project.controller.pressingKeySet.has("meta")
          : this.project.controller.pressingKeySet.has("control")
      ) {
        // ctrl 按下，只选中节点，不能模仿windows文件管理器设置成反选，否则会和直接移动节点子树冲突
        clickedStageObject.isSelected = true;
      } else {
        // 直接点击
        if (!clickedStageObject.isSelected) {
          // 清空所有其他节点的选中状态
          this.project.stageManager.getStageObjects().forEach((stageObject) => {
            if (stageObject === clickedStageObject) {
              return;
            }
            stageObject.isSelected = false;
          });
        }

        // 选中点击节点的状态
        clickedStageObject.isSelected = true;
      }
    } else {
      // 未点击到节点
    }
  };

  public mousemove: (event: MouseEvent) => void = (event: MouseEvent) => {
    this.currentViewLocation = new Vector(event.clientX, event.clientY);
    if (Settings.viewerMode) {
      this.isMovingEntity = false;
      this.mindMapDrag = null;
      this.mindMapCandidate = null;
      this.beforeMovePositions = null;
      return;
    }
    this.startMindMapDrag(event);
    if (this.mindMapDrag) {
      if (Settings.mouseLeftMode !== "selectAndMove" || !this.isMindMapKeyHeld(event, this.mindMapDrag.mode)) {
        this.mindMapDrag = null;
        if (Settings.mouseLeftMode !== "selectAndMove") return;
        this.isMovingEntity =
          !this.isAltLayerMovingActive(event) &&
          (Settings.persistentDragToConnectMindMap || Settings.persistentDragToConnectMindMapAligned);
        if (this.isMovingEntity) {
          this.lastMoveLocation = this.project.renderer.transformView2World(this.currentViewLocation);
        }
      } else {
        const view = this.currentViewLocation;
        if (this.mindMapDrag.preview || view.distance(this.mouseDownViewLocation) > 5) {
          this.mindMapDrag.update(this.project.renderer.transformView2World(view));
        }
        return;
      }
    }
    if (
      this.project.controller.rectangleSelect.isUsing ||
      this.project.controller.cutting.isUsing ||
      event.altKey ||
      this.project.controller.pressingKeySet.has("alt")
    ) {
      return;
    }
    if (Settings.mouseLeftMode !== "selectAndMove") {
      return;
    }
    if (!this.isMovingEntity) {
      return;
    }
    const worldLocation = this.project.renderer.transformView2World(new Vector(event.clientX, event.clientY));
    let diffLocation = worldLocation.subtract(this.lastMoveLocation);

    {
      // 按住 Shift 键：锁定水平或垂直方向移动
      const isShiftPressed = this.project.controller.pressingKeySet.has("shift");
      if (isShiftPressed) {
        // 累计位移用于确定锁定轴（避免刚按下时微小抖动误判方向）
        this.shiftAccumulatedDelta = this.shiftAccumulatedDelta.add(diffLocation);
        if (this.shiftAxisLock === null) {
          const absX = Math.abs(this.shiftAccumulatedDelta.x);
          const absY = Math.abs(this.shiftAccumulatedDelta.y);
          // 累计位移超过 3 像素时才确定轴方向
          if (absX > 3 || absY > 3) {
            this.shiftAxisLock = absX >= absY ? "x" : "y";
          }
        }
        // 锁定后，将垂直于锁定轴的分量清零
        if (this.shiftAxisLock === "x") {
          diffLocation = new Vector(diffLocation.x, 0);
        } else if (this.shiftAxisLock === "y") {
          diffLocation = new Vector(0, diffLocation.y);
        }
      } else {
        // Shift 松开时重置锁定状态
        this.shiftAxisLock = null;
        this.shiftAccumulatedDelta = Vector.getZero();
      }
    }

    if (this.project.stageManager.isHaveEntitySelected()) {
      if (!this.tableOrigins && this.project.stageManager.getHeaderTables?.().length) {
        this.tableOrigins = new Map(
          this.project.stageManager
            .getSelectedEntities()
            .map((entity) => [entity, entity.collisionBox.getRectangle().location.clone()]),
        );
      }
      if (!diffLocation.isZero()) this.hasMovedEntity = true;
      if (this.mindMapCandidate && !this.beforeMovePositions && !diffLocation.isZero()) {
        this.beforeMovePositions = new Map(
          this.project.stageManager
            .getEntities()
            .map((entity) => [entity, entity.collisionBox.getRectangle().location.clone()]),
        );
      }
      // 移动节点
      this.isMovingEntity = true;
      // 暂不监听alt键。因为windows下切换窗口时，alt键释放监听不到
      const isControlPressed = isMac
        ? this.project.controller.pressingKeySet.has("meta")
        : this.project.controller.pressingKeySet.has("control");

      // 根据模式选择移动方式
      if (Settings.reverseTreeMoveMode) {
        // 反转模式：默认树形移动，按住Ctrl键单一移动
        if (isControlPressed) {
          this.project.entityMoveManager.moveSelectedEntities(diffLocation);
        } else {
          this.project.entityMoveManager.moveEntitiesWithChildren(diffLocation);
        }
      } else {
        // 正常模式：默认单一移动，按住Ctrl键树形移动
        if (isControlPressed) {
          this.project.entityMoveManager.moveEntitiesWithChildren(diffLocation);
        } else {
          this.project.entityMoveManager.moveSelectedEntities(diffLocation);
        }
      }

      if (this.tableOrigins)
        constrainTableDrag(this.project, this.project.stageManager.getSelectedEntities(), this.tableOrigins);
      // 预瞄反馈
      if (Settings.enableDragAutoAlign) {
        this.project.autoAlign.preAlignAllSelected();
      }

      // 检测摇晃动作 - 只在开启设置且选中单个节点时检测
      if (Settings.enableDragNodeShakeDetachFromEdge && !this.shakeDetector.hasTriggered()) {
        const selectedEntities = this.project.stageManager.getSelectedEntities();
        if (selectedEntities.length === 1) {
          // 使用窗口坐标（屏幕像素）进行摇晃检测，与世界坐标缩放无关
          const viewLocation = new Vector(event.clientX, event.clientY);
          const isShaking = this.shakeDetector.addSample(viewLocation, Date.now());
          if (isShaking) {
            // 检测到摇晃，触发节点脱离（不向上平移）
            ConnectNodeSmartTools.removeNodeFromTree(this.project, false);
          }
        }
      }

      this.lastMoveLocation = worldLocation.clone();
    }
  };

  public mouseup: (event: MouseEvent) => void = (event: MouseEvent) => {
    if (event.button === 0) {
      this.mindMapCandidate = null;
      this.beforeMovePositions = null;
    }
    if (event.button === 0 && this.mindMapDrag) {
      const drag = this.mindMapDrag;
      this.mindMapDrag = null;
      const view = new Vector(event.clientX, event.clientY);
      if (
        !Settings.viewerMode &&
        Settings.mouseLeftMode === "selectAndMove" &&
        this.isMindMapKeyHeld(event, drag.mode) &&
        view.distance(this.mouseDownViewLocation) > 5
      ) {
        const world = this.project.renderer.transformView2World(view);
        drag.drop(world);
      }
      this.isMovingEntity = false;
      this.hasMovedEntity = false;
      return;
    }
    if (Settings.viewerMode) {
      this.isMovingEntity = false;
      this.shakeDetector.reset();
      this.shiftAxisLock = null;
      this.shiftAccumulatedDelta = Vector.getZero();
      return;
    }
    if (event.button !== 0) {
      return;
    }
    if (Settings.mouseLeftMode !== "selectAndMove") {
      return;
    }

    const mouseUpViewLocation = new Vector(event.clientX, event.clientY);
    const diffLocation = mouseUpViewLocation.subtract(this.mouseDownViewLocation);
    if (diffLocation.magnitude() > 5) {
      // 判定为有效吸附的拖拽操作
      if (this.isMovingEntity && this.hasMovedEntity) {
        // 这个时候可以触发对齐吸附事件
        if (Settings.enableDragAutoAlign) {
          this.project.autoAlign.alignAllSelected();
        }
        if (Settings.enableDragAlignToGrid) {
          this.project.autoAlign.alignAllSelectedToGrid();
        }

        let withinTableCell = false;
        if (
          this.tableOrigins &&
          !Settings.persistentDragToConnectMindMap &&
          !Settings.persistentDragToConnectMindMapAligned
        ) {
          withinTableCell = constrainTableDrag(
            this.project,
            this.project.stageManager.getSelectedEntities(),
            this.tableOrigins,
          );
        } else
          dropTableNodes(
            this.project,
            this.project.renderer.transformView2World(mouseUpViewLocation),
            this.project.stageManager.getSelectedEntities(),
            this.tableOrigins,
          );
        this.project.historyManager.recordStep("", { withinTableCell });
      }
    }

    this.isMovingEntity = false;
    this.hasMovedEntity = false;
    this.shakeDetector.reset();
    this.shiftAxisLock = null;
    this.shiftAccumulatedDelta = Vector.getZero();
  };

  public mouseMoveOutWindowForcedShutdown(_outsideLocation: Vector): void {
    super.mouseMoveOutWindowForcedShutdown(_outsideLocation);
    this.isMovingEntity = false;
    this.hasMovedEntity = false;
    this.mindMapDrag = null;
    this.mindMapCandidate = null;
    this.beforeMovePositions = null;
  }
}
