"use client";

import { useEffect, useLayoutEffect, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

/**
 * Where a panel opens under the control that owns it, placed in the viewport
 * rather than inside it (operator, 2026-09-15: "the dropdown does not work").
 * The header's filter row scrolls sideways, and a scrolling box clips
 * anything hanging out of it, so the panel is fixed and measured instead.
 */
export function useAnchoredPanel(
  anchor: RefObject<HTMLElement | null>,
  open: boolean,
  width: number,
  /** "above" for a control near the foot of the page, which opens upward. */
  placement: "below" | "above" = "below",
): CSSProperties {
  const [at, setAt] = useState<{ top: number; bottom: number; left: number } | null>(null);
  useLayoutEffect(() => {
    if (!open) return setAt(null);
    const place = () => {
      const r = anchor.current?.getBoundingClientRect();
      if (!r) return;
      const margin = 8;
      setAt({
        top: r.bottom + 6,
        bottom: window.innerHeight - r.top + 6,
        // Kept on screen: a control at the right edge would otherwise open
        // a panel half of which is past it.
        left: Math.max(margin, Math.min(r.left, window.innerWidth - width - margin)),
      });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor, open, width]);
  if (!at) return { visibility: "hidden" };
  return placement === "above"
    ? { position: "fixed", bottom: at.bottom, left: at.left, width }
    : { position: "fixed", top: at.top, left: at.left, width };
}

/**
 * Paints a panel at the end of the page rather than inside the row that owns
 * it: the header's filter row fades at its edge with a mask, and a mask clips
 * everything under it, panel included (2026-09-15).
 */
export function Floating({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  if (!ready) return null;
  return createPortal(children, document.body);
}

/**
 * Whether a media query holds, watched so a resize or a rotation is not
 * missed. False on the server and on the first paint, so a component that
 * uses it renders its desktop shape and corrects itself on mount.
 */
export function useMedia(query: string): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const q = window.matchMedia(query);
    const read = () => setOn(q.matches);
    read();
    q.addEventListener("change", read);
    return () => q.removeEventListener("change", read);
  }, [query]);
  return on;
}

/** True while the viewport is desktop-wide, watched so a resize is not missed. */
export function useWide(): boolean {
  return useMedia("(min-width: 900px)");
}

/** What the layout viewport has above and below what can actually be seen. */
export type ViewportInset = { top: number; bottom: number };

export const NO_INSET: ViewportInset = { top: 0, bottom: 0 };

/**
 * Where the visible part of the window is, in layout-viewport pixels. Both
 * edges matter, not just the keyboard: Safari pans the visual viewport to
 * reveal a focused field, so the top of the window can be off screen while
 * the keyboard holds the bottom. A fixed box inset by both is exactly what
 * can be seen.
 *
 * Rounded to whole pixels, because the visual viewport reports fractions
 * while the keyboard is still sliding and a fractional offset would re-place
 * the sheet on every frame of it. Neither edge goes negative: a visual
 * viewport taller than the window is a rounding artefact, not a keyboard.
 */
export function visibleInset(innerHeight: number, viewportHeight: number, offsetTop: number): ViewportInset {
  const top = Math.max(0, Math.floor(offsetTop));
  return { top, bottom: Math.max(0, Math.floor(innerHeight - viewportHeight - offsetTop)) };
}

/**
 * The visible window, watched (operator, 2026-11-03). iOS does not shrink the
 * layout viewport when the keyboard comes up, so a `position: fixed` sheet
 * pinned to the bottom of it goes behind the keyboard, and one pinned to the
 * top goes under the status bar. Nothing but the visual viewport knows.
 * Returns zeroes where there is no visualViewport to ask.
 */
export function useVisibleInset(active: boolean): ViewportInset {
  const [inset, setInset] = useState(NO_INSET);
  useEffect(() => {
    if (!active) return setInset(NO_INSET);
    const vv = window.visualViewport;
    if (!vv) return;
    const read = () => {
      const next = visibleInset(window.innerHeight, vv.height, vv.offsetTop);
      // Same numbers, same object: a scroll event per frame would otherwise
      // re-render the sheet through the whole of the keyboard's animation.
      setInset((was) => (was.top === next.top && was.bottom === next.bottom ? was : next));
    };
    read();
    vv.addEventListener("resize", read);
    vv.addEventListener("scroll", read);
    return () => {
      vv.removeEventListener("resize", read);
      vv.removeEventListener("scroll", read);
    };
  }, [active]);
  return inset;
}
