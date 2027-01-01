import type { DocRestoreResult, MappingEntry, RedactionMode, RestoreDoc } from "../types";

/** Without a key the output always equals the input, so exporting or copying it as restored is refused. */
export const NO_KEY_TEXT = "还没载入钥匙，载入后才能还原和导出。";

/** Irreversible mask mode uses `*` placeholders that collide (e.g. `****`), so it can never be restored. */
export function canUseRedactionModeForRestore(mode: RedactionMode): boolean {
  return mode !== "mask";
}

export type RestoreStatusKind =
  | "empty"
  | "pending"
  | "fuzzy"
  | "no_key"
  | "no_key_marks"
  | "unmatched"
  | "wrong_key"
  | "partial"
  | "synthetic_done"
  | "done";

export interface RestoreStatus {
  kind: RestoreStatusKind;
  /** `ok` = placeholder mode with zero known residuals; `info` = synthetic mode with all key entries matched. */
  tone: "ok" | "info" | "warn" | "neutral";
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

  if (mappings.length === 0) {
    return unmatched > 0
      ? status("no_key_marks", "warn", `${unmatched} 未还原`, `有 ${unmatched} 处标记还没还原，请导入对应的钥匙。`)
      : status("no_key", "neutral", "未载入钥匙", NO_KEY_TEXT);
  }

  // Occurrences are disjoint body segments. Unseen key entries have no known occurrence count.
  const seen = new Set<string>();
  for (const result of all) for (const seg of result.segments) {
    if (seg.kind === "restored") seen.add(seg.token);
    if (seg.kind === "fuzzy") seen.add(seg.expectedToken);
  }
  const missing = mappings
    .filter(m => !seen.has(m.token) && !filled.some(d => d.name.includes(m.token)))
    .map(m => m.orig);
  const blank = docs.length - filled.length;
  const noMatch = all.filter(r => !r.exactCount && !r.fuzzyCount && !r.unmatchedCount).length;
  const notes = [
    missing.length ? `钥匙中另有 ${missing.length} 项未在稿件中出现（可能被 AI 删改）` : "",
    blank ? `${blank} 份空稿` : "",
    noMatch ? `${noMatch} 份未命中` : "",
  ].filter(Boolean);
  const extra = notes.length ? `${notes.join("，")}。` : "";
  if (!exact && !fuzzy) {
    return status("wrong_key", "warn", "待核对",
      `这把钥匙没有匹配到任何内容，请核对稿件和钥匙。${unmatched ? `发现 ${unmatched} 处未匹配。` : ""}${extra}`, missing);
  }
  if (fuzzy || unmatched) {
    const left = fuzzy + unmatched;
    const detail = [fuzzy && `疑似改写 ${fuzzy}`, unmatched && `未匹配 ${unmatched}`].filter(Boolean);
    return status(fuzzy ? "fuzzy" : "unmatched", "warn", `${left} 待处理`,
      `已还原 ${exact} 处，发现 ${left} 处未还原（${detail.join("、")}）。${extra}`, missing);
  }
  if (extra) {
    return status("partial", "warn", "待核对", `已还原 ${exact} 处，${extra}`, missing);
  }
  if (all.some(r => r.syntheticMode)) {
    return status(
      "synthetic_done",
      "info",
      "已还原",
      `已还原 ${exact} 处，钥匙中全部 ${mappings.length} 项均已命中。仿真词若被 AI 改写过，系统无法自动识别，导出前请抽查。`
    );
  }
  return status("done", "ok", "已还原", `已还原 ${exact} 处，未发现残留标记。`);
}

/** Buttons and shortcuts must use the same complete, current batch. */
export function restoreOutputAvailability(
  docs: RestoreDoc[], activeId: string | null, rows: Record<string, DocRestoreResult>,
  mappings: MappingEntry[], blocked: boolean
) {
  const available = (doc: RestoreDoc) => !blocked && mappings.length > 0 && !!doc.aiText.trim()
    && !!rows[doc.id] && (rows[doc.id].exactCount > 0 || mappings.some(m => doc.name.includes(m.token)));
  const active = docs.find(d => d.id === activeId);
  const canCopy = !!active && available(active);
  const canSaveCurrent = canCopy && !!active && !rows[active.id]?.fuzzyCount;
  const canExport = docs.length > 0 && docs.every(d => available(d) && !rows[d.id].fuzzyCount);

  let exportBlockedReason = "";
  if (docs.length > 0 && !canExport) {
    if (blocked) exportBlockedReason = "请先核对或解锁本批钥匙后再导出";
    else if (mappings.length === 0) exportBlockedReason = NO_KEY_TEXT;
    else if (docs.some(d => (rows[d.id]?.fuzzyCount ?? 0) > 0)) exportBlockedReason = "还有疑似被 AI 改写的标记待确认，确认后即可导出";
    else if (docs.some(d => !d.aiText.trim())) exportBlockedReason = "队列中存在空白稿件，请先补充内容或移出后再导出";
    else exportBlockedReason = "当前钥匙未命中队列中的全部稿件，请先核对钥匙或移出未命中稿件";
  }

  return { canCopy, canSaveCurrent, canExport, exportBlockedReason };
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
