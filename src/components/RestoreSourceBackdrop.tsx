import React, { RefObject, useMemo } from "react";
import type { RestoreSegment } from "../types";
import { restoreSourceRuns } from "../utils/restoreMarks";

interface RestoreSourceBackdropProps {
  innerRef: RefObject<HTMLDivElement | null>;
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
  innerRef,
  aiText,
  segments,
  readOnly,
  highlightRestored,
  selectedSegIdx,
}: RestoreSourceBackdropProps) {
  const runs = useMemo(() => restoreSourceRuns(aiText, segments), [aiText, segments]);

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
              data-source-index={run.segIdx}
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
