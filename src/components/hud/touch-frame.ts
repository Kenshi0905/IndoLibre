"use client";

import { useLayoutEffect, useState, useSyncExternalStore, type RefObject } from "react";
import type { Box, SafeInsets } from "@/lib/input/touch-layout";
import type { TouchOrientation, TouchPart, TouchPartId } from "@/lib/settings/touch-parts";

/**
 * The window and the safe area the touch controls are laid out in (touch-layout.ts), read from a `.lc-safe-frame`
 * element: the overlay itself, or the Settings preview's stand-in
 */
export interface TouchFrame {
  width: number;
  height: number;
  safe: SafeInsets;
}

const NO_SAFE: SafeInsets = { top: 0, right: 0, bottom: 0, left: 0 };

/** The window, and the safe area's insets from the frame element's box */
function readFrame(el: HTMLElement | null): TouchFrame {
  const width =
    typeof document !== "undefined" && document.documentElement.clientWidth > 0
      ? document.documentElement.clientWidth
      : typeof window === "undefined"
        ? 0
        : window.innerWidth;
  const height =
    typeof document !== "undefined" && document.documentElement.clientHeight > 0
      ? document.documentElement.clientHeight
      : typeof window === "undefined"
        ? 0
        : window.innerHeight;
  if (!el) return { width, height, safe: NO_SAFE };
  const r = el.getBoundingClientRect();
  const px = (v: number) => Math.max(0, Math.round(v));
  return { width, height, safe: { top: px(r.top), right: px(width - r.right), bottom: px(height - r.bottom), left: px(r.left) } };
}

const sameFrame = (a: TouchFrame, b: TouchFrame) =>
  a.width === b.width &&
  a.height === b.height &&
  a.safe.top === b.safe.top &&
  a.safe.right === b.safe.right &&
  a.safe.bottom === b.safe.bottom &&
  a.safe.left === b.safe.left;

/** The frame, read again as the window turns or resizes and as the safe area changes with it */
export function useTouchFrame(ref: RefObject<HTMLElement | null>): TouchFrame {
  const [frame, setFrame] = useState<TouchFrame>(() => readFrame(null));
  useLayoutEffect(() => {
    let rafId = 0;
    const update = () => setFrame((prev) => {
      const next = readFrame(ref.current);
      return sameFrame(prev, next) ? prev : next;
    });
    const onOrient = () => {
      update();
      // Mobile browsers often settle safe-area insets and 100dvh a frame after orientationchange / fullscreenchange
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        update();
      });
    };
    update();
    const ro = new ResizeObserver(update);
    if (ref.current) ro.observe(ref.current);
    window.addEventListener("resize", update);
    window.addEventListener("orientationchange", onOrient);
    document.addEventListener("fullscreenchange", onOrient);
    document.addEventListener("webkitfullscreenchange", onOrient);
    const vv = window.visualViewport;
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("orientationchange", onOrient);
      document.removeEventListener("fullscreenchange", onOrient);
      document.removeEventListener("webkitfullscreenchange", onOrient);
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
    };
  }, [ref]);
  return frame;
}

/**
 * Which screen and HUD a set of panels was seen on: the window, its safe area, the HUD layout and its size. The Settings
 * preview draws the panels the overlay last saw only when it is looking at the same.
 */
export const hudPanelsKey = (frame: TouchFrame, layout: string, hudScale: number) =>
  `${frame.width}x${frame.height}:${frame.safe.top},${frame.safe.right},${frame.safe.bottom},${frame.safe.left}:${layout}@${hudScale}`;

let lastPanels: { key: string; boxes: Box[] } | null = null;

/** The HUD panels the touch overlay kept clear of last, read by the Settings preview while the drive is paused */
export function rememberHudPanels(key: string, boxes: Box[]): void {
  lastPanels = { key, boxes };
}

export function rememberedHudPanels(key: string): Box[] {
  return lastPanels?.key === key ? lastPanels.boxes : [];
}

/**
 * The touch controls as the layout editor sees them while it is open (HudEditor): where each cluster is, which way it
 * grows, and the overlay's own rules for a part on this screen. The overlay publishes it while it draws for the
 * editor; null otherwise.
 */
export interface TouchEditTarget {
  frame: TouchFrame;
  orientation: TouchOrientation;
  /** Whether the active touch layout is tilt steering (left-side shiftDown / gearButtons) */
  tilt: boolean;
  /** Each cluster's box on screen, in window px */
  boxes: Partial<Record<TouchPartId, Box>>;
  /** The side of the screen each cluster grows from (its bottom corner there stays put as it is resized) */
  sides: Partial<Record<TouchPartId, "left" | "right">>;
  /** Each driving button still in its row, and that row's part: it moves with the row until the player moves it alone */
  rowOf: Partial<Record<TouchPartId, TouchPartId>>;
  /** A cluster's part now: the one the player placed, or where Size, Distance from edge and Height put it */
  partOf: (id: TouchPartId) => TouchPart | null;
  /** A part kept inside this screen's safe frame (touch-layout.ts `clampTouchPart`) */
  clamp: (id: TouchPartId, part: TouchPart) => TouchPart;
}

let editTarget: TouchEditTarget | null = null;
const editListeners = new Set<() => void>();

export function setTouchEditTarget(target: TouchEditTarget | null): void {
  if (editTarget === target) return;
  editTarget = target;
  for (const l of editListeners) l();
}

const subscribeEditTarget = (onChange: () => void) => {
  editListeners.add(onChange);
  return () => {
    editListeners.delete(onChange);
  };
};

/** The touch controls the editor frames, or null where none are up */
export function useTouchEditTarget(): TouchEditTarget | null {
  return useSyncExternalStore(subscribeEditTarget, () => editTarget, () => null);
}
