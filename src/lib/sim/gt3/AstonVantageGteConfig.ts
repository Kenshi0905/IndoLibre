/**
 * Aston Martin V8 Vantage GTE (2017) vehicle data for `VehiclePhysics` (same data model as the f12026-car, see
 * `F12026CarConfig`): a naturally aspirated V8 in the front, a six-speed sequential box and rear-wheel drive, on GTE
 * slicks.
 *
 * The numbers come from Yezhrod's Aston Martin V8 Vantage GTE mod (data by Mach77 and Kallig), mapped onto this model:
 *  - [spec]     taken from the mod's data (car / engine / drivetrain / suspensions / tyres / aero / brakes /
 *               electronics / setup); the file and key are named where it helps
 *  - [derived]  computed from other values in this file
 *  - [est]      an estimate where this model needs a value the mod's data doesn't have
 *
 * No turbo, hybrid or DRS; traction control with six switch positions and no ABS (electronics.ini ABS PRESENT=0).
 * Double wishbones at both ends on linear springs, three dry slicks of the data's five, and four aero elements: the
 * body, the front splitter, the rear wing and the diffuser. 49 % of the sprung weight sits on the front wheels.
 *
 * Not carried: the supersoft and superhard slicks (this model has three dry slots: the soft, medium and hard are
 * carried), each gear's own ratio choice (the setup's ratios.rto list; the four final drives are carried as gear sets),
 * the diffuser's low-speed controller (12° more angle under 40 km/h, gone by 70 km/h [spec aero.ini
 * DYNAMIC_CONTROLLER_0]: nothing at racing speeds), the 96–100 % engine limiter and 80–100 % brake power setup steps, the
 * tyres' own heat constants (this model's heat model, see below), and the AI's own shift points and grip hints.
 */
import type { LutPoints } from '../lut';
import type {
  AeroData,
  CarPhysicsConfig,
  DamperSettingsUnits,
  PerformanceModeData,
  PerformanceModeName,
  PhysicsTyreCompound,
  SuspensionsData,
  TyreGeometry,
  TyresCompoundData,
  WingData,
} from '../f12026-car/F12026CarConfig';
import { deriveRainCompound, TYRE_BLANKET_MAX_C } from '../f12026-car/F12026CarConfig';
import { modBodyHeightM, modCornerStops } from '../mod-suspension';
import { ABS_LEVEL_PEAK_SHARE } from '../abs-levels';
import { tcLevelsForPeak, tcOneShare } from '../tc-levels';
import { GT_BOP, withGtBop } from './gt-bop';

/** Driveline efficiency of this model; the wheel torque curve is divided by it for crank torque */
const DRIVELINE_EFFICIENCY = 0.92;

/** Wheel torque (rpm → Nm) [spec power.lut]: 462 Nm at 6000 rpm, 439 at the 7500 rpm shift point, 420 at 8000 */
const WHEEL_TORQUE: [number, number][] = [
  [0, 22],
  [250, 22],
  [500, 81],
  [750, 143],
  [1000, 186],
  [1250, 219],
  [1500, 254],
  [1750, 277],
  [2000, 306],
  [2250, 329],
  [2500, 340],
  [2750, 349],
  [3000, 358],
  [3250, 371],
  [3500, 383],
  [3750, 394],
  [4000, 405],
  [4250, 413],
  [4500, 421],
  [4750, 436],
  [5000, 440],
  [5250, 450],
  [5500, 454],
  [5750, 460],
  [6000, 462],
  [6250, 459],
  [6500, 458],
  [6750, 455],
  [7000, 450],
  [7250, 444],
  [7500, 439],
  [7750, 432],
  [8000, 420],
];

/**
 * Crank power (kW): 502 Nm of crank torque at 6000 rpm, ≈ 382 kW (512 hp) at the 7900 rpm limiter, ≈ 351 kW of it at
 * the wheels [derived]
 */
const POWER_CURVE: LutPoints = WHEEL_TORQUE.map(([rpm, nm]) => [
  rpm,
  Number((((nm / DRIVELINE_EFFICIENCY) * rpm * Math.PI) / 30 / 1000).toFixed(3)),
]);

const ENGINE = {
  powerCurve: POWER_CURVE,
  // Linear overrun torque from nothing at idle, 110 Nm at 7000 rpm [spec COAST_REF, NON_LINEARITY 0]
  coastCurve: [
    [0, 0],
    [998, 0],
    [7000, 110],
    [8295, 133.734],
  ] as LutPoints,
  // Pedal → throttle, linear [spec throttle.lut]
  throttleResponseCurve: [
    [0, 0],
    [1, 1],
  ] as LutPoints,
  // Throttle and intake filling, as the GT3s' [est]
  torqueResponseS: { rise: 0.03, fall: 0.02 },
  // [spec MINIMUM]
  idleRpm: 998,
  // Engine 0.218 + gearbox 0.018 [spec engine.ini / drivetrain.ini INERTIA]
  inertia: 0.236,
  // 48 Hz limiter: the cut lasts one cycle [spec LIMITER_HZ]
  limiterCutS: 1 / 48,
  // A tenth of a change in air density reaches the torque [spec ALTITUDE_SENSITIVITY]
  airDensitySensitivity: 0.1,
};

const NONE: LutPoints = [
  [0, 0],
  [10000, 0],
];

/** No hybrid. The store holds 1 J only so the state-of-charge maths stays finite. */
const ERS = {
  torqueLut: NONE,
  coastLut: NONE,
  ERS_MAX_DEPLOY: 0,
  maxHarvestW: 0,
  ERS_MAX_CHARGE: 1,
  deployPerLapJ: 0,
  harvestPerLapJ: 0,
  deployEfficiency: 1,
  harvestEfficiency: 1,
  liftThrottle: 0,
  topGearLiftHarvestW: 0,
};

const mode = (performance_mode_name: PerformanceModeName): PerformanceModeData => ({
  performance_mode_name,
  deployFraction: 0,
  deployVsSpeed: [
    [0, 0],
    [400, 0],
  ],
  socFloor: 0,
  brakeHarvestScale: 0,
  liftHarvestScale: 0,
  topGearClipHarvestW: 0,
  partThrottleHarvestW: 0,
  coastTorqueScale: 1,
  ebbOffset: 0,
});

/** Gear ratios and the default 3.200 final drive [spec drivetrain.ini GEARS, FINAL] */
const RATIOS = [2.923, 2.2, 1.75, 1.444, 1.263, 1.037];
const REVERSE = 3.166;

/**
 * Six-speed sequential on the default 3.200 final drive [spec drivetrain.ini]: ≈ 295 km/h in sixth at the 7900 rpm
 * limiter [derived], past where drag stops it. An up-shift is 85 ms between gears with the ignition cut for 100 ms
 * [spec CHANGE_UP_TIME, AUTO_CUTOFF_TIME], the clutch untouched [spec UPSHIFT_PROFILE NONE]
 */
const GEARBOX = {
  ratios: RATIOS,
  reverse: REVERSE,
  finalDrive: 3.2,
  shiftTimeS: 0.1,
  // [spec CHANGE_DN_TIME]
  downshiftTimeS: 0.12,
  // As the GT3s' [est]
  shiftTorqueFraction: 0.1,
  upshiftNeutralS: 0.085,
  upshiftCutS: 0.1,
  // Down: 120 ms between gears with the control unit's 80 % blip, risen in 10 ms; the clutch let out from 90 ms and home
  // at 180 [spec CHANGE_DN_TIME, DOWNSHIFT_PROFILE, AUTOBLIP (ELECTRONIC=1, LEVEL 0.8)]. No down-shift protection and no
  // engine damage in the data: no over-rev limit
  downshift: { neutralS: 0.12, clutchReleaseS: 0.09, clutchHomeS: 0.18, blip: { level: 0.8, riseS: 0.01 } },
  efficiency: DRIVELINE_EFFICIENCY,
  gears: {
    // [spec LIMITER]
    redline_rpm: 7900,
    // The data has no auto shifter: the AI's shift points [spec ai.ini GEARS UP, DOWN]
    upshift_rpm: 7500,
    downshift_rpm: 5500,
    // Into a braking zone the auto box clicks down while the lower gear lands under 7300 rpm [est]
    brake_downshift_rpm: 7300,
  },
};

/**
 * The setup's final drives on the data's ratios [spec setup.ini FINAL_GEAR_RATIO, final.rto]: the default first, then
 * the shortest to the longest. The setup's per-gear ratio list (ratios.rto) is not carried
 */
const GEAR_SETS = [
  { label: 'Standard', ratios: RATIOS, reverse: REVERSE, finalDrive: 3.2 },
  { label: 'Short', ratios: RATIOS, reverse: REVERSE, finalDrive: 3.8889 },
  { label: 'Mid', ratios: RATIOS, reverse: REVERSE, finalDrive: 3.34 },
  { label: 'Long', ratios: RATIOS, reverse: REVERSE, finalDrive: 2.7272 },
];

const damper = (slow_bump: number, fast_bump: number, slow_rebound: number, fast_rebound: number): DamperSettingsUnits => ({
  slow_bump,
  fast_bump,
  slow_rebound,
  fast_rebound,
});

const NO_DAMPER = damper(0, 0, 0, 0);

const MASS = 1265;
const WHEELBASE = 2.72;
/** Share of the sprung weight on the front axle [spec CG_LOCATION] */
const FRONT_WEIGHT = 0.49;
/** Hub masses [spec HUB_MASS] */
const FRONT_HUB_KG = 39;
const REAR_HUB_KG = 44;
/** Sprung load on a front / rear spring at static ride (N): the car less its hubs [derived] */
const SPRUNG_KG = MASS - 2 * FRONT_HUB_KG - 2 * REAR_HUB_KG;
const FRONT_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * FRONT_WEIGHT) / 2;
const REAR_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * (1 - FRONT_WEIGHT)) / 2;
/** Tyre radial rates at the 16 psi static pressure, and their gain per psi [spec tyres.ini RATE, PRESSURE_SPRING_GAIN] */
const FRONT_TYRE_RATE = 271_242;
const REAR_TYRE_RATE = 274_378;
const FRONT_RATE_PER_PSI = 12_578;
const REAR_RATE_PER_PSI = 12_774;
const STATIC_PSI = 16;
const IDEAL_PSI = 26;
/** The tyres' radial rates at the 26 psi they run at hot (N/m) [spec, derived] */
const HOT_FRONT_TYRE_RATE = FRONT_TYRE_RATE + FRONT_RATE_PER_PSI * (IDEAL_PSI - STATIC_PSI);
const HOT_REAR_TYRE_RATE = REAR_TYRE_RATE + REAR_RATE_PER_PSI * (IDEAL_PSI - STATIC_PSI);
/** Spring rates at the wheel [spec SPRING_RATE; PROGRESSIVE_SPRING_RATE 0] */
const FRONT_SPRING = 150_000;
const REAR_SPRING = 130_000;
/**
 * The mod measures its stops from the suspension's design position, with the springs working on their rod lengths
 * (`mod-suspension.ts`): at static ride the fronts sit 8.4 mm and the rears 4.9 mm into their travel from it, so the
 * stops are these far from static [spec ROD_LENGTH, PACKER_RANGE, BUMPSTOP_UP / DN; derived]
 */
const FRONT_STOPS = modCornerStops({
  staticLoadN: FRONT_STATIC_LOAD_N,
  springRate: FRONT_SPRING,
  rodLength: 0.026,
  packerRange: 0.05,
  bumpStopUp: 0.05,
  bumpStopDn: 0.04,
});
const REAR_STOPS = modCornerStops({
  staticLoadN: REAR_STATIC_LOAD_N,
  springRate: REAR_SPRING,
  rodLength: 0.026,
  packerRange: 0.055,
  bumpStopUp: 0.055,
  bumpStopDn: 0.045,
});
const mm = (m: number) => Number(m.toFixed(4));
/** No heave element: a spring that never engages */
const NO_HEAVE = { rate: 0, gap: 1, packerGap: 1, packerRate: 0 };

/**
 * Double wishbones front and rear: the mod's wheel rates, anti-roll bars, bump stops and dampers [spec
 * suspensions.ini], the stops at their distance from static ride (above). The packers come first, 32 mm up at the
 * front and 34 mm at the rear, then the bump stops, 26 mm further, both at BUMP_STOP_RATE (100 kN/m front, 10.5 kN/m
 * rear). Hardpoints are [x inboard, y up, z forward] from the wheel centre [spec]. Camber gain and roll-centre heights
 * are what the kinematic solver gives on them at static [derived]: the front gains 30.4° of negative camber per metre
 * of bump, its roll centre 64 mm up; the rear 33.4° per metre, its roll centre 109 mm up.
 */
const SUSPENSIONS: SuspensionsData = {
  front: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // A coilover: the data's springs are wheel rates with no motion-ratio table [est]
    rockerProgressivityPerM: 0,
    // [spec STATIC_CAMBER]
    staticCamber: -3.0,
    camberGainKinematic: -30.4,
    // [spec SPRING_RATE]
    springs: { wheel_rate: FRONT_SPRING, helper_rate: 0, helper_range: 0 },
    heave: NO_HEAVE,
    // The packer, then the bump stop, both at BUMP_STOP_RATE [spec PACKER_RANGE, BUMPSTOP_UP, BUMP_STOP_RATE]
    bumpStop: { range: mm(FRONT_STOPS.packerGapM), rate: 100_000, progression: 0, hardStop: { range: mm(FRONT_STOPS.bumpStopGapM), rate: 100_000 } },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(FRONT_STOPS.droopM),
    rollCentreHeight: 0.0641,
    // [spec ARB FRONT]
    arb: 60_000,
    // As the GT3s' [est]
    camberComplianceDegPerKN: 0.018,
    hardpoints: [
      [0.32, 0.115, 0.12],
      [0.33, 0.115, -0.12],
      [0.52, -0.18, 0.18],
      [0.52, -0.18, -0.25],
      [0.14, 0.15, -0.026],
      [0.065, -0.18, 0.015],
      [0.45, -0.07, 0.16],
      [0.055, -0.05, 0.15],
    ],
  },
  rear: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // [est as the front]
    rockerProgressivityPerM: 0,
    // [spec STATIC_CAMBER]
    staticCamber: -1.6,
    camberGainKinematic: -33.4,
    // [spec SPRING_RATE]
    springs: { wheel_rate: REAR_SPRING, helper_rate: 0, helper_range: 0 },
    heave: NO_HEAVE,
    // [spec PACKER_RANGE, BUMPSTOP_UP, BUMP_STOP_RATE]
    bumpStop: { range: mm(REAR_STOPS.packerGapM), rate: 10_500, progression: 0, hardStop: { range: mm(REAR_STOPS.bumpStopGapM), rate: 10_500 } },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(REAR_STOPS.droopM),
    rollCentreHeight: 0.1094,
    // [spec ARB REAR]
    arb: 25_000,
    // As the GT3s' [est]
    camberComplianceDegPerKN: 0.018,
    latToeComplianceDegPerKN: 0.015,
    longToeComplianceDegPerKN: 0.015,
    hardpoints: [
      [0.34, 0.135, 0.172],
      [0.384, 0.135, -0.243],
      [0.57, -0.1, 0.172],
      [0.605, -0.1, -0.243],
      [0.14, 0.17, 0],
      [0.12, -0.1, -0.1],
      [0.57, -0.1, 0.172],
      [0.12, -0.1, 0.05],
    ],
  },
  dampers_controller: {
    // Two-stage dampers: slow and fast bump and rebound, the knee at 0.06 m/s in bump and 0.11 m/s in rebound [spec
    // DAMP_BUMP, DAMP_FAST_BUMP, DAMP_REBOUND, DAMP_FAST_REBOUND, DAMP_FAST_BUMPTHRESHOLD, DAMP_FAST_REBOUNDTHRESHOLD]
    front: {
      base: damper(14_000, 8000, 6400, 4100),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.06,
      fastReboundThresholdMs: 0.11,
    },
    rear: {
      base: damper(12_400, 6600, 6000, 3600),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.06,
      fastReboundThresholdMs: 0.11,
    },
  },
};

/** Tyre radius [spec tyres.ini RADIUS] */
const FRONT_RADIUS = 0.34;
const REAR_RADIUS = 0.3525;
/**
 * The body's height at each axle is the tyre's loaded radius less the wheel centre's height in the body frame (BASEY 0,
 * plus the static offset): 0.341 m at the front, 0.349 m at the rear, so the CG, 49 % of the weight forward, rides
 * 0.345 m up [spec BASEY, RADIUS; derived]. The ride-height pickups sit 0.277 m (front) and 0.270 m (rear) below the
 * CG's level [spec car.ini RIDE]: 64 / 79 mm off the ground at rest, a 16 mm rake.
 */
const FRONT_PICKUP_Y = -0.277;
const REAR_PICKUP_Y = -0.27;
const FRONT_BODY_HEIGHT = modBodyHeightM(FRONT_RADIUS, (FRONT_STATIC_LOAD_N + FRONT_HUB_KG * 9.81) / HOT_FRONT_TYRE_RATE, 0, FRONT_STOPS.staticOffsetM);
const REAR_BODY_HEIGHT = modBodyHeightM(REAR_RADIUS, (REAR_STATIC_LOAD_N + REAR_HUB_KG * 9.81) / HOT_REAR_TYRE_RATE, 0, REAR_STOPS.staticOffsetM);
const CG_HEIGHT = Number((FRONT_BODY_HEIGHT + (REAR_BODY_HEIGHT - FRONT_BODY_HEIGHT) * (1 - FRONT_WEIGHT)).toFixed(4));
const FRONT_TARGET_HEIGHT = Number((FRONT_BODY_HEIGHT + FRONT_PICKUP_Y).toFixed(4));
const REAR_TARGET_HEIGHT = Number((REAR_BODY_HEIGHT + REAR_PICKUP_Y).toFixed(4));
/** Floor plane between the pickups [spec RIDE]: the height this model reads the ride at, both axles */
const FLOOR_Y = 0.5 * (FRONT_PICKUP_Y + REAR_PICKUP_Y);
/** The body's pitch at rest as this model holds it, from the pickups' heights (deg, + nose down) [derived] */
const STATIC_RAKE_DEG = (Math.asin((REAR_TARGET_HEIGHT - FRONT_TARGET_HEIGHT) / WHEELBASE) * 180) / Math.PI;
/**
 * The floor plane's pitch at rest, which this model reads as the body's (deg): the pickups' 7 mm of height between them
 * is the body's shape, not its pitch, so it is 0.15° under `STATIC_RAKE_DEG` [derived]
 */
const FLOOR_RAKE_DEG = (Math.atan2(REAR_BODY_HEIGHT - FRONT_BODY_HEIGHT, WHEELBASE) * 180) / Math.PI;

// ---------------------------------------------------------------------------
// Aero [spec aero.ini, the *.lut files]: each element's CHORD × SPAN, POSITION and ANGLE, its tables × CL_GAIN / CD_GAIN
// ---------------------------------------------------------------------------

/** A table moved along its axis */
const shiftX = (lut: LutPoints, dx: number): LutPoints => lut.map(([x, v]) => [Number((x + dx).toFixed(5)), v]);
/** A table × a gain */
const scaleY = (lut: LutPoints, k: number): LutPoints => lut.map(([x, v]) => [x, Number((v * k).toFixed(6))]);
/**
 * The data's pitch tables read the element's ANGLE with the body at rest; this model's floor elements read the floor
 * plane's whole pitch, so their tables move by its pitch at rest less that angle (as the M6's and the AMG's) [derived]
 */
const toRake = (lut: LutPoints, angleDeg: number): LutPoints => shiftX(lut, FLOOR_RAKE_DEG - angleDeg);
/**
 * The splitter and the wing read their angle plus the pitch away from `STATIC_RAKE_DEG`; the floor plane sits 0.15°
 * under it at rest, so their tables move by that, and read ANGLE at rest [derived]
 */
const atRest = (lut: LutPoints): LutPoints => shiftX(lut, Number((FLOOR_RAKE_DEG - STATIC_RAKE_DEG).toFixed(4)));
/** YAW_CL_GAIN as a table: CL × (1 + gain · |yaw| in radians), at the slide angles the car meets (|deg| → ×) [spec, derived] */
const yawTable = (yawGain: number): LutPoints =>
  [0, 2, 5, 10, 20, 30].map((deg) => [deg, Number(Math.max(0, 1 + (yawGain * deg * Math.PI) / 180).toFixed(4))]);
/** A table that is 1 whatever its input [the elements with no ground-height tables] */
const ONE: LutPoints = [
  [-10, 1],
  [10, 1],
];
/**
 * A ground-height table read at the element's own height: the data reads it there, this model at the floor plane, so it
 * moves by how far the element sits below the plane (POSITION y less the pickups' mean, −0.2735: the splitter and the
 * diffuser are 1.5 mm below it) [derived]
 */
const atElement = (lut: LutPoints, elementY: number): LutPoints => shiftX(lut, Number((FLOOR_Y - elementY).toFixed(4)));

const ZERO: LutPoints = [
  [-10, 0],
  [10, 0],
];
/** The body's drag [spec wing_body_AOA_CD.lut]; its lift table counts for nothing at CL_GAIN 0 */
const BODY_CD: LutPoints = [
  [-10, 1],
  [-2, 0.355],
  [0, 0.362],
  [2, 0.372],
  [5, 0.38],
  [8, 0.4],
  [10, 0.46],
  [12, 0.48],
  [14, 0.5],
  [16, 0.53],
  [20, 0.58],
  [24, 0.64],
  [26, 0.7],
  [30, 1],
];
/** The splitter's tables [spec wing_front_AOA_CL.lut, wing_front_AOA_CD.lut, height_front_CL.lut, height_front_CD.lut] */
const FRONT_CL: LutPoints = [
  [-10, -0.05],
  [-2, 0.37],
  [1, 0.47],
  [2, 0.49],
  [4, 0.5],
  [5, 0.5],
  [6, 0.47],
];
const FRONT_CD: LutPoints = [
  [-10, 0.1],
  [-2, 0],
  [0, 0],
  [2, 0.003],
  [4, 0.006],
  [6, 0.009],
  [8, 0.015],
  [10, 0.0125],
  [12, 0.015],
];
const FRONT_GH_CL: LutPoints = [
  [0, 0],
  [0.01, 0],
  [0.039, 0.5],
  [0.044, 1.04],
  [0.05, 1.08],
  [0.055, 1],
  [0.065, 0.95],
  [0.0754, 0.85],
  [0.085, 0.7],
  [0.095, 0.6],
  [0.11, 0.3],
  [0.135, 0.2],
  [0.155, 0],
];
/** The splitter's and the diffuser's drag against height, the same table [spec height_front_CD.lut, height_diffuser_CD.lut] */
const GH_CD: LutPoints = [
  [0, 0.99],
  [0.01, 0.996],
  [0.052, 0.998],
  [0.065, 0.999],
  [0.0764, 1],
  [0.0884, 1.002],
  [0.09, 1.004],
];
/** The rear wing's tables against its angle [spec wing_rear_AOA_CL.lut, wing_rear_AOA_CD.lut] */
const REAR_WING_CL: LutPoints = [
  [-10, -0.055],
  [-2, 0.27],
  [0, 0.306],
  [2, 0.45],
  [4, 0.558],
  [6, 0.576],
  [8, 0.592],
  [10, 0.606],
  [12, 0.616],
];
const REAR_WING_CD: LutPoints = [
  [-10, 0.2],
  [-2, 0.02],
  [0, 0],
  [2, 0.028],
  [4, 0.056],
  [6, 0.084],
  [8, 0.112],
  [10, 0.158],
  [12, 0.204],
  [14, 0.25],
];
/** The diffuser's tables [spec wing_diffuser_AOA_CL.lut, height_diffuser_CL.lut]; its drag table is 0 at every angle */
const DIFFUSER_CL: LutPoints = [
  [-10, 0],
  [-1, 0.187],
  [0, 0.25],
  [1, 0.258],
  [2, 0.261],
  [5, 0.207],
  [8, 0.15],
  [10, 0],
  [12, 0],
];
const DIFFUSER_GH_CL: LutPoints = [
  [0, 0],
  [0.04, 0.2],
  [0.048, 1.06],
  [0.055, 1.04],
  [0.0664, 1.015],
  [0.0754, 0.995],
  [0.08, 0.98],
  [0.085, 0.82],
  [0.095, 0.5],
  [0.11, 0.3],
  [0.135, 0.2],
  [0.155, 0],
];

/**
 * An element that reads the floor's pitch (this model's floor element): the body and the diffuser. Each reads the ride
 * height nearest it: the diffuser, 0.58 m behind the rear axle, the rear's, the body the mean
 */
const pitchElement = (o: {
  chordSpan: [number, number];
  y: number;
  z: number;
  angleDeg: number;
  heightRef: WingData['heightRef'];
  cl: LutPoints;
  cd: LutPoints;
  clGain: number;
  cdGain: number;
  ghCl?: LutPoints;
  ghCd?: LutPoints;
  yawGain: number;
}): WingData => ({
  name: 'VENTURI_FLOOR',
  area: Number((o.chordSpan[0] * o.chordSpan[1]).toFixed(4)),
  positionZ: o.z,
  angleDeg: o.angleDeg,
  heightRef: o.heightRef,
  lutAOA_CL: toRake(scaleY(o.cl, o.clGain), o.angleDeg),
  lutAOA_CD: toRake(scaleY(o.cd, o.cdGain), o.angleDeg),
  lutGH_CL_mult: o.ghCl ? atElement(o.ghCl, o.y) : ONE,
  lutGH_CD_mult: o.ghCd ? atElement(o.ghCd, o.y) : ONE,
  lutYaw_CL_mult: yawTable(o.yawGain),
  dragY: o.y,
});

/**
 * Four elements, each 1 × 2.14 m [spec aero.ini; WING_4–6, the endurance light's and the flaps' animation helpers,
 * carry no force]:
 *  - the splitter 2.0 m ahead of the CG (0.61 m ahead of the front axle), 1.5 mm below the floor plane, at 2° of the
 *    setup's 0–4: CL_GAIN 1.3, most of the car's downforce and all of it on the nose, and more as it nears the road,
 *    to 108 % at 50 mm; its downforce falls away under 44 mm;
 *  - the rear wing 2.2 m behind (0.87 m behind the rear axle), 0.8 m above the CG, at 6° of the setup's 0–10, CL_GAIN
 *    0.4, no ground-height tables;
 *  - the diffuser 1.92 m behind, 1.5 mm below the plane, CL_GAIN 1.7, its downforce holding to 80 mm and falling away
 *    above 85 mm and under 48 mm;
 *  - the body: most of the drag, and no lift (CL_GAIN 0).
 * The splitter and the wing are this model's front and rear wings, so the setup's wing steps turn them, 1° a click
 * [spec setup.ini WING_1, WING_2]. The body's drag acts 0.18 m above the CG, the splitter's and the diffuser's 0.275 m
 * below it, the wing's 0.8 m above [spec POSITION].
 */
const AERO: AeroData = {
  front_lift: 0,
  rear_lift: 0,
  drag: 0,
  // What drag the elements don't carry acts with the body's [spec WING_0 POSITION]
  dragCentreY: 0.18,
  wings: [
    // [spec WING_0 BODY: 1 × 2.14 m at 1°, CL_GAIN 0, CD_GAIN 1, YAW_CL_GAIN 0]
    pitchElement({ chordSpan: [1, 2.14], y: 0.18, z: -0.1, angleDeg: 1, heightRef: 'mean', cl: ZERO, cd: BODY_CD, clGain: 0, cdGain: 1, yawGain: 0 }),
    // [spec WING_1 FRONT: 1 × 2.14 m at 2°, CL_GAIN 1.3, CD_GAIN 1, YAW_CL_GAIN −0.06]
    {
      name: 'FRONT_WING',
      area: 2.14,
      positionZ: 2,
      angleDeg: 2,
      heightRef: 'front',
      lutAOA_CL: atRest(scaleY(FRONT_CL, 1.3)),
      lutAOA_CD: atRest(FRONT_CD),
      lutGH_CL_mult: atElement(FRONT_GH_CL, -0.275),
      lutGH_CD_mult: atElement(GH_CD, -0.275),
      lutYaw_CL_mult: yawTable(-0.06),
      dragY: -0.275,
    },
    // [spec WING_2 REAR: 1 × 2.14 m at 6°, CL_GAIN 0.4, CD_GAIN 1, YAW_CL_GAIN −0.18]; no ground-height tables
    {
      name: 'REAR_WING',
      area: 2.14,
      positionZ: -2.2,
      angleDeg: 6,
      heightRef: 'rear',
      lutAOA_CL: atRest(scaleY(REAR_WING_CL, 0.4)),
      lutAOA_CD: atRest(REAR_WING_CD),
      lutGH_CL_mult: ONE,
      lutGH_CD_mult: ONE,
      lutYaw_CL_mult: yawTable(-0.18),
      dragY: 0.8,
    },
    // [spec WING_3 DIFFUSER: 1 × 2.14 m at 1°, CL_GAIN 1.7, CD_GAIN 1 on a table of 0, YAW_CL_GAIN −0.18]
    pitchElement({ chordSpan: [1, 2.14], y: -0.275, z: -1.915, angleDeg: 1, heightRef: 'rear', cl: DIFFUSER_CL, cd: ZERO, clGain: 1.7, cdGain: 1, ghCl: DIFFUSER_GH_CL, ghCd: GH_CD, yawGain: -0.18 }),
  ],
  wakeSensitivity: { damageDragMult: 0.18, frontLiftWakeMult: 1, diffuserDraftLiftMult: 1 },
  // A closed body, as the GT3s: a tow takes ≈ 25 % off its drag a car length behind another car, ≈ 14 % 30 m back
  // (aero-wake.ts `TOW_DRAG_CUT`)
  towDragMult: 1.15,
  front_target_height: FRONT_TARGET_HEIGHT,
  rear_target_height: REAR_TARGET_HEIGHT,
  floorOffsetY: FLOOR_Y,
  // The body's ground collider: its underside 0.26 m below the CG, from 2.0 m ahead of it to 1.8 m behind [spec
  // colliders.ini COLLIDER_0 CENTRE, SIZE]
  plank: { y: -0.26, frontZ: 2, rearZ: -1.8 },
  drsTransitionS: 0.25,
  drsCloseThrottle: 0.5,
  airDensity: 1.225,
};

/**
 * 0.305 m wide at the front, 0.312 m at the rear, R 0.340 / 0.3525 m on a 0.2413 m rim radius [spec tyres.ini WIDTH,
 * RADIUS, RIM_RADIUS]; the radius grows 0.007 mm per rad/s of spin, ≈ 1.6 mm at 280 km/h [spec RADIUS_ANGULAR_K]
 */
const geometry = (width: number, radius: number): TyreGeometry => ({
  width,
  radius,
  rimRadius: 0.2413,
  verticalRateScale: 1,
  radiusGrowthPerRadS: 7e-6,
});

/** Slip ratio at the peak of the drive force: tan(FRICTION_LIMIT_ANGLE) / CX_MULT of theoretical slip [derived] */
const peakSlipRatio = (frictionLimitDeg: number, cxMult: number) => {
  const theoretical = Math.tan((frictionLimitDeg * Math.PI) / 180) / cxMult;
  return Number((theoretical / (1 - theoretical)).toFixed(4));
};

/** Radial stiffness against inflation (psi gauge → N/m): RATE at the static pressure + PRESSURE_SPRING_GAIN per psi [spec] */
const pressureSpring = (rate: number, perPsi: number): LutPoints =>
  [10, 16, 20, 26, 30, 36, 45].map((p) => [p, Math.round(rate + perPsi * (p - STATIC_PSI))]);

/**
 * A slick on the data's shape: the five share every key but their grip (DY_REF / DX_REF), heat curve and wear table
 * [spec tyres.ini FRONT_n / REAR_n]. The rears' wheels are heavier to spin on the medium and hard (ANGULAR_INERTIA 1.9,
 * 1.8 on the soft), which this model keeps per car: the default medium's
 */
const slick = (c: {
  name: string;
  shortName: TyresCompoundData['shortName'];
  tyre_compound: PhysicsTyreCompound;
  dyRef: number;
  wear: LutPoints;
  thermal: LutPoints;
  optimalTempC: [number, number];
}): TyresCompoundData => ({
  name: c.name,
  shortName: c.shortName,
  tyre_compound: c.tyre_compound,
  // Sliding under load wears in proportion [spec VIRTUALKM USE_LOAD]; the front's and the rear's tables are the same
  wear: { curve: c.wear, loadScaled: true },
  front: geometry(0.305, FRONT_RADIUS),
  rear: geometry(0.312, REAR_RADIUS),
  modelData: {
    // μ = DY_REF · (Fz / FZ0)^(LS_EXPY − 1), and DX the same [spec DY_REF, DX_REF, LS_EXPY, LS_EXPX, FZ0]
    Dy0: c.dyRef,
    Dx0: c.dyRef,
    lsExpY: 0.7955,
    lsExpX: 0.8055,
    Fz0: 3928,
    // A brush tyre on the mod's shape data: the peak slip angle [spec FRICTION_LIMIT_ANGLE], its growth with load and
    // with a soft tyre [spec FLEX_GAIN, PRESSURE_FLEX_GAIN], the fuller rising branch [spec XMU], the combined-slip
    // exponent [spec: the data leaves COMBINED_FACTOR at its default, 2], the longitudinal stiffness [spec CX_MULT] and
    // the grip lost to sliding speed [spec SPEED_SENSITIVITY]
    curve: 'brush',
    curveFullness: 0.17,
    friction_limit_angle: 6.34,
    peakSlipLoadGain: 0.0159,
    peakSlipPressureGain: 0.35,
    combinedExponent: 2,
    longStiffnessMult: 1.12,
    speedSensitivity: 0.002632,
    // Unused by a brush tyre (the magic-formula family's stiffness law)
    pKy2: 3.65,
    slip_ratio_limit: peakSlipRatio(6.34, 1.12),
    new_combined: false,
    fx_shift_SA: 0,
    fx_scale_SA: 0,
    fy_shift_SR: 0,
    fy_scale_SR: 0,
    // [spec FALLOFF_LEVEL, FALLOFF_SPEED]
    use_slip_falloff: true,
    falloff_level: 0.84,
    falloff_slope: 3,
    // [spec RELAXATION_LENGTH]
    relaxationLengthX: 0.10011,
    relaxationLengthY: 0.10011,
    // 8 N + 0.000217 N·s²/m² per kN of load [spec ROLLING_RESISTANCE_0 / _1]
    rollingResistance: 0.008,
    rollingResistanceSpeedSq: 2.17e-7,
    // [spec ROLLING_RESISTANCE_SLIP]; no more past the peak slip, as the M6's [est]
    rollingResistanceSlipGain: 5.292,
    rollingResistanceSlipMax: 1,
    // [spec DAMP]
    verticalDamping: 500,
    // [spec BRAKE_DX_MOD]
    brakeDxMod: 0.09,
  },
  thermalData: {
    thermalPerformanceCurve: c.thermal,
    // The curve's full span [derived]
    optimalTempC: c.optimalTempC,
    // [spec GRAIN_GAIN / GRAIN_GAMMA, BLISTER_GAIN / BLISTER_GAMMA]; the graining wears off as the tread slides
    tread: { grainGain: 0.5, grainGamma: 1, blisterGain: 0.5, blisterGamma: 1, wearOffWithSlip: true },
    // As the AMG's slicks [est]: the data's thermal constants are for another tyre model
    surfaceHeatCapacity: 1800,
    coreHeatCapacity: 11000,
    slipHeatShare: 0.35,
    hysteresis: 0.0084,
    surfaceToCore: 40,
    surfaceCooling: [5, 0.6],
    coreCooling: [4, 0.1],
    thermalVerticalK: -0.001,
    thermalVerticalRefC: 90,
    pressureHeat: { slipGain: 0.45, crownGain: 0.62 },
  },
  pressureData: {
    // [spec PRESSURE_IDEAL]
    optimalPsi: IDEAL_PSI,
    // [spec PRESSURE_STATIC], set cold in the garage
    setPsi: STATIC_PSI,
    pressureSpringCurve: pressureSpring(FRONT_TYRE_RATE, FRONT_RATE_PER_PSI),
    // [spec PRESSURE_RR_GAIN]
    pressureRollingGain: 0.4,
    pressureGripSensitivity: 1.0,
    // 0.5 % of grip per psi off the ideal [spec PRESSURE_D_GAIN]
    pressureGripLossPerPsi: 0.005,
    // Set in the garage's 25 °C: the data has no blankets [est]. Mid-window, at most a blanket's 80 °C, after a
    // formation lap or where the realism level warms them anyway, as the AMG's [est]
    coldRefC: 25,
    blanketC: Math.min(TYRE_BLANKET_MAX_C, 0.5 * (c.optimalTempC[0] + c.optimalTempC[1])),
  },
  camberData: {
    // [spec CAMBER_GAIN, DCAMBER_0, DCAMBER_1]; no DCAMBER_LUT
    camberGain: 0.14,
    contact_camber_c1: 1,
    contact_camber_c2: 40,
    dcamber0: 1.65,
    dcamber1: -14,
    dcamber0_x: 0,
    dcamber1_x: -6,
  },
  // The wider rear: its own load law, peak slip angle and its growth, sliding loss, relaxation, rolling resistance,
  // radial rate and camber gain [spec REAR_n]
  rearOverride: {
    modelData: {
      lsExpY: 0.8095,
      lsExpX: 0.8195,
      Fz0: 4045,
      friction_limit_angle: 6.26,
      peakSlipLoadGain: 0.0157,
      peakSlipPressureGain: 0.3,
      speedSensitivity: 0.002626,
      slip_ratio_limit: peakSlipRatio(6.26, 1.12),
      relaxationLengthX: 0.10243,
      relaxationLengthY: 0.10243,
      rollingResistanceSpeedSq: 2.21e-7,
      rollingResistanceSlipGain: 5.353,
    },
    pressureData: { pressureSpringCurve: pressureSpring(REAR_TYRE_RATE, REAR_RATE_PER_PSI) },
    camberData: { camberGain: 0.152 },
  },
});

/**
 * "Slick Soft" [spec tyres.ini FRONT_1 / REAR_1]: μ 1.58 at FZ0 (3928 N front, 4045 rear), falling with load as LS_EXPY
 * 0.80 / 0.81; full grip from 70 to 85 °C [spec tcurve_soft.lut], 90 % at 19.2 on its wear table [spec soft_front.lut]
 */
const SOFT = slick({
  name: 'Slick Soft',
  shortName: 'S',
  tyre_compound: 'PhysicsTyreCompound_GT3_Soft',
  dyRef: 1.58,
  wear: [
    [0, 99.5],
    [0.72, 100],
    [1.44, 100],
    [4.8, 98],
    [12, 94],
    [19.2, 90],
    [28.8, 88],
  ],
  thermal: [
    [0, 0.7],
    [20, 0.8],
    [45, 0.9],
    [60, 0.98],
    [70, 1],
    [80, 1],
    [85, 1],
    [100, 0.97],
    [140, 0.95],
    [160, 0.95],
    [180, 0.95],
    [240, 0.75],
    [300, 0.6],
  ],
  optimalTempC: [70, 85],
});

/**
 * "Slick Medium", the data's default [spec tyres.ini FRONT_2 / REAR_2, COMPOUND_DEFAULT 2]: μ 1.57, full grip from 80
 * to 95 °C [spec tcurve_medium.lut], 95 % at 26.4 on its wear table [spec medium_front.lut]
 */
const MEDIUM = slick({
  name: 'Slick Medium',
  shortName: 'M',
  tyre_compound: 'PhysicsTyreCompound_GT3_Medium',
  dyRef: 1.57,
  wear: [
    [0, 99.5],
    [0.48, 100],
    [0.72, 100],
    [2.4, 99.5],
    [4.8, 99],
    [12, 97],
    [19.2, 96],
    [26.4, 95],
    [28.8, 90],
    [36, 88],
  ],
  thermal: [
    [0, 0.7],
    [20, 0.8],
    [45, 0.9],
    [60, 0.95],
    [70, 0.98],
    [80, 1],
    [90, 1],
    [95, 1],
    [105, 0.97],
    [140, 0.95],
    [160, 0.95],
    [180, 0.95],
    [240, 0.8],
    [300, 0.6],
  ],
  optimalTempC: [80, 95],
});

/**
 * "Slick Hard" [spec tyres.ini FRONT_3 / REAR_3]: μ 1.56, full grip from 80 to 105 °C [spec tcurve_hard.lut], 96 % at
 * 31.2 on its wear table [spec hard_front.lut]
 */
const HARD = slick({
  name: 'Slick Hard',
  shortName: 'H',
  tyre_compound: 'PhysicsTyreCompound_GT3_Hard',
  dyRef: 1.56,
  wear: [
    [0, 99.8],
    [0.48, 100],
    [0.72, 100],
    [1.2, 100],
    [2.4, 100],
    [7.2, 100],
    [14.4, 98],
    [24, 97],
    [31.2, 96],
    [36, 88],
  ],
  thermal: [
    [0, 0.7],
    [20, 0.8],
    [45, 0.9],
    [60, 0.95],
    [70, 0.97],
    [80, 1],
    [90, 1],
    [105, 1],
    [115, 0.97],
    [160, 0.95],
    [180, 0.95],
    [240, 0.8],
    [300, 0.6],
  ],
  optimalTempC: [80, 105],
});

/** The three middle slicks of the data's five, and rain tyres on the medium's carcass [est]: the mod has none */
const TYRES = {
  PhysicsTyreCompound_GT3_Soft: SOFT,
  PhysicsTyreCompound_GT3_Medium: MEDIUM,
  PhysicsTyreCompound_GT3_Hard: HARD,
  PhysicsTyreCompound_GT3_Intermediate: deriveRainCompound(MEDIUM, 'intermediate', 'PhysicsTyreCompound_GT3_Intermediate', 'Intermediate'),
  PhysicsTyreCompound_GT3_Wet: deriveRainCompound(MEDIUM, 'wet', 'PhysicsTyreCompound_GT3_Wet', 'Wet'),
} satisfies Partial<Record<PhysicsTyreCompound, TyresCompoundData>>;

/** Equivalent box 1.729 × 1.136 × 4.076 m [spec car.ini INERTIA, derived] */
const box = (a: number, b: number) => (MASS / 12) * (a * a + b * b);

/** The car as the mod's data has it, before its balance of performance (see `ASTON_VANTAGE_GTE_CONFIG`) */
export const ASTON_VANTAGE_GTE_DATA_CONFIG = {
  screenName: 'Aston Martin V8 Vantage GTE',
  chassis: {
    // With driver, no fuel [spec TOTALMASS]
    totalMassKg: MASS,
    // [spec CG_LOCATION]
    frontWeightFraction: FRONT_WEIGHT,
    // [spec WHEELBASE, TRACK]
    wheelbase: WHEELBASE,
    trackWidthFront: 1.6,
    trackWidthRear: 1.58,
    cgHeight: CG_HEIGHT,
    inertia: { pitch: box(1.136, 4.076), roll: box(1.729, 1.136), yaw: box(1.729, 4.076) },
    // [spec HUB_MASS]
    unsprungMassFront: FRONT_HUB_KG,
    unsprungMassRear: REAR_HUB_KG,
    // The tank sits 0.85 m behind the CG and 0.15 m below it [spec FUELTANK POSITION]
    fuelTank: { y: -0.15, z: -0.85 },
    // [spec tyres.ini ANGULAR_INERTIA, the default medium's]
    wheelInertiaFront: 1.6,
    wheelInertiaRear: 1.9,
    // 240° of rim lock each way on a 15.5:1 rack [spec STEER_LOCK, STEER_RATIO]
    maxRoadWheelDeg: 240 / 15.5,
    // Motorsport rack, tie-rod and upright flex under lateral load, as the GT3s' [est]
    steerComplianceDegPerKN: 0.22,
    // The kingpin (WBTYRE_BOTTOM → WBTYRE_TOP) leans back 7.1° and meets the ground 35 mm ahead of the contact patch
    // [derived]
    ffbMechanicalTrailM: 0.035,
    // At the default 600 Nm a RISE lap's p98 reads 0.56, under the class's other cars (0.58-0.69). Full force at 560 Nm
    // puts it at 0.60, the 150 km/h corner at 0.78 and parked at 30 % lock at 0.58, none of it clipped [est]
    ffbReferenceNm: 560,
    // Speed-sensitive power steering on the 15.5:1 rack, as the GT3s' [est]
    powerSteering: { steeringRatio: 15.5, deadbandNm: 2, rampNm: 15, maxRatio: 1.4, speedFadeMs: [20 / 3.6, 80 / 3.6] },
    // The body's plan at barrier height, measured from aston-vantage-gte.glb (`scripts/cars/measure-car-plans.ts`): 4.66 m
    // long, from 2.35 m behind the CG to 2.31 m ahead of it
    bodyPlan: [[0.00, 2.28], [0.51, 2.26], [1.01, 1.95], [1.10, 0.30], [1.03, -1.77], [0.73, -2.38], [0.00, -2.38]],
    // Torsional stiffness between the axle structures: a bonded aluminium chassis with a welded GTE cage, as the M6's
    // steel unibody and cage [est]
    chassisTorsion: { torsionalStiffnessNmPerDeg: 32_000, torsionalDampingNmsPerDeg: 270, frontRollInertiaShare: 0.48 },
  },
  engine: ENGINE,
  ers: ERS,
  performanceModes: { PSH: mode('PSH'), RAC: mode('RAC'), BAL: mode('BAL'), LIC: mode('LIC'), CHR: mode('CHR') },
  gearbox: GEARBOX,
  gearSets: GEAR_SETS,
  // 760 Nm clutch; the auto clutch bites at 2300 rpm and closes by 3400 [spec CLUTCH, AUTOCLUTCH]
  clutch: { maxTorqueNm: 760, biteRpm: 2300, lockRpm: 3400, antiStall: true },
  // Locking torque = preload + POWER / COAST × input torque [spec DIFFERENTIAL], the coast lock at 60 % [setup]. The
  // data's 20 % with its 8 Nm of preload (the setup has no preload item) left the diff nearly open off the throttle: part
  // braking near the limit let the light inside rear run past its peak and the car spun (20° of body slip at 160 km/h
  // on the flat pad, and at Daytona). 60 % sits in the setup's 15-85 % [spec setup.ini DIFF_COAST], where the GT3s run
  differential: {
    type: 'LSD_Ramp',
    settings: { power: 0.35, coast: 0.6, preload: 8, friction_faces: 1, power_ramp_deg: 45, coast_ramp_deg: 45 },
    // Solid steel transaxle halfshafts with CV joints, as the GT3s' [est]
    halfshaft: { stiffnessNmPerRad: 11_500, dampingNmsPerRad: 31 },
  },
  // 3750 Nm at full pedal [spec brakes.ini MAX_TORQUE], 66 % of it on the fronts [setup]: the data's 60 % [spec
  // FRONT_SHARE] put too much on the rears for a car with no ABS braking into a corner. With the coast lock above, 64 %
  // held part braking near the limit under 5° on the data's tyres; on its balance of performance's grip (gt-bop.ts)
  // the car corners harder, lifts its inside rear further and slid 13° at 160 km/h, where 66 % holds it under 5° again.
  // 66 % sits in the setup's 52-80 % [spec setup.ini FRONT_BIAS]. The bias moves in 0.5 % steps in the cockpit [spec ADJUST_STEP], no handbrake. The data
  // gives the pads no temperature curve: full friction at any temperature. Iron discs [est]; 35 °C out of the garage,
  // as the GT3s'
  brakes: {
    maxTorqueNm: 3750,
    front_bias: 0.66,
    handbrakeTorqueNm: 0,
    ebbStep: 0.005,
    brakeByWire: false,
    discMaterial: 'endurance-steel',
    padMuCurve: [[0, 1]],
    garageDiscTempC: 35,
    discStartTempC: 195,
    migration: { amount: 0, rampStart: 0 },
  },
  suspensions: SUSPENSIONS,
  aero: AERO,
  tyreCompounds: TYRES,
  compoundSlots: {
    soft: 'PhysicsTyreCompound_GT3_Soft',
    medium: 'PhysicsTyreCompound_GT3_Medium',
    hard: 'PhysicsTyreCompound_GT3_Hard',
    intermediate: 'PhysicsTyreCompound_GT3_Intermediate',
    wet: 'PhysicsTyreCompound_GT3_Wet',
  },
} satisfies CarPhysicsConfig;

/**
 * The car that races: its data with the GT class's balance of performance laid over it [bop] (`GT_BOP` in gt-bop.ts:
 * its tyres' grip, to the pace of the class's quickest). The data stays as it is in
 * `ASTON_VANTAGE_GTE_DATA_CONFIG`, which the car's suite checks against the mod's files
 */
export const ASTON_VANTAGE_GTE_CONFIG = withGtBop(ASTON_VANTAGE_GTE_DATA_CONFIG, GT_BOP['aston-vantage-gte']);

/**
 * The slicks' peak brake and drive slip at the rear as the tyre model reads them (`nominalPeakBrakeSlip`,
 * `nominalPeakDriveSlip`): the same on all three, which share their shape
 */
const PEAK_BRAKE_SLIP = 0.0892;
const PEAK_DRIVE_SLIP = 0.1086;
/** TC 1 is the data's loosest position, 15 % [spec traction_control.lut] */
const TC1_SHARE = tcOneShare(0.15, PEAK_DRIVE_SLIP);
const TC_LEVELS = tcLevelsForPeak(PEAK_DRIVE_SLIP, TC1_SHARE);

/**
 * Traction control at 11 % wheelspin by default, cycling at 166 Hz, off under 40 km/h [spec electronics.ini]; its
 * switch positions run from 10 % to 15 % [spec traction_control.lut]. The driver's levels are on the one TC scale every
 * car shares (tc-levels.ts), on the medium's peak drive slip: TC 1 at the data's loosest position, 15 %. The car is new,
 * with no switch positions of its own to keep, so the autopilot reads the same tables. The car has no ABS [spec ABS
 * PRESENT=0]: the ABS table only feeds the assisted presets and the autopilot, on the shared scale (abs-levels.ts) from
 * the medium's peak brake slip [derived]; its unused 12 % at 90 Hz are the data's. The lateral and rear-slide terms are
 * the GT3s' [est]
 */
export const ASTON_VANTAGE_GTE_ELECTRONICS = {
  absLevels: [...ABS_LEVEL_PEAK_SHARE].reverse().map((share) => share * PEAK_BRAKE_SLIP),
  absDefault: 0.12,
  absRateHz: 90,
  tc1PeakShare: TC1_SHARE,
  tcLevels: TC_LEVELS,
  autopilotTcLevels: TC_LEVELS,
  tcDefault: 0.11,
  tcRateHz: 166,
  tcMinSpeedKmh: 40,
  tcLateralTightening: { gain: 0.055, exponent: 1.3, floor: 0.5 },
  tcDryRearSlide: { gain: 1.0, from: 0.65 },
};
