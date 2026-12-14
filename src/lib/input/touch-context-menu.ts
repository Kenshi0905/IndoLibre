/**
 * A long press must not open the browser's menu while the touch controls are up (#324). Chrome on Android opens it
 * over a finger held on a pedal or steering button (on a tablet in desktop mode, a side panel), and the menu takes the
 * touch: the held control lets go under it. A finger or pen's menu is stopped; a mouse's right click keeps its own
 * (the mouse-button pedals and the free camera read it), and a text field keeps its paste menu.
 */

/** Pointer kinds whose long press opens the browser's menu */
const LONG_PRESS_POINTERS = new Set(["touch", "pen"]);

/**
 * Whether this `contextmenu` came from a long press. Chrome sends it as a PointerEvent that names the pointer; an
 * engine that sends a plain MouseEvent is judged by the kind of pointer that last went down (`lastPointerType`)
 */
export function isLongPressMenu(e: { pointerType?: unknown; target?: unknown }, lastPointerType: string): boolean {
  const kind = typeof e.pointerType === "string" && e.pointerType ? e.pointerType : lastPointerType;
  if (!LONG_PRESS_POINTERS.has(kind)) return false;
  const target = e.target as { closest?: (selector: string) => unknown } | null | undefined;
  return !(typeof target?.closest === "function" && target.closest("input, textarea, [contenteditable]:not([contenteditable='false'])"));
}

/** Stops long-press menus on this window until the returned function is called */
export function blockLongPressMenu(win: Window): () => void {
  let lastPointerType = "";
  const onDown = (e: PointerEvent) => {
    lastPointerType = e.pointerType;
  };
  const onMenu = (e: MouseEvent) => {
    if (isLongPressMenu(e, lastPointerType)) e.preventDefault();
  };
  // Capture: ahead of anything on the page that might stop the event on its way
  win.addEventListener("pointerdown", onDown, { capture: true, passive: true });
  win.addEventListener("contextmenu", onMenu, { capture: true });
  return () => {
    win.removeEventListener("pointerdown", onDown, { capture: true });
    win.removeEventListener("contextmenu", onMenu, { capture: true });
  };
}
