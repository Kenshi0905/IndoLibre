"use client";

import React, { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { anchorMoved, placeFloating, type FloatingAlign, type FloatingPlace, type FloatingSide } from "./floating";
import { answerPress, inheritsZoom, isTopLayer, LAYER_ATTR, pushLayer, useBackLayer, useLayerRoot } from "./layers";
import { usePresence } from "./Presence";
import { cx, Z, type ZTier } from "./styles";

/** Why a popover asks to close: Esc, a press outside it and its anchor, the page scrolling under it, the system Back */
export type PopoverCloseReason = "escape" | "outside" | "scroll" | "back";

export interface PopoverProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "children"> {
  open: boolean;
  /** It asks; the caller closes it (and puts the focus back on the anchor where that suits the reason) */
  onClose: (reason: PopoverCloseReason) => void;
  /** What it opens from: an element or a ref to one */
  anchor: HTMLElement | null | React.RefObject<HTMLElement | null>;
  /** Below (default) or above; it flips when that side is too short and the other has more room */
  side?: FloatingSide;
  /** Its start, centre or end against the anchor's, in the anchor's writing direction (default start) */
  align?: FloatingAlign;
  /** Gap to the anchor, CSS px (default 6) */
  offset?: number;
  /** Gap kept to the frame's edges, CSS px (default 12) */
  margin?: number;
  /** A fixed width (CSS px) or the anchor's; left out, its own */
  width?: number | "anchor";
  minWidth?: number;
  /** The most height, CSS px; past it the content scrolls (give it `overflow-y-auto`) */
  maxHeight?: number;
  /**
   * The page scrolling under it (not its own content): `close` (default) asks to close once the anchor has moved;
   * `follow` keeps it on the anchor
   */
  scroll?: "close" | "follow";
  /** Its tier (default `notice`); among layers on one tier the later opened is on top */
  tier?: ZTier;
  /** The floating element, for the caller's own navigation or measuring */
  floatingRef?: React.Ref<HTMLDivElement>;
  children: React.ReactNode;
}

const resolve = (anchor: PopoverProps["anchor"]): HTMLElement | null =>
  anchor && "current" in anchor ? anchor.current : (anchor as HTMLElement | null);

function setRef<T>(ref: React.Ref<T> | undefined, value: T | null): void {
  if (typeof ref === "function") ref(value);
  else if (ref) (ref as React.RefObject<T | null>).current = value;
}

/**
 * A surface floating from an anchor (a drop-down's list, a record card): portalled into the UI frame (else the body)
 * so no card clips it, placed below or above, flipped and shifted to stay inside the frame, zoom-aware, mirrored right
 * to left. It grows out of its anchor (fast) and fades as it leaves (instant).
 *
 * It closes on Esc (the top layer only, taken in the capture phase before the game's pause key), on a press outside
 * it and its anchor, on the page scrolling under it, and on the system Back on a touch screen. It does not move the
 * focus: a list that takes the D-pad runs its own useFocusNav on `floatingRef`.
 */
export function Popover({
  open,
  onClose,
  anchor,
  side = "bottom",
  align = "start",
  offset = 6,
  margin = 12,
  width,
  minWidth,
  maxHeight,
  scroll = "close",
  tier = "notice",
  floatingRef,
  className,
  role,
  children,
  ...rest
}: PopoverProps) {
  const elRef = useRef<HTMLDivElement | null>(null);
  const placed = useRef<FloatingPlace | null>(null);
  const token = useRef({}).current;
  const closeLatest = useRef(onClose);
  closeLatest.current = onClose;
  const anchorRef = useRef(anchor);
  anchorRef.current = anchor;
  const options = { side, align, offset, margin, width, minWidth, maxHeight };
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const { mounted, state } = usePresence(open, { enter: "fast", exit: "instant" });
  const root = useLayerRoot(mounted, () => resolve(anchorRef.current));
  // Drawn as it last was while it leaves
  const content = useRef(children);
  if (open) content.current = children;

  const place = useCallback(() => {
    const el = elRef.current;
    const a = resolve(anchorRef.current);
    if (!el || !a || !root) return;
    placed.current = placeFloating(el, a, root, optionsRef.current);
  }, [root]);

  // Before the first paint, so it never shows at a wrong spot
  useLayoutEffect(() => {
    if (open) place();
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const el = elRef.current;
    const pop = pushLayer(token, el);
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (elRef.current?.contains(t) || resolve(anchorRef.current)?.contains(t)) return;
      if (!isTopLayer(token, elRef.current)) return;
      // The dialog it sits in hears the same press after this has closed: it lets it pass
      answerPress(e);
      closeLatest.current("outside");
    };
    // Esc closes this and nothing else (in a race, Esc is also the pause key): caught before any other listener
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !isTopLayer(token, elRef.current)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      closeLatest.current("escape");
    };
    const onScroll = (e: Event) => {
      // Its own content scrolling (the list under the D-pad) is not the page moving
      if (e.target instanceof Node && elRef.current?.contains(e.target)) return;
      const a = resolve(anchorRef.current);
      if (scroll === "follow" || !a) place();
      else if (anchorMoved(a, placed.current)) closeLatest.current("scroll");
    };
    // The content changing size (a list filtered, a card's scope switched) keeps it placed
    const sized = typeof ResizeObserver !== "undefined" && el ? new ResizeObserver(() => place()) : null;
    if (el) sized?.observe(el);
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      pop();
      sized?.disconnect();
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, place, scroll, token]);

  useBackLayer(open, () => closeLatest.current("back"));

  // One ref for its whole life (a new one each render would hand the caller's ref null and the node every time)
  const setEl = useCallback(
    (node: HTMLDivElement | null) => {
      elRef.current = node;
      setRef(floatingRef, node);
    },
    [floatingRef],
  );

  if (!mounted || !root) return null;
  const leaving = state === "exit";
  const zoomed = Boolean(resolve(anchor)?.closest(".lc-ui-zoom"));
  return createPortal(
    <div
      {...rest}
      ref={setEl}
      // Named only while open: on its way out it is inert
      role={leaving ? undefined : role}
      {...{ [LAYER_ATTR]: "" }}
      data-state={state}
      // The side it prefers; placeFloating writes the side it took
      data-side={side}
      inert={leaving || undefined}
      className={cx(
        "lc-motion-pop fixed",
        Z[tier],
        // Opened from a zoomed menu it takes the same zoom (its placement divides by it); never twice
        zoomed && !inheritsZoom(root) ? "lc-ui-zoom" : undefined,
        leaving ? "pointer-events-none" : "pointer-events-auto",
        className,
      )}
    >
      {open ? children : content.current}
    </div>,
    root,
  );
}
