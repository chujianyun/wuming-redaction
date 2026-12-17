import { useCallback, useRef } from "react";
import type React from "react";

export interface BackdropDismissHandlers {
  onPointerDown: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerCancel: () => void;
  onClick: (e: React.MouseEvent<HTMLElement>) => void;
}

/**
 * Only dismisses a modal/sheet backdrop when BOTH the primary pointer press
 * (`pointerdown`) and the resulting `click` occur directly on the backdrop
 * itself (`e.target === e.currentTarget`).
 *
 * Prevents accidental dismissal when a user drags to select text inside a
 * dialog (e.g. from right to left) and releases the mouse button outside the
 * dialog over the backdrop—where browsers dispatch `click` on the lowest
 * common ancestor (the backdrop).
 */
export function useBackdropDismiss(
  onClose?: () => void,
  disabled = false
): BackdropDismissHandlers {
  const armedRef = useRef(false);

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (disabled || !onClose) {
        armedRef.current = false;
        return;
      }
      armedRef.current = e.button === 0 && e.target === e.currentTarget;
    },
    [disabled, onClose]
  );

  const onPointerCancel = useCallback(() => {
    armedRef.current = false;
  }, []);

  const onClick = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      const shouldClose =
        !disabled &&
        Boolean(onClose) &&
        armedRef.current &&
        e.target === e.currentTarget;
      armedRef.current = false;
      if (shouldClose) {
        onClose?.();
      }
    },
    [disabled, onClose]
  );

  return { onPointerDown, onPointerCancel, onClick };
}
