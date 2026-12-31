import type { RestoreSegment } from "../types";
import { restorePieces } from "./linkedPieces";

/** One run of the AI-returned text; `segIdx` is null where nothing is marked. */
export interface RestoreSourceRun {
  text: string;
  segIdx: number | null;
  start: number;
  end: number;
}

/**
 * Splits the middle-pane AI text so restored, fuzzy, and unmatched spans can be coloured to match
 * the right-pane output. While the user edits plain text before fresh restore results arrive,
 * marks inside the edited slice drop out while everything before and after stays anchored.
 */
export function restoreSourceRuns(
  aiText: string,
  segments: RestoreSegment[]
): RestoreSourceRun[] {
  if (!aiText) return [];
  if (segments.length === 0) {
    return [{ text: aiText, segIdx: null, start: 0, end: aiText.length }];
  }

  const pieces = restorePieces(segments, aiText);
  const before = pieces.map((p) => p.left);
  const old = before.join("");
  const shorter = Math.min(old.length, aiText.length);

  let head = 0;
  while (head < shorter && old[head] === aiText[head]) head += 1;
  let tail = 0;
  while (
    tail < shorter - head &&
    old[old.length - 1 - tail] === aiText[aiText.length - 1 - tail]
  ) {
    tail += 1;
  }
  const shift = aiText.length - old.length;

  const runs: RestoreSourceRun[] = [];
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
    const to = end + unchanged;
    if (from > shown) {
      runs.push({ text: aiText.slice(shown, from), segIdx: null, start: shown, end: from });
    }
    shown = to;
    runs.push({ text: aiText.slice(from, to), segIdx, start: from, end: to });
  });

  if (shown < aiText.length) {
    runs.push({ text: aiText.slice(shown), segIdx: null, start: shown, end: aiText.length });
  }
  return runs;
}

/** Maps each non-plain segment index to its character range `[start, end)` in `aiText`. */
export function findRestoreSegmentOffsets(
  aiText: string,
  segments: RestoreSegment[]
): Map<number, { start: number; end: number }> {
  const map = new Map<number, { start: number; end: number }>();
  for (const run of restoreSourceRuns(aiText, segments)) {
    if (run.segIdx !== null) {
      map.set(run.segIdx, { start: run.start, end: run.end });
    }
  }
  return map;
}
