import { getProjectToolHost } from "@/core/OpenProjectRuntimeHost";
import type { Project } from "@/core/Project";
import { Settings } from "@/core/service/Settings";
import type { ImageNode } from "@/core/stage/stageObject/entity/ImageNode";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { Color, Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import { open, readDir, readFile, stat } from "@tauri-apps/plugin-fs";
import z from "zod/v4";
import { prepareImageBlobForImport, type PreparedImageBlob } from "../imageUtils";

const path = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .refine((value) => {
    const normalized = value.replaceAll("\\", "/");
    return (
      /^(?:[a-z]:\/|\/(?!\/))/i.test(normalized) &&
      !/[:*?"<>|\p{Cc}]/u.test(normalized.replace(/^[a-z]:/i, "")) &&
      !normalized.split("/").some((part) => part === ".." || part === ".")
    );
  }, "请提供本地绝对路径");
export { path as localPath };
const columns = z.number().int().min(1).max(20).optional();
const imageInput = z
  .object({
    folder: path.optional(),
    paths: z.array(path).min(1).max(50).optional(),
    expectedCount: z.number().int().min(1).max(50).optional(),
    columns,
    maxSize: z.number().int().min(64).max(4096).default(480),
  })
  .strict();
const textInput = z.object({ path, splitLines: z.boolean().default(false), columns }).strict();
const createInput = z.object({ texts: z.array(z.string().min(1).max(10000)).min(1).max(200), columns }).strict();
const lettering = z
  .string()
  .trim()
  .regex(/^[\u3400-\u9fffA-Za-z0-9]{1,8}$/, "请提供 1 至 8 个汉字、英文字母或数字");
const symbol = z.enum(["●", "■", "★", "◆", "○", "█"]);
const nodeInput = createInput.partial().extend({ lettering: lettering.optional(), symbol: symbol.optional() });
const coordinate = z.number().min(-100000).max(100000);
const radius = z.number().positive().max(10000);
const inkInput = z.strictObject({
  origin: z.tuple([coordinate, coordinate]).optional(),
  layers: z
    .array(
      z.strictObject({
        pen: z.int().min(1).optional(),
        color: z
          .string()
          .regex(/^#[a-f\d]{6}([a-f\d]{2})?$/i)
          .optional(),
        width: z.number().min(1).max(50).optional(),
        paths: z.array(z.array(coordinate).min(4).max(2000)).max(200).optional(),
        ellipses: z
          .array(z.tuple([coordinate, coordinate, radius, radius]))
          .max(100)
          .optional(),
        curves: z
          .array(
            z.tuple([coordinate, coordinate, coordinate, coordinate, coordinate, coordinate, coordinate, coordinate]),
          )
          .max(100)
          .optional(),
      }),
    )
    .min(1)
    .max(32),
});
const exportInput = z
  .object({
    path,
    scope: z.enum(["all", "selected", "viewport"]).default("all"),
  })
  .strict();

export const fileTools = [
  {
    name: "draw_strokes",
    description:
      "用真实画笔一次绘制完整图案，可擦除、可撤销。用局部坐标，x 向右 y 向下，按颜色分层。例 {layers:[{color:'#2563EB',width:4,paths:[[0,80,50,0,100,80,0,80]],ellipses:[[50,50,10,10]]}]}。每条 paths 为折线 [x,y,...]，ellipses 为中心及两半径，curves 为三次贝塞尔 [起点,控制点1,控制点2,终点] 共8个数。默认用当前笔，pen 为1起始编号。省略 origin 自动避让、聚焦，不需要读取画布。",
    inputSchema: inkInput,
  },
  {
    name: "import_images",
    description:
      "本地图片放进画布，直接传 {folder:'D:/Pictures/Elby',expectedCount:3} 或 {paths:[绝对路径,...]}。自动列出本层 PNG/JPG/JPEG/WebP、排版、聚焦、一次撤销。无需查看目录、flux_context 或剪贴板。",
    inputSchema: imageInput,
  },
  {
    name: "import_text",
    description: "直接把本地 UTF-8 TXT/MD 文件原文导入画布，splitLines=true 每行一个文本节点。传绝对路径。",
    inputSchema: textInput,
  },
  {
    name: "create_nodes",
    description:
      "普通节点传 {texts:['甲','乙'],columns:2}。用节点摆字、拼字只传 {lettering:'你好',symbol:'●'}，本地字体一次生成整幅独立节点并定位，不查字模、不分行、不再移动。两种参数互斥。",
    inputSchema: nodeInput,
  },
  {
    name: "export_canvas",
    description:
      "一次导出到新文件，绝对路径 .png（全画布或 viewport）或 .txt/.md（全部或 selected 文本节点列表）。不覆盖文件。",
    inputSchema: exportInput,
  },
];

type Review = (operation: string, details: string) => Promise<boolean>;
const imagePattern = /\.(?:png|jpe?g|webp)$/i;
const done = { success: true, message: "已完成，无需其他工具或截图。" };

async function prepareImages(args: z.infer<typeof imageInput>, check: () => void) {
  const paths = args.folder
    ? (await readDir(args.folder))
        .filter((entry) => entry.isFile && !entry.isSymlink && imagePattern.test(entry.name))
        .map((entry) => args.folder!.replace(/[\\/]$/, "") + "/" + entry.name)
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    : args.paths!;
  if (!paths.length || paths.length > 50 || (args.expectedCount && paths.length !== args.expectedCount))
    throw new Error("目录中匹配 " + paths.length + " 张图片，请明确指定 1 至 50 张图片，未导入。");
  if (new Set(paths.map((p) => p.replaceAll("\\", "/").toLowerCase())).size !== paths.length)
    throw new Error("图片路径重复");
  const stats = await Promise.all(paths.map((p) => stat(path.parse(p))));
  if (stats.some((s) => !s.isFile) || stats.reduce((sum, s) => sum + s.size, 0) > 128 * 1024 ** 2)
    throw new Error("仅支持总共不超过 128 MB 的图片文件");
  if (args.folder && Settings.imageImportOrder === "mtime") {
    const times = new Map(paths.map((p, i) => [p, stats[i].mtime?.getTime() ?? 0]));
    paths.sort((a, b) => times.get(a)! - times.get(b)!);
  }
  const images: PreparedImageBlob[] = [];
  for (let index = 0; index < paths.length; index += 3) {
    check();
    const batch = await Promise.all(
      paths.slice(index, index + 3).map(async (p) => {
        const type = /\.png$/i.test(p) ? "image/png" : /\.webp$/i.test(p) ? "image/webp" : "image/jpeg";
        const bytes = await readFile(p);
        return prepareImageBlobForImport(new Blob([bytes as BlobPart], { type }));
      }),
    );
    images.push(...batch);
  }
  return images;
}

function glyphPoints(text: string) {
  const side = 24;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = side;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("无法读取本地字体，未创建节点。");
  ctx.font = '18px "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const points: Vector[] = [];
  let left = 0;
  for (const char of text) {
    ctx.clearRect(0, 0, side, side);
    ctx.fillText(char, side / 2, side / 2);
    const { data } = ctx.getImageData(0, 0, side, side);
    const pixels: Vector[] = [];
    for (let i = 0; i < side * side; i++) {
      if (data[i * 4 + 3] >= 100) pixels.push(new Vector(i % side, Math.floor(i / side)));
    }
    if (!pixels.length) throw new Error("无法绘制字符 " + char);
    const xs = pixels.map((p) => p.x);
    const min = Math.min(...xs);
    for (const p of pixels) points.push(new Vector(left + p.x - min, p.y));
    left += Math.max(...xs) - min + 4;
  }
  if (points.length > 1600) throw new Error("超过 1600 个节点，请缩短文字。");
  return points;
}

export async function insert(
  project: Project,
  nodes: (TextNode | ImageNode)[],
  columns = Math.ceil(Math.sqrt(nodes.length)),
  points?: Vector[],
  titleRow = false,
) {
  const boxes = nodes.map((n) => n.collisionBox.getRectangle());
  const gap = 48;
  const w = Math.max(...boxes.map((r, i) => (titleRow && i === 0 ? r.width / columns : r.width)));
  const h = Math.max(...boxes.slice(Number(titleRow)).map((r) => r.height));
  const cellWidth = points ? Math.max(w, h) + 8 : w + gap;
  const cellHeight = points ? cellWidth : h + gap;
  const width = cellWidth * (points ? 1 + Math.max(...points.map((p) => p.x)) : Math.min(nodes.length, columns));
  const heading = titleRow ? boxes[0].height + gap : 0;
  const height =
    heading +
    cellHeight *
      (points ? 1 + Math.max(...points.map((p) => p.y)) : Math.ceil((nodes.length - Number(titleRow)) / columns));
  let left = project.camera.location.x - width / 2;
  const top = project.camera.location.y - height / 2;
  // Sweep past occupied intervals once, including sections that would absorb the new nodes.
  const obstacles = project.stageManager
    .getEntities()
    .map((n) => n.collisionBox.getRectangle())
    .filter((r) => r.top < top + height && r.bottom > top && r.right > left)
    .sort((a, b) => a.left - b.left);
  for (const rect of obstacles) {
    if (rect.left >= left + width) break;
    left = Math.max(left, rect.right + gap);
  }
  const added: (TextNode | ImageNode)[] = [];
  try {
    for (const [i, node] of nodes.entries()) {
      const index = i - Number(titleRow);
      node.moveTo(
        index < 0
          ? new Vector(left + (width - boxes[i].width) / 2, top)
          : new Vector(
              left + (points?.[i].x ?? index % columns) * cellWidth + (cellWidth - boxes[i].width) / 2,
              top +
                heading +
                (points?.[i].y ?? Math.floor(index / columns)) * cellHeight +
                (titleRow ? 0 : (cellHeight - boxes[i].height) / 2),
            ),
      );
      project.stageManager.add(node, true);
      added.push(node);
    }
    project.stageManager.updateReferences({ skipIndexRebuild: true });
    if (project.getService?.("stageTable")) project.stageTable.notifyChange();
    project.historyManager.recordStep();
  } catch (error) {
    for (const node of added) project.stageManager.delete(node);
    project.stageManager.updateReferences();
    throw error;
  }
  project.camera.resetByRectangle(new Rectangle(new Vector(left, top), new Vector(width, height)));
  await project.docCommandBus?.flush();
  return { ...done, created: nodes.length };
}

async function exportFile(project: Project, args: z.infer<typeof exportInput>, check: () => void) {
  const { path, scope } = args;
  let bytes: Uint8Array;
  if (/\.png$/i.test(path) && scope !== "selected") {
    const result = await getProjectToolHost(project).invoke("capture_canvas_image", {
      scope,
      format: "png",
      maxDimension: 4096,
    });
    if (!result.ok) throw new Error(result.error.message);
    const image = z.object({ base64: z.string().min(1), mimeType: z.literal("image/png") }).parse(result.value);
    const binary = atob(image.base64);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  } else if (/\.(txt|md)$/i.test(path) && scope !== "viewport") {
    const nodes = project.stageManager
      .getEntities()
      .filter((n): n is TextNode => n instanceof TextNode && (scope !== "selected" || n.isSelected));
    if (!nodes.length) throw new Error("没有可导出的文本节点");
    const markdown = /\.md$/i.test(path);
    bytes = new TextEncoder().encode(
      nodes.map((n) => (markdown ? "- " + n.text.replaceAll("\n", "\n  ") : n.text)).join("\n") + "\n",
    );
  } else throw new Error("PNG 支持 all/viewport，TXT/MD 支持 all/selected");
  check();
  const file = await open(path, { write: true, createNew: true });
  try {
    let offset = 0;
    while (offset < bytes.length) {
      const written = await file.write(bytes.subarray(offset));
      if (!written) throw new Error("导出中断，文件未完整写入");
      offset += written;
    }
  } finally {
    await file.close();
  }
  return { ...done, path, bytes: bytes.length };
}

export async function runFileTool(
  project: Project,
  name: string,
  input: unknown,
  review: Review,
  active: () => boolean,
  onCreate?: (nodes: TextNode[]) => void,
) {
  const check = () => {
    if (!active()) throw new Error("画布已切换，请重新执行。");
    if (Settings.viewerMode) throw new Error("Read-only");
  };
  const confirm = async (details: string) => {
    if (!(await review(name, project.title + "\n" + details))) throw new Error("Cancelled by user");
    check();
  };
  check();
  if (name === "draw_strokes") {
    const { layers, origin } = inkInput.parse(input);
    const { PenStroke, PenStrokeSegment } = await import("@/core/stage/stageObject/entity/PenStroke");
    const pens = Settings.handwritingPens;
    const activePen = Settings.handwritingPenId;
    const strokes: { points: Vector[]; color: Color; width: number }[] = [];
    let count = 0;
    for (const layer of layers) {
      const pen = layer.pen ? pens[layer.pen - 1] : (pens.find((p) => p.id === activePen) ?? pens[0]);
      if (!pen) throw new Error("画笔序号不存在，请检查侧栏。");
      const color = Color.fromCss(layer.color ?? pen.color);
      const width = layer.width ?? pen.width;
      const add = (points: Vector[]) => {
        count += points.length;
        if (count > 20000 || strokes.length >= 300) throw new Error("请将图形限制在 300 笔和 20000 个采样点内。");
        strokes.push({ points, color: color.clone(), width });
      };
      for (const path of layer.paths ?? []) {
        if (path.length % 2) throw new Error("笔迹坐标需要成对传入。");
        // The ink renderer uses each interior sample as a quadratic control point.
        // Sample both sides of the vertex so straight strokes meet at the specified corner.
        const points: Vector[] = [];
        for (let i = 0; i < path.length; i += 2) {
          const x = path[i],
            y = path[i + 1];
          if (i > 0 && i + 2 < path.length) {
            for (const j of [i - 2, i, i + 2]) {
              const dx = path[j] - x,
                dy = path[j + 1] - y;
              const k = Math.min(0.1, 0.1 / Math.max(1, Math.hypot(dx, dy)));
              points.push(new Vector(x + k * dx, y + k * dy));
            }
          } else points.push(new Vector(x, y));
        }
        add(points);
      }
      for (const [x, y, w, h] of layer.ellipses ?? [])
        add(
          Array.from(
            { length: 97 },
            (_, i) => new Vector(x + w * Math.cos((i * Math.PI) / 48), y + h * Math.sin((i * Math.PI) / 48)),
          ),
        );
      for (const path of layer.curves ?? [])
        add(
          Array.from({ length: 49 }, (_, i) => {
            const t = i / 48,
              u = 1 - t;
            const c = (j: number) =>
              u ** 3 * path[j] + 3 * u * u * t * path[j + 2] + 3 * u * t * t * path[j + 4] + t ** 3 * path[j + 6];
            return new Vector(c(0), c(1));
          }),
        );
    }
    if (!strokes.length) throw new Error("请传入折线、曲线或椭圆。");
    await confirm("画笔绘制 · " + strokes.length + " 笔，" + layers.length + " 层\n" + JSON.stringify(input));
    if (Settings.handwritingPens !== pens || Settings.handwritingPenId !== activePen)
      throw new Error("画笔已变化，请重新绘制。");
    const pts = strokes.flatMap((s) => s.points);
    const xs = pts.map((p) => p.x),
      ys = pts.map((p) => p.y);
    const minX = Math.min(...xs),
      minY = Math.min(...ys);
    const w = Math.max(...xs) - minX + 100,
      h = Math.max(...ys) - minY + 100;
    let x = origin ? origin[0] + minX - 50 : project.camera.location.x - w / 2;
    const y = origin ? origin[1] + minY - 50 : project.camera.location.y - h / 2;
    if (!origin)
      for (const r of project.stageManager
        .getEntities()
        .map((n) => n.collisionBox.getRectangle())
        .sort((a, b) => a.left - b.left)) {
        if (r.left > x + w) break;
        if (r.right >= x && r.bottom > y && r.top < y + h) x = r.right + 32;
      }
    const delta = new Vector(x - minX + 50, y - minY + 50);
    const added: InstanceType<typeof PenStroke>[] = [];
    try {
      for (const { points, color, width } of strokes) {
        const stroke = new PenStroke(project, {
          color,
          width,
          segments: points.map((p) => new PenStrokeSegment(p.add(delta), 1)),
        });
        project.stageManager.add(stroke, true);
        added.push(stroke);
      }
      project.stageManager.updateReferences({ skipSectionAdjust: true });
      project.historyManager.recordStep();
    } catch (error) {
      for (const n of added) project.stageManager.delete(n);
      project.stageManager.updateReferences();
      throw error;
    }
    project.camera.resetByRectangle(new Rectangle(new Vector(x, y), new Vector(w, h)));
    await project.docCommandBus?.flush();
    return { ...done, created: added.length, points: count, layers: layers.length };
  }
  if (name === "import_images") {
    const args = imageInput.parse(input);
    if (!!args.folder === !!args.paths || args.paths?.some((p) => !imagePattern.test(p)))
      throw new Error("请指定一个图片目录或 PNG/JPG/JPEG/WebP 文件列表");
    await confirm((args.folder ?? args.paths!.join("\n")) + (args.expectedCount ? "\n× " + args.expectedCount : ""));
    const [images, { makeImageNode }] = await Promise.all([prepareImages(args, check), import("../imageNodeFactory")]);
    check();
    const nodes = images.map((image) =>
      makeImageNode(project, image, {
        location: Vector.getZero(),
        maxDisplaySize: args.maxSize,
        wrapInSection: false,
        deferBitmapLoad: true,
      }),
    );
    return insert(project, nodes, args.columns);
  }
  if (name === "export_canvas") {
    const args = exportInput.parse(input);
    await confirm(args.scope + " → " + args.path);
    return exportFile(project, args, check);
  }
  if (name === "import_text") {
    const args = textInput.parse(input);
    if (!/\.(txt|md)$/i.test(args.path)) throw new Error("请指定 TXT 或 MD 文件");
    await confirm(args.path);
    const info = await stat(args.path);
    if (!info.isFile || info.size > 256 * 1024) throw new Error("请使用不超过 256 KB 的文本文件");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(args.path));
    check();
    input = {
      texts: args.splitLines ? text.split(/\r?\n/).filter((line) => line.trim()) : [text],
      columns: args.columns,
    };
  }
  if (name === "create_nodes" && input && typeof input === "object" && "lettering" in input) {
    const args = z
      .object({ lettering, symbol: symbol.default("●") })
      .strict()
      .parse(input);
    const points = glyphPoints(args.lettering);
    await confirm("用 " + points.length + " 个 " + args.symbol + " 节点摆出「" + args.lettering + "」");
    const nodes = points.map(() => new TextNode(project, { text: args.symbol, color: Color.fromHex("#438BD8") }));
    const result = await insert(project, nodes, undefined, points);
    if (active()) onCreate?.(nodes);
    return { ...result, lettering: args.lettering };
  }
  const args = createInput.parse(input);
  if (name === "create_nodes") await confirm(args.texts.join("\n"));
  const nodes = args.texts.map((text) => new TextNode(project, { text }));
  const result = await insert(project, nodes, args.columns);
  if (active()) onCreate?.(nodes);
  return result;
}
