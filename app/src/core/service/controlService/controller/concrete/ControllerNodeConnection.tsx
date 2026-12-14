import { Project } from "@/core/Project";
import { ControllerClass } from "@/core/service/controlService/controller/ControllerClass";
import { MouseLocation } from "@/core/service/controlService/MouseLocation";
import { LineEffect } from "@/core/service/feedbackService/effectEngine/concrete/LineEffect";
import { RectangleNoteEffect } from "@/core/service/feedbackService/effectEngine/concrete/RectangleNoteEffect";
import { SparkBurstEffect } from "@/core/service/feedbackService/effectEngine/concrete/SparkBurstEffect";
import { SoundService } from "@/core/service/feedbackService/SoundService";
import { Settings } from "@/core/service/Settings";
import { ConnectableEntity } from "@/core/stage/stageObject/abstract/ConnectableEntity";
import { LineEdge } from "@/core/stage/stageObject/association/LineEdge";
import { ConnectPoint } from "@/core/stage/stageObject/entity/ConnectPoint";
import { ImageNode } from "@/core/stage/stageObject/entity/ImageNode";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { HeaderTableNode } from "@/core/stage/stageObject/entity/HeaderTableNode";
import { CursorNameEnum } from "@/types/cursors";
import { Direction } from "@/types/directions";
import { isMac } from "@/utils/platform";
import { ProgressNumber, Vector } from "@graphif/data-structures";
import { Line } from "@graphif/shapes";
import {
  alignMindMapSubtreeEdges,
  collectTreeCenters,
  getMindMapSide,
  isPersistentMindMapDragEnabled,
  mindMapPorts,
  reflowMindMapTree,
  reflowMindMapTreesForEntities,
} from "./MindMapDrag";

/**
 * 连线控制器
 * 目前的连接方式：
 * 拖连（可多重）、
 * 左右键点连：右键有点问题
 * 折连、
 * 拖拽再生连（可多重）、
 */
export class ControllerNodeConnectionClass extends ControllerClass {
  private _isControlKeyDown = false;
  private _controlKeyEventRegistered = false;

  private onControlKeyDown = (event: KeyboardEvent) => {
    if (isMac && event.key === "Control" && !this._isControlKeyDown && Settings.macEnableControlToCut) {
      this._isControlKeyDown = true;
      // 模拟鼠标按下事件
      const fakeMouseEvent = new MouseEvent("mousedown", {
        button: 2,
        clientX: MouseLocation.vector().x,
        clientY: MouseLocation.vector().y,
      });
      this.mousedown(fakeMouseEvent);
      this.project.controller.isMouseDown[2] = true;
    }
  };

  private onControlKeyUp = (event: KeyboardEvent) => {
    if (isMac && event.key === "Control" && this._isControlKeyDown && Settings.macEnableControlToCut) {
      this._isControlKeyDown = false;
      // 模拟鼠标松开事件
      const fakeMouseEvent = new MouseEvent("mouseup", {
        button: 2,
        clientX: MouseLocation.vector().x,
        clientY: MouseLocation.vector().y,
      });
      this.mouseup(fakeMouseEvent);
      this.project.controller.isMouseDown[2] = false;
    }
  };

  private registerControlKeyEvents() {
    if (!this._controlKeyEventRegistered) {
      window.addEventListener("keydown", this.onControlKeyDown);
      window.addEventListener("keyup", this.onControlKeyUp);
      this._controlKeyEventRegistered = true;
    }
  }

  private unregisterControlKeyEvents() {
    if (this._controlKeyEventRegistered) {
      window.removeEventListener("keydown", this.onControlKeyDown);
      window.removeEventListener("keyup", this.onControlKeyUp);
      this._controlKeyEventRegistered = false;
    }
  }
  /**
   * 仅限在当前文件中使用的记录
   * 右键点击的位置，仅用于连接检测按下位置和抬起位置是否重叠
   */
  private _lastRightMousePressLocation: Vector = new Vector(0, 0);

  private _isUsing: boolean = false;
  private selectedDragTargets: ConnectableEntity[] = [];
  public get isUsing(): boolean {
    return this._isUsing;
  }

  constructor(protected readonly project: Project) {
    super(project);
    this.registerControlKeyEvents();
  }

  dispose() {
    super.dispose();
    this.unregisterControlKeyEvents();
  }
  /**
   * 用于多重连接
   */
  public connectFromEntities: ConnectableEntity[] = [];
  public connectToEntity: ConnectableEntity | null = null;

  private mouseLocations: Vector[] = [];
  public getMouseLocationsPoints(): Vector[] {
    return this.mouseLocations;
  }

  /**
   * 拖拽时左键生成质点
   * @param pressWorldLocation
   */
  public createConnectPointWhenConnect() {
    const pressWorldLocation = this.project.renderer.transformView2World(MouseLocation.vector().clone());
    // 如果是左键，则检查是否在连接的过程中按下
    if (!this.isConnecting()) {
      return;
    }
    if (this.project.stageManager.findConnectableEntityByLocation(pressWorldLocation) !== null) {
      return;
    }
    // 是否是在Section内部双击
    const sections = this.project.sectionMethods.getSectionsByInnerLocation(pressWorldLocation);

    const pointUUID = this.project.nodeAdder.addConnectPoint(pressWorldLocation, sections);
    const connectPoint = this.project.stageManager.getConnectableEntityByUUID(pointUUID) as ConnectPoint;

    // 连向新质点
    for (const fromEntity of this.connectFromEntities) {
      this.project.stageManager.connectEntity(fromEntity, connectPoint);
      this.addConnectEffect(fromEntity, connectPoint);
    }
    this.connectFromEntities = [connectPoint];

    // 选中这个质点
    this.project.stageManager.clearSelectAll();
    this.selectedDragTargets = [];
    // connectPoint.isSelected = true;
  }

  public mousedown: (event: MouseEvent) => void = (event) => {
    if (!(event.button === 2 || event.button === 0)) {
      return;
    }
    if (event.button === 0 && Settings.mouseLeftMode === "connectAndCut") {
      // 把鼠标左键切换为连线模式的情况
      this.onMouseDown(event);
    } else if (event.button === 0 && Settings.mouseLeftMode !== "connectAndCut") {
      // 右键拖拽连线的时候点击左键
      this.createConnectPointWhenConnect();
    } else if (event.button === 2) {
      // if (Stage.mouseRightDragBackground === "moveCamera") {
      //   return;
      // }
      // 正常右键按下
      this.onMouseDown(event);
    }
  };

  // 记录拖拽起始点在图片上的精确位置
  private _startImageLocation: Map<string, Vector> = new Map();
  // 记录拖拽结束点在图片上的精确位置
  private _endImageLocation: Vector | null = null;
  private _hoverImageLocation: Vector | null = null;

  private _previewSourceDirection: Direction | null = null;
  private _previewTargetDirection: Direction | null = null;

  /**
   * 获取当前悬停的图片节点（用于绘制十字定位标记）
   */
  public getHoverImageNode(): ImageNode | null {
    if (this.connectToEntity instanceof ImageNode) {
      return this.connectToEntity;
    }
    return null;
  }

  /**
   * 获取当前悬停图片上的精确位置（相对坐标 0-1）
   */
  public getHoverImageLocation(): Vector | null {
    return this._hoverImageLocation;
  }

  private onMouseDown(event: MouseEvent) {
    const pressWorldLocation = this.project.renderer.transformView2World(new Vector(event.clientX, event.clientY));

    this._lastRightMousePressLocation = pressWorldLocation.clone();

    // 清空之前的轨迹记录
    this.mouseLocations = [pressWorldLocation.clone()];

    const clickedConnectableEntity: ConnectableEntity | null =
      this.project.stageManager.findConnectableEntityByLocation(pressWorldLocation);
    if (clickedConnectableEntity === null) {
      return;
    }

    // 检查点击的实体是否是可见的有效目标（非背景图片/非隐藏）
    if (!this.isConnectableTargetVisible(clickedConnectableEntity)) {
      return;
    }

    // 记录起始点在图片或引用块上的精确位置
    if (
      clickedConnectableEntity instanceof ImageNode ||
      clickedConnectableEntity.constructor.name === "ReferenceBlockNode"
    ) {
      const rect = clickedConnectableEntity.collisionBox.getRectangle();
      // 计算鼠标在内部的相对位置 (0-1之间)
      const relativeX = (pressWorldLocation.x - rect.location.x) / rect.size.x;
      const relativeY = (pressWorldLocation.y - rect.location.y) / rect.size.y;
      this._startImageLocation.set(clickedConnectableEntity.uuid, new Vector(relativeX, relativeY));
    } else {
      this._startImageLocation.clear();
    }

    // 右键点击了某个节点
    this.connectFromEntities = [];
    for (const node of this.project.stageManager.getConnectableEntity()) {
      if (node.isSelected && this.isConnectableTargetVisible(node)) {
        this.connectFromEntities.push(node);
      }
    }
    /**
     * 有两种情况：
     * 1. 从框选的节点开始右键拖拽连线，此时需要触发多重连接
     * 2. 从未选中的节点开始拖拽，只在拖到选中节点时批量连接目标
     * ┌───┐┌───┐       ┌───┐┌───┐
     * │┌─┐││┌─┐│ ┌─┐   │┌─┐││┌─┐│ ┌─┐
     * │└─┘││└─┘│ └─┘   │└─┘││└─┘│ └┬┘
     * └─┬─┘└───┘       └───┘└───┘  │
     *   │                          │
     *   │                          │
     *   └──►┌─┐              ┌─┐◄──┘
     *       └─┘              └─┘
     * 右边的方法还是有用的，减少了一步提前框选的操作。
     */
    if (this.connectFromEntities.includes(clickedConnectableEntity)) {
      this.selectedDragTargets = [];
      // 多重连接
      for (const node of this.connectFromEntities) {
        // 特效
        this.project.effects.addEffect(
          new RectangleNoteEffect(
            new ProgressNumber(0, 15),
            node.collisionBox.getRectangle().clone(),
            this.project.stageStyleManager.currentStyle.effects.successShadow.clone(),
          ),
        );
      }
    } else {
      this.selectedDragTargets = this.connectFromEntities;
      this.connectFromEntities = [clickedConnectableEntity];
      // 特效
      this.project.effects.addEffect(
        new RectangleNoteEffect(
          new ProgressNumber(0, 15),
          clickedConnectableEntity.collisionBox.getRectangle().clone(),
          this.project.stageStyleManager.currentStyle.effects.successShadow.clone(),
        ),
      );
    }
    // 播放音效
    SoundService.play.connectLineStart();
    this._isUsing = true;
    this.project.controller.setCursorName(CursorNameEnum.Crosshair);
    this.updatePreviewDirections();
  }

  /**
   * 在mousemove的过程中，是否鼠标悬浮在了目标节点上
   */
  private isMouseHoverOnTarget = false;

  public mousemove: (event: MouseEvent) => void = (event) => {
    if (this.project.controller.rectangleSelect.isUsing || this.project.controller.cutting.isUsing) {
      return;
    }
    if (!this._isUsing) {
      return;
    }
    if (this.project.controller.isMouseDown[0] && Settings.mouseLeftMode === "connectAndCut") {
      this.mouseMove(event);
    }
    if (this.project.controller.isMouseDown[2]) {
      this.mouseMove(event);
    }
  };

  private mouseMove(event: MouseEvent) {
    const worldLocation = this.project.renderer.transformView2World(new Vector(event.clientX, event.clientY));
    let shouldUpdatePreview = false;
    // 添加轨迹
    if (
      this.mouseLocations.length === 0 ||
      this.mouseLocations[this.mouseLocations.length - 1].distance(worldLocation) > 5
    ) {
      this.mouseLocations.push(worldLocation.clone());
      shouldUpdatePreview = true;
    }
    // 连接线：复用层级与可见性一致的命中查找，跳过折叠/隐藏/大标题覆盖实体及祖先 Section
    const prevTarget = this.connectToEntity;
    const targetEntity = this.findConnectTargetEntity(worldLocation);
    if (targetEntity) {
      // 找到了连接的节点，吸附上去
      this.connectToEntity = targetEntity;
      this._hoverImageLocation = null;
      if (targetEntity instanceof ImageNode || targetEntity.constructor.name === "ReferenceBlockNode") {
        const rect = targetEntity.collisionBox.getRectangle();
        const relativeX = (worldLocation.x - rect.location.x) / rect.size.x;
        const relativeY = (worldLocation.y - rect.location.y) / rect.size.y;
        this._hoverImageLocation = new Vector(relativeX, relativeY);
      }
      if (!this.isMouseHoverOnTarget) {
        SoundService.play.connectFindTarget();
      }
      this.isMouseHoverOnTarget = true;
    } else {
      this.connectToEntity = null;
      this.isMouseHoverOnTarget = false;
      this._hoverImageLocation = null;
    }
    if (prevTarget !== this.connectToEntity) {
      shouldUpdatePreview = true;
    }
    if (shouldUpdatePreview) {
      this.updatePreviewDirections();
    }
    // 由于连接线要被渲染器绘制，所以需要更新总控制里的lastMoveLocation
    this.project.controller.lastMoveLocation = worldLocation.clone();
  }

  public mouseup: (event: MouseEvent) => void = (event) => {
    if (!(event.button === 2 || event.button === 0)) {
      return;
    }
    if (!this.isConnecting()) {
      return;
    }
    if (event.button === 0 && Settings.mouseLeftMode === "connectAndCut") {
      this.mouseUp(event);
    } else if (event.button === 2) {
      this.mouseUp(event);
    }
  };

  public mouseMoveOutWindowForcedShutdown(_outsideLocation: Vector) {
    super.mouseMoveOutWindowForcedShutdown(_outsideLocation);
    if (this._isUsing) {
      this.clear();
      this.project.controller.setCursorName(CursorNameEnum.Default);
    }
  }

  private isEntityInsideSection(entity: ConnectableEntity, section: Section): boolean {
    for (let current = entity.parentSection; current; current = current.parentSection) {
      if (current === section) return true;
    }
    return false;
  }

  private isAncestorSectionOfSources(entity: ConnectableEntity): boolean {
    return (
      entity instanceof Section &&
      this.connectFromEntities.length > 0 &&
      this.connectFromEntities.every((from) => this.isEntityInsideSection(from, entity))
    );
  }

  private isConnectableTargetVisible(entity: ConnectableEntity): boolean {
    if (entity instanceof HeaderTableNode) return false;
    if (entity instanceof ImageNode && entity.isBackground) {
      return false;
    }
    if (entity.isHiddenBySectionCollapse) {
      return false;
    }
    if (this.project.stageManager.isHiddenByBranchCollapse?.(entity)) {
      return false;
    }
    if (this.project.sectionMethods?.isEntityCoveredByBigTitleSection?.(entity)) {
      return false;
    }
    return true;
  }

  private findConnectTargetEntity(worldLocation: Vector): ConnectableEntity | null {
    const target = this.project.stageManager.findConnectableEntityByLocation(worldLocation, (entity) =>
      this.isAncestorSectionOfSources(entity),
    );
    if (!target || !this.isConnectableTargetVisible(target) || this.isAncestorSectionOfSources(target)) {
      return null;
    }
    return target;
  }

  private mouseUp(event: MouseEvent) {
    const releaseWorldLocation = this.project.renderer.transformView2World(new Vector(event.clientX, event.clientY));
    const releaseTargetEntity = this.findConnectTargetEntity(releaseWorldLocation);

    // 记录结束点在图片或引用块上的精确位置
    this._endImageLocation = null;
    if (
      releaseTargetEntity &&
      (releaseTargetEntity instanceof ImageNode || releaseTargetEntity.constructor.name === "ReferenceBlockNode")
    ) {
      const rect = releaseTargetEntity.collisionBox.getRectangle();
      // 计算鼠标在内部的相对位置 (0-1之间)
      const relativeX = (releaseWorldLocation.x - rect.location.x) / rect.size.x;
      const relativeY = (releaseWorldLocation.y - rect.location.y) / rect.size.y;
      this._endImageLocation = new Vector(relativeX, relativeY);
    }

    // 根据轨迹判断方向
    let sourceDirection: Direction | null = null;
    let targetDirection: Direction | null = null;

    // 如果开启了根据鼠标轨迹自动调整端点位置的功能，则获取方向信息
    if (Settings.autoAdjustLineEndpointsByMouseTrack) {
      this.mouseLocations.push(releaseWorldLocation);
      [sourceDirection, targetDirection] = this.getConnectDirectionByMouseTrack(releaseTargetEntity);
    }

    // 结束连线
    if (releaseTargetEntity !== null) {
      if (releaseWorldLocation.distance(this._lastRightMousePressLocation) < 5) {
        if (!releaseTargetEntity.isSelected) {
          this.clickMultiConnect(releaseWorldLocation);
        }
      } else {
        const targets = this.selectedDragTargets.filter((entity) => entity.isSelected);
        if (targets.length > 1 && targets.includes(releaseTargetEntity)) {
          this.dragConnectToSelectedEntities(targets, sourceDirection, targetDirection);
        } else {
          this.dragMultiConnect(releaseTargetEntity, sourceDirection, targetDirection);
        }
      }
    } else {
      // 鼠标在空白位置抬起
      // 额外复制一个数组，因为回调函数执行前，这个数组已经被清空了
      const newConnectFromEntities = this.connectFromEntities;
      const isSingleImageOrReferenceSource =
        newConnectFromEntities.length === 1 &&
        (newConnectFromEntities[0] instanceof ImageNode ||
          newConnectFromEntities[0].constructor.name === "ReferenceBlockNode");
      const sourceImageLocation = isSingleImageOrReferenceSource
        ? this._startImageLocation.get(newConnectFromEntities[0].uuid)?.clone()
        : undefined;
      const alignedParent =
        newConnectFromEntities.length === 1 &&
        isPersistentMindMapDragEnabled() &&
        Settings.defaultEdgeLineType !== "dashed"
          ? newConnectFromEntities[0]
          : null;
      const alignedPorts = alignedParent
        ? mindMapPorts[
            getMindMapSide(
              sourceDirection === null
                ? releaseWorldLocation.subtract(alignedParent.collisionBox.getRectangle().center)
                : this.directionToRate(sourceDirection).subtract(Vector.same(0.5)),
            )
          ]
        : null;
      const ancestorSections: Section[] = [];
      if (alignedParent) {
        for (let sec = alignedParent.parentSection; sec; sec = sec.parentSection) {
          ancestorSections.push(sec);
        }
      }
      const prevSectionCenters =
        ancestorSections.length > 0 ? collectTreeCenters(this.project, ancestorSections) : undefined;

      this.project.controllerUtils.addTextNodeByLocation(releaseWorldLocation, true).then((uuid) => {
        const createdNode = this.project.stageManager.getTextNodeByUUID(uuid);
        if (!createdNode) return;

        // 拖拽模式下从框内靠近边缘的节点向外拉出子节点时，若落点刚越过父框边缘，保持归属父框以便统一齐整
        const parentSection = alignedParent?.parentSection ?? null;
        if (
          alignedParent &&
          parentSection &&
          !createdNode.parentSection &&
          !parentSection.locked &&
          parentSection.nearestLockedAncestorSection === null &&
          !parentSection.isCollapsed &&
          !(this.project.sectionMethods?.isSectionBigTitleActive?.(parentSection) ?? false)
        ) {
          const margin = 150 / Math.max(0.1, this.project.camera?.currentScale ?? 1);
          const expandedRect = parentSection.collisionBox.getRectangle().expandFromCenter(margin);
          if (expandedRect.isPointIn(releaseWorldLocation)) {
            this.project.sectionInOutManager?.goInSection?.([createdNode], parentSection);
          }
        }

        if (newConnectFromEntities.length === 1) {
          const source = newConnectFromEntities[0];
          this.project.stageManager.tableFor?.(source)?.inheritCell(source, createdNode);
        }
        const sourceRectangleRate =
          alignedPorts?.source ??
          (Settings.autoAdjustLineEndpointsWhenRightDragToBlank
            ? (sourceImageLocation ?? this.directionToRate(sourceDirection))
            : Vector.same(0.5));
        const targetRectangleRate =
          alignedPorts?.target ??
          (Settings.autoAdjustLineEndpointsWhenRightDragToBlank && !isSingleImageOrReferenceSource
            ? this.directionToRate(sourceDirection !== null ? this.getOppositeDirection(sourceDirection) : null)
            : Vector.same(0.5));
        const sourceRate: [number, number] = [sourceRectangleRate.x, sourceRectangleRate.y];
        const targetRate: [number, number] = [targetRectangleRate.x, targetRectangleRate.y];

        if (alignedParent) {
          this.project.nodeConnector.connectConnectableEntity(alignedParent, createdNode, "", targetRate, sourceRate);
          reflowMindMapTree(this.project, createdNode);
          if (ancestorSections.length > 0) {
            reflowMindMapTreesForEntities(this.project, ancestorSections, prevSectionCenters);
          }
          this.project.historyManager.recordStep();
        } else {
          this.project.stageManager.connectMultipleEntities(
            newConnectFromEntities,
            createdNode,
            false,
            sourceRate,
            targetRate,
          );
        }
        this.project.controllerUtils.textNodeInEditModeByUUID(uuid);
        for (const fromEntity of newConnectFromEntities) {
          this.addConnectEffect(fromEntity, createdNode, sourceRectangleRate, targetRectangleRate);
        }
      });
    }
    this.clear();
    this.project.controller.setCursorName(CursorNameEnum.Default);
  }

  /**
   * // 判断轨迹
   * // 根据点状数组生成折线段
   * @returns
   */
  private getConnectDirectionByMouseTrack(
    targetEntity: ConnectableEntity | null = this.connectToEntity,
  ): [Direction | null, Direction | null] {
    if (this.mouseLocations.length < 2) {
      return [null, null];
    }
    const lines = [];
    for (let i = 0; i < this.mouseLocations.length - 1; i++) {
      const start = this.mouseLocations[i];
      const end = this.mouseLocations[i + 1];
      lines.push(new Line(start, end));
    }
    const fromRects = this.connectFromEntities.map((fromEntity) =>
      fromEntity.collisionBox.getRectangle().expandFromCenter(fromEntity instanceof Section ? 15 : 0),
    );
    const toRect = targetEntity
      ? targetEntity.collisionBox.getRectangle().expandFromCenter(targetEntity instanceof Section ? 15 : 0)
      : null;
    // 根据折线段，判断，从选中的实体到目标实体经过的折线段与其交点位置
    let sourceDirection: Direction | null = null;
    let targetDirection: Direction | null = null;

    for (const line of lines) {
      // 寻找源头端点位置
      for (const fromRect of fromRects) {
        // 起点在矩形内、且线段与矩形边界有交点（即从内部穿出）
        if (fromRect.isPointIn(line.start) && fromRect.isCollideWithLine(line)) {
          // 找到了出去的一小段线段
          const intersectionPoint = fromRect.getLineIntersectionPoint(line);
          // 找到交点，判断交点在哪个方位上
          if (intersectionPoint.y === fromRect.top) {
            // 从顶部发出
            sourceDirection = Direction.Up;
          } else if (intersectionPoint.y === fromRect.bottom) {
            // 从底部发出
            sourceDirection = Direction.Down;
          } else if (intersectionPoint.x === fromRect.left) {
            // 从左侧发出
            sourceDirection = Direction.Left;
          } else if (intersectionPoint.x === fromRect.right) {
            // 从右侧发出
            sourceDirection = Direction.Right;
          }
          // 触发火花特效 - 从源节点划出
          if (sourceDirection !== null && !this._hasSourceSparkTriggered) {
            this._hasSourceSparkTriggered = true;
            this.project.effects.addEffect(
              new SparkBurstEffect(
                new ProgressNumber(0, 40),
                intersectionPoint.clone(),
                sourceDirection,
                this.project.stageStyleManager.currentStyle.StageObjectBorder.clone(),
              ),
            );
          }
        }
      }
      // 寻找目标端点位置
      if (toRect) {
        // 起点不在矩形内、且线段与矩形边界有交点（即从外部穿入，包括终点刚好在边框上的情况）
        if (!toRect.isPointIn(line.start) && toRect.isCollideWithLine(line)) {
          // 找到了入来的一小段线段
          const intersectionPoint = toRect.getLineIntersectionPoint(line);
          // 找到交点，判断交点在哪个方位上
          if (intersectionPoint.y === toRect.top) {
            // 到达顶部
            targetDirection = Direction.Up;
          } else if (intersectionPoint.y === toRect.bottom) {
            // 到达底部
            targetDirection = Direction.Down;
          } else if (intersectionPoint.x === toRect.left) {
            // 到达左侧
            targetDirection = Direction.Left;
          } else if (intersectionPoint.x === toRect.right) {
            // 到达右侧
            targetDirection = Direction.Right;
          }
          // 触发火花特效 - 划入目标节点
          if (targetDirection !== null && !this._hasTargetSparkTriggered) {
            this._hasTargetSparkTriggered = true;
            // 划入时的方向与划出时相反
            const sparkDirection = this.getOppositeDirection(targetDirection);
            this.project.effects.addEffect(
              new SparkBurstEffect(
                new ProgressNumber(0, 40),
                intersectionPoint.clone(),
                sparkDirection,
                this.project.stageStyleManager.currentStyle.StageObjectBorder.clone(),
              ),
            );
          }
        }
      }
    }
    return [sourceDirection, targetDirection];
  }

  private _hasSourceSparkTriggered = false;
  private _hasTargetSparkTriggered = false;

  private getOppositeDirection(direction: Direction): Direction {
    switch (direction) {
      case Direction.Up:
        return Direction.Down;
      case Direction.Down:
        return Direction.Up;
      case Direction.Left:
        return Direction.Right;
      case Direction.Right:
        return Direction.Left;
    }
  }

  /**
   * 一种更快捷的连接方法: 节点在选中状态下右键其它节点直接连接，不必拖动
   * issue #135
   * @param releaseWorldLocation
   */
  private clickMultiConnect(releaseWorldLocation: Vector) {
    // 检查是否启用了右键点击连线功能
    if (!Settings.enableRightClickConnect) {
      return;
    }

    // 右键点击位置和抬起位置重叠，说明是右键单击事件，没有发生拖拽现象
    const releaseTargetEntity = this.findConnectTargetEntity(releaseWorldLocation);
    if (!releaseTargetEntity) {
      return;
    }

    const selectedEntities = this.project.stageManager
      .getConnectableEntity()
      .filter((entity) => entity.isSelected && this.isConnectableTargetVisible(entity));
    // 还要保证当前舞台有节点被选中
    // 连线
    const isArcEdge = Settings.rightClickConnectEdgeType === "arc";
    if (
      !isArcEdge &&
      isPersistentMindMapDragEnabled() &&
      Settings.defaultEdgeLineType !== "dashed" &&
      selectedEntities.length === 1 &&
      !this.isExactPointConnectEntity(selectedEntities[0]) &&
      !this.isExactPointConnectEntity(releaseTargetEntity) &&
      this.canMindMapReflowConnection(selectedEntities[0], releaseTargetEntity)
    ) {
      const source = selectedEntities[0];
      const side = this.resolveMindMapConnectSide(source, releaseTargetEntity, null, null);
      const ports = mindMapPorts[side];
      this.project.nodeConnector.connectConnectableEntity(
        source,
        releaseTargetEntity,
        "",
        [ports.target.x, ports.target.y],
        [ports.source.x, ports.source.y],
      );
      if (
        Settings.persistentDragToConnectMindMapAligned &&
        this.project.graphMethods.validateTreeStructure(releaseTargetEntity, true).isValid
      ) {
        alignMindMapSubtreeEdges(this.project, releaseTargetEntity, side);
      }
      reflowMindMapTree(this.project, releaseTargetEntity);
      this.project.historyManager.recordStep();
      this.addConnectEffect(source, releaseTargetEntity, ports.source, ports.target);
      return;
    }

    this.project.stageManager.connectMultipleEntities(
      selectedEntities,
      releaseTargetEntity,
      false,
      undefined,
      undefined,
      isArcEdge,
    );

    for (const selectedEntity of selectedEntities) {
      this.addConnectEffect(selectedEntity, releaseTargetEntity);
    }
  }

  private isExactPointConnectEntity(entity: ConnectableEntity): boolean {
    return entity instanceof ImageNode || entity.constructor.name === "ReferenceBlockNode";
  }

  private canMindMapReflowConnection(source: ConnectableEntity, target: ConnectableEntity): boolean {
    if (source === target) return false;
    const { graphMethods } = this.project;
    const hasSolidParent = graphMethods
      .getIncomingEdges(target)
      .some((edge) => edge instanceof LineEdge && edge.lineType !== "dashed");
    if (hasSolidParent) return false;
    return !graphMethods.getSuccessorSet(target, true, true).includes(source);
  }

  private resolveMindMapConnectSide(
    source: ConnectableEntity,
    target: ConnectableEntity,
    sourceDirection: Direction | null,
    targetDirection: Direction | null,
  ) {
    const effectiveDirection =
      sourceDirection ?? (targetDirection !== null ? this.getOppositeDirection(targetDirection) : null);
    return getMindMapSide(
      effectiveDirection === null
        ? target.collisionBox.getRectangle().center.subtract(source.collisionBox.getRectangle().center)
        : this.directionToRate(effectiveDirection).subtract(Vector.same(0.5)),
    );
  }

  private clear() {
    // 重置状态
    this.connectFromEntities = [];
    this.connectToEntity = null;
    this._isUsing = false;
    this.selectedDragTargets = [];
    this._startImageLocation.clear();
    this._endImageLocation = null;
    this._hoverImageLocation = null;
    this._previewSourceDirection = null;
    this._previewTargetDirection = null;
    this._hasSourceSparkTriggered = false;
    this._hasTargetSparkTriggered = false;
  }

  private updatePreviewDirections() {
    if (Settings.autoAdjustLineEndpointsByMouseTrack) {
      [this._previewSourceDirection, this._previewTargetDirection] = this.getConnectDirectionByMouseTrack();
    } else {
      this._previewSourceDirection = null;
      this._previewTargetDirection = null;
    }
  }

  private directionToRate(direction: Direction | null): Vector {
    switch (direction) {
      case Direction.Left:
        return new Vector(0.01, 0.5);
      case Direction.Right:
        return new Vector(0.99, 0.5);
      case Direction.Up:
        return new Vector(0.5, 0.01);
      case Direction.Down:
        return new Vector(0.5, 0.99);
      default:
        return Vector.same(0.5);
    }
  }

  public getPreviewSourceRectangleRate(): Vector {
    const isSingleImageOrReferenceSource =
      this.connectFromEntities.length === 1 &&
      (this.connectFromEntities[0] instanceof ImageNode ||
        this.connectFromEntities[0].constructor.name === "ReferenceBlockNode");

    if (isSingleImageOrReferenceSource) {
      const fromEntity = this.connectFromEntities[0];
      const startPos = this._startImageLocation.get(fromEntity.uuid);
      if (startPos) {
        return startPos.clone();
      }
    }

    return this.directionToRate(this._previewSourceDirection);
  }

  public getPreviewTargetRectangleRate(): Vector {
    if (!this.connectToEntity) {
      return Vector.same(0.5);
    }
    if (
      (this.connectToEntity instanceof ImageNode || this.connectToEntity.constructor.name === "ReferenceBlockNode") &&
      this._hoverImageLocation
    ) {
      return this._hoverImageLocation.clone();
    }
    return this.directionToRate(this._previewTargetDirection);
  }

  private dragConnectToSelectedEntities(
    targets: ConnectableEntity[],
    sourceDirection: Direction | null,
    targetDirection: Direction | null,
  ) {
    const source = this.connectFromEntities[0];
    const sourceRate = this.directionToRate(sourceDirection);
    const targetRate = this.directionToRate(targetDirection);
    const sourceRectRate: [number, number] = [sourceRate.x, sourceRate.y];
    const targetRectRate: [number, number] = [targetRate.x, targetRate.y];
    const isCrEdge = this.project.controller.pressingKeySet.has("c");
    const shouldAlignInDragMode =
      !isCrEdge &&
      isPersistentMindMapDragEnabled() &&
      Settings.defaultEdgeLineType !== "dashed" &&
      !this.isExactPointConnectEntity(source);
    const prevCenters = shouldAlignInDragMode ? collectTreeCenters(this.project, [source, ...targets]) : undefined;
    let reflowTarget: ConnectableEntity | null = null;

    for (const target of targets) {
      if (isCrEdge) {
        this.project.nodeConnector.addCrEdge(source, target);
        this.addConnectEffect(source, target, sourceRate, targetRate);
      } else if (
        shouldAlignInDragMode &&
        !this.isExactPointConnectEntity(target) &&
        this.canMindMapReflowConnection(source, target)
      ) {
        const side = this.resolveMindMapConnectSide(source, target, sourceDirection, targetDirection);
        const ports = mindMapPorts[side];
        this.project.nodeConnector.connectConnectableEntity(
          source,
          target,
          "",
          [ports.target.x, ports.target.y],
          [ports.source.x, ports.source.y],
        );
        if (
          Settings.persistentDragToConnectMindMapAligned &&
          this.project.graphMethods.validateTreeStructure(target, true).isValid
        ) {
          alignMindMapSubtreeEdges(this.project, target, side);
        }
        reflowTarget ??= target;
        this.addConnectEffect(source, target, ports.source, ports.target);
      } else {
        this.project.nodeConnector.connectConnectableEntity(source, target, "", targetRectRate, sourceRectRate);
        this.addConnectEffect(source, target, sourceRate, targetRate);
      }
    }

    if (reflowTarget) {
      reflowMindMapTreesForEntities(this.project, [source, ...targets], prevCenters);
    }

    this.project.historyManager.recordStep();
  }

  private dragMultiConnect(
    connectToEntity: ConnectableEntity,
    sourceDirection: Direction | null = null,
    targetDirection: Direction | null = null,
  ) {
    // 鼠标在待连接节点上抬起
    // let isHaveConnectResult = false; // 在多重链接的情况下，是否有连接成功

    const isPressC = this.project.controller.pressingKeySet.has("c");
    let sourceRectRate: [number, number] = [0.5, 0.5];

    // 如果是从图片或引用块节点发出，使用精确位置
    const isSingleImageOrReferenceSource =
      this.connectFromEntities.length === 1 &&
      (this.connectFromEntities[0] instanceof ImageNode ||
        this.connectFromEntities[0].constructor.name === "ReferenceBlockNode");

    if (isSingleImageOrReferenceSource) {
      const fromEntity = this.connectFromEntities[0];
      const startPos = this._startImageLocation.get(fromEntity.uuid);
      if (startPos) {
        sourceRectRate = [startPos.x, startPos.y];
      }
    } else {
      // 非图片或引用块节点或多重连接，使用方向计算
      switch (sourceDirection) {
        case Direction.Left:
          sourceRectRate = [0.01, 0.5];
          break;
        case Direction.Right:
          sourceRectRate = [0.99, 0.5];
          break;
        case Direction.Up:
          sourceRectRate = [0.5, 0.01];
          break;
        case Direction.Down:
          sourceRectRate = [0.5, 0.99];
          break;
      }
    }

    // 计算目标位置
    let targetRectRate: [number, number] = [0.5, 0.5];
    const isImageOrReferenceTarget = this.isExactPointConnectEntity(connectToEntity);
    // 如果是连接到图片或引用块节点，使用精确位置
    if (isImageOrReferenceTarget && this._endImageLocation) {
      targetRectRate = [this._endImageLocation.x, this._endImageLocation.y];
    } else {
      // 否则使用方向计算
      switch (targetDirection) {
        case Direction.Left:
          targetRectRate = [0.01, 0.5];
          break;
        case Direction.Right:
          targetRectRate = [0.99, 0.5];
          break;
        case Direction.Up:
          targetRectRate = [0.5, 0.01];
          break;
        case Direction.Down:
          targetRectRate = [0.5, 0.99];
          break;
      }
    }

    const shouldAlignSingleTreeEdge =
      !isPressC &&
      isPersistentMindMapDragEnabled() &&
      Settings.defaultEdgeLineType !== "dashed" &&
      this.connectFromEntities.length === 1 &&
      !isSingleImageOrReferenceSource &&
      !isImageOrReferenceTarget &&
      this.canMindMapReflowConnection(this.connectFromEntities[0], connectToEntity);

    if (shouldAlignSingleTreeEdge) {
      const source = this.connectFromEntities[0];
      const prevCenters = collectTreeCenters(this.project, [source, connectToEntity]);
      const side = this.resolveMindMapConnectSide(source, connectToEntity, sourceDirection, targetDirection);
      const ports = mindMapPorts[side];
      sourceRectRate = [ports.source.x, ports.source.y];
      targetRectRate = [ports.target.x, ports.target.y];
      this.project.nodeConnector.connectConnectableEntity(source, connectToEntity, "", targetRectRate, sourceRectRate);
      if (
        Settings.persistentDragToConnectMindMapAligned &&
        this.project.graphMethods.validateTreeStructure(connectToEntity, true).isValid
      ) {
        alignMindMapSubtreeEdges(this.project, connectToEntity, side);
      }
      reflowMindMapTreesForEntities(this.project, [source, connectToEntity], prevCenters);
      this.project.historyManager.recordStep();
    } else {
      // 连线
      this.project.stageManager.connectMultipleEntities(
        this.connectFromEntities,
        connectToEntity,
        isPressC,
        sourceRectRate,
        targetRectRate,
      );
    }

    // 添加连接特效
    const sourceRectRateVector = new Vector(sourceRectRate[0], sourceRectRate[1]);
    const targetRectRateVector = new Vector(targetRectRate[0], targetRectRate[1]);
    for (const entity of this.connectFromEntities) {
      this.addConnectEffect(entity, connectToEntity, sourceRectRateVector, targetRectRateVector);
    }

    // 如果端点位置被调整，添加高亮特效
    if (sourceDirection !== null) {
      for (const entity of this.connectFromEntities) {
        const rect = entity.collisionBox.getRectangle();
        let fromLocation: Vector;
        let toLocation: Vector;

        switch (sourceDirection) {
          case Direction.Left:
            fromLocation = new Vector(rect.left, rect.top);
            toLocation = new Vector(rect.left, rect.bottom);
            break;
          case Direction.Right:
            fromLocation = new Vector(rect.right, rect.top);
            toLocation = new Vector(rect.right, rect.bottom);
            break;
          case Direction.Up:
            fromLocation = new Vector(rect.left, rect.top);
            toLocation = new Vector(rect.right, rect.top);
            break;
          case Direction.Down:
            fromLocation = new Vector(rect.left, rect.bottom);
            toLocation = new Vector(rect.right, rect.bottom);
            break;
        }

        this.project.effects.addEffect(LineEffect.rectangleEdgeTip(fromLocation, toLocation));
      }
    }

    if (targetDirection !== null) {
      const rect = connectToEntity.collisionBox.getRectangle();
      let fromLocation: Vector;
      let toLocation: Vector;

      switch (targetDirection) {
        case Direction.Left:
          fromLocation = new Vector(rect.left, rect.top);
          toLocation = new Vector(rect.left, rect.bottom);
          break;
        case Direction.Right:
          fromLocation = new Vector(rect.right, rect.top);
          toLocation = new Vector(rect.right, rect.bottom);
          break;
        case Direction.Up:
          fromLocation = new Vector(rect.left, rect.top);
          toLocation = new Vector(rect.right, rect.top);
          break;
        case Direction.Down:
          fromLocation = new Vector(rect.left, rect.bottom);
          toLocation = new Vector(rect.right, rect.bottom);
          break;
      }

      this.project.effects.addEffect(LineEffect.rectangleEdgeTip(fromLocation, toLocation));
    }
  }

  private isConnecting() {
    return this.connectFromEntities.length > 0 && this._isUsing;
  }

  private addConnectEffect(
    from: ConnectableEntity,
    to: ConnectableEntity,
    sourceRectRate?: Vector,
    targetRectRate?: Vector,
  ) {
    for (const effect of this.project.edgeRenderer.getConnectedEffects(from, to, sourceRectRate, targetRectRate)) {
      this.project.effects.addEffect(effect);
    }
  }
}
