import type { DocRestoreResult, MappingEntry, RestoreDoc } from "../types";

/** Without a key the output always equals the input, so exporting or copying it as restored is refused. */
export const NO_KEY_TEXT = "还没载入钥匙，载入后才能还原和导出。";

export type RestoreStatusKind =
  | "empty" | "pending" | "fuzzy" | "no_key" | "no_key_marks" | "unmatched" | "wrong_key" | "partial" | "done";

export interface RestoreStatus {
  kind: RestoreStatusKind;
  /** Only `done` is `ok`: green means nothing is known to be left over. */
  tone: "ok" | "warn" | "neutral";
  text: string;
  /** Short label for the tab badge. */
  badge: string;
  /** Originals in the key that no document used. */
  missing: string[];
}

export function restoreStatus(
  docs: RestoreDoc[],
  results: Record<string, DocRestoreResult>,
  mappings: MappingEntry[]
): RestoreStatus {
  const status = (
    kind: RestoreStatusKind,
    tone: RestoreStatus["tone"],
    badge: string,
    text: string,
    missing: string[] = []
  ): RestoreStatus => ({ kind, tone, badge, text, missing });
  const count = `${docs.length} 份`;

  const filled = docs.filter((d) => d.aiText.trim());
  if (filled.length === 0) return status("empty", "neutral", count, "拖入 AI 返回稿即可开始。");
  if (filled.some((d) => !results[d.id])) return status("pending", "neutral", count, "正在还原…");

  const all = filled.map((d) => results[d.id]);
  const sum = (key: "exactCount" | "fuzzyCount" | "unmatchedCount") => all.reduce((n, r) => n + r[key], 0);
  const [exact, fuzzy, unmatched] = [sum("exactCount"), sum("fuzzyCount"), sum("unmatchedCount")];

  if (fuzzy > 0) {
    const rest = unmatched > 0 ? `，另有 ${unmatched} 处标记没有匹配` : "";
    const badge = unmatched > 0 ? `${fuzzy + unmatched} 待处理` : `${fuzzy} 疑似`;
    return status("fuzzy", "warn", badge, `已还原 ${exact} 处，有 ${fuzzy} 处疑似被 AI 改写${rest}。`);
  }
  if (mappings.length === 0) {
    return unmatched > 0
      ? status("no_key_marks", "warn", `${unmatched} 未还原`, `有 ${unmatched} 处标记还没还原，请导入对应的钥匙。`)
      : status("no_key", "neutral", "未载入钥匙", NO_KEY_TEXT);
  }
  if (exact === 0) {
    return status("wrong_key", "warn", "钥匙不匹配", "这把钥匙没有匹配到任何内容，可能不是这份稿件的。");
  }
  if (unmatched > 0) {
    return status("unmatched", "warn", `${unmatched} 未匹配`, `已还原 ${exact} 处，还有 ${unmatched} 处标记不在这把钥匙里。`);
  }

  const used = new Set<string>();
  for (const seg of all.flatMap((r) => r.segments)) if (seg.kind === "restored") used.add(seg.token);
  const missing = mappings
    // Some values only occur in the file name.
    .filter((m) => !used.has(m.token) && !filled.some((d) => d.name.includes(m.token)))
    .map((m) => m.orig);
  if (missing.length > 0) {
    return status(
      "partial",
      "warn",
      "待核对",
      `已还原 ${exact} 处。钥匙里还有 ${missing.length} 项没在稿件中找到，可能被改写、删除，或在其他稿件里，请核对。`,
      missing
    );
  }
  return status("done", "ok", "已还原", `已还原 ${exact} 处，没有发现遗漏。发出前请再看一遍。`);
}

/** Label of one queue row; `null` when its own warnings already say enough. */
export function restoreDocLabel(
  res: DocRestoreResult | undefined,
  hasKey: boolean
): { text: string; ok: boolean } | null {
  if (!res || res.fuzzyCount > 0 || res.unmatchedCount > 0) return null;
  if (res.exactCount > 0) return { text: "已还原", ok: true };
  return { text: hasKey ? "没有匹配" : "未载入钥匙", ok: false };
}

export interface RestoreLegendItem {
  kind: "restored" | "fuzzy" | "unmatched";
  count: number;
  text: string;
}

/** Explains only the colors the shown document really contains. */
export function restoreLegend(
  res: DocRestoreResult | undefined,
  highlightRestored: boolean
): RestoreLegendItem[] {
  if (!res) return [];
  const items: RestoreLegendItem[] = [];
  if (highlightRestored && res.exactCount > 0) {
    items.push({ kind: "restored", count: res.exactCount, text: `已还原 ${res.exactCount}` });
  }
  if (res.fuzzyCount > 0) {
    items.push({ kind: "fuzzy", count: res.fuzzyCount, text: `疑似 ${res.fuzzyCount}` });
  }
  if (res.unmatchedCount > 0) {
    items.push({ kind: "unmatched", count: res.unmatchedCount, text: `未匹配 ${res.unmatchedCount}` });
  }
  return items;
}

export function copiedRestoredText(res: DocRestoreResult): string {
  const left = res.fuzzyCount + res.unmatchedCount;
  if (left > 0) return `已复制，其中 ${left} 处还没还原`;
  return res.exactCount > 0 ? "已复制当前还原终稿" : "已复制，但没有还原任何内容";
}

export function exportedRestoredText(count: number, results: DocRestoreResult[]): string {
  const untouched = results.filter((r) => r.exactCount === 0).length;
  const unmatched = results.reduce((n, r) => n + r.unmatchedCount, 0);
  const notes = [
    untouched > 0 ? `其中 ${untouched} 份没有还原任何内容` : "",
    unmatched > 0 ? `还有 ${unmatched} 处标记没有还原` : "",
  ].filter(Boolean);
  return notes.length > 0 ? `已导出 ${count} 份，${notes.join("，")}` : `已导出 ${count} 份还原终稿`;
}
