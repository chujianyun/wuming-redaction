const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const TRAILING_TIMESTAMP_RE = /_\d{8}_\d{6}$/;

/** Formats a local wall-clock timestamp as `YYYYMMDD_HHMMSS` for exported filenames. */
export function formatLocalExportTimestamp(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

/** Sanitizes a dynamic segment so it is safe on both Windows and macOS filesystems. */
export function sanitizeFilenameSegment(
  raw: string,
  fallback = "未命名",
  maxChars = 40
): string {
  const replaced = raw
    .replace(/[/\\:*?"<>|\x00-\x1f]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[\s._]+|[\s._]+$/g, "");
  if (!replaced) return fallback;
  const truncated = Array.from(replaced)
    .slice(0, maxChars)
    .join("")
    .replace(/[\s._]+$/g, "");
  if (!truncated) return fallback;
  return WINDOWS_RESERVED_NAME_RE.test(truncated) ? `_${truncated}` : truncated;
}

/** Appends `_YYYYMMDD_HHMMSS` before the file extension unless already present. */
export function appendTimestampToFilename(
  filename: string,
  date: Date = new Date()
): string {
  const trimmed = filename.trim();
  const dotIdx = trimmed.lastIndexOf(".");
  const hasExt = dotIdx > 0 && dotIdx < trimmed.length - 1;
  const stem = hasExt ? trimmed.slice(0, dotIdx) : trimmed;
  const ext = hasExt ? trimmed.slice(dotIdx + 1) : "";
  const nextStem = TRAILING_TIMESTAMP_RE.test(stem)
    ? stem
    : `${stem}_${formatLocalExportTimestamp(date)}`;
  return ext ? `${nextStem}.${ext}` : nextStem;
}

export function buildProfileExportFilename(
  profileName?: string,
  date: Date = new Date()
): string {
  const safeName = sanitizeFilenameSegment(profileName ?? "", "");
  const base = safeName ? `词库包_${safeName}` : "词库包";
  return `${base}_${formatLocalExportTimestamp(date)}.json`;
}

export function buildDepartmentTomlFilename(
  filename?: string,
  date: Date = new Date()
): string {
  return appendTimestampToFilename(filename?.trim() || "共用词库.toml", date);
}

export function buildStandaloneWmapFilename(
  mappingCount: number,
  date: Date = new Date()
): string {
  return `还原钥匙_${mappingCount}条_${formatLocalExportTimestamp(date)}.wmap`;
}
