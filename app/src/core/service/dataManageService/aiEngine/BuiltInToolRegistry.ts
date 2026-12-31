import type { Project } from "@/core/Project";
import type { AIObjectReferenceErrorCode, AIObjectReferenceRegistry } from "./AIObjectReferenceRegistry";
import z from "zod/v4";

export type BuiltInToolExecutionContext = {
  abortSignal?: AbortSignal;
  onSelection?: (ids: Set<string>) => void;
};

export type BuiltInToolExecutor = (
  project: Project,
  input: any,
  references: AIObjectReferenceRegistry,
  context: BuiltInToolExecutionContext,
) => any;

export type BuiltInToolCapability =
  | "project"
  | "references"
  | "history"
  | "effects"
  | "delete"
  | "text"
  | "graph"
  | "layout"
  | "tree-import"
  | "node-connect"
  | "attachments"
  | "dom"
  | "viewport"
  | "selection"
  | "image"
  | "settings"
  | "network"
  | "abort-signal"
  | "table";

export type AcquiredBuiltInToolCapabilities = Readonly<
  Partial<{
    project: Project;
    references: AIObjectReferenceRegistry;
    history: true;
    effects: true;
    delete: true;
    text: true;
    graph: true;
    layout: true;
    "tree-import": true;
    "node-connect": true;
    attachments: true;
    dom: true;
    viewport: true;
    selection: true;
    image: true;
    settings: true;
    network: true;
    model: true;
    "abort-signal": AbortSignal | undefined;
    table: true;
  }>
>;

export type BuiltInToolRuntimeHost = {
  canProvideCapabilities(capabilities: readonly BuiltInToolCapability[]): boolean;
  acquireCapabilities(
    capabilities: readonly BuiltInToolCapability[],
    context: BuiltInToolExecutionContext,
  ): AcquiredBuiltInToolCapabilities | Promise<AcquiredBuiltInToolCapabilities>;
  beforeExecutorInvoke?(): void | Promise<void>;
};

export function createLiveProjectBuiltInToolRuntimeHost(
  project: Project,
  references: AIObjectReferenceRegistry,
): BuiltInToolRuntimeHost {
  return {
    canProvideCapabilities: () => true,
    acquireCapabilities: (capabilities, context) =>
      Object.fromEntries(
        capabilities.map((capability) => [
          capability,
          capability === "project"
            ? project
            : capability === "references"
              ? references
              : capability === "abort-signal"
                ? context.abortSignal
                : true,
        ]),
      ) as AcquiredBuiltInToolCapabilities,
  };
}

export type BuiltInToolDefinition = Readonly<{
  name: string;
  description: string;
  inputSchema: z.ZodObject;
  output: Readonly<{ contract: "existing-handler-result" }>;
  capabilities: readonly BuiltInToolCapability[];
  projectReferences: Readonly<{ reads: boolean; allocates: boolean }>;
  cancellation: "none" | "cooperative";
  transaction: "none" | "atomic" | "rollback-on-error" | "partial-success" | "non-transactional";
  persistence: "none" | "project" | "project-references" | "project-and-references";
  loadExecutor: () => Promise<BuiltInToolExecutor>;
}>;

type DefinitionSource = Omit<BuiltInToolDefinition, "output" | "loadExecutor">;

const objectRefSchema = z
  .string()
  .regex(/^(?:n|e)[1-9]\d*$/)
  .describe("当前项目中的对象引用，例如n1或e1");
const nodeRefSchema = z
  .string()
  .regex(/^n[1-9]\d*$/)
  .describe("当前项目中的节点引用，例如n1");
const edgeRefSchema = z
  .string()
  .regex(/^e[1-9]\d*$/)
  .describe("当前项目中的连线引用，例如e1");

const output = Object.freeze({ contract: "existing-handler-result" as const });

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object" || value instanceof RegExp || seen.has(value)) return value;
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) {
    deepFreeze((value as Record<PropertyKey, unknown>)[key], seen);
  }
  return Object.freeze(value);
}

function defineTool(source: DefinitionSource): BuiltInToolDefinition {
  return {
    ...source,
    output,
    loadExecutor: async () => {
      const { loadBuiltInToolExecutor } = await import("./BuiltInToolExecutors");
      return loadBuiltInToolExecutor(source.name);
    },
  };
}

const objectPage = z.object({
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).max(200).optional(),
  styles: z.boolean().optional().describe("包含文字样式、边框、连线锚点和相邻关系"),
});

const definitions: BuiltInToolDefinition[] = [
  defineTool({
    name: "get_all_nodes",
    description:
      "获取舞台上所有文本/分组/图片/连线等对象及其项目级引用；默认省略海量 PenStroke 手写笔迹（仅返回数量与包围盒摘要）；传 clusterPenStrokes=true 可直接返回按空间和颜色聚类的笔迹簇包围盒与 refs",
    inputSchema: z.object({
      offset: objectPage.shape.offset,
      limit: objectPage.shape.limit,
      includePenStrokes: z.boolean().optional().describe("是否包含 PenStroke 手写笔迹对象（默认 false）"),
      clusterPenStrokes: z
        .boolean()
        .optional()
        .describe(
          "当 includePenStrokes 为 false 时，是否在 penStrokeSummary.clusters 中返回按空间距离与颜色聚类的笔迹簇",
        ),
      penStrokeClusterPadding: z
        .number()
        .min(0)
        .max(500)
        .optional()
        .describe("笔迹空间聚类的扩张间距阈值（默认 30px）"),
      splitPenStrokesByColor: z.boolean().optional().describe("笔迹聚类时是否按颜色隔离（默认 true）"),
    }),
    capabilities: ["project", "references", "image", "settings"],
    projectReferences: { reads: false, allocates: true },
    cancellation: "none",
    transaction: "none",
    persistence: "project-references",
  }),
  defineTool({
    name: "delete_node",
    description: "根据项目级引用删除节点及其关联连线",
    inputSchema: z.object({ ref: nodeRefSchema }),
    capabilities: ["project", "references", "history", "effects", "delete", "settings"],
    projectReferences: { reads: true, allocates: false },
    cancellation: "none",
    transaction: "atomic",
    persistence: "project",
  }),
  defineTool({
    name: "delete_nodes",
    description: "批量删除指定项目级引用对应的节点及其关联连线",
    inputSchema: z.object({ refs: z.array(nodeRefSchema).describe("要删除的节点引用数组") }),
    capabilities: ["project", "references", "history", "effects", "delete", "settings"],
    projectReferences: { reads: true, allocates: false },
    cancellation: "none",
    transaction: "atomic",
    persistence: "project",
  }),
  defineTool({
    name: "delete_selected_nodes",
    description: "删除当前所有选中的节点",
    inputSchema: z.object({}),
    capabilities: ["project", "selection", "history", "effects", "delete", "settings"],
    projectReferences: { reads: false, allocates: false },
    cancellation: "none",
    transaction: "atomic",
    persistence: "project",
  }),
  defineTool({
    name: "delete_all_nodes",
    description: "删除舞台上所有的节点和连线（清空舞台）",
    inputSchema: z.object({}),
    capabilities: ["project", "history", "effects", "delete", "settings"],
    projectReferences: { reads: false, allocates: false },
    cancellation: "none",
    transaction: "non-transactional",
    persistence: "project",
  }),
  defineTool({
    name: "edit_text_node",
    description: "编辑 TextNode 的内容、颜色和尺寸。此工具不会移动节点。",
    inputSchema: z.object({
      ref: nodeRefSchema,
      data: z.object({
        text: z.string().optional(),
        color: z.array(z.number()).optional().describe("[255,255,255,1]"),
        width: z.number().min(16).max(4096).optional(),
        sizeAdjust: z
          .union([
            z.literal("auto").describe("自动调整宽度"),
            z.literal("manual").describe("宽度由width字段定义，文本自动换行"),
          ])
          .optional(),
      }),
    }),
    capabilities: ["project", "references", "history", "text", "dom", "settings"],
    projectReferences: { reads: true, allocates: false },
    cancellation: "none",
    transaction: "rollback-on-error",
    persistence: "project",
  }),
  defineTool({
    name: "edit_image_node",
    description: "编辑 ImageNode 的显示尺寸和背景状态。图片始终保持原始宽高比；此工具不会移动节点。",
    inputSchema: z.object({
      ref: nodeRefSchema,
      data: z.object({
        displaySize: z
          .object({
            basis: z
              .union([z.literal("width"), z.literal("height"), z.literal("longest_edge")])
              .describe("按照宽度、高度或最长边设置显示尺寸"),
            value: z.number().min(16).max(4096).describe("目标显示尺寸"),
          })
          .optional(),
        isBackground: z.boolean().optional().describe("是否把图片作为背景图片"),
      }),
    }),
    capabilities: ["project", "references", "history", "attachments", "image", "settings"],
    projectReferences: { reads: true, allocates: false },
    cancellation: "none",
    transaction: "rollback-on-error",
    persistence: "project",
  }),
  defineTool({
    name: "auto_layout_dag",
    description:
      "将同一分组层级中已经通过有向连线连接的普通节点，按从左到右的 DAG 分层方式整体布局。创建并连线完成后调用一次；不能用于 Section、孤立节点或有环图。",
    inputSchema: z.object({ refs: z.array(nodeRefSchema).min(2).describe("需要整体布局的节点项目级引用") }),
    capabilities: ["project", "references", "history", "effects", "graph", "layout", "settings"],
    projectReferences: { reads: true, allocates: false },
    cancellation: "none",
    transaction: "non-transactional",
    persistence: "project",
  }),
  defineTool({
    name: "create_text_node",
    description: "创建 TextNode。节点会插入到当前视野中心；完成连线后使用 auto_layout_dag 整体整理，不要尝试提供坐标。",
    inputSchema: z.object({
      text: z.string(),
      color: z.array(z.number()).optional().describe("[R,G,B,A]，不填写时使用透明色"),
      width: z.number().min(16).max(4096).optional().describe("手动宽度模式下的文本框宽度"),
      sizeAdjust: z
        .union([
          z.literal("auto").describe("自动调整宽度"),
          z.literal("manual").describe("宽度由width字段定义，文本自动换行"),
        ])
        .optional(),
    }),
    capabilities: ["project", "references", "history", "dom", "settings", "viewport"],
    projectReferences: { reads: false, allocates: true },
    cancellation: "none",
    transaction: "non-transactional",
    persistence: "project-and-references",
  }),
  defineTool({
    name: "generate_node_tree_by_text",
    description: "根据纯文本缩进结构生成树状节点",
    inputSchema: z.object({
      text: z
        .string()
        .describe("包含缩进结构的文本，每一层缩进2个空格，例如：'root\\n  child1\\n  child2\\n    grandchild'"),
    }),
    capabilities: ["project", "history", "effects", "graph", "tree-import", "dom", "settings", "viewport"],
    projectReferences: { reads: false, allocates: false },
    cancellation: "none",
    transaction: "non-transactional",
    persistence: "project",
  }),
  defineTool({
    name: "expand_node_tree_from_node",
    description: "从指定节点开始进行树形扩展，传入一个节点引用和缩进文本，在该节点下生成树状子节点",
    inputSchema: z.object({
      ref: nodeRefSchema.describe("根节点引用"),
      text: z.string().describe("包含缩进结构的文本，每一层缩进2个空格，例如：'child1\\n  grandchild\\nchild2'"),
    }),
    capabilities: ["project", "references", "history", "effects", "graph", "tree-import", "dom", "settings"],
    projectReferences: { reads: true, allocates: false },
    cancellation: "none",
    transaction: "non-transactional",
    persistence: "project",
  }),
  defineTool({
    name: "search_text_nodes_by_regex",
    description: "根据正则表达式搜索文本节点",
    inputSchema: z.object({ regex: z.string().describe("正则表达式字符串") }),
    capabilities: ["project", "references"],
    projectReferences: { reads: false, allocates: true },
    cancellation: "none",
    transaction: "none",
    persistence: "project-references",
  }),
  defineTool({
    name: "get_children",
    description: "通过项目级引用获取一个节点的所有第一层子节点（基于连接关系）",
    inputSchema: z.object({ ref: nodeRefSchema }),
    capabilities: ["project", "references", "graph"],
    projectReferences: { reads: true, allocates: true },
    cancellation: "none",
    transaction: "none",
    persistence: "project-references",
  }),
  defineTool({
    name: "get_parents",
    description: "通过项目级引用获取一个节点的所有父级节点（基于连接关系）",
    inputSchema: z.object({ ref: nodeRefSchema }),
    capabilities: ["project", "references", "graph"],
    projectReferences: { reads: true, allocates: true },
    cancellation: "none",
    transaction: "none",
    persistence: "project-references",
  }),
  defineTool({
    name: "batch_change_color",
    description: "批量给物体更改颜色",
    inputSchema: z.object({
      refs: z.array(objectRefSchema).describe("对象引用数组"),
      color: z.array(z.number()).describe("[R,G,B,A]，RGB为0~255，A为0~1"),
    }),
    capabilities: ["project", "references", "history", "settings"],
    projectReferences: { reads: true, allocates: false },
    cancellation: "none",
    transaction: "partial-success",
    persistence: "project",
  }),
  defineTool({
    name: "get_object_details",
    description: "通过项目级引用数组获取对象的模型可读详细信息",
    inputSchema: z.object({ refs: z.array(objectRefSchema).describe("对象引用数组") }),
    capabilities: ["project", "references", "image"],
    projectReferences: { reads: true, allocates: true },
    cancellation: "none",
    transaction: "none",
    persistence: "project-references",
  }),
  defineTool({
    name: "check_connections",
    description: "检查节点是否是通过Edge直接连接的",
    inputSchema: z.object({
      pairs: z.array(z.array(nodeRefSchema).length(2)).describe("节点引用对数组，例如[[n1,n2],[n3,n4]]"),
    }),
    capabilities: ["project", "references", "graph"],
    projectReferences: { reads: true, allocates: false },
    cancellation: "none",
    transaction: "none",
    persistence: "none",
  }),
  defineTool({
    name: "create_edges",
    description: "创建一些连线连接多个物体",
    inputSchema: z.object({
      edges: z.array(
        z.object({
          sourceRef: nodeRefSchema,
          targetRef: nodeRefSchema,
          text: z.string().optional().default(""),
        }),
      ),
    }),
    capabilities: ["project", "references", "history", "node-connect", "settings"],
    projectReferences: { reads: true, allocates: true },
    cancellation: "none",
    transaction: "partial-success",
    persistence: "project-and-references",
  }),
  defineTool({
    name: "change_edge_text",
    description: "更改连线上的文字",
    inputSchema: z.object({ edgeRef: edgeRefSchema, text: z.string() }),
    capabilities: ["project", "references", "history", "settings"],
    projectReferences: { reads: true, allocates: false },
    cancellation: "none",
    transaction: "non-transactional",
    persistence: "project",
  }),
  defineTool({
    name: "select_objects",
    description: "通过项目级引用选中一些舞台对象",
    inputSchema: z.object({
      refs: z.array(objectRefSchema).describe("要选中的对象引用数组"),
      clearOthers: z.boolean().optional().default(false).describe("是否清除其他对象的选中状态"),
    }),
    capabilities: ["project", "references", "selection", "history", "settings"],
    projectReferences: { reads: true, allocates: false },
    cancellation: "none",
    transaction: "atomic",
    persistence: "none",
  }),
  defineTool({
    name: "get_selected_nodes",
    description: "获取用户当前所有选中对象的详细信息和项目级引用",
    inputSchema: objectPage,
    capabilities: ["project", "references", "selection"],
    projectReferences: { reads: false, allocates: true },
    cancellation: "none",
    transaction: "none",
    persistence: "project-references",
  }),
  defineTool({
    name: "get_nodes_in_viewport",
    description: "获取当前视野范围中被完全覆盖住的节点，includePartial 可包含部分可见节点。",
    inputSchema: objectPage.extend({ includePartial: z.boolean().optional() }),
    capabilities: ["project", "references", "viewport"],
    projectReferences: { reads: false, allocates: true },
    cancellation: "none",
    transaction: "none",
    persistence: "project-references",
  }),
  defineTool({
    name: "get_selected_refs",
    description: "获取用户当前所有选中对象的项目级引用",
    inputSchema: z.object({}),
    capabilities: ["project", "references", "selection"],
    projectReferences: { reads: false, allocates: true },
    cancellation: "none",
    transaction: "none",
    persistence: "project-references",
  }),
  defineTool({
    name: "breadth_expand_node",
    description: "按输入顺序在父节点右侧添加一列子节点，自动连线并垂直居中，无需再调用布局工具。",
    inputSchema: z.object({
      ref: nodeRefSchema.describe("源节点引用"),
      texts: z.array(z.string()).describe("要添加的子节点文本数组"),
    }),
    capabilities: ["project", "references", "history", "effects", "node-connect", "dom", "settings"],
    projectReferences: { reads: true, allocates: true },
    cancellation: "none",
    transaction: "partial-success",
    persistence: "project-and-references",
  }),
  defineTool({
    name: "depth_expand_node",
    description: "深度扩展一个节点，传入一个节点引用作为根节点，根据字符串数组扩展出链式结构",
    inputSchema: z.object({
      ref: nodeRefSchema.describe("根节点引用"),
      texts: z.array(z.string()).describe("要添加的链式节点文本数组"),
    }),
    capabilities: ["project", "references", "history", "effects", "node-connect", "dom", "settings"],
    projectReferences: { reads: true, allocates: true },
    cancellation: "none",
    transaction: "partial-success",
    persistence: "project-and-references",
  }),
  defineTool({
    name: "sort_selected_nodes_by_y",
    description:
      "对选中的所有文本节点按照从上到下的顺序重新排列位置（y轴方向）。AI调用前需先用get_selected_nodes获取当前选中节点信息，按y坐标从小到大排列得到current_order，再根据用户期望得到desired_order。",
    inputSchema: z.object({
      current_order: z.array(z.string()).describe("当前选中文本节点的文本内容数组，按y坐标从上到下（从小到大）排列"),
      desired_order: z
        .array(z.string())
        .describe("期望排列的文本内容顺序数组，从上到下，必须与current_order包含完全相同的元素"),
    }),
    capabilities: ["project", "selection", "history", "effects", "dom", "settings"],
    projectReferences: { reads: false, allocates: false },
    cancellation: "none",
    transaction: "non-transactional",
    persistence: "project",
  }),
  defineTool({
    name: "sort_selected_nodes_by_x",
    description:
      "对选中的所有文本节点按照从左到右的顺序重新排列位置（x轴方向）。AI调用前需先用get_selected_nodes获取当前选中节点信息，按x坐标从小到大排列得到current_order，再根据用户期望得到desired_order。",
    inputSchema: z.object({
      current_order: z.array(z.string()).describe("当前选中文本节点的文本内容数组，按x坐标从左到右（从小到大）排列"),
      desired_order: z
        .array(z.string())
        .describe("期望排列的文本内容顺序数组，从左到右，必须与current_order包含完全相同的元素"),
    }),
    capabilities: ["project", "selection", "history", "effects", "dom", "settings"],
    projectReferences: { reads: false, allocates: false },
    cancellation: "none",
    transaction: "non-transactional",
    persistence: "project",
  }),
  defineTool({
    name: "search_and_add_image_node",
    description:
      "从 Openverse 搜索开放授权的网络图片，下载后在当前视野中心创建 ImageNode。完成连线后使用 auto_layout_dag 整体整理；工具不返回图片 URL、附件 ID 或坐标。",
    inputSchema: z.object({
      query: z.string().min(1).max(400).describe("图片搜索关键词，建议包含主体、场景和风格"),
      preferredOrientation: z
        .union([z.literal("square"), z.literal("landscape"), z.literal("portrait")])
        .optional()
        .describe("偏好的图片方向，不填写时使用搜索相关度最高的结果"),
      maxDisplaySize: z.number().min(128).max(1600).optional().describe("图片节点最长边的最大画布显示尺寸，默认480"),
    }),
    capabilities: [
      "project",
      "references",
      "history",
      "dom",
      "settings",
      "image",
      "network",
      "viewport",
      "abort-signal",
    ],
    projectReferences: { reads: false, allocates: true },
    cancellation: "cooperative",
    transaction: "non-transactional",
    persistence: "project-and-references",
  }),
  defineTool({
    name: "recognize_image",
    description:
      "读取指定图片节点或分组中的图片并返回给当前模型。根据 prompt 和返回的图片回答，需当前模型支持图片输入。",
    inputSchema: z.object({
      ref: nodeRefSchema.describe("ImageNode引用，或包含图片的Section引用"),
      prompt: z
        .string()
        .describe('向图像识别模型提问的提示词，例如"这张图片里有哪些文字？"或"描述图片中的主要物体和场景"。'),
    }),
    capabilities: ["project", "references", "attachments", "dom", "settings", "image"],
    projectReferences: { reads: true, allocates: false },
    cancellation: "none",
    transaction: "none",
    persistence: "none",
  }),
  defineTool({
    name: "delete_edges",
    description: "根据连线引用数组删除指定连线（不会删除端点节点）",
    inputSchema: z.object({
      edgeRefs: z.array(edgeRefSchema).min(1).describe("要删除的连线引用数组，例如['e1','e2']"),
    }),
    capabilities: ["project", "references", "history", "delete", "settings"],
    projectReferences: { reads: true, allocates: false },
    cancellation: "none",
    transaction: "partial-success",
    persistence: "project",
  }),
  defineTool({
    name: "create_section",
    description: "创建分组框（Section），可选将已有节点包裹为子成员",
    inputSchema: z.object({
      title: z.string().optional().default("").describe("分组框标题"),
      childRefs: z.array(nodeRefSchema).optional().describe("要纳入此分组框的节点引用数组"),
      x: z.number().optional().describe("左上角 X 坐标（未传 childRefs 时使用）"),
      y: z.number().optional().describe("左上角 Y 坐标（未传 childRefs 时使用）"),
      w: z.number().min(32).optional().describe("宽度（未传 childRefs 时使用）"),
      h: z.number().min(32).optional().describe("高度（未传 childRefs 时使用）"),
      color: z.array(z.number()).optional().describe("[R,G,B,A]"),
    }),
    capabilities: ["project", "references", "history", "delete", "settings"],
    projectReferences: { reads: true, allocates: true },
    cancellation: "none",
    transaction: "non-transactional",
    persistence: "project-and-references",
  }),
  defineTool({
    name: "create_sections",
    description: "批量创建多个分组框（Section），可选为每个分组框纳入子成员，仅记录一次撤销步",
    inputSchema: z.object({
      sections: z
        .array(
          z.object({
            title: z.string().optional().default("").describe("分组框标题"),
            childRefs: z.array(nodeRefSchema).optional().describe("要纳入此分组框的节点或笔迹引用数组"),
            x: z.number().optional().describe("左上角 X 坐标（未传 childRefs 时使用）"),
            y: z.number().optional().describe("左上角 Y 坐标（未传 childRefs 时使用）"),
            w: z.number().min(32).optional().describe("宽度（未传 childRefs 时使用）"),
            h: z.number().min(32).optional().describe("高度（未传 childRefs 时使用）"),
            color: z.array(z.number()).optional().describe("[R,G,B,A]"),
          }),
        )
        .min(1),
    }),
    capabilities: ["project", "references", "history", "delete", "settings"],
    projectReferences: { reads: true, allocates: true },
    cancellation: "none",
    transaction: "non-transactional",
    persistence: "project-and-references",
  }),
  defineTool({
    name: "edit_section",
    description: "编辑分组框（Section）的标题、颜色、折叠/锁定状态或增减子节点",
    inputSchema: z.object({
      ref: nodeRefSchema.describe("Section 节点引用"),
      title: z.string().optional().describe("新的分组框标题"),
      color: z.array(z.number()).optional().describe("[R,G,B,A]"),
      isCollapsed: z.boolean().optional(),
      locked: z.boolean().optional(),
      addChildRefs: z.array(nodeRefSchema).optional().describe("要移入该分组框的节点引用"),
      removeChildRefs: z.array(nodeRefSchema).optional().describe("要移出该分组框的节点引用"),
    }),
    capabilities: ["project", "references", "history", "delete", "settings"],
    projectReferences: { reads: true, allocates: false },
    cancellation: "none",
    transaction: "rollback-on-error",
    persistence: "project",
  }),
  defineTool({
    name: "move_entities",
    description: "批量移动或按整组包围盒整体平移节点/笔迹坐标，并自动更新所属分组框边界",
    inputSchema: z.object({
      moves: z
        .array(
          z.object({
            ref: nodeRefSchema,
            x: z.number().describe("目标 X 坐标或相对偏移 dx"),
            y: z.number().describe("目标 Y 坐标或相对偏移 dy"),
          }),
        )
        .optional()
        .describe("逐个对象移动列表"),
      groupMoves: z
        .array(
          z.object({
            refs: z.array(nodeRefSchema).min(1).describe("作为整体平移的一组节点或笔迹引用"),
            x: z.number().describe("目标联合包围盒左上角 X 坐标，或 relative=true 时的偏移 dx"),
            y: z.number().describe("目标联合包围盒左上角 Y 坐标，或 relative=true 时的偏移 dy"),
          }),
        )
        .optional()
        .describe("按整组联合包围盒整体平移（一次移动一整个笔迹簇或子树，保持内部相对位置）"),
      relative: z.boolean().optional().default(false).describe("为 true 时按偏移量平移，默认绝对坐标"),
    }),
    capabilities: ["project", "references", "history", "layout", "settings"],
    projectReferences: { reads: true, allocates: false },
    cancellation: "none",
    transaction: "partial-success",
    persistence: "project",
  }),
  defineTool({
    name: "set_object_details",
    description: "以 Markdown 格式设置节点的详情富文本内容（details）",
    inputSchema: z.object({
      ref: nodeRefSchema.describe("目标节点引用"),
      markdown: z.string().describe("Markdown 格式的详情正文"),
    }),
    capabilities: ["project", "references", "history", "dom", "settings"],
    projectReferences: { reads: true, allocates: false },
    cancellation: "none",
    transaction: "rollback-on-error",
    persistence: "project",
  }),
  defineTool({
    name: "get_viewport_state",
    description: "获取当前画布相机中心、缩放比例与视口世界矩形范围",
    inputSchema: z.object({}),
    capabilities: ["project", "viewport"],
    projectReferences: { reads: false, allocates: false },
    cancellation: "none",
    transaction: "none",
    persistence: "none",
  }),
  defineTool({
    name: "set_viewport",
    description: "移动或缩放当前打开窗口的画布视野到指定坐标或节点范围",
    inputSchema: z.object({
      centerX: z.number().optional(),
      centerY: z.number().optional(),
      scale: z.number().min(0.02).max(20).optional(),
      fitRefs: z.array(nodeRefSchema).optional().describe("自动缩放到完整包含这些节点的视野"),
      padding: z.number().min(0).max(1000).optional().default(80),
    }),
    capabilities: ["project", "references", "viewport"],
    projectReferences: { reads: true, allocates: false },
    cancellation: "none",
    transaction: "none",
    persistence: "none",
  }),
  defineTool({
    name: "capture_canvas_image",
    description:
      "截取当前打开画布（当前视口、整张画布 scope=all、指定节点范围或世界坐标矩形）的图像，供视觉一次看清整体排版与全部手写内容",
    inputSchema: z.object({
      scope: z
        .enum(["viewport", "all"])
        .optional()
        .describe("截图范围：viewport（默认，当前视口）或 all（自动包围舞台全部内容）"),
      refs: z.array(nodeRefSchema).optional().describe("截取包围这些节点的区域；传入时优先于 scope"),
      bounds: z
        .object({
          x: z.number(),
          y: z.number(),
          width: z.number().positive(),
          height: z.number().positive(),
        })
        .optional()
        .describe("指定世界坐标矩形区域；传入时优先于 scope"),
      padding: z.number().min(0).max(500).optional(),
      maxDimension: z.number().min(128).max(4096).optional(),
      format: z.enum(["png", "jpeg", "webp"]).optional(),
    }),
    capabilities: ["project", "references", "dom", "viewport"],
    projectReferences: { reads: true, allocates: false },
    cancellation: "none",
    transaction: "none",
    persistence: "none",
  }),
  defineTool({
    name: "table_get_schema",
    description: "获取多维表格字段结构（table_columns）、视图列表、当前激活视图与系统列配置",
    inputSchema: z.object({}),
    capabilities: ["project", "table"],
    projectReferences: { reads: false, allocates: false },
    cancellation: "none",
    transaction: "none",
    persistence: "none",
  }),
  defineTool({
    name: "table_query_rows",
    description: "查询多维表格行数据（含主文本、属性单元格、计算公式结果、父子/分组关系与节点引用）",
    inputSchema: z.object({
      viewId: z.string().optional(),
      search: z.string().optional(),
      kind: z.string().optional(),
      offset: z.number().int().min(0).optional().default(0),
      limit: z.number().int().min(1).max(500).optional().default(100),
      includeDetails: z.boolean().optional().default(false),
      includeRelations: z.boolean().optional().default(true),
    }),
    capabilities: ["project", "references", "table"],
    projectReferences: { reads: false, allocates: true },
    cancellation: "none",
    transaction: "none",
    persistence: "project-references",
  }),
  defineTool({
    name: "table_update_cells",
    description: "批量修改或清空多维表格行主文本与自定义列单元格（实时窗口与离线文件均可）",
    inputSchema: z.object({
      updates: z
        .array(
          z.object({
            uuid: z.string().describe("行实体的 UUID（来自 table_query_rows）"),
            primaryText: z.string().optional(),
            cells: z
              .record(z.string(), z.union([z.string(), z.number(), z.array(z.string()), z.null()]))
              .optional()
              .describe("columnId 或唯一列名 -> 单元格值（传 null 清空）"),
          }),
        )
        .min(1),
      createMissingOptions: z.boolean().optional().default(true),
    }),
    capabilities: ["project", "history", "table", "settings"],
    projectReferences: { reads: false, allocates: false },
    cancellation: "none",
    transaction: "partial-success",
    persistence: "project",
  }),
  defineTool({
    name: "table_create_row",
    description: "在多维表格中创建新行（同时在画布生成对应节点），支持指定所属分组与初始字段值",
    inputSchema: z.object({
      primaryText: z.string().optional().default(""),
      outerSectionUuid: z.string().nullable().optional(),
      cells: z.record(z.string(), z.union([z.string(), z.number(), z.array(z.string()), z.null()])).optional(),
      createMissingOptions: z.boolean().optional().default(true),
    }),
    capabilities: ["project", "references", "history", "table", "settings"],
    projectReferences: { reads: false, allocates: true },
    cancellation: "none",
    transaction: "non-transactional",
    persistence: "project-and-references",
  }),
  defineTool({
    name: "table_add_column",
    description: "为多维表格新增自定义列（text / number / date / select / multi_select / formula）",
    inputSchema: z.object({
      name: z.string().min(1),
      type: z.enum(["text", "number", "date", "select", "multi_select", "formula"]),
      options: z.array(z.union([z.string(), z.object({ name: z.string(), color: z.string().optional() })])).optional(),
      formula: z.string().optional(),
      format: z.string().optional(),
      width: z.number().optional(),
    }),
    capabilities: ["project", "table"],
    projectReferences: { reads: false, allocates: false },
    cancellation: "none",
    transaction: "non-transactional",
    persistence: "project",
  }),
  defineTool({
    name: "table_update_column",
    description: "修改多维表格自定义列名称、宽度、公式或单选/多选选项",
    inputSchema: z.object({
      columnId: z.string().min(1).describe("列 ID（col_...）或唯一列名"),
      name: z.string().optional(),
      width: z.number().optional(),
      format: z.string().optional(),
      formula: z.string().optional(),
      addOptions: z
        .array(z.union([z.string(), z.object({ name: z.string(), color: z.string().optional() })]))
        .optional(),
      renameOptions: z.record(z.string(), z.string()).optional(),
      removeOptionIds: z.array(z.string()).optional(),
    }),
    capabilities: ["project", "table"],
    projectReferences: { reads: false, allocates: false },
    cancellation: "none",
    transaction: "non-transactional",
    persistence: "project",
  }),
  defineTool({
    name: "table_delete_column",
    description: "删除多维表格中的非受保护自定义列",
    inputSchema: z.object({
      columnId: z.string().min(1).describe("列 ID（col_...）或唯一列名"),
    }),
    capabilities: ["project", "table"],
    projectReferences: { reads: false, allocates: false },
    cancellation: "none",
    transaction: "non-transactional",
    persistence: "project",
  }),
  defineTool({
    name: "table_manage_view",
    description: "创建、重命名、切换激活、更新配置或删除多维表格视图",
    inputSchema: z.object({
      action: z.enum(["create", "rename", "set_active", "update_config", "delete"]),
      viewId: z.string().optional(),
      name: z.string().optional(),
      type: z.enum(["table", "kanban", "gantt", "gallery", "calendar", "spaced_repetition"]).optional(),
      configPatch: z.record(z.string(), z.unknown()).optional(),
    }),
    capabilities: ["project", "table"],
    projectReferences: { reads: false, allocates: false },
    cancellation: "none",
    transaction: "non-transactional",
    persistence: "project",
  }),
];

export const builtInToolCatalog: readonly BuiltInToolDefinition[] = Object.freeze(
  definitions.map((definition) => deepFreeze(definition)),
);

const builtInToolsByName = new Map(builtInToolCatalog.map((definition) => [definition.name, definition]));

export function getBuiltInToolDefinition(name: string): BuiltInToolDefinition | undefined {
  return builtInToolsByName.get(name);
}

export type BuiltInToolProjectContext = "closed-capable" | "live-selection" | "live-viewport";

export type PreparedBuiltInToolInvocation = Readonly<{
  definition: BuiltInToolDefinition;
  input: unknown;
}>;

export type ClassifiedBuiltInToolException = Readonly<{
  code: AIObjectReferenceErrorCode;
  ref: string;
  message: string;
}>;

export class BuiltInToolCapabilityUnavailableError extends Error {
  readonly name = "BuiltInToolCapabilityUnavailableError";

  constructor(readonly capabilities: readonly BuiltInToolCapability[]) {
    super("Runtime host cannot provide required capabilities");
  }
}

export function classifyBuiltInToolException(error: unknown): ClassifiedBuiltInToolException | undefined {
  if (!(error instanceof Error) || error.name !== "AIObjectReferenceError") return undefined;
  const candidate = error as Error & { code?: unknown; ref?: unknown };
  if (
    candidate.code !== "invalid_ref_format" &&
    candidate.code !== "unknown_ref" &&
    candidate.code !== "stale_ref" &&
    candidate.code !== "wrong_ref_kind"
  ) {
    return undefined;
  }
  if (typeof candidate.ref !== "string") return undefined;
  return { code: candidate.code, ref: candidate.ref, message: candidate.message };
}

export function classifyBuiltInToolProjectContext(definition: BuiltInToolDefinition): BuiltInToolProjectContext {
  if (definition.capabilities.includes("selection")) return "live-selection";
  if (definition.capabilities.includes("viewport")) return "live-viewport";
  return "closed-capable";
}

export function prepareBuiltInToolInvocation(
  name: string,
  input: unknown,
  canProvideCapabilities: (capabilities: readonly BuiltInToolCapability[]) => boolean,
): PreparedBuiltInToolInvocation {
  const definition = getBuiltInToolDefinition(name);
  if (!definition) throw new Error(`Unknown built-in tool: ${name}`);
  const parsedInput = definition.inputSchema.parse(input);
  if (!canProvideCapabilities(definition.capabilities)) {
    throw new BuiltInToolCapabilityUnavailableError(definition.capabilities);
  }
  return { definition, input: parsedInput };
}

function throwIfInvocationAborted(abortSignal?: AbortSignal): void {
  if (!abortSignal?.aborted) return;
  if (typeof abortSignal.throwIfAborted === "function") abortSignal.throwIfAborted();
  throw abortSignal.reason ?? new DOMException("The operation was aborted", "AbortError");
}

export async function executePreparedBuiltInTool(
  prepared: PreparedBuiltInToolInvocation,
  host: BuiltInToolRuntimeHost,
  context: BuiltInToolExecutionContext = {},
): Promise<any> {
  const { definition, input } = prepared;
  throwIfInvocationAborted(context.abortSignal);
  if (!host.canProvideCapabilities(definition.capabilities)) {
    throw new BuiltInToolCapabilityUnavailableError(definition.capabilities);
  }
  const executionContext: BuiltInToolExecutionContext = {};
  if (definition.capabilities.includes("abort-signal")) executionContext.abortSignal = context.abortSignal;
  if (definition.name === "select_objects") executionContext.onSelection = context.onSelection;
  const acquired = await host.acquireCapabilities(definition.capabilities, executionContext);
  for (const capability of Object.keys(acquired) as BuiltInToolCapability[]) {
    if (!definition.capabilities.includes(capability)) {
      throw new Error(`Runtime host acquired undeclared capability: ${capability}`);
    }
  }
  for (const capability of definition.capabilities) {
    if (!Object.hasOwn(acquired, capability)) {
      throw new Error(`Runtime host did not acquire required capability: ${capability}`);
    }
  }
  if (!acquired.project) throw new Error("Runtime host did not provide the Project capability");
  if (definition.capabilities.includes("references") && !acquired.references) {
    throw new Error("Runtime host did not provide the Project Object Reference capability");
  }
  const executor = await definition.loadExecutor();
  throwIfInvocationAborted(context.abortSignal);
  if (host.beforeExecutorInvoke) await host.beforeExecutorInvoke();
  throwIfInvocationAborted(context.abortSignal);
  return executor(acquired.project, input, acquired.references as AIObjectReferenceRegistry, executionContext);
}

export async function invokeBuiltInTool(
  name: string,
  input: unknown,
  host: BuiltInToolRuntimeHost,
  context: BuiltInToolExecutionContext = {},
): Promise<any> {
  const prepared = prepareBuiltInToolInvocation(name, input, (capabilities) =>
    host.canProvideCapabilities(capabilities),
  );
  return executePreparedBuiltInTool(prepared, host, context);
}
