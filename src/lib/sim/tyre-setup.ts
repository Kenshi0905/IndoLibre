/**
 * Tyre setup per vehicle model: the slider ranges (each model's own clamps, so the sliders never go further than the
 * car will) and the setup saved between sessions.
 */

import type { TyreSetup, VehicleModelId, WheelPressures } from "@/types/f1";
import { VEHICLE_MODELS, type TyreSetupRanges } from "@/lib/cars/vehicle-models";
import { wheelPressuresOf } from "./car-setup";

interface SliderLimits {
  min: number;
  max: number;
  step: number;
}
export interface TyreSetupLimits {
  pressurePsi: SliderLimits;
  camberFrontDeg: SliderLimits;
  camberRearDeg: SliderLimits;
}

const limitsOf = (r: TyreSetupRanges): TyreSetupLimits => ({
  pressurePsi: { min: r.coldPsiRange[0], max: r.coldPsiRange[1], step: 0.5 },
  camberFrontDeg: { min: r.frontCamberRange[0], max: r.frontCamberRange[1], step: 0.1 },
  camberRearDeg: { min: r.rearCamberRange[0], max: r.rearCamberRange[1], step: 0.1 },
});

/** Slider ranges for the tyre setup per vehicle model, also used to check a saved setup */
export const TYRE_SETUP_LIMITS: Record<VehicleModelId, TyreSetupLimits> = {
  lc26: limitsOf(VEHICLE_MODELS.lc26.tyreSetupRanges),
  lc25: limitsOf(VEHICLE_MODELS.lc25.tyreSetupRanges),
  "f12026-car": limitsOf(VEHICLE_MODELS["f12026-car"].tyreSetupRanges),
  "amg-gt3": limitsOf(VEHICLE_MODELS["amg-gt3"].tyreSetupRanges),
  "lc-gt3": limitsOf(VEHICLE_MODELS["lc-gt3"].tyreSetupRanges),
  "bmw-m6-gt3": limitsOf(VEHICLE_MODELS["bmw-m6-gt3"].tyreSetupRanges),
  "mx5-gt4": limitsOf(VEHICLE_MODELS["mx5-gt4"].tyreSetupRanges),
  "aston-vantage-gte": limitsOf(VEHICLE_MODELS["aston-vantage-gte"].tyreSetupRanges),
  "porsche-911-rsr": limitsOf(VEHICLE_MODELS["porsche-911-rsr"].tyreSetupRanges),
  "ferrari-488-gte": limitsOf(VEHICLE_MODELS["ferrari-488-gte"].tyreSetupRanges),
  "nissan-gtr-gt1": limitsOf(VEHICLE_MODELS["nissan-gtr-gt1"].tyreSetupRanges),
  liana: limitsOf(VEHICLE_MODELS.liana.tyreSetupRanges),
  "mtr-496r": limitsOf(VEHICLE_MODELS["mtr-496r"].tyreSetupRanges),
  "zonda-c12r": limitsOf(VEHICLE_MODELS["zonda-c12r"].tyreSetupRanges),
  "ligier-jsp4": limitsOf(VEHICLE_MODELS["ligier-jsp4"].tyreSetupRanges),
  "audi-r8-hit": limitsOf(VEHICLE_MODELS["audi-r8-hit"].tyreSetupRanges),
  "oreca-07": limitsOf(VEHICLE_MODELS["oreca-07"].tyreSetupRanges),
  "vanwall-680": limitsOf(VEHICLE_MODELS["vanwall-680"].tyreSetupRanges),
  "lc-lmdh": limitsOf(VEHICLE_MODELS["lc-lmdh"].tyreSetupRanges),
  "nissan-r33-jgtc": limitsOf(VEHICLE_MODELS["nissan-r33-jgtc"].tyreSetupRanges),
  "nissan-r32-jtcc": limitsOf(VEHICLE_MODELS["nissan-r32-jtcc"].tyreSetupRanges),
  "bmw-m1-procar": limitsOf(VEHICLE_MODELS["bmw-m1-procar"].tyreSetupRanges),
  "vw-scirocco-gtx": limitsOf(VEHICLE_MODELS["vw-scirocco-gtx"].tyreSetupRanges),
  "chaparral-2d": limitsOf(VEHICLE_MODELS["chaparral-2d"].tyreSetupRanges),
  "chaparral-2d-67": limitsOf(VEHICLE_MODELS["chaparral-2d-67"].tyreSetupRanges),
  "porsche-934-rsr": limitsOf(VEHICLE_MODELS["porsche-934-rsr"].tyreSetupRanges),
  "copa-montana": limitsOf(VEHICLE_MODELS["copa-montana"].tyreSetupRanges),
  "f1-2007": limitsOf(VEHICLE_MODELS["f1-2007"].tyreSetupRanges),
  cat04: limitsOf(VEHICLE_MODELS.cat04.tyreSetupRanges),
  ka100: limitsOf(VEHICLE_MODELS.ka100.tyreSetupRanges),
};

/** Tyre setups are saved per vehicle model (the LC26 keeps the original key) */
const STORAGE_KEYS: Record<VehicleModelId, string> = {
  lc26: "bugesera.tyreSetup",
  lc25: "bugesera.tyreSetup.lc25",
  "f12026-car": "bugesera.tyreSetup.f12026-car",
  "amg-gt3": "bugesera.tyreSetup.amg-gt3",
  "lc-gt3": "bugesera.tyreSetup.lc-gt3",
  "bmw-m6-gt3": "bugesera.tyreSetup.bmw-m6-gt3",
  "mx5-gt4": "bugesera.tyreSetup.mx5-gt4",
  "aston-vantage-gte": "bugesera.tyreSetup.aston-vantage-gte",
  "porsche-911-rsr": "bugesera.tyreSetup.porsche-911-rsr",
  "ferrari-488-gte": "bugesera.tyreSetup.ferrari-488-gte",
  "nissan-gtr-gt1": "bugesera.tyreSetup.nissan-gtr-gt1",
  liana: "bugesera.tyreSetup.liana",
  "mtr-496r": "bugesera.tyreSetup.mtr-496r",
  "zonda-c12r": "bugesera.tyreSetup.zonda-c12r",
  "ligier-jsp4": "bugesera.tyreSetup.ligier-jsp4",
  "audi-r8-hit": "bugesera.tyreSetup.audi-r8-hit",
  "oreca-07": "bugesera.tyreSetup.oreca-07",
  "vanwall-680": "bugesera.tyreSetup.vanwall-680",
  "lc-lmdh": "bugesera.tyreSetup.lc-lmdh",
  "nissan-r33-jgtc": "bugesera.tyreSetup.nissan-r33-jgtc",
  "nissan-r32-jtcc": "bugesera.tyreSetup.nissan-r32-jtcc",
  "bmw-m1-procar": "bugesera.tyreSetup.bmw-m1-procar",
  "vw-scirocco-gtx": "bugesera.tyreSetup.vw-scirocco-gtx",
  "chaparral-2d": "bugesera.tyreSetup.chaparral-2d",
  "chaparral-2d-67": "bugesera.tyreSetup.chaparral-2d-67",
  "porsche-934-rsr": "bugesera.tyreSetup.porsche-934-rsr",
  "copa-montana": "bugesera.tyreSetup.copa-montana",
  "f1-2007": "bugesera.tyreSetup.f1-2007",
  cat04: "bugesera.tyreSetup.cat04",
  ka100: "bugesera.tyreSetup.ka100",
};

const clampTo = (x: number, range: { min: number; max: number }) => Math.min(range.max, Math.max(range.min, x));
const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function readCamber(value: unknown, limits: TyreSetupLimits): TyreSetup["camberDeg"] | null {
  if (!value || typeof value !== "object") return null;
  const pair = value as { front?: unknown; rear?: unknown };
  if (!isFiniteNumber(pair.front) || !isFiniteNumber(pair.rear)) return null;
  return { front: clampTo(pair.front, limits.camberFrontDeg), rear: clampTo(pair.rear, limits.camberRearDeg) };
}

function readPressures(value: unknown, limits: TyreSetupLimits): WheelPressures | null {
  const p = wheelPressuresOf(value);
  if (!p) return null;
  const r = limits.pressurePsi;
  return { fl: clampTo(p.fl, r), fr: clampTo(p.fr, r), rl: clampTo(p.rl, r), rr: clampTo(p.rr, r) };
}

/** Clamps a tyre setup cleanly into a vehicle model's allowed cold-pressure and camber ranges */
export function clampTyreSetup(vehicle: VehicleModelId, setup: TyreSetup): TyreSetup {
  const limits = TYRE_SETUP_LIMITS[vehicle];
  const r = limits.pressurePsi;
  const p = setup.coldPressurePsi;
  return {
    coldPressurePsi: {
      fl: clampTo(p.fl, r),
      fr: clampTo(p.fr, r),
      rl: clampTo(p.rl, r),
      rr: clampTo(p.rr, r),
    },
    camberDeg: {
      front: clampTo(setup.camberDeg.front, limits.camberFrontDeg),
      rear: clampTo(setup.camberDeg.rear, limits.camberRearDeg),
    },
  };
}

/** The tyre setup saved from an earlier session, inside today's ranges; null when none is saved or it is unusable */
export function loadTyreSetup(vehicle: VehicleModelId): TyreSetup | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS[vehicle]);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { coldPressurePsi?: unknown; camberDeg?: unknown } | null;
    const limits = TYRE_SETUP_LIMITS[vehicle];
    const coldPressurePsi = readPressures(saved?.coldPressurePsi, limits);
    const camberDeg = readCamber(saved?.camberDeg, limits);
    return coldPressurePsi && camberDeg ? { coldPressurePsi, camberDeg } : null;
  } catch {
    // Storage unavailable or corrupt JSON: the car's defaults apply
    return null;
  }
}

export function saveTyreSetup(vehicle: VehicleModelId, setup: TyreSetup): void {
  try {
    localStorage.setItem(STORAGE_KEYS[vehicle], JSON.stringify(setup));
  } catch {
    // Storage unavailable: the setup still applies for this session
  }
}
