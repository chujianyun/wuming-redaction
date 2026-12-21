import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { DropEffectStyle } from "../types";
import {
  createDropEffectEngine,
  DropEffectEngine,
  playDropEffectSound,
  prefersReducedMotion,
} from "../utils/dropEffects";

export interface DropEffectPoint {
  x: number;
  y: number;
}

export interface DropEffectOverlayHandle {
  setHover: (active: boolean, point?: DropEffectPoint) => void;
  trigger: (count: number, point?: DropEffectPoint) => void;
}

interface DropEffectOverlayProps {
  enabled: boolean;
  style: DropEffectStyle;
  soundEnabled: boolean;
}

function findActiveDropzoneRect(): DOMRect | null {
  if (typeof document === "undefined") return null;
  const zones = Array.from(document.querySelectorAll<HTMLElement>(".dropzone"));
  for (const el of zones) {
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return rect;
  }
  return null;
}

function pulseDropzoneRecoil() {
  if (typeof document === "undefined") return;
  const zones = Array.from(document.querySelectorAll<HTMLElement>(".dropzone"));
  for (const el of zones) {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    el.classList.remove("recoil");
    void el.offsetWidth;
    el.classList.add("recoil");
    window.setTimeout(() => el.classList.remove("recoil"), 360);
    break;
  }
}

export const DropEffectOverlay = forwardRef<DropEffectOverlayHandle, DropEffectOverlayProps>(
  ({ enabled, style, soundEnabled }, ref) => {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const engineRef = useRef<DropEffectEngine | null>(null);
    const enabledRef = useRef(enabled);
    const styleRef = useRef(style);
    const soundRef = useRef(soundEnabled);
    const triggerCountRef = useRef(0);

    enabledRef.current = enabled;
    styleRef.current = style;
    soundRef.current = soundEnabled;

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const engine = createDropEffectEngine(canvas, findActiveDropzoneRect);
      engineRef.current = engine;
      return () => {
        engine.destroy();
        engineRef.current = null;
      };
    }, []);

    useEffect(() => {
      if (!enabled) {
        engineRef.current?.setHover(false, styleRef.current);
        canvasRef.current?.setAttribute("data-hovering", "false");
      }
    }, [enabled]);

    useImperativeHandle(
      ref,
      () => ({
        setHover(active: boolean, point?: DropEffectPoint) {
          const canvas = canvasRef.current;
          const canAnimate = enabledRef.current && !prefersReducedMotion();
          if (!active || !canAnimate) {
            engineRef.current?.setHover(false, styleRef.current);
            canvas?.setAttribute("data-hovering", "false");
            return;
          }
          const rect = canvas?.getBoundingClientRect();
          const x = point && rect ? point.x - rect.left : undefined;
          const y = point && rect ? point.y - rect.top : undefined;
          engineRef.current?.setHover(true, styleRef.current, x, y);
          canvas?.setAttribute("data-hovering", "true");
        },
        trigger(count: number, point?: DropEffectPoint) {
          if (!enabledRef.current || count <= 0) return;
          const canvas = canvasRef.current;
          const activeStyle = styleRef.current;
          triggerCountRef.current += 1;
          canvas?.setAttribute("data-trigger-count", String(triggerCountRef.current));
          canvas?.setAttribute("data-last-style", activeStyle);
          canvas?.setAttribute("data-last-count", String(count));
          canvas?.setAttribute("data-hovering", "false");

          if (prefersReducedMotion()) return;

          const rect = canvas?.getBoundingClientRect();
          const x = point && rect ? point.x - rect.left : undefined;
          const y = point && rect ? point.y - rect.top : undefined;
          engineRef.current?.setHover(false, activeStyle);
          engineRef.current?.trigger(activeStyle, x, y, count);
          pulseDropzoneRecoil();
          playDropEffectSound(activeStyle, count, soundRef.current);
        },
      }),
      []
    );

    return (
      <canvas
        ref={canvasRef}
        className="drop-effect-canvas"
        data-testid="drop-effect-overlay"
        data-enabled={enabled ? "true" : "false"}
        data-style={style}
        data-sound={soundEnabled ? "true" : "false"}
        data-hovering="false"
        data-trigger-count="0"
        aria-hidden="true"
      />
    );
  }
);

DropEffectOverlay.displayName = "DropEffectOverlay";
