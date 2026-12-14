/**
 * Chevrolet Copa Montana (2010) vehicle data for `VehiclePhysics` (same data model as the f12026-car, see
 * `F12026CarConfig`): a one-make stock car, a pickup's silhouette on a tube frame with a naturally aspirated V8 in the
 * front, a five-speed sequential box and rear-wheel drive.
 *
 * The numbers come from iballobar13's Chevrolet Copa Montana for Assetto Corsa, mapped onto this model:
 *  - [spec]     taken from the mod's data (car / engine / drivetrain / suspensions / tyres / aero / brakes /
 *               electronics / colliders / setup); the file and key are named where it helps
 *  - [derived]  computed from other values in this file
 *  - [est]      an estimate where this model needs a value the mod's data doesn't have
 *
 * No hybrid, DRS, ABS or traction control (electronics.ini TC PRESENT 0, no ABS section). Double wishbones at both
 * ends on progressive springs, one dry tyre ("Slick Hard"), and seven aero elements: a splitter, a rear wing, a
 * diffuser and four dive planes on the nose, with the body's drag. 50.6 % of the sprung weight on the front wheels.
 *
 * Not carried: the push-to-pass (engine.ini PUSH_TO_PASS: 14 % more boost for 15 s, 15 times a race, on a turbo whose
 * wastegate holds it at 0.001 bar otherwise, so the car has no boost of its own); the engine's damage; the extension's
 * fuel-flow table (the car burns by its CONSUMPTION); the brake ducts' setting (their drag at the default, fully open,
 * goes with the body's); the tyres' camber spring table and their longitudinal camber term; the AI's hints (ai.ini).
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
import { deriveRainCompound } from '../f12026-car/F12026CarConfig';
import { modBodyHeightM, modCornerStops } from '../mod-suspension';
import { tcLevelsForPeak } from '../tc-levels';
import { ABS_LEVEL_PEAK_SHARE } from '../abs-levels';

/** Driveline efficiency of this model; the wheel torque curve is divided by it for crank torque */
const DRIVELINE_EFFICIENCY = 0.92;

/** Wheel torque curve (rpm → Nm) [spec power.lut]: 434 Nm at 4600 rpm, ≈ 239 kW at the wheels at the 6000 rpm limiter */
const WHEEL_TORQUE: [number, number][] = [
  [0, 0],
  [1080, 241.86],
  [1580, 274.92],
  [2100, 341.91],
  [2570, 379.32],
  [3030, 399.33],
  [3580, 415.86],
  [4000, 427.17],
  [4600, 434.13],
  [5000, 421.95],
  [5320, 413.25],
  [5650, 397.59],
  [6000, 380.51],
  [6250, 321.14],
  [6500, 210.2],
];

/** Crank power (kW) at the curve's points [derived]: ≈ 260 kW (349 hp) at the 6000 rpm limiter */
const POWER_CURVE: LutPoints = WHEEL_TORQUE.map(([rpm, nm]) => [rpm, ((nm / DRIVELINE_EFFICIENCY) * rpm * Math.PI) / 30 / 1000]);

const ENGINE = {
  powerCurve: POWER_CURVE,
  // Linear overrun torque from nothing at idle, 95 Nm at 6000 rpm [spec COAST_REF, NON_LINEARITY 0]
  coastCurve: [
    [0, 0],
    [1730, 0],
    [6000, 95],
    [6500, 106.124],
  ] as LutPoints,
  // A linear pedal: the data has no throttle table
  throttleResponseCurve: [
    [0, 0],
    [1, 1],
  ] as LutPoints,
  // Throttle and intake filling, as the M6's [est]
  torqueResponseS: { rise: 0.03, fall: 0.02 },
  // [spec MINIMUM]
  idleRpm: 1730,
  // Engine 0.1745 + gearbox 0.012 [spec engine.ini / drivetrain.ini INERTIA]
  inertia: 0.1865,
  // 20 Hz limiter: the cut lasts one cycle [spec LIMITER_HZ]
  limiterCutS: 1 / 20,
  // A tenth of a change in air density reaches the torque [spec ALTITUDE_SENSITIVITY]
  airDensitySensitivity: 0.1,
};

const NONE: LutPoints = [
  [0, 0],
  [8000, 0],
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

/** The limiter [spec LIMITER] and where the engine starts to take damage [spec engine.ini DAMAGE RPM_THRESHOLD] */
const LIMITER_RPM = 6000;
const DAMAGE_RPM = 6330;

/**
 * Five-speed sequential on a 2.857 final drive, no other ratios in the setup [spec drivetrain.ini]: ≈ 257 km/h in fifth
 * at the 6000 rpm limiter, past where power and drag stop it (≈ 245 km/h). An up-shift is 50 ms between gears with the
 * ignition cut for 60 ms [spec CHANGE_UP_TIME, AUTO_CUTOFF_TIME]
 */
const GEARBOX = {
  ratios: [2.5, 1.867, 1.471, 1.2, 1.0],
  reverse: 2.5,
  finalDrive: 2.857,
  shiftTimeS: 0.06,
  // [spec CHANGE_DN_TIME]
  downshiftTimeS: 0.15,
  // As the M6's [est]
  shiftTorqueFraction: 0.1,
  upshiftNeutralS: 0.05,
  upshiftCutS: 0.06,
  // Down: 150 ms between gears with the control unit's 30 % blip, risen in 10 ms; the clutch let out from 140 ms and
  // home at 230 [spec CHANGE_DN_TIME, DOWNSHIFT_PROFILE, AUTOBLIP (ELECTRONIC=1, LEVEL 0.3)]. The data's down-shift
  // protection is off (DOWNSHIFT_PROTECTION ACTIVE 0): a gear may land up to where the engine starts to take damage,
  // 330 rpm over the limiter [spec engine.ini DAMAGE RPM_THRESHOLD; derived]
  downshift: { neutralS: 0.15, clutchReleaseS: 0.14, clutchHomeS: 0.23, blip: { level: 0.3, riseS: 0.01 }, overRevRpm: DAMAGE_RPM - LIMITER_RPM },
  efficiency: DRIVELINE_EFFICIENCY,
  gears: {
    redline_rpm: LIMITER_RPM,
    // [spec AUTO_SHIFTER UP]
    upshift_rpm: 5800,
    // [spec AUTO_SHIFTER DOWN]
    downshift_rpm: 3100,
    // Into a braking zone the auto box clicks down while the lower gear lands under 5550 rpm, where the last green
    // rev light comes on [spec digital_instruments.ini; est]
    brake_downshift_rpm: 5550,
  },
};

const damper = (slow_bump: number, fast_bump: number, slow_rebound: number, fast_rebound: number): DamperSettingsUnits => ({
  slow_bump,
  fast_bump,
  slow_rebound,
  fast_rebound,
});

const NO_DAMPER = damper(0, 0, 0, 0);

const MASS = 1280;
const WHEELBASE = 2.669;
/** Share of the sprung weight on the front axle [spec CG_LOCATION] */
const FRONT_WEIGHT = 0.506;
/** Hub masses [spec HUB_MASS] */
const FRONT_HUB_KG = 36;
const REAR_HUB_KG = 33;
/** Sprung load on a front / rear spring at static ride (N): the car less its hubs [derived] */
const SPRUNG_KG = MASS - 2 * FRONT_HUB_KG - 2 * REAR_HUB_KG;
const FRONT_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * FRONT_WEIGHT) / 2;
const REAR_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * (1 - FRONT_WEIGHT)) / 2;
/** Tyre radial rate at the static pressure [spec RATE, PRESSURE_STATIC] and its gain per psi [spec PRESSURE_SPRING_GAIN] */
const TYRE_RATE = 220_084;
const TYRE_RATE_PER_PSI = 8780;
const STATIC_PSI = 21;
const IDEAL_PSI = 28;
/** The tyres' radial rate at the ideal pressure they run at hot (N/m) [spec, derived] */
const HOT_TYRE_RATE = TYRE_RATE + TYRE_RATE_PER_PSI * (IDEAL_PSI - STATIC_PSI);

/** The springs [spec SPRING_RATE, PROGRESSIVE_SPRING_RATE, ROD_LENGTH] */
const FRONT_SPRING = { rate: 54_000, progressive: 256_000 };
const REAR_SPRING = { rate: 69_000, progressive: 186_800 };
const ROD_LENGTH = 0.02;

/**
 * The mod measures its stops from the suspension's design position, with the springs working on their rod lengths
 * and stiffening with their compression (`mod-suspension.ts`): at static ride the fronts sit 23.5 mm into it and the
 * rears 16.5 mm, so the stops are these far from static [spec ROD_LENGTH, PROGRESSIVE_SPRING_RATE, PACKER_RANGE,
 * BUMPSTOP_UP / DN; derived]
 */
const FRONT_STOPS = modCornerStops({
  staticLoadN: FRONT_STATIC_LOAD_N,
  springRate: FRONT_SPRING.rate,
  progressiveRate: FRONT_SPRING.progressive,
  rodLength: ROD_LENGTH,
  packerRange: 0.075,
  bumpStopUp: 0.06,
  bumpStopDn: 0.04,
});
const REAR_STOPS = modCornerStops({
  staticLoadN: REAR_STATIC_LOAD_N,
  springRate: REAR_SPRING.rate,
  progressiveRate: REAR_SPRING.progressive,
  rodLength: ROD_LENGTH,
  packerRange: 0.065,
  bumpStopUp: 0.06,
  bumpStopDn: 0.03,
});
const mm = (m: number) => Number(m.toFixed(4));
/** No heave element: a spring that never engages */
const NO_HEAVE = { rate: 0, gap: 1, packerGap: 1, packerRate: 0 };

/**
 * Double wishbones front and rear: the mod's springs, anti-roll bars, packers, bump stops and two-stage dampers
 * [spec suspensions.ini], the stops at their distance from static ride (above). The springs stiffen as they compress
 * [spec PROGRESSIVE_SPRING_RATE]: at static ride the fronts are at 76 kN/m against their 54 at no load, the rears at 83
 * against 69. The packers come first, 31.5 mm up at the front and 28.5 mm at the rear, then the bump stops 36.5 / 43.5
 * mm up, both at BUMP_STOP_RATE; the fronts droop 63.5 mm to their stop, the rears 46.5 mm. The rates are at the wheel:
 * no rocker leverage. Hardpoints are [x inboard, y up, z forward] from the wheel centre [spec]. Camber gain and
 * roll-centre heights are what the kinematic solver gives on them at static [derived]: −22.4° per metre of bump at the
 * front with its roll centre 67 mm up, −33.5° and 122 mm at the rear. Both axles toe in a little in bump (0.0007° per
 * mm at the front, 0.001° at the rear).
 */
const SUSPENSIONS: SuspensionsData = {
  front: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    rockerProgressivityPerM: 0,
    // [spec STATIC_CAMBER]
    staticCamber: -2.5,
    camberGainKinematic: -22.4,
    // [spec SPRING_RATE, PROGRESSIVE_SPRING_RATE]
    springs: { wheel_rate: FRONT_SPRING.rate, helper_rate: 0, helper_range: 0, progressiveRate: FRONT_SPRING.progressive },
    heave: NO_HEAVE,
    // The packers, then the bump stop, both at BUMP_STOP_RATE [spec PACKER_RANGE, BUMPSTOP_UP, BUMP_STOP_RATE]
    bumpStop: { range: mm(FRONT_STOPS.packerGapM), rate: 152_000, progression: 0, hardStop: { range: mm(FRONT_STOPS.bumpStopGapM), rate: 152_000 } },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(FRONT_STOPS.droopM),
    rollCentreHeight: 0.0666,
    // [spec ARB FRONT]
    arb: 48_000,
    // A tube frame's uprights, as the M6's [est]
    camberComplianceDegPerKN: 0.018,
    hardpoints: [
      [0.4, 0.191, 0.123],
      [0.406, 0.156, -0.077],
      [0.402, -0.145, 0.222],
      [0.411, -0.138, -0.031],
      [0.161, 0.193, -0.018],
      [0.089, -0.145, 0.015],
      [0.406, 0.02, 0.14],
      [0.085, 0.045, 0.12],
    ],
  },
  rear: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    rockerProgressivityPerM: 0,
    // [spec STATIC_CAMBER]
    staticCamber: -2.1,
    camberGainKinematic: -33.5,
    // [spec SPRING_RATE, PROGRESSIVE_SPRING_RATE]
    springs: { wheel_rate: REAR_SPRING.rate, helper_rate: 0, helper_range: 0, progressiveRate: REAR_SPRING.progressive },
    heave: NO_HEAVE,
    // [spec PACKER_RANGE, BUMPSTOP_UP, BUMP_STOP_RATE]
    bumpStop: { range: mm(REAR_STOPS.packerGapM), rate: 132_000, progression: 0, hardStop: { range: mm(REAR_STOPS.bumpStopGapM), rate: 132_000 } },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(REAR_STOPS.droopM),
    rollCentreHeight: 0.1217,
    // [spec ARB REAR]
    arb: 12_500,
    // As the M6's [est]
    camberComplianceDegPerKN: 0.018,
    latToeComplianceDegPerKN: 0.015,
    longToeComplianceDegPerKN: 0.015,
    hardpoints: [
      [0.395, 0.155, 0.063],
      [0.389, 0.15, -0.155],
      [0.47, -0.11, 0.035],
      [0.465, -0.135, -0.235],
      [0.098, 0.191, 0.005],
      [0.101, -0.136, 0.01],
      [0.421, -0.011, -0.195],
      [0.092, -0.005, -0.17],
    ],
  },
  dampers_controller: {
    front: {
      // [spec DAMP_BUMP, DAMP_FAST_BUMP, DAMP_REBOUND, DAMP_FAST_REBOUND, DAMP_FAST_*THRESHOLD]
      base: damper(6508, 4050, 6508, 3700),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.1,
      fastReboundThresholdMs: 0.1,
    },
    rear: {
      base: damper(5056, 3566, 5684, 4040),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.1,
      fastReboundThresholdMs: 0.1,
    },
  },
};

/** Tyre radius, front and rear the same [spec tyres.ini RADIUS] */
const RADIUS = 0.325;
/**
 * The body's height at each axle is the tyre's loaded radius less the wheel centre's height in the body frame (BASEY
 * −0.095 / −0.09 below the CG's level, plus the static offset): 0.385 m at the front, 0.388 m at the rear, so the CG,
 * 50.6 % of the weight forward, rides 0.386 m up [spec BASEY, RADIUS; derived]. The ride-height pickups sit 0.336 m
 * (front) and 0.337 m (rear) below the CG's level [spec car.ini RIDE]: 49 / 51 mm off the ground at rest, near level.
 */
const FRONT_PICKUP_Y = -0.336;
const REAR_PICKUP_Y = -0.337;
const FRONT_BODY_HEIGHT = modBodyHeightM(RADIUS, (FRONT_STATIC_LOAD_N + FRONT_HUB_KG * 9.81) / HOT_TYRE_RATE, -0.095, FRONT_STOPS.staticOffsetM);
const REAR_BODY_HEIGHT = modBodyHeightM(RADIUS, (REAR_STATIC_LOAD_N + REAR_HUB_KG * 9.81) / HOT_TYRE_RATE, -0.09, REAR_STOPS.staticOffsetM);
const CG_HEIGHT = Number((FRONT_BODY_HEIGHT + (REAR_BODY_HEIGHT - FRONT_BODY_HEIGHT) * (1 - FRONT_WEIGHT)).toFixed(4));
const FRONT_TARGET_HEIGHT = Number((FRONT_BODY_HEIGHT + FRONT_PICKUP_Y).toFixed(4));
const REAR_TARGET_HEIGHT = Number((REAR_BODY_HEIGHT + REAR_PICKUP_Y).toFixed(4));
/** Floor plane between the pickups [spec RIDE]: the height this model reads the ride at, both axles */
const FLOOR_Y = 0.5 * (FRONT_PICKUP_Y + REAR_PICKUP_Y);
/** The body's pitch at rest (deg, + nose down) [derived] */
const STATIC_RAKE_DEG = (Math.asin((REAR_TARGET_HEIGHT - FRONT_TARGET_HEIGHT) / WHEELBASE) * 180) / Math.PI;

// ---------------------------------------------------------------------------
// Aero [spec aero.ini, the *.lut files]: each element's CHORD × SPAN, POSITION and ANGLE, its tables × CL_GAIN / CD_GAIN
// ---------------------------------------------------------------------------

/** A table moved along its axis */
const shiftX = (lut: LutPoints, dx: number): LutPoints => lut.map(([x, v]) => [Number((x + dx).toFixed(5)), v]);
/** A table × a gain */
const scaleY = (lut: LutPoints, k: number): LutPoints => lut.map(([x, v]) => [x, Number((v * k).toFixed(6))]);
/**
 * The data's angle tables read the element's ANGLE with the body at rest; this model's floor elements read the body's
 * whole pitch, rake included, so their tables move by the static rake less that angle (as the M6's) [derived]
 */
const toRake = (lut: LutPoints, angleDeg: number): LutPoints => shiftX(lut, STATIC_RAKE_DEG - angleDeg);
/**
 * The data's ground-height tables read the element's own height off the road; this model reads the floor plane's at
 * the element's axle, so each table moves by how far the element sits above the plane (its POSITION y less the
 * pickups') [spec, derived]
 */
const atElement = (lut: LutPoints, y: number): LutPoints => shiftX(lut, Number((FLOOR_Y - y).toFixed(4)));
/** YAW_CL_GAIN as a table: CL × (1 + gain · |yaw| in radians), at the slide angles the car meets (|deg| → ×) [spec, derived] */
const yawTable = (yawGain: number): LutPoints =>
  [0, 2, 5, 10, 20, 30].map((deg) => [deg, Number(Math.max(0, 1 + (yawGain * deg * Math.PI) / 180).toFixed(4))]);
/** A table that is 1 whatever its input [spec empty.lut] */
const ONE: LutPoints = [
  [-10, 1],
  [10, 1],
];

/** The splitter's tables [spec wing_front_AOA_CL.lut, _AOA_CD.lut, _GH_CL.lut, _GH_CD.lut] */
const SPLITTER_CL: LutPoints = [
  [-5, 0.3],
  [-4, 0.365],
  [-3, 0.41],
  [-2, 0.45],
  [-1, 0.475],
  [-0.5, 0.49],
  [0, 0.5],
  [0.5, 0.51],
  [1, 0.52],
  [2, 0.525],
  [3, 0.52],
  [4, 0.505],
  [5, 0.475],
];
const SPLITTER_CD: LutPoints = [
  [-5, 0.2],
  [-4, 0.202],
  [-3, 0.205],
  [-2, 0.21],
  [-1, 0.215],
  [-0.5, 0.225],
  [0, 0.23],
  [0.5, 0.23],
  [1, 0.233],
  [2, 0.24],
  [3, 0.25],
  [4, 0.265],
  [5, 0.28],
];
const SPLITTER_GH_CL: LutPoints = [
  [0.03, 1.3],
  [0.033, 1.2],
  [0.036, 1.12],
  [0.039, 1.07],
  [0.042, 1.04],
  [0.045, 1.02],
  [0.0465, 1.01],
  [0.048, 1.005],
  [0.05, 1],
  [0.052, 0.995],
  [0.054, 0.99],
  [0.056, 0.98],
  [0.058, 0.965],
  [0.06, 0.945],
];
const SPLITTER_GH_CD: LutPoints = [
  [0.03, 0.3],
  [0.033, 0.75],
  [0.036, 0.85],
  [0.039, 0.91],
  [0.042, 0.95],
  [0.045, 0.98],
  [0.0465, 0.99],
  [0.048, 0.995],
  [0.05, 1],
  [0.052, 1.005],
  [0.054, 1.01],
  [0.056, 1.02],
  [0.058, 1.035],
  [0.06, 1.05],
];
/** The rear wing's tables against its angle [spec wing_rear_AOA_CL.lut, _AOA_CD.lut]; no ground-height tables */
const REAR_WING_CL: LutPoints = [
  [-5, -0.15],
  [-4, -0.04],
  [-3, 0.04],
  [-2, 0.11],
  [-1, 0.17],
  [0, 0.22],
  [1, 0.27],
  [2, 0.33],
  [3, 0.4],
  [4, 0.48],
  [5, 0.57],
  [6, 0.67],
  [7, 0.78],
  [8, 0.9],
  [9, 1],
  [10, 1.05],
  [11, 1.06],
  [12, 0.88],
  [13, 0.54],
];
const REAR_WING_CD: LutPoints = [
  [-5, 0.07],
  [-4, 0.08],
  [-3, 0.095],
  [-2, 0.11],
  [-1, 0.13],
  [0, 0.16],
  [1, 0.2],
  [2, 0.25],
  [3, 0.31],
  [4, 0.38],
  [5, 0.46],
  [6, 0.56],
  [7, 0.68],
  [8, 0.83],
  [9, 1],
  [10, 1.2],
  [11, 1.45],
  [12, 1.25],
  [13, 0.75],
];
/** The diffuser's tables [spec wing_diffuser_AOA_CL.lut, _AOA_CD.lut, _GH_CL.lut, _GH_CD.lut] */
const DIFFUSER_CL: LutPoints = [
  [-10, 0.08],
  [-5, 0.14],
  [-1, 0.18],
  [0, 0.196],
  [1, 0.21],
  [3, 0.24],
  [5, 0.22],
  [10, 0.18],
];
const DIFFUSER_CD: LutPoints = [
  [-10, 0.0092],
  [-5, 0.0085],
  [-1, 0.0095],
  [0, 0.01],
  [1, 0.011],
  [3, 0.013],
  [5, 0.017],
  [10, 0.03],
];
const DIFFUSER_GH_CL: LutPoints = [
  [0.048, 1.5],
  [0.052, 1.34],
  [0.055, 1.23],
  [0.058, 1.15],
  [0.061, 1.09],
  [0.063, 1.05],
  [0.065, 1.02],
  [0.067, 1],
  [0.069, 0.99],
  [0.072, 0.98],
  [0.075, 0.975],
  [0.08, 0.97],
];
const DIFFUSER_GH_CD: LutPoints = [
  [0.048, 1.2],
  [0.052, 1.12],
  [0.055, 1.075],
  [0.058, 1.045],
  [0.061, 1.025],
  [0.063, 1.01],
  [0.065, 1],
  [0.067, 0.99],
  [0.069, 0.97],
  [0.072, 0.94],
  [0.075, 0.9],
  [0.08, 0.85],
];
/** The dive planes' tables, upper and lower the same against angle [spec wing_diveplaneT/B_AOA_CL.lut, _AOA_CD.lut] */
const DIVE_CL: LutPoints = [
  [-4, 0.2],
  [-3, 0.25],
  [-2, 0.32],
  [-1, 0.4],
  [0, 0.5],
  [1, 0.6],
  [2, 0.7],
  [3, 0.9],
  [4, 1.1],
  [5, 1.3],
  [6, 1.5],
];
const DIVE_CD: LutPoints = [
  [-4, 0.05],
  [-3, 0.055],
  [-2, 0.065],
  [-1, 0.08],
  [0, 0.1],
  [1, 0.11],
  [2, 0.13],
  [3, 0.16],
  [4, 0.2],
  [5, 0.25],
  [6, 0.31],
];
/**
 * Their ground-height tables [spec wing_diveplaneT_GH_*.lut, wing_diveplaneB_GH_*.lut]: the same shape, the upper pair's
 * 0.12 m higher, as they sit
 */
const diveGh = (base: number, cl: boolean): LutPoints =>
  (cl
    ? [1.035, 1.025, 1.015, 1.01, 1.005, 1.001, 1, 0.999, 0.995, 0.985, 0.975, 0.96]
    : [1.01, 0.995, 0.98, 0.99, 0.995, 0.999, 1, 1.001, 1.005, 1.01, 1.02, 1.035]
  ).map((v, i) => [Number((base + [0, 0.01, 0.015, 0.02, 0.025, 0.03, 0.035, 0.04, 0.045, 0.05, 0.06, 0.07][i]).toFixed(3)), v]);

/**
 * A dive plane [spec WING_4–WING_7]: 0.33 × 0.2 m at 0°, 1.915 m ahead of the CG, the upper pair 0.07 m below the CG's
 * level and the lower 0.19 m below, CL_GAIN 1, CD_GAIN 1, YAW_CL_GAIN −0.05. Each reads the front axle's ride height
 */
const divePlane = (y: number, ghBase: number): WingData => ({
  name: 'FRONT_WING',
  area: Number((0.33 * 0.2).toFixed(4)),
  positionZ: 1.915,
  angleDeg: 0,
  heightRef: 'front',
  lutAOA_CL: DIVE_CL,
  lutAOA_CD: DIVE_CD,
  lutGH_CL_mult: atElement(diveGh(ghBase, true), y),
  lutGH_CD_mult: atElement(diveGh(ghBase, false), y),
  lutYaw_CL_mult: yawTable(-0.05),
  dragY: y,
});

/** The body's drag area [spec WING_0: 1.23 × 1.545 m, CD 1 (empty.lut) × CD_GAIN 0.33; CL_GAIN × empty_0.lut = 0] */
const BODY_CDA = 1.23 * 1.545 * 0.33;
/** Each brake duct's drag area at the default opening, fully open [spec WING_11, WING_12: 0.22 × 0.1 m, CD 0.6 at 0] */
const DUCT_CDA = 0.22 * 0.1 * 0.6;

/**
 * Seven elements and the body [spec aero.ini]. At rest (the pickups 49 / 51 mm up, the rear wing at its 6°) CL·A ≈ 1.55
 * m², ≈ 53 % of it on the front axle, for CD·A ≈ 1.18 m²:
 *  - the splitter 2.0 m ahead of the CG (0.7 m ahead of the front axle): CL·A 0.66, CD·A 0.31; it gains downforce as
 *    its edge nears the road (× 1.3 at 30 mm off it) and drags less there;
 *  - the rear wing 2.3 m behind (0.9 m behind the rear axle), 0.73 m above the CG: CL·A 0.44, CD·A 0.18;
 *  - the diffuser 1.9 m behind: CL·A 0.36, gaining as it nears the road (× 1.5 at 48 mm);
 *  - the four dive planes on the nose: CL·A 0.13 between them, CD·A 0.03;
 *  - the body: CD·A 0.63, no lift, and the two brake ducts' 0.03 (the body's drag, at the CG's height).
 * The setup moves only the rear wing, in whole degrees from 0 to 9 [spec setup.ini WING_2]. The splitter's and the
 * diffuser's drag act 0.33 / 0.32 m below the CG, the wing's 0.73 m above [spec POSITION].
 */
const AERO: AeroData = {
  front_lift: 0,
  rear_lift: 0,
  drag: Number((BODY_CDA + 2 * DUCT_CDA).toFixed(4)),
  // [spec WING_0, WING_11, WING_12 POSITION]
  dragCentreY: 0,
  wings: [
    // [spec WING_1 Splitter: 0.73 × 1.834 m at 0°, CL_GAIN 1, CD_GAIN 1, YAW_CL_GAIN −0.05]; as this model's floor element
    // it reads the body's pitch, and the front axle's ride height
    {
      name: 'VENTURI_FLOOR',
      area: Number((0.73 * 1.834).toFixed(4)),
      positionZ: 2.015,
      angleDeg: 0,
      heightRef: 'front',
      lutAOA_CL: toRake(SPLITTER_CL, 0),
      lutAOA_CD: toRake(SPLITTER_CD, 0),
      lutGH_CL_mult: atElement(SPLITTER_GH_CL, -0.33),
      lutGH_CD_mult: atElement(SPLITTER_GH_CD, -0.33),
      lutYaw_CL_mult: yawTable(-0.05),
      dragY: -0.33,
    },
    // [spec WING_2 Rear Wing: 0.36 × 1.834 m at 6°, CL_GAIN 1, CD_GAIN 0.5, YAW_CL_GAIN −0.04]
    {
      name: 'REAR_WING',
      area: Number((0.36 * 1.834).toFixed(4)),
      positionZ: -2.265,
      angleDeg: 6,
      heightRef: 'rear',
      lutAOA_CL: REAR_WING_CL,
      lutAOA_CD: scaleY(REAR_WING_CD, 0.5),
      lutGH_CL_mult: ONE,
      lutGH_CD_mult: ONE,
      lutYaw_CL_mult: yawTable(-0.04),
      dragY: 0.73,
    },
    // [spec WING_3 Diffuser: 1 × 1.834 m at 0°, CL_GAIN 1, CD_GAIN 1, YAW_CL_GAIN −0.04]; a floor element on the rear
    // axle's ride height
    {
      name: 'VENTURI_FLOOR',
      area: 1.834,
      positionZ: -1.865,
      angleDeg: 0,
      heightRef: 'rear',
      lutAOA_CL: toRake(DIFFUSER_CL, 0),
      lutAOA_CD: toRake(DIFFUSER_CD, 0),
      lutGH_CL_mult: atElement(DIFFUSER_GH_CL, -0.32),
      lutGH_CD_mult: atElement(DIFFUSER_GH_CD, -0.32),
      lutYaw_CL_mult: yawTable(-0.04),
      dragY: -0.32,
    },
    // [spec WING_4, WING_5 Diveplane TL / TR]
    divePlane(-0.07, 0.27),
    divePlane(-0.07, 0.27),
    // [spec WING_6, WING_7 Diveplane BL / BR]
    divePlane(-0.19, 0.15),
    divePlane(-0.19, 0.15),
  ],
  wakeSensitivity: { damageDragMult: 0.18, frontLiftWakeMult: 1, diffuserDraftLiftMult: 1 },
  // A closed body, as the GT3s: a tow takes ≈ 25 % off its drag a car length behind another car, ≈ 14 % 30 m back
  // (aero-wake.ts `TOW_DRAG_CUT`)
  towDragMult: 1.15,
  front_target_height: FRONT_TARGET_HEIGHT,
  rear_target_height: REAR_TARGET_HEIGHT,
  floorOffsetY: FLOOR_Y,
  // The body's ground collider: its underside 0.30 m below the CG, from 1.5 m ahead of it to 1.3 m behind [spec
  // colliders.ini COLLIDER_0 CENTRE, SIZE]
  plank: { y: -0.3, frontZ: 1.5, rearZ: -1.3 },
  drsTransitionS: 0.25,
  drsCloseThrottle: 0.5,
  airDensity: 1.225,
};

/**
 * 0.265 m wide, R 0.325 m on a 0.2413 m rim radius at both ends [spec tyres.ini WIDTH, RADIUS, RIM_RADIUS]; the
 * radius grows 0.005 mm per rad/s of spin, ≈ 1 mm at 250 km/h [spec RADIUS_ANGULAR_K]
 */
const geometry = (): TyreGeometry => ({
  width: 0.265,
  radius: RADIUS,
  rimRadius: 0.2413,
  verticalRateScale: 1,
  radiusGrowthPerRadS: 5e-6,
});

/** Slip ratio at the peak of the drive force: tan(FRICTION_LIMIT_ANGLE) / CX_MULT of theoretical slip [derived] */
const peakSlipRatio = (frictionLimitDeg: number, cxMult: number) => {
  const theoretical = Math.tan((frictionLimitDeg * Math.PI) / 180) / cxMult;
  return Number((theoretical / (1 - theoretical)).toFixed(4));
};

/** Radial stiffness against inflation (psi gauge → N/m): RATE at the static pressure + PRESSURE_SPRING_GAIN per psi [spec] */
const PRESSURE_SPRING: LutPoints = [12, 16, 21, 24, 28, 30, 35, 40].map((p) => [p, Math.round(TYRE_RATE + TYRE_RATE_PER_PSI * (p - STATIC_PSI))]);

/**
 * The "Slick Hard" [spec tyres.ini FRONT / REAR, the only compound]: peak μ from the load tables, 1.54 sideways and 1.50
 * along the tyre at FZ0 (3335 N on the fronts, 3935 N on the rears), falling to 1.27 / 1.25 by 5.5 kN on the fronts
 * (6.9 / 6.8 kN on the rears) [spec DY_CURVE, DX_CURVE]. It peaks at 7.3° of slip [spec FRICTION_LIMIT_ANGLE], the
 * peak growing 3.9 % per FZ0 of load, and falls to 86.5 % past it. Heat capacities and cooling are this sim's GT3
 * slick's (the M6's) [est]: the data's thermal constants are for another tyre model.
 */
const DRY: TyresCompoundData = {
  name: 'Slick Hard',
  shortName: 'H',
  tyre_compound: 'PhysicsTyreCompound_GT3_Hard',
  // Sliding under load wears in proportion [spec VIRTUALKM USE_LOAD, WEAR_CURVE H_front.lut]; the rear's table falls
  // faster past 31 km (88 % at 36 against the front's 95): one curve here, the front's
  wear: {
    curve: [
      [0, 99.5],
      [0.48, 100],
      [0.72, 100],
      [1.2, 100],
      [2.4, 100],
      [7.2, 99],
      [24, 98],
      [31.2, 96],
      [36, 95],
      [41, 88],
    ],
    loadScaled: true,
  },
  front: geometry(),
  rear: geometry(),
  modelData: {
    // The load tables at FZ0 [spec DY_CURVE, DX_CURVE, FZ0], and the power law they replace [spec LS_EXPY, LS_EXPX]
    Dy0: 1.54,
    Dx0: 1.5,
    lsExpY: 0.7805,
    lsExpX: 0.8005,
    Fz0: 3335,
    // [spec H_dyF.lut, H_dxF.lut]: peak μ against load (N)
    dyCurve: [
      [0, 2.47],
      [3335, 1.54],
      [5500, 1.27],
    ],
    dxCurve: [
      [0, 2.42],
      [3335, 1.5],
      [5500, 1.25],
    ],
    // A brush tyre on the mod's shape data: the peak slip angle [spec FRICTION_LIMIT_ANGLE], its growth with load and
    // with a soft tyre [spec FLEX_GAIN, PRESSURE_FLEX_GAIN], the fuller rising branch [spec XMU], the longitudinal
    // stiffness [spec CX_MULT] and the grip lost to sliding speed [spec SPEED_SENSITIVITY]; the friction circle (no
    // COMBINED_FACTOR in the data)
    curve: 'brush',
    curveFullness: 0.2,
    friction_limit_angle: 7.3,
    peakSlipLoadGain: 0.039,
    peakSlipPressureGain: -0.03,
    combinedExponent: 2,
    longStiffnessMult: 1.08,
    speedSensitivity: 0.002685,
    // Unused by a brush tyre (the magic-formula family's stiffness law)
    pKy2: 3.65,
    slip_ratio_limit: peakSlipRatio(7.3, 1.08),
    new_combined: false,
    fx_shift_SA: 0,
    fx_scale_SA: 0,
    fy_shift_SR: 0,
    fy_scale_SR: 0,
    // [spec FALLOFF_LEVEL, FALLOFF_SPEED]
    use_slip_falloff: true,
    falloff_level: 0.865,
    falloff_slope: 2.8,
    // [spec RELAXATION_LENGTH]
    relaxationLengthX: 0.2862,
    relaxationLengthY: 0.2862,
    // 12 N + 0.00055 N·s²/m² per kN of load [spec ROLLING_RESISTANCE_0 / _1]
    rollingResistance: 0.012,
    rollingResistanceSpeedSq: 5.5e-7,
    // [spec ROLLING_RESISTANCE_SLIP]; no more past the peak slip, as the M6's [est]
    rollingResistanceSlipGain: 3.895,
    rollingResistanceSlipMax: 1,
    // [spec DAMP]
    verticalDamping: 500,
    // [spec BRAKE_DX_MOD]
    brakeDxMod: 0.06,
  },
  thermalData: {
    // Grip against tread temperature (°C) [spec tcurve_H.lut]: full from 80 to 90 °C, 60 % cold
    thermalPerformanceCurve: [
      [0, 0.6],
      [10, 0.72],
      [20, 0.8],
      [30, 0.87],
      [40, 0.915],
      [50, 0.95],
      [60, 0.975],
      [70, 0.995],
      [80, 1],
      [90, 1],
      [95, 0.99],
      [100, 0.98],
      [120, 0.92],
      [140, 0.84],
      [160, 0.74],
      [180, 0.62],
      [200, 0.48],
      [250, 0.22],
    ],
    // The curve's full span [derived]
    optimalTempC: [80, 90],
    // [spec GRAIN_GAIN / GRAIN_GAMMA, BLISTER_GAIN / BLISTER_GAMMA]; the graining wears off as the tread slides
    tread: { grainGain: 0.5, grainGamma: 1, blisterGain: 0.5, blisterGamma: 1, wearOffWithSlip: true },
    // As the M6's slicks [est]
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
    pressureSpringCurve: PRESSURE_SPRING,
    // [spec PRESSURE_RR_GAIN]
    pressureRollingGain: 0.046,
    pressureGripSensitivity: 1.0,
    // 0.45 % of grip per psi off the ideal [spec PRESSURE_D_GAIN]
    pressureGripLossPerPsi: 0.0045,
    // Set in the garage's 25 °C [est]; out of the blankets at 30 °C [spec ADDITIONAL1 BLANKETS_TEMP]
    coldRefC: 25,
    blanketC: 30,
  },
  camberData: {
    // [spec CAMBER_GAIN, DCAMBER_0, DCAMBER_1, DCAMBER_LUT]: lateral grip rises as the tyre leans in, 5 % at 5°, 12 % at
    // 10°, held past 15°
    camberGain: 0.11,
    contact_camber_c1: 1,
    contact_camber_c2: 40,
    dcamber0: 1.8,
    dcamber1: -13,
    dcamberLut: [
      [-15, 1.2],
      [-10, 1.12],
      [-5, 1.05],
      [0, 1],
      [2, 0.98],
    ],
    dcamber0_x: 0,
    dcamber1_x: -6,
  },
  // The rear: its own reference load and load tables [spec REAR FZ0, H_dyR.lut, H_dxR.lut]; every other value the
  // front's [spec]
  rearOverride: {
    modelData: {
      Fz0: 3935,
      dyCurve: [
        [0, 2.47],
        [3935, 1.54],
        [6895, 1.27],
      ],
      dxCurve: [
        [0, 2.42],
        [3935, 1.5],
        [6800, 1.25],
      ],
    },
  },
};

/** The dry tyre in all three dry slots, and rain tyres on its carcass [est]: the mod has none */
const TYRES = {
  PhysicsTyreCompound_GT3_Hard: DRY,
  PhysicsTyreCompound_GT3_Intermediate: deriveRainCompound(DRY, 'intermediate', 'PhysicsTyreCompound_GT3_Intermediate', 'Intermediate'),
  PhysicsTyreCompound_GT3_Wet: deriveRainCompound(DRY, 'wet', 'PhysicsTyreCompound_GT3_Wet', 'Wet'),
} satisfies Partial<Record<PhysicsTyreCompound, TyresCompoundData>>;

/** Inertia of a box of the car's mass (a × b m across the axis) [spec car.ini INERTIA 1.62 × 0.98 × 2.77 m, derived] */
const box = (a: number, b: number) => (MASS / 12) * (a * a + b * b);

/**
 * The brakes' torque from the line pressure, as the data's advanced brakes work it out [spec brakes.ini
 * USE_ADVANCED_SYSTEM 1]: MAX_PRESSURE_SUM psi split between the axles by FRONT_SHARE, on the listed pistons at the
 * discs' effective radius, at the pads' best (PERF_CURVE 1.0), as the M6's [derived]
 */
const PSI_PA = 6894.757;
const LINE_PSI = 795.06;
const PRESSURE_FRONT_SHARE = 0.61;
const DISC_RADIUS = 0.1445;
const pistons = (n: number, d: number) => (n * Math.PI * d * d) / 4;
const FRONT_BRAKE_NM = LINE_PSI * PSI_PA * PRESSURE_FRONT_SHARE * pistons(4, 0.034) * DISC_RADIUS;
const REAR_BRAKE_NM = LINE_PSI * PSI_PA * (1 - PRESSURE_FRONT_SHARE) * pistons(2, 0.031) * DISC_RADIUS;

export const COPA_MONTANA_CONFIG = {
  screenName: 'Chevrolet Copa Montana',
  chassis: {
    // With driver, no fuel [spec TOTALMASS]
    totalMassKg: MASS,
    // [spec CG_LOCATION]
    frontWeightFraction: FRONT_WEIGHT,
    // [spec WHEELBASE, TRACK]
    wheelbase: WHEELBASE,
    trackWidthFront: 1.48,
    trackWidthRear: 1.48,
    cgHeight: CG_HEIGHT,
    // Pitch and roll from the data's box [spec car.ini INERTIA]. Yaw from the body's own outer box, 1.83 m across the
    // arches and 4.62 m long as the model measures [est], as the data's box is meant to be the car's size: on its
    // 1.62 × 2.77 m the yaw inertia was 1100 kg·m² (a dynamic index k²/ab of 0.48; 1.16 here), and a step steer at
    // 200 km/h overshot the yaw rate by 61 % (the M6 26 %)
    inertia: { pitch: box(0.98, 2.77), roll: box(1.62, 0.98), yaw: box(1.83, 4.62) },
    // [spec HUB_MASS]
    unsprungMassFront: FRONT_HUB_KG,
    unsprungMassRear: REAR_HUB_KG,
    // The tank sits 0.74 m behind the CG and 0.09 m below it [spec FUELTANK POSITION]
    fuelTank: { y: -0.09, z: -0.74 },
    // [spec tyres.ini ANGULAR_INERTIA]
    wheelInertiaFront: 1.6,
    wheelInertiaRear: 1.65,
    // 230° of rim lock each way on a 14.4:1 rack [spec STEER_LOCK, STEER_RATIO]
    maxRoadWheelDeg: 230 / 14.4,
    // A racing rack, tie-rods and uprights on a tube frame, as the M6's [est]
    steerComplianceDegPerKN: 0.22,
    // The kingpin (WBTYRE_BOTTOM → WBTYRE_TOP) leans back 5.6° and meets the ground 31 mm ahead of the contact patch
    // [derived]
    ffbMechanicalTrailM: 0.031,
    // The short trail puts little through the rack (a RISE lap's p98 0.46 and parked 0.33 on 600 Nm); a 540 Nm
    // full-force scale brings steady-corner and lap use into line with the rest of the fleet without clipping [est]
    ffbReferenceNm: 540,
    // Hydraulic power steering on the 14.4:1 rack, as the M6's [est]
    powerSteering: { steeringRatio: 14.4, deadbandNm: 2, rampNm: 15, maxRatio: 1.4, speedFadeMs: [20 / 3.6, 80 / 3.6] },
    // The body's plan at barrier height, measured from copa-montana.glb (`scripts/cars/measure-car-plans.ts`)
    bodyPlan: [[0.0, 2.28], [0.48, 2.24], [0.76, 2.1], [0.89, 1.66], [0.84, -2.3], [0.0, -2.33]],
    // Torsional stiffness between the axle structures: a welded steel tube frame [est]
    chassisTorsion: { torsionalStiffnessNmPerDeg: 28_000, torsionalDampingNmsPerDeg: 240, frontRollInertiaShare: 0.5 },
  },
  engine: ENGINE,
  ers: ERS,
  performanceModes: { PSH: mode('PSH'), RAC: mode('RAC'), BAL: mode('BAL'), LIC: mode('LIC'), CHR: mode('CHR') },
  gearbox: GEARBOX,
  // 550 Nm clutch; the auto clutch closes by 1500 rpm [spec CLUTCH, AUTOCLUTCH MIN_RPM 0, MAX_RPM 1500]. That is below
  // the 1730 rpm idle, so from rest it closed on an idling engine that bogged to 650 rpm (0-100 km/h 5.6 s): in first
  // the window moves up to end at 4500 rpm, where the getaway stops improving (0-100 4.5 s, the rears at 9 % slip)
  // [est, flat-pad launches 8 Dec 2026]
  clutch: { maxTorqueNm: 550, biteRpm: 0, lockRpm: 1500, launchRpm: 4500, antiStall: true },
  // Locking torque = preload + POWER / COAST × input torque [spec DIFFERENTIAL]
  differential: {
    type: 'LSD_Ramp',
    settings: { power: 0.4, coast: 0.25, preload: 90, friction_faces: 1, power_ramp_deg: 45, coast_ramp_deg: 45 },
    // Solid steel halfshafts with CV joints, as the M6's [est]
    halfshaft: { stiffnessNmPerRad: 11_500, dampingNmsPerRad: 31 },
  },
  // The data's brakes work from the line pressure (an extension's advanced brakes): 795 psi between the axles, 61 % of
  // it to the front [spec MAX_PRESSURE_SUM, FRONT_SHARE], on four 34 mm pistons at the front and two 31 mm at the rear,
  // at a 144.5 mm disc radius [spec PISTON_DIAMETER_n, DISC_EFFECTIVE_RADIUS], times the pads' best μ of 1.0: 1755 Nm
  // at the front and 466 at the rear, 2221 Nm with 79 % of it on the front [derived]. Its MAX_TORQUE of 2915 at 61 %
  // is the copy players without the extension brake with, 31 % more torque than the line pressure gives. Bias adjustable in 0.2 % steps of the pressure, no handbrake [spec].
  // The pads grip 57 % cold, 94 % at 200 °C and fully from 350 to 450 °C, falling to 85 % at 700 and 36 % at 1000
  // [spec PERF_CURVE brake_temp.lut, front and rear the same]. Iron discs [est]; 35 °C out of the garage, as the M6's
  brakes: {
    maxTorqueNm: Number((FRONT_BRAKE_NM + REAR_BRAKE_NM).toFixed(2)),
    front_bias: Number((FRONT_BRAKE_NM / (FRONT_BRAKE_NM + REAR_BRAKE_NM)).toFixed(4)),
    handbrakeTorqueNm: 0,
    ebbStep: 0.002,
    brakeByWire: false,
    discMaterial: 'endurance-steel',
    padMuCurve: [
      [0, 0.571],
      [100, 0.802],
      [200, 0.935],
      [300, 0.99],
      [350, 1],
      [450, 1],
      [500, 0.995],
      [700, 0.854],
      [750, 0.814],
      [800, 0.75],
      [850, 0.669],
      [900, 0.54],
      [950, 0.433],
      [1000, 0.358],
    ],
    garageDiscTempC: 35,
    discStartTempC: 195,
    migration: { amount: 0, rampStart: 0 },
  },
  suspensions: SUSPENSIONS,
  aero: AERO,
  tyreCompounds: TYRES,
  compoundSlots: {
    soft: 'PhysicsTyreCompound_GT3_Hard',
    medium: 'PhysicsTyreCompound_GT3_Hard',
    hard: 'PhysicsTyreCompound_GT3_Hard',
    intermediate: 'PhysicsTyreCompound_GT3_Intermediate',
    wet: 'PhysicsTyreCompound_GT3_Wet',
  },
} satisfies CarPhysicsConfig;

/** The slick's peak brake and drive slip as the tyre model reads them (`nominalPeakBrakeSlip`, `nominalPeakDriveSlip`) */
const PEAK_BRAKE_SLIP = 0.106;
const PEAK_DRIVE_SLIP = 0.1346;
const TC_LEVELS = tcLevelsForPeak(PEAK_DRIVE_SLIP);

/**
 * No driver aids in the data [spec electronics.ini: TC PRESENT 0, no ABS]: pro drives without them. The tables only
 * feed the assisted presets and the autopilot, both on the one scale every car shares (abs-levels.ts, tc-levels.ts)
 * from the slick's peak slips [derived]: the car never had switch positions of its own to keep, so the autopilot reads
 * the same tables. The rates are the Zonda's [est]
 */
export const COPA_MONTANA_ELECTRONICS = {
  absLevels: [...ABS_LEVEL_PEAK_SHARE].reverse().map((share) => share * PEAK_BRAKE_SLIP),
  absDefault: 0.1,
  absRateHz: 200,
  tcLevels: TC_LEVELS,
  autopilotTcLevels: TC_LEVELS,
  tcDefault: 0.1,
  tcRateHz: 150,
  tcMinSpeedKmh: 20,
  tcLateralTightening: { gain: 0.055, exponent: 1.3, floor: 0.5 },
  tcDryRearSlide: { gain: 1.0, from: 0.65 },
};
