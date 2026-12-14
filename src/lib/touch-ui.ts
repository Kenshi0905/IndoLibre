"use client";

import { useSyncExternalStore } from "react";

/**
 * The menus' touch layouts switch on here, and only here, so a desktop never sees them: a screen whose main pointer is
 * a finger (`pointer: coarse`, as `isTouchDevice` and Tailwind's `pointer-coarse:` read it) and that is short, under
 * 32rem tall like the stylesheet's `short:` (a phone on its side). A desktop window of any size has a fine pointer, so
 * it keeps its layouts as they are; a tablet is tall enough for them too.
 *
 * In CSS the same gate is `pointer-coarse:short:` (globals.css has `short`); this is it for components that change
 * shape rather than style (Settings' category rail).
 */
export const TOUCH_SHORT_QUERY = "(pointer: coarse) and (max-height: 32rem)";

function subscribe(query: string) {
  return (onChange: () => void) => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
    const mq = window.matchMedia(query);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  };
}

const subscribeShort = subscribe(TOUCH_SHORT_QUERY);
const readShort = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(TOUCH_SHORT_QUERY).matches;

/** A touch screen on its side (a landscape phone): the menus fit one screen, each side scrolling on its own */
export function useTouchShortScreen(): boolean {
  return useSyncExternalStore(subscribeShort, readShort, () => false);
}
