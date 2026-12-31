import type { DocRedactionResult, EntityCategory, RedactedSegment } from "../types";
import { splitsNumber } from "./suspectRules";

const isOpen = (seg: RedactedSegment) => seg.kind !== "token";
const origOf = (seg: RedactedSegment) => (seg.kind === "token" ? seg.orig : seg.text);

/**
 * How many readable occurrences of `term` get redacted once it becomes a redaction term.
 *
 * Follows the matcher in `dictionary.rs` rather than counting text: case-sensitive, never cuts a
 * number in half, and leaves out what is already redacted. `e2e/fixtures-open-occurrences.json`
 * is checked here and against the real engine.
 */
export function countOpenOccurrences(
  segments: RedactedSegment[] | undefined,
  term: string,
  category: EntityCategory
): number {
  if (!segments || !term) return 0;
  const text = segments.map(origOf).join("");
  let count = 0;
  let pos = 0;
  let segIdx = 0;
  let segStart = 0;
  while ((pos = text.indexOf(term, pos)) !== -1) {
    const end = pos + term.length;
    if (splitsNumber(text, pos, end, category)) {
      pos += 1;
      continue;
    }
    while (segStart + origOf(segments[segIdx]).length <= pos) {
      segStart += origOf(segments[segIdx]).length;
      segIdx += 1;
    }
    let open = false;
    let wins = true;
    for (let i = segIdx, at = segStart; i < segments.length && at < end; i += 1) {
      const seg = segments[i];
      const len = origOf(seg).length;
      if (isOpen(seg)) open = open || len > 0;
      // Dictionary terms outrank rules and models; between two of them the earlier or longer wins.
      else if (seg.kind === "token" && seg.source === "dict" && (at < pos || len >= term.length)) wins = false;
      at += len;
    }
    if (open && wins) {
      count += 1;
      pos = end;
    } else {
      pos += 1;
    }
  }
  return count;
}

export interface OpenScope {
  /** Every file in the queue, ticked for export or not: a term applies to all of them. */
  total: number;
  /** The file being shown. */
  here: number;
}

export function openScope(
  results: Record<string, DocRedactionResult>,
  activeDocId: string | null,
  term: string,
  category: EntityCategory
): OpenScope {
  let total = 0;
  let here = 0;
  for (const [id, res] of Object.entries(results)) {
    const n = countOpenOccurrences(res.segments, term, category);
    total += n;
    if (id === activeDocId) here = n;
  }
  return { total, here };
}
