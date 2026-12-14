/**
 * Effective driver-assist rules, preset dial clamping, and lap-tier classification.
 *
 * - On `pro`, a car keeps only the electronics the real car raced with (`factoryProAids`), matching `presetAidLevels`
 *   in `race-aids.ts`: GT3s and the MX-5 GT4 keep TC and ABS, LMDh / 496R / JS P4 / F1 2007 keep TC only, Liana / R33
 *   JGTC keep ABS only, and modern F1 / Zonda / classics / Scirocco / kart / Copa Montana / CAT04 lock both TC and ABS
 *   to 0.
 * - `clampAidsForPreset` enforces those limits on live tuner patches, saved player aids, and applied shared setups.
 * - `effectiveLapAssists` classifies every lap frame by the aids actually in force (including any dial override,
 *   keyboard pedal help, and touch auto-brake / auto-throttle) so recorded laps always land on the true board tier.
 *
 * Pure TypeScript (zero DOM, zero three.js): safe to import from Cloudflare Workers, lap validation, and verify scripts.
 */
import type { AssistPreset, VehicleModelId } from "@/types/f1";

/** A car's factory electronics on the `pro` preset */
export interface FactoryProAids {
  /** True when the car ships with factory traction control on Pro (so TC remains adjustable on Pro) */
  tc: boolean;
  /** True when the car ships with factory ABS on Pro (so ABS remains adjustable on Pro) */
  abs: boolean;
  /** Starting TC level on Pro (0 when the car has no factory TC) */
  tcLevel: number;
  /** Starting ABS level on Pro (0 when the car has no factory ABS) */
  absLevel: number;
}

/**
 * Each car's starting TC and ABS dials on `pro`, matching `CarSimProfile.assistDials.pro` / `F1_ASSIST_DIALS.pro`
 * (checked against `presetAidLevels(vehicle, "pro")` for every vehicle in `scripts/verify/verify-assist-enforcement.ts`).
 * Typed over `VehicleModelId` so adding a new vehicle fails to compile until its factory Pro aids are declared here.
 */
export const FACTORY_PRO_DIALS: Readonly<Record<VehicleModelId, { readonly tcLevel: number; readonly absLevel: number }>> = {
  lc26: { tcLevel: 0, absLevel: 0 },
  lc25: { tcLevel: 0, absLevel: 0 },
  "f12026-car": { tcLevel: 0, absLevel: 0 },
  "amg-gt3": { tcLevel: 3, absLevel: 3 },
  // The LC-GT3 races the GT3 platform's electronics, the AMG's profile
  "lc-gt3": { tcLevel: 3, absLevel: 3 },
  liana: { tcLevel: 0, absLevel: 10 },
  "mtr-496r": { tcLevel: 3, absLevel: 0 },
  "lc-lmdh": { tcLevel: 4, absLevel: 0 },
  "nissan-r33-jgtc": { tcLevel: 0, absLevel: 2 },
  "nissan-r32-jtcc": { tcLevel: 0, absLevel: 0 },
  "bmw-m1-procar": { tcLevel: 0, absLevel: 0 },
  "vw-scirocco-gtx": { tcLevel: 0, absLevel: 0 },
  "chaparral-2d": { tcLevel: 0, absLevel: 0 },
  "chaparral-2d-67": { tcLevel: 0, absLevel: 0 },
  "porsche-934-rsr": { tcLevel: 0, absLevel: 0 },
  "f1-2007": { tcLevel: 4, absLevel: 0 },
  "bmw-m6-gt3": { tcLevel: 3, absLevel: 3 },
  "zonda-c12r": { tcLevel: 0, absLevel: 0 },
  ka100: { tcLevel: 0, absLevel: 0 },
  "mx5-gt4": { tcLevel: 2, absLevel: 2 },
  "aston-vantage-gte": { tcLevel: 3, absLevel: 0 },
  "porsche-911-rsr": { tcLevel: 3, absLevel: 0 },
  // Traction control and no ABS [spec electronics.ini ABS PRESENT=0]
  "ferrari-488-gte": { tcLevel: 3, absLevel: 0 },
  "nissan-gtr-gt1": { tcLevel: 2, absLevel: 0 },
  "copa-montana": { tcLevel: 0, absLevel: 0 },
  "ligier-jsp4": { tcLevel: 2, absLevel: 0 },
  "audi-r8-hit": { tcLevel: 2, absLevel: 1 },
  "oreca-07": { tcLevel: 4, absLevel: 0 },
  "vanwall-680": { tcLevel: 3, absLevel: 0 },
  cat04: { tcLevel: 0, absLevel: 0 },
};

/** The factory TC and ABS availability and starting levels for `vehicle` under `pro` */
export function factoryProAids(vehicle: VehicleModelId): FactoryProAids {
  const dials = FACTORY_PRO_DIALS[vehicle];
  const tcLevel = dials ? Math.max(0, Math.round(dials.tcLevel)) : 0;
  const absLevel = dials ? Math.max(0, Math.round(dials.absLevel)) : 0;
  return {
    tc: tcLevel > 0,
    abs: absLevel > 0,
    tcLevel,
    absLevel,
  };
}

/**
 * Clamps `tcLevel` and `absLevel` in `patch` (when present) to what `preset` permits on `vehicle`:
 * - On `pro`, forces `tcLevel = 0` when the car has no factory TC, and `absLevel = 0` when it has no factory ABS.
 * - On `semi_pro` and `assisted`, preserves existing behavior (respecting `absAllowed === false && preset !== "assisted"`).
 * Only touches keys already present on `patch` and returns a shallow copy without mutating the input.
 */
export function clampAidsForPreset<T extends object>(
  vehicle: VehicleModelId,
  preset: AssistPreset,
  patch: T & { tcLevel?: number; absLevel?: number },
  opts?: { absAllowed?: boolean },
): T {
  const hasTc = patch.tcLevel !== undefined;
  const hasAbs = patch.absLevel !== undefined;
  if (!hasTc && !hasAbs) return { ...patch };

  const out: T & { tcLevel?: number; absLevel?: number } = { ...patch };
  const factory = preset === "pro" ? factoryProAids(vehicle) : null;

  if (hasTc) {
    if (factory && !factory.tc) {
      out.tcLevel = 0;
    } else if (typeof patch.tcLevel === "number" && Number.isFinite(patch.tcLevel)) {
      out.tcLevel = Math.max(0, Math.min(12, Math.round(patch.tcLevel)));
    }
  }

  if (hasAbs) {
    const absBanned = (opts?.absAllowed === false && preset !== "assisted") || (factory !== null && !factory.abs);
    if (absBanned) {
      out.absLevel = 0;
    } else if (typeof patch.absLevel === "number" && Number.isFinite(patch.absLevel)) {
      out.absLevel = Math.max(0, Math.min(12, Math.round(patch.absLevel)));
    }
  }

  return out;
}

/** Inputs describing the driver aids active on a single lap frame */
export interface EffectiveLapAssistsInput {
  preset: AssistPreset;
  vehicle: VehicleModelId;
  tcLevel: number;
  absLevel: number;
  kbBrakeAssistActive: boolean;
  kbExitAssistActive: boolean;
  touchAutoBrake: boolean;
  touchAutoThrottle: boolean;
}

const ASSIST_RANK: Readonly<Record<AssistPreset, number>> = {
  pro: 0,
  semi_pro: 1,
  assisted: 2,
};
const ASSIST_BY_RANK: readonly AssistPreset[] = ["pro", "semi_pro", "assisted"];

/**
 * Computes the true assist tier for a lap frame (monotonic: `pro < semi_pro < assisted`, never lowers `preset`):
 * - Promotes `pro` to at least `semi_pro` when non-factory TC/ABS is enabled or keyboard pedal assist intervenes.
 * - Promotes any preset to `assisted` when touch auto-brake or auto-throttle is active.
 */
export function effectiveLapAssists(opts: EffectiveLapAssistsInput): AssistPreset {
  let rank = ASSIST_RANK[opts.preset] ?? 0;
  if (opts.preset === "pro") {
    const factory = factoryProAids(opts.vehicle);
    if (
      (opts.tcLevel > 0 && !factory.tc) ||
      (opts.absLevel > 0 && !factory.abs) ||
      opts.kbBrakeAssistActive ||
      opts.kbExitAssistActive
    ) {
      rank = Math.max(rank, 1);
    }
  }
  if (opts.touchAutoBrake || opts.touchAutoThrottle) {
    rank = Math.max(rank, 2);
  }
  return ASSIST_BY_RANK[rank] ?? opts.preset;
}
