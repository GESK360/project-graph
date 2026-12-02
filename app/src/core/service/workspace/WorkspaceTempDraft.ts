export const DEFAULT_TEMP_DRAFT_FOLDER = "临时草稿";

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
 * 生成临时草稿文件名（不含 .prg 扩展名）：支持 `{date}` 占位符或前缀+日期，并过滤 Windows 非法文件名字符。
 */
export function buildTempDraftName(prefix: string, dateFormat: string, now: Date = new Date()): string {
  const trimmedFormat = dateFormat.trim();
  const datePart = trimmedFormat ? formatDraftDate(now, trimmedFormat) : "";
  const rawName = prefix.includes("{date}") ? prefix.replace(/\{date\}/g, datePart) : `${prefix}${datePart}`;
  const sanitized = rawName
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/[. ]+$/, "")
    .trim();
  return sanitized || DEFAULT_TEMP_DRAFT_FOLDER;
}
