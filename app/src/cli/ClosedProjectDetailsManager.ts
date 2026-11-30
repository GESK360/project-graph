import type { Value } from "platejs";

export class DetailsManager {
  public static detailsToMarkdown(details: Value): string {
    if (!Array.isArray(details) || details.length === 0) return "";
    const blocks: string[] = [];
    const extractText = (node: unknown): string => {
      if (!node || typeof node !== "object") return "";
      const rec = node as Record<string, unknown>;
      if (typeof rec.text === "string") return rec.text;
      if (Array.isArray(rec.children)) return rec.children.map(extractText).join("");
      return "";
    };
    for (const item of details) {
      const text = extractText(item).trimEnd();
      if (text.length > 0) blocks.push(text);
    }
    return blocks.join("\n\n");
  }

  public static markdownToDetails(md: string): Value {
    const trimmed = String(md ?? "").trim();
    if (!trimmed) return [];
    return trimmed.split(/\r?\n\r?\n+/).map((paragraph) => ({
      type: "p",
      children: [{ text: paragraph }],
    })) as Value;
  }
}
