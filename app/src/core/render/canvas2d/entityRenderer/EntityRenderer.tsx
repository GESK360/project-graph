import { Project, service } from "@/core/Project";
import { Renderer } from "@/core/render/canvas2d/renderer";
import { Settings } from "@/core/service/Settings";
import { ConnectableEntity } from "@/core/stage/stageObject/abstract/ConnectableEntity";
import { Entity } from "@/core/stage/stageObject/abstract/StageEntity";
import { ConnectPoint } from "@/core/stage/stageObject/entity/ConnectPoint";
import { DashboardNode } from "@/core/stage/stageObject/entity/DashboardNode";
import { ExtensionEntity } from "@/core/stage/stageObject/entity/ExtensionEntity";
import { ImageNode } from "@/core/stage/stageObject/entity/ImageNode";
import { HeaderTableNode, type TableAddress } from "@/core/stage/stageObject/entity/HeaderTableNode";
import { tableButtons } from "@/core/service/controlService/controller/TableInteraction";
import { resolveFont } from "@/utils/font";
import { LatexNode } from "@/core/stage/stageObject/entity/LatexNode";
import { MediaNode } from "@/core/stage/stageObject/entity/MediaNode";
import { PenStroke } from "@/core/stage/stageObject/entity/PenStroke";
import { ReferenceBlockNode } from "@/core/stage/stageObject/entity/ReferenceBlockNode";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { SvgNode } from "@/core/stage/stageObject/entity/SvgNode";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { DetailsManager } from "@/core/stage/stageObject/tools/entityDetailsManager";
import { Color, Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import { ExtensionEntityRenderer } from "./ExtensionEntityRenderer";

/**
 * 处理节点相关的绘制
 */
@service("entityRenderer")
export class EntityRenderer {
  private visibleSectionsSorted: Section[] = [];
  private lastSectionsFrame = -1;
  public extensionEntityRenderer: ExtensionEntityRenderer;

  constructor(private readonly project: Project) {
    this.extensionEntityRenderer = new ExtensionEntityRenderer(this.project);
  }

  private getVisibleSectionsSorted(viewRectangle: Rectangle): Section[] {
    const frame = this.project.renderer.frameIndex;
    if (this.lastSectionsFrame === frame) {
      return this.visibleSectionsSorted;
    }
    const visibleEntities = this.project.stageManager.queryEntitiesInRect(viewRectangle, { preserveOrder: false });
    const sections = visibleEntities.filter((entity): entity is Section => entity instanceof Section);
    sections.sort((a, b) => a.collisionBox.getRectangle().top - b.collisionBox.getRectangle().top);
    this.visibleSectionsSorted = sections;
    this.lastSectionsFrame = frame;
    return sections;
  }

  renderAllSectionsBackground(viewRectangle: Rectangle) {
    const sections = this.getVisibleSectionsSorted(viewRectangle);
    // 1 仅遍历 RBush 裁剪后的可视 Section 实体，画底部颜色
    for (const section of sections) {
      if (this.project.renderer.isOverView(viewRectangle, section)) {
        continue;
      }
      if (this.project.sectionMethods.isEntityHiddenByBigTitleSection(section)) {
        continue;
      }
      if (this.project.stageManager.isHiddenByBranchCollapse(section)) {
        continue;
      }
      this.project.sectionRenderer.renderBackgroundColor(section);
    }
  }

  /**
   * 统一渲染全部可视框的大标题
   */
  renderAllSectionsBigTitle(viewRectangle: Rectangle) {
    if (
      Settings.sectionBitTitleRenderType === "none" ||
      this.project.camera.currentScale > Settings.sectionBigTitleCameraScaleThreshold
    ) {
      return;
    }
    const sections = this.getVisibleSectionsSorted(viewRectangle);
    for (let z = sections.length - 1; z >= 0; z--) {
      const section = sections[z];
      if (this.project.renderer.isOverView(viewRectangle, section)) {
        continue;
      }
      if (section.isHiddenBySectionCollapse) {
        continue;
      }
      if (this.project.stageManager.isHiddenByBranchCollapse(section)) {
        continue;
      }
      if (this.project.sectionMethods.isEntityHiddenByBigTitleSection(section)) {
        continue;
      }
      if (Settings.sectionBitTitleRenderType === "cover") {
        this.project.sectionRenderer.renderBigCoveredTitle(section);
      } else if (Settings.sectionBitTitleRenderType === "top") {
        this.project.sectionRenderer.renderTopTitle(section);
      }
    }
  }

  /**
   * 检查实体是否应该被跳过渲染
   */
  private shouldSkipEntity(entity: Entity, viewRectangle: Rectangle): boolean {
    return (
      entity instanceof Section ||
      entity instanceof HeaderTableNode ||
      entity instanceof PenStroke ||
      this.project.sectionMethods.isEntityHiddenByBigTitleSection(entity) ||
      this.project.renderer.isOverView(viewRectangle, entity)
    );
  }

  private isBackgroundImageNode(entity: Entity): boolean {
    return entity instanceof ImageNode && entity.isBackground;
  }

  /**
   * 基于 RBush 空间索引精准裁剪并渲染可视区域内的实体
   */
  renderAllEntities(viewRectangle: Rectangle) {
    const visibleEntities = this.project.stageManager.queryEntitiesInRect(viewRectangle);
    const visibleSections: Section[] = [];
    const visiblePenStrokes: PenStroke[] = [];

    // 1. 先渲染可视背景图片
    for (const entity of visibleEntities) {
      if (
        entity instanceof HeaderTableNode &&
        !entity.isHiddenBySectionCollapse &&
        !this.project.stageManager.isHiddenByBranchCollapse(entity) &&
        !this.project.sectionMethods.isEntityHiddenByBigTitleSection(entity)
      )
        this.renderTable(entity);
      if (this.isBackgroundImageNode(entity) && !this.project.renderer.isOverView(viewRectangle, entity)) {
        this.renderEntity(entity);
      }
    }

    // 2. 再渲染所有可视非背景、非 Section、非涂鸦实体，同时顺手收集 Section 与涂鸦
    for (const entity of visibleEntities) {
      if (entity instanceof Section) {
        visibleSections.push(entity);
        continue;
      }
      if (entity instanceof PenStroke) {
        visiblePenStrokes.push(entity);
        continue;
      }
      if (this.isBackgroundImageNode(entity) || this.shouldSkipEntity(entity, viewRectangle)) {
        continue;
      }
      this.renderEntity(entity);
    }

    // 3. 渲染可视 Section 边框与顶部大文字
    for (const section of visibleSections) {
      if (this.project.renderer.isOverView(viewRectangle, section)) {
        continue;
      }
      if (this.project.sectionMethods.isEntityHiddenByBigTitleSection(section)) {
        continue;
      }
      if (this.project.stageManager.isHiddenByBranchCollapse(section)) {
        continue;
      }
      this.project.sectionRenderer.render(section);
      if (this.project.camera.currentScale > 0.065 && !section.isHiddenBySectionCollapse) {
        this.project.entityDetailsButtonRenderer.render(section);
      }
      this.renderEntityDebug(section);
      this.renderNodeMarks(section);
    }

    // 4. 渲染可视涂鸦实体（已由 RBush 视口裁剪，批量走世界空间 Path2D 缓存）
    this.renderVisiblePenStrokes(visiblePenStrokes);
  }

  private renderTable(table: HeaderTableNode) {
    const ctx = this.project.canvas.ctx;
    const {
      StageObjectBorder: ink,
      Background,
      CollideBoxSelected: accent,
    } = this.project.stageStyleManager.currentStyle;
    const scale = this.project.camera.currentScale;
    const rect = this.project.renderer.transformWorld2View(table.rectangle);
    const header = table.grid.rows[0].size * scale;
    const sidebar = table.grid.columns[0].size * scale;
    ctx.save();
    ctx.fillStyle = ink.toNewAlpha(0.12).toString();
    ctx.fillRect(rect.left, rect.top, rect.width, header);
    ctx.fillRect(rect.left, rect.top + header, sidebar, rect.height - header);
    ctx.strokeStyle = ink.toNewAlpha(0.4).toString();
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (table.borderStyle !== "none") {
      if (table.borderStyle === "dashed") ctx.setLineDash([6, 4]);
      for (const [x1, y1, x2, y2] of table.gridLines()) {
        ctx.moveTo(rect.left + (x1 - table.origin.x) * scale, rect.top + (y1 - table.origin.y) * scale);
        ctx.lineTo(rect.left + (x2 - table.origin.x) * scale, rect.top + (y2 - table.origin.y) * scale);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.font = resolveFont(24 * scale, "", "bold");
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = ink.toString();
    const draw = (cell: TableAddress) => {
      const bounds = this.project.renderer.transformWorld2View(table.bounds(cell));
      if (
        bounds.right < 0 ||
        bounds.bottom < 0 ||
        bounds.left > this.project.renderer.w ||
        bounds.top > this.project.renderer.h
      )
        return;
      const lines = table.title(cell).split("\n");
      lines.forEach((line, i) =>
        ctx.fillText(
          line,
          bounds.center.x,
          bounds.center.y + (i - (lines.length - 1) / 2) * 30 * scale,
          Math.max(1, bounds.width - 14 * scale),
        ),
      );
    };
    if (scale > 0.16) {
      table.grid.columns.forEach((_, column) => draw({ row: 0, column }));
      table.grid.rows.forEach((_, row) => {
        if (row) draw({ row, column: 0 });
      });
    }
    ctx.lineWidth = 2;
    ctx.strokeStyle = accent.toString();
    if (table.isSelected) ctx.strokeRect(rect.left, rect.top, rect.width, rect.height);
    if (table.headerSelection) {
      const { axis } = table.headerSelection;
      for (const header of table.selectedHeaders) {
        const band = this.project.renderer.transformWorld2View(table.axisBounds(axis, header[axis]));
        ctx.fillStyle = accent.toNewAlpha(0.12).toString();
        ctx.fillRect(band.left, band.top, band.width, band.height);
        ctx.strokeRect(band.left, band.top, band.width, band.height);
        const title = this.project.renderer.transformWorld2View(table.bounds(header));
        ctx.fillStyle = accent.toNewAlpha(0.22).toString();
        ctx.fillRect(title.left, title.top, title.width, title.height);
        ctx.strokeRect(title.left, title.top, title.width, title.height);
      }
    }
    if (table.activeCell) {
      const cell = this.project.renderer.transformWorld2View(table.bounds(table.activeCell));
      ctx.strokeRect(cell.left, cell.top, cell.width, cell.height);
    }
    for (const hit of this.project.controller.cutting?.warningHeaders?.get(table) ?? []) {
      const band = this.project.renderer.transformWorld2View(
        table.axisBounds(hit.row ? "row" : "column", hit.row || hit.column),
      );
      ctx.fillStyle = this.project.stageStyleManager.currentStyle.effects.warningShadow.toNewAlpha(0.25).toString();
      ctx.fillRect(band.left, band.top, band.width, band.height);
    }
    ctx.restore();
    if (Settings.viewerMode || table.nearestLockedAncestorSection) return;
    for (const p of Object.values(tableButtons(this.project, table))) {
      this.project.shapeRenderer.renderCircle(p, 10 * scale, Background, ink, scale);
      this.project.curveRenderer.renderSolidLine(
        p.subtract(new Vector(5 * scale, 0)),
        p.add(new Vector(5 * scale, 0)),
        ink,
        1.5 * scale,
      );
      this.project.curveRenderer.renderSolidLine(
        p.subtract(new Vector(0, 5 * scale)),
        p.add(new Vector(0, 5 * scale)),
        ink,
        1.5 * scale,
      );
    }
  }

  private renderVisiblePenStrokes(visiblePenStrokes: PenStroke[]) {
    if (visiblePenStrokes.length === 0) return;

    const drawable: PenStroke[] = [];
    for (const penStroke of visiblePenStrokes) {
      if (penStroke.isHiddenBySectionCollapse || this.project.stageManager.isHiddenByBranchCollapse(penStroke)) {
        continue;
      }
      if (this.project.sectionMethods.isEntityHiddenByBigTitleSection(penStroke)) {
        continue;
      }
      drawable.push(penStroke);
    }
    if (drawable.length === 0) return;

    const scale = this.project.camera.currentScale;
    const fallbackCss = this.project.stageStyleManager.currentStyle.StageObjectBorder.toString();

    if (typeof Path2D !== "undefined") {
      const ctx = this.project.canvas.ctx;
      const renderer = this.project.renderer;
      const cam = this.project.camera.location;
      const shake = this.project.camera.shakeLocation;
      const tx = renderer.w / 2 + shake.x - cam.x * scale;
      const ty = renderer.h / 2 + shake.y - cam.y * scale;

      ctx.save();
      ctx.translate(tx, ty);
      ctx.scale(scale, scale);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      const batchState = { fillStyle: "", strokeStyle: "", lineWidth: -1 };
      for (const penStroke of drawable) {
        this.project.curveRenderer.renderPenStrokeInWorldSpace(
          penStroke,
          penStroke.getColorCss(fallbackCss),
          scale,
          batchState,
        );
      }
      ctx.restore();
    } else {
      for (const penStroke of drawable) {
        this.renderPenStrokeBody(penStroke);
      }
    }

    for (const penStroke of drawable) {
      const isCovered = this.project.sectionMethods?.isEntityCoveredByBigTitleSection?.(penStroke);
      if (penStroke.isMouseHover && !isCovered) {
        this.project.collisionBoxRenderer.render(
          penStroke.collisionBox,
          this.project.stageStyleManager.currentStyle.CollideBoxPreSelected,
        );
      }
      if (penStroke.isSelected && !isCovered) {
        this.project.collisionBoxRenderer.render(
          penStroke.collisionBox,
          this.project.stageStyleManager.currentStyle.CollideBoxSelected.toNewAlpha(0.5),
        );
      }
      if (Array.isArray(penStroke.details) && penStroke.details.length > 0) {
        if (scale > 0.065) {
          this.project.entityDetailsButtonRenderer.render(penStroke);
        }
        this.renderEntityDetails(penStroke);
      }
      if (Settings.showDebug) {
        this.renderEntityDebug(penStroke);
      }
    }
  }

  /**
   * 父渲染函数,这里在代码上游不会传入Section
   * @param entity
   */
  renderEntity(entity: Entity) {
    // section 折叠不画
    if (entity.isHiddenBySectionCollapse || this.project.stageManager.isHiddenByBranchCollapse(entity)) {
      return;
    }
    if (this.project.sectionMethods.isEntityHiddenByBigTitleSection(entity)) {
      return;
    }
    if (entity instanceof TextNode) {
      this.project.textNodeRenderer.renderTextNode(entity);
    } else if (entity instanceof ConnectPoint) {
      this.renderConnectPoint(entity);
    } else if (entity instanceof ImageNode) {
      this.renderImageNode(entity);
    } else if (entity instanceof PenStroke) {
      this.renderPenStroke(entity);
    } else if (entity instanceof SvgNode) {
      this.project.svgNodeRenderer.render(entity);
    } else if (entity instanceof LatexNode) {
      this.project.latexNodeRenderer.render(entity);
    } else if (entity instanceof MediaNode) {
      this.project.mediaNodeRenderer.render(entity);
    } else if (entity instanceof DashboardNode) {
      this.project.dashboardNodeRenderer.render(entity);
    } else if (entity instanceof ReferenceBlockNode) {
      this.project.referenceBlockRenderer.render(entity);
    } else if (entity instanceof ExtensionEntity) {
      this.extensionEntityRenderer.render(entity);
    }
    // details右上角小按钮
    if (this.project.camera.currentScale > 0.065) {
      this.project.entityDetailsButtonRenderer.render(entity);
    }
    // 渲染详细信息
    this.renderEntityDetails(entity);
    this.renderEntityDebug(entity);
    this.renderNodeMarks(entity);
    // 所有 ConnectableEntity 选中时渲染生长方向三角形
    if (
      entity instanceof ConnectableEntity &&
      entity.isSelected &&
      !this.project.sectionMethods?.isEntityCoveredByBigTitleSection?.(entity)
    ) {
      this.renderGrowthDirectionTriangle(entity);
    }
  }

  private renderEntityDebug(entity: Entity) {
    // debug模式下, 左上角渲染一个uuid
    if (Settings.showDebug) {
      this.project.textRenderer.renderText(
        entity.uuid,
        this.project.renderer.transformWorld2View(entity.collisionBox.getRectangle().leftTop.add(new Vector(0, -10))),
        4 * this.project.camera.currentScale,
      );
    }
  }

  private renderConnectPoint(connectPoint: ConnectPoint) {
    // 在中心点一个点，防止独立质点看不到
    this.project.shapeRenderer.renderCircle(
      this.project.renderer.transformWorld2View(connectPoint.geometryCenter),
      1 * this.project.camera.currentScale,
      Color.Transparent,
      this.project.stageStyleManager.currentStyle.StageObjectBorder,
      2 * this.project.camera.currentScale,
    );
    if (Settings.showDebug) {
      this.project.shapeRenderer.renderCircle(
        this.project.renderer.transformWorld2View(connectPoint.geometryCenter),
        connectPoint.radius * this.project.camera.currentScale,
        Color.Transparent,
        this.project.stageStyleManager.currentStyle.StageObjectBorder,
        2 * this.project.camera.currentScale,
      );
    }
    if (connectPoint.isSelected && !this.project.sectionMethods?.isEntityCoveredByBigTitleSection?.(connectPoint)) {
      // 在外面增加一个框
      this.project.collisionBoxRenderer.render(
        connectPoint.collisionBox,
        this.project.stageStyleManager.currentStyle.CollideBoxSelected,
      );
    }
    if (
      this.project.camera.currentScale < 0.2 &&
      (this.project.camera.currentScale > 0.065 || connectPoint.isMouseHover || connectPoint.isSelected) &&
      !connectPoint.detailsManager.isEmpty()
    ) {
      const detailsText = DetailsManager.detailsToMarkdown(connectPoint.details);
      this.project.textRenderer.renderTextFromCenter(
        detailsText,
        this.project.renderer.transformWorld2View(connectPoint.geometryCenter),
        12, // 不随视野缩放而变化
        this.project.stageStyleManager.currentStyle.StageObjectBorder,
      );
    }
  }

  private renderImageNode(imageNode: ImageNode) {
    // 隐私模式下隐藏图片内容，只渲染边框
    if (Settings.protectingPrivacy) {
      // 渲染图片节点的边框（使用StageObjectBorder颜色）
      this.project.collisionBoxRenderer.render(
        imageNode.collisionBox,
        this.project.stageStyleManager.currentStyle.StageObjectBorder,
      );
      return;
    }

    // 触发视口按需解码与 LRU 触摸
    imageNode.ensureBitmapLoaded(this.project.renderer.frameIndex);

    // 先渲染图片内容
    if (imageNode.state === "loading" || (imageNode.state === "success" && !imageNode.bitmap)) {
      this.project.textRenderer.renderTextFromCenter(
        "loading...",
        this.project.renderer.transformWorld2View(imageNode.rectangle.center),
        20 * this.project.camera.currentScale,
        this.project.stageStyleManager.currentStyle.StageObjectBorder,
      );
    } else if (imageNode.state === "success") {
      this.project.imageRenderer.renderImageElement(
        imageNode.bitmap!,
        this.project.renderer.transformWorld2View(imageNode.rectangle.location),
        imageNode.scale,
        Renderer.NODE_ROUNDED_RADIUS,
      );
    } else if (imageNode.state === "notFound") {
      this.project.textRenderer.renderTextFromCenter(
        `图片未找到：${imageNode.attachmentId}`,
        this.project.renderer.transformWorld2View(imageNode.rectangle.center),
        20 * this.project.camera.currentScale,
        this.project.stageStyleManager.currentStyle.StageObjectBorder,
      );
      // 画出它的碰撞箱
      this.project.shapeRenderer.renderRect(
        new Rectangle(
          this.project.renderer.transformWorld2View(imageNode.rectangle.location),
          imageNode.rectangle.size.multiply(this.project.camera.currentScale),
        ),
        Color.Red.toNewAlpha(0.5),
        Color.Red.clone(),
        2 * this.project.camera.currentScale,
        Renderer.NODE_ROUNDED_RADIUS,
      );
    }

    // 然后渲染选中效果和缩放控制点，确保显示在图片上方
    if (imageNode.isSelected && !this.project.sectionMethods?.isEntityCoveredByBigTitleSection?.(imageNode)) {
      // 在外面增加一个框
      this.project.collisionBoxRenderer.render(
        imageNode.collisionBox,
        this.project.stageStyleManager.currentStyle.CollideBoxSelected,
      );
      // 渲染右下角缩放控制点
      const resizeHandleRect = imageNode.getResizeHandleRect();
      const viewResizeHandleRect = new Rectangle(
        this.project.renderer.transformWorld2View(resizeHandleRect.location),
        resizeHandleRect.size.multiply(this.project.camera.currentScale),
      );
      this.project.shapeRenderer.renderRect(
        viewResizeHandleRect,
        this.project.stageStyleManager.currentStyle.CollideBoxSelected,
        this.project.stageStyleManager.currentStyle.StageObjectBorder,
        2 * this.project.camera.currentScale,
        8 * this.project.camera.currentScale,
      );
      // 渲染箭头指示
      this.project.shapeRenderer.renderResizeArrow(
        viewResizeHandleRect,
        this.project.stageStyleManager.currentStyle.StageObjectBorder,
        2 * this.project.camera.currentScale,
      );
    }
  }

  renderPenStrokeBody(penStroke: PenStroke) {
    if (typeof Path2D !== "undefined") {
      const ctx = this.project.canvas.ctx;
      const renderer = this.project.renderer;
      const scale = this.project.camera.currentScale;
      const cam = this.project.camera.location;
      const shake = this.project.camera.shakeLocation;
      const tx = renderer.w / 2 + shake.x - cam.x * scale;
      const ty = renderer.h / 2 + shake.y - cam.y * scale;
      const fallbackCss = this.project.stageStyleManager.currentStyle.StageObjectBorder.toString();

      ctx.save();
      ctx.translate(tx, ty);
      ctx.scale(scale, scale);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      const rendered = this.project.curveRenderer.renderPenStrokeInWorldSpace(
        penStroke,
        penStroke.getColorCss(fallbackCss),
        scale,
      );
      ctx.restore();
      if (rendered) return;
    }

    let penStrokeColor = penStroke.color;
    if (penStrokeColor.a === 0) {
      penStrokeColor = this.project.stageStyleManager.currentStyle.StageObjectBorder.clone();
    }
    this.project.curveRenderer.renderPenStroke(
      penStroke.segments.map((segment) => ({
        location: this.project.renderer.transformWorld2View(segment.location),
        pressure: segment.pressure,
      })),
      penStrokeColor,
      penStroke.width ?? 5,
    );
  }

  /**
   * 渲染涂鸦笔画
   * @param penStroke
   */
  private renderPenStroke(penStroke: PenStroke) {
    this.renderPenStrokeBody(penStroke);
    if (penStroke.isMouseHover) {
      this.project.collisionBoxRenderer.render(
        penStroke.collisionBox,
        this.project.stageStyleManager.currentStyle.CollideBoxPreSelected,
      );
    }
    if (penStroke.isSelected) {
      this.project.collisionBoxRenderer.render(
        penStroke.collisionBox,
        this.project.stageStyleManager.currentStyle.CollideBoxSelected.toNewAlpha(0.5),
      );
    }
  }

  renderEntityDetails(entity: Entity) {
    if (
      Settings.entityDetailsFontSize * this.project.camera.currentScale <= 2 &&
      !entity.isMouseHover &&
      !entity.isSelected
    ) {
      return;
    }
    if (entity.details) {
      if (Settings.alwaysShowDetails) {
        this._renderEntityDetails(entity, Settings.entityDetailsLinesLimit);
      } else {
        if (entity.isMouseHover) {
          this._renderEntityDetails(entity, Settings.entityDetailsLinesLimit);
        }
      }
    }
  }
  _renderEntityDetails(entity: Entity, limitLiens: number) {
    this.project.textRenderer.renderMultiLineText(
      entity.detailsManager.getRenderStageString(),
      this.project.renderer.transformWorld2View(
        entity.collisionBox.getRectangle().location.add(new Vector(0, entity.collisionBox.getRectangle().size.y)),
      ),
      Settings.entityDetailsFontSize * this.project.camera.currentScale,
      Math.max(
        Settings.entityDetailsWidthLimit * this.project.camera.currentScale,
        entity.collisionBox.getRectangle().size.x * this.project.camera.currentScale,
      ),
      this.project.stageStyleManager.currentStyle.NodeDetailsText,
      1.2,
      limitLiens,
    );
  }

  private renderNodeMarks(entity: Entity) {
    if (
      (!entity.spacedRepetitionMarked && !entity.outlineMarked) ||
      entity.isHiddenBySectionCollapse ||
      this.project.camera.currentScale < 0.1
    )
      return;
    const { x, y } = this.project.renderer.transformWorld2View(entity.collisionBox.getRectangle().leftBottom);
    const ctx = this.project.canvas.ctx;
    ctx.save();
    const scale = this.project.camera.currentScale;
    ctx.translate(x, y + 3 * scale);
    ctx.scale(0.62 * scale, 0.62 * scale);
    ctx.strokeStyle = this.project.stageStyleManager.currentStyle.StageObjectBorder.toString();
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (entity.spacedRepetitionMarked) {
      ctx.stroke(new Path2D("M17 2l4 4-4 4M3 11v-1a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v1a4 4 0 0 1-4 4H3"));
      ctx.translate(28, 0);
    }
    if (entity.outlineMarked) {
      ctx.stroke(new Path2D("M3 4h6M5 8v11h5M5 12h5M14 12h7M14 19h7"));
    }
    ctx.restore();
  }

  /**
   * 在 ConnectableEntity 选中时，于碰撞箱对应方向的中点外侧渲染一个小三角形，表示生长方向。
   * 三角形在世界坐标系中定义，随画布缩放/平移正确跟随节点。
   *
   * 尺寸说明（世界单位）：
   *   halfWidth = 12  垂直于生长方向的半宽（固定大小，不随节点尺寸变化）
   *   depth     = 14  沿生长方向的深度
   *   gap       = 2   底边距选中框外边缘的偏移，让三角形露出节点外面一些
   */
  private renderGrowthDirectionTriangle(entity: ConnectableEntity): void {
    const direction = this.project.keyboardOnlyTreeEngine.getNodePreDirection(entity);
    const rect = entity.collisionBox.getRectangle();

    const triangleColor = this.project.stageStyleManager.currentStyle.CollideBoxSelected.toNewAlpha(0.6);

    // 固定大小的小三角形，不随节点尺寸变化
    const halfWidth = 12; // 垂直于生长方向的半宽
    const depth = 14; // 沿生长方向的深度
    // 选中框外扩 7.5 世界单位，gap=10 让三角形底边与选中框之间有明显间隔
    const gap = 10;

    let worldPoints: Vector[];
    switch (direction) {
      case "right": {
        const baseX = rect.right + gap + 7.5;
        const cy = rect.center.y;
        worldPoints = [
          new Vector(baseX, cy - halfWidth),
          new Vector(baseX, cy + halfWidth),
          new Vector(baseX + depth, cy),
        ];
        break;
      }
      case "left": {
        const baseX = rect.left - gap - 7.5;
        const cy = rect.center.y;
        worldPoints = [
          new Vector(baseX, cy - halfWidth),
          new Vector(baseX, cy + halfWidth),
          new Vector(baseX - depth, cy),
        ];
        break;
      }
      case "up": {
        const baseY = rect.top - gap - 7.5;
        const cx = rect.center.x;
        worldPoints = [
          new Vector(cx - halfWidth, baseY),
          new Vector(cx + halfWidth, baseY),
          new Vector(cx, baseY - depth),
        ];
        break;
      }
      case "down": {
        const baseY = rect.bottom + gap + 7.5;
        const cx = rect.center.x;
        worldPoints = [
          new Vector(cx - halfWidth, baseY),
          new Vector(cx + halfWidth, baseY),
          new Vector(cx, baseY + depth),
        ];
        break;
      }
    }

    const viewPoints = worldPoints!.map((p) => this.project.renderer.transformWorld2View(p));
    this.project.shapeRenderer.renderPolygonAndFill(viewPoints, triangleColor, Color.Transparent, 0);
  }
}
