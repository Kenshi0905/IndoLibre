/**
 * Live-tuner Multi-Position Switch (MPS) presets: named partial `LiveTunerPatch` bundles that can be triggered mid-lap
 * from a steering wheel's rotary encoder (pulse mode), a button box, a keyboard hotkey, or the MFD tuner.
 *
 * Omitted fields in a preset leave the car's current dial untouched (for example, switching from Race to Quali changes
 * engine map, ERS mode, and diff locks without overwriting the player's track-specific brake bias unless saved).
 *
 * Pure, no DOM and no three.js.
 */

import type { LiveTunerPatch, LiveTunerState } from "@/types/f1";
import { ABS_SCALE } from "./abs-levels";
import { TC_SCALE } from "./tc-levels";

export interface LiveTunerPreset {
  id: string;
  /** Full preset name shown in toasts and on the steering-wheel LCD popup */
  name: string;
  /** Compact 3-4 character tag for the MFD preset strip */
  shortLabel: string;
  /** Partial live-tuner values applied when this preset is selected (omitted keys stay untouched) */
  patch: LiveTunerPatch;
  /**
   * The TC scale `patch.tcLevel` is on (`TC_SCALE`). A slot saved before every car's TC levels were put on one scale
   * loses its TC level (`sanitizeLiveTunerPresets`): the slots are not per car, so the old level cannot be converted
   */
  tcScale?: typeof TC_SCALE;
  /** The ABS scale `patch.absLevel` is on (`ABS_SCALE`); a slot saved before it loses its ABS level, as for TC */
  absScale?: typeof ABS_SCALE;
}

export const MPS_PRESET_COUNT = 4;

const VALID_ERS_MODES = new Set(["CHR", "LIC", "BAL", "RAC", "PSH"]);

export const DEFAULT_LIVE_TUNER_PRESETS: readonly LiveTunerPreset[] = [
  {
    id: "quali",
    name: "Quali",
    shortLabel: "QUAL",
    patch: {
      engineMap: 1,
      ersMode: "PSH",
      diffEntry: 3,
      diffMid: 6,
      diffExit: 7,
    },
  },
  {
    id: "race",
    name: "Race",
    shortLabel: "RACE",
    patch: {
      engineMap: 2,
      ersMode: "RAC",
      diffEntry: 4,
      diffMid: 5,
      diffExit: 5,
    },
  },
  {
    id: "outlap",
    name: "Out Lap",
    shortLabel: "OUT",
    patch: {
      engineMap: 3,
      ersMode: "CHR",
      diffEntry: 5,
      diffMid: 5,
      diffExit: 4,
    },
  },
  {
    id: "wet",
    name: "Wet / Save",
    shortLabel: "WET",
    patch: {
      engineMap: 5,
      ersMode: "BAL",
      diffEntry: 6,
      diffMid: 4,
      diffExit: 3,
      brakeMigrationPct: 1.0,
    },
  },
];

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const int = (v: unknown, lo: number, hi: number): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? Math.round(clamp(v, lo, hi)) : undefined;
const dec = (v: unknown, lo: number, hi: number): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? Math.round(clamp(v, lo, hi) * 10) / 10 : undefined;

/** Sanitizes a single partial `LiveTunerPatch`, dropping unknown or invalid entries */
export function sanitizeLiveTunerPatch(raw: unknown): LiveTunerPatch {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const r = raw as Record<string, unknown>;
  const out: LiveTunerPatch = {};
  const tcLevel = int(r.tcLevel, 0, 12);
  if (tcLevel !== undefined) out.tcLevel = tcLevel;
  const tc2Level = int(r.tc2Level, 1, 12);
  if (tc2Level !== undefined) out.tc2Level = tc2Level;
  const tcSlip = int(r.tcSlipAngleLevel, 0, 12);
  if (tcSlip !== undefined) out.tcSlipAngleLevel = tcSlip;
  const absLevel = int(r.absLevel, 0, 12);
  if (absLevel !== undefined) out.absLevel = absLevel;
  const brakeBiasPct = dec(r.brakeBiasPct, 45, 80);
  if (brakeBiasPct !== undefined) out.brakeBiasPct = brakeBiasPct;
  const brakeMigrationPct = dec(r.brakeMigrationPct, 0, 6);
  if (brakeMigrationPct !== undefined) out.brakeMigrationPct = brakeMigrationPct;
  const diffEntry = int(r.diffEntry, 1, 12);
  if (diffEntry !== undefined) out.diffEntry = diffEntry;
  const diffMid = int(r.diffMid, 1, 12);
  if (diffMid !== undefined) out.diffMid = diffMid;
  const diffExit = int(r.diffExit, 1, 12);
  if (diffExit !== undefined) out.diffExit = diffExit;
  const engineMap = int(r.engineMap, 1, 5);
  if (engineMap !== undefined) out.engineMap = engineMap;
  if (typeof r.ersMode === "string") {
    const code = r.ersMode.trim().toUpperCase();
    if (VALID_ERS_MODES.has(code)) out.ersMode = code;
  }
  const driveMode = int(r.driveMode, 0, 7);
  if (driveMode !== undefined) out.driveMode = driveMode;
  const motorDeployKw = int(r.motorDeployKw, 0, 1000);
  if (motorDeployKw !== undefined) out.motorDeployKw = motorDeployKw;
  const regenKw = int(r.regenKw, 0, 1000);
  if (regenKw !== undefined) out.regenKw = regenKw;
  return out;
}

/**
 * Validates saved preset slots, always returning exactly `MPS_PRESET_COUNT` entries, each on the TC and ABS scales. A
 * slot saved before one keeps everything but that level, which was a switch position on whichever car it was captured on
 */
export function sanitizeLiveTunerPresets(raw: unknown): LiveTunerPreset[] {
  const list = Array.isArray(raw) ? raw : [];
  return DEFAULT_LIVE_TUNER_PRESETS.map((def, i) => {
    const item = list[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ...def, patch: { ...def.patch }, tcScale: TC_SCALE, absScale: ABS_SCALE };
    }
    const r = item as Record<string, unknown>;
    const name = typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, 20) : def.name;
    const shortLabel =
      typeof r.shortLabel === "string" && r.shortLabel.trim()
        ? r.shortLabel.trim().toUpperCase().slice(0, 4)
        : def.shortLabel;
    const patch = sanitizeLiveTunerPatch(r.patch);
    if (r.tcScale !== TC_SCALE) delete patch.tcLevel;
    if (r.absScale !== ABS_SCALE) delete patch.absLevel;
    return {
      id: def.id,
      name,
      shortLabel,
      patch: Object.keys(patch).length > 0 ? patch : { ...def.patch },
      tcScale: TC_SCALE,
      absScale: ABS_SCALE,
    };
  });
}

/**
 * Resolves a preset's partial patch for the current car's capabilities: drops ERS on non-ERS cars, ABS where banned,
 * slip-angle TC and the differential dials where absent, and clamps driveMode to the car's available modes.
 */
export function resolveLiveTunerPresetPatch(
  preset: LiveTunerPreset,
  current: LiveTunerState | undefined
): LiveTunerPatch {
  const clean = sanitizeLiveTunerPatch(preset.patch);
  if (!current) return clean;
  const out: LiveTunerPatch = { ...clean };
  if (!current.hasErs) delete out.ersMode;
  if (!current.absAllowed) delete out.absLevel;
  if (!current.hasTcSlipAngle) delete out.tcSlipAngleLevel;
  if (!current.hasCockpitDiff) {
    delete out.diffEntry;
    delete out.diffMid;
    delete out.diffExit;
  }
  if (out.driveMode !== undefined) {
    const count = current.driveModes?.length ?? 0;
    if (count < 2) delete out.driveMode;
    else out.driveMode = clamp(out.driveMode, 0, count - 1);
  }
  if (current.motorDeployStepsKw.length === 0) delete out.motorDeployKw;
  if (current.regenStepsKw.length === 0) delete out.regenKw;
  return out;
}

/** Captures the car's current live-tuner dials into a preset slot so players can save custom rotary profiles */
export function captureLiveTunerPreset(current: LiveTunerState, base: LiveTunerPreset): LiveTunerPreset {
  const patch: LiveTunerPatch = {
    brakeBiasPct: Math.round(current.brakeBiasPct * 10) / 10,
    brakeMigrationPct: Math.round(current.brakeMigrationPct * 10) / 10,
    engineMap: current.engineMap,
    tcLevel: current.tcLevel,
    tc2Level: current.tc2Level,
  };
  if (current.hasCockpitDiff) Object.assign(patch, { diffEntry: current.diffEntry, diffMid: current.diffMid, diffExit: current.diffExit });
  if (current.hasErs && VALID_ERS_MODES.has(current.ersMode)) patch.ersMode = current.ersMode;
  if (current.absAllowed) patch.absLevel = current.absLevel;
  if (current.hasTcSlipAngle) patch.tcSlipAngleLevel = current.tcSlipAngleLevel;
  if (current.driveModes && current.driveModes.length > 1 && current.driveMode !== undefined) {
    patch.driveMode = current.driveMode;
  }
  return { ...base, patch, tcScale: TC_SCALE, absScale: ABS_SCALE };
}

/** Returns the index of the first preset whose applicable fields all match `current`, or -1 */
export function matchingLiveTunerPresetIndex(
  presets: readonly LiveTunerPreset[],
  current: LiveTunerState | undefined
): number {
  if (!current) return -1;
  for (let i = 0; i < presets.length; i++) {
    const p = resolveLiveTunerPresetPatch(presets[i], current);
    const keys = Object.keys(p) as (keyof LiveTunerPatch)[];
    if (keys.length === 0) continue;
    let matches = true;
    for (const k of keys) {
      const target = p[k];
      const now = current[k as keyof LiveTunerState];
      if (typeof target === "number" && typeof now === "number") {
        if (Math.abs(target - now) > 0.05) {
          matches = false;
          break;
        }
      } else if (target !== now) {
        matches = false;
        break;
      }
    }
    if (matches) return i;
  }
  return -1;
}
