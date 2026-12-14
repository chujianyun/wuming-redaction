import type { EntityCategory, MappingEntry, RedactedSegment } from "../types";

export const LOW_CONFIDENCE = 0.85;

export interface SuspectItem {
  text: string;
  category: EntityCategory;
  reason: string;
}

export type ReviewItem =
  | { segIdx: number; key: string; kind: "suspect"; suspect: SuspectItem }
  | { segIdx: number; key: string; kind: "token"; entry: MappingEntry };

export function isLowConfidence(seg: RedactedSegment): boolean {
  return (
    seg.kind === "token" &&
    seg.source === "model" &&
    typeof seg.confidence === "number" &&
    seg.confidence < LOW_CONFIDENCE
  );
}

/**
 * Everything still waiting for a decision, in document order. A decision applies to every occurrence
 * of a term, so each term appears once.
 */
export function reviewItems(
  segments: RedactedSegment[],
  reviewed: ReadonlySet<string>
): ReviewItem[] {
  const seen = new Set<string>();
  const items: ReviewItem[] = [];
  segments.forEach((seg, segIdx) => {
    if (seg.kind === "plain") return;
    const key = seg.kind === "suspect" ? seg.text : seg.orig;
    if (reviewed.has(key) || seen.has(key)) return;
    if (seg.kind === "suspect") {
      const { text, category, reason } = seg;
      items.push({ segIdx, key, kind: "suspect", suspect: { text, category, reason } });
    } else if (isLowConfidence(seg)) {
      const { token, orig, category, source, confidence } = seg;
      items.push({
        segIdx,
        key,
        kind: "token",
        entry: { token, orig, category, source, confidence },
      });
    } else {
      return;
    }
    seen.add(key);
  });
  return items;
}

/** Terms that would leave the app unredacted without the user having looked at them. */
export function countSuspects(
  segments: RedactedSegment[] | undefined,
  reviewed: ReadonlySet<string>
): number {
  return segments ? reviewItems(segments, reviewed).filter((i) => i.kind === "suspect").length : 0;
}
