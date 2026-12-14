/**
 * Authentic setup sheets per vehicle class and car:
 *  - `f1`      (LC26, LC25, f12026-car, F1 2007): Aero, Transmission, Geometry, Suspension (with third/heave elements),
 *              Dampers, Brakes (mechanical-only on F1 2007, BBW + migration on modern F1), Tyres, Electronics, Fuel.
 *  - `gt3`     (AMG GT3 / M4 GT3, BMW M6 GT3, LC-LMDH, MTR 496R, Zonda C12R): Tyres (with front caster), Electronics,
 *              Mechanical Grip (homologated diff preload on GT3; full LSD power/coast on prototypes), Third Elements
 *              (on heave-equipped prototypes), Dampers, Aero (with each car's real wing range), Fuel.
 *  - `classic` (R33 JGTC, R32 JTCC, BMW M1 Procar, Porsche 934 RSR, Chaparral 2D '66/'67): Tyres (with front caster),
 *              Chassis (no modern corner packers or steering-rack swaps), Dampers, Drivetrain (mechanical LSD power/coast/
 *              preload, ATTESA AWD split on R32, wastegate turbo boost on 934/R32/R33, final drive, engine braking on
 *              Chaparrals), Brakes & Aero (front splitter + rear wing on R33, rear wing on M1, aero kit on Chaparrals),
 *              Electronics (R33 factory ABS/ECU or non-Pro assists), Fuel.
 *  - `road`    (Suzuki Liana 1.6, VW Scirocco GTX 16V): Tyres & Alignment (street tyres, pressures, factory alignment),
 *              Electronics (Liana factory ABS or non-Pro assists), Fuel.
 *  - `kart`    (KA100 Senior sprint kart): Tyres & Alignment (pressures, front camber/toe/caster pills; fixed solid rear
 *              axle), Chassis (front torsion bar, front & rear track width, spindle/cassette ride height, rear brake
 *              pressure), Drivetrain (rear sprocket 74T–94T on 10T driver), Electronics (non-Pro assists only), Fuel.
 *
 * Every sheet is a view over the setup channels the cars take (`ChassisSetup`, `TyreSetup`, `GarageTuner`).
 */

import { text as tx } from "@/lib/text";
import type { Messages } from "@/i18n/types";
import type { AssistPreset, TyreSetup, VehicleModelId } from "@/types/f1";
import {
  ARB_DETACHED_PCT,
  type ChassisSetup,
  CHASSIS_LIMITS,
  DEFAULT_CHASSIS_SETUP,
  FUEL_KG_PER_L,
  FUEL_LOAD,
  type GarageTuner,
  STEER_RATIO_BASE,
  WING_CLICK_DEG,
} from "./car-setup";
import { factoryProAids } from "./effective-assists";
import { buildDoubleWishboneHardpoints, solveCornerKinematics3D } from "./suspension-kinematics";
import { F12026_CAR_CONFIG, type CarPhysicsConfig, racesOnBlankets } from "./f12026-car/F12026CarConfig";
import { LC26_TUNED_CONFIG } from "./f12026-car/Lc26Tune";
import { LC25_CAR_CONFIG } from "./f12025-car/Lc25Config";
import { AMG_GT3_CONFIG } from "./gt3/AmgGt3Config";
import { LC_GT3_CONFIG } from "./gt3/LcGt3Config";
import { BMW_M6_GT3_CONFIG } from "./gt3/BmwM6Gt3Config";
import { MX5_GT4_CONFIG } from "./gt3/Mx5Gt4Config";
import { ASTON_VANTAGE_GTE_CONFIG } from "./gt3/AstonVantageGteConfig";
import { PORSCHE_911_RSR_CONFIG } from "./gt3/Porsche911RsrConfig";
import { FERRARI_488_GTE_CONFIG } from "./gt3/Ferrari488GteConfig";
import { NISSAN_GTR_GT1_CONFIG } from "./gt3/NissanGtrGt1Config";
import { SUZUKI_LIANA_CONFIG } from "./road/SuzukiLianaConfig";
import { MTR_496R_CONFIG } from "./proto/Mtr496rConfig";
import { ZONDA_C12R_CONFIG } from "./proto/ZondaC12rConfig";
import { LIGIER_JSP4_CONFIG } from "./proto/LigierJsp4Config";
import { AUDI_R8_HIT_CONFIG } from "./proto/AudiR8HitConfig";
import { ORECA_07_CONFIG } from "./proto/Oreca07Config";
import { VANWALL_680_CONFIG } from "./proto/Vanwall680Config";
import { LC_LMDH_CONFIG } from "./proto/LcLmdhConfig";
import { NISSAN_R33_CONFIG } from "./classic/NissanR33Config";
import { NISSAN_R32_CONFIG } from "./classic/NissanR32Config";
import { BMW_M1_PROCAR_CONFIG } from "./classic/BmwM1ProcarConfig";
import { CHAPARRAL_2D_67_CONFIG, CHAPARRAL_2D_CONFIG, CHAPARRAL_ENGINE_BRAKING } from "./classic/Chaparral2dConfig";
import { PORSCHE_934_RSR_CONFIG } from "./classic/Porsche934RsrConfig";
import { COPA_MONTANA_CONFIG } from "./stock/CopaMontanaConfig";
import { F12007_CONFIG } from "./f1-2007/F12007Config";
import { VW_SCIROCCO_CONFIG } from "./road/VwSciroccoConfig";
import { KA100_KART_CONFIG } from "./kart/Ka100Config";
import { CAT04_CONFIG } from "./fs/Cat04Config";

export type SetupClassId = "f1" | "gt3" | "classic" | "road" | "kart";

export const SETUP_CLASS: Record<VehicleModelId, SetupClassId> = {
  lc26: "f1",
  lc25: "f1",
  "f12026-car": "f1",
  "f1-2007": "f1",
  "amg-gt3": "gt3",
  "lc-gt3": "gt3",
  "bmw-m6-gt3": "gt3",
  "mx5-gt4": "gt3",
  "aston-vantage-gte": "gt3",
  "porsche-911-rsr": "gt3",
  "ferrari-488-gte": "gt3",
  "nissan-gtr-gt1": "gt3",
  "lc-lmdh": "gt3",
  "mtr-496r": "gt3",
  "zonda-c12r": "gt3",
  "ligier-jsp4": "gt3",
  "audi-r8-hit": "gt3",
  "oreca-07": "gt3",
  "vanwall-680": "gt3",
  // A closed-wheel car on a rear wing: the GT3 sheet
  "copa-montana": "gt3",
  // No wings, no ERS: the GT3 sheet
  cat04: "gt3",
  "nissan-r33-jgtc": "classic",
  "nissan-r32-jtcc": "classic",
  "bmw-m1-procar": "classic",
  "chaparral-2d": "classic",
  "chaparral-2d-67": "classic",
  "porsche-934-rsr": "classic",
  liana: "road",
  "vw-scirocco-gtx": "road",
  ka100: "kart",
};

export interface SetupState {
  chassis: ChassisSetup;
  tyre: TyreSetup;
  tuner: GarageTuner;
}

interface Range {
  min: number;
  max: number;
  step: number;
}

export interface TyreRanges {
  pressurePsi: Range;
  camberFrontDeg: Range;
  camberRearDeg: Range;
}

/** A parameter's name, as its key in the messages (src/i18n/messages/en/game.json, setupSheet) */
type SetupLabel = keyof Messages["game"]["setupSheet"];

/** What raising (`more`) or lowering (`less`) a value does, in a few words */
export interface SetupEffect {
  more: string;
  less: string;
}

export interface SetupParam {
  id: string;
  label: string;
  min: number;
  max: number;
  step: number;
  /** The value the car leaves the factory with (for the electronics, a typical value: each car brings its own) */
  base: number;
  get(st: SetupState): number;
  set(st: SetupState, v: number): SetupState;
  format(v: number): string;
  fx: SetupEffect;
  /** `fx.more` is the slider's left side (more negative camber) */
  invert?: boolean;
  /** Which of the car's setup channels it writes (the garage can only change the ones it is given) */
  writes: "chassis" | "tyre" | "tuner";
  /** An off / on choice (0 / 1), drawn as a switch rather than a slider */
  toggle?: boolean;
}

export type SetupExtra = "compound" | "aeroPackage" | "assists" | "liveTyres";

export interface SetupGroup {
  id: string;
  label: string;
  short: string;
  params: SetupParam[];
  /** Pickers the garage draws above the group's sliders */
  extras?: SetupExtra[];
}

/** Per-car wing adjuster definition (display scale + step per `frontWingClicks` / `rearWingClicks` integer click) */
interface WingScale {
  label?: SetupLabel;
  base: number;
  min: number;
  max: number;
  step: number;
  /** Display delta per 1 click of `frontWingClicks` / `rearWingClicks` (default: `step`) */
  perClick?: number;
  unit: "click" | "deg";
}

/** A car's own baseline, in the units the sheets show */
interface CarBaseline {
  rideFrontMm: number;
  rideRearMm: number;
  toeFrontDeg: number;
  toeRearDeg: number;
  casterFrontDeg: number;
  wheelRateFrontNmm: number;
  wheelRateRearNmm: number;
  bumpStopRateFrontNmm: number;
  bumpStopRateRearNmm: number;
  bumpStopRangeFrontMm: number;
  bumpStopRangeRearMm: number;
  diffPreloadNm: number;
  diffPowerPct: number;
  diffCoastPct: number;
  finalDrive: number;
  trackWidthFrontMm: number;
  trackWidthRearMm: number;
  steerRatio: number;
  /** Front brake share (%) a reset puts back; absent: the class's default */
  brakeBiasPct?: number;
  /** The brake-bias adjuster's range (%); absent: the class's default */
  brakeBiasRangePct?: readonly [number, number];
  /** The default tune's engine braking (% of the engine's overrun); present: shown on non-F1 sheets */
  engineBrakingPct?: number;
  /** Per-car wing adjusters matching each car's actual aero range */
  frontWing?: WingScale;
  rearWing?: WingScale;
}

/** Measures the baseline static front kingpin caster angle (deg, rounded to 0.1°) from the car's 3D hardpoints */
function baselineFrontCasterDeg(cfg: CarPhysicsConfig): number {
  const f = cfg.suspensions.front;
  const hp = buildDoubleWishboneHardpoints(f.hardpoints, true, f.actuation, {
    geometry: f.actuation === "pull_rod" ? "f1" : "gt3",
    isStrut: f.type === "SuspensionType_Strut",
    rockerProgressivityPerM: f.rockerProgressivityPerM,
  });
  const r = cfg.tyreCompounds[cfg.compoundSlots.soft]!.front.radius;
  const deg = (solveCornerKinematics3D(hp, 0, 0, true, r).casterRad * 180) / Math.PI;
  return Number(deg.toFixed(1));
}

const rigidBaseline = (
  cfg: CarPhysicsConfig,
  vehicle: VehicleModelId
): CarBaseline => ({
  rideFrontMm: cfg.aero.front_target_height * 1000,
  rideRearMm: cfg.aero.rear_target_height * 1000,
  toeFrontDeg: 0,
  toeRearDeg: 0,
  casterFrontDeg: baselineFrontCasterDeg(cfg),
  wheelRateFrontNmm: cfg.suspensions.front.springs.wheel_rate / 1000,
  wheelRateRearNmm: cfg.suspensions.rear.springs.wheel_rate / 1000,
  bumpStopRateFrontNmm: cfg.suspensions.front.bumpStop.rate / 1000,
  bumpStopRateRearNmm: cfg.suspensions.rear.bumpStop.rate / 1000,
  bumpStopRangeFrontMm: cfg.suspensions.front.bumpStop.range * 1000,
  bumpStopRangeRearMm: cfg.suspensions.rear.bumpStop.range * 1000,
  diffPreloadNm: cfg.differential.settings.preload,
  diffPowerPct: Math.round(cfg.differential.settings.power * 100),
  diffCoastPct: Math.round(cfg.differential.settings.coast * 100),
  finalDrive: cfg.gearbox.finalDrive,
  trackWidthFrontMm: Math.round(cfg.chassis.trackWidthFront * 1000),
  trackWidthRearMm: Math.round(cfg.chassis.trackWidthRear * 1000),
  steerRatio: STEER_RATIO_BASE[vehicle],
  brakeBiasPct: Number((cfg.brakes.front_bias * 100).toFixed(1)),
});

/** Each car's physics data, for the parts of a sheet that depend on what the car has */
const CONFIGS: Record<VehicleModelId, CarPhysicsConfig> = {
  lc26: LC26_TUNED_CONFIG as unknown as CarPhysicsConfig,
  lc25: LC25_CAR_CONFIG as unknown as CarPhysicsConfig,
  "f12026-car": F12026_CAR_CONFIG as unknown as CarPhysicsConfig,
  "amg-gt3": AMG_GT3_CONFIG as unknown as CarPhysicsConfig,
  "lc-gt3": LC_GT3_CONFIG as unknown as CarPhysicsConfig,
  "bmw-m6-gt3": BMW_M6_GT3_CONFIG as unknown as CarPhysicsConfig,
  "mx5-gt4": MX5_GT4_CONFIG as unknown as CarPhysicsConfig,
  "aston-vantage-gte": ASTON_VANTAGE_GTE_CONFIG as unknown as CarPhysicsConfig,
  "porsche-911-rsr": PORSCHE_911_RSR_CONFIG as unknown as CarPhysicsConfig,
  "ferrari-488-gte": FERRARI_488_GTE_CONFIG as unknown as CarPhysicsConfig,
  "nissan-gtr-gt1": NISSAN_GTR_GT1_CONFIG as unknown as CarPhysicsConfig,
  liana: SUZUKI_LIANA_CONFIG as unknown as CarPhysicsConfig,
  "mtr-496r": MTR_496R_CONFIG as unknown as CarPhysicsConfig,
  "zonda-c12r": ZONDA_C12R_CONFIG as unknown as CarPhysicsConfig,
  "ligier-jsp4": LIGIER_JSP4_CONFIG as unknown as CarPhysicsConfig,
  "audi-r8-hit": AUDI_R8_HIT_CONFIG as unknown as CarPhysicsConfig,
  "oreca-07": ORECA_07_CONFIG as unknown as CarPhysicsConfig,
  "vanwall-680": VANWALL_680_CONFIG as unknown as CarPhysicsConfig,
  "lc-lmdh": LC_LMDH_CONFIG as unknown as CarPhysicsConfig,
  "nissan-r33-jgtc": NISSAN_R33_CONFIG as unknown as CarPhysicsConfig,
  "nissan-r32-jtcc": NISSAN_R32_CONFIG as unknown as CarPhysicsConfig,
  "bmw-m1-procar": BMW_M1_PROCAR_CONFIG as unknown as CarPhysicsConfig,
  "vw-scirocco-gtx": VW_SCIROCCO_CONFIG as unknown as CarPhysicsConfig,
  "chaparral-2d": CHAPARRAL_2D_CONFIG as unknown as CarPhysicsConfig,
  "chaparral-2d-67": CHAPARRAL_2D_67_CONFIG as unknown as CarPhysicsConfig,
  "porsche-934-rsr": PORSCHE_934_RSR_CONFIG as unknown as CarPhysicsConfig,
  "copa-montana": COPA_MONTANA_CONFIG as unknown as CarPhysicsConfig,
  "f1-2007": F12007_CONFIG as unknown as CarPhysicsConfig,
  cat04: CAT04_CONFIG as unknown as CarPhysicsConfig,
  ka100: KA100_KART_CONFIG as unknown as CarPhysicsConfig,
};

const F1_MODERN_WING: WingScale = { base: 25, min: 0, max: 50, step: 1, unit: "click" };

const BASELINES: Record<VehicleModelId, CarBaseline> = {
  lc26: { ...rigidBaseline(CONFIGS.lc26, "lc26"), brakeBiasRangePct: [50, 70], frontWing: F1_MODERN_WING, rearWing: F1_MODERN_WING },
  "f12026-car": { ...rigidBaseline(CONFIGS["f12026-car"], "f12026-car"), brakeBiasRangePct: [50, 70], frontWing: F1_MODERN_WING, rearWing: F1_MODERN_WING },
  lc25: { ...rigidBaseline(CONFIGS.lc25, "lc25"), brakeBiasRangePct: [50, 70], frontWing: F1_MODERN_WING, rearWing: F1_MODERN_WING },
  // 2007 F1 wings: front 0–100 in steps of 5 (base 45), rear 0–100 in steps of 10 (base 60) [spec setup.ini WING_1/2]
  "f1-2007": {
    ...rigidBaseline(CONFIGS["f1-2007"], "f1-2007"),
    brakeBiasRangePct: [53, 62],
    frontWing: { base: 45, min: 0, max: 100, step: 5, perClick: 5, unit: "click" },
    rearWing: { base: 60, min: 0, max: 100, step: 10, perClick: 10, unit: "click" },
  },
  // AMG GT3 Evo (shared by M4 GT3 Evo): 0–10 wing clicks (base 5, 0.6° per click)
  "amg-gt3": {
    ...rigidBaseline(CONFIGS["amg-gt3"], "amg-gt3"),
    brakeBiasRangePct: [56, 70],
    rearWing: { base: 5, min: 0, max: 10, step: 1, unit: "click" },
  },
  // LC-GT3: the AMG's bias range and its 0–10 wing clicks (base 5)
  "lc-gt3": {
    ...rigidBaseline(CONFIGS["lc-gt3"], "lc-gt3"),
    brakeBiasRangePct: [56, 70],
    rearWing: { base: 5, min: 0, max: 10, step: 1, unit: "click" },
  },
  // BMW M6 GT3: rear wing 0–10° (base 7°) [spec setup.ini WING_3]; torque bias 63.4–86.2% in 0.3% steps (base 66.1%)
  "bmw-m6-gt3": {
    ...rigidBaseline(CONFIGS["bmw-m6-gt3"], "bmw-m6-gt3"),
    brakeBiasRangePct: [63.4, 86.2],
    rearWing: { base: 7, min: 0, max: 10, step: 1, unit: "deg" },
  },
  // Mazda MX-5 NE GT4: bias 40–80 % [spec setup.ini FRONT_BIAS]; the rear wing in 0–10 clicks (base 5)
  "mx5-gt4": { ...rigidBaseline(CONFIGS["mx5-gt4"], "mx5-gt4"), brakeBiasRangePct: [40, 80], rearWing: { base: 5, min: 0, max: 10, step: 1, unit: "click" } },
  // Aston Martin V8 Vantage GTE: bias 52–80 % [spec setup.ini FRONT_BIAS]; front splitter 0–4° (base 2°), rear wing 0–10°
  // (base 6°) [spec setup.ini WING_1, WING_2]
  "aston-vantage-gte": {
    ...rigidBaseline(CONFIGS["aston-vantage-gte"], "aston-vantage-gte"),
    brakeBiasRangePct: [52, 80],
    frontWing: { label: "frontSplitter", base: 2, min: 0, max: 4, step: 1, unit: "deg" },
    rearWing: { base: 6, min: 0, max: 10, step: 1, unit: "deg" },
  },
  // Porsche 911 RSR: bias 55–70 % [spec setup.ini FRONT_BIAS]; front splitter 0–5° (base 4°), rear wing 0–20° (base
  // 7°) [spec setup.ini WING_1, WING_2]
  "porsche-911-rsr": {
    ...rigidBaseline(CONFIGS["porsche-911-rsr"], "porsche-911-rsr"),
    brakeBiasRangePct: [55, 70],
    frontWing: { label: "frontSplitter", base: 4, min: 0, max: 5, step: 1, unit: "deg" },
    rearWing: { base: 7, min: 0, max: 20, step: 1, unit: "deg" },
  },
  // Ferrari 488 GTE Evo: bias 50–80 % [spec setup.ini FRONT_BIAS]; the front element at 1° or 5° (base 5°), the rear
  // wing 1–12° (base 8°) [spec setup.ini WING_1, WING_2]
  "ferrari-488-gte": {
    ...rigidBaseline(CONFIGS["ferrari-488-gte"], "ferrari-488-gte"),
    brakeBiasRangePct: [50, 80],
    frontWing: { base: 5, min: 1, max: 5, step: 4, unit: "deg" },
    rearWing: { base: 8, min: 1, max: 12, step: 1, unit: "deg" },
  },
  // Nissan GT-R NISMO GT1: its bias set in the cockpit in 0.5 % steps [spec brakes.ini ADJUST_STEP], over the class's
  // range (the data names none); no wing adjusters [spec setup.ini]
  "nissan-gtr-gt1": rigidBaseline(CONFIGS["nissan-gtr-gt1"], "nissan-gtr-gt1"),
  // LC-LMDH: rear wing 1.0–9.0° in 0.5° clicks (base 5.5°), BBW bias 48–68% (0.2% steps)
  "lc-lmdh": {
    ...rigidBaseline(CONFIGS["lc-lmdh"], "lc-lmdh"),
    brakeBiasRangePct: [48, 68],
    toeFrontDeg: -0.12,
    toeRearDeg: 0.12,
    rearWing: { base: 5.5, min: 1.0, max: 9.0, step: 0.5, perClick: 0.5, unit: "deg" },
  },
  // MTRacing 496R: rear wing 1–15° (base 8°) [spec setup.ini WING_2]; bias 52–78%
  "mtr-496r": {
    ...rigidBaseline(CONFIGS["mtr-496r"], "mtr-496r"),
    brakeBiasRangePct: [52, 78],
    rearWing: { base: 8, min: 1, max: 15, step: 1, unit: "deg" },
  },
  // Pagani Zonda C12R: rear brakes only (no bias), fixed aero [spec setup.ini]
  "zonda-c12r": rigidBaseline(CONFIGS["zonda-c12r"], "zonda-c12r"),
  // Ligier JS P4: its adjuster, 40–80 % in 0.2 % clicks [spec setup.ini FRONT_BIAS]; the rear wing in 0–10 clicks (base 5)
  "ligier-jsp4": { ...rigidBaseline(CONFIGS["ligier-jsp4"], "ligier-jsp4"), brakeBiasRangePct: [40, 80], rearWing: { base: 5, min: 0, max: 10, step: 1, unit: "click" } },
  // Audi R8 Hypercar: its adjuster, 40–80 % in 0.2 % clicks [spec setup.ini FRONT_BIAS]; its static toe
  // (AUDI_R8_HIT_SIM_PROFILE); the rear element in 0–10 clicks (base 5)
  "audi-r8-hit": {
    ...rigidBaseline(CONFIGS["audi-r8-hit"], "audi-r8-hit"),
    brakeBiasRangePct: [40, 80],
    toeFrontDeg: -0.04,
    toeRearDeg: 0.06,
    rearWing: { base: 5, min: 0, max: 10, step: 1, unit: "click" },
  },
  // Oreca 07: its adjuster, 52–80 % [spec setup.ini FRONT_BIAS]; its static toe (ORECA_07_SIM_PROFILE); the rear wing
  // 0–100 in steps of 20 (base 80) [spec setup.ini WING_2, aero.ini WING_2 ANGLE]
  "oreca-07": {
    ...rigidBaseline(CONFIGS["oreca-07"], "oreca-07"),
    brakeBiasRangePct: [52, 80],
    toeFrontDeg: 0,
    toeRearDeg: 0.2,
    rearWing: { base: 80, min: 0, max: 100, step: 20, perClick: 20, unit: "click" },
  },
  // Vanwall Vandervell 680: its adjuster, 50–80 % [spec setup.ini FRONT_BIAS]; its static toe (VANWALL_680_SIM_PROFILE);
  // the splitter 0–6° and the rear wing 1–10° in 1° clicks, both set 4 [spec setup.ini WING_1, WING_2, aero.ini ANGLE]
  "vanwall-680": {
    ...rigidBaseline(CONFIGS["vanwall-680"], "vanwall-680"),
    brakeBiasRangePct: [50, 80],
    toeFrontDeg: -0.08,
    toeRearDeg: 0,
    frontWing: { base: 4, min: 0, max: 6, step: 1, unit: "deg" },
    rearWing: { base: 4, min: 1, max: 10, step: 1, unit: "deg" },
  },
  // Chevrolet Copa Montana: its adjuster [spec setup.ini FRONT_BIAS]: the setup's 40-80 % is of the line pressure, on
  // the bigger front pistons 61.6-90.6 % of the torque, here on the 0.2 % clicks through the default 79.0; the rear
  // wing in 0–10 clicks (base 5)
  "copa-montana": { ...rigidBaseline(CONFIGS["copa-montana"], "copa-montana"), brakeBiasRangePct: [61.6, 90.6], rearWing: { base: 5, min: 0, max: 10, step: 1, unit: "click" } },
  // ETSEIB CAT04: its adjuster [spec setup.ini FRONT_BIAS]; no wings
  cat04: { ...rigidBaseline(CONFIGS.cat04, "cat04"), brakeBiasRangePct: [55, 71] },
  // Nissan Skyline R33 JGTC GT500: front splitter 0–6° (base 2°), rear wing 0–10° (base 4°) [spec setup.ini WING_0/1]
  "nissan-r33-jgtc": {
    ...rigidBaseline(CONFIGS["nissan-r33-jgtc"], "nissan-r33-jgtc"),
    brakeBiasRangePct: [50, 80],
    frontWing: { label: "frontSplitter", base: 2, min: 0, max: 6, step: 1, unit: "deg" },
    rearWing: { base: 4, min: 0, max: 10, step: 1, unit: "deg" },
  },
  // Nissan Skyline R32 JTCC Group A: fixed homologated bodywork, bias 52–80%
  "nissan-r32-jtcc": { ...rigidBaseline(CONFIGS["nissan-r32-jtcc"], "nissan-r32-jtcc"), brakeBiasRangePct: [52, 80] },
  // BMW M1 Procar: fixed front spoiler, rear wing 1–6° (base 3°) [spec setup.ini WING_2], bias 48–80%
  "bmw-m1-procar": {
    ...rigidBaseline(CONFIGS["bmw-m1-procar"], "bmw-m1-procar"),
    brakeBiasRangePct: [48, 80],
    rearWing: { base: 3, min: 1, max: 6, step: 1, unit: "deg" },
  },
  // Chaparral 2D 1966 & 1967: aero kits are switches (Aero Package), mechanical bias 48–80%, overrun engine braking
  "chaparral-2d": {
    ...rigidBaseline(CONFIGS["chaparral-2d"], "chaparral-2d"),
    brakeBiasRangePct: [48, 80],
    engineBrakingPct: 100 * CHAPARRAL_ENGINE_BRAKING,
  },
  "chaparral-2d-67": {
    ...rigidBaseline(CONFIGS["chaparral-2d-67"], "chaparral-2d-67"),
    brakeBiasRangePct: [48, 80],
    engineBrakingPct: 100 * CHAPARRAL_ENGINE_BRAKING,
  },
  // Porsche 934 Turbo RSR: fixed spoiler & whale-tail wing, mechanical bias 52–80%, wastegate boost adjuster
  "porsche-934-rsr": { ...rigidBaseline(CONFIGS["porsche-934-rsr"], "porsche-934-rsr"), brakeBiasRangePct: [52, 80] },
  // Production road cars: no cockpit brake bias, no wings
  liana: rigidBaseline(CONFIGS.liana, "liana"),
  "vw-scirocco-gtx": rigidBaseline(CONFIGS["vw-scirocco-gtx"], "vw-scirocco-gtx"),
  // KA100 Senior sprint kart: no wings, rear brake only, solid live axle
  ka100: rigidBaseline(CONFIGS.ka100, "ka100"),
};

const clampTo = (v: number, r: { min: number; max: number }) => Math.max(r.min, Math.min(r.max, v));

/** Cars with no dampers to set: a kart's corners are its frame, damped by its own flex (kart/Ka100Config.ts) */
export const NO_DAMPERS: ReadonlySet<VehicleModelId> = new Set(["ka100"]);

/** Cars whose electronics have the third traction dial, for the driven axle's slide */
const TC_SLIP_ANGLE_CARS: ReadonlySet<VehicleModelId> = new Set(["amg-gt3", "lc-gt3", "lc-lmdh"]);

/**
 * Cars that actually have cockpit/ECU multi-map engine selection IRL:
 * modern F1, 2007 F1, GT3s, LMDh, modern track prototype (496R), and 1998 GT500 (Motec/Nismo ECU); the modern
 * race cars of the GT4, Stock Car, Formula Student and Prototype classes keep the dial they had.
 * Analog/carbureted/mechanical-injection classics, production road cars, Zonda C12R, and the KA100 kart do not.
 */
const ENGINE_MAP_CARS: ReadonlySet<VehicleModelId> = new Set([
  "lc26",
  "lc25",
  "f12026-car",
  "f1-2007",
  "amg-gt3",
  "lc-gt3",
  "bmw-m6-gt3",
  "mx5-gt4",
  "ferrari-488-gte",
  "nissan-gtr-gt1",
  "lc-lmdh",
  "audi-r8-hit",
  "oreca-07",
  "mtr-496r",
  "ligier-jsp4",
  "copa-montana",
  "cat04",
  "nissan-r33-jgtc",
]);

/** Homologated FIA GT3 cars whose differential ramps are fixed by regulations (only preload is adjusted in the garage) */
const HOMOLOGATED_PRELOAD_ONLY_DIFF: ReadonlySet<VehicleModelId> = new Set(["amg-gt3", "lc-gt3", "bmw-m6-gt3"]);

/** Modern race cars that use damper-shaft corner packers in the garage */
const CORNER_PACKER_CARS: ReadonlySet<VehicleModelId> = new Set([
  "amg-gt3",
  "lc-gt3",
  "bmw-m6-gt3",
  "mx5-gt4",
  "aston-vantage-gte",
  "porsche-911-rsr",
  "ferrari-488-gte",
  "nissan-gtr-gt1",
  "lc-lmdh",
  "mtr-496r",
  "ligier-jsp4",
  "audi-r8-hit",
  "oreca-07",
  "vanwall-680",
  "copa-montana",
  "cat04",
]);

/** Classic turbocharged race cars with adjustable wastegate boost pressure */
const TURBO_BOOST_CARS: ReadonlySet<VehicleModelId> = new Set(["porsche-934-rsr", "nissan-r32-jtcc", "nissan-r33-jgtc"]);

/**
 * An anti-roll bar on the 1–21 scale (11 the baseline, 5 % a step), with 0 "Detached" (the bar off, −100 %) on
 * a car whose data allows it
 */
function arbParam(key: "arbFrontPct" | "arbRearPct", label: SetupLabel, detachable: boolean, fx: SetupEffect): SetupParam {
  const lim = CHASSIS_LIMITS[key];
  return {
    id: key,
    get label() { return tx(`game.setupSheet.${label}`); },
    min: detachable ? 0 : 1,
    max: 21,
    step: 1,
    base: 11,
    get: (st) => (st.chassis[key] <= ARB_DETACHED_PCT + 1e-6 ? 0 : Math.max(1, 11 + st.chassis[key] / 5)),
    set: (st, v) => ({
      ...st,
      chassis: { ...st.chassis, [key]: Math.round(v) <= 0 && detachable ? ARB_DETACHED_PCT : clampTo((Math.max(1, Math.round(v)) - 11) * 5, lim) },
    }),
    format: (v) => (v <= 0 ? tx("game.setupSheet.detached") : int(v)),
    fx,
    writes: "chassis",
  };
}

/**
 * A chassis offset shown on a display scale: display = base + offset × perUnit. The slider runs over the
 * display range [min, max] (clipped to what the offset allows, snapped to whole steps from the baseline).
 */
function chassisParam(
  key: keyof ChassisSetup,
  o: { id?: string; label: SetupLabel; base: number; perUnit?: number; min: number; max: number; step: number; format: (v: number) => string; fx: SetupEffect }
): SetupParam {
  const k = o.perUnit ?? 1;
  const lim = CHASSIS_LIMITS[key];
  const lo = Math.max(o.min, o.base + Math.min(lim.min * k, lim.max * k));
  const hi = Math.min(o.max, o.base + Math.max(lim.min * k, lim.max * k));
  const eps = 1e-6;
  return {
    id: o.id ?? key,
    get label() { return tx(`game.setupSheet.${o.label}`); },
    min: Number((o.base + Math.ceil((lo - o.base) / o.step - eps) * o.step).toFixed(4)),
    max: Number((o.base + Math.floor((hi - o.base) / o.step + eps) * o.step).toFixed(4)),
    step: o.step,
    base: o.base,
    get: (st) => Number((o.base + st.chassis[key] * k).toFixed(4)),
    set: (st, v) => ({ ...st, chassis: { ...st.chassis, [key]: clampTo(Number(((v - o.base) / k).toFixed(4)), lim) } }),
    format: o.format,
    fx: o.fx,
    writes: "chassis",
  };
}

function tunerParam(
  key: keyof GarageTuner,
  o: { label: SetupLabel; base: number; min: number; max: number; step: number; format: (v: number) => string; fx: SetupEffect }
): SetupParam {
  return {
    id: key,
    get label() { return tx(`game.setupSheet.${o.label}`); },
    min: o.min,
    max: o.max,
    step: o.step,
    base: o.base,
    get: (st) => st.tuner[key] ?? o.base,
    set: (st, v) => ({ ...st, tuner: { ...st.tuner, [key]: v } }),
    format: o.format,
    fx: o.fx,
    writes: "tuner",
  };
}

function tyreParam(
  id: string,
  label: SetupLabel,
  r: Range,
  base: number,
  get: (t: TyreSetup) => number,
  put: (t: TyreSetup, v: number) => TyreSetup,
  format: (v: number) => string,
  fx: SetupEffect,
  invert = false
): SetupParam {
  return {
    id,
    get label() { return tx(`game.setupSheet.${label}`); },
    ...r,
    base,
    get: (st) => get(st.tyre),
    set: (st, v) => ({ ...st, tyre: put(st.tyre, v) }),
    format,
    fx,
    invert,
    writes: "tyre",
  };
}

const psi = (v: number) => `${v.toFixed(1)} psi`;
const deg1 = (v: number) => `${v.toFixed(1)}°`;
const degInt = (v: number) => `${Math.round(v)}°`;
const camber = (v: number) => `${v.toFixed(1)}°`;
const toe = (v: number) =>
  Math.abs(v) < 0.005 ? "0.00°" : tx(v > 0 ? "game.setupSheet.toeIn" : "game.setupSheet.toeOut", { angle: `${Math.abs(v).toFixed(2)}°` });
const pct = (v: number) => `${Math.round(v)}%`;
const signedPct = (v: number) => `${v > 0 ? "+" : ""}${Math.round(v)}%`;
const mm = (v: number) => `${Math.round(v)} mm`;
const int = (v: number) => String(Math.round(v));
/** Diff levels 1–12 on F1's 10–100 % scale */
const diffPct = (lvl: number) => `${Math.round(10 + ((lvl - 1) * 90) / 11)}%`;

/** What a value does, in the current language */
const effect = (key: keyof Messages["game"]["setupFx"]): SetupEffect => ({
  get more() { return tx(`game.setupFx.${key}.more`); },
  get less() { return tx(`game.setupFx.${key}.less`); },
});

const FX = {
  frontWing: effect("frontWing"),
  rearWing: effect("rearWing"),
  diffOn: effect("diffOn"),
  diffMid: effect("diffMid"),
  diffOff: effect("diffOff"),
  diffPower: effect("diffPower"),
  diffCoast: effect("diffCoast"),
  engineBraking: effect("engineBraking"),
  camberFront: effect("camberFront"),
  camberRear: effect("camberRear"),
  casterFront: effect("casterFront"),
  toeFront: effect("toeFront"),
  toeRear: effect("toeRear"),
  springFront: effect("springFront"),
  springRear: effect("springRear"),
  arbFront: effect("arbFront"),
  arbRear: effect("arbRear"),
  rideFront: effect("rideFront"),
  rideRear: effect("rideRear"),
  brakePressure: effect("brakePressure"),
  bias: effect("bias"),
  migration: effect("migration"),
  coldPsi: effect("coldPsi"),
  blankets: effect("blankets"),
  tc: effect("tc"),
  tc2: effect("tc2"),
  abs: effect("abs"),
  map: effect("map"),
  steerRatio: effect("steerRatio"),
  wheelRateFront: effect("wheelRateFront"),
  wheelRateRear: effect("wheelRateRear"),
  bumpStopRate: effect("bumpStopRate"),
  bumpStopRange: effect("bumpStopRange"),
  preload: effect("preload"),
  bump: effect("bump"),
  fastBump: effect("fastBump"),
  rebound: effect("rebound"),
  fastRebound: effect("fastRebound"),
  ductFront: effect("ductFront"),
  ductRear: effect("ductRear"),
  radiator: effect("radiator"),
  gearSet: effect("gearSet"),
  finalDrive: effect("finalDrive"),
  rearSprocket: effect("rearSprocket"),
  turboBoost: effect("turboBoost"),
  awdCentreLock: effect("awdCentreLock"),
  frontTorsionBar: effect("frontTorsionBar"),
  frontTrackWidth: effect("frontTrackWidth"),
  rearTrackWidth: effect("rearTrackWidth"),
  heaveSpring: effect("heaveSpring"),
  heavePacker: effect("heavePacker"),
  cornerPacker: effect("cornerPacker"),
  tcSlipAngle: effect("tcSlipAngle"),
  motorDeploy: effect("motorDeploy"),
  regen: effect("regen"),
  fuel: effect("fuel"),
} satisfies Record<string, SetupEffect>;

export const ENGINE_MAP_LABELS: readonly string[] = Object.defineProperties(["", "1 · Max", "2 · Race", "3 · Smooth", "4 · Lean", "5 · Save"], {
  1: { get: () => tx("game.setupSheet.engineMapMax"), enumerable: true },
  2: { get: () => tx("game.setupSheet.engineMapRace"), enumerable: true },
  3: { get: () => tx("game.setupSheet.engineMapSmooth"), enumerable: true },
  4: { get: () => tx("game.setupSheet.engineMapLean"), enumerable: true },
  5: { get: () => tx("game.setupSheet.engineMapSave"), enumerable: true },
});

/** Wing parameter using each car's true click/angle range */
function wingParam(key: "frontWingClicks" | "rearWingClicks", w: WingScale, fallbackLabel: SetupLabel, fx: SetupEffect): SetupParam {
  const format = w.unit === "deg" ? (w.step < 1 ? deg1 : degInt) : int;
  return chassisParam(key, {
    label: w.label ?? fallbackLabel,
    base: w.base,
    perUnit: w.perClick ?? 1,
    min: w.min,
    max: w.max,
    step: w.step,
    format,
    fx,
  });
}

/** Front kingpin caster angle (deg), anchored on the car's true 3D hardpoint caster */
function casterParam(b: CarBaseline, step = 0.2, minusMax = 3, plusMax = 4): SetupParam {
  return chassisParam("casterFrontDeg", {
    label: "frontCaster",
    base: b.casterFrontDeg,
    min: Math.max(0, Number((b.casterFrontDeg - minusMax).toFixed(1))),
    max: Number((b.casterFrontDeg + plusMax).toFixed(1)),
    step,
    format: deg1,
    fx: FX.casterFront,
  });
}

/** Mechanical LSD power & coast lock (%) for cars with adjustable mechanical diff ramps */
function lsdRampParams(b: CarBaseline): SetupParam[] {
  const step = b.diffPowerPct < 15 || b.diffCoastPct < 15 ? 2 : 5;
  return [
    chassisParam("diffPowerPct", {
      label: "diffPower",
      base: b.diffPowerPct,
      min: Math.max(4, b.diffPowerPct - 40),
      max: Math.min(95, b.diffPowerPct + 40),
      step,
      format: pct,
      fx: FX.diffPower,
    }),
    chassisParam("diffCoastPct", {
      label: "diffCoast",
      base: b.diffCoastPct,
      min: Math.max(4, b.diffCoastPct - 40),
      max: Math.min(95, b.diffCoastPct + 40),
      step,
      format: pct,
      fx: FX.diffCoast,
    }),
  ];
}

/** Final drive ratio adjuster for race cars without homologated gear sets */
function finalDriveParam(b: CarBaseline): SetupParam {
  return chassisParam("finalDrivePct", {
    label: "finalDrive",
    base: 0,
    min: -12,
    max: 12,
    step: 1,
    format: (v) => (b.finalDrive * (1 + v / 100)).toFixed(2),
    fx: FX.finalDrive,
  });
}

/** Wastegate boost pressure adjuster (bar) for classic turbo race cars */
function turboBoostParam(cfg: CarPhysicsConfig): SetupParam | null {
  const bar = cfg.engine.turbo?.displayMaxBoostBar ?? 0;
  if (bar <= 0) return null;
  return chassisParam("turboBoostPct", {
    label: "turboBoost",
    base: 0,
    min: -35,
    max: 0,
    step: 5,
    format: (v) => `${(bar * (1 + v / 100)).toFixed(2)} bar`,
    fx: FX.turboBoost,
  });
}

/**
 * Bump and rebound, slow and fast, front and rear: clicks 0–16 with the baseline at 8, each click 5 % of the
 * car's own baseline damping.
 */
const dampers = (): SetupParam[] => {
  const damper = (key: keyof ChassisSetup, label: SetupLabel, fx: SetupEffect) =>
    chassisParam(key, { label, base: 8, perUnit: 1 / 5, min: 0, max: 16, step: 1, format: int, fx });
  return [
    damper("bumpFrontPct", "frontBump", FX.bump),
    damper("bumpRearPct", "rearBump", FX.bump),
    damper("fastBumpFrontPct", "frontFastBump", FX.fastBump),
    damper("fastBumpRearPct", "rearFastBump", FX.fastBump),
    damper("reboundFrontPct", "frontRebound", FX.rebound),
    damper("reboundRearPct", "rearRebound", FX.rebound),
    damper("fastReboundFrontPct", "frontFastRebound", FX.fastRebound),
    damper("fastReboundRearPct", "rearFastRebound", FX.fastRebound),
  ];
};

/**
 * A third element's packer: its gap from static ride, 1 to 80 mm, or up to the car's own gap where that sits higher (the
 * Oreca 07's rear packer, 82 mm up)
 */
function packerParam(key: "heavePackerFrontMm" | "heavePackerRearMm", label: SetupLabel, gapM: number): SetupParam {
  const base = Math.round(1000 * gapM);
  return chassisParam(key, { label, base, min: 1, max: Math.max(80, base), step: 1, format: mm, fx: FX.heavePacker });
}

const pctOf = (key: keyof ChassisSetup, label: SetupLabel, fx: SetupEffect) =>
  chassisParam(key, { label, base: 0, min: -100, max: 100, step: CHASSIS_LIMITS[key].step, format: signedPct, fx });

const rateParam = (key: keyof ChassisSetup, label: SetupLabel, baseNmm: number, fx: SetupEffect) =>
  chassisParam(key, { label, base: 0, min: -100, max: 100, step: CHASSIS_LIMITS[key].step, format: (v) => `${Math.round(baseNmm * (1 + v / 100))} N/mm`, fx });

/**
 * Electronics page parameters:
 * - When `assistPreset === "pro"`, only shows the electronics the real car actually has (factory TC, factory ABS,
 *   real ECU engine maps, hybrid deploy/regen dials). Cars with none omit the Electronics tab completely on Pro.
 * - When `assistPreset` is `"semi_pro"`, `"assisted"`, or omitted (for clamping/sharing setups across presets),
 *   assist-permitted TC/ABS dials remain available alongside the car's own electronics.
 */
function electronicsParams(vehicle: VehicleModelId, assistPreset?: AssistPreset): SetupParam[] {
  const cfg = CONFIGS[vehicle];
  const dials = cfg.hybridDials;
  const factory = factoryProAids(vehicle);
  const pro = assistPreset === "pro";
  const showTc = !pro || factory.tc;
  const showAbs = !pro || factory.abs;
  const showMap = ENGINE_MAP_CARS.has(vehicle);
  const off = (v: number) => (v === 0 ? tx("game.setupSheet.dialOff") : int(v));
  const params: SetupParam[] = [];
  if (showTc) {
    params.push(
      tunerParam("tcLevel", { label: TC_SLIP_ANGLE_CARS.has(vehicle) ? "tcSlip" : "tc1", base: factory.tc ? factory.tcLevel : 5, min: 0, max: 12, step: 1, format: off, fx: FX.tc }),
      tunerParam("tc2Level", { label: TC_SLIP_ANGLE_CARS.has(vehicle) ? "tcCut" : "tc2", base: 6, min: 1, max: 12, step: 1, format: int, fx: FX.tc2 })
    );
    if (TC_SLIP_ANGLE_CARS.has(vehicle)) {
      params.push(tunerParam("tcSlipAngleLevel", { label: "tcSlipAngle", base: 10, min: 0, max: 12, step: 1, format: off, fx: FX.tcSlipAngle }));
    }
  }
  if (showAbs) {
    params.push(tunerParam("absLevel", { label: "abs", base: factory.abs ? factory.absLevel : 5, min: 0, max: 12, step: 1, format: off, fx: FX.abs }));
  }
  if (showMap) {
    params.push(tunerParam("engineMap", { label: "engineMap", base: 2, min: 1, max: 5, step: 1, format: (v) => ENGINE_MAP_LABELS[v] ?? int(v), fx: FX.map }));
  }
  if (dials) {
    params.push(
      tunerParam("motorDeployKw", {
        label: "motorDeployment",
        base: dials.deployStepsKw[dials.defaultDeployIndex],
        min: Math.min(...dials.deployStepsKw),
        max: Math.max(...dials.deployStepsKw),
        step: 10,
        format: (v) => `${Math.round(v)} kW`,
        fx: FX.motorDeploy,
      }),
      tunerParam("regenKw", {
        label: "regeneration",
        base: dials.regenStepsKw[dials.defaultRegenIndex],
        min: Math.min(...dials.regenStepsKw),
        max: Math.max(...dials.regenStepsKw),
        step: 10,
        format: (v) => `${Math.round(v)} kW`,
        fx: FX.regen,
      })
    );
  }
  return params;
}

function electronicsGroup(vehicle: VehicleModelId, assistPreset?: AssistPreset): SetupGroup[] {
  const params = electronicsParams(vehicle, assistPreset);
  if (assistPreset === "pro" && params.length === 0) return [];
  return [
    {
      id: "electronics",
      get label() { return tx("game.setupGroups.electronics"); },
      get short() { return tx("game.setupGroups.electronicsShort"); },
      extras: ["assists"],
      params,
    },
  ];
}

/** One cold pressure per tyre (a real car's pressures are set wheel by wheel) */
const tyrePressures = (r: TyreRanges, d: TyreSetup): SetupParam[] =>
  (
    [
      ["fl", "psiFL", "frontLeftPressure"],
      ["fr", "psiFR", "frontRightPressure"],
      ["rl", "psiRL", "rearLeftPressure"],
      ["rr", "psiRR", "rearRightPressure"],
    ] as const
  ).map(([k, key, label]) =>
    tyreParam(key, label, r.pressurePsi, d.coldPressurePsi[k], (t) => t.coldPressurePsi[k], (t, v) => ({ ...t, coldPressurePsi: { ...t.coldPressurePsi, [k]: v } }), psi, FX.coldPsi)
  );

const cambers = (r: TyreRanges, d: TyreSetup, includeRear = true): SetupParam[] => [
  ...(r.camberFrontDeg.max > r.camberFrontDeg.min
    ? [tyreParam("camberFront", "frontCamber", r.camberFrontDeg, d.camberDeg.front, (t) => t.camberDeg.front, (t, v) => ({ ...t, camberDeg: { ...t.camberDeg, front: v } }), camber, FX.camberFront, true)]
    : []),
  ...(includeRear && r.camberRearDeg.max > r.camberRearDeg.min
    ? [tyreParam("camberRear", "rearCamber", r.camberRearDeg, d.camberDeg.rear, (t) => t.camberDeg.rear, (t, v) => ({ ...t, camberDeg: { ...t.camberDeg, rear: v } }), camber, FX.camberRear, true)]
    : []),
];

/**
 * Tyre blankets, on or off: the car's own way unless the player picks (a car raced on blankets has them on; others off).
 */
const blanketParam = (vehicle: VehicleModelId): SetupParam => {
  const cfg = CONFIGS[vehicle];
  const base = vehicle === "lc26" || racesOnBlankets(cfg.tyreCompounds[cfg.compoundSlots.soft]!.pressureData) ? 1 : 0;
  return {
    id: "tyreBlankets",
    get label() { return tx("game.setupSheet.tyreBlankets"); },
    min: 0,
    max: 1,
    step: 1,
    base,
    get: (st) => (st.chassis.tyreBlankets === 0 ? base : st.chassis.tyreBlankets > 0 ? 1 : 0),
    set: (st, v) => ({ ...st, chassis: { ...st.chassis, tyreBlankets: Math.round(v) === base ? 0 : Math.round(v) >= 1 ? 1 : -1 } }),
    format: (v) => (v >= 1 ? tx("game.setupSheet.blanketsOn") : tx("game.setupSheet.blanketsOff")),
    fx: FX.blankets,
    writes: "chassis",
    toggle: true,
  };
};

/** Starting fuel (kg on F1 cars, litres + kg on closed-wheel cars and kart) */
const fuelGroup = (vehicle: VehicleModelId): SetupGroup => {
  const f = FUEL_LOAD[vehicle];
  const litres = SETUP_CLASS[vehicle] !== "f1";
  const format = (v: number) => (litres ? `${Math.round(v / FUEL_KG_PER_L)} L · ${v < 10 ? v.toFixed(1) : Math.round(v)} kg` : `${Math.round(v)} kg`);
  const step = vehicle === "ka100" ? 0.5 : 1;
  return {
    id: "fuel",
    get label() { return tx("game.setupGroups.fuel"); },
    get short() { return tx("game.setupGroups.fuelShort"); },
    params: [chassisParam("fuelDeltaKg", { label: "startingFuel", base: f.defaultKg, min: f.minKg, max: f.maxKg, step, format, fx: FX.fuel })],
  };
};

/** Brake bias parameter using each car's own baseline, range and adjuster step */
function brakeBiasParam(vehicle: VehicleModelId, b: CarBaseline, defaultRange: readonly [number, number]): SetupParam {
  const cfg = CONFIGS[vehicle];
  const step = cfg.brakes.ebbStep && cfg.brakes.ebbStep < 0.005 ? Number((cfg.brakes.ebbStep * 100).toFixed(2)) : 0.5;
  return tunerParam("brakeBiasPct", {
    label: SETUP_CLASS[vehicle] === "f1" ? "frontBrakeBias" : "brakeBias",
    base: b.brakeBiasPct ?? 60,
    min: b.brakeBiasRangePct?.[0] ?? defaultRange[0],
    max: b.brakeBiasRangePct?.[1] ?? defaultRange[1],
    step,
    format: (v) => `${v.toFixed(1)}%`,
    fx: FX.bias,
  });
}

/**
 * How far below its baseline a formula car's garage lowers each axle (mm): 8 at the front and 10 at the rear, unless
 * the car's floor says less. The LC26 runs its plank a few mm off the road at its baseline (Lc26Tune.ts RIDE_HEIGHT):
 * over a lap after the first at five circuits, 5 mm lower puts it on the road for 0.5 to 12 s and wears it some 0.005
 * to 0.09 mm, 8 mm lower for 6 to 31 s and up to 0.3 mm, a plank worn through its allowance well inside a race. Real
 * teams set their heights by that wear, so its garage stops at 5 mm [tuned: the plank's time on the road and its work
 * over laps of the Red Bull Ring, Sebring, Las Vegas, Monaco and Rwanda against the garage's heights]
 */
const RIDE_LOWEST_MM: Partial<Record<VehicleModelId, { front: number; rear: number }>> = {
  lc26: { front: 5, rear: 5 },
};

/** The F1 sheet: modern 2025/2026 F1 and 2007 V8 F1 */
function f1Sheet(vehicle: VehicleModelId, b: CarBaseline, r: TyreRanges, d: TyreSetup, assistPreset?: AssistPreset): SetupGroup[] {
  const cfg = CONFIGS[vehicle];
  const lowest = RIDE_LOWEST_MM[vehicle] ?? { front: 8, rear: 10 };
  const susp = cfg.suspensions;
  const hasThird = susp.front.heave.rate > 0 || susp.rear.heave.rate > 0;
  const hasBbw = cfg.brakes.brakeByWire !== false;
  const hasThreePhaseDiff = cfg.differential.threePhase === true;
  const fw = b.frontWing ?? F1_MODERN_WING;
  const rw = b.rearWing ?? F1_MODERN_WING;
  return [
    {
      id: "aero",
      get label() { return tx("game.setupGroups.aerodynamics"); },
      get short() { return tx("game.setupGroups.aerodynamicsShort"); },
      extras: ["aeroPackage"],
      params: [
        wingParam("frontWingClicks", fw, "frontWing", FX.frontWing),
        wingParam("rearWingClicks", rw, "rearWing", FX.rearWing),
        ...(cfg.aero.cooling
          ? [chassisParam("radiatorTapeSteps", { label: "radiatorOpening", base: 3, min: 1, max: 7, step: 1, format: int, fx: FX.radiator })]
          : []),
      ],
    },
    {
      id: "transmission",
      get label() { return tx("game.setupGroups.transmission"); },
      get short() { return tx("game.setupGroups.transmissionShort"); },
      params: [
        tunerParam("diffExit", { label: "diffOnThrottle", base: 5, min: 1, max: 12, step: 1, format: diffPct, fx: FX.diffOn }),
        ...(hasThreePhaseDiff
          ? [tunerParam("diffMid", { label: "diffMidCorner", base: 5, min: 1, max: 12, step: 1, format: diffPct, fx: FX.diffMid })]
          : []),
        tunerParam("diffEntry", { label: "diffOffThrottle", base: 3, min: 1, max: 12, step: 1, format: diffPct, fx: FX.diffOff }),
        ...(vehicle === "f1-2007"
          ? [chassisParam("diffPreloadNm", { label: "diffPreload", base: b.diffPreloadNm, min: 5, max: 120, step: 5, format: (v) => `${Math.round(v)} Nm`, fx: FX.preload })]
          : []),
        chassisParam("engineBrakingPct", { label: "engineBraking", base: 100, min: 50, max: 100, step: 5, format: pct, fx: FX.engineBraking }),
      ],
    },
    {
      id: "geometry",
      get label() { return tx("game.setupGroups.suspensionGeometry"); },
      get short() { return tx("game.setupGroups.suspensionGeometryShort"); },
      params: [
        ...cambers(r, d),
        chassisParam("toeFrontDeg", { label: "frontToe", base: b.toeFrontDeg, min: -0.5, max: 0.3, step: 0.01, format: toe, fx: FX.toeFront }),
        chassisParam("toeRearDeg", { label: "rearToe", base: b.toeRearDeg, min: -0.1, max: 0.5, step: 0.01, format: toe, fx: FX.toeRear }),
        casterParam(b, 0.2, 2, 3),
      ],
    },
    {
      id: "suspension",
      get label() { return tx("game.setupGroups.suspension"); },
      get short() { return tx("game.setupGroups.suspensionShort"); },
      params: [
        chassisParam("springFrontPct", { label: "frontSuspension", base: 21, perUnit: 1 / 1.5, min: 1, max: 41, step: 1, format: int, fx: FX.springFront }),
        chassisParam("springRearPct", { label: "rearSuspension", base: 21, perUnit: 1 / 1.5, min: 1, max: 41, step: 1, format: int, fx: FX.springRear }),
        chassisParam("arbFrontPct", { label: "frontAntiRollBar", base: 11, perUnit: 1 / 5, min: 1, max: 21, step: 1, format: int, fx: FX.arbFront }),
        chassisParam("arbRearPct", { label: "rearAntiRollBar", base: 11, perUnit: 1 / 5, min: 1, max: 21, step: 1, format: int, fx: FX.arbRear }),
        chassisParam("rideHeightFrontMm", { label: "frontRideHeight", base: Math.round(b.rideFrontMm), min: Math.round(b.rideFrontMm) - lowest.front, max: Math.round(b.rideFrontMm) + 10, step: 1, format: mm, fx: FX.rideFront }),
        chassisParam("rideHeightRearMm", { label: "rearRideHeight", base: Math.round(b.rideRearMm), min: Math.round(b.rideRearMm) - lowest.rear, max: Math.round(b.rideRearMm) + 15, step: 1, format: mm, fx: FX.rideRear }),
        ...(hasThird
          ? [
              pctOf("heaveSpringFrontPct", "frontThirdSpring", FX.heaveSpring),
              pctOf("heaveSpringRearPct", "rearThirdSpring", FX.heaveSpring),
              packerParam("heavePackerFrontMm", "frontThirdPacker", susp.front.heave.packerGap),
              packerParam("heavePackerRearMm", "rearThirdPacker", susp.rear.heave.packerGap),
            ]
          : []),
      ],
    },
    {
      id: "dampers",
      get label() { return tx("game.setupGroups.dampers"); },
      get short() { return tx("game.setupGroups.dampersShort"); },
      params: dampers(),
    },
    {
      id: "brakes",
      get label() { return tx("game.setupGroups.brakes"); },
      get short() { return tx("game.setupGroups.brakesShort"); },
      params: [
        chassisParam("brakePowerPct", { label: "brakePressure", base: 100, min: 80, max: 100, step: 1, format: pct, fx: FX.brakePressure }),
        brakeBiasParam(vehicle, b, [50, 70]),
        // Electronic brake migration only on BBW modern F1 cars (never mechanical-balance F1 2007)
        ...(hasBbw
          ? [tunerParam("brakeMigrationPct", { label: "brakeMigration", base: Number(((cfg.brakes.migration?.amount ?? 0.025) * 100).toFixed(1)), min: 0, max: 6, step: 0.5, format: (v) => `${v.toFixed(1)}%`, fx: FX.migration })]
          : []),
        chassisParam("brakeDuctFront", { label: "frontBrakeDucts", base: 3, min: 0, max: 6, step: 1, format: int, fx: FX.ductFront }),
        chassisParam("brakeDuctRear", { label: "rearBrakeDucts", base: 3, min: 0, max: 6, step: 1, format: int, fx: FX.ductRear }),
      ],
    },
    {
      id: "tyres",
      get label() { return tx("game.setupGroups.tyres"); },
      get short() { return tx("game.setupGroups.tyresShort"); },
      extras: ["compound", "liveTyres"],
      params: [blanketParam(vehicle), ...tyrePressures(r, d)],
    },
    ...electronicsGroup(vehicle, assistPreset),
    fuelGroup(vehicle),
  ];
}

/** Safe corner packer slider (allows reducing factory packers to 0 mm while never exceeding bump stop range minus 4 mm) */
function cornerPackerParam(key: "cornerPackerFrontMm" | "cornerPackerRearMm", label: SetupLabel, baseMm: number, bumpStopRangeMm: number): SetupParam {
  const maxSafe = Math.max(baseMm, Math.min(60, Math.round(bumpStopRangeMm) - 4));
  return chassisParam(key, {
    label,
    base: baseMm,
    min: 0,
    max: maxSafe,
    step: 1,
    format: mm,
    fx: FX.cornerPacker,
  });
}

/** The GT3 & Modern Prototype sheet (AMG GT3 / M4 GT3, BMW M6 GT3, LC-LMDH, MTR 496R, Zonda C12R) */
function gt3Sheet(vehicle: VehicleModelId, b: CarBaseline, r: TyreRanges, d: TyreSetup, assistPreset?: AssistPreset): SetupGroup[] {
  const cfg = CONFIGS[vehicle];
  const susp = cfg.suspensions;
  const hasThird = susp.front.heave.rate > 0 || susp.rear.heave.rate > 0;
  const rearBrakesOnly = cfg.brakes.front_bias < 0.05;
  const hasCornerPackers = CORNER_PACKER_CARS.has(vehicle);
  const preloadOnlyDiff = HOMOLOGATED_PRELOAD_ONLY_DIFF.has(vehicle);
  const frontPackerBase = Math.round(1000 * (susp.front.bumpStop.packerGap ?? 0));
  const rearPackerBase = Math.round(1000 * (susp.rear.bumpStop.packerGap ?? 0));
  return [
    {
      id: "tyres",
      get label() { return tx("game.setupGroups.tyres"); },
      get short() { return tx("game.setupGroups.tyresShort"); },
      extras: ["compound", "liveTyres"],
      params: [
        blanketParam(vehicle),
        ...tyrePressures(r, d),
        chassisParam("toeFrontDeg", { label: "frontToe", base: b.toeFrontDeg, min: -0.4, max: 0.4, step: 0.01, format: toe, fx: FX.toeFront }),
        chassisParam("toeRearDeg", { label: "rearToe", base: b.toeRearDeg, min: -0.4, max: 0.4, step: 0.01, format: toe, fx: FX.toeRear }),
        ...cambers(r, d),
        casterParam(b, 0.2, 3, 4),
      ],
    },
    ...electronicsGroup(vehicle, assistPreset),
    {
      id: "mechanical",
      get label() { return tx("game.setupGroups.mechanicalGrip"); },
      get short() { return tx("game.setupGroups.mechanicalGripShort"); },
      params: [
        arbParam("arbFrontPct", "frontAntiRollBar", susp.front.allowNoArb === true, FX.arbFront),
        arbParam("arbRearPct", "rearAntiRollBar", susp.rear.allowNoArb === true, FX.arbRear),
        chassisParam("brakePowerPct", { label: "brakePower", base: 100, min: 80, max: 100, step: 1, format: pct, fx: FX.brakePressure }),
        ...(rearBrakesOnly ? [] : [brakeBiasParam(vehicle, b, [56, 78])]),
        ...(cfg.brakes.brakeByWire !== false && cfg.brakes.migration
          ? [tunerParam("brakeMigrationPct", { label: "brakeMigration", base: Number((cfg.brakes.migration.amount * 100).toFixed(1)), min: 0, max: 3, step: 0.1, format: (v) => `${v.toFixed(1)}%`, fx: FX.migration })]
          : []),
        chassisParam("steerRatioDelta", { label: "steeringRatio", base: b.steerRatio, min: Math.min(10, b.steerRatio), max: Math.max(16, b.steerRatio), step: 0.2, format: (v) => v.toFixed(1), fx: FX.steerRatio }),
        rateParam("springFrontPct", "frontWheelRate", b.wheelRateFrontNmm, FX.wheelRateFront),
        rateParam("springRearPct", "rearWheelRate", b.wheelRateRearNmm, FX.wheelRateRear),
        rateParam("bumpStopRateFrontPct", "frontBumpStopRate", b.bumpStopRateFrontNmm, FX.bumpStopRate),
        rateParam("bumpStopRateRearPct", "rearBumpStopRate", b.bumpStopRateRearNmm, FX.bumpStopRate),
        chassisParam("bumpStopRangeFrontMm", { label: "frontBumpStopRange", base: Math.round(b.bumpStopRangeFrontMm), min: 5, max: Math.max(70, Math.round(b.bumpStopRangeFrontMm) + 10), step: 1, format: mm, fx: FX.bumpStopRange }),
        chassisParam("bumpStopRangeRearMm", { label: "rearBumpStopRange", base: Math.round(b.bumpStopRangeRearMm), min: 5, max: Math.max(70, Math.round(b.bumpStopRangeRearMm) + 10), step: 1, format: mm, fx: FX.bumpStopRange }),
        chassisParam("diffPreloadNm", { label: "diffPreload", base: b.diffPreloadNm, min: Math.min(20, b.diffPreloadNm), max: 300, step: 10, format: (v) => `${Math.round(v)} Nm`, fx: FX.preload }),
        // Prototypes tune LSD power/coast ramps; FIA GT3 homologates ramp angles and only adjusts preload
        ...(preloadOnlyDiff ? [] : lsdRampParams(b)),
        ...(hasCornerPackers
          ? [
              cornerPackerParam("cornerPackerFrontMm", "frontCornerPackers", frontPackerBase, b.bumpStopRangeFrontMm),
              cornerPackerParam("cornerPackerRearMm", "rearCornerPackers", rearPackerBase, b.bumpStopRangeRearMm),
            ]
          : []),
        ...(cfg.gearSets && cfg.gearSets.length > 1
          ? [
              chassisParam("gearRatioSet", {
                label: "gearSet",
                base: 0,
                min: 0,
                max: cfg.gearSets.length - 1,
                step: 1,
                format: (v) => cfg.gearSets?.[Math.round(v)]?.label ?? int(v),
                fx: FX.gearSet,
              }),
            ]
          : !preloadOnlyDiff
            ? [finalDriveParam(b)]
            : []),
      ],
    },
    ...(hasThird
      ? [
          {
            id: "third",
            get label() { return tx("game.setupGroups.thirdElements"); },
            get short() { return tx("game.setupGroups.thirdElementsShort"); },
            params: [
              pctOf("heaveSpringFrontPct", "frontThirdSpring", FX.heaveSpring),
              pctOf("heaveSpringRearPct", "rearThirdSpring", FX.heaveSpring),
              packerParam("heavePackerFrontMm", "frontThirdPacker", susp.front.heave.packerGap),
              packerParam("heavePackerRearMm", "rearThirdPacker", susp.rear.heave.packerGap),
              pctOf("heaveBumpFrontPct", "frontThirdBump", FX.bump),
              pctOf("heaveBumpRearPct", "rearThirdBump", FX.bump),
              pctOf("heaveFastBumpFrontPct", "frontThirdFastBump", FX.fastBump),
              pctOf("heaveFastBumpRearPct", "rearThirdFastBump", FX.fastBump),
              pctOf("heaveReboundFrontPct", "frontThirdRebound", FX.rebound),
              pctOf("heaveReboundRearPct", "rearThirdRebound", FX.rebound),
              pctOf("heaveFastReboundFrontPct", "frontThirdFastRebound", FX.fastRebound),
              pctOf("heaveFastReboundRearPct", "rearThirdFastRebound", FX.fastRebound),
            ],
          } satisfies SetupGroup,
        ]
      : []),
    {
      id: "dampers",
      get label() { return tx("game.setupGroups.dampers"); },
      get short() { return tx("game.setupGroups.dampersShort"); },
      params: dampers(),
    },
    {
      id: "aero",
      get label() { return tx("game.setupGroups.aero"); },
      get short() { return tx("game.setupGroups.aeroShort"); },
      extras: ["aeroPackage"],
      params: [
        chassisParam("rideHeightFrontMm", { label: "frontRideHeight", base: Math.round(b.rideFrontMm), min: Math.round(b.rideFrontMm) - 15, max: Math.round(b.rideFrontMm) + 15, step: 1, format: mm, fx: FX.rideFront }),
        chassisParam("rideHeightRearMm", { label: "rearRideHeight", base: Math.round(b.rideRearMm), min: Math.round(b.rideRearMm) - 15, max: Math.round(b.rideRearMm) + 15, step: 1, format: mm, fx: FX.rideRear }),
        ...(b.frontWing && WING_CLICK_DEG[vehicle].front > 0 ? [wingParam("frontWingClicks", b.frontWing, "frontWing", FX.frontWing)] : []),
        ...(b.rearWing && WING_CLICK_DEG[vehicle].rear > 0 ? [wingParam("rearWingClicks", b.rearWing, "rearWing", FX.rearWing)] : []),
        chassisParam("brakeDuctFront", { label: "frontBrakeDucts", base: 3, min: 0, max: 6, step: 1, format: int, fx: FX.ductFront }),
        chassisParam("brakeDuctRear", { label: "rearBrakeDucts", base: 3, min: 0, max: 6, step: 1, format: int, fx: FX.ductRear }),
        ...(cfg.aero.cooling
          ? [chassisParam("radiatorTapeSteps", { label: "radiatorOpening", base: 3, min: 1, max: 7, step: 1, format: int, fx: FX.radiator })]
          : []),
      ],
    },
    fuelGroup(vehicle),
  ];
}

/** Classic race cars (1966–1998): mechanical suspension, LSD ramps, final drive, classic turbo boost & AWD split */
function classicSheet(vehicle: VehicleModelId, b: CarBaseline, r: TyreRanges, d: TyreSetup, assistPreset?: AssistPreset): SetupGroup[] {
  const cfg = CONFIGS[vehicle];
  const susp = cfg.suspensions;
  const boost = TURBO_BOOST_CARS.has(vehicle) ? turboBoostParam(cfg) : null;
  return [
    {
      id: "tyres",
      get label() { return tx("game.setupGroups.tyres"); },
      get short() { return tx("game.setupGroups.tyresShort"); },
      extras: ["compound", "liveTyres"],
      params: [
        blanketParam(vehicle),
        ...tyrePressures(r, d),
        ...cambers(r, d),
        chassisParam("toeFrontDeg", { label: "frontToe", base: b.toeFrontDeg, min: -0.4, max: 0.4, step: 0.01, format: toe, fx: FX.toeFront }),
        chassisParam("toeRearDeg", { label: "rearToe", base: b.toeRearDeg, min: -0.4, max: 0.4, step: 0.01, format: toe, fx: FX.toeRear }),
        casterParam(b, 0.2, 3, 4),
      ],
    },
    {
      id: "chassis",
      get label() { return tx("game.setupGroups.chassis"); },
      get short() { return tx("game.setupGroups.chassisShort"); },
      params: [
        rateParam("springFrontPct", "frontWheelRate", b.wheelRateFrontNmm, FX.wheelRateFront),
        rateParam("springRearPct", "rearWheelRate", b.wheelRateRearNmm, FX.wheelRateRear),
        arbParam("arbFrontPct", "frontAntiRollBar", susp.front.allowNoArb === true, FX.arbFront),
        arbParam("arbRearPct", "rearAntiRollBar", susp.rear.allowNoArb === true, FX.arbRear),
        chassisParam("rideHeightFrontMm", { label: "frontRideHeight", base: Math.round(b.rideFrontMm), min: Math.round(b.rideFrontMm) - 15, max: Math.round(b.rideFrontMm) + 15, step: 1, format: mm, fx: FX.rideFront }),
        chassisParam("rideHeightRearMm", { label: "rearRideHeight", base: Math.round(b.rideRearMm), min: Math.round(b.rideRearMm) - 15, max: Math.round(b.rideRearMm) + 15, step: 1, format: mm, fx: FX.rideRear }),
        rateParam("bumpStopRateFrontPct", "frontBumpStopRate", b.bumpStopRateFrontNmm, FX.bumpStopRate),
        rateParam("bumpStopRateRearPct", "rearBumpStopRate", b.bumpStopRateRearNmm, FX.bumpStopRate),
        chassisParam("bumpStopRangeFrontMm", { label: "frontBumpStopRange", base: Math.round(b.bumpStopRangeFrontMm), min: 5, max: Math.max(70, Math.round(b.bumpStopRangeFrontMm) + 10), step: 1, format: mm, fx: FX.bumpStopRange }),
        chassisParam("bumpStopRangeRearMm", { label: "rearBumpStopRange", base: Math.round(b.bumpStopRangeRearMm), min: 5, max: Math.max(70, Math.round(b.bumpStopRangeRearMm) + 10), step: 1, format: mm, fx: FX.bumpStopRange }),
      ],
    },
    {
      id: "dampers",
      get label() { return tx("game.setupGroups.dampers"); },
      get short() { return tx("game.setupGroups.dampersShort"); },
      params: dampers(),
    },
    {
      id: "drivetrain",
      get label() { return tx("game.setupGroups.drivetrain"); },
      get short() { return tx("game.setupGroups.drivetrainShort"); },
      params: [
        ...lsdRampParams(b),
        chassisParam("diffPreloadNm", { label: "diffPreload", base: b.diffPreloadNm, min: Math.min(5, b.diffPreloadNm), max: 250, step: 5, format: (v) => `${Math.round(v)} Nm`, fx: FX.preload }),
        ...(cfg.awd
          ? [pctOf("awdCentreLockPct", "awdCentreLock", FX.awdCentreLock)]
          : []),
        ...(boost ? [boost] : []),
        finalDriveParam(b),
        ...(b.engineBrakingPct !== undefined
          ? [chassisParam("engineBrakingPct", { label: "engineBraking", base: b.engineBrakingPct, perUnit: b.engineBrakingPct / 100, min: 25, max: 100, step: 5, format: pct, fx: FX.engineBraking })]
          : []),
      ],
    },
    {
      id: "brakesAero",
      get label() { return tx("game.setupGroups.brakesAero"); },
      get short() { return tx("game.setupGroups.brakesAeroShort"); },
      extras: ["aeroPackage"],
      params: [
        chassisParam("brakePowerPct", { label: "brakePower", base: 100, min: 80, max: 100, step: 1, format: pct, fx: FX.brakePressure }),
        brakeBiasParam(vehicle, b, [48, 80]),
        chassisParam("brakeDuctFront", { label: "frontBrakeDucts", base: 3, min: 0, max: 6, step: 1, format: int, fx: FX.ductFront }),
        chassisParam("brakeDuctRear", { label: "rearBrakeDucts", base: 3, min: 0, max: 6, step: 1, format: int, fx: FX.ductRear }),
        ...(b.frontWing && WING_CLICK_DEG[vehicle].front > 0 ? [wingParam("frontWingClicks", b.frontWing, "frontWing", FX.frontWing)] : []),
        ...(b.rearWing && WING_CLICK_DEG[vehicle].rear > 0 ? [wingParam("rearWingClicks", b.rearWing, "rearWing", FX.rearWing)] : []),
      ],
    },
    ...electronicsGroup(vehicle, assistPreset),
    fuelGroup(vehicle),
  ];
}

/** Production road cars (Suzuki Liana 1.6, VW Scirocco GTX 16V): pressures, factory alignment, fuel (and Liana factory ABS) */
function roadSheet(vehicle: VehicleModelId, b: CarBaseline, r: TyreRanges, d: TyreSetup, assistPreset?: AssistPreset): SetupGroup[] {
  return [
    {
      id: "tyres",
      get label() { return tx("game.setupGroups.tyres"); },
      get short() { return tx("game.setupGroups.tyresShort"); },
      extras: ["compound", "liveTyres"],
      params: [
        blanketParam(vehicle),
        ...tyrePressures(r, d),
        ...cambers(r, d),
        chassisParam("toeFrontDeg", { label: "frontToe", base: b.toeFrontDeg, min: -0.3, max: 0.3, step: 0.01, format: toe, fx: FX.toeFront }),
        chassisParam("toeRearDeg", { label: "rearToe", base: b.toeRearDeg, min: -0.2, max: 0.4, step: 0.01, format: toe, fx: FX.toeRear }),
      ],
    },
    ...electronicsGroup(vehicle, assistPreset),
    fuelGroup(vehicle),
  ];
}

/** KA100 Senior sprint kart: tyre pressures, front camber/toe/caster pills, torsion bar, track widths, spindle/cassette ride height, rear sprocket */
function kartSheet(vehicle: VehicleModelId, b: CarBaseline, r: TyreRanges, d: TyreSetup, assistPreset?: AssistPreset): SetupGroup[] {
  const baseTeeth = Math.round(b.finalDrive * 10); // 84T on a 10T engine sprocket
  return [
    {
      id: "tyres",
      get label() { return tx("game.setupGroups.tyres"); },
      get short() { return tx("game.setupGroups.tyresShort"); },
      extras: ["compound", "liveTyres"],
      params: [
        blanketParam(vehicle),
        ...tyrePressures(r, d),
        // Front eccentric kingpin pills only (solid live rear axle has fixed 0° camber and 0° toe)
        ...cambers(r, d, false),
        chassisParam("toeFrontDeg", { label: "frontToe", base: b.toeFrontDeg, min: -0.5, max: 0.5, step: 0.05, format: toe, fx: FX.toeFront }),
        casterParam(b, 0.5, 4, 4),
      ],
    },
    {
      id: "chassis",
      get label() { return tx("game.setupGroups.chassis"); },
      get short() { return tx("game.setupGroups.chassisShort"); },
      params: [
        pctOf("chassisTorsionPct", "frontTorsionBar", FX.frontTorsionBar),
        chassisParam("trackWidthFrontMm", { label: "frontTrackWidth", base: b.trackWidthFrontMm, min: b.trackWidthFrontMm - 20, max: b.trackWidthFrontMm + 20, step: 2, format: mm, fx: FX.frontTrackWidth }),
        chassisParam("trackWidthRearMm", { label: "rearTrackWidth", base: b.trackWidthRearMm, min: b.trackWidthRearMm - 30, max: b.trackWidthRearMm + 30, step: 5, format: mm, fx: FX.rearTrackWidth }),
        chassisParam("rideHeightFrontMm", { label: "frontRideHeight", base: Math.round(b.rideFrontMm), min: Math.round(b.rideFrontMm) - 6, max: Math.round(b.rideFrontMm) + 6, step: 2, format: mm, fx: FX.rideFront }),
        chassisParam("rideHeightRearMm", { label: "rearRideHeight", base: Math.round(b.rideRearMm), min: Math.round(b.rideRearMm) - 6, max: Math.round(b.rideRearMm) + 6, step: 2, format: mm, fx: FX.rideRear }),
        chassisParam("brakePowerPct", { label: "brakePressure", base: 100, min: 80, max: 100, step: 1, format: pct, fx: FX.brakePressure }),
      ],
    },
    {
      id: "drivetrain",
      get label() { return tx("game.setupGroups.drivetrain"); },
      get short() { return tx("game.setupGroups.drivetrainShort"); },
      params: [
        // 1 tooth on an 84T sprocket ≈ 1.2 % of final drive (exact 0.2 % step multiple on CHASSIS_LIMITS.finalDrivePct)
        chassisParam("finalDrivePct", {
          label: "rearSprocket",
          base: baseTeeth,
          perUnit: 1 / 1.2,
          min: baseTeeth - 10,
          max: baseTeeth + 10,
          step: 1,
          format: (t) => `${Math.round(t)}T (${(Math.round(t) / 10).toFixed(1)}:1)`,
          fx: FX.rearSprocket,
        }),
      ],
    },
    ...electronicsGroup(vehicle, assistPreset),
    fuelGroup(vehicle),
  ];
}

/** The setup sheet of a car: its authentic class parameters on that car's baseline */
export function setupSheet(
  vehicle: VehicleModelId,
  tyreRanges: TyreRanges,
  tyreDefaults: TyreSetup,
  assistPreset?: AssistPreset
): SetupGroup[] {
  const b = BASELINES[vehicle];
  switch (SETUP_CLASS[vehicle]) {
    case "f1":
      return f1Sheet(vehicle, b, tyreRanges, tyreDefaults, assistPreset);
    case "gt3":
      return gt3Sheet(vehicle, b, tyreRanges, tyreDefaults, assistPreset);
    case "classic":
      return classicSheet(vehicle, b, tyreRanges, tyreDefaults, assistPreset);
    case "road":
      return roadSheet(vehicle, b, tyreRanges, tyreDefaults, assistPreset);
    case "kart":
      return kartSheet(vehicle, b, tyreRanges, tyreDefaults, assistPreset);
  }
}

const DUMMY_TYRE_RANGES: TyreRanges = {
  pressurePsi: { min: 15, max: 35, step: 0.5 },
  camberFrontDeg: { min: -5, max: 0, step: 0.1 },
  camberRearDeg: { min: -5, max: 0, step: 0.1 },
};
const DUMMY_TYRE_SETUP: TyreSetup = {
  coldPressurePsi: { fl: 25, fr: 25, rl: 25, rr: 25 },
  camberDeg: { front: -2, rear: -1.5 },
};

/**
 * Clamps a full garage setup (chassis, tyres, and tuner dials) through a specific car's own setup sheet.
 * Any chassis offset not present on that car's sheet resets to baseline (0), so forged or cross-car setups can
 * never hand the physics engine a value no slider on that car can produce.
 */
export function clampSetupToSheet(
  vehicle: VehicleModelId,
  state: SetupState,
  tyreRanges: TyreRanges,
  tyreDefaults: TyreSetup,
): SetupState {
  const sheet = setupSheet(vehicle, tyreRanges, tyreDefaults);
  const input: SetupState = {
    chassis: { ...DEFAULT_CHASSIS_SETUP, ...state.chassis },
    tyre: state.tyre,
    tuner: state.tuner ?? {},
  };
  let out: SetupState = {
    chassis: { ...DEFAULT_CHASSIS_SETUP },
    tyre: {
      coldPressurePsi: { ...state.tyre.coldPressurePsi },
      camberDeg: { ...state.tyre.camberDeg },
    },
    tuner: {},
  };
  for (const group of sheet) {
    for (const param of group.params) {
      if (param.writes === "tuner") {
        const key = param.id as keyof GarageTuner;
        const rawVal = input.tuner[key];
        if (rawVal === undefined) continue;
        const safe = Number.isFinite(rawVal) ? Math.min(param.max, Math.max(param.min, rawVal)) : param.base;
        out = param.set(out, Number(safe.toFixed(3)));
        continue;
      }
      const v = param.get(input);
      const clamped = Number.isFinite(v) ? Math.min(param.max, Math.max(param.min, v)) : param.base;
      // Snap chassis parameters to real slider steps so between-step values cannot pass through
      const safe =
        param.writes === "chassis" && param.step > 0
          ? Math.min(param.max, Math.max(param.min, Number((param.min + Math.round((clamped - param.min) / param.step) * param.step).toFixed(4))))
          : clamped;
      out = param.set(out, safe);
    }
  }
  // The differential dials the MFD's Car tab turns, on the F1 sheet's cars (the ones with them in the cockpit); any
  // other car's differential is the garage's mechanical setting, and a dial saved for one is dropped
  for (const diffKey of ["diffEntry", "diffMid", "diffExit"] as const) {
    if (SETUP_CLASS[vehicle] !== "f1") {
      if (out.tuner[diffKey] !== undefined) {
        out.tuner = { ...out.tuner };
        delete out.tuner[diffKey];
      }
    } else if (out.tuner[diffKey] === undefined && input.tuner[diffKey] !== undefined && Number.isFinite(input.tuner[diffKey])) {
      out.tuner = { ...out.tuner, [diffKey]: Math.min(12, Math.max(1, Math.round(input.tuner[diffKey]!))) };
    }
  }
  return out;
}

/** Clamps a chassis setup to the exact slider ranges (and available parameters) of `vehicle`'s setup sheet */
export function clampChassisToCarSheet(vehicle: VehicleModelId, chassis: Partial<ChassisSetup>): ChassisSetup {
  return clampSetupToSheet(
    vehicle,
    { chassis: { ...DEFAULT_CHASSIS_SETUP, ...chassis }, tyre: DUMMY_TYRE_SETUP, tuner: {} },
    DUMMY_TYRE_RANGES,
    DUMMY_TYRE_SETUP,
  ).chassis;
}

/** Clamps a partial tuner object to the exact ranges (and available dials) of `vehicle`'s setup sheet */
export function clampTunerToCarSheet(vehicle: VehicleModelId, tuner: Partial<GarageTuner>): GarageTuner {
  return clampSetupToSheet(
    vehicle,
    { chassis: DEFAULT_CHASSIS_SETUP, tyre: DUMMY_TYRE_SETUP, tuner },
    DUMMY_TYRE_RANGES,
    DUMMY_TYRE_SETUP,
  ).tuner;
}
