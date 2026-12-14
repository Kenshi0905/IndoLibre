"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { openBackLayer } from "@/lib/back-gesture";
import { isTouchDevice } from "@/lib/input/touch-input";
import { onUiViewportChange, UI_FRAME_ID, uiFrame } from "@/lib/display/ui-frame";

/*
 * The kit's open layers (Overlay and the dialogs on it, Popover and the lists on it), oldest first. Only the newest
 * takes Esc, Tab and a press outside it.
 *
 * Each layer listens on window in the capture phase while it is open, ahead of the game's own keys (in a race Esc is
 * also the pause key, drive-session.ts). Listeners fire in the order they were added, so the layer underneath hears a
 * key first: it lets the key pass on to the newest. A modal dialog drawn outside the kit (AccountDialog, the career
 * screen) is not in the stack; a layer also lets a key pass while one of those sits after it in the page, as Modal did.
 * A panel that only calls itself a dialog without being modal (the seat panel, the lap summary) never holds a layer's
 * keys.
 *
 * A passive layer (Overlay's `modal={false}`: a card such as the browser advice notice) is in the stack but does not
 * hold the page: it takes Esc while it holds the cursor, or while no layer that does hold the page is open; never Tab,
 * and never a press outside it. A dialog or a list open with the cursor in it stays the top layer however many passive
 * cards came after it.
 */

const stack: object[] = [];
const surfaces = new WeakMap<object, Element>();
const passive = new WeakSet<object>();

export interface LayerOptions {
  /** It does not hold the page (a non-modal card): see the note above */
  passive?: boolean;
}

/** Puts a layer on top, with its surface; the function returned takes it off */
export function pushLayer(token: object, surface?: Element | null, options: LayerOptions = {}): () => void {
  stack.push(token);
  if (options.passive) passive.add(token);
  if (surface) surfaces.set(token, surface);
  tellLayers("open", surface ?? null);
  return () => {
    const i = stack.lastIndexOf(token);
    if (i >= 0) {
      stack.splice(i, 1);
      tellLayers("close", surfaces.get(token) ?? null);
    }
  };
}

/** Told when a layer opens or closes, with its surface (the interface sound, sound/useUiSound.ts) */
export type LayerListener = (change: "open" | "close", surface: Element | null) => void;
const layerListeners = new Set<LayerListener>();
export function onLayerChange(fn: LayerListener): () => void {
  layerListeners.add(fn);
  return () => {
    layerListeners.delete(fn);
  };
}
function tellLayers(change: "open" | "close", surface: Element | null): void {
  for (const fn of layerListeners) {
    try {
      fn(change, surface);
    } catch {
      // A listener's failure never stops a layer
    }
  }
}

/**
 * The layer that takes the keys now: a passive one holding the cursor; else the newest that holds the page; else
 * (only passive ones open) the newest. With no passive layer open this is simply the newest
 */
function topToken(): object | undefined {
  const active = typeof document !== "undefined" ? document.activeElement : null;
  if (active && active !== document.body) {
    for (let i = stack.length - 1; i >= 0; i--) {
      const s = surfaces.get(stack[i]);
      if (!s?.contains(active)) continue;
      if (passive.has(stack[i])) return stack[i];
      break;
    }
  }
  for (let i = stack.length - 1; i >= 0; i--) if (!passive.has(stack[i])) return stack[i];
  return stack[stack.length - 1];
}

/** The surface of the top layer, if any: what a layer opened with nothing focused was opened over */
export const topLayerSurface = (): Element | null => {
  const top = topToken();
  return (top && surfaces.get(top)) ?? null;
};

/** Marks a layer's surface, so the layers know each other from dialogs drawn outside the kit */
export const LAYER_ATTR = "data-lc-layer";

/** Modal dialogs drawn outside the kit (Settings, the career screen, AccountDialog) */
const FOREIGN_MODAL = `[role="dialog"][aria-modal="true"]:not([${LAYER_ATTR}]), [role="alertdialog"][aria-modal="true"]:not([${LAYER_ATTR}])`;

/** What a tier's token (`--z-lc-menu`) comes to now, or null where there is no page to ask */
export function tierZ(tier: string): number | null {
  if (typeof document === "undefined") return null;
  const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(`--z-lc-${tier}`));
  return Number.isFinite(v) ? v : null;
}

/** Where a fixed layer sits in the page's stacking: the highest z-index on it or round it (0 with none) */
function pageZ(el: Element): number {
  let z = -Infinity;
  for (let a: Element | null = el; a && a !== document.documentElement; a = a.parentElement) {
    const v = parseInt(getComputedStyle(a).zIndex, 10);
    if (Number.isFinite(v) && v > z) z = v;
  }
  return z === -Infinity ? 0 : z;
}

/**
 * The modal dialogs drawn outside the kit open now. With `screensAt` (a tier name), one drawn at or under that tier
 * is a screen the caller has been told it sits over (the notification centre's `over`: Settings and the career screen
 * on `menu` call themselves modal dialogs), not a dialog over it, and is left out. The real dialogs stay on `notice`
 */
export function foreignModals(screensAt?: string | null): Element[] {
  if (typeof document === "undefined") return [];
  const all = [...document.querySelectorAll(FOREIGN_MODAL)];
  const floor = screensAt ? tierZ(screensAt) : null;
  return floor === null ? all : all.filter((d) => pageZ(d) > floor);
}

/**
 * The layer takes the keys now (the newest open one, passive cards aside: see the note above), and no modal dialog
 * outside the kit has opened over `el`. `screensAt` leaves out a screen at or under that tier (`foreignModals`)
 */
export function isTopLayer(token: object, el: Element | null, screensAt?: string | null): boolean {
  if (topToken() !== token) return false;
  if (!el || typeof document === "undefined") return true;
  for (const other of foreignModals(screensAt)) {
    if (el.contains(other) || other.contains(el)) continue;
    if (el.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING) return false;
  }
  return true;
}

/**
 * Presses a layer has already answered (a list it closed). A press outside a list is also a press outside the dialog
 * the list sits in, and the list's close has taken it off the stack before the dialog hears the same press: the
 * dialog lets a press in here pass, so one press closes one layer.
 */
const answered = new WeakSet<Event>();
export const answerPress = (e: Event): void => {
  answered.add(e);
};
export const pressAnswered = (e: Event): boolean => answered.has(e);

/** How many kit layers are open (the kit page shows it), passive ones included */
export const openLayerCount = (): number => stack.length;

/** How many open kit layers hold the page (passive cards left out): while any is, the page's own shortcuts wait */
export const holdingLayerCount = (): number => stack.reduce<number>((n, t) => (passive.has(t) ? n : n + 1), 0);

/**
 * While `open`, the system Back on a touch screen calls `onBack` (back-gesture.ts) instead of leaving the page, so it
 * closes the top layer only. A layer that stays open after a Back (a dialog busy with its action refuses to close)
 * takes a new history entry, so the next Back lands on it again rather than on the screen underneath.
 */
export function useBackLayer(open: boolean, onBack: () => void): void {
  const latest = useRef(onBack);
  const openNow = useRef(open);
  useEffect(() => {
    latest.current = onBack;
    openNow.current = open;
  });
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (!open || typeof window === "undefined" || !isTouchDevice()) return;
    return openBackLayer(() => {
      latest.current();
      window.setTimeout(() => {
        if (openNow.current) setAgain((n) => n + 1);
      }, 0);
    });
  }, [open, again]);
}

/**
 * Where a layer is portalled, fixed for as long as it is mounted (moving a portal remounts its content): the UI frame
 * on three screens or a 32:9 one, so it centres on the middle screen, else the body. A layer opened from something
 * still drawn in the body over the frame (a dialog not yet on the kit) goes in the body too, so it lands over that.
 */
export function useLayerRoot(mounted: boolean, from: () => Element | null): HTMLElement | null {
  // Watched only while mounted, through one listener for all of them (a screen mounts dozens of closed drop-downs)
  const framed = useSyncExternalStore(mounted ? watchFrame : watchNothing, framedNow, framedOnServer);
  const pinned = useRef<HTMLElement | null>(null);
  if (!mounted || typeof document === "undefined") {
    pinned.current = null;
    return null;
  }
  const live = (framed ? document.getElementById(UI_FRAME_ID) : null) ?? document.body;
  if (!pinned.current) {
    let root = live;
    if (root !== document.body) {
      const origin = from();
      if (origin && origin !== document.body && origin.isConnected && !root.contains(origin)) root = document.body;
    }
    pinned.current = root;
  }
  return pinned.current;
}

/** The root carries no zoom of its own (the frame and the body don't): the layer applies `.lc-ui-zoom` itself, once */
export const inheritsZoom = (root: Element | null): boolean => Boolean(root?.closest(".lc-ui-zoom"));

const framedNow = (): boolean => uiFrame() !== null;
const framedOnServer = (): boolean => false;
const watchNothing = () => () => {};
const frameWatchers = new Set<() => void>();
let unwatchFrame: (() => void) | null = null;
/** The open layers' one subscription to the UI frame changing (ui-frame.ts adds a window listener per subscriber) */
function watchFrame(onChange: () => void): () => void {
  frameWatchers.add(onChange);
  unwatchFrame ??= onUiViewportChange(() => {
    for (const w of frameWatchers) w();
  });
  return () => {
    frameWatchers.delete(onChange);
    if (frameWatchers.size === 0 && unwatchFrame) {
      unwatchFrame();
      unwatchFrame = null;
    }
  };
}
