import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { GUIDE_STEPS, placeGuideCard, type GuideRect } from "../utils/onboardingGuide";

const SPOTLIGHT_PAD = 6;
/** Keeps the outline visible for targets that touch the window edge. */
const EDGE_INSET = 2;

interface GuideLayout {
  spotlight: GuideRect;
  card: { left: number; top: number };
}

/** Three-step highlight guide. Mounted only while visible, so unmounting always cleans up. */
export const OnboardingGuide: React.FC<{
  stepIndex: number;
  onStepChange: (next: number) => void;
  onExit: () => void;
}> = ({ stepIndex, onStepChange, onExit }) => {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const nextRef = useRef<HTMLButtonElement | null>(null);
  const [layout, setLayout] = useState<GuideLayout | null>(null);
  const step = GUIDE_STEPS[stepIndex];
  const isLast = stepIndex === GUIDE_STEPS.length - 1;

  useLayoutEffect(() => {
    const target = document.querySelector<HTMLElement>(step.target);
    const card = cardRef.current;
    if (!target || !card) return;
    target.scrollIntoView({ block: "nearest" });

    const measure = () => {
      const r = target.getBoundingClientRect();
      const rect = { left: r.left, top: r.top, width: r.width, height: r.height };
      const left = Math.max(EDGE_INSET, r.left - SPOTLIGHT_PAD);
      const top = Math.max(EDGE_INSET, r.top - SPOTLIGHT_PAD);
      setLayout({
        spotlight: {
          left,
          top,
          width: Math.min(window.innerWidth - EDGE_INSET, r.right + SPOTLIGHT_PAD) - left,
          height: Math.min(window.innerHeight - EDGE_INSET, r.bottom + SPOTLIGHT_PAD) - top,
        },
        card: placeGuideCard(
          rect,
          { width: card.offsetWidth, height: card.offsetHeight },
          { width: window.innerWidth, height: window.innerHeight },
          step.placement
        ),
      });
    };
    measure();

    // The shell resizes when a banner appears above it, which moves the target without resizing it.
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    observer.observe(card);
    const shell = target.closest(".batch-shell");
    if (shell) observer.observe(shell);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [step]);

  useEffect(() => {
    nextRef.current?.focus();
  }, [stepIndex]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onExit();
        return;
      }
      if (e.key !== "Tab") return;
      const buttons = [...(cardRef.current?.querySelectorAll("button") ?? [])];
      if (buttons.length === 0) return;
      e.preventDefault();
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const nextIndex = e.shiftKey
        ? current <= 0
          ? buttons.length - 1
          : current - 1
        : (current + 1) % buttons.length;
      buttons[nextIndex].focus();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onExit]);

  return (
    <div
      className="guide-layer"
      data-testid="onboarding-tour"
      role="dialog"
      aria-modal="true"
      aria-labelledby="guide-title"
      aria-describedby="guide-desc"
    >
      {layout && (
        <div className="guide-spotlight" data-testid="onboarding-spotlight" style={layout.spotlight} />
      )}
      <div
        ref={cardRef}
        className="guide-card"
        data-testid="onboarding-card"
        style={layout?.card}
      >
        <span className="guide-step" data-testid="onboarding-step">
          {`${stepIndex + 1}/${GUIDE_STEPS.length}`}
        </span>
        <h3 id="guide-title" className="guide-title">
          {step.title}
        </h3>
        <p id="guide-desc" className="guide-desc">
          {step.description}
        </p>
        <div className="guide-actions">
          <button
            type="button"
            className="btn btn-sm btn-ghost guide-skip"
            data-testid="onboarding-skip"
            onClick={onExit}
          >
            跳过
          </button>
          {stepIndex > 0 && (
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
            ref={nextRef}
            type="button"
            className="btn btn-sm btn-primary"
            data-testid="onboarding-next"
            onClick={() => (isLast ? onExit() : onStepChange(stepIndex + 1))}
          >
            {isLast ? "开始使用" : "下一步"}
          </button>
        </div>
      </div>
    </div>
  );
};
