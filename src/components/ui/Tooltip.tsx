"use client";

import React, { cloneElement, isValidElement, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { placeFloating, type FloatingSide } from "./floating";
import { inheritsZoom, useLayerRoot } from "./layers";
import { cx, DURATION_MS, Z } from "./styles";

/** A pointer resting this long on a control shows its tooltip */
const HOVER_DELAY_MS = 400;
/** Within this long of one tooltip going, the next shows at once and without its fade (moving along a toolbar) */
const GROUP_MS = DURATION_MS.slow;
/** A touch held this long shows the tooltip */
const LONG_PRESS_MS = 500;
/** A touch moving further than this (px) is a scroll, not a press */
const LONG_PRESS_SLOP = 10;
/** A tooltip shown by touch stays this long after the finger lifts */
const TOUCH_HOLD_MS = 1500;
/** Clear of the control and of its cursor ring and halo, CSS px */
const OFFSET = 10;

/** The one tooltip showing (only one at a time) and when the last one went */
let showing: { hide: () => void } | null = null;
let lastHidden = -Infinity;
const grouped = () => showing !== null || performance.now() - lastHidden < GROUP_MS;

/** One hidden box in the body for the tooltips' words, which the controls name as their description */
let textHost: HTMLElement | null = null;
function hostOfText(): HTMLElement {
  if (!textHost || !textHost.isConnected) {
    textHost = document.createElement("div");
    textHost.hidden = true;
    textHost.dataset.lcTooltipText = "";
    document.body.appendChild(textHost);
  }
  return textHost;
}

type Shown = null | "enter" | "open";

/** The cursor on `el` is the keyboard's or a pad's (the device the page last saw), not the pointer's hover */
function keyboardCursor(el: Element): boolean {
  const device = document.documentElement.dataset.input;
  return device === "keyboard" || device === "pad" || (!device && el.matches(":focus-visible"));
}

interface TriggerProps {
  ref?: React.Ref<HTMLElement>;
  "aria-label"?: string;
  "aria-describedby"?: string;
  onPointerEnter?: React.PointerEventHandler<HTMLElement>;
  onPointerLeave?: React.PointerEventHandler<HTMLElement>;
  onPointerDown?: React.PointerEventHandler<HTMLElement>;
  onPointerMove?: React.PointerEventHandler<HTMLElement>;
  onPointerUp?: React.PointerEventHandler<HTMLElement>;
  onPointerCancel?: React.PointerEventHandler<HTMLElement>;
  onFocus?: React.FocusEventHandler<HTMLElement>;
  onBlur?: React.FocusEventHandler<HTMLElement>;
  onKeyDown?: React.KeyboardEventHandler<HTMLElement>;
  onClick?: React.MouseEventHandler<HTMLElement>;
  onClickCapture?: React.MouseEventHandler<HTMLElement>;
  onContextMenu?: React.MouseEventHandler<HTMLElement>;
}

export interface TooltipProps {
  /** The words; empty leaves the control exactly as it was (no handlers, no description) */
  content: React.ReactNode;
  /** Above (default) or below; it flips when that side has no room */
  side?: FloatingSide;
  /**
   * The words also describe the control to a screen reader (`aria-describedby`, default true). Off when the control
   * already says them (a disabled reason in its own text); skipped by itself when they repeat the control's name.
   */
  describe?: boolean;
  /** A tap toggles it (an info button that does nothing else); otherwise pressing the control hides it */
  tapToShow?: boolean;
  /**
   * Shows only while the text in this element is cut short (an ellipsis, a line clamp) or hidden (a label kept for
   * screen readers only, an icon rail): the full name of a tab or a tile, never a repeat of words already in view.
   * Measured as it would show
   */
  onlyWhenCut?: React.RefObject<HTMLElement | null>;
  /** The control: one element that takes a ref and passes on pointer, focus and key handlers */
  children: React.ReactElement<TriggerProps>;
}

function setRef<T>(ref: React.Ref<T> | undefined, value: T | null): void {
  if (typeof ref === "function") ref(value);
  else if (ref) (ref as React.RefObject<T | null>).current = value;
}

/** Calls the control's own handler, then the tooltip's */
function both<E>(own: ((e: E) => void) | undefined, ours: (e: E) => void) {
  return (e: E) => {
    own?.(e);
    ours(e);
  };
}

/**
 * A short label for a control, shown above it: after a short rest of the pointer (400 ms), at once when the keyboard
 * or a pad's cursor lands on it, and on a touch screen by holding the control (or with `InfoTip`, a tap). The next one
 * along a row shows at once. It never takes the focus or the pointer, stays clear of the cursor ring, and goes the
 * moment the cursor moves on, the control is pressed, Esc is pressed or the page scrolls.
 *
 * In place of `title`, which a pad or a touch screen never shows. The words are also the control's description for a
 * screen reader. Wraps one element: `<Tooltip content="Reset"><IconButton … /></Tooltip>`.
 */
/** The element's text is cut short or not drawn at all */
function isCut(el: HTMLElement | null): boolean {
  if (!el || !el.isConnected) return false;
  if (el.getClientRects().length === 0) return true;
  return el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
}

export function Tooltip({ content, side = "top", describe = true, tapToShow = false, onlyWhenCut, children }: TooltipProps) {
  const child = isValidElement(children) ? children : null;
  const has = content !== undefined && content !== null && content !== false && content !== "";
  const id = useId();
  const triggerRef = useRef<HTMLElement | null>(null);
  const [shown, setShown] = useState<Shown>(null);
  // Opened from a zoomed menu, it takes the same zoom
  const [zoomed, setZoomed] = useState(false);
  // The box its words go in, once in the browser (nothing extra is drawn on the server)
  const [host, setHost] = useState<HTMLElement | null>(null);
  const wait = useRef<number | undefined>(undefined);
  // The look at the device after a focus (cleared with everything else when it hides, blurs or unmounts)
  const focusWait = useRef<number | undefined>(undefined);
  const touch = useRef<{ x: number; y: number; fired: boolean } | null>(null);
  // Whether it shows, known at once (the state lags a render): the next control along reads it to skip its wait
  const visible = useRef(false);
  const self = useRef<{ hide: () => void } | null>(null);

  // Only a control with words to describe it takes the box (most buttons have none: no extra render)
  useEffect(() => {
    if (has && describe) setHost(hostOfText());
  }, [has, describe]);

  const clear = () => {
    window.clearTimeout(wait.current);
    wait.current = undefined;
  };
  const hide = useCallback(() => {
    window.clearTimeout(wait.current);
    wait.current = undefined;
    window.clearTimeout(focusWait.current);
    if (visible.current) lastHidden = performance.now();
    visible.current = false;
    if (showing === self.current) showing = null;
    setShown(null);
  }, []);
  self.current ??= { hide };
  const cutRef = useRef(onlyWhenCut);
  cutRef.current = onlyWhenCut;
  const show = useCallback(() => {
    if (visible.current) return;
    if (cutRef.current && !isCut(cutRef.current.current)) return;
    if (showing && showing !== self.current) showing.hide();
    const at: Shown = grouped() ? "open" : "enter";
    showing = self.current;
    visible.current = true;
    setZoomed(Boolean(triggerRef.current?.closest(".lc-ui-zoom")));
    setShown(at);
  }, []);
  const later = (ms: number, then: () => void) => {
    clear();
    wait.current = window.setTimeout(then, ms);
  };
  /**
   * The words a long press showed go, and the press is over with them: a long press that got no click after it (Android
   * shows its menu instead) leaves nothing to swallow the next click, a key's or a pad's included
   */
  const settleTouch = () => {
    touch.current = null;
    hide();
  };

  // Gone with its words, and on unmount. Words arriving on the control the keyboard cursor is on (a reason it just
  // became unavailable) show at once
  useEffect(() => {
    if (!has) {
      hide();
      return;
    }
    const el = triggerRef.current;
    if (el && document.activeElement === el && keyboardCursor(el)) show();
  }, [has, hide, show]);
  useEffect(() => hide, [hide]);

  // While it shows: a scroll, a resize, a press anywhere or Esc takes it away (Esc goes on to whatever else it does)
  const open = shown !== null;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") hide();
    };
    const onDown = (e: PointerEvent) => {
      // A tap on the control itself is its own (a tap toggles an info button)
      if (e.pointerType === "touch" && e.target instanceof Node && triggerRef.current?.contains(e.target)) return;
      hide();
    };
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown, true);
    return () => {
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown, true);
    };
  }, [open, hide]);


  const childRef = child?.props.ref;
  const ref = useCallback(
    (node: HTMLElement | null) => {
      triggerRef.current = node;
      setRef(childRef, node);
    },
    [childRef],
  );

  if (!child) return null;
  if (!has) return child;
  const p = child.props;
  const label = p["aria-label"];
  const describes = describe && host !== null && !(typeof content === "string" && content === label);

  const trigger = cloneElement(child, {
    ref,
    "aria-describedby": cx(p["aria-describedby"], describes ? id : undefined) || undefined,
    onPointerEnter: both(p.onPointerEnter, (e: React.PointerEvent<HTMLElement>) => {
      if (e.pointerType === "touch") return;
      if (grouped()) show();
      else later(HOVER_DELAY_MS, show);
    }),
    onPointerLeave: both(p.onPointerLeave, (e: React.PointerEvent<HTMLElement>) => {
      if (e.pointerType === "touch") return;
      // A control the cursor still holds (moved there by the keyboard or a pad) keeps it
      if (document.documentElement.dataset.input !== "pointer" && document.activeElement === triggerRef.current) {
        clear();
        return;
      }
      hide();
    }),
    onPointerDown: both(p.onPointerDown, (e: React.PointerEvent<HTMLElement>) => {
      if (e.pointerType !== "touch") {
        // A long press that ended with no click (Android shows its menu instead) does not swallow this press
        touch.current = null;
        hide();
        return;
      }
      touch.current = { x: e.clientX, y: e.clientY, fired: false };
      later(LONG_PRESS_MS, () => {
        if (touch.current) touch.current.fired = true;
        show();
      });
    }),
    onPointerMove: both(p.onPointerMove, (e: React.PointerEvent<HTMLElement>) => {
      const t = touch.current;
      if (!t || t.fired || e.pointerType !== "touch") return;
      if (Math.hypot(e.clientX - t.x, e.clientY - t.y) > LONG_PRESS_SLOP) {
        clear();
        touch.current = null;
      }
    }),
    onPointerUp: both(p.onPointerUp, (e: React.PointerEvent<HTMLElement>) => {
      if (e.pointerType !== "touch") return;
      if (touch.current?.fired) later(TOUCH_HOLD_MS, settleTouch);
      else clear();
    }),
    onPointerCancel: both(p.onPointerCancel, () => {
      if (touch.current?.fired) later(TOUCH_HOLD_MS, settleTouch);
      else clear();
    }),
    // A long press shows the words; it does not also press the control
    onClickCapture: both(p.onClickCapture, (e: React.MouseEvent<HTMLElement>) => {
      if (!touch.current?.fired) return;
      touch.current = null;
      // A key's or a pad's press (a click with no pointer behind it) is never the long press's own click
      if (e.detail === 0) return;
      e.preventDefault();
      e.stopPropagation();
    }),
    onContextMenu: both(p.onContextMenu, (e: React.MouseEvent<HTMLElement>) => {
      if (touch.current) e.preventDefault();
    }),
    onClick: both(p.onClick, (e: React.MouseEvent<HTMLElement>) => {
      touch.current = null;
      if (!tapToShow) {
        hide();
        return;
      }
      // A tap toggles the words, and they go by themselves (nothing else will move the cursor off it); a click or
      // Enter shows them
      if ((e.nativeEvent as PointerEvent).pointerType !== "touch") show();
      else if (visible.current) hide();
      else {
        show();
        later(TOUCH_HOLD_MS * 2, hide);
      }
    }),
    // The cursor landing on it: at once for the keyboard and a pad. A pointer moves the focus as it hovers
    // (focus-hover.ts), and its rest already counts; the device is read once the key that moved it is handled
    onFocus: both(p.onFocus, (e: React.FocusEvent<HTMLElement>) => {
      const el = e.currentTarget;
      window.clearTimeout(focusWait.current);
      focusWait.current = window.setTimeout(() => {
        if (document.activeElement !== el || !keyboardCursor(el)) return;
        clear();
        show();
      }, 0);
    }),
    onBlur: both(p.onBlur, () => hide()),
    onKeyDown: both(p.onKeyDown, (e: React.KeyboardEvent<HTMLElement>) => {
      if (e.key === "Escape" || ((e.key === "Enter" || e.key === " ") && !tapToShow)) hide();
    }),
  });

  return (
    <>
      {trigger}
      {describes && host ? createPortal(<span id={id}>{content}</span>, host) : null}
      {shown !== null ? <Bubble anchor={triggerRef} state={shown} side={side} zoomed={zoomed} content={content} /> : null}
    </>
  );
}

/** The drawn tooltip, mounted only while it shows (so a control at rest holds no portal or frame subscription) */
function Bubble({
  anchor,
  state,
  side,
  zoomed,
  content,
}: {
  anchor: React.RefObject<HTMLElement | null>;
  state: "enter" | "open";
  side: FloatingSide;
  zoomed: boolean;
  content: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const root = useLayerRoot(true, () => anchor.current);
  useLayoutEffect(() => {
    const el = ref.current;
    const a = anchor.current;
    if (!el || !a || !root) return;
    placeFloating(el, a, root, { side, align: "center", offset: OFFSET, margin: 8, maxWidth: 288 });
  }, [anchor, root, side, content]);
  if (!root) return null;
  return createPortal(
    <div
      ref={ref}
      aria-hidden
      data-state={state}
      data-side={side}
      className={cx(
        "lc-motion-tip pointer-events-none fixed w-max rounded-lc-nub border border-white/10 bg-lc-carbon px-2.5 py-1.5 text-lc-caption leading-snug font-medium text-lc-chalk shadow-lc-pop",
        Z.notice,
        zoomed && !inheritsZoom(root) ? "lc-ui-zoom" : undefined,
      )}
    >
      {content}
    </div>,
    root,
  );
}
