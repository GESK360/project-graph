import type { Project } from "@/core/Project";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { ImageNode } from "@/core/stage/stageObject/entity/ImageNode";

function sameDocument(project: Project, link: URL) {
  const doc = link.searchParams.get("doc");
  if (doc !== null) return !!doc && (doc === project.v3DocId || doc === project.metadata?.docId);
  // Absolute links have no doc. Compare against the binding without opening a path from the prompt.
  if (project.uri?.scheme !== "file") return false;
  const path = (link.searchParams.get("path") ?? "").replaceAll("\\", "/");
  const bound = project.uri.fsPath.replaceAll("\\", "/");
  return /^(?:[a-z]:\/|\/\/)/i.test(bound)
    ? bound.toLowerCase() === path.toLowerCase()
    : bound.startsWith("/") && bound === path;
}

export function branchTarget(project: Project, parent?: string) {
  const link = parent && /^prg:\/\//i.test(parent) ? new URL(parent) : undefined;
  const target = link?.searchParams.get("target");
  if (
    link &&
    (link.host !== "open" ||
      link.pathname ||
      link.username ||
      link.password ||
      link.hash ||
      !target ||
      ["target", "path", "doc"].some((key) => link.searchParams.getAll(key).length > 1) ||
      !sameDocument(project, link))
  )
    throw new Error("节点链接与绑定画布不符，请重新引用。");
  const matches = project.stageManager
    .getEntities()
    .filter(
      (node): node is TextNode | ImageNode =>
        (node instanceof TextNode || node instanceof ImageNode) &&
        (target
          ? node.uuid === target
          : parent
            ? node instanceof TextNode && node.text.trim() === parent
            : node.isSelected),
    );
  const selected = !target && matches.length > 1 ? matches.filter((n) => n.isSelected) : matches;
  if (selected.length !== 1) throw new Error("请引用或选中唯一的文本节点或图片。");
  return selected[0];
}
