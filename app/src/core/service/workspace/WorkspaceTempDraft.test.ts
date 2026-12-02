import { describe, expect, it } from "vitest";
import {
  buildTempDraftName,
  formatDraftDate,
  formatDraftPeriodRange,
  getDraftPeriodBounds,
  isSameOrInsideWorkspacePath,
  isTimestampInDraftPeriod,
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

  it("computes daily, weekly (Mon-Sun), and monthly bounds including cross-year and leap Feb", () => {
    const dec8 = new Date(2026, 11, 8, 15, 20, 0);
    const weeklyDec8 = getDraftPeriodBounds("weekly", dec8);
    expect([weeklyDec8.start.getFullYear(), weeklyDec8.start.getMonth() + 1, weeklyDec8.start.getDate()]).toEqual([
      2026, 12, 7,
    ]);
    expect([weeklyDec8.end.getFullYear(), weeklyDec8.end.getMonth() + 1, weeklyDec8.end.getDate()]).toEqual([
      2026, 12, 13,
    ]);

    const dec31 = new Date(2026, 11, 31, 23, 59, 0);
    const weeklyCrossYear = getDraftPeriodBounds("weekly", dec31);
    expect([
      weeklyCrossYear.start.getFullYear(),
      weeklyCrossYear.start.getMonth() + 1,
      weeklyCrossYear.start.getDate(),
    ]).toEqual([2026, 12, 28]);
    expect([
      weeklyCrossYear.end.getFullYear(),
      weeklyCrossYear.end.getMonth() + 1,
      weeklyCrossYear.end.getDate(),
    ]).toEqual([2027, 1, 3]);

    const leapFeb = getDraftPeriodBounds("monthly", new Date(2024, 1, 15));
    expect(leapFeb.end.getDate()).toBe(29);

    expect(isTimestampInDraftPeriod(new Date(2026, 11, 7, 0, 0, 0, 0).getTime(), "weekly", dec8)).toBe(true);
    expect(isTimestampInDraftPeriod(new Date(2026, 11, 6, 23, 59, 59, 999).getTime(), "weekly", dec8)).toBe(false);
    expect(isTimestampInDraftPeriod(new Date(2026, 11, 31, 23, 59, 59, 999).getTime(), "monthly", dec8)).toBe(true);
    expect(isTimestampInDraftPeriod(new Date(2026, 11, 8, 0, 0, 0, 0).getTime(), "daily", dec8)).toBe(true);
    expect(isTimestampInDraftPeriod(new Date(2026, 11, 7, 23, 59, 59, 999).getTime(), "daily", dec8)).toBe(false);
  });

  it("formats compact and full period ranges across same-month, cross-month, and cross-year", () => {
    const decMonth = getDraftPeriodBounds("monthly", new Date(2026, 11, 8));
    expect(formatDraftPeriodRange(decMonth.start, decMonth.end, "YYYY-MM-DD", true)).toBe("2026-12 01-31");
    expect(formatDraftPeriodRange(decMonth.start, decMonth.end, "YYYY-MM-DD", false)).toBe("2026-12-01 - 2026-12-31");

    const dec8Week = getDraftPeriodBounds("weekly", new Date(2026, 11, 8));
    expect(formatDraftPeriodRange(dec8Week.start, dec8Week.end, "YYYY-M-D", true)).toBe("2026-12 7-13");
    expect(formatDraftPeriodRange(dec8Week.start, dec8Week.end, "YYYY年M月D日 HH:mm", true)).toBe(
      "2026年12月 7日-13日",
    );

    const crossMonthWeek = getDraftPeriodBounds("weekly", new Date(2026, 11, 3));
    expect(formatDraftPeriodRange(crossMonthWeek.start, crossMonthWeek.end, "YYYY-MM-DD", true)).toBe(
      "2026-11-30 - 12-06",
    );
    expect(formatDraftPeriodRange(crossMonthWeek.start, crossMonthWeek.end, "YYYY-M-D", true)).toBe(
      "2026-11-30 - 12-6",
    );

    const crossYearWeek = getDraftPeriodBounds("weekly", new Date(2026, 11, 31));
    expect(formatDraftPeriodRange(crossYearWeek.start, crossYearWeek.end, "YYYY-M-D", true)).toBe(
      "2026-12-28 - 2027-1-3",
    );
    expect(formatDraftPeriodRange(crossYearWeek.start, crossYearWeek.end, "YYYY-MM-DD", true)).toBe(
      "2026-12-28 - 2027-01-03",
    );

    expect(formatDraftPeriodRange(dec8Week.start, dec8Week.end, "YYYY-MM", true)).toBe("2026-12 07-13");

    expect(
      buildTempDraftName("周记 ", "YYYY-M-D", new Date(2026, 11, 8), {
        schedule: "weekly",
        showPeriodRange: true,
        compactRange: true,
      }),
    ).toBe("周记 2026-12 7-13");
  });

  it("formats compact period ranges for month-day, day-month-year, and single-token formats", () => {
    const decMonth = getDraftPeriodBounds("monthly", new Date(2026, 11, 8));
    const dec8Week = getDraftPeriodBounds("weekly", new Date(2026, 11, 8));
    const crossMonthWeek = getDraftPeriodBounds("weekly", new Date(2026, 11, 3));
    const crossYearWeek = getDraftPeriodBounds("weekly", new Date(2026, 11, 31));

    // 无年份 MM-DD / M-D / MM.DD / M月D日 / MMDD
    expect(formatDraftPeriodRange(decMonth.start, decMonth.end, "MM-DD", true)).toBe("12 01-31");
    expect(formatDraftPeriodRange(dec8Week.start, dec8Week.end, "M-D", true)).toBe("12 7-13");
    expect(formatDraftPeriodRange(decMonth.start, decMonth.end, "MM.DD", true)).toBe("12 01-31");
    expect(formatDraftPeriodRange(dec8Week.start, dec8Week.end, "M月D日", true)).toBe("12月 7日-13日");
    expect(formatDraftPeriodRange(dec8Week.start, dec8Week.end, "MMDD", true)).toBe("12 07-13");

    expect(formatDraftPeriodRange(crossMonthWeek.start, crossMonthWeek.end, "MM-DD", true)).toBe("11-30 - 12-06");
    expect(formatDraftPeriodRange(crossMonthWeek.start, crossMonthWeek.end, "M月D日", true)).toBe("11月30日 - 12月6日");

    expect(formatDraftPeriodRange(crossYearWeek.start, crossYearWeek.end, "MM-DD", true)).toBe(
      "2026-12-28 - 2027-01-03",
    );
    expect(formatDraftPeriodRange(crossYearWeek.start, crossYearWeek.end, "M-D", true)).toBe("2026-12-28 - 2027-1-3");
    expect(formatDraftPeriodRange(crossYearWeek.start, crossYearWeek.end, "MM.DD", true)).toBe(
      "2026.12.28 - 2027.01.03",
    );
    expect(formatDraftPeriodRange(crossYearWeek.start, crossYearWeek.end, "M月D日", true)).toBe(
      "2026年12月28日 - 2027年1月3日",
    );
    expect(formatDraftPeriodRange(crossYearWeek.start, crossYearWeek.end, "MMDD", true)).toBe("20261228 - 20270103");

    // DD-MM / D.M
    expect(formatDraftPeriodRange(decMonth.start, decMonth.end, "DD-MM", true)).toBe("01-31 12");
    expect(formatDraftPeriodRange(crossMonthWeek.start, crossMonthWeek.end, "DD-MM", true)).toBe("30-11 - 06-12");
    expect(formatDraftPeriodRange(crossYearWeek.start, crossYearWeek.end, "DD-MM", true)).toBe(
      "28-12-2026 - 03-01-2027",
    );

    // MM-DD-YYYY / DD-MM-YYYY / MM-YYYY
    expect(formatDraftPeriodRange(decMonth.start, decMonth.end, "MM-DD-YYYY", true)).toBe("12 01-31 2026");
    expect(formatDraftPeriodRange(crossMonthWeek.start, crossMonthWeek.end, "MM-DD-YYYY", true)).toBe(
      "11-30 - 12-06-2026",
    );
    expect(formatDraftPeriodRange(crossYearWeek.start, crossYearWeek.end, "MM-DD-YYYY", true)).toBe(
      "12-28-2026 - 01-03-2027",
    );

    expect(formatDraftPeriodRange(decMonth.start, decMonth.end, "DD-MM-YYYY", true)).toBe("01-31 12-2026");
    expect(formatDraftPeriodRange(crossMonthWeek.start, crossMonthWeek.end, "DD-MM-YYYY", true)).toBe(
      "30-11 - 06-12-2026",
    );
    expect(formatDraftPeriodRange(crossYearWeek.start, crossYearWeek.end, "DD-MM-YYYY", true)).toBe(
      "28-12-2026 - 03-01-2027",
    );

    expect(formatDraftPeriodRange(decMonth.start, decMonth.end, "MM-YYYY", true)).toBe("01-31 12-2026");

    // 单 token 格式（仅 DD / 仅 MM / 仅 YYYY）
    expect(formatDraftPeriodRange(decMonth.start, decMonth.end, "DD", true)).toBe("01-31");
    expect(formatDraftPeriodRange(dec8Week.start, dec8Week.end, "D日", true)).toBe("7日-13日");
    expect(formatDraftPeriodRange(decMonth.start, decMonth.end, "MM", true)).toBe("12 01-31");
    expect(formatDraftPeriodRange(decMonth.start, decMonth.end, "YYYY", true)).toBe("2026-12 01-31");
  });
});
