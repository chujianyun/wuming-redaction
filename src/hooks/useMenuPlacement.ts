import { useLayoutEffect, useState } from "react";
import type { CSSProperties, RefObject } from "react";

/** Distance between the menu and its trigger; matches the 6px offset in app.css. */
const TRIGGER_GAP = 6;
/** Space kept between the menu and the edge of its pane. */
const EDGE_GAP = 8;

interface MenuPlacement {
  upward: boolean;
  maxHeight: number;
}

/**
 * Keeps a dropdown inside its pane: opens downward when it fits, otherwise toward the roomier side,
 * and caps its height to the room there so the rest can be scrolled to.
 * The trigger must be the menu's positioned parent.
 */
export function useMenuPlacement(
  menuRef: RefObject<HTMLElement | null>,
  open: boolean
): { upward: boolean; style: CSSProperties | undefined } {
  const [placement, setPlacement] = useState<MenuPlacement | null>(null);

  // No dependency list: menu content and trigger position can change on any render.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    const trigger = menu?.parentElement;
    if (!open || !menu || !trigger) {
      setPlacement(null);
      return;
    }
    const pane = menu.closest<HTMLElement>(".pane");
    const header = pane?.querySelector<HTMLElement>(".pane-header");

    const update = () => {
      const { top, bottom } = trigger.getBoundingClientRect();
      const paneRect = pane?.getBoundingClientRect();
      const minTop = header?.getBoundingClientRect().bottom ?? paneRect?.top ?? 0;
      const maxBottom = Math.min(paneRect?.bottom ?? window.innerHeight, window.innerHeight);
      const below = Math.floor(maxBottom - bottom - TRIGGER_GAP - EDGE_GAP);
      const above = Math.floor(top - minTop - TRIGGER_GAP - EDGE_GAP);
      const needed = menu.scrollHeight + menu.offsetHeight - menu.clientHeight;
      const upward = needed > below && above > below;
      const maxHeight = Math.max(0, upward ? above : below);
      setPlacement((prev) =>
        prev?.upward === upward && prev.maxHeight === maxHeight ? prev : { upward, maxHeight }
      );
    };

    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  });

  return {
    upward: placement?.upward ?? false,
    style: placement ? { maxHeight: placement.maxHeight } : undefined,
  };
}
