import { exportExt, MappingEntry } from "../types";

const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const TRAILING_TIMESTAMP_RE = /_\d{8}_\d{6}$/;

/** Extracts the stem before the final extension, matching Rust `split_filename_stem`. */
export function splitFilenameStem(filename: string): string {
  const trimmed = filename.trim();
  const dotIdx = trimmed.lastIndexOf(".");
  if (dotIdx > 0 && dotIdx < trimmed.length - 1) {
    return trimmed.slice(0, dotIdx);
  }
  return trimmed;
}

/** Sanitizes an exported document filename stem while preserving Chinese tokens like `〔企01〕`. */
export function sanitizeExportFilenameStem(raw: string, fallback = "文档"): string {
  const replaced = raw
    .trim()
    .replace(/[/\\:*?"<>|\x00-\x1f]/g, "_")
    .replace(/^[\s.]+|[\s.]+$/g, "");
  if (!replaced) return fallback;
  const truncated = Array.from(replaced)
    .slice(0, 120)
    .join("")
    .replace(/[\s.]+$/g, "");
  if (!truncated) return fallback;
  return WINDOWS_RESERVED_NAME_RE.test(truncated) ? `_${truncated}` : truncated;
}

/** Resolves the effective output stem shown in ExportSheet and passed to export/batch directory naming. */
export function computeEffectiveExportStem(
  origName: string,
  redactedNameStem: string | undefined,
  redactFilename: boolean,
  customStem?: string
): string {
  const trimmedCustom = customStem?.trim();
  if (trimmedCustom) {
    return sanitizeExportFilenameStem(trimmedCustom);
  }
  const origStem = splitFilenameStem(origName) || "文档";
  if (redactFilename && redactedNameStem && redactedNameStem.trim()) {
    return sanitizeExportFilenameStem(redactedNameStem);
  }
  return sanitizeExportFilenameStem(origStem);
}

/** Single-pass longest-match replacement so restored values are never replaced a second time. */
export function singlePassReplace(
  text: string,
  pairs: Array<{ from: string; to: string }>
): string {
  if (!text || pairs.length === 0) return text;
  const map = new Map<string, string>();
  for (const p of pairs) {
    if (p.from && !map.has(p.from)) {
      map.set(p.from, p.to);
    }
  }
  if (map.size === 0) return text;
  const sorted = Array.from(map.keys()).sort((a, b) => b.length - a.length);
  const escaped = sorted.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(escaped.join("|"), "g");
  return text.replace(re, (m) => map.get(m) ?? m);
}

/** Previews the restored filename by stripping `_已脱敏` and replacing any known tokens in the stem. */
export function computeRestoredFilenamePreview(
  filename: string,
  ext: string,
  mappings: MappingEntry[]
): { outputName: string; restored: boolean } {
  const origStem = splitFilenameStem(filename) || "文档";
  const baseStem = origStem.endsWith("_已脱敏") ? origStem.slice(0, -"_已脱敏".length) : origStem;
  const nextStem =
    mappings.length > 0 && baseStem
      ? singlePassReplace(
          baseStem,
          mappings.map((m) => ({ from: m.token, to: m.orig }))
        )
      : baseStem;
  const finalStem = sanitizeExportFilenameStem(nextStem);
  return {
    outputName: `${finalStem}_已还原.${exportExt(ext)}`,
    restored: nextStem !== baseStem,
  };
}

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
  return appendTimestampToFilename(filename?.trim() || "自定义词库.toml", date);
}

export function buildStandaloneWmapFilename(
  mappingCount: number,
  date: Date = new Date()
): string {
  return `还原钥匙_${mappingCount}条_${formatLocalExportTimestamp(date)}.wmap`;
}
