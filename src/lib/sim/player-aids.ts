/**
 * The player's traction control and ABS levels between drives, and the TC the Intermediate preset gives a car without
 * any of its own on a wet track. The player's car only: the AI keeps its own tables (`autopilotTcLevels`).
 *
 * - Saved levels: TC, TC2, the slip-angle TC and ABS as the player last set them (the MFD, the live tuner, the
 *   Garage, a shared setup) are kept per car and assist preset (`lc.garage.aids.<car>`), and come back on top of the
 *   preset's own the next time the car is made or put on that preset. Only the dials the player touched are kept, so
 *   the others stay the preset's. Choosing a preset in Settings resets the car to that preset's levels
 *   (`forgetAidLevels`).
 * - Wet TC: a car whose Intermediate TC is off (the classics and the road cars: no TC of their own) gets a TC
 *   level on the one scale (tc-levels.ts) on Intermediate once the track is wet, and off again once it has dried, until
 *   the player sets a TC level of their own for it. Pro keeps the real car's aids.
 *
 * No DOM beyond localStorage (guarded) and no three.js: the verify suite runs it as it is.
 */
import type { AssistPreset, LiveTunerPatch, LiveTunerState, VehicleModelId } from "@/types/f1";
import { TC_SCALE, tcLevelOnScale } from "./tc-levels";
import { ABS_SCALE, absLevelOnScale } from "./abs-levels";
import { clampAidsForPreset } from "./effective-assists";
import { FULL_WETS_MM, lowGripCall } from "./wet-tyres";

/** The aid dials the player sets and the preset puts on a car */
export const AID_DIALS = ["tcLevel", "tc2Level", "tcSlipAngleLevel", "absLevel"] as const;
export type AidDial = (typeof AID_DIALS)[number];
export type AidLevels = Partial<Record<AidDial, number>>;

/** What one car's file keeps: the TC and ABS scales its levels are on, and the levels per assist preset */
interface SavedAids {
  tcScale: number;
  absScale: number;
  presets: Partial<Record<AssistPreset, AidLevels>>;
}

const ASSIST_PRESETS: readonly AssistPreset[] = ["pro", "semi_pro", "assisted"];
const aidsKey = (vehicle: VehicleModelId) => `lc.garage.aids.${vehicle}`;

/** A dial's level in its range (TC2 never 0: its lowest is 1), or undefined for anything but a number */
function dialLevel(dial: AidDial, value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.max(dial === "tc2Level" ? 1 : 0, Math.min(12, Math.round(value)));
}

/**
 * A car's saved levels from storage, each preset's dials in range and its TC and ABS on these scales; null with none. A
 * file without `absScale` is on this ABS scale: the file came after it (both arrived on 4 Dec 2026)
 */
export function parseSavedAids(vehicle: VehicleModelId, raw: unknown): SavedAids | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const presets = r.presets && typeof r.presets === "object" && !Array.isArray(r.presets) ? (r.presets as Record<string, unknown>) : {};
  const out: SavedAids = { tcScale: TC_SCALE, absScale: ABS_SCALE, presets: {} };
  for (const preset of ASSIST_PRESETS) {
    const p = presets[preset];
    if (!p || typeof p !== "object" || Array.isArray(p)) continue;
    const levels: AidLevels = {};
    for (const dial of AID_DIALS) {
      const v = dialLevel(dial, (p as Record<string, unknown>)[dial]);
      if (v === undefined) continue;
      levels[dial] =
        dial === "tcLevel" ? tcLevelOnScale(vehicle, v, r.tcScale) : dial === "absLevel" ? absLevelOnScale(vehicle, v, r.absScale ?? ABS_SCALE) : v;
    }
    const clamped = clampAidsForPreset(vehicle, preset, levels);
    if (Object.keys(clamped).length > 0) out.presets[preset] = clamped;
  }
  return out;
}

function readSaved(vehicle: VehicleModelId): SavedAids | null {
  try {
    const raw = globalThis.localStorage?.getItem(aidsKey(vehicle));
    return raw ? parseSavedAids(vehicle, JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function writeSaved(vehicle: VehicleModelId, saved: SavedAids): void {
  try {
    const storage = globalThis.localStorage;
    if (!storage) return;
    if (Object.keys(saved.presets).length === 0) storage.removeItem(aidsKey(vehicle));
    else storage.setItem(aidsKey(vehicle), JSON.stringify(saved));
  } catch {
    // Storage blocked: the levels last for this drive
  }
}

/** The levels the player last set on `vehicle` on `preset`; null with none */
export function loadAidLevels(vehicle: VehicleModelId, preset: AssistPreset): AidLevels | null {
  return readSaved(vehicle)?.presets[preset] ?? null;
}

/** Keeps `levels` (only the dials given) on top of what was saved for `vehicle` on `preset` */
export function saveAidLevels(vehicle: VehicleModelId, preset: AssistPreset, levels: AidLevels): void {
  const saved = readSaved(vehicle) ?? { tcScale: TC_SCALE, absScale: ABS_SCALE, presets: {} };
  const next: AidLevels = { ...saved.presets[preset] };
  for (const dial of AID_DIALS) {
    const v = dialLevel(dial, levels[dial]);
    if (v !== undefined) next[dial] = v;
  }
  const clamped = clampAidsForPreset(vehicle, preset, next);
  writeSaved(vehicle, { tcScale: TC_SCALE, absScale: ABS_SCALE, presets: { ...saved.presets, [preset]: clamped } });
}

/** Drops what was saved for `vehicle` on `preset`: the car takes that preset's own levels (the player chose it) */
export function forgetAidLevels(vehicle: VehicleModelId, preset: AssistPreset): void {
  const saved = readSaved(vehicle);
  if (!saved?.presets[preset]) return;
  const presets = { ...saved.presets };
  delete presets[preset];
  writeSaved(vehicle, { tcScale: TC_SCALE, absScale: ABS_SCALE, presets });
}

/**
 * The player chose `chosen` (Settings, the pause menu) while on `current`: a change of preset puts that preset's own
 * levels on the car, now and the next time it is made, so what was saved for the car on it goes. Choosing the preset it
 * is already on changes nothing
 */
export function presetChosen(vehicle: VehicleModelId, current: AssistPreset, chosen: AssistPreset): void {
  if (chosen !== current) forgetAidLevels(vehicle, chosen);
}

/** The aid dials a tuner change set, as the car then has them (`state`, read back after the change) */
export function touchedAidLevels(patch: LiveTunerPatch, state: Pick<LiveTunerState, AidDial> | null | undefined): AidLevels | null {
  if (!state) return null;
  const out: AidLevels = {};
  for (const dial of AID_DIALS) if (patch[dial] !== undefined) out[dial] = state[dial];
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * The TC the Intermediate preset gives a car with none of its own on a wet track, on the one scale (tc-levels.ts): a
 * damp track's level once race control would call the track wet (`lowGripCall`: more than 0.2 mm on the line, until it
 * is back under damp), a rain level past the water full wets are for. Both hold until the water is clearly the other
 * side (the rain level drops back only under `WET_TC_RAIN_OFF_MM`), so a level does not flicker on a threshold
 */
export const WET_TC_DAMP = 6;
export const WET_TC_RAIN = 9;
export const WET_TC_RAIN_OFF_MM = 0.9;

/** The preset's wet TC for `lineWaterMm` on the racing line; `last` is the level it gave last (0: none) */
export function presetWetTc(lineWaterMm: number, last: number): number {
  if (!lowGripCall(lineWaterMm, last > 0)) return 0;
  const rain = last >= WET_TC_RAIN ? !(lineWaterMm < WET_TC_RAIN_OFF_MM) : lineWaterMm > FULL_WETS_MM;
  return rain ? WET_TC_RAIN : WET_TC_DAMP;
}

/** Cars the wet TC leaves alone though they have no TC of their own: a kart has none to switch on */
const NO_WET_TC: ReadonlySet<VehicleModelId> = new Set<VehicleModelId>(["ka100"]);

/** Whether the preset gives wet TC: Intermediate, on a car whose Intermediate TC is off (none of its own), not a kart */
export function presetGivesWetTc(preset: AssistPreset, presetTcLevel: number, vehicle?: VehicleModelId | null): boolean {
  return preset === "semi_pro" && presetTcLevel === 0 && !(vehicle && NO_WET_TC.has(vehicle));
}

/** The car as these levels need it: the player's own, or its worker stand-in */
export interface AidCar {
  assistPreset: AssistPreset;
  getLiveTunerState?(): LiveTunerState;
  setLiveTuner?(patch: LiveTunerPatch): void;
}

/** How often the wet TC looks at the water and the car (ms): the water changes over minutes */
const WET_CHECK_MS = 500;

/**
 * The player's car's aid levels through a drive: `onCar` / `onPreset` after the preset is put on the car, `onPlayer`
 * after every change the player makes, `tick` each frame for the wet TC
 */
export class PlayerAidLevels {
  private vehicle: VehicleModelId | null = null;
  private preset: AssistPreset = "semi_pro";
  /** The car's TC on its preset alone, before the player's levels */
  private presetTc = 0;
  /** The player has a TC level of their own for this car and preset: the wet TC leaves it alone */
  private ownTc = false;
  /** The wet TC level given last (0: none) */
  private wetTc = 0;
  private lastCheckMs = -Infinity;

  /** A new car, its preset's levels on (the preset was just assigned): the player's saved levels for it go on top */
  onCar(car: AidCar, vehicle: VehicleModelId): void {
    this.vehicle = vehicle;
    this.onPreset(car);
  }

  /** The car was put on a preset (assigned just now, which puts the preset's levels on): the saved ones go on top */
  onPreset(car: AidCar): void {
    this.preset = car.assistPreset;
    const state = car.getLiveTunerState?.();
    this.presetTc = state?.tcLevel ?? 0;
    this.wetTc = 0;
    this.lastCheckMs = -Infinity;
    const saved = this.vehicle ? loadAidLevels(this.vehicle, this.preset) : null;
    const clamped =
      saved && this.vehicle ? clampAidsForPreset(this.vehicle, this.preset, saved, { absAllowed: state?.absAllowed }) : saved;
    this.ownTc = clamped?.tcLevel !== undefined;
    if (clamped) car.setLiveTuner?.(clamped);
  }

  /** The player changed the car's dials (`patch`, already on the car): the aid levels they touched are kept */
  onPlayer(car: AidCar, patch: LiveTunerPatch): void {
    if (!this.vehicle) return;
    const levels = touchedAidLevels(patch, car.getLiveTunerState?.());
    if (!levels) return;
    saveAidLevels(this.vehicle, this.preset, levels);
    if (levels.tcLevel !== undefined) this.ownTc = true;
  }

  /** Each frame: on Intermediate, a car with no TC of its own gets the preset's wet TC while the track is wet */
  tick(car: AidCar, lineWaterMm: number, nowMs: number): void {
    if (this.ownTc || !presetGivesWetTc(this.preset, this.presetTc, this.vehicle)) return;
    if (nowMs - this.lastCheckMs < WET_CHECK_MS) return;
    this.lastCheckMs = nowMs;
    this.wetTc = presetWetTc(lineWaterMm, this.wetTc);
    // Read back each time: a time trial's fresh start puts the preset's dry levels on again
    const tc = car.getLiveTunerState?.()?.tcLevel;
    if (tc !== undefined && tc !== this.wetTc) car.setLiveTuner?.({ tcLevel: this.wetTc });
  }
}
