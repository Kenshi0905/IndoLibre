import { uiZoomOf } from "./styles";

/**
 * Places a floating part (a popover, a drop-down's list, a tooltip) against its anchor, inside the UI frame: the
 * centre screen of three, else the window. Shared by Popover and Tooltip; no dependency.
 *
 * Everything is worked out in window pixels and written in the part's own CSS pixels: a part opened from a zoomed menu
 * (`.lc-ui-zoom`, big screens and the player's interface size) carries the same zoom, so its sizes and its position
 * are divided by it. Inside the frame (layout containment) a fixed part is placed against the frame, not the window.
 */

export type FloatingSide = "top" | "bottom";
export type FloatingAlign = "start" | "center" | "end";

export interface FloatingOptions {
  /** The side it prefers; it flips to the other when that has more room and this one is too short for it */
  side: FloatingSide;
  /** Its edge against the anchor's: start and end follow the anchor's writing direction (right to left mirrors them) */
  align: FloatingAlign;
  /** Gap between it and the anchor, CSS px */
  offset: number;
  /** Gap kept to the frame's edges, CSS px */
  margin: number;
  /** A fixed width (CSS px), the anchor's width, or its own width (left out) */
  width?: number | "anchor";
  /** The least width, CSS px */
  minWidth?: number;
  /** The most width, CSS px (never wider than the frame) */
  maxWidth?: number;
  /** The most height, CSS px; it scrolls past it */
  maxHeight?: number;
}

export interface FloatingPlace {
  side: FloatingSide;
  /** The anchor's rect when it was placed, to tell later whether the anchor moved */
  anchor: DOMRect;
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The box `root`'s fixed children are placed in and kept inside: the frame while it is a box of its own, else the window */
function boxOf(root: HTMLElement): Box {
  if (root !== document.body) {
    const r = root.getBoundingClientRect();
    // A frame turned back into `display: contents` (one screen again) has no box: its children use the window
    if (r.width > 0 && r.height > 0) return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  }
  const doc = document.documentElement;
  return { left: 0, top: 0, right: doc.clientWidth, bottom: doc.clientHeight };
}

const px = (n: number) => `${Math.round(n * 100) / 100}px`;

/**
 * Measures and places `el` (fixed, a child of `root`) against `anchor`, writing its inline left / top or bottom /
 * width / max-height and transform-origin, and `data-side`. Runs before paint (a layout effect, a resize).
 */
export function placeFloating(el: HTMLElement, anchor: Element, root: HTMLElement, o: FloatingOptions): FloatingPlace {
  const zoom = uiZoomOf(anchor);
  const a = anchor.getBoundingClientRect();
  const frame = boxOf(root);
  const m = o.margin * zoom;
  const gap = o.offset * zoom;
  const room = Math.max(0, Math.min(frame.right - frame.left - 2 * m, (o.maxWidth ?? Infinity) * zoom));

  // Measured at its own size first: nothing pinned, no height cap. Uncapped, a list scrolled down (it or a box in it)
  // would lose its place, so where each was scrolled to is kept and put back once it is capped again
  const scrolled = scrolledIn(el);
  const s = el.style;
  s.left = "0px";
  s.top = "0px";
  s.bottom = "";
  s.maxHeight = "";
  s.maxWidth = px(room / zoom);
  const least = (o.minWidth ?? 0) * zoom;
  if (o.width === "anchor") s.width = px(Math.min(room, Math.max(a.width, least)) / zoom);
  else if (typeof o.width === "number") s.width = px(Math.min(room, Math.max(o.width * zoom, least)) / zoom);
  else s.width = "";
  if (o.width === undefined && least > 0) s.minWidth = px(Math.min(room, least) / zoom);
  // Its layout size, in window px: not its drawn box, which its entrance scales (offset sizes are in its own CSS px)
  const own = { width: el.offsetWidth * zoom, height: el.offsetHeight * zoom };
  const w = Math.min(own.width, room);

  // The side: the preferred one, unless it is too short for the part and the other has more room
  const below = frame.bottom - a.bottom - gap - m;
  const above = a.top - frame.top - gap - m;
  const cap = o.maxHeight !== undefined ? o.maxHeight * zoom : Infinity;
  const need = Math.min(own.height, cap);
  const roomOf = (side: FloatingSide) => (side === "bottom" ? below : above);
  const other: FloatingSide = o.side === "bottom" ? "top" : "bottom";
  const side = roomOf(o.side) < need && roomOf(other) > roomOf(o.side) ? other : o.side;

  // Along the anchor: start and end as the anchor reads, then shifted to stay inside the frame
  const rtl = getComputedStyle(anchor).direction === "rtl";
  const start = rtl ? a.right - w : a.left;
  const end = rtl ? a.left : a.right - w;
  let x = o.align === "center" ? a.left + (a.width - w) / 2 : o.align === "start" ? start : end;
  x = Math.max(frame.left + m, Math.min(x, frame.right - m - w));

  s.left = px((x - frame.left) / zoom);
  if (side === "bottom") {
    s.top = px((a.bottom + gap - frame.top) / zoom);
    s.bottom = "";
  } else {
    // Held by its bottom edge, so a part whose content grows (a list filling in) grows away from the anchor
    s.top = "";
    s.bottom = px((frame.bottom - a.top + gap) / zoom);
  }
  s.maxHeight = px(Math.max(0, Math.min(cap, roomOf(side))) / zoom);
  // It grows out of the anchor: the anchor's middle, on the side it faces
  const originX = Math.max(0, Math.min(w, a.left + a.width / 2 - x));
  s.transformOrigin = `${px(originX / zoom)} ${side === "bottom" ? "0" : "100%"}`;
  el.dataset.side = side;
  for (const [box, top] of scrolled) box.scrollTop = top;
  return { side, anchor: a };
}

/** `el` and the boxes in it that are scrolled down, with how far */
function scrolledIn(el: HTMLElement): [Element, number][] {
  const out: [Element, number][] = [];
  if (el.scrollTop > 0) out.push([el, el.scrollTop]);
  for (const box of el.querySelectorAll("*")) if (box.scrollTop > 0) out.push([box, box.scrollTop]);
  return out;
}

/** The anchor moved since it was placed (the page scrolled under it), by more than a pixel */
export const anchorMoved = (anchor: Element, place: FloatingPlace | null): boolean => {
  if (!place) return false;
  const r = anchor.getBoundingClientRect();
  return Math.abs(r.left - place.anchor.left) > 1 || Math.abs(r.top - place.anchor.top) > 1;
};
