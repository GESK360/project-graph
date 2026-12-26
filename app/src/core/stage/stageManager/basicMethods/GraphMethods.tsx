import { Project, service } from "@/core/Project";
import { ConnectableEntity } from "@/core/stage/stageObject/abstract/ConnectableEntity";
import { Edge } from "@/core/stage/stageObject/association/Edge";
import { LineEdge } from "@/core/stage/stageObject/association/LineEdge";
import { MultiTargetUndirectedEdge } from "../../stageObject/association/MutiTargetUndirectedEdge";
import { TextNode } from "../../stageObject/entity/TextNode";

/**
 * 树形结构检测结果
 */
export interface TreeValidationResult {
  isValid: boolean;
  issues: TreeIssue[];
}

/**
 * 树形结构问题类型
 */
export type TreeIssueType = "selfLoop" | "cycle" | "diamond" | "overlappingEdges";

/**
 * 树形结构问题
 */
export interface TreeIssue {
  type: TreeIssueType;
  message: string;
  nodes?: ConnectableEntity[];
  edges?: Edge[];
}

@service("graphMethods")
export class GraphMethods {
  constructor(protected readonly project: Project) {}

  isTree(node: ConnectableEntity, skipDashed = false): boolean {
    const visited = new Set<string>([node.uuid]);
    const stack = [node];
    while (stack.length) {
      for (const child of this.nodeChildrenArray(stack.pop()!, skipDashed)) {
        if (visited.has(child.uuid)) return false;
        visited.add(child.uuid);
        stack.push(child);
      }
    }
    return true;
  }

  /**
   * 获取节点的显示文本（最多5个字符，溢出用省略号）
   */
  private getNodeDisplayName(node: ConnectableEntity): string {
    if (node instanceof TextNode) {
      const text = node.text || "未命名";
      return text.length > 5 ? text.slice(0, 5) + "..." : text;
    }
    return "节点";
  }

  /**
   * 详细检测树形结构问题
   * @param rootNode 根节点
   * @param skipDashed 是否跳过虚线边
   * @returns 检测结果，包含所有发现的问题
   */
  validateTreeStructure(rootNode: ConnectableEntity, skipDashed = false): TreeValidationResult {
    const issues: TreeIssue[] = [];
    const nodes = new Map<string, ConnectableEntity>();
    const pathIndex = new Map<string, number>();
    const stack: { node: ConnectableEntity; children: ConnectableEntity[]; next: number }[] = [];
    const cycles: TreeIssue[] = [];
    const enter = (node: ConnectableEntity) => {
      nodes.set(node.uuid, node);
      pathIndex.set(node.uuid, stack.length);
      stack.push({ node, children: this.nodeChildrenArray(node, skipDashed), next: 0 });
    };
    enter(rootNode);
    while (stack.length) {
      const frame = stack[stack.length - 1];
      if (frame.next === frame.children.length) {
        pathIndex.delete(frame.node.uuid);
        stack.pop();
        continue;
      }
      const child = frame.children[frame.next++];
      const start = pathIndex.get(child.uuid);
      if (start !== undefined) {
        const cycle = stack.slice(start).map((entry) => entry.node);
        cycle.push(child);
        const names = cycle.map((node) => `"${this.getNodeDisplayName(node)}"`).join(" → ");
        cycles.push({ type: "cycle", message: `存在环路: ${names}`, nodes: cycle });
      } else if (!nodes.has(child.uuid)) {
        enter(child);
      }
    }

    for (const node of nodes.values()) {
      const selfLoopEdges = this.edgeChildrenArray(node).filter(
        (edge) => edge.target.uuid === node.uuid && !(skipDashed && edge.lineType === "dashed"),
      );
      if (selfLoopEdges.length > 0) {
        issues.push({
          type: "selfLoop",
          message: `节点 "${this.getNodeDisplayName(node)}" 存在自环`,
          nodes: [node],
          edges: selfLoopEdges,
        });
      }
    }

    for (const node of nodes.values()) {
      const edgesByTarget = new Map<string, Edge[]>();
      for (const edge of this.getOutgoingEdges(node)) {
        if (skipDashed && "lineType" in edge && edge.lineType === "dashed") continue;
        const targetId = edge.target.uuid;
        if (!nodes.has(targetId)) continue;
        const edges = edgesByTarget.get(targetId);
        if (edges) edges.push(edge);
        else edgesByTarget.set(targetId, [edge]);
      }

      for (const [targetId, edges] of edgesByTarget) {
        if (edges.length < 2) continue;
        const targetNode = nodes.get(targetId)!;
        issues.push({
          type: "overlappingEdges",
          message: `节点 "${this.getNodeDisplayName(node)}" 和 "${this.getNodeDisplayName(targetNode)}" 之间存在 ${edges.length} 条重叠的边`,
          nodes: [node, targetNode],
          edges,
        });
      }
    }

    for (const cycle of cycles) issues.push(cycle);
    for (const node of nodes.values()) {
      if (node.uuid === rootNode.uuid) continue;
      const parents = new Set(this.nodeParentArray(node, skipDashed).filter((parent) => nodes.has(parent.uuid)));
      if (parents.size > 1) {
        const parentNames = Array.from(parents, (p) => `"${this.getNodeDisplayName(p)}"`).join(", ");
        issues.push({
          type: "diamond",
          message: `节点 "${this.getNodeDisplayName(node)}" 有多个父节点: ${parentNames}，形成菱形结构`,
          nodes: [node, ...parents],
        });
      }
    }

    return {
      isValid: issues.length === 0,
      issues,
    };
  }

  /** 获取节点连接的子节点数组，未排除自环 */
  nodeChildrenArray(node: ConnectableEntity, skipDashed = false): ConnectableEntity[] {
    const res: ConnectableEntity[] = [];
    for (const edge of this.project.stageManager.getIncidentAssociations(node.uuid)) {
      if (!(edge instanceof LineEdge)) continue;
      if (skipDashed && edge.lineType === "dashed") continue;
      if (edge.source.uuid === node.uuid) {
        res.push(edge.target);
      }
    }
    return res;
  }

  /**
   * 获取一个节点的所有父亲节点，排除自环
   */
  nodeParentArray(node: ConnectableEntity, skipDashed = false): ConnectableEntity[] {
    const res: ConnectableEntity[] = [];
    for (const edge of this.project.stageManager.getIncidentAssociations(node.uuid)) {
      if (!(edge instanceof LineEdge)) continue;
      if (skipDashed && edge.lineType === "dashed") continue;
      if (edge.target.uuid === node.uuid && edge.target.uuid !== edge.source.uuid) {
        res.push(edge.source);
      }
    }
    return res;
  }

  edgeChildrenArray(node: ConnectableEntity): LineEdge[] {
    return this.project.stageManager
      .getIncidentAssociations(node.uuid)
      .filter((edge): edge is LineEdge => edge instanceof LineEdge && edge.source.uuid === node.uuid);
  }

  edgeParentArray(node: ConnectableEntity): LineEdge[] {
    return this.project.stageManager
      .getIncidentAssociations(node.uuid)
      .filter((edge): edge is LineEdge => edge instanceof LineEdge && edge.target.uuid === node.uuid);
  }

  /**
   * 当前节点是否是存在于树形结构中，且非树形结构的跟节点
   * @param node
   * @returns
   */
  isCurrentNodeInTreeStructAndNotRoot(node: ConnectableEntity): boolean {
    const roots = this.getRoots(node, true);
    if (roots.length !== 1) {
      return false;
    }
    const rootNode = roots[0];
    if (rootNode.uuid === node.uuid) {
      return false;
    }
    return this.isTree(rootNode, true);
  }

  /**
   * 获取自己的祖宗节点
   * @param node 节点
   * @param skipDashed 是否跳过虚线边（用于树形格式化时）
   */
  getRoots(node: ConnectableEntity, skipDashed = false): ConnectableEntity[] {
    let root = this.project.stageManager.getConnectableEntityByUUID(node.uuid);
    const visited = new Set<string>();
    while (root && !visited.has(root.uuid)) {
      visited.add(root.uuid);
      // 多条入边时保持原先的舞台顺序，沿最后一条符合条件的边向上查找。
      const edge = this.edgeParentArray(root).findLast((edge) => !skipDashed || edge.lineType !== "dashed");
      if (!edge) break;
      const parent = this.project.stageManager.getConnectableEntityByUUID(edge.source.uuid);
      if (!parent) break;
      root = parent;
    }
    return root ? [root] : [];
  }

  isConnected(node: ConnectableEntity, target: ConnectableEntity): boolean {
    for (const edge of this.project.stageManager.getIncidentAssociations(node.uuid)) {
      if (edge instanceof LineEdge && edge.source === node && edge.target === target) {
        return true;
      }
    }
    return false;
  }

  /**
   * 通过一个节点获取一个 可达节点集合/后继节点集合 Successor Set
   * 包括它自己
   * @param node
   * @param isHaveSelf 是否包含节点自身
   * @param skipDashed 是否跳过虚线边（用于树形格式化时，避免虚线连接的节点被包含）
   */
  getSuccessorSet(node: ConnectableEntity, isHaveSelf: boolean = true, skipDashed = false): ConnectableEntity[] {
    const result: ConnectableEntity[] = [];
    const visited = new Set<string>();
    const stack = [node];
    while (stack.length) {
      const current = stack.pop()!;
      if (visited.has(current.uuid)) continue;
      visited.add(current.uuid);
      if (isHaveSelf || current !== node) result.push(current);
      const children = this.nodeChildrenArray(current, skipDashed);
      for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
    }
    return result;
  }

  /**
   * 获取一个节点的一步可达节点集合/后继节点集合 One-Step Successor Set
   * 排除自环
   * @param node
   */
  getOneStepSuccessorSet(node: ConnectableEntity): ConnectableEntity[] {
    const result: ConnectableEntity[] = []; // 存储可达节点的结果集
    for (const edge of this.edgeChildrenArray(node)) {
      if (edge.source === node && edge.target.uuid !== edge.source.uuid) {
        result.push(edge.target);
      }
    }
    return result;
  }

  getEdgesBetween(node1: ConnectableEntity, node2: ConnectableEntity): Edge[] {
    const result: Edge[] = []; // 存储连接两个节点的边的结果集
    for (const edge of this.project.stageManager.getIncidentAssociations(node1.uuid)) {
      if (edge instanceof Edge && edge.source === node1 && edge.target === node2) {
        result.push(edge);
      }
    }
    return result;
  }

  getEdgeFromTwoEntity(fromNode: ConnectableEntity, toNode: ConnectableEntity): Edge | null {
    for (const edge of this.project.stageManager.getIncidentAssociations(fromNode.uuid)) {
      if (edge instanceof Edge && edge.source === fromNode && edge.target === toNode) {
        return edge;
      }
    }
    return null;
  }

  /**
   * 找到和一个节点直接相连的所有超边
   * @param node
   * @returns
   */
  getHyperEdgesByNode(node: ConnectableEntity): MultiTargetUndirectedEdge[] {
    const edges: MultiTargetUndirectedEdge[] = [];
    const hyperEdges = this.project.stageManager
      .getAssociations()
      .filter((association) => association instanceof MultiTargetUndirectedEdge);
    for (const hyperEdge of hyperEdges) {
      if (hyperEdge.associationList.includes(node)) {
        edges.push(hyperEdge);
      }
    }
    return edges;
  }

  /**
   * 获取一个节点的所有出度（出边）
   * @param node 源节点
   * @returns 节点的所有出边数组
   */
  public getOutgoingEdges(node: ConnectableEntity): Edge[] {
    const result: Edge[] = [];
    for (const edge of this.project.stageManager.getIncidentAssociations(node.uuid)) {
      if (edge instanceof Edge && edge.source === node) {
        result.push(edge);
      }
    }
    return result;
  }

  /**
   * 获取一个节点的所有入度（入边）
   * @param node 目标节点
   * @returns 节点的所有入边数组
   */
  public getIncomingEdges(node: ConnectableEntity): Edge[] {
    const result: Edge[] = [];
    for (const edge of this.project.stageManager.getIncidentAssociations(node.uuid)) {
      if (edge instanceof Edge && edge.target === node) {
        result.push(edge);
      }
    }
    return result;
  }

  /**
   * 获取一个节点通过连接它的所有超边的其他节点
   * 例如 {A B C}, {C, D, E}，f(A) => {B, C, D, E}
   * @param node 指定节点
   * @returns 通过超边连接的所有其他节点集合（排除节点自身）
   */
  public getNodesConnectedByHyperEdges(node: ConnectableEntity): ConnectableEntity[] {
    // 获取与节点相连的所有超边
    const hyperEdges = this.getHyperEdgesByNode(node);

    // 创建一个Set来存储结果，确保没有重复节点
    const connectedNodes = new Set<ConnectableEntity>();

    // 遍历所有超边，收集连接的节点
    for (const hyperEdge of hyperEdges) {
      for (const connectedNode of hyperEdge.associationList) {
        // 排除节点自身
        if (connectedNode.uuid !== node.uuid) {
          connectedNodes.add(connectedNode);
        }
      }
    }

    // 将Set转换为数组并返回
    return Array.from(connectedNodes);
  }

  private getAcyclicRoots(nodes: ConnectableEntity[], requireTree: boolean): ConnectableEntity[] | null {
    if (!nodes.length) return null;
    const selected = new Map(nodes.map((node) => [node.uuid, node]));
    const inDegree = new Map<string, number>();
    const children = new Map<string, string[]>();
    for (const node of selected.values()) {
      const targets: string[] = [];
      for (const child of this.nodeChildrenArray(node)) {
        if (!selected.has(child.uuid)) continue;
        const degree = (inDegree.get(child.uuid) ?? 0) + 1;
        if (requireTree && degree > 1) return null;
        inDegree.set(child.uuid, degree);
        targets.push(child.uuid);
      }
      children.set(node.uuid, targets);
    }
    const roots = Array.from(selected.values()).filter((node) => !inDegree.has(node.uuid));
    if (requireTree && roots.length !== 1) return null;
    const queue = roots.map((node) => node.uuid);
    for (let i = 0; i < queue.length; i++) {
      for (const target of children.get(queue[i])!) {
        const degree = inDegree.get(target)! - 1;
        inDegree.set(target, degree);
        if (degree === 0) queue.push(target);
      }
    }
    return queue.length === selected.size ? roots : null;
  }

  /**
   * 根据一组节点判断其在子图中的连接关系是否构成一棵树，并返回唯一根节点。
   * 规则：
   * - 子图中每个节点的入度至多为1
   * - 恰好存在一个入度为0的根节点
   * - 从根出发可达所有节点（连通），且无环
   */
  public getTreeRootByNodes(nodes: ConnectableEntity[]): ConnectableEntity | null {
    return this.getAcyclicRoots(nodes, true)?.[0] ?? null;
  }

  /** 判断一组节点在其诱导子图中是否构成一棵树 */
  public isTreeByNodes(nodes: ConnectableEntity[]): boolean {
    return this.getTreeRootByNodes(nodes) !== null;
  }

  /** 判断一组节点在其诱导子图中是否构成有向无环图（DAG） */
  public isDAGByNodes(nodes: ConnectableEntity[]): boolean {
    return this.getAcyclicRoots(nodes, false) !== null;
  }
}
