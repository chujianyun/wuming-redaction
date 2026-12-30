import type { DocRedactionResult, QueueDoc } from "../types";
import { reviewItems } from "./review";

export interface CrossDocPendingTarget {
  docId: string;
  docName: string;
  position: "first" | "last";
  count: number;
}

/**
 * Finds the next (delta = 1) or previous (delta = -1) document in queue order that has
 * pending review items, wrapping around the queue and excluding `currentDocId` unless
 * no other document has pending items.
 */
export function findNextPendingDoc(
  docs: QueueDoc[],
  resultsMap: Record<string, DocRedactionResult>,
  reviewedTerms: ReadonlySet<string>,
  currentDocId: string | null,
  delta: 1 | -1
): CrossDocPendingTarget | null {
  if (docs.length === 0) return null;
  const currentIdx = currentDocId ? docs.findIndex((d) => d.id === currentDocId) : -1;
  const startIdx = currentIdx >= 0 ? currentIdx : delta > 0 ? -1 : docs.length;

  for (let step = 1; step <= docs.length; step += 1) {
    const idx = (startIdx + delta * step + docs.length * 2) % docs.length;
    const doc = docs[idx];
    if (!doc) continue;
    if (doc.id === currentDocId && step < docs.length) continue;
    const res = resultsMap[doc.id];
    const items = res ? reviewItems(res.segments, reviewedTerms) : [];
    if (items.length > 0) {
      return {
        docId: doc.id,
        docName: doc.name,
        position: delta > 0 ? "first" : "last",
        count: items.length,
      };
    }
  }
  return null;
}

export function countTotalPendingAcrossDocs(
  docs: QueueDoc[],
  resultsMap: Record<string, DocRedactionResult>,
  reviewedTerms: ReadonlySet<string>
): number {
  let total = 0;
  for (const doc of docs) {
    const res = resultsMap[doc.id];
    if (!res) continue;
    total += reviewItems(res.segments, reviewedTerms).length;
  }
  return total;
}
