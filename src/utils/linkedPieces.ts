import type { LinkedPiece } from "../hooks/useLinkedScroll";
import type { RedactedSegment, RestoreSegment } from "../types";

export function redactionPieces(segments: RedactedSegment[]): LinkedPiece[] {
  return segments.map((seg) =>
    seg.kind !== "token"
      ? { left: seg.text, right: seg.text }
      : { left: seg.orig, right: seg.token }
  );
}

/**
 * Once the user confirms a rewritten marker, its segment only carries the canonical token, while the
 * AI text may still say `[企 01]`. Read the marker back from the text so later offsets stay exact.
 */
export function restorePieces(segments: RestoreSegment[], aiText: string): LinkedPiece[] {
  const marker = /[〔【[(（]\s*[一-龥]\s*\d{2,}\s*[〕】\])）]/y;
  let cursor = 0;
  return segments.map((seg) => {
    let left: string;
    let right: string;
    if (seg.kind === "plain") {
      left = right = seg.text;
    } else if (seg.kind === "fuzzy" || seg.kind === "unmatched") {
      left = right = seg.raw;
    } else if (seg.raw !== undefined) {
      left = seg.raw;
      right = seg.orig;
    } else {
      marker.lastIndex = cursor;
      left = marker.exec(aiText)?.[0] ?? seg.token;
      right = seg.orig;
    }
    cursor += left.length;
    return { left, right };
  });
}
