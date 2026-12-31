import React, { RefObject, useLayoutEffect, useMemo, useRef } from "react";
import type { RestoreSegment } from "../types";
import { restoreSourceRuns } from "../utils/restoreMarks";

interface RestoreSourceBackdropProps {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  aiText: string;
  segments: RestoreSegment[];
  readOnly: boolean;
  highlightRestored: boolean;
  selectedSegIdx: number | null;
}

/**
 * Draws the AI-returned text behind the middle-pane textarea with restored, fuzzy, and unmatched
 * spans highlighted in matching colours. Marks never alter text geometry, keeping caret, selection,
 * and linked scroll aligned across both read-only Office and editable plain-text modes.
 */
export function RestoreSourceBackdrop({
  textareaRef,
  aiText,
  segments,
  readOnly,
  highlightRestored,
  selectedSegIdx,
}: RestoreSourceBackdropProps) {
  const innerRef = useRef<HTMLDivElement>(null);
  const alignRef = useRef<() => void>(() => {});
  const runs = useMemo(() => restoreSourceRuns(aiText, segments), [aiText, segments]);

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    const inner = innerRef.current;
    if (!textarea || !inner) return;
    const follow = () => {
      inner.style.transform = `translateY(${-textarea.scrollTop}px)`;
    };
    const align = () => {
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

  useLayoutEffect(() => alignRef.current(), [runs]);

  const markClass = (segIdx: number): string | undefined => {
    const seg = segments[segIdx];
    if (!seg || seg.kind === "plain") return undefined;
    if (seg.kind === "restored" && !highlightRestored) return undefined;
    return [
      "src-restore-tok",
      `src-restore-${seg.kind}`,
      selectedSegIdx === segIdx ? "selected" : "",
    ]
      .filter(Boolean)
      .join(" ");
  };

  return (
    <div className={`editor-backdrop ${readOnly ? "readonly" : ""}`} aria-hidden="true">
      <div
        className="editor-backdrop-text"
        data-testid="restore-source-backdrop"
        ref={innerRef}
      >
        {runs.map((run, i) => {
          const text = run.text.replace(/\r\n?/g, "\n");
          const cls = run.segIdx === null ? undefined : markClass(run.segIdx);
          return cls && run.segIdx !== null ? (
            <span
              key={i}
              className={cls}
              data-restore-src-seg={run.segIdx}
              data-restore-kind={segments[run.segIdx]?.kind}
            >
              {text}
            </span>
          ) : (
            <React.Fragment key={i}>{text}</React.Fragment>
          );
        })}
      </div>
    </div>
  );
}
