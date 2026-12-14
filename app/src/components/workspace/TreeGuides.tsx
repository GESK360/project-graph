import { cn } from "@/utils/cn";

export const INDENT = 14;

export function IndentGuides({ depth }: { depth: number }) {
  return Array.from({ length: depth }, (_, level) => (
    <span
      key={level}
      aria-hidden="true"
      data-pg-workspace-indent-guide={level}
      className="bg-muted-foreground/30 pointer-events-none absolute inset-y-0 w-px"
      style={{ left: 4 + level * INDENT + 7 }}
    />
  ));
}

export function InsertionLine({ side, depth }: { side: "before" | "after"; depth: number }) {
  return (
    <span
      aria-hidden="true"
      data-pg-workspace-drop-line={side}
      data-pg-workspace-drop-depth={depth}
      className={cn(
        "bg-primary before:bg-primary pointer-events-none absolute right-0 z-10 h-0.5 rounded-full before:absolute before:top-1/2 before:-left-1 before:size-1.5 before:-translate-y-1/2 before:rounded-full",
        side === "before" ? "top-0" : "bottom-0",
      )}
      style={{ left: 4 + depth * INDENT }}
    />
  );
}
