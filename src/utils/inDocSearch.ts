import type { RedactedSegment } from "../types";

export interface TextMatchSpan {
  start: number;
  end: number;
}

export interface HighlightChunk {
  text: string;
  isMatch: boolean;
  matchIndex: number;
}

const MAX_MATCHES = 2000;

export function findTextMatches(text: string, query: string): TextMatchSpan[] {
  const q = query.trim();
  if (!q || !text) return [];
  const lowerText = text.toLowerCase();
  const lowerQuery = q.toLowerCase();
  const qLen = lowerQuery.length;
  const out: TextMatchSpan[] = [];
  let pos = 0;
  while (pos <= lowerText.length - qLen && out.length < MAX_MATCHES) {
    const idx = lowerText.indexOf(lowerQuery, pos);
    if (idx < 0) break;
    out.push({ start: idx, end: idx + qLen });
    pos = idx + qLen;
  }
  return out;
}

export function splitTextByMatches(
  text: string,
  query: string,
  baseMatchIndex: number
): { chunks: HighlightChunk[]; nextMatchIndex: number } {
  const matches = findTextMatches(text, query);
  if (matches.length === 0) {
    return {
      chunks: [{ text, isMatch: false, matchIndex: -1 }],
      nextMatchIndex: baseMatchIndex,
    };
  }
  const chunks: HighlightChunk[] = [];
  let cursor = 0;
  let matchIdx = baseMatchIndex;
  for (const m of matches) {
    if (m.start > cursor) {
      chunks.push({ text: text.slice(cursor, m.start), isMatch: false, matchIndex: -1 });
    }
    chunks.push({ text: text.slice(m.start, m.end), isMatch: true, matchIndex: matchIdx });
    matchIdx += 1;
    cursor = m.end;
  }
  if (cursor < text.length) {
    chunks.push({ text: text.slice(cursor), isMatch: false, matchIndex: -1 });
  }
  return { chunks, nextMatchIndex: matchIdx };
}

export function countPreviewSearchMatches(
  segments: RedactedSegment[] | undefined,
  query: string
): number {
  const q = query.trim();
  if (!q || !segments || segments.length === 0) return 0;
  let total = 0;
  for (const seg of segments) {
    const text = seg.kind === "token" ? seg.token : seg.text;
    total += findTextMatches(text, q).length;
    if (total >= MAX_MATCHES) return MAX_MATCHES;
  }
  return total;
}

export function getSegmentDisplayText(seg: RedactedSegment): string {
  return seg.kind === "token" ? seg.token : seg.text;
}
