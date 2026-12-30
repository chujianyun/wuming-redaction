import React, { RefObject, useLayoutEffect, useMemo, useRef } from "react";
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
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  content: string;
  segments: RedactedSegment[];
  readOnly: boolean;
  selectedToken: string | null;
  selectedSuspect: string | null;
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
  textareaRef,
  content,
  segments,
  readOnly,
  selectedToken,
  selectedSuspect,
  sourceFilter,
  reviewedTerms,
  sessionOnlyTermSet,
  placeholderColorMode = "source",
  redactionMode = "placeholder",
  searchQuery = "",
  activeSearchIndex = -1,
}: SourceBackdropProps) {
  const innerRef = useRef<HTMLDivElement>(null);
  const alignRef = useRef<() => void>(() => {});
  const runs = useMemo(() => sourceRuns(content, segments), [content, segments]);

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    const inner = innerRef.current;
    if (!textarea || !inner) return;
    const follow = () => {
      inner.style.transform = `translateY(${-textarea.scrollTop}px)`;
    };
    const align = () => {
      // Fractional width minus any classic scrollbar, so both sides wrap at the same characters.
      const scrollbar = textarea.offsetWidth - textarea.clientWidth;
      inner.style.width = `${textarea.getBoundingClientRect().width - scrollbar}px`;
      follow();
    };
    alignRef.current = align;
    align();
    textarea.addEventListener("scroll", follow, { passive: true });
    const observer = new ResizeObserver(align);
    observer.observe(textarea);
    return () => {
      textarea.removeEventListener("scroll", follow);
      observer.disconnect();
    };
  }, [textareaRef]);

  // Longer text can bring in a scrollbar without resizing the editor.
  useLayoutEffect(() => alignRef.current(), [runs]);

  const useCategoryColors =
    redactionMode === "placeholder" && placeholderColorMode === "category";

  const markClass = (seg: RedactedSegment): string | undefined => {
    if (seg.kind === "plain") return undefined;
    if (seg.kind === "suspect") {
      if (reviewedTerms.has(seg.text)) return undefined;
      return `src-suspect ${selectedSuspect === seg.text ? "selected" : ""}`;
    }
    const isSessionOnly = Boolean(sessionOnlyTermSet?.has(seg.orig));
    return [
      "src-tok",
      `source-${seg.source}`,
      isSessionOnly ? "source-session" : "",
      useCategoryColors && !isSessionOnly
        ? `color-by-category cat-${getCategoryColorGroup(seg.category)}`
        : "",
      selectedToken === seg.token ? "selected" : "",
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
          const cls = run.segIdx === null ? undefined : markClass(segments[run.segIdx]);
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
            <span key={i} className={cls}>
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
