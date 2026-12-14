/**
 * Where the player has moved and resized the touch controls in the layout editor (Settings > Display > HUD > Edit
 * layout, or Controls > Touch > Move and resize), kept per screen orientation: a phone on its side and stood up has
 * room in different places, so moving the pedals in landscape leaves portrait alone.
 *
 * A part is one cluster the editor frames: the steering, the pedals (or, with tilt steering, the brake and the
 * throttle), the shift buttons and the row of round driving buttons over them, or one of those buttons on its own. It is placed from its bottom corner on its side of the screen
 * (bottom left for the left thumb's controls, bottom right for the right's): `x` and `y` move that corner from where
 * the controls sit at 100 %, at the edges and at the bottom (% of the safe frame: x right, y down), and `scale` is its
 * size against 100 %. A placed cluster no longer follows Size, Distance from edge and Height, which still move the
 * ones left where the game puts them (touch-layout.ts `placeTouchParts`).
 *
 * Saved with the touch settings, on this device only (save-model.ts).
 */

/**
 * The right thumb's round driving buttons, each of which the editor can also move on its own: active aero, Boost,
 * Overtake, an automatic gearbox's reverse / drive (with tilt steering that one is the left thumb's `gearButtons`) and
 * the headlamp. One left in its row goes with the row (`buttons`); one placed on its own leaves it, and the rest close up.
 */
export const TOUCH_BUTTON_IDS = ["aero", "boost", "overtake", "reverse", "headlights"] as const;
export type TouchButtonId = (typeof TOUCH_BUTTON_IDS)[number];
export const isTouchButtonId = (v: unknown): v is TouchButtonId => typeof v === "string" && (TOUCH_BUTTON_IDS as readonly string[]).includes(v);

/** The clusters the editor moves: the left thumb's and the right's, for sliders, buttons, wheel and tilt steering */
export const TOUCH_PART_IDS = ["steer", "pedals", "buttons", "brake", "throttle", "gearButtons", "shiftUp", "shiftDown", ...TOUCH_BUTTON_IDS] as const;
export type TouchPartId = (typeof TOUCH_PART_IDS)[number];
export const isTouchPartId = (v: unknown): v is TouchPartId => typeof v === "string" && (TOUCH_PART_IDS as readonly string[]).includes(v);

export interface TouchPart {
  x: number;
  y: number;
  scale: number;
}

export type TouchLayoutParts = Partial<Record<TouchPartId, TouchPart>>;

export const TOUCH_ORIENTATIONS = ["landscape", "portrait"] as const;
export type TouchOrientation = (typeof TOUCH_ORIENTATIONS)[number];
const isOrientation = (v: string): v is TouchOrientation => (TOUCH_ORIENTATIONS as readonly string[]).includes(v);

export interface TouchParts {
  landscape?: TouchLayoutParts;
  portrait?: TouchLayoutParts;
  /** Orientations saved after shiftUp/shiftDown became independent parts; absent for pre-split orientations */
  split?: Partial<Record<TouchOrientation, true>>;
  /**
   * The driving buttons the player hid in the layout editor, per orientation (#414): not drawn, and the rest of their
   * row closes up as for a button that is not up. Their actions still work from the keyboard, a controller or a wheel.
   * Kept apart from the placements: a button's part means it was moved out of its row, which hiding does not.
   */
  hidden?: Partial<Record<TouchOrientation, TouchButtonId[]>>;
}

/**
 * The driving button a part hides, or null for a part the car cannot drive without: only the round driving buttons can
 * be hidden, never the steering, the pedals (or the brake and throttle) or the shift buttons. With tilt steering an
 * automatic gearbox's reverse / drive is the left thumb's row (`gearButtons`), which holds nothing else.
 */
export const touchHideIdOf = (id: TouchPartId): TouchButtonId | null => (isTouchButtonId(id) ? id : id === "gearButtons" ? "reverse" : null);

/** One orientation's hidden driving buttons, in TOUCH_BUTTON_IDS order; anything else is dropped */
export function cleanTouchHidden(raw: unknown): TouchButtonId[] {
  if (!Array.isArray(raw)) return [];
  return TOUCH_BUTTON_IDS.filter((id) => raw.includes(id));
}

/** The driving buttons hidden in this orientation */
export const touchHiddenButtons = (parts: TouchParts | undefined, orientation: TouchOrientation): ReadonlySet<TouchButtonId> =>
  new Set(parts?.hidden?.[orientation] ?? []);

/** `parts` with one driving button hidden or shown again in one orientation; the placements are left as they are */
export function withTouchButtonHidden(parts: TouchParts | undefined, orientation: TouchOrientation, id: TouchButtonId, hidden: boolean): TouchParts {
  const now = new Set(parts?.hidden?.[orientation] ?? []);
  if (hidden) now.add(id);
  else now.delete(id);
  return withTouchHidden(parts, orientation, [...now]);
}

/** `parts` with one orientation's hidden driving buttons replaced (empty: every one shows again) */
export function withTouchHidden(parts: TouchParts | undefined, orientation: TouchOrientation, ids: readonly TouchButtonId[]): TouchParts {
  const kept = cleanTouchHidden(ids);
  const out: TouchParts = { ...parts };
  const hidden: Partial<Record<TouchOrientation, TouchButtonId[]>> = { ...parts?.hidden };
  if (kept.length) hidden[orientation] = kept;
  else delete hidden[orientation];
  if (Object.keys(hidden).length) out.hidden = hidden;
  else delete out.hidden;
  return out;
}

/** The orientation a window of this size keeps its parts under */
export const touchOrientation = (width: number, height: number): TouchOrientation => (height > width ? "portrait" : "landscape");

/** As far as a part's corner can move from its spot: the whole frame either way (%) */
export const TOUCH_PART_OFFSET_MAX = 100;
/** A part's size against 100 %: as small as half (the round buttons stop at 44 px), as big as twice */
export const TOUCH_PART_SCALE_MIN = 0.5;
export const TOUCH_PART_SCALE_MAX = 2;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
/** Hundredths of a percent (a tenth of a pixel on a 4K screen) and thousandths of the scale: no float noise in the save */
const round2 = (v: number) => Math.round(v * 100) / 100;
const round3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * A part clamped to its limits, or null for anything malformed. A part at 0, 0 and 100 % is kept: it holds the
 * cluster at its 100 % spot whatever the Size setting says, which is not the same as no part.
 */
export function cleanTouchPart(p: unknown): TouchPart | null {
  if (!p || typeof p !== "object") return null;
  const r = p as Record<string, unknown>;
  const ok = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
  if (!ok(r.x) || !ok(r.y) || !ok(r.scale)) return null;
  return {
    x: round2(clamp(r.x, -TOUCH_PART_OFFSET_MAX, TOUCH_PART_OFFSET_MAX)),
    y: round2(clamp(r.y, -TOUCH_PART_OFFSET_MAX, TOUCH_PART_OFFSET_MAX)),
    scale: round3(clamp(r.scale, TOUCH_PART_SCALE_MIN, TOUCH_PART_SCALE_MAX)),
  };
}

/** One orientation's parts, clamped; anything malformed or unknown is dropped */
export function cleanTouchLayoutParts(raw: unknown): TouchLayoutParts {
  const out: TouchLayoutParts = {};
  if (!raw || typeof raw !== "object") return out;
  for (const id of TOUCH_PART_IDS) {
    const p = cleanTouchPart((raw as Record<string, unknown>)[id]);
    if (p) out[id] = p;
  }
  return out;
}

/** A save's parts for both orientations; an empty orientation is dropped */
export function parseTouchParts(raw: unknown): TouchParts {
  const out: TouchParts = {};
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Record<string, unknown>;
  for (const [key, parts] of Object.entries(r)) {
    if (!isOrientation(key)) continue;
    const kept = cleanTouchLayoutParts(parts);
    if (Object.keys(kept).length) out[key] = kept;
  }
  if (r.split && typeof r.split === "object") {
    const split: Partial<Record<TouchOrientation, true>> = {};
    for (const o of TOUCH_ORIENTATIONS) {
      if (out[o] && (r.split as Record<string, unknown>)[o] === true) split[o] = true;
    }
    if (Object.keys(split).length) out.split = split;
  }
  if (r.hidden && typeof r.hidden === "object") {
    const hidden: Partial<Record<TouchOrientation, TouchButtonId[]>> = {};
    for (const o of TOUCH_ORIENTATIONS) {
      const ids = cleanTouchHidden((r.hidden as Record<string, unknown>)[o]);
      if (ids.length) hidden[o] = ids;
    }
    if (Object.keys(hidden).length) out.hidden = hidden;
  }
  return out;
}

/** `parts` with one orientation's replaced (empty: that orientation back to where the game puts everything) */
export function withTouchLayoutParts(
  parts: TouchParts | undefined,
  orientation: TouchOrientation,
  next: TouchLayoutParts,
  options?: { keepLegacyShifts?: boolean },
): TouchParts {
  const kept = cleanTouchLayoutParts(next);
  const out: TouchParts = { ...parts };
  const split: Partial<Record<TouchOrientation, true>> = { ...parts?.split };
  if (Object.keys(kept).length) {
    out[orientation] = kept;
    if (!options?.keepLegacyShifts) split[orientation] = true;
  } else {
    delete out[orientation];
    delete split[orientation];
  }
  if (Object.keys(split).length) out.split = split;
  else delete out.split;
  return out;
}

/** Any cluster placed or driving button hidden in the editor, in this orientation or (without one) in either */
export const touchPartsMoved = (parts: TouchParts | undefined, orientation?: TouchOrientation): boolean => {
  const changed = (o: TouchOrientation) => Object.keys(parts?.[o] ?? {}).length > 0 || (parts?.hidden?.[o]?.length ?? 0) > 0;
  return orientation ? changed(orientation) : TOUCH_ORIENTATIONS.some(changed);
};
