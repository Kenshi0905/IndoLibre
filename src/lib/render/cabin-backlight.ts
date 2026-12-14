import * as THREE from "three";

/**
 * How brightly a cockpit's screens, dials and switch lamps are lit: full by day, dimmed at night, as a car dims its
 * instruments once its lamps are on.
 *
 * The screens glow at a fixed level (~1.6, the steering wheels' and dashes' canvases) while the exposure rises only
 * ~1.75x from midday to night (golden-hour-environment.ts EXPOSURE_KEYS) and the cabin round them goes near black: at
 * night a page lit for daylight read 3x over the tone mapping's white and over the bloom's 1.1 threshold, a white
 * slab with a halo (the user's report, 9 Dec 2026). Dimmed to `CABIN_BACKLIGHT_NIGHT`, a screen's white sits under the
 * bloom and reads as a lit page, not a lamp.
 *
 * The materials a screen draws with join here when they are made (`backlit`, `backlitColor`); the session sets the
 * level from the sun each frame (`setCabinBacklight`), which re-lights them only when it changes.
 */

/** The share of its daylight brightness a cabin's screens and lamps keep at night */
export const CABIN_BACKLIGHT_NIGHT = 0.4;
/** The sun's elevation (deg) under which the instruments are fully dimmed, and over which they are at full brightness */
const DIM_FROM_DEG = -6;
const FULL_FROM_DEG = 15;

/** The cabin's backlight for a sun `sunElevationDeg` above the horizon: `CABIN_BACKLIGHT_NIGHT` at night, 1 by day */
export function cabinBacklightFor(sunElevationDeg: number): number {
  if (!Number.isFinite(sunElevationDeg)) return 1;
  const t = THREE.MathUtils.clamp((sunElevationDeg - DIM_FROM_DEG) / (FULL_FROM_DEG - DIM_FROM_DEG), 0, 1);
  const day = t * t * (3 - 2 * t);
  return CABIN_BACKLIGHT_NIGHT + (1 - CABIN_BACKLIGHT_NIGHT) * day;
}

type Lit =
  | { kind: "emissive"; mat: THREE.MeshStandardMaterial; base: number }
  | { kind: "color"; mat: THREE.MeshBasicMaterial; base: THREE.Color };

const lit = new Set<Lit>();
let level = 1;

function apply(l: Lit): void {
  if (l.kind === "emissive") l.mat.emissiveIntensity = l.base * level;
  else l.mat.color.copy(l.base).multiplyScalar(level);
}

/** The cabin's backlight now, 0..1 (the share of its daylight brightness a screen shows) */
export function cabinBacklight(): number {
  return level;
}

/** Sets the cabin's backlight from the sun's elevation; re-lights the screens when it changed */
export function setCabinBacklight(sunElevationDeg: number): void {
  const next = cabinBacklightFor(sunElevationDeg);
  if (Math.abs(next - level) < 1e-3) return;
  level = next;
  for (const l of lit) apply(l);
}

/**
 * A screen whose emissive glows at `base` in daylight: its `emissiveIntensity` follows the backlight from now on.
 * Returns the call that lets it go (its owner's dispose)
 */
export function backlit(mat: THREE.MeshStandardMaterial, base: number): () => void {
  const l: Lit = { kind: "emissive", mat, base };
  lit.add(l);
  apply(l);
  return () => {
    lit.delete(l);
  };
}

/** An unlit glyph (a MeshBasicMaterial) whose colour is `base` in daylight: it follows the backlight from now on */
export function backlitColor(mat: THREE.MeshBasicMaterial, base: THREE.Color): () => void {
  const l: Lit = { kind: "color", mat, base: base.clone() };
  lit.add(l);
  apply(l);
  return () => {
    lit.delete(l);
  };
}
