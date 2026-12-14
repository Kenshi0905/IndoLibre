import { useSyncExternalStore } from "react";
import { tripleRects } from "./screen-layout";

/** The element the page's layers sit in (LibreCorsaSimulator.tsx): the centre screen's frame while there are three */
export const UI_FRAME_ID = "lc-ui-frame";

/**
 * Where the menus and the HUD go: the whole window, or on three screens the centre one (as sims keep them, so the
 * driver never turns their head to read a lap time and no button sits across a seam). The game sets it
 * (LibreCorsaSimulator.tsx); code that lays the UI out by the window's width reads it here instead.
 */
export interface UiFrame {
  /** CSS px from the window's left */
  x: number;
  w: number;
}

let frame: UiFrame | null = null;
const listeners = new Set<() => void>();

/** The centre screen of three on a window this size (CSS px) */
export function centreFrame(width: number, height: number): UiFrame {
  const centre = tripleRects(width, height, 1)[1];
  return { x: centre.x, w: centre.w };
}

/**
 * A single screen wider than this (width / height) keeps its menus and HUD to a centred frame, so a 32:9 or 32:10
 * player doesn't turn their head to read the menu at one edge and the track card at the other (#21). Every 21:9
 * screen stays whole, also in a window shortened by the taskbar and the browser's bars (2560x1080 is about 2.8:1)
 */
export const ULTRAWIDE_MIN_ASPECT = 3;
/** ...and at least this wide (CSS px): a phone on its side or a short window on an ordinary screen stays whole */
export const ULTRAWIDE_MIN_WIDTH = 2000;
/** That frame's shape: as wide as a 21:9 picture, the limit the HUD layouts already keep to */
export const ULTRAWIDE_FRAME_ASPECT = 2.4;

/** The centred frame on a single screen this size (CSS px), or null when the screen is not that wide */
export function ultrawideFrame(width: number, height: number): UiFrame | null {
  if (!(width >= ULTRAWIDE_MIN_WIDTH) || !(height > 0) || width / height <= ULTRAWIDE_MIN_ASPECT) return null;
  const w = Math.round(height * ULTRAWIDE_FRAME_ASPECT);
  return { x: Math.round((width - w) / 2), w };
}

export function setUiFrame(next: UiFrame | null): void {
  if (next === frame || (next && frame && next.x === frame.x && next.w === frame.w)) return;
  frame = next;
  for (const l of listeners) l();
}

/** The centre screen while there are three, the centred frame on a 32:9 screen, else null (the whole window) */
export const uiFrame = (): UiFrame | null => frame;

/** The width the UI lays out in (CSS px): the centre screen of three, else the window */
export const uiViewportWidth = (): number => (frame ? frame.w : typeof window !== "undefined" ? window.innerWidth : 0);

/**
 * Where a layer pinned to the window's edges should be portalled: into the centre screen's frame while there are
 * three (document.body is the whole 48:9 window, whose right edge is the far side of the right screen), else the body.
 * The body is outside the game's `<main translate="no">` (src/app/play/page.tsx), so the layer's own root carries
 * `translate="no"`: a browser's page translation swaps React's text nodes for its own, and React then throws when it
 * removes or inserts beside one, which ends the race on the error screen (#336)
 */
export function useUiPortalRoot(): HTMLElement | null {
  const framed = useSyncExternalStore(onUiViewportChange, () => frame !== null, () => false);
  if (typeof document === "undefined") return null;
  return (framed ? document.getElementById(UI_FRAME_ID) : null) ?? document.body;
}

/** Calls `listener` when the UI's width may have changed: a resize, or one screen becoming three and back */
export function onUiViewportChange(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("resize", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("resize", listener);
  };
}
