export const DEFAULT_TEMP_DRAFT_FOLDER = "临时草稿";

export type TempDraftCreateSchedule = "everyLaunch" | "daily" | "weekly" | "monthly";

export interface TempDraftNameOptions {
  schedule?: TempDraftCreateSchedule;
  showPeriodRange?: boolean;
  compactRange?: boolean;
}

function normalizeWorkspacePath(path: string): string {
  let result = path.replace(/\\/g, "/");
  while (result.length > 1 && result.endsWith("/") && !/^[a-zA-Z]:\/$/.test(result)) {
    result = result.slice(0, -1);
  }
  if (/^[a-zA-Z]:\//.test(result)) {
    result = result[0].toLowerCase() + result.slice(1);
  }
  return result;
}

/**
 * 判断 `path` 是否与 `parent` 相同，或位于 `parent` 目录内部（Windows 下忽略盘符与大小写差异）。
 */
export function isSameOrInsideWorkspacePath(path: string, parent: string): boolean {
  const target = normalizeWorkspacePath(path).toLowerCase();
  const base = normalizeWorkspacePath(parent).toLowerCase();
  return target === base || target.startsWith(base.endsWith("/") ? base : base + "/");
}

/**
 * 解析工作空间内临时草稿目录的相对路径；支持用户填入相对路径或工作空间内的绝对路径，
 * 非法路径或指向工作空间根目录本身时回退到默认目录。
 */
export function resolveWorkspaceRelativeFolder(
  root: string,
  configured: string,
  fallback = DEFAULT_TEMP_DRAFT_FOLDER,
): string {
  const normalizedRoot = normalizeWorkspacePath(root);
  const raw = configured.replace(/\\/g, "/").trim();
  if (!raw) return fallback;

  let relative = raw;
  const normalizedRaw = normalizeWorkspacePath(raw);
  if (isSameOrInsideWorkspacePath(normalizedRaw, normalizedRoot)) {
    if (normalizedRaw.toLowerCase() === normalizedRoot.toLowerCase()) {
      return fallback;
    }
    relative = normalizedRaw.slice(normalizedRoot.length + 1);
  }

  const trimmed = relative.replace(/^\/+|\/+$/g, "");
  if (!trimmed) return fallback;

  const segments = trimmed.split("/");
  if (segments.some((seg) => !seg || seg === "." || seg === ".." || /[\\/:*?"<>|]/.test(seg))) {
    return fallback;
  }

  return segments.join("/");
}

/**
 * 按格式串格式化日期时间，单遍替换 YYYY / YY / MM / M / DD / D / HH / H / mm / m / ss / s。
 */
export function formatDraftDate(date: Date, format: string): string {
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const tokens: Record<string, string> = {
    YYYY: String(date.getFullYear()),
    YY: String(date.getFullYear()).slice(-2),
    MM: pad2(date.getMonth() + 1),
    M: String(date.getMonth() + 1),
    DD: pad2(date.getDate()),
    D: String(date.getDate()),
    HH: pad2(date.getHours()),
    H: String(date.getHours()),
    mm: pad2(date.getMinutes()),
    m: String(date.getMinutes()),
    ss: pad2(date.getSeconds()),
    s: String(date.getSeconds()),
  };
  return format.replace(/YYYY|YY|MM|M|DD|D|HH|H|mm|m|ss|s/g, (match) => tokens[match] ?? match);
}

/**
 * 按本地时间计算日/周/月周期的起止时刻（周一为一周第一天）。
 */
export function getDraftPeriodBounds(
  schedule: Exclude<TempDraftCreateSchedule, "everyLaunch">,
  now: Date = new Date(),
): { start: Date; end: Date } {
  const year = now.getFullYear();
  const month = now.getMonth();
  const day = now.getDate();

  if (schedule === "daily") {
    return {
      start: new Date(year, month, day, 0, 0, 0, 0),
      end: new Date(year, month, day, 23, 59, 59, 999),
    };
  }
  if (schedule === "weekly") {
    const mondayOffset = (now.getDay() + 6) % 7;
    const start = new Date(year, month, day - mondayOffset, 0, 0, 0, 0);
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6, 23, 59, 59, 999);
    return { start, end };
  }
  return {
    start: new Date(year, month, 1, 0, 0, 0, 0),
    end: new Date(year, month + 1, 0, 23, 59, 59, 999),
  };
}

export function isTimestampInDraftPeriod(
  timestampMs: number,
  schedule: Exclude<TempDraftCreateSchedule, "everyLaunch">,
  now: Date = new Date(),
): boolean {
  if (!Number.isFinite(timestampMs)) return false;
  const { start, end } = getDraftPeriodBounds(schedule, now);
  return timestampMs >= start.getTime() && timestampMs <= end.getTime();
}

const DATE_TOKEN_REGEX = /YYYY|YY|MM|M|DD|D/g;
const TIME_TOKEN_REGEX = /HH|H|mm|m|ss|s/g;

function stripTimeFromDateFormat(format: string): string {
  const trimmed = format.trim();
  if (!trimmed) return "";
  if (!DATE_TOKEN_REGEX.test(trimmed)) {
    DATE_TOKEN_REGEX.lastIndex = 0;
    return trimmed;
  }
  DATE_TOKEN_REGEX.lastIndex = 0;

  const dateMatches = [...trimmed.matchAll(DATE_TOKEN_REGEX)];
  const lastDateMatch = dateMatches.at(-1);
  if (!lastDateMatch || lastDateMatch.index === undefined) return trimmed;

  const afterLastDateIndex = lastDateMatch.index + lastDateMatch[0].length;
  const tail = trimmed.slice(afterLastDateIndex);
  const firstTimeInTail = tail.search(TIME_TOKEN_REGEX);
  if (firstTimeInTail < 0) return trimmed;

  // 若日期与时间之间包含文字单位（如“日”），保留该单位而剥离后续纯分隔符与时间串
  const between = tail.slice(0, firstTimeInTail);
  const cleanedBetween = between.replace(/[\s\-._/:T]+$/g, "");
  return (trimmed.slice(0, afterLastDateIndex) + cleanedBetween).trim();
}

function trimTrailingSeparators(str: string): string {
  return str.replace(/[\s\-._/]+$/g, "");
}

function formatYearMonthDayCompact(
  start: Date,
  end: Date,
  dateFormat: string,
  yearTok: { index: number; end: number },
  monthTok: { index: number; end: number },
  dayTok: { index: number; end: number },
  sameYear: boolean,
  sameMonth: boolean,
): string {
  const startFull = formatDraftDate(start, dateFormat);
  const endFull = formatDraftDate(end, dateFormat);

  if (yearTok.index < monthTok.index && monthTok.index < dayTok.index) {
    const keepUnitBetween = trimTrailingSeparators(dateFormat.slice(monthTok.end, dayTok.index));
    const ymFormat = dateFormat.slice(0, monthTok.end) + keepUnitBetween;
    const dFormat = dateFormat.slice(dayTok.index);
    const mdFormat = dateFormat.slice(monthTok.index);
    if (sameMonth) {
      return `${formatDraftDate(start, ymFormat)} ${formatDraftDate(start, dFormat)}-${formatDraftDate(end, dFormat)}`;
    }
    return sameYear ? `${startFull} - ${formatDraftDate(end, mdFormat)}` : `${startFull} - ${endFull}`;
  }

  if (monthTok.index < dayTok.index && dayTok.index < yearTok.index) {
    const mPrefix =
      dateFormat.slice(0, monthTok.end) + trimTrailingSeparators(dateFormat.slice(monthTok.end, dayTok.index));
    const dOnly = dateFormat.slice(dayTok.index, dayTok.end);
    const ySuffix = dateFormat.slice(yearTok.index);
    const mdOnly = dateFormat.slice(0, dayTok.end);
    if (sameMonth) {
      return `${formatDraftDate(start, mPrefix)} ${formatDraftDate(start, dOnly)}-${formatDraftDate(end, dOnly)} ${formatDraftDate(start, ySuffix)}`;
    }
    return sameYear ? `${formatDraftDate(start, mdOnly)} - ${endFull}` : `${startFull} - ${endFull}`;
  }

  if (dayTok.index < monthTok.index && monthTok.index < yearTok.index) {
    const dOnly = dateFormat.slice(dayTok.index, dayTok.end);
    const mySuffix = dateFormat.slice(monthTok.index);
    const dmOnly = dateFormat.slice(0, monthTok.end);
    if (sameMonth) {
      return `${formatDraftDate(start, dOnly)}-${formatDraftDate(end, dOnly)} ${formatDraftDate(start, mySuffix)}`;
    }
    return sameYear ? `${formatDraftDate(start, dmOnly)} - ${endFull}` : `${startFull} - ${endFull}`;
  }

  return `${startFull} - ${endFull}`;
}

function formatMonthDayCompact(
  start: Date,
  end: Date,
  dateFormat: string,
  monthTok: { index: number; end: number },
  dayTok: { index: number; end: number },
  sameYear: boolean,
  sameMonth: boolean,
): string {
  const startFull = formatDraftDate(start, dateFormat);
  const endFull = formatDraftDate(end, dateFormat);

  if (monthTok.index < dayTok.index) {
    const between = dateFormat.slice(monthTok.end, dayTok.index);
    const mPrefix = dateFormat.slice(0, monthTok.end) + trimTrailingSeparators(between);
    const dFormat = dateFormat.slice(dayTok.index);
    if (sameMonth) {
      return `${formatDraftDate(start, mPrefix)} ${formatDraftDate(start, dFormat)}-${formatDraftDate(end, dFormat)}`;
    }
    if (sameYear) {
      return `${startFull} - ${endFull}`;
    }
    const yearPrefix = between.includes("月") ? "YYYY年" : between === "" ? "YYYY" : `YYYY${between}`;
    const withYearFormat = dateFormat.slice(0, monthTok.index) + yearPrefix + dateFormat.slice(monthTok.index);
    return `${formatDraftDate(start, withYearFormat)} - ${formatDraftDate(end, withYearFormat)}`;
  }

  const between = dateFormat.slice(dayTok.end, monthTok.index);
  const dFormat = dateFormat.slice(0, dayTok.end);
  const mFormat = dateFormat.slice(monthTok.index);
  if (sameMonth) {
    return `${formatDraftDate(start, dFormat)}-${formatDraftDate(end, dFormat)} ${formatDraftDate(start, mFormat)}`;
  }
  if (sameYear) {
    return `${startFull} - ${endFull}`;
  }
  const yearSuffix = between === "" ? "YYYY" : `${between}YYYY`;
  const withYearFormat = `${dateFormat}${yearSuffix}`;
  return `${formatDraftDate(start, withYearFormat)} - ${formatDraftDate(end, withYearFormat)}`;
}

/**
 * 格式化按周/按月的周期持续时间区间，适配用户自定义日期格式与简略显示开关。
 */
export function formatDraftPeriodRange(start: Date, end: Date, format: string, compact: boolean): string {
  const dateFormat = stripTimeFromDateFormat(format);
  if (!dateFormat) return "";

  const startFull = formatDraftDate(start, dateFormat);
  const endFull = formatDraftDate(end, dateFormat);
  if (!compact) {
    return `${startFull} - ${endFull}`;
  }

  const sameYear = start.getFullYear() === end.getFullYear();
  const sameMonth = sameYear && start.getMonth() === end.getMonth();
  const tokens = [...dateFormat.matchAll(DATE_TOKEN_REGEX)].map((m) => ({
    token: m[0],
    index: m.index ?? 0,
    end: (m.index ?? 0) + m[0].length,
  }));

  const yearTok = tokens.find((t) => t.token === "YYYY" || t.token === "YY");
  const monthTok = tokens.find((t) => t.token === "MM" || t.token === "M");
  const dayTok = tokens.find((t) => t.token === "DD" || t.token === "D");

  if (yearTok && monthTok && dayTok) {
    return formatYearMonthDayCompact(start, end, dateFormat, yearTok, monthTok, dayTok, sameYear, sameMonth);
  }

  if (!yearTok && monthTok && dayTok) {
    return formatMonthDayCompact(start, end, dateFormat, monthTok, dayTok, sameYear, sameMonth);
  }

  const pad2 = (n: number) => String(n).padStart(2, "0");

  if (yearTok && monthTok && !dayTok) {
    if (yearTok.index < monthTok.index) {
      const sep = dateFormat.slice(yearTok.end, monthTok.index);
      const isChinese = sep.includes("年") || dateFormat.slice(monthTok.end).includes("月");
      if (sameMonth) {
        return `${startFull} ${pad2(start.getDate())}-${pad2(end.getDate())}`;
      }
      if (isChinese) {
        const sStr = `${startFull}${start.getDate()}日`;
        const eStr = sameYear ? `${end.getMonth() + 1}月${end.getDate()}日` : `${endFull}${end.getDate()}日`;
        return `${sStr} - ${eStr}`;
      }
      const joinSep = sep || "-";
      const sStr = `${startFull}${joinSep}${pad2(start.getDate())}`;
      const eStr = sameYear
        ? `${pad2(end.getMonth() + 1)}${joinSep}${pad2(end.getDate())}`
        : `${endFull}${joinSep}${pad2(end.getDate())}`;
      return `${sStr} - ${eStr}`;
    }
    const sep = dateFormat.slice(monthTok.end, yearTok.index);
    const joinSep = sep || "-";
    const mOnly = dateFormat.slice(0, monthTok.end);
    const yOnly = dateFormat.slice(yearTok.index);
    if (sameMonth) {
      return `${pad2(start.getDate())}-${pad2(end.getDate())} ${startFull}`;
    }
    const sDate = `${formatDraftDate(start, mOnly)}${joinSep}${pad2(start.getDate())}`;
    const eFull = `${formatDraftDate(end, mOnly)}${joinSep}${pad2(end.getDate())}${joinSep}${formatDraftDate(end, yOnly)}`;
    return sameYear ? `${sDate} - ${eFull}` : `${sDate}${joinSep}${formatDraftDate(start, yOnly)} - ${eFull}`;
  }

  if (!yearTok && !monthTok && dayTok) {
    const isChinese = dateFormat.includes("日");
    if (sameMonth) {
      return `${startFull}-${endFull}`;
    }
    const fmt = sameYear
      ? isChinese
        ? `M月${dateFormat}`
        : `MM-${dateFormat}`
      : isChinese
        ? `YYYY年M月${dateFormat}`
        : `YYYY-MM-${dateFormat}`;
    return `${formatDraftDate(start, fmt)} - ${formatDraftDate(end, fmt)}`;
  }

  if (!yearTok && monthTok && !dayTok) {
    const isChinese = dateFormat.includes("月");
    if (sameMonth) {
      return `${startFull} ${pad2(start.getDate())}-${pad2(end.getDate())}`;
    }
    const fmt = sameYear
      ? isChinese
        ? `${dateFormat}D日`
        : `${dateFormat}-DD`
      : isChinese
        ? `YYYY年${dateFormat}D日`
        : `YYYY-${dateFormat}-DD`;
    return `${formatDraftDate(start, fmt)} - ${formatDraftDate(end, fmt)}`;
  }

  if (yearTok && !monthTok && !dayTok) {
    if (sameMonth) {
      return `${startFull}-${pad2(start.getMonth() + 1)} ${pad2(start.getDate())}-${pad2(end.getDate())}`;
    }
    const sStr = `${startFull}-${pad2(start.getMonth() + 1)}-${pad2(start.getDate())}`;
    const eStr = sameYear
      ? `${pad2(end.getMonth() + 1)}-${pad2(end.getDate())}`
      : `${endFull}-${pad2(end.getMonth() + 1)}-${pad2(end.getDate())}`;
    return `${sStr} - ${eStr}`;
  }

  return `${startFull} - ${endFull}`;
}

/**
 * 生成临时草稿文件名（不含 .prg 扩展名）：支持 `{date}` 占位符或前缀+日期，并过滤 Windows 非法文件名字符。
 */
export function buildTempDraftName(
  prefix: string,
  dateFormat: string,
  now: Date = new Date(),
  options?: TempDraftNameOptions,
): string {
  const trimmedFormat = dateFormat.trim();
  const schedule = options?.schedule ?? "everyLaunch";
  const showPeriodRange = options?.showPeriodRange ?? false;
  const compactRange = options?.compactRange ?? true;

  let datePart = "";
  if (trimmedFormat) {
    if (showPeriodRange && (schedule === "weekly" || schedule === "monthly")) {
      const { start, end } = getDraftPeriodBounds(schedule, now);
      datePart = formatDraftPeriodRange(start, end, trimmedFormat, compactRange);
    } else {
      datePart = formatDraftDate(now, trimmedFormat);
    }
  }

  const rawName = prefix.includes("{date}") ? prefix.replace(/\{date\}/g, datePart) : `${prefix}${datePart}`;
  const sanitized = rawName
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/[. ]+$/, "")
    .trim();
  return sanitized || DEFAULT_TEMP_DRAFT_FOLDER;
}
