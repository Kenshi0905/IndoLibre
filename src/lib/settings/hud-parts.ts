/**
 * Where the player has moved and resized the HUD's corner groups (Settings > Display > HUD > Edit layout), per
 * layout drawn: each layout fills its corners differently, so moving Classic's map leaves Broadcast's top right alone,
 * and the Phone HUD (which a phone or the touch pads draw in place of the chosen layout) keeps its own.
 * Offsets are in percent of the window (vw / vh), so a moved panel keeps its place across window sizes, a
 * fullscreen switch and a phone turned on its side. Saved with the settings; a part without one is where its
 * layout puts it.
 */
import { isHudPreset, type HudPreset } from "@/lib/settings/hud-layouts";

/** The HUD's corner groups: every layout anchors its panels to these (hud-style-parts.tsx `anchor`) */
export const HUD_PART_IDS = [
  "top-left",
  "top-center",
  "top-right",
  "center-right",
  "center-left",
  "center",
  "bottom-left",
  "bottom-center",
  "bottom-right",
] as const;

export type HudPartId = (typeof HUD_PART_IDS)[number];

export const isHudPartId = (v: unknown): v is HudPartId => typeof v === "string" && (HUD_PART_IDS as readonly string[]).includes(v);

/** The part a corner group's transform origin ("top left", "center") stands for */
export const hudPartOfOrigin = (origin: string): HudPartId | null => {
  const id = origin.trim().replace(/\s+/g, "-");
  return isHudPartId(id) ? id : null;
};

/**
 * Parts a layout draws only once the player shows them in the editor: none now. The Phone HUD's tyres (#288) were, until
 * the redrawn Phone HUD left them room clear of the touch controls (8 Dec 2026): a moved panel hidden again from then
 * is kept hidden once (`keepHiddenPhoneTyres`)
 */
export const HUD_PARTS_HIDDEN_BY_DEFAULT: readonly HudPartId[] = [];
export const hiddenByDefault = (id: HudPartId | null | undefined): boolean => Boolean(id && HUD_PARTS_HIDDEN_BY_DEFAULT.includes(id));

/**
 * One part's offset from where its layout puts it (% of the window: x right, y down) and its size (× the HUD size).
 * `hidden` is kept only where it differs from the part's default: true hides a part that shows, false shows one that
 * starts hidden.
 */
export interface HudPart {
  x: number;
  y: number;
  scale: number;
  hidden?: boolean;
}

/** Whether a part is hidden, its own choice or else its default */
export const hudPartHidden = (part: HudPart | undefined, id: HudPartId | null | undefined): boolean => part?.hidden ?? hiddenByDefault(id);

export type HudLayoutParts = Partial<Record<HudPartId, HudPart>>;

/** The Phone HUD's parts are kept under this key: it stands in for whichever layout is chosen */
export const PHONE_HUD_PARTS = "phone";
/** What a layout's parts are kept under: the layout chosen, or the Phone HUD where it is drawn instead */
export type HudPartsKey = HudPreset | typeof PHONE_HUD_PARTS;
export const hudPartsKey = (preset: HudPreset, phoneHud: boolean): HudPartsKey => (phoneHud ? PHONE_HUD_PARTS : preset);
const isPartsKey = (v: string): v is HudPartsKey => v === PHONE_HUD_PARTS || isHudPreset(v);

export type HudParts = Partial<Record<HudPartsKey, HudLayoutParts>>;

export const NO_HUD_PART: HudPart = { x: 0, y: 0, scale: 1 };
/** As far as a part can move: the whole window either way (%) */
export const HUD_PART_OFFSET_MAX = 100;
export const HUD_PART_SCALE_MIN = 0.5;
export const HUD_PART_SCALE_MAX = 2;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
/** Hundredths of a percent and of the scale: fine enough for a pixel on a 4K screen, no float noise in the save */
const round2 = (v: number) => Math.round(v * 100) / 100;

/** Whether a part is where its layout puts it; `id` says whether it starts hidden, so it is always given */
export const isDefaultHudPart = (p: HudPart, id: HudPartId): boolean =>
  p.x === 0 && p.y === 0 && p.scale === 1 && hudPartHidden(p, id) === hiddenByDefault(id);

/** A part clamped to its limits, or null where it is where its layout puts it (and shown or hidden as it comes) */
export function cleanHudPart(p: Partial<HudPart> | null | undefined, id: HudPartId): HudPart | null {
  if (!p || typeof p !== "object") return null;
  const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === "number" && Number.isFinite(v) ? round2(clamp(v, lo, hi)) : d);
  const hidden = typeof p.hidden === "boolean" && p.hidden !== hiddenByDefault(id) ? p.hidden : undefined;
  const out: HudPart = {
    x: num(p.x, -HUD_PART_OFFSET_MAX, HUD_PART_OFFSET_MAX, 0),
    y: num(p.y, -HUD_PART_OFFSET_MAX, HUD_PART_OFFSET_MAX, 0),
    scale: num(p.scale, HUD_PART_SCALE_MIN, HUD_PART_SCALE_MAX, 1),
    ...(hidden === undefined ? null : { hidden }),
  };
  return isDefaultHudPart(out, id) ? null : out;
}

/** One layout's parts, clamped; anything malformed or unmoved is dropped */
export function cleanHudLayoutParts(raw: unknown): HudLayoutParts {
  const out: HudLayoutParts = {};
  if (!raw || typeof raw !== "object") return out;
  for (const id of HUD_PART_IDS) {
    const p = cleanHudPart((raw as Record<string, unknown>)[id] as Partial<HudPart> | undefined, id);
    if (p) out[id] = p;
  }
  return out;
}

/** A save's parts for the layouts this game has (and the Phone HUD); anything malformed is dropped */
export function parseHudParts(raw: unknown): HudParts {
  const out: HudParts = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [layout, parts] of Object.entries(raw as Record<string, unknown>)) {
    if (!isPartsKey(layout)) continue;
    const kept = cleanHudLayoutParts(parts);
    if (Object.keys(kept).length) out[layout] = kept;
  }
  return out;
}

/** `parts` with one layout's parts replaced (empty: that layout back to how it comes) */
export function withLayoutParts(parts: HudParts, layout: HudPartsKey, next: HudLayoutParts): HudParts {
  const kept = cleanHudLayoutParts(next);
  const out: HudParts = { ...parts };
  if (Object.keys(kept).length) out[layout] = kept;
  else delete out[layout];
  return out;
}

/**
 * A save's HUD parts from when the Phone HUD's tyres started hidden: there hiding them was the default, so a tyres panel
 * the player moved and then hid again was kept with no `hidden`, and would show now that showing is the default. It is
 * marked hidden in `rawParts` (the save's `hud.parts`, as stored); a tyres panel never touched (no record) or shown
 * (`hidden: false`) is left as it is, and shows. Whether anything changed. Run once per device, on the save as loaded
 * (player-settings.ts PHONE_TYRES_SHOWN_V1_KEY): after that a hidden tyres panel is saved with `hidden: true`.
 */
export function keepHiddenPhoneTyres(rawParts: unknown): boolean {
  if (!rawParts || typeof rawParts !== "object") return false;
  const phone = (rawParts as Record<string, unknown>)[PHONE_HUD_PARTS];
  if (!phone || typeof phone !== "object") return false;
  const tyres = (phone as Record<string, unknown>)["center-left"];
  if (!tyres || typeof tyres !== "object" || typeof (tyres as Record<string, unknown>).hidden === "boolean") return false;
  (tyres as Record<string, unknown>).hidden = true;
  return true;
}

export const layoutMoved = (parts: HudParts | undefined, layout: HudPartsKey): boolean => Object.keys(parts?.[layout] ?? {}).length > 0;
