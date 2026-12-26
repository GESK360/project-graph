// import { Section } from "@/core/stageObject/entity/Section";
// import { Entity } from "@/core/stageObject/StageEntity";
import { Project, service } from "@/core/Project";
import {
  getMindMapSide,
  isPersistentMindMapDragEnabled,
  mindMapPorts,
  reflowMindMapTreesForEntities,
} from "@/core/service/controlService/controller/concrete/MindMapDrag";
import { Settings } from "@/core/service/Settings";
import { Entity } from "@/core/stage/stageObject/abstract/StageEntity";
import { Edge } from "@/core/stage/stageObject/association/Edge";
import { MultiTargetUndirectedEdge } from "@/core/stage/stageObject/association/MutiTargetUndirectedEdge";
import { SyncAssociation } from "@/core/stage/stageObject/association/SyncAssociation";
import type { LineEdge } from "@/core/stage/stageObject/association/LineEdge";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { HeaderTableNode } from "@/core/stage/stageObject/entity/HeaderTableNode";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { ConnectPoint } from "@/core/stage/stageObject/entity/ConnectPoint";
import { CollisionBox } from "@/core/stage/stageObject/collisionBox/collisionBox";
import { toast } from "sonner";
import { v4 } from "uuid";
import { Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import { ConnectableEntity } from "../../stageObject/abstract/ConnectableEntity";
import { SoundService } from "@/core/service/feedbackService/SoundService";

/**
 * 管理所有东西进出StageSection的逻辑
 */
@service("sectionPackManager")
export class SectionPackManager {
  constructor(private readonly project: Project) {}

  convertNodes(
    nodes: (TextNode | Section | HeaderTableNode)[],
    kind: "normalNode" | "sectionNode" | "headerGrid",
    label: string,
  ) {
    const { stageManager: stage, sectionInOutManager: parents, docCommandBus: bus } = this.project;
    let changed = false;
    for (const node of [...nodes].sort((a, b) => b.sectionDepth - a.sectionDepth)) {
      if (
        stage.get(node.uuid) !== node ||
        node.nearestLockedAncestorSection ||
        (node instanceof Section && (node.locked || node.gridCell || node.headerGrid))
      )
        continue;
      if (
        (kind === "normalNode" && node instanceof TextNode) ||
        (kind === "sectionNode" && node instanceof Section) ||
        (kind === "headerGrid" && (node instanceof HeaderTableNode || stage.tableFor(node)))
      )
        continue;
      const parent = node.parentSection;
      const rect = node.collisionBox.getRectangle();
      const common = {
        uuid: node.uuid,
        text: node instanceof HeaderTableNode ? node.grid.title : node.text,
        collisionBox: new CollisionBox([new Rectangle(rect.location.clone(), rect.size.clone())]),
        color: node instanceof HeaderTableNode ? undefined : node.color,
        details: node.details,
        createdAt: node.createdAt,
        updatedAt: node.updatedAt,
        tableFields: node.tableFields,
        outlineMarked: node.outlineMarked,
        outlineOrder: node.outlineOrder,
        spacedRepetitionMarked: node.spacedRepetitionMarked,
        borderStyle: node.borderStyle,
      };
      const children =
        node instanceof Section
          ? [...node.children]
          : node instanceof HeaderTableNode
            ? node.grid.members
                .map((m) => stage.get(m.uuid))
                .filter((c): c is Entity => c instanceof Entity && c !== node)
            : [];
      if (node instanceof Section) {
        for (const child of children) {
          parents.entityDropParent(child);
          if (parent) parents.attachEntityToSection(child, parent);
          stage.tableFor(node)?.inheritCell(node, child);
        }
      }
      const next =
        kind === "normalNode"
          ? new TextNode(this.project, common)
          : kind === "sectionNode"
            ? new Section(this.project, common)
            : new HeaderTableNode(this.project, {
                ...common,
                origin: rect.location.clone(),
                grid: { title: common.text, borderStyle: common.borderStyle },
              });
      if (next instanceof HeaderTableNode) {
        Object.assign(next, {
          details: common.details,
          tableFields: common.tableFields,
          outlineMarked: common.outlineMarked,
          spacedRepetitionMarked: common.spacedRepetitionMarked,
          outlineOrder: common.outlineOrder,
        });
      }
      next.isSelected = node.isSelected;
      stage.replaceStageObject(node, next);
      if (parent) {
        parent.children = parent.children.map((child) => (child === node ? next : child));
        next.parentSection = parent;
      }
      this.reconnect(node, next);
      if (next instanceof Section) {
        for (const child of children) parents.attachEntityToSection(child, next);
        next.adjustLocationAndSize();
      } else if (next instanceof HeaderTableNode) {
        next.fitHeader({ row: 0, column: 0 });
        for (const child of children) {
          if (child instanceof HeaderTableNode || stage.tableFor(child)) continue;
          next.grid.members.push({ row: 1, column: 1, uuid: child.uuid });
        }
        next.fitContents();
      }
      bus?.markSemanticDirty(next);
      changed = true;
    }
    if (!changed) return;
    stage.updateReferences();
    this.project.historyManager.recordStep(label);
  }

  private reconnect(from: ConnectableEntity, to: ConnectableEntity) {
    for (const edge of this.project.stageManager.getIncidentAssociations(from.uuid)) {
      if (edge instanceof Edge) {
        if (edge.target.uuid === from.uuid) edge.target = to;
        if (edge.source.uuid === from.uuid) edge.source = to;
      } else if (edge instanceof MultiTargetUndirectedEdge || edge instanceof SyncAssociation) {
        for (let i = 0; i < edge.associationList.length; i++) {
          if (edge.associationList[i].uuid === from.uuid) edge.associationList[i] = to;
        }
      }
    }
  }

  private collectPreviousCenters(sections: Section[]): Map<string, Vector> {
    const previousCenters = new Map<string, Vector>();
    for (const section of sections) {
      for (let current: Section | null = section; current; current = current.parentSection) {
        if (!previousCenters.has(current.uuid)) {
          previousCenters.set(current.uuid, current.collisionBox.getRectangle().center);
        }
      }
    }
    return previousCenters;
  }

  /** 折叠起来 */
  packSection(): void {
    const sections = this.project.stageManager.getSections().filter((section) => section.isSelected);
    const previousCenters = this.collectPreviousCenters(sections);
    for (const section of sections) {
      this.modifyHiddenDfs(section, true);
      section.isCollapsed = true;
      this.project.docCommandBus?.markCollapseDirty(section);
    }
    this.project.stageManager.updateReferences();
    // 折叠后，对有连线的分组框触发所在节点树的格式化
    this.autoLayoutConnectedSections(sections, previousCenters);
  }

  /**
   * 由于复层折叠，引起所有子节点的被隐藏状态发生改变
   * @param section
   * @param isCollapsed
   */
  private modifyHiddenDfs(section: Section, isCollapsed: boolean) {
    for (const childEntity of section.children) {
      childEntity.isHiddenBySectionCollapse = isCollapsed;
      if (isCollapsed) {
        childEntity.isSelected = false;
      }
      if (childEntity instanceof Section) {
        if (isCollapsed) {
          // 折叠：无论内层状态如何，所有后代都隐藏
          this.modifyHiddenDfs(childEntity, true);
        } else if (!childEntity.isCollapsed) {
          // 展开：内层未折叠才继续向下展开，内层已折叠则停止
          this.modifyHiddenDfs(childEntity, false);
        }
      }
    }
  }

  /** 展开 */
  unpackSection(): void {
    const sections = this.project.stageManager.getSections().filter((section) => section.isSelected);
    const previousCenters = this.collectPreviousCenters(sections);
    for (const section of sections) {
      this.modifyHiddenDfs(section, false);
      section.isCollapsed = false;
      this.project.docCommandBus?.markCollapseDirty(section);
    }
    this.project.stageManager.updateReferences();
    // 展开后，对有连线的分组框触发所在节点树的格式化
    this.autoLayoutConnectedSections(sections, previousCenters);
  }

  toggleSectionCollapse(section: Section): void {
    if (section.children.length === 0) {
      return;
    }
    const previousCenters = this.collectPreviousCenters([section]);
    if (section.isCollapsed) {
      this.modifyHiddenDfs(section, false);
      section.isCollapsed = false;
      this.project.docCommandBus?.markCollapseDirty(section);
    } else {
      this.modifyHiddenDfs(section, true);
      section.isCollapsed = true;
      this.project.docCommandBus?.markCollapseDirty(section);
    }
    this.project.stageManager.updateReferences();
    this.autoLayoutConnectedSections([section], previousCenters);
  }

  /**
   * 对所有选中的、且有连线的分组框，触发其所在节点树的格式化布局。
   * 用于折叠/展开后自动重排树形结构。
   */
  private autoLayoutConnectedSections(
    sections = this.project.stageManager.getSections().filter((section) => section.isSelected),
    previousCenters?: Map<string, Vector>,
  ): void {
    if (sections.length === 0) {
      return;
    }
    if (isPersistentMindMapDragEnabled()) {
      reflowMindMapTreesForEntities(this.project, sections, previousCenters);
      return;
    }
    if (!Settings.autoLayoutWhenSectionCollapseToggle) {
      return;
    }
    for (const section of sections) {
      const hasEdges =
        this.project.graphMethods.getIncomingEdges(section).length > 0 ||
        this.project.graphMethods.getOutgoingEdges(section).length > 0;
      if (!hasEdges) {
        continue;
      }
      const roots = this.project.graphMethods.getRoots(section, true);
      if (roots.length === 1) {
        this.project.autoAlign.autoLayoutSelectedFastTreeMode(roots[0], previousCenters);
      }
    }
  }

  switchCollapse(): void {
    for (const section of this.project.stageManager.getSections()) {
      if (!section.isSelected) {
        continue;
      }
      if (section.isCollapsed) {
        this.unpackSection();
      } else {
        this.packSection();
      }
    }
  }

  /**
   * 将所有选中的节点当场转换成Section
   */
  textNodeToSection(): void {
    for (const textNode of this.project.stageManager.getTextNodes()) {
      if (!textNode.isSelected) {
        continue;
      }
      this.targetTextNodeToSection(textNode, false, true);
    }
    this.project.historyManager.recordStep();
  }

  /**
   * 将节点树转换成嵌套集合 （递归的）
   */
  textNodeTreeToSection(rootNode: TextNode): void {
    if (!this.project.graphMethods.isTree(rootNode)) {
      toast.error("请选择一个树状结构的节点作为根节点");
      return;
    }
    const dfs = (node: TextNode, isRoot: boolean = false): Section | TextNode => {
      const childNodes = this.project.graphMethods.nodeChildrenArray(node).filter((node) => node instanceof TextNode);
      if (childNodes.length === 0) {
        return node;
      }
      const childEntityList = [];
      for (const childNode of childNodes) {
        const transEntity = dfs(childNode);
        childEntityList.push(transEntity);

        const edges = this.project.graphMethods.getEdgesBetween(node, childNode);
        for (const edge of edges) {
          // 直接调用底层方法，避免每次 deleteEdge 都触发 recordStep
          this.project.deleteManager.deleteEdge(edge);
        }
      }
      const section = this.targetTextNodeToSection(node, !isRoot, false, true);

      this.project.sectionInOutManager.goInSection(childEntityList, section);
      return section;
    };
    dfs(rootNode, true);
    this.project.historyManager.recordStep();
  }

  /**
   * 非递归的 将节点树转换成嵌套集合
   * @param rootNode
   */
  textNodeTreeToSectionNoDeep(rootNode: TextNode): void {
    if (!this.project.graphMethods.isTree(rootNode)) {
      toast.error("请选择一个树状结构的节点作为根节点");
      return;
    }
    const childNodes = this.project.graphMethods.nodeChildrenArray(rootNode).filter((node) => node instanceof TextNode);
    const childSets = this.project.graphMethods.getSuccessorSet(rootNode, true);
    if (childNodes.length === 0) {
      return;
    }

    for (const childNode of childNodes) {
      const edges = this.project.graphMethods.getEdgesBetween(rootNode, childNode);
      for (const edge of edges) {
        // 直接调用底层方法，避免每次 deleteEdge 都触发 recordStep
        this.project.deleteManager.deleteEdge(edge);
      }
    }
    const section = this.targetTextNodeToSection(rootNode, false, false, true);
    const rootNodeFatherSection = rootNode.parentSection;
    if (rootNodeFatherSection) {
      this.project.sectionInOutManager.goOutSection(childSets, rootNodeFatherSection);
    }
    this.project.sectionInOutManager.goInSection(childSets, section);
    this.project.historyManager.recordStep();
  }

  /**
   * 将指定的文本节点转换成Section，自动删除原来的TextNode
   * @param textNode 要转换的节点
   * @param ignoreEdges 是否忽略边的影响
   * @param addConnectPoints 是否添加质点
   * @param skipHistory 是否跳过历史记录（由调用方统一记录，避免产生多个历史步骤）
   */
  targetTextNodeToSection(
    textNode: TextNode,
    ignoreEdges: boolean = false,
    addConnectPoints: boolean = false,
    skipHistory: boolean = false,
  ): Section {
    // 获取这个节点的父级Section
    const fatherSection = textNode.parentSection;
    const newSection = new Section(this.project, {
      uuid: textNode.uuid,
      text: textNode.text,
      collisionBox: textNode.collisionBox,
      color: textNode.color,
      details: textNode.details,
      borderStyle: Settings.sectionInitBorderStyle,
      createdAt: textNode.createdAt,
      updatedAt: textNode.updatedAt,
      tableFields: textNode.tableFields,
      outlineMarked: textNode.outlineMarked,
      spacedRepetitionMarked: textNode.spacedRepetitionMarked,
      outlineOrder: textNode.outlineOrder,
    });
    newSection.adjustLocationAndSize();

    // 原地替换原来的 textNode，保持 UUID 与表格行身份一致
    this.project.stageManager.replaceStageObject(textNode, newSection);
    if (fatherSection) {
      const childIdx = fatherSection.children.indexOf(textNode);
      if (childIdx !== -1) {
        fatherSection.children[childIdx] = newSection;
      } else {
        this.project.sectionInOutManager.attachEntityToSection(newSection, fatherSection);
      }
      newSection.parentSection = fatherSection;
    }

    // 创建左上角和右下角的质点
    if (addConnectPoints) {
      const radius = ConnectPoint.CONNECT_POINT_SHRINK_RADIUS;
      const sectionRectangle = newSection.collisionBox.getRectangle();

      // 左上角质点
      const topLeftLocation = sectionRectangle.location.clone();
      const topLeftCollisionBox = new CollisionBox([new Rectangle(topLeftLocation, Vector.same(radius * 2))]);
      const topLeftPoint = new ConnectPoint(this.project, {
        collisionBox: topLeftCollisionBox,
      });

      // 右下角质点
      const bottomRightLocation = sectionRectangle.location
        .clone()
        .add(new Vector(sectionRectangle.size.x - radius * 2, sectionRectangle.size.y - radius * 2));
      const bottomRightCollisionBox = new CollisionBox([new Rectangle(bottomRightLocation, Vector.same(radius * 2))]);
      const bottomRightPoint = new ConnectPoint(this.project, {
        collisionBox: bottomRightCollisionBox,
      });

      // 将质点添加到舞台
      this.project.stageManager.add(topLeftPoint, true);
      this.project.stageManager.add(bottomRightPoint, true);

      // 将质点放入Section
      this.project.sectionInOutManager.goInSection([topLeftPoint, bottomRightPoint], newSection);
    }

    if (!ignoreEdges) {
      this.reconnect(textNode, newSection);
    } else {
      // ignoreEdges 为 true 时清理关联到原 textNode 的边
      for (const edge of [...this.project.stageManager.getAssociations()]) {
        if (edge instanceof Edge && (edge.source === textNode || edge.target === textNode)) {
          this.project.stageManager.delete(edge);
        }
      }
    }
    this.project.stageManager.updateReferences();
    // 更新section的碰撞箱
    newSection.adjustLocationAndSize();
    if (!skipHistory) {
      this.project.historyManager.recordStep();
    }
    return newSection;
  }

  /**
   * 拆包操作
   */
  unpackSelectedSections() {
    const selectedSections = this.project.stageManager.getSelectedEntities();
    const parentSections = selectedSections
      .filter((entity): entity is Section => entity instanceof Section)
      .map((sec) => sec.parentSection)
      .filter((parent): parent is Section => Boolean(parent));
    const previousCenters = new Map<string, Vector>(
      parentSections.map((sec) => [sec.uuid, sec.collisionBox.getRectangle().center]),
    );
    this.unpackSections(selectedSections);
    if (parentSections.length > 0 && isPersistentMindMapDragEnabled()) {
      reflowMindMapTreesForEntities(this.project, parentSections, previousCenters);
    }
    this.project.historyManager.recordStep();
  }

  /**
   * 打包的反操作：拆包
   * @param entities 要拆包的实体
   * 如果选择了section内部一层的实体，则父section脱离剥皮，变成一个textNode
   * 如果选择的是一个section，则其本身脱离剥皮，变成一个textNode，内部内容掉落出来。
   */
  private unpackSections(entities: Entity[]) {
    if (entities.length === 0) return;
    // 目前先仅支持选中section后再进行拆包操作
    const sections = entities.filter((entity) => entity instanceof Section);
    if (sections.length === 0) {
      toast.error("请选择一个section");
      return;
    }
    for (const section of sections) {
      const currentSectionFather = section.parentSection;
      // 生成一个textnode
      const sectionLocation = section.collisionBox.getRectangle().location;
      const textNode = new TextNode(this.project, {
        uuid: v4(),
        text: section.text,
        details: section.details,
        collisionBox: new CollisionBox([new Rectangle(sectionLocation.clone(), Vector.getZero())]),
        color: section.color.clone(),
        borderStyle: section.borderStyle,
        createdAt: section.createdAt,
        updatedAt: section.updatedAt,
        tableFields: section.tableFields,
        outlineMarked: section.outlineMarked,
        spacedRepetitionMarked: section.spacedRepetitionMarked,
        outlineOrder: section.outlineOrder,
      });
      // 将textNode添加到舞台
      this.project.stageManager.add(textNode);
      // 将新的textnode添加到父section中
      if (currentSectionFather) {
        this.project.sectionInOutManager.goInSection([textNode], currentSectionFather);
      }
      // 将section的子节点添加到父section中
      if (currentSectionFather) {
        this.project.sectionInOutManager.goInSection(section.children, currentSectionFather);
      } else {
        this.project.sectionInOutManager.goInSections(section.children, []);
      }
      // 将section从舞台中删除
      this.project.stageManager.deleteEntities([section]);
    }
  }

  /** 将多个实体打包成一个section，并添加到舞台中 */
  async packEntityToSection(addEntities: Entity[], inheritBranchEdges = false): Promise<Section | undefined> {
    if (addEntities.length === 0) {
      return;
    }
    const selected = new Set(addEntities);
    addEntities = [...selected].filter((entity) => {
      for (let parent = entity.parentSection; parent; parent = parent.parentSection) {
        if (selected.has(parent)) return false;
      }
      return true;
    });
    // 检测父亲section是否是等同
    const firstParent = addEntities[0].parentSection;
    if (addEntities.length > 1) {
      let isAllSameFather = true;

      for (let i = 1; i < addEntities.length; i++) {
        if (addEntities[i].parentSection !== firstParent) {
          isAllSameFather = false;
          break;
        }
      }

      if (!isAllSameFather) {
        // 暂时不支持交叉section的创建
        toast.error("选中的实体不在同一层级下，暂时不鼓励交叉section的直接打包型创建");
        return;
      }
    }
    const section = Section.fromEntities(this.project, addEntities);
    let smartTitle = this.getSmartSectionTitle(addEntities);
    if (smartTitle.length > 10) {
      smartTitle = smartTitle.slice(0, 10) + "...";
    }
    section.rename(
      smartTitle.length > 0
        ? smartTitle
        : this.project.stageUtils.replaceAutoNameTemplate(Settings.autoNamerSectionTemplate, section),
    );
    if (firstParent) {
      for (const entity of addEntities) this.project.sectionInOutManager.entityDropParent(entity);
      this.project.sectionInOutManager.attachEntityToSection(section, firstParent);
    }
    // 改接的旧边需要重新索引，仅增量添加分组框不会更新旧端点。
    const rewired = inheritBranchEdges && this.inheritBoundaryBranchEdges(section);
    this.project.stageManager.add(section, rewired);
    if (rewired) this.project.stageManager.updateReferences();

    return section;
  }

  private inheritBoundaryBranchEdges(section: Section) {
    const descendants = new Set<Entity>();
    const collect = (entity: Entity) => {
      if (descendants.has(entity)) return;
      descendants.add(entity);
      if (entity instanceof Section) entity.children.forEach(collect);
    };
    section.children.forEach(collect);

    const { stageManager } = this.project;
    const incomingByPort = new Map<string, { edge: LineEdge; labels: Set<string> }>();
    const duplicateIncoming: LineEdge[] = [];
    let rewired = false;
    for (const edge of stageManager.getLineEdges()) {
      const sourceInside = descendants.has(edge.source);
      const targetInside = descendants.has(edge.target);
      if (sourceInside === targetInside || edge.lineType === "dashed") continue;
      rewired = true;

      const insideRate = sourceInside ? edge.sourceRectangleRate : edge.targetRectangleRate;
      const outsideRate = sourceInside ? edge.targetRectangleRate : edge.sourceRectangleRate;
      const insideNormal = Edge.getNormalVectorByRate(insideRate);
      const outsideNormal = Edge.getNormalVectorByRate(outsideRate);
      const towardsTarget = edge.targetLocation.subtract(edge.sourceLocation);
      const direction = insideNormal ?? outsideNormal?.multiply(-1) ?? towardsTarget.multiply(sourceInside ? 1 : -1);
      const sectionSide = getMindMapSide(direction);
      const { source: sectionPort, target: oppositePort } = mindMapPorts[sectionSide];
      const outsideAtCenter = outsideRate.x === 0.5 && outsideRate.y === 0.5;

      if (sourceInside) {
        edge.source = section;
        edge.sourceRectangleRate = sectionPort.clone();
        if (outsideAtCenter) edge.targetRectangleRate = oppositePort.clone();
        continue;
      }

      edge.target = section;
      edge.targetRectangleRate = sectionPort.clone();
      if (outsideAtCenter) edge.sourceRectangleRate = oppositePort.clone();

      const sourceRate = edge.sourceRectangleRate;
      const sourceNormal = Edge.getNormalVectorByRate(sourceRate);
      const sourcePort = sourceNormal ? getMindMapSide(sourceNormal) : `${sourceRate.x},${sourceRate.y}`;
      const key = `${edge.source.uuid}|${sourcePort}|${sectionSide}`;
      const incoming = incomingByPort.get(key);
      if (!incoming) {
        incomingByPort.set(key, { edge, labels: new Set(edge.text ? [edge.text] : []) });
        continue;
      }
      if (edge.text) incoming.labels.add(edge.text);
      incoming.edge.isBranchCollapsed &&= edge.isBranchCollapsed;
      duplicateIncoming.push(edge);
    }
    for (const edge of duplicateIncoming) stageManager.delete(edge);
    for (const { edge, labels } of incomingByPort.values()) {
      const text = [...labels].join("\n");
      if (text !== edge.text) edge.rename(text);
    }
    return rewired;
  }

  /**
   * 从框选区域创建Section，并在左上角和右下角添加质点
   */
  createSectionFromSelectionRectangle(): Section | undefined {
    const rectangleSelect = this.project.rectangleSelect;
    const selectionRectangle = rectangleSelect.getRectangle();

    if (!selectionRectangle) {
      return undefined;
    }

    // 创建空的Section
    const collisionBox = new CollisionBox([selectionRectangle.clone()]);
    const section = new Section(this.project, {
      text: "section",
      collisionBox: collisionBox,
      children: [],
      isCollapsed: false,
      locked: false,
      borderStyle: Settings.sectionInitBorderStyle,
    });

    // 创建左上角和右下角的质点
    const radius = ConnectPoint.CONNECT_POINT_SHRINK_RADIUS;

    // 左上角质点
    const topLeftLocation = selectionRectangle.location.clone();
    const topLeftCollisionBox = new CollisionBox([new Rectangle(topLeftLocation, Vector.same(radius * 2))]);
    const topLeftPoint = new ConnectPoint(this.project, {
      collisionBox: topLeftCollisionBox,
    });

    // 右下角质点
    const bottomRightLocation = selectionRectangle.location
      .clone()
      .add(new Vector(selectionRectangle.size.x - radius * 2, selectionRectangle.size.y - radius * 2));
    const bottomRightCollisionBox = new CollisionBox([new Rectangle(bottomRightLocation, Vector.same(radius * 2))]);
    const bottomRightPoint = new ConnectPoint(this.project, {
      collisionBox: bottomRightCollisionBox,
    });

    // 将质点添加到舞台
    this.project.stageManager.add(topLeftPoint, true);
    this.project.stageManager.add(bottomRightPoint, true);

    // 将Section添加到舞台
    this.project.stageManager.add(section);
    // 重命名 Section
    // 此处未生效，以后再排查
    // setTimeout(() => {
    //   this.project.stageUtils.replaceAutoNameTemplate(Settings.autoNamerSectionTemplate, section);
    // });

    // 将质点放入Section
    this.project.stageManager.goInSection([topLeftPoint, bottomRightPoint], section);

    // 清空矩形框
    rectangleSelect.shutDown();

    // 记录历史步骤
    this.project.historyManager.recordStep();

    return section;
  }

  /**
   * 将选中的实体打包成Section
   */
  async packSelectedEntitiesToSection(): Promise<Section | undefined> {
    const selectedEntities = this.project.stageManager.getEntities().filter((entity) => entity.isSelected);
    if (selectedEntities.length > 0) {
      const section = await this.packEntityToSection(selectedEntities, isPersistentMindMapDragEnabled());
      SoundService.play.packEntityToSectionSoundFile();
      return section;
    }
    return undefined;
  }

  /**
   * 获取一个智能的Section标题，如果Section内是树形结构
   * @param addEntities
   * @returns
   */
  private getSmartSectionTitle(addEntities: Entity[]): string {
    // 只看所有的可连接节点，涂鸦之类的直接忽略
    const connectableEntities = addEntities.filter((e) => e instanceof ConnectableEntity);
    if (connectableEntities.length === 0) return "";

    const root = this.project.graphMethods.getTreeRootByNodes(connectableEntities);
    if (!root || !(root instanceof TextNode)) return "";
    return root.text;
  }
}
