import type { MappingHistoryStats } from "../types";

/** One line that only states what is really in memory and on disk. */
export function describeHistory(stats: MappingHistoryStats): string {
  const parts: string[] = [];
  if (stats.legacyPlaintextExists) parts.push("旧版留下的未加密记录没能删除，请点「清空记录」");
  if (stats.encryptedUnreadable) parts.push("已保存的记录暂时读不出来");
  if (stats.encryptedDiskEntries > 0) parts.push(`已加密保存 ${stats.encryptedDiskEntries} 条`);
  if (stats.memoryEntries > 0) {
    parts.push(parts.length
      ? `本次打开后记下 ${stats.memoryEntries} 条`
      : `现在有 ${stats.memoryEntries} 条，退出后清除`);
  }
  return parts.join(" · ") || "现在没有记录";
}
