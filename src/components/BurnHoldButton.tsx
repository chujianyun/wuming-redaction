import React, { useCallback, useEffect, useRef, useState } from "react";
import { playBurnSound } from "../utils/dropEffects";

export const BURN_HOLD_DURATION_MS = 800;

interface BurnHoldButtonProps {
  soundEnabled: boolean;
  onBurn: () => void;
  onShortTap?: () => void;
}

export const BurnHoldButton: React.FC<BurnHoldButtonProps> = ({
  soundEnabled,
  onBurn,
  onShortTap,
}) => {
  const [holding, setHolding] = useState(false);
  const [progress, setProgress] = useState(0);
  const [justBurned, setJustBurned] = useState(false);

  const rafRef = useRef<number | null>(null);
  const startTimeRef = useRef<number | null>(null);
  const activeInputRef = useRef<"pointer" | "keyboard" | null>(null);
  const completedRef = useRef(false);
  const justBurnedTimerRef = useRef<number | null>(null);
  const onBurnRef = useRef(onBurn);
  const onShortTapRef = useRef(onShortTap);
  const soundEnabledRef = useRef(soundEnabled);

  onBurnRef.current = onBurn;
  onShortTapRef.current = onShortTap;
  soundEnabledRef.current = soundEnabled;

  const stopRaf = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const cancelHold = useCallback(
    (emitShortTapHint: boolean) => {
      const wasHolding = activeInputRef.current !== null;
      const elapsed =
        startTimeRef.current !== null ? performance.now() - startTimeRef.current : 0;
      const didComplete = completedRef.current;

      stopRaf();
      activeInputRef.current = null;
      startTimeRef.current = null;
      completedRef.current = false;
      setHolding(false);
      setProgress(0);

      if (wasHolding && !didComplete && emitShortTapHint && elapsed < 320) {
        onShortTapRef.current?.();
      }
    },
    [stopRaf]
  );

  const startHold = useCallback(
    (kind: "pointer" | "keyboard") => {
      if (activeInputRef.current !== null) return;
      activeInputRef.current = kind;
      completedRef.current = false;
      startTimeRef.current = performance.now();
      setHolding(true);
      setProgress(0);

      const tick = () => {
        if (activeInputRef.current === null || startTimeRef.current === null) return;
        const elapsed = performance.now() - startTimeRef.current;
        const next = Math.min(1, elapsed / BURN_HOLD_DURATION_MS);
        setProgress(next);

        if (next >= 1) {
          stopRaf();
          completedRef.current = true;
          activeInputRef.current = null;
          startTimeRef.current = null;
          setHolding(false);
          setProgress(0);
          setJustBurned(true);
          if (justBurnedTimerRef.current !== null) {
            window.clearTimeout(justBurnedTimerRef.current);
          }
          justBurnedTimerRef.current = window.setTimeout(() => {
            setJustBurned(false);
            justBurnedTimerRef.current = null;
          }, 340);
          playBurnSound(soundEnabledRef.current);
          onBurnRef.current();
          return;
        }
        rafRef.current = window.requestAnimationFrame(tick);
      };

      rafRef.current = window.requestAnimationFrame(tick);
    },
    [stopRaf]
  );

  useEffect(() => {
    const onWindowBlur = () => {
      if (activeInputRef.current !== null) {
        cancelHold(false);
      }
    };
    window.addEventListener("blur", onWindowBlur);
    return () => {
      window.removeEventListener("blur", onWindowBlur);
      stopRaf();
      if (justBurnedTimerRef.current !== null) {
        window.clearTimeout(justBurnedTimerRef.current);
      }
    };
  }, [cancelHold, stopRaf]);

  const pct = Math.round(progress * 100);

  return (
    <button
      type="button"
      className={`btn btn-sm btn-danger-ghost burn-hold-btn${holding ? " is-holding" : ""}${
        justBurned ? " is-burned" : ""
      }`}
      data-testid="burn-hold-btn"
      data-holding={holding ? "true" : "false"}
      data-progress={String(pct)}
      aria-label="阅后即焚（按住 0.8 秒清空当前会话文档、内存映射、缓存与口令）"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      title="按住 0.8 秒清空当前会话文档、内存映射、模型缓存与口令（松手即取消；聚焦后也可按住 Enter / 空格键）"
      style={{ "--burn-progress": String(progress) } as React.CSSProperties}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        startHold("pointer");
      }}
      onPointerUp={() => {
        if (activeInputRef.current === "pointer") {
          cancelHold(true);
        }
      }}
      onPointerLeave={() => {
        if (activeInputRef.current === "pointer") {
          cancelHold(false);
        }
      }}
      onPointerCancel={() => {
        if (activeInputRef.current === "pointer") {
          cancelHold(false);
        }
      }}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        if (e.repeat) return;
        startHold("keyboard");
      }}
      onKeyUp={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        if (activeInputRef.current === "keyboard") {
          e.preventDefault();
          cancelHold(true);
        }
      }}
      onBlur={() => {
        if (activeInputRef.current !== null) {
          cancelHold(false);
        }
      }}
      onClick={(e) => {
        // Triggering is strictly governed by the 800ms hold handler.
        e.preventDefault();
      }}
    >
      <span className="burn-hold-fill" aria-hidden="true" />
      <span className="burn-hold-ash" aria-hidden="true" />
      <span className="burn-hold-label">
        {holding ? `按住即焚 ${pct}%` : "按住即焚"}
      </span>
    </button>
  );
};
