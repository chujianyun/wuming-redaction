import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export type TourPlacement = "right" | "left" | "bottom" | "top";

export type TourChapter = "redact" | "restore" | "more";

export const TOUR_CHAPTER_LABELS: Record<TourChapter, string> = {
  redact: "脱敏",
  restore: "还原",
  more: "更多",
};

export interface TourStep {
  id: string;
  targetSelector: string;
  title: string;
  description: string;
  preferredPlacement?: TourPlacement;
  /** Chapter the step belongs to; drives the chip and grouped progress dots. */
  chapter?: TourChapter;
}

function chapterProgress(steps: TourStep[], index: number) {
  const chapter = steps[index]?.chapter;
  if (!chapter) return null;
  const members = steps.map((s, i) => ({ s, i })).filter(({ s }) => s.chapter === chapter);
  return {
    chapter,
    label: TOUR_CHAPTER_LABELS[chapter],
    position: members.findIndex(({ i }) => i === index) + 1,
    total: members.length,
  };
}

export interface OnboardingTourProps {
  open: boolean;
  steps: TourStep[];
  stepIndex: number;
  onStepChange: (nextIndex: number) => void;
  onComplete: () => void;
  onSkip: () => void;
  onOpenWalkthrough?: () => void;
}

interface BoxRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

const SPOTLIGHT_PAD = 6;
const CARD_GAP = 14;
const VIEWPORT_MARGIN = 16;
const DEFAULT_CARD_WIDTH = 388;
const DEFAULT_CARD_HEIGHT = 210;

function clamp(val: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.max(min, Math.min(val, max));
}

function computeCardPosition(
  spotlight: BoxRect,
  cardWidth: number,
  cardHeight: number,
  vw: number,
  vh: number,
  preferred: TourPlacement = "right"
): { top: number; left: number; placement: TourPlacement } {
  const sRight = spotlight.left + spotlight.width;
  const sBottom = spotlight.top + spotlight.height;

  const order: TourPlacement[] = [
    preferred,
    ...(["right", "left", "bottom", "top"] as TourPlacement[]).filter((p) => p !== preferred),
  ];

  const candidates = order.map((placement) => {
    let left = VIEWPORT_MARGIN;
    let top = VIEWPORT_MARGIN;
    let fits = false;
    let space = 0;

    if (placement === "right") {
      left = sRight + CARD_GAP;
      top = clamp(spotlight.top, VIEWPORT_MARGIN, vh - cardHeight - VIEWPORT_MARGIN);
      space = vw - sRight - CARD_GAP - VIEWPORT_MARGIN;
      fits = left + cardWidth + VIEWPORT_MARGIN <= vw;
    } else if (placement === "left") {
      left = spotlight.left - CARD_GAP - cardWidth;
      top = clamp(spotlight.top, VIEWPORT_MARGIN, vh - cardHeight - VIEWPORT_MARGIN);
      space = spotlight.left - CARD_GAP - VIEWPORT_MARGIN;
      fits = left >= VIEWPORT_MARGIN;
    } else if (placement === "bottom") {
      top = sBottom + CARD_GAP;
      left = clamp(
        spotlight.left + spotlight.width / 2 - cardWidth / 2,
        VIEWPORT_MARGIN,
        vw - cardWidth - VIEWPORT_MARGIN
      );
      space = vh - sBottom - CARD_GAP - VIEWPORT_MARGIN;
      fits = top + cardHeight + VIEWPORT_MARGIN <= vh;
    } else {
      top = spotlight.top - CARD_GAP - cardHeight;
      left = clamp(
        spotlight.left + spotlight.width / 2 - cardWidth / 2,
        VIEWPORT_MARGIN,
        vw - cardWidth - VIEWPORT_MARGIN
      );
      space = spotlight.top - CARD_GAP - VIEWPORT_MARGIN;
      fits = top >= VIEWPORT_MARGIN;
    }

    return { placement, left, top, fits, space };
  });

  const bestFit = candidates.find((c) => c.fits);
  if (bestFit) {
    return {
      top: Math.round(bestFit.top),
      left: Math.round(bestFit.left),
      placement: bestFit.placement,
    };
  }

  // Fallback: pick placement with most available space, strictly clamped inside viewport
  const fallback = [...candidates].sort((a, b) => b.space - a.space)[0];
  return {
    top: Math.round(clamp(fallback.top, VIEWPORT_MARGIN, vh - cardHeight - VIEWPORT_MARGIN)),
    left: Math.round(clamp(fallback.left, VIEWPORT_MARGIN, vw - cardWidth - VIEWPORT_MARGIN)),
    placement: fallback.placement,
  };
}

export const OnboardingTour: React.FC<OnboardingTourProps> = ({
  open,
  steps,
  stepIndex,
  onStepChange,
  onComplete,
  onSkip,
  onOpenWalkthrough,
}) => {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [spotlightRect, setSpotlightRect] = useState<BoxRect | null>(null);
  const [cardSize, setCardSize] = useState<{ width: number; height: number }>({
    width: DEFAULT_CARD_WIDTH,
    height: DEFAULT_CARD_HEIGHT,
  });
  const [viewport, setViewport] = useState<{ width: number; height: number }>({
    width: typeof window !== "undefined" ? window.innerWidth : 1280,
    height: typeof window !== "undefined" ? window.innerHeight : 800,
  });

  const currentStep = open ? steps[stepIndex] ?? null : null;

  const measureTarget = useCallback(() => {
    if (!open || !currentStep) return false;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    setViewport({ width: vw, height: vh });

    const target = document.querySelector(currentStep.targetSelector) as HTMLElement | null;
    if (!target) {
      setSpotlightRect(null);
      return false;
    }
    const r = target.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) {
      setSpotlightRect(null);
      return false;
    }

    const left = clamp(r.left - SPOTLIGHT_PAD, 4, vw - 8);
    const top = clamp(r.top - SPOTLIGHT_PAD, 4, vh - 8);
    const right = clamp(r.right + SPOTLIGHT_PAD, left + 8, vw - 4);
    const bottom = clamp(r.bottom + SPOTLIGHT_PAD, top + 8, vh - 4);

    setSpotlightRect({
      top: Math.round(top),
      left: Math.round(left),
      width: Math.round(right - left),
      height: Math.round(bottom - top),
    });
    return true;
  }, [open, currentStep]);

  // Measure target on open/step change and retry on next frames if tab just switched
  useLayoutEffect(() => {
    if (!open || !currentStep) {
      setSpotlightRect(null);
      return;
    }

    let rafId = 0;
    let retries = 0;

    const runMeasure = () => {
      const ok = measureTarget();
      if (!ok && retries < 10) {
        retries += 1;
        rafId = window.requestAnimationFrame(runMeasure);
      }
    };

    runMeasure();
    // Measure one more time after paint to catch any layout settlement
    const settleId = window.requestAnimationFrame(() => {
      measureTarget();
    });

    const handleReflow = () => {
      measureTarget();
    };
    window.addEventListener("resize", handleReflow);
    window.addEventListener("scroll", handleReflow, true);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.cancelAnimationFrame(settleId);
      window.removeEventListener("resize", handleReflow);
      window.removeEventListener("scroll", handleReflow, true);
    };
  }, [open, currentStep, measureTarget]);

  // Measure rendered card size for accurate viewport clamping
  useLayoutEffect(() => {
    if (!open || !cardRef.current) return;
    const rect = cardRef.current.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      setCardSize((prev) =>
        Math.abs(prev.width - rect.width) > 1 || Math.abs(prev.height - rect.height) > 1
          ? { width: Math.round(rect.width), height: Math.round(rect.height) }
          : prev
      );
    }
  }, [open, stepIndex, spotlightRect, viewport.width, viewport.height]);

  // Keyboard navigation: Escape dismisses tour, Left/Right arrows step through
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onSkip();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (stepIndex >= steps.length - 1) {
          onComplete();
        } else {
          onStepChange(stepIndex + 1);
        }
      } else if (e.key === "ArrowLeft" && stepIndex > 0) {
        e.preventDefault();
        onStepChange(stepIndex - 1);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, stepIndex, steps.length, onSkip, onComplete, onStepChange]);

  if (!open || !currentStep) return null;

  const effectiveCardWidth = Math.min(DEFAULT_CARD_WIDTH, viewport.width - VIEWPORT_MARGIN * 2);
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === steps.length - 1;
  const progress = chapterProgress(steps, stepIndex);

  const cardPos = spotlightRect
    ? computeCardPosition(
        spotlightRect,
        effectiveCardWidth,
        cardSize.height,
        viewport.width,
        viewport.height,
        currentStep.preferredPlacement
      )
    : {
        top: Math.round((viewport.height - cardSize.height) / 2),
        left: Math.round((viewport.width - effectiveCardWidth) / 2),
        placement: "bottom" as TourPlacement,
      };

  return (
    <div
      className="onboarding-tour-layer"
      data-testid="onboarding-tour"
      data-step-id={currentStep.id}
      role="dialog"
      aria-modal="true"
      aria-label={`新手引导第 ${stepIndex + 1} 步：${currentStep.title}`}
      onClick={(e) => e.stopPropagation()}
    >
      {spotlightRect ? (
        <div
          className="onboarding-spotlight"
          data-testid="onboarding-spotlight"
          style={{
            top: spotlightRect.top,
            left: spotlightRect.left,
            width: spotlightRect.width,
            height: spotlightRect.height,
          }}
        />
      ) : (
        <div className="onboarding-fallback-backdrop" />
      )}

      <div
        ref={cardRef}
        className="onboarding-card"
        data-testid="onboarding-card"
        data-placement={cardPos.placement}
        style={{
          top: cardPos.top,
          left: cardPos.left,
          width: effectiveCardWidth,
        }}
      >
        <div className="onboarding-card-head">
          <div className="onboarding-head-left">
            {progress && (
              <span
                className={`onboarding-chapter-chip chapter-${progress.chapter}`}
                data-testid="onboarding-chapter"
              >
                {progress.total > 1
                  ? `${progress.label} ${progress.position}/${progress.total}`
                  : progress.label}
              </span>
            )}
            <span className="onboarding-step-badge" data-testid="onboarding-step-indicator">
              {stepIndex + 1} / {steps.length}
            </span>
          </div>
          <div className="onboarding-dots" aria-hidden="true">
            {steps.map((s, idx) => (
              <React.Fragment key={s.id}>
                {idx > 0 && s.chapter && steps[idx - 1].chapter !== s.chapter && (
                  <span className="onboarding-dot-sep" />
                )}
                <span
                  className={`onboarding-dot ${idx === stepIndex ? "active" : ""} ${
                    idx < stepIndex ? "done" : ""
                  }`}
                />
              </React.Fragment>
            ))}
          </div>
        </div>

        <h3 className="onboarding-title">{currentStep.title}</h3>
        <p className="onboarding-desc">{currentStep.description}</p>

        <div className="onboarding-card-footer">
          <div className="onboarding-card-aux">
            {!isLast && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                data-testid="onboarding-skip"
                onClick={onSkip}
              >
                跳过引导
              </button>
            )}
            {onOpenWalkthrough && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                data-testid="onboarding-open-walkthrough"
                onClick={onOpenWalkthrough}
              >
                10 秒原理演练
              </button>
            )}
          </div>

          <div className="onboarding-card-actions">
            {!isFirst && (
              <button
                type="button"
                className="btn btn-sm"
                data-testid="onboarding-prev"
                onClick={() => onStepChange(stepIndex - 1)}
              >
                上一步
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm btn-primary"
              data-testid="onboarding-next"
              onClick={() => {
                if (isLast) {
                  onComplete();
                } else {
                  onStepChange(stepIndex + 1);
                }
              }}
            >
              {isLast ? "完成体验" : "下一步"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
