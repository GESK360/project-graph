import type { Project } from "@/core/Project";
import type { AIObjectReferenceRegistry } from "@/core/service/dataManageService/aiEngine/AIObjectReferenceRegistry";
import { Edge } from "@/core/stage/stageObject/association/Edge";
import { ConnectableEntity } from "@/core/stage/stageObject/abstract/ConnectableEntity";
import { Entity } from "@/core/stage/stageObject/abstract/StageEntity";
import type { StageObject } from "@/core/stage/stageObject/abstract/StageObject";
import { CollisionBox } from "@/core/stage/stageObject/collisionBox/collisionBox";
import { ImageNode } from "@/core/stage/stageObject/entity/ImageNode";
import { HeaderTableNode } from "@/core/stage/stageObject/entity/HeaderTableNode";
import { headerInfo } from "./HeaderTableTool";
import { LatexNode } from "@/core/stage/stageObject/entity/LatexNode";
import { MediaNode } from "@/core/stage/stageObject/entity/MediaNode";
import { PenStroke } from "@/core/stage/stageObject/entity/PenStroke";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { extractPlainTextFromDetails, serializeColumnToV3Record } from "@/core/sqlite/V3Serializer";
import { type TableCellValue } from "@/types/table";
import { Color, Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import { getOriginalNameOf } from "virtual:original-class-name";
import type { BuiltInToolExecutor } from "./BuiltInToolRegistry";
import { findFirstImageInChildren } from "./imageNodeFinder";
import type { ImageOrientation, OpenverseImageCandidate } from "./OpenverseImageSearch";
import { clusterPenStrokes, type PenStrokeClusterInput } from "./penStrokeClustering";
import { arrangeChildren } from "./BranchLayout";

const builtInToolExecutorLoaders: Record<string, () => BuiltInToolExecutor> = {};

function addExecutor(name: string, loadExecutor: () => BuiltInToolExecutor) {
  if (name in builtInToolExecutorLoaders) throw new Error(`Duplicate built-in tool executor: ${name}`);
  builtInToolExecutorLoaders[name] = loadExecutor;
}

export function loadBuiltInToolExecutor(name: string): BuiltInToolExecutor {
  const loadExecutor = builtInToolExecutorLoaders[name];
  if (!loadExecutor) throw new Error(`Missing built-in tool executor: ${name}`);
  return loadExecutor();
}

function toAgentObjectInfo(object: StageObject, references: AIObjectReferenceRegistry) {
  const rect = object.collisionBox.getRectangle();
  const info: Record<string, unknown> = {
    ref: references.getOrCreateRef(object),
    uuid: object.uuid,
    type: getOriginalNameOf(object.constructor),
    position: { x: rect.location.x, y: rect.location.y },
    size: { width: rect.size.x, height: rect.size.y },
  };
  if (object instanceof TextNode) info.text = object.text;
  if (object instanceof HeaderTableNode) Object.assign(info, headerInfo(object), { text: object.grid.title });
  if (object instanceof TextNode && object.hyperlink) info.url = object.hyperlink;
  if (object instanceof MediaNode) info.text = object.title;
  if (object instanceof LatexNode) info.text = object.latexSource;
  if (object instanceof ImageNode) {
    info.isBackground = object.isBackground;
    info.imageState = object.state;
  }
  const color = "color" in object ? object.color : undefined;
  if (color instanceof Color) info.color = (color as { toArray(): unknown }).toArray();
  if (object instanceof Entity) {
    if (object.parentSection) {
      info.parentRef = references.getOrCreateRef(object.parentSection);
    }
    const detailsPlain = extractPlainTextFromDetails(object.details);
    if (detailsPlain) info.detailsPlain = detailsPlain;
  }
  if (object instanceof Section) {
    info.text = object.text;
    info.isCollapsed = object.isCollapsed;
    info.locked = object.locked;
    info.childRefs = object.children.map((child) => references.getOrCreateRef(child));
  }
  if (object instanceof Edge) {
    info.sourceRef = references.getOrCreateRef(object.source);
    info.targetRef = references.getOrCreateRef(object.target);
    info.text = object.text;
  }
  return info;
}

function sanitizeImageSourceText(value: string | null | undefined): string | undefined {
  const sanitized = value
    ?.replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, 500)
    .replace(/([\\`*_[\]{}()#+\-.!|>])/g, "\\$1");
  return sanitized || undefined;
}

function sanitizeImageSourceUrl(value: string | null | undefined): string | undefined {
  if (!value || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : undefined;
}

function createOpenverseImageDetails(candidate: OpenverseImageCandidate, markdownToDetails: (markdown: string) => any) {
  const lines = ["## 网络图片来源"];
  const title = sanitizeImageSourceText(candidate.title);
  const creator = sanitizeImageSourceText(candidate.creator);
  const license = sanitizeImageSourceText(candidate.license);
  const sourceUrl = sanitizeImageSourceUrl(candidate.foreign_landing_url);
  const licenseUrl = sanitizeImageSourceUrl(candidate.license_url);
  if (title) lines.push(`标题：${title}`);
  if (creator) lines.push(`作者：${creator}`);
  if (license) lines.push(`许可证：${license}`);
  if (sourceUrl) lines.push(`来源页面：<${sourceUrl}>`);
  if (licenseUrl) lines.push(`许可证页面：<${licenseUrl}>`);
  lines.push("搜索服务：Openverse");
  return markdownToDetails(lines.join("\n\n"));
}

function getViewportCenteredLocation(project: Project, size: Vector): Vector {
  return project.renderer.getCoverWorldRectangle().center.subtract(size.clone().multiply(0.5));
}

function resolveEntityRefs(refs: string[], references: AIObjectReferenceRegistry): Entity[] {
  const entitiesByUuid = new Map<string, Entity>();
  for (const ref of refs) {
    const object = references.resolve(ref, "node");
    if (!(object instanceof Entity)) {
      throw new Error(`节点引用 ${ref} 未指向可删除的实体`);
    }
    entitiesByUuid.set(object.uuid, object);
  }
  return [...entitiesByUuid.values()];
}

function deleteEntities(project: Project, entities: Entity[]) {
  const entityCountBefore = project.stageManager.getEntities().length;
  const associationCountBefore = project.stageManager.getAssociations().length;
  project.stageManager.deleteEntities(entities);
  return {
    deletedNodeCount: entityCountBefore - project.stageManager.getEntities().length,
    deletedAssociationCount: associationCountBefore - project.stageManager.getAssociations().length,
  };
}

addExecutor("get_all_nodes", () => (project, data, references) => {
  const includePenStrokes = Boolean(data?.includePenStrokes);
  const offset = data?.offset ?? 0;
  const end = data?.limit === undefined ? Infinity : offset + data.limit;
  let total = 0;
  const wantClusters = Boolean(data?.clusterPenStrokes);
  const objects: Record<string, unknown>[] = [];
  const strokeItems: PenStrokeClusterInput[] = [];
  let penStrokeCount = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const object of project.stage) {
    if (!includePenStrokes && object instanceof PenStroke) {
      penStrokeCount += 1;
      const rect = object.collisionBox.getRectangle();
      minX = Math.min(minX, rect.left);
      minY = Math.min(minY, rect.top);
      maxX = Math.max(maxX, rect.right);
      maxY = Math.max(maxY, rect.bottom);
      if (wantClusters) {
        strokeItems.push({
          ref: references.getOrCreateRef(object),
          x: rect.location.x,
          y: rect.location.y,
          width: rect.size.x,
          height: rect.size.y,
          color: object.color.toArray(),
        });
      }
      continue;
    }
    if (total >= offset && total < end) objects.push(toAgentObjectInfo(object, references));
    total++;
  }
  const page = data?.limit === undefined && !offset ? {} : { total, nextOffset: end < total ? end : null };
  if (penStrokeCount > 0) {
    const penStrokeSummary: Record<string, unknown> = {
      count: penStrokeCount,
      bounds: {
        x: minX,
        y: minY,
        width: Math.max(0, maxX - minX),
        height: Math.max(0, maxY - minY),
      },
    };
    if (wantClusters) {
      penStrokeSummary.clusters = clusterPenStrokes(strokeItems, {
        padding: data?.penStrokeClusterPadding,
        splitByColor: data?.splitPenStrokesByColor,
      });
    }
    return { objects, penStrokeSummary, ...page };
  }
  return { objects, ...page };
});
addExecutor("delete_node", () => (project, { ref }, references) => {
  return deleteEntities(project, resolveEntityRefs([ref], references));
});
addExecutor("delete_nodes", () => (project, { refs }, references) => {
  return deleteEntities(project, resolveEntityRefs(refs, references));
});
addExecutor("delete_selected_nodes", () => (project) => {
  return deleteEntities(project, [...project.stageManager.getSelectedEntities()]);
});
addExecutor("delete_all_nodes", () => (project) => {
  const entities = [...project.stageManager.getEntities()];
  const associations = [...project.stageManager.getAssociations()];
  for (const assoc of associations) {
    project.stageManager.delete(assoc);
  }
  for (const entity of entities) {
    project.stageManager.delete(entity);
  }
  const total = entities.length + associations.length;
  if (total > 0) {
    project.historyManager.recordStep();
  }
  return { deletedEntities: entities.length, deletedAssociations: associations.length };
});
addExecutor("edit_text_node", () => (project, { ref, data }, references) => {
  const node = references.resolve(ref, "node");
  if (!(node instanceof TextNode)) {
    return {
      success: false,
      error: { code: "wrong_node_type", ref, expected: "TextNode", actual: node.constructor.name },
    };
  }
  if (
    data.text === undefined &&
    data.color === undefined &&
    data.width === undefined &&
    data.sizeAdjust === undefined
  ) {
    return { success: false, error: { code: "no_changes", ref, message: "没有提供要修改的字段" } };
  }

  if (data.width !== undefined && data.sizeAdjust === "auto") {
    return {
      success: false,
      error: { code: "invalid_size_mode", ref, message: "width 只能在 manual 宽度模式下使用" },
    };
  }

  const previous = {
    text: node.text,
    color: node.color,
    sizeAdjust: node.sizeAdjust,
    rectangle: node.collisionBox.getRectangle().clone(),
  };
  try {
    if (data.text !== undefined && data.text !== node.text) {
      node.rename(data.text);
    }
    if (data.color) {
      node.color = new Color(...(data.color as [number, number, number, number]));
      project.docCommandBus?.markStyleDirty(node);
    }
    if (data.sizeAdjust !== undefined || data.width !== undefined) {
      node.sizeAdjust = data.sizeAdjust ?? (data.width !== undefined ? "manual" : node.sizeAdjust);
      project.docCommandBus?.markStyleDirty(node);
    }
    if (data.width !== undefined) {
      const rect = node.collisionBox.getRectangle();
      node.collisionBox.updateShapeList([new Rectangle(rect.location.clone(), new Vector(data.width, rect.size.y))]);
      project.docCommandBus?.markGeometryDirty(node);
    }
    if (node.sizeAdjust === "manual") {
      node.forceAdjustHeightByText();
    } else {
      node.forceAdjustSizeByText();
    }
    project.docCommandBus?.markGeometryDirty(node);
    if (node.parentSection) {
      node.parentSection.adjustLocationAndSize();
      project.docCommandBus?.markGeometryDirty(node.parentSection);
    }

    project.historyManager.recordStep();
    const finalRect = node.collisionBox.getRectangle();
    return {
      success: true,
      ref,
      text: node.text,
      size: { width: finalRect.size.x, height: finalRect.size.y },
      sizeAdjust: node.sizeAdjust,
    };
  } catch (error) {
    node.text = previous.text;
    node.color = previous.color;
    node.sizeAdjust = previous.sizeAdjust;
    node.collisionBox.updateShapeList([previous.rectangle]);
    throw error;
  }
});
addExecutor("edit_image_node", () => (project, { ref, data }, references) => {
  const node = references.resolve(ref, "node");
  if (!(node instanceof ImageNode)) {
    return {
      success: false,
      error: { code: "wrong_node_type", ref, expected: "ImageNode", actual: node.constructor.name },
    };
  }
  if (data.displaySize === undefined && data.isBackground === undefined) {
    return { success: false, error: { code: "no_changes", ref, message: "没有提供要修改的字段" } };
  }

  const previous = {
    scale: node.scale,
    isBackground: node.isBackground,
    rectangle: node.collisionBox.getRectangle().clone(),
  };
  try {
    const currentRect = node.collisionBox.getRectangle();
    if (data.displaySize) {
      const intrinsicWidth = node.bitmap?.width ?? currentRect.width / node.scale;
      const intrinsicHeight = node.bitmap?.height ?? currentRect.height / node.scale;
      if (
        !Number.isFinite(intrinsicWidth) ||
        !Number.isFinite(intrinsicHeight) ||
        intrinsicWidth <= 0 ||
        intrinsicHeight <= 0
      ) {
        return {
          success: false,
          error: { code: "invalid_image_size", ref, message: "无法确定图片的原始尺寸" },
        };
      }

      const basisSize =
        data.displaySize.basis === "width"
          ? intrinsicWidth
          : data.displaySize.basis === "height"
            ? intrinsicHeight
            : Math.max(intrinsicWidth, intrinsicHeight);
      const nextScale = data.displaySize.value / basisSize;
      if (nextScale < 0.1 || nextScale > 10) {
        return {
          success: false,
          error: {
            code: "scale_out_of_range",
            ref,
            message: "目标尺寸超出 ImageNode 支持的 0.1 到 10 倍缩放范围",
          },
        };
      }
      node.scaleUpdate(nextScale - node.scale);
      if (!node.bitmap) {
        node.collisionBox.updateShapeList([
          new Rectangle(
            currentRect.location.clone(),
            new Vector(intrinsicWidth * nextScale, intrinsicHeight * nextScale),
          ),
        ]);
      }
      project.docCommandBus?.markGeometryDirty(node);
    }

    if (data.isBackground !== undefined) {
      node.isBackground = data.isBackground;
      project.docCommandBus?.markStyleDirty(node);
    }
    project.historyManager.recordStep();
    const finalRect = node.collisionBox.getRectangle();
    return {
      success: true,
      ref,
      displaySize: { width: finalRect.width, height: finalRect.height },
      isBackground: node.isBackground,
    };
  } catch (error) {
    node.scale = previous.scale;
    node.isBackground = previous.isBackground;
    node.collisionBox.updateShapeList([previous.rectangle]);
    throw error;
  }
});
addExecutor("auto_layout_dag", () => (project, { refs }, references) => {
  const uniqueRefs = [...new Set<string>(refs)];
  if (uniqueRefs.length !== refs.length) {
    return { success: false, error: { code: "duplicate_refs", message: "refs 不能包含重复节点引用" } };
  }

  const nodes = uniqueRefs.map((ref) => ({ ref, node: references.resolve(ref, "node") }));
  const invalidNode = nodes.find(({ node }) => !(node instanceof ConnectableEntity) || node instanceof Section);
  if (invalidNode) {
    return {
      success: false,
      error: {
        code: "unsupported_node_type",
        ref: invalidNode.ref,
        message: "DAG 布局目前只支持非 Section 的可连接节点",
      },
    };
  }

  const entities = nodes.map(({ node }) => node as ConnectableEntity);
  const parentSection = entities[0].parentSection;
  if (!entities.every((entity) => entity.parentSection === parentSection)) {
    return {
      success: false,
      error: { code: "mixed_containers", message: "DAG 布局的节点必须位于同一直属 Section 层级" },
    };
  }

  const nodeIds = new Set(entities.map((entity) => entity.uuid));
  const edges = project.stageManager.getEdges();
  const internal = edges.filter((edge) => nodeIds.has(edge.source.uuid) && nodeIds.has(edge.target.uuid));
  const internalEdgeCount = internal.length;
  if (internalEdgeCount === 0) {
    return {
      success: false,
      error: { code: "no_internal_edges", message: "DAG 布局至少需要一条位于 refs 范围内的有向连线" },
    };
  }
  if (!project.graphMethods.isDAGByNodes(entities)) {
    return { success: false, error: { code: "not_dag", message: "指定节点不构成有向无环图" } };
  }

  const root = internal[0].source;
  if (
    entities.length >= 3 &&
    internalEdgeCount === entities.length - 1 &&
    entities.every((n) => n instanceof TextNode && !project.stageManager.isHiddenByBranchCollapse(n)) &&
    new Set(internal.map((e) => e.target)).size === internalEdgeCount &&
    internal.every(
      (e) =>
        e.source === root &&
        (e.isUnknownDirection() || e.isLeftToRight()) &&
        !("lineType" in e && e.lineType === "dashed"),
    ) &&
    edges.every(
      (e) =>
        (!nodeIds.has(e.source.uuid) && (!nodeIds.has(e.target.uuid) || e.target === root)) ||
        (e.source === root && nodeIds.has(e.target.uuid)),
    )
  ) {
    const { children } = arrangeChildren(project, root, []);
    return { success: true, movedCount: children.length, internalEdgeCount };
  }
  const result = project.autoLayout.autoLayoutDAG(entities);
  return { success: true, ...result };
});
addExecutor("create_text_node", () => (project, { text, color, width, sizeAdjust }, references) => {
  if (width !== undefined && sizeAdjust === "auto") {
    return {
      success: false,
      error: { code: "invalid_size_mode", message: "width 只能在 manual 宽度模式下使用" },
    };
  }
  if (sizeAdjust === "manual" && width === undefined) {
    return {
      success: false,
      error: { code: "missing_width", message: "manual 宽度模式必须提供 width" },
    };
  }

  const resolvedSizeAdjust = sizeAdjust ?? (width === undefined ? "auto" : "manual");
  const node = new TextNode(project, {
    text,
    color: color ? new Color(...(color as [number, number, number, number])) : Color.Transparent,
    collisionBox: new CollisionBox([new Rectangle(Vector.getZero(), new Vector(width ?? 100, 50))]),
    sizeAdjust: resolvedSizeAdjust,
  });
  node.moveTo(getViewportCenteredLocation(project, node.collisionBox.getRectangle().size));
  project.stageManager.add(node);
  project.historyManager.recordStep();
  const rect = node.collisionBox.getRectangle();
  return {
    success: true,
    ref: references.getOrCreateRef(node),
    size: { width: rect.width, height: rect.height },
    sizeAdjust: node.sizeAdjust,
  };
});
addExecutor("generate_node_tree_by_text", () => (project, { text }) => {
  project.stageManager.generateNodeTreeByText(text, 2);
});
addExecutor("expand_node_tree_from_node", () => (project, { ref, text }, references) => {
  const root = references.resolve(ref, "node");
  const result = project.stageImport.addNodeTreeByTextFromNode(root.uuid, text, 2);
  if (result.success && result.nodeCount && result.nodeCount > 0) {
    project.historyManager.recordStep();
  }
  return result;
});
addExecutor("search_text_nodes_by_regex", () => (project, { regex }, references) => {
  const results: { text: string; ref: string }[] = [];
  const regexObj = new RegExp(regex);
  for (const entity of project.stageManager.getEntities()) {
    if (entity instanceof TextNode && regexObj.test(entity.text)) {
      results.push({ text: entity.text, ref: references.getOrCreateRef(entity) });
    }
  }
  return results;
});
addExecutor("get_children", () => (project, { ref }, references) => {
  const object = references.resolve(ref, "node");
  const node = project.stageManager.getConnectableEntityByUUID(object.uuid);
  if (!node) return [];
  const children = project.graphMethods.nodeChildrenArray(node);
  const results: { text: string; ref: string }[] = [];
  for (const child of children) {
    if (child instanceof TextNode) {
      results.push({ text: child.text, ref: references.getOrCreateRef(child) });
    }
  }
  return results;
});
addExecutor("get_parents", () => (project, { ref }, references) => {
  const object = references.resolve(ref, "node");
  const node = project.stageManager.getConnectableEntityByUUID(object.uuid);
  if (!node) return [];
  const parents = project.graphMethods.nodeParentArray(node);
  const results: { text: string; ref: string }[] = [];
  for (const parent of parents) {
    if (parent instanceof TextNode) {
      results.push({ text: parent.text, ref: references.getOrCreateRef(parent) });
    }
  }
  return results;
});
addExecutor("batch_change_color", () => (project, { refs, color }, references) => {
  const colorObj = new Color(...(color as [number, number, number, number]));
  let changedCount = 0;
  for (const ref of refs) {
    const obj = references.resolve(ref);
    if ("color" in obj && obj.color instanceof Color) {
      obj.color = colorObj;
      if (obj instanceof Entity) project.docCommandBus?.markStyleDirty(obj);
      else if (obj instanceof Edge) project.docCommandBus?.markEdgeStyleDirty(obj);
      changedCount++;
    }
  }
  if (changedCount > 0) {
    project.historyManager.recordStep();
  }
  return { changedCount };
});
addExecutor("get_object_details", () => async (_project, { refs }, references) => {
  const { DetailsManager } = await import("@/core/stage/stageObject/tools/entityDetailsManager");
  return refs.map((ref: string) => {
    const obj = references.resolve(ref);
    const info = toAgentObjectInfo(obj, references);
    if (obj instanceof Entity) {
      if (typeof DetailsManager?.detailsToMarkdown === "function") {
        info.detailsMarkdown = DetailsManager.detailsToMarkdown(obj.details);
      }
      if (Object.keys(obj.tableFields ?? {}).length > 0) {
        info.tableFields = obj.tableFields;
      }
    }
    return info;
  });
});
addExecutor("check_connections", () => (project, { pairs }, references) => {
  const results: { fromRef: string; toRef: string; connected: boolean }[] = [];
  for (const [fromRef, toRef] of pairs) {
    const fromObject = references.resolve(fromRef, "node");
    const toObject = references.resolve(toRef, "node");
    const fromNode = project.stageManager.getConnectableEntityByUUID(fromObject.uuid);
    const toNode = project.stageManager.getConnectableEntityByUUID(toObject.uuid);
    if (fromNode && toNode) {
      const connected = project.graphMethods.isConnected(fromNode, toNode);
      results.push({ fromRef, toRef, connected });
    } else {
      results.push({ fromRef, toRef, connected: false });
    }
  }
  return results;
});
addExecutor("create_edges", () => (project, { edges }, references) => {
  const results: Array<{
    sourceRef: string;
    targetRef: string;
    success: boolean;
    edgeRef?: string;
    error?: string;
  }> = [];
  for (const edgeData of edges) {
    const sourceObject = references.resolve(edgeData.sourceRef, "node");
    const targetObject = references.resolve(edgeData.targetRef, "node");
    const sourceNode = project.stageManager.getConnectableEntityByUUID(sourceObject.uuid);
    const targetNode = project.stageManager.getConnectableEntityByUUID(targetObject.uuid);
    if (!sourceNode) {
      results.push({
        sourceRef: edgeData.sourceRef,
        targetRef: edgeData.targetRef,
        success: false,
        error: `源节点不存在或不是可连接对象`,
      });
      continue;
    }
    if (!targetNode) {
      results.push({
        sourceRef: edgeData.sourceRef,
        targetRef: edgeData.targetRef,
        success: false,
        error: `目标节点不存在或不是可连接对象`,
      });
      continue;
    }
    try {
      project.nodeConnector.connectConnectableEntity(sourceNode, targetNode, edgeData.text || "");
      // 获取新创建的边的UUID（可能需要通过查找最新的边）
      const newEdge = project.stageManager
        .getAssociations()
        .find((edge) => edge instanceof Edge && edge.source === sourceNode && edge.target === targetNode);
      if (newEdge) {
        results.push({
          sourceRef: edgeData.sourceRef,
          targetRef: edgeData.targetRef,
          success: true,
          edgeRef: references.getOrCreateRef(newEdge),
        });
      } else {
        results.push({
          sourceRef: edgeData.sourceRef,
          targetRef: edgeData.targetRef,
          success: false,
          error: `连线创建失败，未知原因`,
        });
      }
    } catch (error) {
      results.push({
        sourceRef: edgeData.sourceRef,
        targetRef: edgeData.targetRef,
        success: false,
        error: error instanceof Error ? error.message : "连线创建失败",
      });
    }
  }
  if (results.some((r) => r.success)) {
    project.historyManager.recordStep();
  }
  return results;
});
addExecutor("change_edge_text", () => (project, { edgeRef, text }, references) => {
  const edge = references.resolve(edgeRef, "edge");
  if (!(edge instanceof Edge)) {
    return { success: false, error: "连线不存在或不是Edge类型" };
  }
  edge.rename(text);
  project.historyManager.recordStep();
  return { success: true };
});
addExecutor("select_objects", () => (project, { refs, clearOthers }, references, context) => {
  // Resolve the entire request before clearing anything. A stale ref must leave the old selection intact.
  const objects = new Set((refs as string[]).map((ref) => references.resolve(ref)));
  if (clearOthers) {
    // 清除所有对象的选中状态
    for (const obj of project.stageManager.getEntities()) {
      obj.isSelected = false;
    }
    for (const assoc of project.stageManager.getAssociations()) {
      assoc.isSelected = false;
    }
  }
  for (const obj of objects) obj.isSelected = true;
  const selectedCount = objects.size;
  // Snapshot synchronously. A click while the runtime flushes must not become part of this turn.
  context?.onSelection?.(new Set(project.stageManager.getSelectedStageObjects().map((obj) => obj.uuid)));
  if (selectedCount > 0) {
    project.historyManager.recordStep();
  }
  return { selectedCount };
});
function inspectObjects(
  project: Project,
  objects: StageObject[],
  key: "objects" | "nodes",
  { offset = 0, limit, styles }: { offset?: number; limit?: number; styles?: boolean },
  references: AIObjectReferenceRegistry,
) {
  const end = limit === undefined ? objects.length : offset + limit;
  const order = styles ? new Map(project.stage.map((object, index) => [object, index])) : undefined;
  const items = objects.slice(offset, end).map((object) => {
    const info = toAgentObjectInfo(object, references);
    if (!styles) return info;
    info.stageIndex = order?.get(object);
    info.selected = object.isSelected;
    if (object instanceof Entity) {
      info.hiddenBySection = object.isHiddenBySectionCollapse;
      info.parentLocked = object.parentSection?.locked ?? false;
    }
    if (object instanceof TextNode) {
      info.style = {
        fontFamily: object.fontFamily,
        fontSize: object.getFontSize(),
        fontWeight: object.fontWeight,
        italic: object.italic,
        underline: object.underline,
        strikethrough: object.strikethrough,
        borderStyle: object.borderStyle,
        borderWidth: object.getBorderWidth(),
        borderRadius: object.getBorderRadius(),
        fontScaleLevel: object.fontScaleLevel,
        sizeAdjust: object.sizeAdjust,
        textRuns: object.textRuns,
      };
    }
    if (object instanceof Edge) {
      info.style = {
        sourceRate: [object.sourceRectangleRate.x, object.sourceRectangleRate.y],
        targetRate: [object.targetRectangleRate.x, object.targetRectangleRate.y],
        lineType: "lineType" in object ? object.lineType : undefined,
        arrowType: "arrowType" in object ? object.arrowType : undefined,
      };
    } else {
      const edges = project.stageManager.getIncidentAssociations(object.uuid);
      info.connectionCount = edges.length;
      info.connections = edges.slice(0, 16).map((edge) => {
        const ref = references.getOrCreateRef(edge);
        if (!(edge instanceof Edge)) return { ref };
        const outgoing = edge.source.uuid === object.uuid;
        const neighbor = outgoing ? edge.target : edge.source;
        return {
          ref,
          direction: outgoing ? "out" : "in",
          text: edge.text,
          sourceRate: [edge.sourceRectangleRate.x, edge.sourceRectangleRate.y],
          targetRate: [edge.targetRectangleRate.x, edge.targetRectangleRate.y],
          neighbor: references.getOrCreateRef(neighbor),
          label: neighbor instanceof TextNode || neighbor instanceof Section ? neighbor.text.slice(0, 160) : undefined,
        };
      });
    }
    return info;
  });
  if (!offset && limit === undefined) return { [key]: items };
  return { [key]: items, total: objects.length, nextOffset: end < objects.length ? end : null };
}

addExecutor(
  "get_selected_nodes",
  () => (project, input, references) =>
    inspectObjects(
      project,
      [...project.stageManager.getSelectedEntities(), ...project.stageManager.getSelectedAssociations()],
      "objects",
      input,
      references,
    ),
);

addExecutor("get_nodes_in_viewport", () => (project, input, references) => {
  const viewRect = project.renderer.getCoverWorldRectangle();
  const results: StageObject[] = [];

  for (const entity of project.stageManager.getEntities()) {
    const rect = entity.collisionBox.getRectangle();
    if (
      input.includePartial
        ? !entity.isHiddenBySectionCollapse && rect.isCollideWith(viewRect)
        : rect.isAbsoluteIn(viewRect)
    ) {
      results.push(entity);
    }
  }

  return inspectObjects(project, results, "nodes", input, references);
});
addExecutor("get_selected_refs", () => (project, _data, references) => {
  const selectedEntities = project.stageManager.getSelectedEntities();
  const selectedAssociations = project.stageManager.getSelectedAssociations();
  const refs = [...selectedEntities, ...selectedAssociations].map((object) => references.getOrCreateRef(object));
  return { refs };
});

addExecutor("breadth_expand_node", () => (project, { ref, texts }, references) => {
  const sourceObject = references.resolve(ref, "node");
  const sourceNode = project.stageManager.getConnectableEntityByUUID(sourceObject.uuid);
  if (!sourceNode) {
    return { success: false, error: "源节点不存在或不是可连接对象" };
  }

  if (!texts.length) return { results: [] };
  const { added } = arrangeChildren(project, sourceNode, texts);
  return { results: added.map((node) => ({ text: node.text, ref: references.getOrCreateRef(node), success: true })) };
});

addExecutor("depth_expand_node", () => (project, { ref, texts }, references) => {
  const rootObject = references.resolve(ref, "node");
  const rootNode = project.stageManager.getConnectableEntityByUUID(rootObject.uuid);
  if (!rootNode) {
    return { success: false, error: "根节点不存在或不是可连接对象" };
  }

  const results: Array<{ text: string; ref?: string; success: boolean; error?: string }> = [];
  let currentNode = rootNode;
  const horizontalSpacing = 150;

  for (let i = 0; i < texts.length; i++) {
    const text = texts[i];
    try {
      const currentRect = currentNode.collisionBox.getRectangle();
      const node = new TextNode(project, {
        text,
        color: new Color(0, 0, 0, 0), // 透明
        collisionBox: new CollisionBox([
          new Rectangle(
            new Vector(currentRect.location.x + horizontalSpacing, currentRect.location.y),
            new Vector(100, 50),
          ),
        ]),
        sizeAdjust: "auto" as "auto" | "manual",
      });
      project.stageManager.add(node);

      // 创建连线：从前一个节点连接到新节点
      project.nodeConnector.connectConnectableEntity(currentNode, node, "");

      results.push({ text, ref: references.getOrCreateRef(node), success: true });
      currentNode = node; // 更新当前节点为新建的节点，继续链式扩展
    } catch (error) {
      results.push({
        text,
        success: false,
        error: error instanceof Error ? error.message : "创建节点失败",
      });
      break; // 链式结构中一旦失败就停止
    }
  }

  if (results.some((r) => r.success)) {
    project.historyManager.recordStep();
  }

  return { results };
});

addExecutor("sort_selected_nodes_by_y", () => (project, { current_order, desired_order }) => {
  // 获取所有选中的TextNode
  const selectedTextNodes = project.stageManager
    .getSelectedEntities()
    .filter((e): e is TextNode => e instanceof TextNode);

  // 检查重复名称
  const textCounts = new Map<string, number>();
  for (const node of selectedTextNodes) {
    textCounts.set(node.text, (textCounts.get(node.text) ?? 0) + 1);
  }
  const duplicates = [...textCounts.entries()].filter(([, count]) => count > 1).map(([text]) => text);
  if (duplicates.length > 0) {
    return {
      success: false,
      error: `排序功能不能有重复名称的文本节点，重复的内容：${duplicates.join(", ")}`,
    };
  }

  // 校验 current_order 与 desired_order 元素一致
  const currentSet = new Set(current_order);
  const desiredSet = new Set(desired_order);
  if (current_order.length !== desired_order.length || [...currentSet].some((t) => !desiredSet.has(t))) {
    return { success: false, error: "current_order 与 desired_order 包含的元素不一致" };
  }

  // 构建 text -> node 映射
  const textToNode = new Map<string, TextNode>();
  for (const node of selectedTextNodes) {
    textToNode.set(node.text, node);
  }

  // 校验 current_order 是否覆盖了所有选中节点
  for (const text of current_order) {
    if (!textToNode.has(text)) {
      return { success: false, error: `current_order 中的 "${text}" 在选中节点中未找到` };
    }
  }

  // 以 current_order 第一个节点（最顶部）的 y 坐标作为起始 y
  const startNode = textToNode.get(current_order[0])!;
  let currentY = startNode.collisionBox.getRectangle().location.y;

  // 按 desired_order 顺序从上到下重新排列，保持原 x 坐标
  for (const text of desired_order) {
    const node = textToNode.get(text)!;
    const rect = node.collisionBox.getRectangle();
    node.collisionBox.updateShapeList([new Rectangle(new Vector(rect.location.x, currentY), rect.size)]);
    node.forceAdjustSizeByText();
    project.docCommandBus?.markGeometryDirty(node);
    // 下一个节点从当前节点底部开始
    currentY += node.collisionBox.getRectangle().size.y;
  }

  project.historyManager.recordStep();
  return { success: true, movedCount: desired_order.length };
});

addExecutor("sort_selected_nodes_by_x", () => (project, { current_order, desired_order }) => {
  // 获取所有选中的TextNode
  const selectedTextNodes = project.stageManager
    .getSelectedEntities()
    .filter((e): e is TextNode => e instanceof TextNode);

  // 检查重复名称
  const textCounts = new Map<string, number>();
  for (const node of selectedTextNodes) {
    textCounts.set(node.text, (textCounts.get(node.text) ?? 0) + 1);
  }
  const duplicates = [...textCounts.entries()].filter(([, count]) => count > 1).map(([text]) => text);
  if (duplicates.length > 0) {
    return {
      success: false,
      error: `排序功能不能有重复名称的文本节点，重复的内容：${duplicates.join(", ")}`,
    };
  }

  // 校验 current_order 与 desired_order 元素一致
  const currentSet = new Set(current_order);
  const desiredSet = new Set(desired_order);
  if (current_order.length !== desired_order.length || [...currentSet].some((t) => !desiredSet.has(t))) {
    return { success: false, error: "current_order 与 desired_order 包含的元素不一致" };
  }

  // 构建 text -> node 映射
  const textToNode = new Map<string, TextNode>();
  for (const node of selectedTextNodes) {
    textToNode.set(node.text, node);
  }

  // 校验 current_order 是否覆盖了所有选中节点
  for (const text of current_order) {
    if (!textToNode.has(text)) {
      return { success: false, error: `current_order 中的 "${text}" 在选中节点中未找到` };
    }
  }

  // 以 current_order 第一个节点（最左侧）的 x 坐标作为起始 x
  const startNode = textToNode.get(current_order[0])!;
  let currentX = startNode.collisionBox.getRectangle().location.x;

  // 按 desired_order 顺序从左到右重新排列，保持原 y 坐标
  for (const text of desired_order) {
    const node = textToNode.get(text)!;
    const rect = node.collisionBox.getRectangle();
    node.collisionBox.updateShapeList([new Rectangle(new Vector(currentX, rect.location.y), rect.size)]);
    node.forceAdjustSizeByText();
    project.docCommandBus?.markGeometryDirty(node);
    // 下一个节点从当前节点右侧开始
    currentX += node.collisionBox.getRectangle().size.x;
  }

  project.historyManager.recordStep();
  return { success: true, movedCount: desired_order.length };
});
addExecutor(
  "search_and_add_image_node",
  () =>
    async (project, { query, preferredOrientation, maxDisplaySize }, references, { abortSignal }) => {
      const [imageUtils, imageNodeFactory, entityDetailsManager, openverseImageSearch] = await Promise.all([
        import("@/core/service/dataManageService/imageUtils"),
        import("@/core/service/dataManageService/imageNodeFactory"),
        import("@/core/stage/stageObject/tools/entityDetailsManager"),
        import("./OpenverseImageSearch"),
      ]);
      const { prepareImageBlobForImport } = imageUtils;
      const { calculateImageDisplaySize, createImageNodeFromBlob } = imageNodeFactory;
      const { DetailsManager } = entityDetailsManager;
      const { findDownloadableOpenverseImage } = openverseImageSearch;
      const { candidate, image: prepared } = await findDownloadableOpenverseImage(query, {
        orientation: preferredOrientation as ImageOrientation | undefined,
        abortSignal,
        transform: prepareImageBlobForImport,
      });
      const targetDisplaySize = calculateImageDisplaySize(prepared.width, prepared.height, maxDisplaySize ?? 480);
      const { node, width, height } = await createImageNodeFromBlob(project, prepared.blob, {
        location: getViewportCenteredLocation(project, new Vector(targetDisplaySize.width, targetDisplaySize.height)),
        intrinsicSize: prepared,
        maxDisplaySize: maxDisplaySize ?? 480,
        details: createOpenverseImageDetails(candidate, DetailsManager.markdownToDetails),
      });
      project.historyManager.recordStep();
      const license = candidate.license?.match(/^[a-z0-9-]{1,32}$/i) ? candidate.license.toLowerCase() : undefined;
      return {
        ref: references.getOrCreateRef(node),
        intrinsicSize: { width, height },
        displaySize: { width: targetDisplaySize.width, height: targetDisplaySize.height },
        source: "openverse",
        license,
      };
    },
);
addExecutor("recognize_image", () => async (project, { ref, prompt }, references) => {
  const [{ encodeModelImageDataUrl }, { Settings }] = await Promise.all([
    import("@/core/service/dataManageService/aiEngine/ModelImageEncoder"),
    import("@/core/service/Settings"),
  ]);
  const obj = references.resolve(ref, "node");
  const imageNode = (
    obj instanceof ImageNode
      ? obj
      : findFirstImageInChildren(
          obj instanceof Section ? obj.children : [],
          (n) => n instanceof ImageNode,
          (n) => (n instanceof Section ? n.children : undefined),
        )
  ) as ImageNode | undefined;
  if (!imageNode) {
    return { success: false, error: "该节点不是 ImageNode，且其内部未找到图片" };
  }
  try {
    const blob = await project.readAttachmentBlob(imageNode.attachmentId);
    if (!blob) return {
      success: false,
      error: project.getService?.("renderer")
        ? "无法读取原图附件，请用 capture_canvas_image 读取该节点的可见内容。"
        : "图片数据未找到（附件可能已丢失）",
    };
    const dataUrl = await encodeModelImageDataUrl(blob, Settings.maxPastedImageSize);
    const prefix = "data:image/png;base64,";
    if (!dataUrl.startsWith(prefix)) throw new Error("无法编码画布图片");
    return { success: true, mimeType: "image/png", base64: dataUrl.slice(prefix.length), prompt };
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : "图片识别失败" };
  }
});

addExecutor("delete_edges", () => (project, { edgeRefs }, references) => {
  const edges: Edge[] = [];
  for (const ref of edgeRefs) {
    const obj = references.resolve(ref, "edge");
    if (obj instanceof Edge) edges.push(obj);
  }
  const deletedCount = project.deleteManager.deleteEdges(edges);
  if (deletedCount > 0) {
    project.historyManager.recordStep();
  }
  return { deletedCount };
});

type SectionCreateSpec = {
  title?: string;
  childRefs?: string[];
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  color?: number[];
};

function createSingleSection(
  project: Project,
  { title, childRefs, x, y, w, h, color }: SectionCreateSpec,
  references: AIObjectReferenceRegistry,
) {
  const childEntities: Entity[] = [];
  for (const ref of childRefs ?? []) {
    const obj = references.resolve(ref, "node");
    if (obj instanceof Entity) {
      childEntities.push(obj);
    }
  }

  let rect: Rectangle;
  if (childEntities.length > 0 && x === undefined && y === undefined) {
    const rects = childEntities.map((c) => c.collisionBox.getRectangle());
    const minX = Math.min(...rects.map((r) => r.left));
    const minY = Math.min(...rects.map((r) => r.top));
    const maxX = Math.max(...rects.map((r) => r.right));
    const maxY = Math.max(...rects.map((r) => r.bottom));
    rect = new Rectangle(
      new Vector(minX - Section.AUTO_PADDING, minY - 80),
      new Vector(
        Math.max(Section.MIN_WIDTH, maxX - minX + Section.AUTO_PADDING * 2),
        Math.max(Section.MIN_HEIGHT, maxY - minY + 80 + Section.AUTO_PADDING),
      ),
    );
  } else {
    const defaultSize = new Vector(w ?? 320, h ?? 200);
    const defaultLoc =
      x !== undefined && y !== undefined
        ? new Vector(x, y)
        : typeof project.renderer?.getCoverWorldRectangle === "function"
          ? getViewportCenteredLocation(project, defaultSize)
          : new Vector(0, 0);
    rect = new Rectangle(defaultLoc, defaultSize);
  }

  const section = new Section(project, {
    text: title ?? "",
    collisionBox: new CollisionBox([rect]),
    color: color ? new Color(...(color as [number, number, number, number])) : Color.Transparent,
  });
  project.stageManager.add(section);
  if (childEntities.length > 0) {
    project.sectionInOutManager.goInSection(childEntities, section);
    section.adjustLocationAndSize();
  }
  return section;
}

function formatCreatedSectionResult(section: Section, references: AIObjectReferenceRegistry) {
  const finalRect = section.collisionBox.getRectangle();
  return {
    ref: references.getOrCreateRef(section),
    uuid: section.uuid,
    text: section.text,
    position: { x: finalRect.location.x, y: finalRect.location.y },
    size: { width: finalRect.size.x, height: finalRect.size.y },
    childRefs: section.children.map((c) => references.getOrCreateRef(c)),
  };
}

addExecutor("create_section", () => (project, spec, references) => {
  const section = createSingleSection(project, spec, references);
  project.stageManager.updateReferences();
  project.historyManager.recordStep();
  return formatCreatedSectionResult(section, references);
});

addExecutor("create_sections", () => (project, { sections }, references) => {
  const created = (sections as SectionCreateSpec[]).map((spec) => createSingleSection(project, spec, references));
  project.stageManager.updateReferences();
  project.historyManager.recordStep();
  return {
    createdCount: created.length,
    sections: created.map((section) => formatCreatedSectionResult(section, references)),
  };
});

addExecutor(
  "edit_section",
  () =>
    (project, { ref, title, color, isCollapsed, locked, addChildRefs, removeChildRefs }, references) => {
      const section = references.resolve(ref, "node");
      if (!(section instanceof Section)) {
        return {
          success: false,
          error: { code: "wrong_node_type", ref, expected: "Section", actual: section.constructor.name },
        };
      }

      if (title !== undefined && title !== section.text) {
        section.rename(title);
      }
      if (color !== undefined) {
        section.color = new Color(...(color as [number, number, number, number]));
        project.docCommandBus?.markStyleDirty(section);
      }
      if (isCollapsed !== undefined && isCollapsed !== section.isCollapsed) {
        section.isCollapsed = isCollapsed;
        project.docCommandBus?.markCollapseDirty(section);
      }
      if (locked !== undefined && locked !== section.locked) {
        section.locked = locked;
        project.docCommandBus?.markStyleDirty(section);
      }

      if (Array.isArray(removeChildRefs) && removeChildRefs.length > 0) {
        const toRemove = removeChildRefs
          .map((r: string) => references.resolve(r, "node"))
          .filter((e): e is Entity => e instanceof Entity);
        if (toRemove.length > 0) {
          project.sectionInOutManager.goOutSection(toRemove, section);
        }
      }
      if (Array.isArray(addChildRefs) && addChildRefs.length > 0) {
        const toAdd = addChildRefs
          .map((r: string) => references.resolve(r, "node"))
          .filter((e): e is Entity => e instanceof Entity && e !== section);
        if (toAdd.length > 0) {
          project.sectionInOutManager.goInSection(toAdd, section);
        }
      }

      section.adjustLocationAndSize();
      project.docCommandBus?.markGeometryDirty(section);
      project.stageManager.updateReferences();
      project.historyManager.recordStep();
      const finalRect = section.collisionBox.getRectangle();
      return {
        success: true,
        ref,
        text: section.text,
        isCollapsed: section.isCollapsed,
        locked: section.locked,
        position: { x: finalRect.location.x, y: finalRect.location.y },
        size: { width: finalRect.size.x, height: finalRect.size.y },
        childRefs: section.children.map((c) => references.getOrCreateRef(c)),
      };
    },
);

addExecutor("move_entities", () => (project, { moves, groupMoves, relative }, references) => {
  const touchedSections = new Set<Section>();
  let movedCount = 0;

  for (const item of moves ?? []) {
    const obj = references.resolve(item.ref, "node");
    if (!(obj instanceof Entity)) continue;
    if (relative) {
      obj.move(new Vector(item.x, item.y));
    } else {
      obj.moveTo(new Vector(item.x, item.y));
    }
    project.docCommandBus?.markGeometryDirty(obj);
    if (obj.parentSection) touchedSections.add(obj.parentSection);
    movedCount++;
  }

  for (const group of groupMoves ?? []) {
    const entitiesByUuid = new Map<string, Entity>();
    for (const ref of group.refs) {
      const obj = references.resolve(ref, "node");
      if (obj instanceof Entity) {
        entitiesByUuid.set(obj.uuid, obj);
      }
    }
    const entities = [...entitiesByUuid.values()];
    if (entities.length === 0) continue;

    let delta: Vector;
    if (relative) {
      delta = new Vector(group.x, group.y);
    } else {
      let minX = Infinity;
      let minY = Infinity;
      for (const ent of entities) {
        const rect = ent.collisionBox.getRectangle();
        minX = Math.min(minX, rect.left);
        minY = Math.min(minY, rect.top);
      }
      delta = new Vector(group.x - minX, group.y - minY);
    }

    for (const ent of entities) {
      ent.move(delta);
      project.docCommandBus?.markGeometryDirty(ent);
      if (ent.parentSection) touchedSections.add(ent.parentSection);
      movedCount++;
    }
  }

  for (const sec of touchedSections) {
    sec.adjustLocationAndSize();
    project.docCommandBus?.markGeometryDirty(sec);
  }
  if (movedCount > 0) {
    project.stageManager.updateReferences();
    project.historyManager.recordStep();
  }
  return { movedCount };
});

addExecutor("set_object_details", () => async (project, { ref, markdown }, references) => {
  const { DetailsManager } = await import("@/core/stage/stageObject/tools/entityDetailsManager");
  const obj = references.resolve(ref, "node");
  if (!(obj instanceof Entity)) {
    return {
      success: false,
      error: { code: "wrong_node_type", ref, expected: "Entity", actual: obj.constructor.name },
    };
  }
  const details = DetailsManager.markdownToDetails(markdown);
  obj.details = details;
  if (
    "adjustLocationAndSize" in obj &&
    typeof (obj as { adjustLocationAndSize?: () => void }).adjustLocationAndSize === "function"
  ) {
    (obj as { adjustLocationAndSize: () => void }).adjustLocationAndSize();
  }
  project.docCommandBus?.markSemanticDirty(obj);
  project.historyManager.recordStep();
  return {
    success: true,
    ref,
    detailsPlain: extractPlainTextFromDetails(details),
  };
});

addExecutor("get_viewport_state", () => (project) => {
  const viewRect = project.renderer.getCoverWorldRectangle();
  const visibleObjects = project.stageManager
    .getEntities()
    .filter((e) => e.collisionBox.getRectangle().isAbsoluteIn(viewRect)).length;
  return {
    cameraLocation: { x: project.camera.location.x, y: project.camera.location.y },
    currentScale: project.camera.currentScale,
    targetScale: project.camera.targetScale,
    viewportRect: {
      x: viewRect.location.x,
      y: viewRect.location.y,
      width: viewRect.size.x,
      height: viewRect.size.y,
    },
    visibleObjectCount: visibleObjects,
  };
});

addExecutor("set_viewport", () => (project, { centerX, centerY, scale, fitRefs, padding }, references) => {
  if (Array.isArray(fitRefs) && fitRefs.length > 0) {
    const rects = fitRefs.map((r: string) => references.resolve(r, "node").collisionBox.getRectangle());
    const pad = padding ?? 80;
    const minX = Math.min(...rects.map((r) => r.left)) - pad;
    const minY = Math.min(...rects.map((r) => r.top)) - pad;
    const maxX = Math.max(...rects.map((r) => r.right)) + pad;
    const maxY = Math.max(...rects.map((r) => r.bottom)) + pad;
    const fitRect = new Rectangle(
      new Vector(minX, minY),
      new Vector(Math.max(100, maxX - minX), Math.max(100, maxY - minY)),
    );
    project.camera.resetByRectangle(fitRect);
  } else {
    if (centerX !== undefined || centerY !== undefined) {
      const nextLoc = new Vector(centerX ?? project.camera.location.x, centerY ?? project.camera.location.y);
      project.camera.location = nextLoc.clone();
      project.camera.targetLocationByScale = nextLoc.clone();
    }
    if (scale !== undefined) {
      project.camera.targetScale = scale;
      project.camera.currentScale = scale;
    }
  }
  const viewRect = project.renderer.getCoverWorldRectangle();
  return {
    cameraLocation: { x: project.camera.location.x, y: project.camera.location.y },
    currentScale: project.camera.currentScale,
    targetScale: project.camera.targetScale,
    viewportRect: {
      x: viewRect.location.x,
      y: viewRect.location.y,
      width: viewRect.size.x,
      height: viewRect.size.y,
    },
  };
});

addExecutor(
  "capture_canvas_image",
  () =>
    (project, { scope, refs, bounds, padding, maxDimension, format }, references) => {
      const originalCanvas = project.canvas?.element;
      if (!originalCanvas || typeof document === "undefined") {
        return { success: false, error: "Canvas element is unavailable in this runtime" };
      }
      const maxDim = maxDimension ?? 2048;
      const pad = padding ?? 60;
      const imageFormat = format === "jpeg" ? "jpeg" : format === "webp" ? "webp" : "png";
      const mimeType = `image/${imageFormat}`;

      let targetRect: Rectangle;
      let isExplicitOrFullRange = false;
      if (Array.isArray(refs) && refs.length > 0) {
        isExplicitOrFullRange = true;
        const rects = refs.map((r: string) => references.resolve(r, "node").collisionBox.getRectangle());
        const minX = Math.min(...rects.map((r) => r.left)) - pad;
        const minY = Math.min(...rects.map((r) => r.top)) - pad;
        const maxX = Math.max(...rects.map((r) => r.right)) + pad;
        const maxY = Math.max(...rects.map((r) => r.bottom)) + pad;
        targetRect = new Rectangle(
          new Vector(minX, minY),
          new Vector(Math.max(64, maxX - minX), Math.max(64, maxY - minY)),
        );
      } else if (bounds) {
        isExplicitOrFullRange = true;
        targetRect = new Rectangle(
          new Vector(bounds.x - pad, bounds.y - pad),
          new Vector(bounds.width + pad * 2, bounds.height + pad * 2),
        );
      } else if (scope === "all") {
        const entities = project.stageManager.getEntities();
        if (entities.length > 0) {
          isExplicitOrFullRange = true;
          const rects = entities.map((entity) => entity.collisionBox.getRectangle());
          const minX = Math.min(...rects.map((r) => r.left)) - pad;
          const minY = Math.min(...rects.map((r) => r.top)) - pad;
          const maxX = Math.max(...rects.map((r) => r.right)) + pad;
          const maxY = Math.max(...rects.map((r) => r.bottom)) + pad;
          targetRect = new Rectangle(
            new Vector(minX, minY),
            new Vector(Math.max(64, maxX - minX), Math.max(64, maxY - minY)),
          );
        } else {
          targetRect = project.renderer.getCoverWorldRectangle();
        }
      } else {
        targetRect = project.renderer.getCoverWorldRectangle();
      }

      const scaleFactor = isExplicitOrFullRange
        ? Math.min(2, maxDim / targetRect.width, maxDim / targetRect.height)
        : project.camera.currentScale *
          Math.min(1, maxDim / Math.max(1, project.renderer.w), maxDim / Math.max(1, project.renderer.h));
      const canvasWidth = Math.max(1, Math.round(targetRect.width * scaleFactor));
      const canvasHeight = Math.max(1, Math.round(targetRect.height * scaleFactor));

      const tempCanvas = document.createElement("canvas");
      tempCanvas.width = canvasWidth;
      tempCanvas.height = canvasHeight;
      const tempCtx = tempCanvas.getContext("2d");
      if (!tempCtx) {
        tempCanvas.remove();
        return { success: false, error: "Failed to acquire 2D context for canvas capture" };
      }

      const originalCtx = project.canvas.ctx;
      const originalW = project.renderer.w;
      const originalH = project.renderer.h;
      const originalLoc = project.camera.location.clone();
      const originalTargetLoc = project.camera.targetLocationByScale.clone();
      const originalCurScale = project.camera.currentScale;
      const originalTargetScale = project.camera.targetScale;

      try {
        project.canvas.element = tempCanvas;
        project.canvas.ctx = tempCtx;
        project.renderer.w = canvasWidth;
        project.renderer.h = canvasHeight;
        project.camera.location = targetRect.center.clone();
        project.camera.targetLocationByScale = targetRect.center.clone();
        project.camera.currentScale = scaleFactor;
        project.camera.targetScale = scaleFactor;
        project.renderer.tick(true);
        const dataUrl = imageFormat === "png" ? tempCanvas.toDataURL("image/png") : tempCanvas.toDataURL(mimeType, 0.9);
        const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
        return {
          success: true,
          width: canvasWidth,
          height: canvasHeight,
          mimeType,
          worldBounds: {
            x: targetRect.location.x,
            y: targetRect.location.y,
            width: targetRect.size.x,
            height: targetRect.size.y,
          },
          base64,
        };
      } finally {
        project.canvas.element = originalCanvas;
        project.canvas.ctx = originalCtx;
        project.renderer.w = originalW;
        project.renderer.h = originalH;
        project.camera.location = originalLoc;
        project.camera.targetLocationByScale = originalTargetLoc;
        project.camera.currentScale = originalCurScale;
        project.camera.targetScale = originalTargetScale;
        tempCanvas.remove();
      }
    },
);

function resolveStageTableColumn(project: Project, columnKey: string) {
  const columns = project.stageTable.getColumns();
  let col = columns.find((c) => c.id === columnKey);
  if (!col) {
    const matches = columns.filter((c) => c.name === columnKey);
    if (matches.length === 1) col = matches[0];
    else if (matches.length > 1) {
      throw new Error(`Multiple columns share the name "${columnKey}"; pass column id instead.`);
    }
  }
  if (!col) throw new Error(`Table column not found: ${columnKey}`);
  return col;
}

function resolveStageTableCellInput(
  project: Project,
  colIdOrName: string,
  rawVal: TableCellValue,
  createMissingOptions: boolean,
): { colId: string; value: TableCellValue } {
  const col = resolveStageTableColumn(project, colIdOrName);
  if (col.protectedRole) throw new Error("受保护列：" + col.name);
  if (col.type === "formula") {
    throw new Error(`Cannot write directly to formula column "${col.name}"`);
  }
  if (rawVal === null || rawVal === "" || (Array.isArray(rawVal) && rawVal.length === 0)) {
    return { colId: col.id, value: null };
  }
  if (col.type === "select") {
    const token = String(rawVal).trim();
    const existing = (col.options ?? []).find((o) => o.id === token || o.name === token);
    if (existing) return { colId: col.id, value: existing.id };
    if (!createMissingOptions) throw new Error(`Option "${token}" not found in column "${col.name}"`);
    const created = project.stageTable.createOrGetSelectOption(col.id, token);
    return { colId: col.id, value: created ? created.id : token };
  }
  if (col.type === "multi_select") {
    const tokens = (Array.isArray(rawVal) ? rawVal : [rawVal]).map((v) => String(v).trim()).filter(Boolean);
    const ids: string[] = [];
    for (const token of tokens) {
      const existing = (col.options ?? []).find((o) => o.id === token || o.name === token);
      if (existing) {
        if (!ids.includes(existing.id)) ids.push(existing.id);
      } else {
        if (!createMissingOptions) throw new Error(`Option "${token}" not found in column "${col.name}"`);
        const created = project.stageTable.createOrGetSelectOption(col.id, token);
        if (created && !ids.includes(created.id)) ids.push(created.id);
      }
    }
    return { colId: col.id, value: ids };
  }
  if (col.type === "number") {
    const num = typeof rawVal === "number" ? rawVal : Number(rawVal);
    if (!Number.isFinite(num)) throw new Error(`Column "${col.name}" expects a finite number`);
    return { colId: col.id, value: num };
  }
  return { colId: col.id, value: String(rawVal) };
}

addExecutor("table_get_schema", () => (project) => ({
  activeViewId: project.table.activeViewId,
  systemColumnNames: project.table.systemColumnNames ?? {},
  columns: project.stageTable.getColumns(),
  views: project.stageTable.getViews(),
}));

addExecutor(
  "table_query_rows",
  () =>
    (
      project,
      { viewId, search, kind, offset = 0, limit = 100, includeDetails = false, includeRelations = true },
      references,
    ) => {
      project.stageTable.syncFormulaCacheFull?.({ persistToSqlite: false });
      const columns = project.stageTable.getColumns();
      const colById = new Map(columns.map((c) => [c.id, c]));
      const views = project.stageTable.getViews();
      const activeView =
        (viewId ? views.find((v) => v.id === viewId) : undefined) ?? project.stageTable.getActiveView();
      const needle = typeof search === "string" ? search.trim().toLowerCase() : "";

      const allRows = project.stageTable.getRows();
      const filtered = allRows.filter((row) => {
        if (kind && row.kind !== kind) return false;
        if (needle) {
          const detailsPlain = row.entity ? extractPlainTextFromDetails(row.entity.details).toLowerCase() : "";
          const hit =
            row.primaryText.toLowerCase().includes(needle) ||
            row.uuid.toLowerCase().includes(needle) ||
            detailsPlain.includes(needle) ||
            JSON.stringify(row.tableFields).toLowerCase().includes(needle);
          if (!hit) return false;
        }
        return true;
      });

      const sliced = filtered.slice(offset, offset + limit).map((row) => {
        const cellDisplay: Record<string, unknown> = {};
        for (const [colId, val] of Object.entries(row.tableFields)) {
          const col = colById.get(colId);
          if (col?.type === "select" && typeof val === "string") {
            const opt = col.options?.find((o) => o.id === val);
            cellDisplay[colId] = opt ? { id: opt.id, name: opt.name, color: opt.color } : val;
          } else if (col?.type === "multi_select" && Array.isArray(val)) {
            cellDisplay[colId] = val.map((id) => {
              const opt = col.options?.find((o) => o.id === id);
              return opt ? { id: opt.id, name: opt.name, color: opt.color } : { id, name: id };
            });
          } else {
            cellDisplay[colId] = val;
          }
        }
        const rect = row.entity?.collisionBox.getRectangle();
        return {
          uuid: row.uuid,
          ...(row.entity ? { ref: references.getOrCreateRef(row.entity) } : {}),
          kind: row.kind,
          primaryText: row.primaryText,
          ...(includeDetails && row.entity ? { detailsPlain: extractPlainTextFromDetails(row.entity.details) } : {}),
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
          ...(rect ? { position: { x: rect.location.x, y: rect.location.y, w: rect.size.x, h: rect.size.y } } : {}),
          images: row.images,
          ...(includeRelations
            ? {
                outer: row.outer,
                inner: row.inner,
                parents: row.parents,
                children: row.children,
              }
            : {}),
          cells: row.tableFields,
          cellDisplay,
          formulaValues: row.formulaValues,
        };
      });

      return {
        totalCount: filtered.length,
        offset,
        limit,
        returnedCount: sliced.length,
        activeView,
        columns,
        rows: sliced,
      };
    },
);

addExecutor("table_update_cells", () => (project, { updates: input, createMissingOptions = true }) => {
  const updates: { uuid: string; primaryText?: string; cells?: Record<string, TableCellValue> }[] = input;
  const resolvePatch = (cells: Record<string, TableCellValue>) => {
    const patch: Record<string, TableCellValue> = {};
    for (const [key, val] of Object.entries(cells)) {
      const resolved = resolveStageTableCellInput(project, key, val, createMissingOptions);
      patch[resolved.colId] = resolved.value;
    }
    return patch;
  };
  if (updates.length > 1 && updates.every((item) => item.primaryText === undefined)) {
    const patches = updates.map(({ uuid, cells }) => ({ uuid, patch: resolvePatch(cells ?? {}) }));
    const updatedUuids = project.stageTable.updateRowsCustomFields(patches);
    return { updatedCount: updatedUuids.length, updatedUuids };
  }
  const updatedUuids: string[] = [];
  for (const item of updates) {
    let touched = false;
    if (item.primaryText !== undefined) {
      if (project.stageTable.updateRowPrimaryText(item.uuid, item.primaryText)) {
        touched = true;
      }
    }
    if (item.cells && typeof item.cells === "object") {
      if (project.stageTable.updateRowCustomFields(item.uuid, resolvePatch(item.cells))) {
        touched = true;
      }
    }
    if (touched) updatedUuids.push(item.uuid);
  }
  return { updatedCount: updatedUuids.length, updatedUuids };
});

addExecutor(
  "table_create_row",
  () =>
    (project, { primaryText = "", outerSectionUuid = null, cells = {}, createMissingOptions = true }, references) => {
      const resolvedFields: Record<string, TableCellValue> = {};
      for (const [key, val] of Object.entries(cells ?? {})) {
        const resolved = resolveStageTableCellInput(project, key, val as TableCellValue, createMissingOptions);
        resolvedFields[resolved.colId] = resolved.value;
      }
      const row = project.stageTable.createRow({
        text: primaryText,
        tableFields: resolvedFields,
        outerSectionUuid,
      });
      if (!row) {
        return { success: false, error: "Failed to create table row" };
      }
      return {
        uuid: row.uuid,
        ...(row.entity ? { ref: references.getOrCreateRef(row.entity) } : {}),
        primaryText: row.primaryText,
        cells: row.tableFields,
      };
    },
);

addExecutor("table_add_column", () => (project, { name, type, options, formula, format, width }) => {
  const col = project.stageTable.addCustomColumn({ name, type, formula, format });
  if (width !== undefined) {
    project.stageTable.setColumnWidth(col.id, width);
  }
  if ((type === "select" || type === "multi_select") && Array.isArray(options)) {
    for (const rawOpt of options) {
      const optName = typeof rawOpt === "string" ? rawOpt.trim() : rawOpt.name.trim();
      if (optName) project.stageTable.createOrGetSelectOption(col.id, optName);
    }
  }
  return { column: project.stageTable.getColumnSchema(col.id) ?? col };
});

addExecutor(
  "table_update_column",
  () =>
    (project, { columnId, name, width, format, formula, addOptions, renameOptions, removeOptionIds }) => {
      const col = resolveStageTableColumn(project, columnId);
      if (col.protectedRole) throw new Error("受保护列：" + col.name);
      if (name !== undefined || format !== undefined || formula !== undefined) {
        project.stageTable.updateColumn(col.id, { name, format, formula });
      }
      if (width !== undefined) {
        project.stageTable.setColumnWidth(col.id, width);
      }
      if (col.type === "select" || col.type === "multi_select") {
        if (Array.isArray(addOptions)) {
          for (const rawOpt of addOptions) {
            const optName = typeof rawOpt === "string" ? rawOpt.trim() : rawOpt.name.trim();
            if (optName) project.stageTable.createOrGetSelectOption(col.id, optName);
          }
        }
        const freshCol = project.stageTable.getColumnSchema(col.id);
        if (freshCol && (renameOptions || removeOptionIds)) {
          let nextOpts = [...(freshCol.options ?? [])];
          if (renameOptions) {
            nextOpts = nextOpts.map((o) =>
              renameOptions[o.id]
                ? { ...o, name: renameOptions[o.id] }
                : renameOptions[o.name]
                  ? { ...o, name: renameOptions[o.name] }
                  : o,
            );
          }
          if (Array.isArray(removeOptionIds) && removeOptionIds.length > 0) {
            const rmSet = new Set(removeOptionIds);
            nextOpts = nextOpts.filter((o) => !rmSet.has(o.id));
          }
          project.table = {
            ...project.table,
            columns: project.table.columns.map((c) => (c.id === col.id ? { ...c, options: nextOpts } : c)),
          };
          const updatedColIdx = project.table.columns.findIndex((c) => c.id === col.id);
          if (updatedColIdx !== -1 && project.docCommandBus) {
            project.docCommandBus.dispatchCommands(
              [
                {
                  type: "upsert_column",
                  column: serializeColumnToV3Record(project.table.columns[updatedColIdx], updatedColIdx),
                },
              ],
              { label: "table_update_column", recordHistory: false, emitStageCommit: false },
            );
          }
          project.stageTable.notifyChange({ emitSync: false });
        }
      }
      return { column: project.stageTable.getColumnSchema(col.id) };
    },
);

addExecutor("table_delete_column", () => (project, { columnId }) => {
  const col = resolveStageTableColumn(project, columnId);
  if (col.protectedRole) throw new Error("受保护列：" + col.name);
  const deleted = project.stageTable.deleteCustomColumn(col.id);
  if (!deleted) {
    return { success: false, error: `Cannot delete column "${col.name}" (${col.id})` };
  }
  return { deletedColumnId: col.id, deletedColumnName: col.name };
});

addExecutor("table_manage_view", () => (project, { action, viewId, name, type = "table", configPatch }) => {
  if (action === "create") {
    const view = project.stageTable.createView({ type, name });
    if (configPatch && typeof configPatch === "object") {
      project.stageTable.setActiveView(view.id);
      project.stageTable.updateActiveViewConfig(configPatch as never);
    }
    return { view: project.stageTable.getViews().find((v) => v.id === view.id) ?? view };
  }
  if (!viewId) throw new Error(`viewId is required for action "${action}"`);
  if (action === "set_active") {
    const ok = project.stageTable.setActiveView(viewId);
    if (!ok) throw new Error(`View not found: ${viewId}`);
    return { activeViewId: viewId };
  }
  if (action === "rename") {
    if (!name) throw new Error("name is required for rename");
    const ok = project.stageTable.renameView(viewId, name);
    if (!ok) throw new Error(`View not found: ${viewId}`);
    return { viewId, name };
  }
  if (action === "update_config") {
    project.stageTable.setActiveView(viewId);
    project.stageTable.updateActiveViewConfig((configPatch ?? {}) as never);
    return { view: project.stageTable.getViews().find((v) => v.id === viewId) };
  }
  if (action === "delete") {
    const ok = project.stageTable.deleteView(viewId);
    if (!ok) throw new Error(`Cannot delete view: ${viewId}`);
    return { deletedViewId: viewId };
  }
  throw new Error(`Unsupported action: ${action}`);
});

Object.freeze(builtInToolExecutorLoaders);
