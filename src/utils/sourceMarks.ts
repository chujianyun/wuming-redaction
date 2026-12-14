import type { RedactedSegment } from "../types";

/** A run of the original text; `segIdx` is null where nothing is marked. */
export interface SourceRun {
  text: string;
  segIdx: number | null;
}

/**
 * Splits the editor's text so redacted words can be coloured like their markers in the preview.
 * Results arrive a moment after typing, so marks inside the edited part are dropped and the ones
 * before and after it stay in place.
 */
export function sourceRuns(content: string, segments: RedactedSegment[]): SourceRun[] {
  const before = segments.map((s) => (s.kind === "token" ? s.orig : s.text));
  const old = before.join("");
  const shorter = Math.min(old.length, content.length);
  let head = 0;
  while (head < shorter && old[head] === content[head]) head += 1;
  let tail = 0;
  while (tail < shorter - head && old[old.length - 1 - tail] === content[content.length - 1 - tail]) {
    tail += 1;
  }
  const shift = content.length - old.length;

  const runs: SourceRun[] = [];
  let shown = 0;
  let pos = 0;
  segments.forEach((seg, segIdx) => {
    const start = pos;
    const end = pos + before[segIdx].length;
    pos = end;
    if (seg.kind === "plain" || start === end) return;
    const unchanged = end <= head ? 0 : start >= old.length - tail ? shift : null;
    if (unchanged === null) return;
    const from = start + unchanged;
    if (from > shown) runs.push({ text: content.slice(shown, from), segIdx: null });
    shown = end + unchanged;
    runs.push({ text: content.slice(from, shown), segIdx });
  });
  if (shown < content.length) runs.push({ text: content.slice(shown), segIdx: null });
  return runs;
}
