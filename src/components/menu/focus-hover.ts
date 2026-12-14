"use client";

import type React from "react";

export const isTextEntry = (el: Element | null): el is HTMLInputElement | HTMLTextAreaElement =>
  el instanceof HTMLTextAreaElement ||
  (el instanceof HTMLInputElement && !["range", "checkbox", "radio", "button", "submit", "color"].includes(el.type));

/**
 * Where the mouse last moved. A page or modal opening under the cursor, or scrolling under it, puts a new control under
 * a resting pointer and the browser sends it a pointerenter at the same spot: that is not the player pointing at it.
 */
let lastMove: { x: number; y: number } | null = null;
if (typeof window !== "undefined") {
  const note = (e: PointerEvent) => {
    if (e.pointerType === "mouse") lastMove = { x: e.clientX, y: e.clientY };
  };
  // A press counts too: the click that opens a panel is where the pointer rests while the rail reflows under it
  for (const type of ["pointermove", "pointerdown"] as const) window.addEventListener(type, note, { capture: true, passive: true });
}

/** Focuses a control under the pointer (hover and focus are the same highlight in the menus) */
export function focusOnHover(e: React.PointerEvent<HTMLElement>): void {
  if (e.pointerType !== "mouse") return;
  if (lastMove && lastMove.x === e.clientX && lastMove.y === e.clientY) return;
  const active = document.activeElement;
  if (isTextEntry(active) || active instanceof HTMLSelectElement) return;
  if (active !== e.currentTarget) (e.currentTarget.focus as (o?: object) => void)({ preventScroll: true });
}
