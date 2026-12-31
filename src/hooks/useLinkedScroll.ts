import { RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/** One run of text as it appears on each side: unchanged text, or a keyword and its placeholder. */
export interface LinkedPiece {
  left: string;
  right: string;
}

interface Anchor {
  left: number;
  right: number;
}

interface LinkedScrollOptions {
  /** Scrollable editor on the left. */
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** Scrollable container on the right. */
  scrollerRef: RefObject<HTMLElement | null>;
  /** Element inside the right container whose text is exactly the joined `right` pieces. */
  surfaceRef: RefObject<HTMLElement | null>;
  pieces: LinkedPiece[] | null;
  /** Changing the document returns both sides to the top. */
  docKey: string | null;
}

export const MIRRORED_STYLES = [
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "font-variant",
  "font-feature-settings",
  "letter-spacing",
  "word-spacing",
  "line-height",
  "text-indent",
  "text-align",
  "tab-size",
  "line-break",
  "word-break",
  "overflow-wrap",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
];

const normalizeNewlines = (s: string) => s.replace(/\r\n?/g, "\n");

/** Vertical centre of the character at each (ascending) offset, relative to the top of `root`. */
function measureOffsets(root: HTMLElement, offsets: number[]): Array<number | null> {
  const rootTop = root.getBoundingClientRect().top;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let node = walker.nextNode() as Text | null;
  let nodeStart = 0;
  return offsets.map((offset) => {
    while (node && offset >= nodeStart + node.length) {
      nodeStart += node.length;
      node = walker.nextNode() as Text | null;
    }
    if (!node) return null;
    range.setStart(node, offset - nodeStart);
    range.setEnd(node, offset - nodeStart + 1);
    const rect = range.getClientRects()[0];
    return rect && rect.height > 0 ? (rect.top + rect.bottom) / 2 - rootTop : null;
  });
}

/** Viewport-space bounding rect of `[start, end)` inside a textarea, or `null` if off-screen. */
export function measureTextareaSelectionRect(
  textarea: HTMLTextAreaElement,
  start: number,
  end: number
): { left: number; right: number; top: number; bottom: number; width: number; height: number } | null {
  const safeStart = Math.max(0, Math.min(start, textarea.value.length));
  const safeEnd = Math.max(safeStart, Math.min(end, textarea.value.length));
  if (safeStart >= safeEnd) return null;

  const mirror = document.createElement("div");
  const computed = window.getComputedStyle(textarea);
  for (const prop of MIRRORED_STYLES) {
    mirror.style.setProperty(prop, computed.getPropertyValue(prop));
  }
  const scrollbar = textarea.offsetWidth - textarea.clientWidth;
  Object.assign(mirror.style, {
    position: "fixed",
    top: "0",
    left: "0",
    visibility: "hidden",
    pointerEvents: "none",
    boxSizing: "border-box",
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
    width: `${textarea.getBoundingClientRect().width - scrollbar}px`,
  });
  mirror.setAttribute("aria-hidden", "true");

  const before = document.createTextNode(textarea.value.slice(0, safeStart));
  const selected = document.createElement("span");
  selected.textContent = textarea.value.slice(safeStart, safeEnd);
  mirror.appendChild(before);
  mirror.appendChild(selected);
  // Keep one trailing character so wrapping matches the real textarea at the end of a line.
  if (safeEnd < textarea.value.length) {
    mirror.appendChild(document.createTextNode(textarea.value.slice(safeEnd, safeEnd + 1)));
  }

  document.body.appendChild(mirror);
  try {
    const mirrorRect = mirror.getBoundingClientRect();
    const selRect = selected.getBoundingClientRect();
    if (selRect.width === 0 && selRect.height === 0) return null;
    const textareaRect = textarea.getBoundingClientRect();
    const rect = {
      left: textareaRect.left + (selRect.left - mirrorRect.left) - textarea.scrollLeft,
      right: textareaRect.left + (selRect.right - mirrorRect.left) - textarea.scrollLeft,
      top: textareaRect.top + (selRect.top - mirrorRect.top) - textarea.scrollTop,
      bottom: textareaRect.top + (selRect.bottom - mirrorRect.top) - textarea.scrollTop,
      width: selRect.width,
      height: selRect.height,
    };
    if (
      rect.bottom < textareaRect.top ||
      rect.top > textareaRect.bottom ||
      rect.right < textareaRect.left ||
      rect.left > textareaRect.right
    ) {
      return null;
    }
    return rect;
  } finally {
    mirror.remove();
  }
}

/** A textarea exposes no per-character geometry, so lay the same text out in a throwaway twin. */
function measureTextarea(textarea: HTMLTextAreaElement, offsets: number[]): Array<number | null> {
  const mirror = document.createElement("div");
  const computed = window.getComputedStyle(textarea);
  for (const prop of MIRRORED_STYLES) {
    mirror.style.setProperty(prop, computed.getPropertyValue(prop));
  }
  Object.assign(mirror.style, {
    position: "fixed",
    top: "0",
    left: "0",
    visibility: "hidden",
    pointerEvents: "none",
    boxSizing: "border-box",
    whiteSpace: "pre-wrap",
    // Fractional column width minus any classic scrollbar; clientWidth alone is rounded.
    width: `${
      textarea.getBoundingClientRect().width - (textarea.offsetWidth - textarea.clientWidth)
    }px`,
  });
  mirror.setAttribute("aria-hidden", "true");
  mirror.textContent = textarea.value;
  document.body.appendChild(mirror);
  try {
    return measureOffsets(mirror, offsets);
  } finally {
    mirror.remove();
  }
}

/** Offsets of every keyword and every line start, in both texts. */
function anchorOffsets(pieces: LinkedPiece[]): { left: number[]; right: number[] } {
  const left: number[] = [];
  const right: number[] = [];
  let leftPos = 0;
  let rightPos = 0;
  for (const piece of pieces) {
    const l = normalizeNewlines(piece.left);
    if (l.length > 0 && piece.right.length > 0) {
      left.push(leftPos);
      right.push(rightPos);
    }
    if (piece.left === piece.right) {
      for (const m of piece.right.matchAll(/(?:\r\n|\r|\n)(?=[^\r\n])/g)) {
        const rawOffset = m.index + m[0].length;
        left.push(leftPos + normalizeNewlines(piece.right.slice(0, rawOffset)).length);
        right.push(rightPos + rawOffset);
      }
    }
    leftPos += l.length;
    rightPos += piece.right.length;
  }
  return { left, right };
}

function buildAnchors(
  textarea: HTMLTextAreaElement,
  scroller: HTMLElement,
  surface: HTMLElement,
  pieces: LinkedPiece[]
): Anchor[] {
  const offsets = anchorOffsets(pieces);
  const leftYs = measureTextarea(textarea, offsets.left);
  const rightYs = measureOffsets(surface, offsets.right);
  const surfaceTop =
    surface.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;

  // Strictly increasing on both sides, so the mapping is continuous and reversible.
  const anchors: Anchor[] = [{ left: 0, right: 0 }];
  const end: Anchor = { left: textarea.scrollHeight, right: scroller.scrollHeight };
  for (let i = 0; i < leftYs.length; i += 1) {
    const l = leftYs[i];
    const r = rightYs[i];
    if (l === null || r === null) continue;
    const next = { left: l, right: r + surfaceTop };
    const last = anchors[anchors.length - 1];
    if (next.left > last.left + 1 && next.right > last.right + 1) anchors.push(next);
  }
  while (
    anchors.length > 1 &&
    (anchors[anchors.length - 1].left >= end.left || anchors[anchors.length - 1].right >= end.right)
  ) {
    anchors.pop();
  }
  anchors.push(end);
  return anchors;
}

function mapPosition(anchors: Anchor[], from: keyof Anchor, to: keyof Anchor, y: number): number {
  let lo = 0;
  let hi = anchors.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (anchors[mid][from] <= y) lo = mid;
    else hi = mid;
  }
  const a = anchors[lo];
  const b = anchors[hi];
  const span = b[from] - a[from];
  const ratio = span > 0 ? (y - a[from]) / span : 0;
  return a[to] + ratio * (b[to] - a[to]);
}

/**
 * Distance from the top of each pane to the line where the two sides are matched.
 *
 * Mid-document that is one height on screen, the middle of the area both panes cover, so matching
 * text sits side by side even when a bar above one pane makes it start lower. Near the document's
 * ends it slides to each pane's own edge so both sides reach their start and end together.
 */
function readingLines(source: HTMLElement, target: HTMLElement): { source: number; target: number } {
  const s = source.getBoundingClientRect();
  const t = target.getBoundingClientRect();
  const middle = (Math.max(s.top, t.top) + Math.min(s.bottom, t.bottom)) / 2;
  const above = { source: middle - s.top, target: middle - t.top };
  const below = {
    source: source.clientHeight - above.source,
    target: target.clientHeight - above.target,
  };
  const max = source.scrollHeight - source.clientHeight;
  const top = Math.min(max, Math.max(0, source.scrollTop));
  if (max <= source.clientHeight) {
    const ratio = top / max;
    return { source: ratio * source.clientHeight, target: ratio * target.clientHeight };
  }
  if (top < above.source) return { source: top, target: (top / above.source) * above.target };
  const rest = max - top;
  if (rest < below.source) {
    return {
      source: source.clientHeight - rest,
      target: target.clientHeight - (rest / below.source) * below.target,
    };
  }
  return above;
}

/**
 * Keeps an editor and its rendered counterpart scrolled to the same content.
 *
 * Placeholders and originals differ in length, so the two sides wrap differently and neither equal
 * pixels nor equal percentages line up. Instead the content at the reading line is matched through
 * keyword and line-start anchors.
 */
export function useLinkedScroll({
  textareaRef,
  scrollerRef,
  surfaceRef,
  pieces,
  docKey,
}: LinkedScrollOptions) {
  const backdropRef = useRef<HTMLDivElement>(null);
  const pendingRef = useRef<Record<keyof Anchor, number | null>>({ left: null, right: null });
  const anchorsRef = useRef<Anchor[] | null>(null);
  const piecesRef = useRef(pieces);
  const syncRef = useRef<((from: keyof Anchor) => void) | null>(null);
  const lastDriverRef = useRef<keyof Anchor>("left");

  // The panes come and go with the queue, and refs do not announce that: check after every render.
  const [panes, setPanes] = useState<{
    textarea: HTMLTextAreaElement | null;
    scroller: HTMLElement | null;
    surface: HTMLElement | null;
    backdrop: HTMLDivElement | null;
  }>({ backdrop: null, textarea: null, scroller: null, surface: null });
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    const scroller = scrollerRef.current;
    const surface = surfaceRef.current;
    const backdrop = backdropRef.current;
    setPanes((prev) =>
      prev.textarea === textarea && prev.scroller === scroller && prev.surface === surface &&
      prev.backdrop === backdrop
        ? prev
        : { textarea, scroller, surface, backdrop }
    );
  });

  // Bind in the parent, once both sibling refs are committed. On tab re-entry the
  // backdrop mounts before the textarea, even when results are already cached.
  useLayoutEffect(() => {
    const { textarea, backdrop } = panes;
    if (!textarea || !backdrop) return;
    const align = () => {
      const scrollbar = textarea.offsetWidth - textarea.clientWidth;
      backdrop.style.width = `${textarea.getBoundingClientRect().width - scrollbar}px`;
      followEditor(textarea, backdrop);
    };
    align();
    const observer = new ResizeObserver(align);
    observer.observe(textarea);
    return () => observer.disconnect();
  }, [panes]);

  useLayoutEffect(() => {
    const { textarea, scroller, backdrop, surface: paneSurface } = panes;
    if (!textarea || !scroller) return;

    const elements: Record<keyof Anchor, HTMLElement> = { left: textarea, right: scroller };
    // Positions we set ourselves; the scroll event each one triggers must not sync back.
    const pending = pendingRef.current;
    pending.left = pending.right = null;

    const sync = (from: keyof Anchor) => {
      const surface = surfaceRef.current;
      const currentPieces = piecesRef.current;
      if (!surface || !currentPieces) return;
      const to: keyof Anchor = from === "left" ? "right" : "left";
      const source = elements[from];
      const target = elements[to];
      const sourceMax = source.scrollHeight - source.clientHeight;
      const targetMax = target.scrollHeight - target.clientHeight;
      if (sourceMax <= 0 || targetMax <= 0) return;

      anchorsRef.current ??= buildAnchors(textarea, scroller, surface, currentPieces);
      const line = readingLines(source, target);
      const mapped = mapPosition(anchorsRef.current, from, to, source.scrollTop + line.source);
      const before = target.scrollTop;
      target.scrollTop = Math.min(targetMax, Math.max(0, mapped - line.target));
      if (to === "left") followEditor(textarea, backdrop);
      if (target.scrollTop !== before) pending[to] = target.scrollTop;
    };
    syncRef.current = sync;

    const handle = (side: keyof Anchor) => () => {
      if (side === "left") followEditor(textarea, backdrop);
      const expected = pending[side];
      pending[side] = null;
      if (expected !== null && Math.abs(elements[side].scrollTop - expected) < 1) return;
      lastDriverRef.current = side;
      sync(side);
    };
    const onLeft = handle("left");
    const onRight = handle("right");
    textarea.addEventListener("scroll", onLeft, { passive: true });
    scroller.addEventListener("scroll", onRight, { passive: true });
    // While typing, the editor leads: results arriving later must not move the caret away.
    const onInput = () => {
      lastDriverRef.current = "left";
    };
    textarea.addEventListener("input", onInput);

    // Only a width change re-wraps text. Height changes (banners, the token inspector) must not
    // move content the user is about to click.
    let widths = `${textarea.clientWidth}/${scroller.clientWidth}`;
    const observer = new ResizeObserver(() => {
      anchorsRef.current = null;
      const next = `${textarea.clientWidth}/${scroller.clientWidth}`;
      if (next === widths) return;
      widths = next;
      sync(lastDriverRef.current);
    });
    observer.observe(textarea);
    observer.observe(scroller);
    if (paneSurface) observer.observe(paneSurface);

    return () => {
      textarea.removeEventListener("scroll", onLeft);
      scroller.removeEventListener("scroll", onRight);
      textarea.removeEventListener("input", onInput);
      observer.disconnect();
      syncRef.current = null;
      anchorsRef.current = null;
    };
  }, [panes, surfaceRef]);

  useEffect(() => {
    if (textareaRef.current) textareaRef.current.scrollTop = 0;
    if (scrollerRef.current) scrollerRef.current.scrollTop = 0;
    lastDriverRef.current = "left";
  }, [docKey, textareaRef, scrollerRef]);

  useEffect(() => {
    piecesRef.current = pieces;
    anchorsRef.current = null;
    syncRef.current?.(lastDriverRef.current);
  }, [pieces]);

  // An explicit comparison overrides interpolation for this occurrence only.
  // Keep the clicked word still and suppress the resulting scroll echo.
  const alignPair = useCallback((idx: number, origin: "left" | "right" | "nav") => {
    const { textarea, backdrop, scroller, surface } = panes;
    if (!textarea || !scroller || !backdrop || !surface) return;
    const left = backdrop.querySelector(`[data-source-index="${idx}"]`)?.getClientRects()[0];
    const right = surface.querySelector(`[data-seg-idx="${idx}"]`)?.getClientRects()[0];
    if (!left || !right) return;
    const a = textarea.getBoundingClientRect();
    const b = scroller.getBoundingClientRect();
    const top = Math.max(a.top, b.top);
    const bottom = Math.min(a.bottom, b.bottom);
    const l = left.top + left.height / 2;
    const r = right.top + right.height / 2;
    const target = origin === "left" ? l : origin === "right" ? r : (top + bottom) / 2;
    const y = Math.max(top + 14, Math.min(bottom - 14, target));
    lastDriverRef.current = origin === "left" ? "left" : "right";
    if (origin !== "left") {
      textarea.scrollTop += l - y;
      pendingRef.current.left = textarea.scrollTop;
      followEditor(textarea, backdrop);
    }
    if (origin !== "right") {
      scroller.scrollTop += r - y;
      pendingRef.current.right = scroller.scrollTop;
    }
  }, [panes]);

  return { backdropRef, alignPair };
}

function followEditor(textarea: HTMLTextAreaElement, backdrop: HTMLElement | null) {
  if (backdrop) backdrop.style.transform = `translateY(${-textarea.scrollTop}px)`;
}

// Hit-test the actual painted line, including CRLF normalization and wrapped
// words. Leave the native textarea in charge of caret placement and dragging.
export function sourceIndexAt(backdrop: HTMLElement | null, x: number, y: number) {
  if (!backdrop) return null;
  const previous = backdrop.style.pointerEvents;
  try {
    backdrop.style.pointerEvents = "auto";
    for (const el of document.elementsFromPoint(x, y)) {
      if (!backdrop.contains(el)) continue;
      const index = el.closest<HTMLElement>("[data-source-index]")?.dataset.sourceIndex;
      if (index !== undefined) return Number(index);
    }
    return null;
  } finally {
    backdrop.style.pointerEvents = previous;
  }
}
