import { describe, expect, it } from "vitest";
import {
  buildTempDraftName,
  formatDraftDate,
  isSameOrInsideWorkspacePath,
  resolveWorkspaceRelativeFolder,
} from "./WorkspaceTempDraft";

describe("WorkspaceTempDraft", () => {
  it("matches identical or nested workspace paths case-insensitively", () => {
    expect(isSameOrInsideWorkspacePath("C:\\Workspace\\临时草稿", "c:/workspace/临时草稿")).toBe(true);
    expect(isSameOrInsideWorkspacePath("c:/workspace/临时草稿/2026", "c:/workspace/临时草稿")).toBe(true);
    expect(isSameOrInsideWorkspacePath("c:/workspace/临时草稿2", "c:/workspace/临时草稿")).toBe(false);
    expect(isSameOrInsideWorkspacePath("c:/workspace", "c:/workspace/临时草稿")).toBe(false);
  });

  it("resolves relative and inside-root folder paths and falls back on invalid values", () => {
    const root = "c:/workspace";
    expect(resolveWorkspaceRelativeFolder(root, "")).toBe("临时草稿");
    expect(resolveWorkspaceRelativeFolder(root, "草稿箱")).toBe("草稿箱");
    expect(resolveWorkspaceRelativeFolder(root, "/草稿/2026/")).toBe("草稿/2026");
    expect(resolveWorkspaceRelativeFolder(root, "C:\\Workspace\\归档\\临时草稿")).toBe("归档/临时草稿");
    expect(resolveWorkspaceRelativeFolder(root, "c:/workspace")).toBe("临时草稿");
    expect(resolveWorkspaceRelativeFolder(root, "../escape")).toBe("临时草稿");
    expect(resolveWorkspaceRelativeFolder(root, "bad:name")).toBe("临时草稿");
  });

  it("formats dates with custom tokens", () => {
    const sample = new Date(2026, 11, 2, 9, 5, 7);
    expect(formatDraftDate(sample, "YYYY-MM-DD")).toBe("2026-12-02");
    expect(formatDraftDate(sample, "YY.M.D HH-mm-ss")).toBe("26.12.2 09-05-07");
    expect(formatDraftDate(sample, "YYYYMMDD_HHmm")).toBe("20261202_0905");
  });

  it("builds temp draft names with default prefix+date, placeholder, and illegal char cleanup", () => {
    const sample = new Date(2026, 11, 2, 14, 30, 5);
    expect(buildTempDraftName("临时草稿", "YYYY-MM-DD", sample)).toBe("临时草稿2026-12-02");
    expect(buildTempDraftName("Draft-{date}-Note", "YYYYMMDD", sample)).toBe("Draft-20261202-Note");
    expect(buildTempDraftName("我的草稿 ", "", sample)).toBe("我的草稿");
    expect(buildTempDraftName("草稿:?", "YYYY/MM/DD", sample)).toBe("草稿--2026-12-02");
    expect(buildTempDraftName("   ", "", sample)).toBe("临时草稿");
  });
});
