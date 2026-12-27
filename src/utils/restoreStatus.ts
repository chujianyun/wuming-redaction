import type { DocRestoreResult, MappingEntry, RestoreDoc } from "../types";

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
      : status("no_key", "neutral", "未载入钥匙", "还没载入钥匙，暂时无法判断是否需要还原。");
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
