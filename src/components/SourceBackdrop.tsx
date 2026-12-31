import React, { RefObject, useMemo } from "react";
import {
  getCategoryColorGroup,
  type MatchSource,
  type PlaceholderColorMode,
  type RedactedSegment,
  type RedactionMode,
} from "../types";
import { splitTextByMatches } from "../utils/inDocSearch";
import { isLowConfidence } from "../utils/review";
import { sourceRuns } from "../utils/sourceMarks";

interface SourceBackdropProps {
  innerRef: RefObject<HTMLDivElement | null>;
  content: string;
  segments: RedactedSegment[];
  readOnly: boolean;
  selectedSegIdx: number | null;
  sourceFilter: MatchSource | null;
  reviewedTerms: ReadonlySet<string>;
  sessionOnlyTermSet?: ReadonlySet<string>;
  placeholderColorMode?: PlaceholderColorMode;
  redactionMode?: RedactionMode;
  searchQuery?: string;
  activeSearchIndex?: number;
}

/**
 * The original text drawn behind the editor, with redacted words in the colours of their markers.
 * A textarea cannot colour parts of its text, so it keeps the caret, selection and input while its
 * own text is transparent.
 */
export function SourceBackdrop({
  innerRef,
  content,
  segments,
  readOnly,
  selectedSegIdx,
  sourceFilter,
  reviewedTerms,
  sessionOnlyTermSet,
  placeholderColorMode = "source",
  redactionMode = "placeholder",
  searchQuery = "",
  activeSearchIndex = -1,
}: SourceBackdropProps) {
  const runs = useMemo(() => sourceRuns(content, segments), [content, segments]);

  const useCategoryColors =
    redactionMode === "placeholder" && placeholderColorMode === "category";

  const markClass = (seg: RedactedSegment, idx: number): string | undefined => {
    if (seg.kind === "plain") return undefined;
    if (seg.kind === "suspect") {
      if (reviewedTerms.has(seg.text)) return undefined;
      return `src-suspect ${selectedSegIdx === idx ? "selected" : ""}`;
    }
    const isSessionOnly = Boolean(sessionOnlyTermSet?.has(seg.orig));
    return [
      "src-tok",
      `source-${seg.source}`,
      isSessionOnly ? "source-session" : "",
      useCategoryColors && !isSessionOnly
        ? `color-by-category cat-${getCategoryColorGroup(seg.category)}`
        : "",
      selectedSegIdx === idx ? "selected" : "",
      sourceFilter !== null && seg.source !== sourceFilter ? "dimmed" : "",
      isLowConfidence(seg) && !reviewedTerms.has(seg.orig) ? "low-confidence" : "",
    ]
      .filter(Boolean)
      .join(" ");
  };

  const trimmedQuery = searchQuery.trim();
  let matchCursor = 0;

  return (
    <div className={`editor-backdrop ${readOnly ? "readonly" : ""}`} aria-hidden="true">
      <div className="editor-backdrop-text" data-testid="source-backdrop" ref={innerRef}>
        {runs.map((run, i) => {
          // Textareas show every kind of line break as one.
          const text = run.text.replace(/\r\n?/g, "\n");
          const cls = run.segIdx === null ? undefined : markClass(segments[run.segIdx], run.segIdx);
          let contentNode: React.ReactNode = text;
          if (trimmedQuery) {
            const { chunks, nextMatchIndex } = splitTextByMatches(text, trimmedQuery, matchCursor);
            matchCursor = nextMatchIndex;
            if (chunks.length > 1 || chunks[0]?.isMatch) {
              contentNode = chunks.map((chunk, cIdx) =>
                chunk.isMatch ? (
                  <mark
                    key={cIdx}
                    className={`search-hit${
                      chunk.matchIndex === activeSearchIndex ? " active" : ""
                    }`}
                    data-source-match-idx={chunk.matchIndex}
                  >
                    {chunk.text}
                  </mark>
                ) : (
                  <React.Fragment key={cIdx}>{chunk.text}</React.Fragment>
                )
              );
            }
          }
          return cls ? (
            <span key={i} className={cls} data-source-index={run.segIdx}>
              {contentNode}
            </span>
          ) : (
            <React.Fragment key={i}>{contentNode}</React.Fragment>
          );
        })}
      </div>
    </div>
  );
}
