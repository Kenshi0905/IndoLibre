"use client";

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import { Button } from "@/components/ui";
import { Icon } from "@/components/ui/icons/Icon";
import { padPressTracker, suspendMenuNav } from "@/components/menu/useMenuNav";
import { connectedPads } from "@/lib/input/device-input";
import {
  HUD_PART_IDS,
  HUD_PART_OFFSET_MAX,
  HUD_PART_SCALE_MAX,
  HUD_PART_SCALE_MIN,
  NO_HUD_PART,
  cleanHudPart,
  hudPartHidden,
  isHudPartId,
  type HudLayoutParts,
  type HudPart,
  type HudPartId,
} from "@/lib/settings/hud-parts";
import {
  TOUCH_PART_IDS,
  TOUCH_PART_SCALE_MAX,
  TOUCH_PART_SCALE_MIN,
  isTouchButtonId,
  touchHiddenButtons,
  touchHideIdOf,
  touchPartsMoved,
  withTouchButtonHidden,
  withTouchHidden,
  withTouchLayoutParts,
  type TouchButtonId,
  type TouchLayoutParts,
  type TouchPart,
  type TouchPartId,
  type TouchParts,
} from "@/lib/settings/touch-parts";
import { uiFrame, uiViewportWidth } from "@/lib/display/ui-frame";
import { useTouchEditTarget, type TouchEditTarget } from "./touch-frame";

type Box = { left: number; top: number; width: number; height: number };
type Dir = { x: -1 | 1; y: -1 | 1 };

/** The corner a part's resize handle sits on (the one away from its anchor) and which way is bigger from there */
const HANDLE: Record<HudPartId, Dir> = {
  "top-left": { x: 1, y: 1 },
  "top-center": { x: 1, y: 1 },
  "top-right": { x: -1, y: 1 },
  "center-right": { x: -1, y: 1 },
  "center-left": { x: 1, y: 1 },
  center: { x: 1, y: 1 },
  "bottom-left": { x: 1, y: -1 },
  "bottom-center": { x: 1, y: -1 },
  "bottom-right": { x: -1, y: -1 },
};
/** A touch cluster grows from its bottom corner on its side: the handle is on the top corner away from it */
const touchHandle = (side: "left" | "right" | undefined): Dir => ({ x: side === "right" ? -1 : 1, y: -1 });

/** A frame the editor draws: one of the HUD's corner groups, or one of the touch controls' clusters */
type Target = { kind: "hud"; id: HudPartId } | { kind: "touch"; id: TouchPartId };
const keyOf = (t: Target) => `${t.kind}:${t.id}`;

/** Two fingers on one frame: it scales by how far they spread, about its own corner */
type Pinch = { pointerId: number; x: number; y: number; dist: number; scale: number };

type Drag = {
  pointerId: number;
  target: Target;
  mode: "move" | "scale";
  startX: number;
  startY: number;
  /** The first finger where it is now (for a pinch) */
  x: number;
  y: number;
  part: HudPart | TouchPart;
  box: Box;
  pinch: Pinch | null;
  /** Gone further than a tap: it moves or resizes the frame */
  moved: boolean;
  /** A driving button pressed in its picked row: a tap picks it, a drag moves the row */
  tap: Target | null;
};

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** The visible extent of a corner group: its shown children, not its own box (a column can be wider than its panels) */
function panelBox(el: HTMLElement): Box | null {
  let l = Infinity;
  let t = Infinity;
  let r = -Infinity;
  let b = -Infinity;
  const take = (rect: DOMRect) => {
    if (rect.width < 4 || rect.height < 4) return;
    l = Math.min(l, rect.left);
    t = Math.min(t, rect.top);
    r = Math.max(r, rect.right);
    b = Math.max(b, rect.bottom);
  };
  for (const child of Array.from(el.children)) {
    if (!(child instanceof HTMLElement)) continue;
    const st = getComputedStyle(child);
    if (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity) === 0) continue;
    take(child.getBoundingClientRect());
  }
  if (!Number.isFinite(l)) take(el.getBoundingClientRect());
  if (!Number.isFinite(l) || r - l < 20 || b - t < 16) return null;
  return { left: Math.round(l), top: Math.round(t), width: Math.round(r - l), height: Math.round(b - t) };
}

/** Every corner group on screen, by part (a layout may anchor more than one block to a corner: their union) */
function measure(root: HTMLElement): Partial<Record<HudPartId, Box>> {
  const out: Partial<Record<HudPartId, Box>> = {};
  root.querySelectorAll<HTMLElement>("[style*='--lc-hud-part']").forEach((el) => {
    const id = el.style.getPropertyValue("--lc-hud-part").trim();
    if (!isHudPartId(id)) return;
    const st = getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden") return;
    const box = panelBox(el);
    if (!box) return;
    const prev = out[id];
    if (!prev) {
      out[id] = box;
      return;
    }
    const left = Math.min(prev.left, box.left);
    const top = Math.min(prev.top, box.top);
    const right = Math.max(prev.left + prev.width, box.left + box.width);
    const bottom = Math.max(prev.top + prev.height, box.top + box.height);
    out[id] = { left, top, width: right - left, height: bottom - top };
  });
  return out;
}

const sameBoxes = (a: Partial<Record<HudPartId, Box>>, b: Partial<Record<HudPartId, Box>>) =>
  HUD_PART_IDS.every((id) => {
    const p = a[id];
    const q = b[id];
    return p === q || (p !== undefined && q !== undefined && p.left === q.left && p.top === q.top && p.width === q.width && p.height === q.height);
  });

/** The touch clusters' boxes as the editor frames them (window px) */
function touchBoxes(target: TouchEditTarget | null): Partial<Record<TouchPartId, Box>> {
  const out: Partial<Record<TouchPartId, Box>> = {};
  if (!target) return out;
  for (const id of TOUCH_PART_IDS) {
    const b = target.boxes[id];
    if (b) out[id] = { left: Math.round(b.x), top: Math.round(b.y), width: Math.round(b.w), height: Math.round(b.h) };
  }
  return out;
}

const overlapArea = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)) *
  Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));

const inside = (b: Box, x: number, y: number) => x >= b.left && x <= b.left + b.width && y >= b.top && y <= b.top + b.height;

/** A frame's resize handle: on the corner away from its anchor, just outside it (px) */
function handleBox(b: Box, handle: Dir, coarse: boolean): Box {
  const size = coarse ? 44 : 28;
  return { left: handle.x > 0 ? b.left + b.width + 4 : b.left - 4 - size, top: handle.y > 0 ? b.top + b.height - size : b.top - 4, width: size, height: size };
}

/** A press that moves less than this is a tap: it selects, and moves nothing (px) */
const TAP_SLOP = 6;

/**
 * Where the bar goes: where it covers no frame and not the chosen frame's handle, as near as it can to its usual place
 * (centred, a third of the way down; the middle on a short screen); where every place covers one, the place that covers
 * least
 */
function barPlaceFor(reach: { box: Box; weight: number }[], bar: { width: number; height: number }, vw: number, vh: number): { x: number; y: number } {
  const want = { x: (vw - bar.width) / 2, y: (vh <= 512 ? vh / 2 : vh * 0.34) - bar.height / 2 };
  const xs: number[] = [];
  const ys: number[] = [];
  for (let x = 8; x <= Math.max(8, vw - bar.width - 8); x += 8) xs.push(x);
  for (let y = 8; y <= Math.max(8, vh - bar.height - 8); y += 8) ys.push(y);
  xs.push(clamp(want.x, 8, Math.max(8, vw - bar.width - 8)));
  ys.push(clamp(want.y, 8, Math.max(8, vh - bar.height - 8)));
  let best = { x: xs[xs.length - 1], y: ys[ys.length - 1] };
  let bestCost = Infinity;
  let bestAway = Infinity;
  for (const x of xs) {
    for (const y of ys) {
      const box = { left: x, top: y, width: bar.width, height: bar.height };
      const cost = reach.reduce((sum, r) => sum + r.weight * overlapArea(box, r.box), 0);
      const away = Math.hypot(x - want.x, (y - want.y) * 2);
      if (cost < bestCost || (cost === bestCost && away < bestAway)) {
        best = { x, y };
        bestCost = cost;
        bestAway = away;
      }
    }
  }
  return { x: Math.round(best.x), y: Math.round(best.y) };
}

const isCoarse = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;

export interface HudEditorProps {
  /** The layout's parts as they stand in the editor (the HUD draws with these) */
  parts: HudLayoutParts;
  /** The HUD's frame, whose corner groups carry `--lc-hud-part` (hud-style-parts.tsx `anchor`) */
  hudRootRef: React.RefObject<HTMLDivElement | null>;
  onChange: (parts: HudLayoutParts) => void;
  /**
   * The touch controls' placements as they stand in the editor (touch-parts.ts), where they are up: each cluster gets
   * a frame of its own, from what the overlay tells the editor (touch-frame.ts `useTouchEditTarget`)
   */
  touch?: { parts: TouchParts; onChange: (parts: TouchParts) => void } | null;
  /** Keep the layout as it stands (Done, Esc, a controller's B) */
  onDone: () => void;
  /** Put back the layout as it was when the editor opened */
  onCancel: () => void;
}

/** The touch controls' own words for the driving buttons, which the editor names a button by */
const BUTTON_LABEL: Record<TouchButtonId, "activeAero" | "boost" | "overtake" | "reverse" | "headlights"> = {
  aero: "activeAero",
  boost: "boost",
  overtake: "overtake",
  reverse: "reverse",
  headlights: "headlights",
};

/**
 * Settings > Display > HUD > Edit layout: the live HUD with a frame around each corner group, and on a touch screen
 * around each cluster of the touch controls. A tap picks a frame: the bar then names it, with its size, its Hide and
 * its Reset, and only that frame shows a resize handle. Drag a frame to move it; pinch it, drag its handle or scroll
 * over it to resize it. The driving buttons' row moves as one; tapped again, one of its buttons is picked, and moved
 * on its own. The editor works on a copy: Done keeps it, Cancel drops it.
 */
export function HudEditor({ parts, hudRootRef, onChange, touch, onDone, onCancel }: HudEditorProps) {
  const tx = useTranslations("hud.hudEditor");
  const tb = useTranslations("hud.touchControls");
  const [boxes, setBoxes] = useState<Partial<Record<HudPartId, Box>>>({});
  const [active, setActive] = useState<string | null>(null);
  const [selected, setSelected] = useState<Target | null>(null);
  const drag = useRef<Drag | null>(null);
  const editTarget = useTouchEditTarget();
  const touchTarget = touch ? editTarget : null;
  const latest = useRef({ parts, onChange, onDone, touch, touchTarget });
  latest.current = { parts, onChange, onDone, touch, touchTarget };

  const hudPartOf = (id: HudPartId): HudPart => latest.current.parts[id] ?? NO_HUD_PART;
  const setHudPart = (id: HudPartId, next: HudPart) => {
    const kept = cleanHudPart(next, id);
    const out: HudLayoutParts = { ...latest.current.parts };
    if (kept) out[id] = kept;
    else delete out[id];
    latest.current.onChange(out);
  };
  /** A touch cluster's part: the one placed in this orientation, or where the overlay has it now */
  const touchPartOf = (id: TouchPartId): TouchPart | null => {
    const { touch: t, touchTarget: target } = latest.current;
    if (!t || !target) return null;
    return t.parts[target.orientation]?.[id] ?? target.partOf(id);
  };
  /**
   * Upgrading a pre-split orientation to independent shifts: materialize only the side-matched legacy fallbacks
   * (`buttons` -> right-side shifts, `gearButtons` -> left-side tilt shiftDown) so nothing jumps across sides.
   */
  const materializeLegacyShifts = (parts: TouchParts, target: TouchEditTarget, here: TouchLayoutParts) => {
    if (parts.split?.[target.orientation]) return;
    if (here.buttons && !here.shiftUp) {
      here.shiftUp = target.clamp("shiftUp", here.buttons);
    }
    if (!here.shiftDown) {
      const src = target.tilt ? here.gearButtons : here.buttons;
      if (src) here.shiftDown = target.clamp("shiftDown", src);
    }
  };
  /**
   * Kept inside the screen by the overlay's own rule, so what is saved is what is drawn. `show`: a driving button
   * shown again in the same change (Reset puts a hidden one back as well as where it was)
   */
  const setTouchPart = (id: TouchPartId, next: TouchPart | null, show?: TouchButtonId) => {
    const { touch: t, touchTarget: target } = latest.current;
    if (!t || !target) return;
    const here = { ...t.parts[target.orientation] };
    const editingButtonCluster = id === "buttons" || id === "gearButtons" || id === "shiftUp" || id === "shiftDown";
    const keepLegacyShifts = !t.parts.split?.[target.orientation] && !editingButtonCluster && Boolean(here.buttons || here.gearButtons);
    if (!keepLegacyShifts) materializeLegacyShifts(t.parts, target, here);
    if (next) here[id] = target.clamp(id, next);
    else delete here[id];
    const placed = withTouchLayoutParts(t.parts, target.orientation, here, { keepLegacyShifts });
    t.onChange(show ? withTouchButtonHidden(placed, target.orientation, show, false) : placed);
  };
  const partNow = (target: Target): HudPart | TouchPart | null => (target.kind === "hud" ? hudPartOf(target.id) : touchPartOf(target.id));
  const setScale = (target: Target, part: HudPart | TouchPart, scale: number) => {
    if (target.kind === "hud") setHudPart(target.id, { ...(part as HudPart), scale: clamp(scale, HUD_PART_SCALE_MIN, HUD_PART_SCALE_MAX) });
    else setTouchPart(target.id, { ...part, scale: clamp(scale, TOUCH_PART_SCALE_MIN, TOUCH_PART_SCALE_MAX) });
  };

  // Follow the panels every frame: they move under a drag, and fold, grow and come and go with the race
  useEffect(() => {
    let raf = 0;
    let last: Partial<Record<HudPartId, Box>> = {};
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const root = hudRootRef.current;
      if (!root) return;
      const next = measure(root);
      if (sameBoxes(last, next)) return;
      last = next;
      setBoxes(next);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [hudRootRef]);

  // The menus keep still while the editor is up; Esc and a controller's B or Start finish
  useEffect(() => {
    const resume = suspendMenuNav();
    const finish = padPressTracker([1, 9]);
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!e.repeat) latest.current.onDone();
    };
    window.addEventListener("keydown", onKey, { capture: true });
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      if (finish(connectedPads().filter((p) => p.mapping === "standard"))) latest.current.onDone();
    };
    raf = requestAnimationFrame(tick);
    return () => {
      resume();
      window.removeEventListener("keydown", onKey, { capture: true });
      cancelAnimationFrame(raf);
    };
  }, []);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      if (d.pinch) {
        if (e.pointerId === d.pointerId) {
          d.x = e.clientX;
          d.y = e.clientY;
        } else if (e.pointerId === d.pinch.pointerId) {
          d.pinch.x = e.clientX;
          d.pinch.y = e.clientY;
        } else return;
        const dist = Math.hypot(d.pinch.x - d.x, d.pinch.y - d.y);
        setScale(d.target, d.part, d.pinch.scale * (dist / Math.max(1, d.pinch.dist)));
        return;
      }
      if (e.pointerId !== d.pointerId) return;
      d.x = e.clientX;
      d.y = e.clientY;
      const dx = e.clientX - d.startX;
      const dy = e.clientY - d.startY;
      // A tap picks a frame and moves nothing: a drag starts once the finger has gone further than a tap's wobble
      if (!d.moved) {
        if (Math.hypot(dx, dy) < TAP_SLOP) return;
        d.moved = true;
        setActive(keyOf(d.target));
        if (d.tap) setSelected(d.target);
      }
      if (d.target.kind === "hud") {
        const part = d.part as HudPart;
        // The window, or the centre screen of three (the panels' boxes are in window pixels)
        const vw = uiViewportWidth();
        const left = d.box.left - (uiFrame()?.x ?? 0);
        const vh = window.innerHeight;
        if (d.mode === "move") {
          // The whole panel stays on screen
          const mx = clamp(dx, -left, vw - left - d.box.width);
          const my = clamp(dy, -d.box.top, vh - d.box.top - d.box.height);
          setHudPart(d.target.id, {
            ...part,
            x: clamp(part.x + (mx / vw) * 100, -HUD_PART_OFFSET_MAX, HUD_PART_OFFSET_MAX),
            y: clamp(part.y + (my / vh) * 100, -HUD_PART_OFFSET_MAX, HUD_PART_OFFSET_MAX),
          });
          return;
        }
        // Out along the handle's diagonal is bigger: the handle stays about under the pointer
        const h = HANDLE[d.target.id];
        setScale(d.target, part, part.scale * (1 + (h.x * dx + h.y * dy) / Math.max(1, d.box.width + d.box.height)));
        return;
      }
      const target = latest.current.touchTarget;
      if (!target) return;
      if (d.mode === "move") {
        // Shares of the safe frame; the overlay keeps the cluster inside it
        const f = target.frame;
        const W = Math.max(1, f.width - f.safe.left - f.safe.right);
        const H = Math.max(1, f.height - f.safe.top - f.safe.bottom);
        setTouchPart(d.target.id, { ...d.part, x: d.part.x + (dx / W) * 100, y: d.part.y + (dy / H) * 100 });
        return;
      }
      // Out from the handle as it is drawn (by the cluster's screen half, `touchSideNow`), not from the corner the part
      // grows from: they differ for a cluster moved across the middle, and for a slider's Shift down, measured from its
      // old spot over the pedals (#396)
      const h = touchHandle(d.box.left + d.box.width / 2 < window.innerWidth / 2 ? "left" : "right");
      setScale(d.target, d.part, d.part.scale * (1 + (h.x * dx + h.y * dy) / Math.max(1, d.box.width + d.box.height)));
    };
    const onUp = (e: PointerEvent) => {
      const d = drag.current;
      if (!d || (e.pointerId !== d.pointerId && e.pointerId !== d.pinch?.pointerId)) return;
      // Either finger off ends the gesture: the other one starts a new drag when it moves again
      drag.current = null;
      setActive(null);
      // A tap on one of the row's buttons, with the row already picked, picks that button
      if (!d.moved && !d.pinch && d.tap) setSelected(d.tap);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    // setHudPart / setTouchPart read everything through `latest`
  }, []);

  const tBoxes = touchBoxes(touchTarget);
  const rowOf = touchTarget?.rowOf ?? {};
  // A driving button still in its row is no frame of its own: the row's frame holds it until it is picked
  const inRow = (id: TouchPartId) => rowOf[id] !== undefined;
  const rows = new Set(Object.values(rowOf));
  const boxOf = (t: Target): Box | undefined => (t.kind === "hud" ? boxes[t.id] : tBoxes[t.id]);

  const startDrag = (e: React.PointerEvent, target: Target, mode: Drag["mode"], tap?: Target | null) => {
    const d = drag.current;
    e.preventDefault();
    e.stopPropagation();
    // A second finger while a frame is held: pinch to resize that frame (a button is too small for two fingers)
    if (d) {
      if (!d.pinch && e.pointerId !== d.pointerId) {
        const part = partNow(d.target);
        if (!part) return;
        d.part = part;
        d.moved = true;
        d.pinch = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, dist: Math.hypot(e.clientX - d.x, e.clientY - d.y), scale: part.scale };
        setActive(keyOf(d.target));
        setSelected(d.target);
      }
      return;
    }
    const box = boxOf(target);
    const part = partNow(target);
    if (!box || !part) return;
    drag.current = {
      pointerId: e.pointerId,
      target,
      mode,
      startX: e.clientX,
      startY: e.clientY,
      x: e.clientX,
      y: e.clientY,
      part,
      box,
      pinch: null,
      // The resize handle works from the first pixel; a press on a frame waits to tell a tap from a drag
      moved: mode === "scale",
      tap: tap ?? null,
    };
    if (mode === "scale") setActive(keyOf(target));
    if (!tap) setSelected(target);
  };

  /** A press in the driving buttons' row: once the row (or one of its buttons) is picked, a tap on a button picks it */
  const startRowDrag = (e: React.PointerEvent, row: Target) => {
    const sel = selected;
    const rowPicked = sel !== null && sel.kind === "touch" && (keyOf(sel) === keyOf(row) || (row.kind === "touch" && rowOf[sel.id] === row.id));
    const child = rowPicked
      ? (Object.keys(rowOf) as TouchPartId[]).find((id) => rowOf[id] === row.id && tBoxes[id] && inside(tBoxes[id]!, e.clientX, e.clientY))
      : undefined;
    if (child && sel && keyOf(sel) === keyOf({ kind: "touch", id: child })) {
      startDrag(e, sel, "move");
      return;
    }
    startDrag(e, row, "move", child ? { kind: "touch", id: child } : null);
  };

  const onWheel = (e: React.WheelEvent, target: Target) => {
    // A mouse notch is about 100; a trackpad sends many small ones
    const step = clamp(-e.deltaY / 1000, -0.1, 0.1);
    if (step === 0) return;
    const p = partNow(target);
    if (p) setScale(target, p, p.scale * (1 + step));
  };

  const touchParts = touchTarget ? touch?.parts[touchTarget.orientation] : undefined;
  // The driving buttons hidden in this orientation: drawn faint by the overlay, framed as a hidden panel is
  const touchHidden = touchTarget ? touchHiddenButtons(touch?.parts, touchTarget.orientation) : new Set<TouchButtonId>();
  const touchPartHidden = (id: TouchPartId) => {
    const hideId = touchHideIdOf(id);
    return hideId !== null && touchHidden.has(hideId);
  };
  const moved = Object.keys(parts).length > 0 || Boolean(touchTarget && touchPartsMoved(touch?.parts, touchTarget.orientation));
  const resetAll = () => {
    onChange({});
    if (touch && touchTarget) {
      const o = touchTarget.orientation;
      touch.onChange(withTouchHidden(withTouchLayoutParts(touch.parts, o, {}), o, []));
    }
  };

  /**
   * Every touch cluster mirrored across the screen, in one change: the steering under the right thumb and the pedals
   * under the left, for a left-handed player (as mobile racers' mirrored layouts). Each lands where its mirror image
   * is, kept inside the screen by the overlay's rule; pressed again, they go back. A driving button still in its row
   * goes with the row.
   */
  const swapSides = () => {
    const { touch: t, touchTarget: target } = latest.current;
    if (!t || !target) return;
    const f = target.frame;
    const W = Math.max(1, f.width - f.safe.left - f.safe.right);
    const here = { ...t.parts[target.orientation] };
    materializeLegacyShifts(t.parts, target, here);
    for (const id of TOUCH_PART_IDS) {
      if (target.rowOf[id] !== undefined) continue;
      const b = target.boxes[id];
      const part = touchPartOf(id);
      if (!b || !part) continue;
      const x = b.x - f.safe.left;
      const dx = W - x - b.w - x;
      here[id] = target.clamp(id, { ...part, x: part.x + (dx / W) * 100 });
    }
    t.onChange(withTouchLayoutParts(t.parts, target.orientation, here));
  };

  // The touch frames: each cluster, the driving buttons' row while it holds any, and each button moved on its own
  const touchIds = TOUCH_PART_IDS.filter((id) => !inRow(id) && tBoxes[id]);
  // Touch clusters on top of each other: a thumb would press both, so their frames say so
  const crowded = new Set(touchIds.filter((a) => touchIds.some((b) => b !== a && overlapArea(tBoxes[a]!, tBoxes[b]!) > 0)));

  // The bar keeps off every frame and the picked frame's handle
  const coarse = isCoarse();
  const [viewport, setViewport] = useState(() => ({
    vw: typeof window === "undefined" ? 0 : window.innerWidth,
    vh: typeof window === "undefined" ? 0 : window.innerHeight,
  }));
  useEffect(() => {
    const sync = () => {
      const nextVw = window.innerWidth;
      const nextVh = window.innerHeight;
      setViewport((p) => (p.vw === nextVw && p.vh === nextVh ? p : { vw: nextVw, vh: nextVh }));
    };
    let rafId = 0;
    const onOrient = () => {
      sync();
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        sync();
      });
    };
    window.addEventListener("resize", sync);
    window.addEventListener("orientationchange", onOrient);
    document.addEventListener("fullscreenchange", onOrient);
    window.visualViewport?.addEventListener("resize", sync);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener("resize", sync);
      window.removeEventListener("orientationchange", onOrient);
      document.removeEventListener("fullscreenchange", onOrient);
      window.visualViewport?.removeEventListener("resize", sync);
    };
  }, []);
  const { vw, vh } = viewport;
  // Use the cluster's current screen half for its resize handle so swapped clusters never clip handles off-edge
  const touchSideNow = (id: TouchPartId): "left" | "right" | undefined => {
    const b = tBoxes[id];
    if (b && vw > 0) return b.left + b.width / 2 < vw / 2 ? "left" : "right";
    return touchTarget?.sides[id];
  };
  const handleOf = (t: Target): Dir => (t.kind === "hud" ? HANDLE[t.id] : touchHandle(touchSideNow(t.id)));

  // A pick that is no longer on screen (a panel folded away, a car without that button) is let go
  const selectedBox = selected ? boxOf(selected) : undefined;
  const pick = selected && selectedBox ? selected : null;
  const pickKey = pick ? keyOf(pick) : null;

  const frameList: Box[] = [
    ...HUD_PART_IDS.flatMap((id) => (boxes[id] ? [boxes[id]!] : [])),
    ...touchIds.map((id) => tBoxes[id]!),
  ];
  const barRef = useRef<HTMLDivElement | null>(null);
  const [barAt, setBarAt] = useState<{ x: number; y: number } | null>(null);
  // Dragged by the player (a crowded phone may leave it no free place): it stays where they put it
  const [barMoved, setBarMoved] = useState(false);
  const barDrag = useRef<{ pointerId: number; startX: number; startY: number; at: { x: number; y: number } } | null>(null);
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = barDrag.current;
      const el = barRef.current;
      if (!d || e.pointerId !== d.pointerId || !el) return;
      const r = el.getBoundingClientRect();
      setBarAt({
        x: Math.round(clamp(d.at.x + e.clientX - d.startX, 0, Math.max(0, window.innerWidth - r.width))),
        y: Math.round(clamp(d.at.y + e.clientY - d.startY, 0, Math.max(0, window.innerHeight - r.height))),
      });
      setBarMoved(true);
    };
    const onUp = (e: PointerEvent) => {
      if (barDrag.current?.pointerId === e.pointerId) barDrag.current = null;
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, []);
  const startBarDrag = (e: React.PointerEvent) => {
    const el = barRef.current;
    if (!el || barDrag.current || (e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    const r = el.getBoundingClientRect();
    barDrag.current = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, at: { x: r.left, y: r.top } };
  };
  const pickHandle = pick && selectedBox ? handleBox(selectedBox, handleOf(pick), coarse) : null;
  const frameSig = [...frameList, ...(pickHandle ? [pickHandle] : [])].map((b) => `${b.left},${b.top},${b.width},${b.height}`).join(";");
  useLayoutEffect(() => {
    if (active || barMoved) return;
    const el = barRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    const reach = [
      ...frameList.map((b) => ({ box: { left: b.left - 4, top: b.top - 4, width: b.width + 8, height: b.height + 8 }, weight: 1 })),
      ...(pickHandle ? [{ box: pickHandle, weight: 4 }] : []),
    ];
    const next = barPlaceFor(reach, { width: r.width, height: r.height }, vw, vh);
    setBarAt((prev) => (prev && prev.x === next.x && prev.y === next.y ? prev : next));
    // frameSig stands for the frames' boxes and the picked handle
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frameSig, active, coarse, barMoved, vw, vh, pickKey]);

  /** What the bar says about a frame: its name, its size, whether it is moved or hidden */
  const describe = (t: Target) => {
    if (t.kind === "hud") {
      const part = parts[t.id];
      return { name: tx(`parts.${t.id}`), scale: (part ?? NO_HUD_PART).scale, changed: part !== undefined, hidden: hudPartHidden(part, t.id) };
    }
    const part = touchParts?.[t.id];
    const name = isTouchButtonId(t.id) ? tb(BUTTON_LABEL[t.id]) : tx(`touchParts.${t.id as Exclude<TouchPartId, TouchButtonId>}`);
    const hidden = touchPartHidden(t.id);
    return { name, scale: part?.scale ?? touchPartOf(t.id)?.scale ?? 1, changed: part !== undefined || hidden, hidden };
  };
  /** Whether the bar offers Hide: every HUD panel, and of the touch controls only the driving buttons (touch-parts.ts) */
  const canHide = (t: Target) => t.kind === "hud" || touchHideIdOf(t.id) !== null;
  const resetPart = (t: Target) => {
    if (t.kind === "hud") setHudPart(t.id, NO_HUD_PART);
    else setTouchPart(t.id, null, touchHideIdOf(t.id) ?? undefined);
  };
  const toggleHidden = (t: Target) => {
    if (t.kind === "hud") {
      const part = hudPartOf(t.id);
      setHudPart(t.id, { ...part, hidden: !hudPartHidden(parts[t.id], t.id) });
      return;
    }
    // Hiding leaves the placements alone: a button in its row stays in it, and one placed on its own keeps its spot
    const { touch: tc, touchTarget: target } = latest.current;
    const hideId = touchHideIdOf(t.id);
    if (!tc || !target || !hideId) return;
    tc.onChange(withTouchButtonHidden(tc.parts, target.orientation, hideId, !touchHiddenButtons(tc.parts, target.orientation).has(hideId)));
  };

  /** One frame: an outline on the panel or control; picked, its resize handle too */
  const frame = (target: Target, box: Box, o: { changed: boolean; hidden?: boolean; caution?: boolean; row?: boolean }) => {
    const key = keyOf(target);
    const live = active === key;
    const picked = pickKey === key;
    const h = handleOf(target);
    // 32 px drawn, 44 px to a finger
    const coarseHit = "pointer-coarse:before:absolute pointer-coarse:before:-inset-1.5 pointer-coarse:before:content-['']";
    const d = describe(target);
    return (
      <div
        key={key}
        data-edit-frame={key}
        onPointerDown={(e) => (o.row ? startRowDrag(e, target) : startDrag(e, target, "move"))}
        onWheel={(e) => onWheel(e, target)}
        style={{ left: box.left - 4, top: box.top - 4, width: box.width + 8, height: box.height + 8 }}
        className={`fixed cursor-move rounded-lc-row border-2 transition-colors duration-150 ${
          live
            ? "border-lc-volt bg-lc-volt/15"
            : picked
              ? "border-lc-volt bg-lc-volt/10"
              : o.hidden
                ? "border-dashed border-lc-caution/75 bg-lc-void/40 hover:border-lc-volt"
                : o.caution
                  ? "border-lc-caution bg-lc-caution/10 hover:border-lc-volt"
                  : o.changed
                    ? "border-lc-cyan/80 bg-lc-cyan/10 hover:border-lc-volt hover:bg-lc-volt/10"
                    : "border-lc-chalk/40 bg-lc-void/10 hover:border-lc-volt hover:bg-lc-volt/10"
        }`}
      >
        {/* While it moves or grows the bar steps aside: its size shows here instead */}
        {live ? (
          <span
            className={`pointer-events-none absolute start-0 flex h-6 items-center gap-1.5 whitespace-nowrap rounded-lc-nub bg-lc-void/90 px-2 text-[12px] font-semibold text-lc-chalk ${
              box.top < 40 ? "top-full mt-1" : "bottom-full mb-1"
            }`}
          >
            {d.name}
            <span className="lc-data text-lc-fog">{Math.round(d.scale * 100)}%</span>
          </span>
        ) : null}
        {picked ? (
          <div
            title={tx("resize")}
            onPointerDown={(e) => startDrag(e, target, "scale")}
            className={`absolute flex size-5 items-center justify-center rounded-lc-nub border border-lc-void bg-lc-volt text-lc-void pointer-coarse:size-8 ${coarseHit} ${
              h.x > 0 ? "-end-6 pointer-coarse:-end-9" : "-start-6 pointer-coarse:-start-9"
            } ${h.y > 0 ? "-bottom-0.5" : "-top-0.5"} ${h.x === h.y ? "cursor-nwse-resize" : "cursor-nesw-resize"}`}
          >
            {/* Grip lines in the corner it pulls */}
            <svg viewBox="0 0 10 10" className={`size-3 pointer-coarse:size-4 ${h.x < 0 ? "-scale-x-100" : ""} ${h.y < 0 ? "-scale-y-100" : ""}`} aria-hidden>
              <path d="M2 8 L8 2 M5 8 L8 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </div>
        ) : null}
      </div>
    );
  };

  // The row picked, or one of its buttons: each button in it gets a ring, to show it can be picked on its own
  const pickedRow = pick && pick.kind === "touch" ? (rows.has(pick.id) ? pick.id : rowOf[pick.id]) : undefined;
  const rowRings = pickedRow
    ? (Object.keys(rowOf) as TouchPartId[]).filter((id) => rowOf[id] === pickedRow && tBoxes[id] && !(pick && pick.kind === "touch" && pick.id === id))
    : [];
  const pickedInRow = pick && pick.kind === "touch" && inRow(pick.id) ? pick : null;
  const info = pick ? describe(pick) : null;
  const rowHint = pick !== null && pick.kind === "touch" && rows.has(pick.id);
  const coarseHit = "pointer-coarse:before:absolute pointer-coarse:before:-inset-1.5 pointer-coarse:before:content-['']";

  return (
    <div className="pointer-events-auto fixed inset-0 z-(--z-lc-menu) touch-none select-none">
      {/* Each frame sits on its panel in window pixels: the layer keeps left as left whatever the language. A press on
          no frame lets the picked one go. */}
      <div
        dir="ltr"
        className="absolute inset-0"
        onPointerDown={(e) => {
          if (e.target !== e.currentTarget) return;
          // A second finger beside the frame held: pinch it
          if (drag.current) startDrag(e, drag.current.target, "move");
          else setSelected(null);
        }}
      >
        {HUD_PART_IDS.map((id) => {
          const box = boxes[id];
          if (!box) return null;
          return frame({ kind: "hud", id }, box, { changed: parts[id] !== undefined, hidden: hudPartHidden(parts[id], id) });
        })}
        {touchIds
          .filter((id) => !isTouchButtonId(id))
          .map((id) =>
            frame({ kind: "touch", id }, tBoxes[id]!, {
              changed: touchParts?.[id] !== undefined,
              hidden: touchPartHidden(id),
              caution: crowded.has(id),
              row: rows.has(id),
            }),
          )}
        {rowRings.map((id) => {
          const b = tBoxes[id]!;
          return (
            <span
              key={`ring-${id}`}
              aria-hidden
              className={`pointer-events-none fixed rounded-full border border-dashed ${touchPartHidden(id) ? "border-lc-caution/75" : "border-lc-chalk/70"}`}
              style={{ left: b.left - 2, top: b.top - 2, width: b.width + 4, height: b.height + 4 }}
            />
          );
        })}
        {/* Driving buttons moved on their own, over the rest, and a picked button still in its row, over the row: one
            list, so the frame under the finger is the same element when its first move takes it out of the row */}
        {TOUCH_PART_IDS.filter(isTouchButtonId)
          .filter((id) => tBoxes[id] && (!inRow(id) || pickedInRow?.id === id))
          .map((id) => frame({ kind: "touch", id }, tBoxes[id]!, { changed: touchParts?.[id] !== undefined, hidden: touchPartHidden(id), caution: crowded.has(id) }))}
      </div>

      {/* The bar sits where no frame is (centred a third of the way down if it can, the middle of a short screen), and
          steps aside while a frame is dragged */}
      <div
        className={`pointer-events-none absolute transition-opacity duration-150 ${
          barAt === null ? "top-[34%] left-1/2 -translate-x-1/2 -translate-y-1/2 short:top-1/2" : ""
        } ${active ? "opacity-0" : ""}`}
        style={barAt === null ? undefined : { left: barAt.x, top: barAt.y }}
      >
      {/* The menus' big-screen zoom (the frames stay in window pixels) */}
      {/* The words keep a readable width: where a language's buttons leave them less, the buttons go under them; a short
          screen gets a narrower bar that fits between the panels and the touch controls */}
      <div
        ref={barRef}
        onPointerDown={startBarDrag}
        className={`lc-ui-zoom flex w-[min(560px,calc(100vw-32px))] cursor-move flex-col gap-3 rounded-lc-tile border border-lc-line bg-lc-void/90 p-4 shadow-lc-pop sm:flex-row sm:flex-wrap sm:items-center short:w-[min(480px,calc(100vw-32px))] short:gap-2 short:p-3 ${active ? "" : "pointer-events-auto"}`}
      >
        <div className="min-w-0 flex-1 basis-full">
          {/* The bar moves too: drag it by anything but its buttons. Picked, a frame's name, size, Hide and Reset. */}
          <div className="flex min-h-9 items-center gap-2 pointer-coarse:min-h-11">
            <h2 className="lc-title flex min-w-0 flex-1 items-center gap-2 text-[15px] text-lc-chalk">
              <Icon name="move" size="xs" className="shrink-0 text-lc-fog" />
              <span className="truncate">{info ? info.name : tx(touchTarget ? "titleTouch" : "title")}</span>
              {info ? <span className="lc-data shrink-0 text-[13px] text-lc-fog">{Math.round(info.scale * 100)}%</span> : null}
              {info?.hidden ? <span className="shrink-0 text-[13px] text-lc-caution">{tx("hidden")}</span> : null}
            </h2>
            {pick && canHide(pick) ? (
              <button
                type="button"
                title={tx(info?.hidden ? "showPart" : "hidePart", { part: info?.name ?? "" })}
                aria-label={tx(info?.hidden ? "showPart" : "hidePart", { part: info?.name ?? "" })}
                onClick={() => toggleHidden(pick)}
                className={`relative flex size-8 shrink-0 items-center justify-center rounded-lc-nub bg-lc-titanium/60 transition-colors ${coarseHit} ${
                  info?.hidden ? "text-lc-caution hover:text-lc-chalk" : "text-lc-fog hover:text-lc-volt"
                }`}
              >
                <Icon name={info?.hidden ? "show" : "hide"} size="xs" />
              </button>
            ) : null}
            {pick ? (
              <Button size="xs" variant="ghost" disabled={!info?.changed} onClick={() => resetPart(pick)}>
                {tx("resetPart")}
              </Button>
            ) : null}
          </div>
          <p className={`mt-1 text-[12px] leading-snug text-lc-fog ${rowHint ? "" : "short:hidden"}`}>
            {rowHint ? tx("rowHint") : tx(touchTarget ? "hintTouch" : "hint")}
          </p>
        </div>
        <div className="flex shrink-0 grow flex-wrap items-center justify-end gap-2">
          <span className="me-auto">
            <Button size="sm" variant="ghost" disabled={!moved} onClick={resetAll}>
              {tx("resetAll")}
            </Button>
          </span>
          {touchTarget ? (
            <Button size="sm" variant="ghost" icon={<Icon name="moveHorizontal" />} onClick={swapSides}>
              {tx("swapSides")}
            </Button>
          ) : null}
          <Button size="sm" variant="secondary" onClick={onCancel}>
            {tx("cancel")}
          </Button>
          <Button size="sm" variant="primary" onClick={onDone}>
            {tx("done")}
          </Button>
        </div>
      </div>
      </div>
    </div>
  );
}
