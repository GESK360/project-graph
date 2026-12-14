import { Project, service } from "@/core/Project";
import { Renderer } from "@/core/render/canvas2d/renderer";
import { Settings } from "@/core/service/Settings";
import { SvgUtils } from "@/core/render/svg/SvgUtils";
import { Entity } from "@/core/stage/stageObject/abstract/StageEntity";
import { LineEdge } from "@/core/stage/stageObject/association/LineEdge";
import { ImageNode } from "@/core/stage/stageObject/entity/ImageNode";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { layoutText } from "@/core/stage/stageObject/entity/TextFormatting";
import { HeaderTableNode, type TableAddress } from "@/core/stage/stageObject/entity/HeaderTableNode";
import { resolveFontFamily } from "@/utils/font";
import { Path } from "@/utils/path";
import { Color, colorInvert, Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import React from "react";
import ReactDOMServer from "react-dom/server";
import { writeFile } from "@tauri-apps/plugin-fs";
import mime from "mime";

export interface SvgExportConfig {
  imageMode: "absolutePath" | "relativePath" | "base64";
}

/**
 * 将舞台当前内容导出为SVG
 *
 *
 */
@service("stageExportSvg")
export class StageExportSvg {
  constructor(private readonly project: Project) {}

  private svgConfig: SvgExportConfig = {
    imageMode: "relativePath",
  };

  private exportContext: {
    outputDir: string;
    imageMap: Map<string, string>; // attachmentId -> relative file path
  } | null = null;

  setConfig(config: SvgExportConfig) {
    this.svgConfig = config;
  }

  dumpNode(node: TextNode) {
    if (node.isHiddenBySectionCollapse) {
      return <></>;
    }

    // 根据 sizeAdjust 模式确定宽度限制
    // manual 模式下需要根据容器宽度自动换行
    const limitWidth = node.sizeAdjust === "manual" ? node.rectangle.size.x - node.getPadding() * 2 : Infinity;

    // 获取节点的实际字体大小（考虑 fontScaleLevel）
    const fontSize = node.getFontSize();

    // 获取详细信息数据属性
    const detailsData = this.getEntityDetailsDataAttribute(node);
    const label =
      node.textRuns.length || node.hyperlink
        ? layoutText(node, limitWidth).fragments.map(({ x, y, text, style }, i) => {
            const fragment = (
              <text
                key={i}
                x={node.rectangle.left + node.getPadding() + x}
                y={node.rectangle.top + node.getPadding() + y + style.size / 2}
                dominantBaseline="central"
                fill={
                  style.hyperlink
                    ? "#267bf1"
                    : colorInvert(
                        node.color.a === 1 ? node.color : this.project.stageStyleManager.currentStyle.Background,
                      ).toString()
                }
                xmlSpace="preserve"
                fontSize={style.size}
                fontFamily={resolveFontFamily(style.fontFamily, style.fontWeight)}
                fontWeight={style.fontWeight || undefined}
                fontStyle={style.italic ? "italic" : undefined}
                textDecoration={
                  [style.underline || style.hyperlink ? "underline" : "", style.strikethrough ? "line-through" : ""]
                    .join(" ")
                    .trim() || undefined
                }
              >
                {text}
              </text>
            );
            return TextNode.isWebLink(style.hyperlink) ? (
              <a key={i} href={style.hyperlink}>
                {fragment}
              </a>
            ) : (
              fragment
            );
          })
        : SvgUtils.multiLineTextFromLeftTopWithWrap(
            node.text,
            node.rectangle.leftTop.add(new Vector(0, fontSize / 4)),
            fontSize,
            node.color.a === 1
              ? colorInvert(node.color)
              : colorInvert(this.project.stageStyleManager.currentStyle.Background),
            limitWidth,
            1.5,
            node,
          );

    return (
      <g data-details={detailsData}>
        {SvgUtils.rectangle(
          node.rectangle,
          node.color,
          this.project.stageStyleManager.currentStyle.StageObjectBorder,
          node.borderStyle === "none" ? 0 : 2,
        )}
        {label}
        {this.dumpEntityDetails(node)}
      </g>
    );
  }

  /**
   * 渲染Section顶部颜色
   * @param section
   * @returns
   */
  dumpSection(section: Section) {
    if (section.isHiddenBySectionCollapse) {
      return <></>;
    }

    // 获取详细信息数据属性
    const detailsData = this.getEntityDetailsDataAttribute(section);

    return (
      <g data-details={detailsData}>
        {SvgUtils.rectangle(
          section.rectangle,
          Color.Transparent,
          this.project.stageStyleManager.currentStyle.StageObjectBorder,
          2,
        )}
        {SvgUtils.textFromLeftTop(
          section.text,
          section.rectangle.leftTop,
          Renderer.FONT_SIZE,
          this.project.stageStyleManager.currentStyle.StageObjectBorder,
        )}
        {this.dumpEntityDetails(section)}
      </g>
    );
  }

  /**
   * 只渲染Section的底部颜色
   * @param section
   * @returns
   */
  dumpSectionBase(section: Section) {
    if (section.isHiddenBySectionCollapse) {
      return <></>;
    }
    return <>{SvgUtils.rectangle(section.rectangle, section.color, Color.Transparent, 0)}</>;
  }

  dumpEdge(edge: LineEdge): React.ReactNode {
    return this.project.edgeRenderer.getEdgeSvg(edge);
  }

  /**
   * 渲染实体的详细信息
   * @param entity 实体
   * @returns 详细信息SVG元素
   */
  private dumpEntityDetails(entity: Entity): React.ReactNode {
    if (!entity.details || entity.detailsManager.isEmpty()) {
      return null;
    }

    const detailsText = entity.detailsManager.getRenderStageString();
    if (!detailsText || detailsText.trim().length === 0) {
      return null;
    }

    const rect = entity.collisionBox.getRectangle();
    const textColor = this.project.stageStyleManager.currentStyle.NodeDetailsText;

    // 计算宽度限制：取配置值和实体宽度的较大值
    const limitWidth = Math.max(Settings.entityDetailsWidthLimit, rect.size.x);

    return SvgUtils.entityDetailsText(
      detailsText,
      rect.leftBottom, // 从实体左下角开始渲染
      Settings.entityDetailsFontSize,
      textColor,
      limitWidth,
      1.2,
      Settings.entityDetailsLinesLimit,
    );
  }

  /**
   * 获取实体的 data-details 属性值
   * @param entity 实体
   * @returns 详细信息文本，如果为空则返回 undefined
   */
  private getEntityDetailsDataAttribute(entity: Entity): string | undefined {
    if (!entity.details || entity.detailsManager.isEmpty()) {
      return undefined;
    }
    const detailsText = entity.detailsManager.getBeSearchingText();
    if (!detailsText || detailsText.trim().length === 0) {
      return undefined;
    }
    return detailsText;
  }

  /**
   *
   * @param node
   * @param svgConfigObject 配置对象
   * @returns
   */
  dumpImageNode(node: ImageNode, svgConfigObject: SvgExportConfig) {
    if (node.isHiddenBySectionCollapse) {
      return <></>;
    }
    let href = "";
    const attachmentId = node.attachmentId;
    if (attachmentId) {
      // 检查是否有导出上下文
      if (this.exportContext && this.exportContext.imageMap.has(attachmentId)) {
        // 使用导出的图片相对路径
        href = this.exportContext.imageMap.get(attachmentId)!;
      } else {
        const blob = this.project.attachments.get(attachmentId);
        if (blob) {
          if (svgConfigObject.imageMode === "base64") {
            // 转换为base64数据URI
            // 暂时返回空，后续实现
            href = "";
          } else {
            // 相对路径或绝对路径模式，但没有导出上下文，无法生成有效路径
            // 返回透明矩形占位符
            return (
              <g data-details={this.getEntityDetailsDataAttribute(node)}>
                {SvgUtils.rectangle(
                  node.rectangle,
                  Color.Transparent,
                  this.project.stageStyleManager.currentStyle.StageObjectBorder,
                  2,
                )}
                {this.dumpEntityDetails(node)}
              </g>
            );
          }
        }
      }
    }
    // 如果href为空，则返回一个透明矩形占位符
    if (!href) {
      return (
        <g data-details={this.getEntityDetailsDataAttribute(node)}>
          {SvgUtils.rectangle(
            node.rectangle,
            Color.Transparent,
            this.project.stageStyleManager.currentStyle.StageObjectBorder,
            2,
          )}
          {this.dumpEntityDetails(node)}
        </g>
      );
    }

    // 获取详细信息数据属性
    const detailsData = this.getEntityDetailsDataAttribute(node);

    return (
      <g data-details={detailsData}>
        {SvgUtils.rectangle(
          node.rectangle,
          Color.Transparent,
          this.project.stageStyleManager.currentStyle.StageObjectBorder,
          2,
        )}
        <image
          href={href}
          x={node.rectangle.leftTop.x}
          y={node.rectangle.leftTop.y}
          width={node.rectangle.size.x}
          height={node.rectangle.size.y}
        />
        {this.dumpEntityDetails(node)}
      </g>
    );
  }

  private getEntitiesOuterRectangle(entities: Entity[], padding: number): Rectangle {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const entity of entities) {
      if (entity.collisionBox.getRectangle().location.x < minX) {
        minX = entity.collisionBox.getRectangle().location.x - padding;
      }
      if (entity.collisionBox.getRectangle().location.y < minY) {
        minY = entity.collisionBox.getRectangle().location.y - padding;
      }
      if (entity.collisionBox.getRectangle().location.x + entity.collisionBox.getRectangle().size.x > maxX) {
        maxX = entity.collisionBox.getRectangle().location.x + entity.collisionBox.getRectangle().size.x + padding;
      }
      if (entity.collisionBox.getRectangle().location.y + entity.collisionBox.getRectangle().size.y > maxY) {
        maxY = entity.collisionBox.getRectangle().location.y + entity.collisionBox.getRectangle().size.y + padding;
      }
    }
    return new Rectangle(new Vector(minX, minY), new Vector(maxX - minX, maxY - minY));
  }

  private dumpTable(table: HeaderTableNode) {
    if (table.isHiddenBySectionCollapse) return null;
    const ink = this.project.stageStyleManager.currentStyle.StageObjectBorder.toString();
    const header = (cell: TableAddress) => {
      const bounds = table.bounds(cell);
      return (
        <g key={cell.row + "-" + cell.column}>
          <rect x={bounds.left} y={bounds.top} width={bounds.width} height={bounds.height} fill={ink} opacity={0.12} />
          <text
            x={bounds.center.x}
            y={bounds.center.y}
            fontWeight="bold"
            fontSize={24}
            fill={ink}
            textAnchor="middle"
            dominantBaseline="central"
          >
            {table
              .title(cell)
              .split("\n")
              .map((line, i, lines) => (
                <tspan key={i} x={bounds.center.x} y={bounds.center.y + (i - (lines.length - 1) / 2) * 30}>
                  {line}
                </tspan>
              ))}
          </text>
        </g>
      );
    };
    return (
      <g key={table.uuid}>
        {table.borderStyle !== "none" && (
          <g stroke={ink} strokeOpacity={0.4} strokeDasharray={table.borderStyle === "dashed" ? "6 4" : undefined}>
            {Array.from(table.gridLines(), ([x1, y1, x2, y2], i) => (
              <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} />
            ))}
          </g>
        )}
        {table.grid.columns.map((_, column) => header({ row: 0, column }))}
        {table.grid.rows.map((_, row) => (row ? header({ row, column: 0 }) : null))}
      </g>
    );
  }

  private dumpSelected(): React.ReactNode {
    const selectedEntities = this.project.stageManager.getSelectedEntities();
    for (const table of selectedEntities.filter((n) => n instanceof HeaderTableNode)) {
      for (const { uuid } of table.grid.members) {
        const item = this.project.stageManager.get(uuid);
        if (item instanceof Entity && !selectedEntities.includes(item)) selectedEntities.push(item);
      }
    }
    if (selectedEntities.length === 0) {
      return "";
    }
    const padding = 30; // 留白
    const viewRectangle = this.getEntitiesOuterRectangle(selectedEntities, padding);
    // 计算画布的大小
    const width = viewRectangle.size.x;
    const height = viewRectangle.size.y;
    // 计算画布的 viewBox
    const viewBox = `${viewRectangle.location.x} ${viewRectangle.location.y} ${width} ${height}`;
    // fix:bug section选中了，但是内部的东西没有追加进入
    const newEntities = this.project.sectionMethods.getAllEntitiesInSelectedSectionsOrEntities(selectedEntities);
    // 合并两个数组并更新
    for (const entity of newEntities) {
      if (selectedEntities.indexOf(entity) === -1) {
        selectedEntities.push(entity);
      }
    }
    // 所有实际包含的uuid集合
    const selectedEntitiesUUIDSet = new Set<string>();
    for (const entity of selectedEntities) {
      selectedEntitiesUUIDSet.add(entity.uuid);
    }

    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width={width}
        height={height}
        viewBox={viewBox}
        style={{
          backgroundColor: this.project.stageStyleManager.currentStyle.Background.toString(),
        }}
      >
        {/* 选中的部分 */}
        {this.project.sectionMethods
          .getSortedSectionsByZ(selectedEntities.filter((entity) => entity instanceof Section))
          .map((entity) => {
            if (entity instanceof Section) {
              return this.dumpSectionBase(entity);
            }
          })}
        {selectedEntities.filter((entity) => entity instanceof HeaderTableNode).map((table) => this.dumpTable(table))}
        {selectedEntities.map((entity) => {
          if (entity instanceof TextNode) {
            return this.dumpNode(entity);
          } else if (entity instanceof LineEdge) {
            return this.dumpEdge(entity);
          } else if (entity instanceof Section) {
            return this.dumpSection(entity);
          } else if (entity instanceof ImageNode) {
            return this.dumpImageNode(entity, this.svgConfig);
          }
        })}

        {/* 构建连线 */}
        {this.project.stageManager
          .getLineEdges()
          .filter(
            (edge) => selectedEntitiesUUIDSet.has(edge.source.uuid) && selectedEntitiesUUIDSet.has(edge.target.uuid),
          )
          .map((edge) => this.dumpEdge(edge))}
      </svg>
    );
  }

  private dumpStage(): React.ReactNode {
    // 如果没有任何节点，则抛出一个异常
    if (this.project.stageManager.isNoEntity()) {
      throw new Error("No nodes in stage.");
    }
    const padding = 30; // 留白
    const viewRectangle = this.getEntitiesOuterRectangle(this.project.stageManager.getEntities(), padding);
    // 计算画布的大小
    const width = viewRectangle.size.x;
    const height = viewRectangle.size.y;
    // 计算画布的 viewBox
    const viewBox = `${viewRectangle.location.x} ${viewRectangle.location.y} ${width} ${height}`;

    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width={width}
        height={height}
        viewBox={viewBox}
        style={{
          backgroundColor: this.project.stageStyleManager.currentStyle.Background.toString(),
        }}
      >
        {this.project.sectionMethods
          .getSortedSectionsByZ(this.project.stageManager.getSections())
          .map((section) => this.dumpSectionBase(section))}
        {this.project.stageManager.getHeaderTables().map((table) => this.dumpTable(table))}
        {this.project.stageManager.getTextNodes().map((node) => this.dumpNode(node))}
        {this.project.stageManager.getLineEdges().map((edge) => this.dumpEdge(edge))}
        {this.project.stageManager.getSections().map((section) => this.dumpSection(section))}
        {this.project.stageManager.getImageNodes().map((imageNode) => this.dumpImageNode(imageNode, this.svgConfig))}
      </svg>
    );
  }

  /**
   * 将整个舞台导出为SVG字符串
   * @returns
   */
  dumpStageToSVGString(): string {
    return ReactDOMServer.renderToStaticMarkup(this.dumpStage());
  }

  /**
   * 将选中的节点导出为SVG字符串
   * @returns
   */
  dumpSelectedToSVGString(): string {
    return ReactDOMServer.renderToStaticMarkup(this.dumpSelected());
  }

  /**
   * 将整个舞台导出为SVG文件，并导出所有图片附件
   * @param filePath SVG文件保存路径
   */
  async exportStageToSVGFile(filePath: string): Promise<void> {
    const outputDir = new Path(filePath).parent.toString();
    const imageNodes = this.project.stageManager.getImageNodes();
    const imageMap = new Map<string, string>();

    // 导出所有图片附件
    for (const imageNode of imageNodes) {
      const attachmentId = imageNode.attachmentId;
      if (!attachmentId || imageMap.has(attachmentId)) continue;

      const blob = this.project.attachments.get(attachmentId);
      if (!blob) continue;

      // 生成文件名
      const extension = mime.getExtension(blob.type) || "bin";
      const fileName = `${attachmentId}.${extension}`;
      const relativePath = fileName;
      const outputPath = new Path(outputDir).join(fileName).toString();

      // 写入文件
      const arrayBuffer = await blob.arrayBuffer();
      await writeFile(outputPath, new Uint8Array(arrayBuffer));

      imageMap.set(attachmentId, relativePath);
    }

    // 设置导出上下文
    this.exportContext = {
      outputDir,
      imageMap,
    };

    try {
      // 生成SVG字符串并保存
      const svgString = this.dumpStageToSVGString();
      await writeFile(filePath, new TextEncoder().encode(svgString));
    } finally {
      // 清除导出上下文
      this.exportContext = null;
    }
  }

  /**
   * 将选中的节点导出为SVG文件，并导出相关图片附件
   * @param filePath SVG文件保存路径
   */
  async exportSelectedToSVGFile(filePath: string): Promise<void> {
    const outputDir = new Path(filePath).parent.toString();
    const selectedEntities = this.project.stageManager.getSelectedEntities();
    const imageNodes = selectedEntities.filter((entity): entity is ImageNode => entity instanceof ImageNode);
    const imageMap = new Map<string, string>();

    // 导出所有图片附件
    for (const imageNode of imageNodes) {
      const attachmentId = imageNode.attachmentId;
      if (!attachmentId || imageMap.has(attachmentId)) continue;

      const blob = this.project.attachments.get(attachmentId);
      if (!blob) continue;

      // 生成文件名
      const extension = mime.getExtension(blob.type) || "bin";
      const fileName = `${attachmentId}.${extension}`;
      const relativePath = fileName;
      const outputPath = new Path(outputDir).join(fileName).toString();

      // 写入文件
      const arrayBuffer = await blob.arrayBuffer();
      await writeFile(outputPath, new Uint8Array(arrayBuffer));

      imageMap.set(attachmentId, relativePath);
    }

    // 设置导出上下文
    this.exportContext = {
      outputDir,
      imageMap,
    };

    try {
      // 生成SVG字符串并保存
      const svgString = this.dumpSelectedToSVGString();
      await writeFile(filePath, new TextEncoder().encode(svgString));
    } finally {
      // 清除导出上下文
      this.exportContext = null;
    }
  }
}
