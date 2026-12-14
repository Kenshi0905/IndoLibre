/**
 * Mazda MX-5 NE GT4 vehicle data for `VehiclePhysics` (same data model as the f12026-car, see `F12026CarConfig`): a
 * turbocharged four in the front, a six-speed sequential box and rear-wheel drive, on GT4 slicks.
 *
 * The numbers come from iballobar13's Mazda MX-5 NE GT4 mod, mapped onto this model:
 *  - [spec]     taken from the mod's data (car / engine / drivetrain / suspensions / tyres / aero / brakes /
 *               electronics / setup); the file and key are named where it helps
 *  - [derived]  computed from other values in this file
 *  - [est]      an estimate where this model needs a value the mod's data doesn't have
 *
 * One turbo, no hybrid or DRS; ABS and traction control with their own switch positions (electronics.ini). Double
 * wishbones at both ends on progressive springs, one dry slick, and four aero elements: the body, a front splitter, the
 * rear wing and a diffuser. 51 % of the sprung weight sits on the front wheels.
 *
 * Not carried: the engine's second map (the default, map 1, is full power), the turbo's flow kept through an ignition
 * cut, the tyres' camber-dependent radial rate and longitudinal camber grip, the rear tyre's own wear and heat
 * constants (the front's are used, see below), and the brakes' heat model (one pad curve, the front's).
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
  TurboData,
  TyreGeometry,
  TyresCompoundData,
  WingData,
} from '../f12026-car/F12026CarConfig';
import { deriveRainCompound, turboSteadyBoost } from '../f12026-car/F12026CarConfig';
import { acLagSeconds } from '../ac-physics-rate';
import { modBodyHeightM, modCornerStops } from '../mod-suspension';
import { ABS_LEVEL_PEAK_SHARE } from '../abs-levels';
import { tcLevelsForPeak, tcOneShare } from '../tc-levels';

/** Driveline efficiency of this model; the wheel torque curve is divided by it for crank torque */
const DRIVELINE_EFFICIENCY = 0.92;

/**
 * One turbo [spec TURBO_0]: it asks for MAX_BOOST 1.1 × (throttle × rpm / 2240)^2.3, never past 1.1 (its WASTEGATE,
 * 1.15, is above that), and the torque is × (1 + the boost). The boost law reads the throttle through its own curve:
 * nothing under 30 % of the plate, then linearly to all of it [spec EXT_GAS_CURVE]. Flat out the boost is full from
 * 2240 rpm and 24 % of it at the 1210 rpm idle. LAG_UP 0.994 / LAG_DN 0.9925, per step at the data's 333 Hz
 * (`acLagSeconds`): a 0.50 s spool-up and a 0.40 s run-down [derived]. This model spools faster with the exhaust flow,
 * so the 0.50 s is set at 5000 rpm, the middle of the power band [est]. DISPLAY_MAX_BOOST 1.1 on the gauge [spec]
 */
const TURBO: TurboData = {
  maxBoost: 1.1,
  referenceRpm: 2240,
  gamma: 2.3,
  spoolUpS: acLagSeconds(0.994),
  spoolRefRpm: 5000,
  spoolDownS: acLagSeconds(0.9925),
  displayMaxBoostBar: 1.1,
  throttleInBoostLaw: true,
  gasCurve: [
    [0, 0],
    [0.3, 0],
    [1, 1],
  ],
};

/**
 * Wheel torque before the turbo (rpm → Nm) [spec power.lut]: 164 Nm at 4200 rpm, 344 Nm there with the boost; nothing
 * past 7510 rpm
 */
const WHEEL_TORQUE: [number, number][] = [
  [0, 99.01],
  [500, 113.05],
  [1400, 145.39],
  [2240, 148.77],
  [2500, 153.82],
  [3000, 160.52],
  [3500, 162.69],
  [4000, 163.56],
  [4200, 163.91],
  [4500, 163.13],
  [5000, 161.82],
  [5500, 161.39],
  [6000, 160.08],
  [6500, 157.04],
  [7000, 150.29],
  [7200, 147.64],
  [7500, 141.25],
  [7510, 0],
];

/** Points added between the table's, so the curve follows the boost's power law to where it is full (rpm) [derived] */
const BOOST_RPMS = [250, 750, 1000, 1210, 1750, 2000];
const lerpTorque = (rpm: number) => {
  const i = WHEEL_TORQUE.findIndex(([r]) => r >= rpm);
  const [r0, t0] = WHEEL_TORQUE[i - 1];
  const [r1, t1] = WHEEL_TORQUE[i];
  return t0 + ((t1 - t0) * (rpm - r0)) / (r1 - r0);
};
const CURVE_POINTS: [number, number][] = [...WHEEL_TORQUE, ...BOOST_RPMS.map((rpm) => [rpm, lerpTorque(rpm)] as [number, number])].sort(
  (a, b) => a[0] - b[0]
);

/**
 * Crank power (kW) at full throttle with the boost the turbo makes there in steady state, as this model's curve is (the
 * lag, and at part throttle the smaller boost, act on it at run time): ≈ 253 kW (339 hp) at the 7500 rpm limiter, ≈ 233
 * kW of it at the wheels, and 374 Nm of crank torque at 4200 rpm [derived]
 */
const POWER_CURVE: LutPoints = CURVE_POINTS.map(([rpm, nm]) => [
  rpm,
  Number(((((nm * (1 + turboSteadyBoost(TURBO, rpm))) / DRIVELINE_EFFICIENCY) * rpm * Math.PI) / 30 / 1000).toFixed(3)),
]);

const ENGINE = {
  powerCurve: POWER_CURVE,
  // Linear overrun torque from nothing at idle, 57.2 Nm at 7500 rpm [spec COAST_REF, NON_LINEARITY 0]
  coastCurve: [
    [0, 0],
    [1210, 0],
    [7500, 57.2],
    [8000, 61.747],
  ] as LutPoints,
  // Pedal → throttle: 30 % of the throttle in the first tenth of the pedal, then near linear [spec throttle.lut]
  throttleResponseCurve: [
    [0, 0],
    [0.1, 0.3],
    [0.2, 0.35],
    [0.3, 0.45],
    [0.4, 0.55],
    [0.5, 0.65],
    [0.6, 0.7],
    [0.7, 0.75],
    [0.8, 0.82],
    [0.9, 0.9],
    [1, 1],
  ] as LutPoints,
  // Throttle and intake filling, as the GT3s' [est]; the turbo's lag comes on top
  torqueResponseS: { rise: 0.03, fall: 0.02 },
  turbo: TURBO,
  // [spec MINIMUM]
  idleRpm: 1210,
  // Engine 0.155 + gearbox 0.012 [spec engine.ini / drivetrain.ini INERTIA]
  inertia: 0.167,
  // 50 Hz limiter: the cut lasts one cycle [spec LIMITER_HZ]
  limiterCutS: 1 / 50,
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

/**
 * Six-speed sequential on the setup's short 3.923 final drive (the long one, 3.552, is the other choice) [spec
 * drivetrain.ini, final.rto]: ≈ 258 km/h in sixth at the 7500 rpm limiter, which it reaches on the flat. An up-shift
 * is 50 ms between gears with the ignition cut for 60 ms [spec CHANGE_UP_TIME, AUTO_CUTOFF_TIME], and the control
 * unit's clutch let out from 50 ms and home at 120 ms [spec AUTOCLUTCH USE_ON_CHANGES, UPSHIFT_PROFILE]
 */
const GEARBOX = {
  ratios: [3.571, 2.357, 1.72, 1.27, 1.0, 0.886],
  reverse: 4.696,
  finalDrive: 3.923,
  shiftTimeS: 0.06,
  // [spec CHANGE_DN_TIME]
  downshiftTimeS: 0.15,
  // As the GT3s' [est]
  shiftTorqueFraction: 0.1,
  upshiftNeutralS: 0.05,
  upshiftCutS: 0.06,
  upshiftClutch: { releaseS: 0.05, homeS: 0.12 },
  // Down: 150 ms between gears with the control unit's 30 % blip, risen in 10 ms; the clutch let out from 140 ms and
  // home at 230 [spec CHANGE_DN_TIME, DOWNSHIFT_PROFILE, AUTOBLIP (ELECTRONIC=1, LEVEL 0.3)]; the down-shift protection
  // takes a gear that lands up to 550 rpm over the limiter [spec DOWNSHIFT_PROTECTION OVERREV]
  downshift: { neutralS: 0.15, clutchReleaseS: 0.14, clutchHomeS: 0.23, blip: { level: 0.3, riseS: 0.01 }, overRevRpm: 550 },
  efficiency: DRIVELINE_EFFICIENCY,
  gears: {
    // [spec LIMITER]
    redline_rpm: 7500,
    // [spec AUTO_SHIFTER UP, ai.ini UP]
    upshift_rpm: 7250,
    // [spec AUTO_SHIFTER DOWN, ai.ini DOWN]
    downshift_rpm: 3300,
    // Into a braking zone the auto box clicks down while the lower gear lands under 7000 rpm [est]
    brake_downshift_rpm: 7000,
  },
};

const damper = (slow_bump: number, fast_bump: number, slow_rebound: number, fast_rebound: number): DamperSettingsUnits => ({
  slow_bump,
  fast_bump,
  slow_rebound,
  fast_rebound,
});

const NO_DAMPER = damper(0, 0, 0, 0);

const MASS = 1195;
const WHEELBASE = 2.39;
/** Share of the sprung weight on the front axle [spec CG_LOCATION] */
const FRONT_WEIGHT = 0.51;
/** Hub masses [spec HUB_MASS] */
const FRONT_HUB_KG = 26.5;
const REAR_HUB_KG = 28.5;
/** Sprung load on a front / rear spring at static ride (N): the car less its hubs [derived] */
const SPRUNG_KG = MASS - 2 * FRONT_HUB_KG - 2 * REAR_HUB_KG;
const FRONT_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * FRONT_WEIGHT) / 2;
const REAR_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * (1 - FRONT_WEIGHT)) / 2;
/**
 * The tyres' radial rate at the 28 psi they run at hot (N/m): RATE at the 21 psi static pressure + PRESSURE_SPRING_GAIN
 * per psi [spec tyres.ini FRONT / REAR, the same]
 */
const HOT_TYRE_RATE = 226_227 + 6200 * (28 - 21);
/** Spring rates at the wheel and their rise per metre of the spring's deflection [spec SPRING_RATE, PROGRESSIVE_SPRING_RATE] */
const FRONT_SPRING = 71_300;
const FRONT_PROGRESSIVE = 123_000;
const REAR_SPRING = 92_600;
const REAR_PROGRESSIVE = 168_000;
/**
 * The data takes PROGRESSIVE_SPRING_RATE in the extension's corrected form (FIX_PROGRESSIVE_RATE=1): the rate rises that
 * much per metre, so the force is k·x + ½·P·x². The shared spring (`SuspensionSettingUnits.progressiveRate`) pushes
 * (k + p·x)·x, the same at p = P / 2 [spec suspensions.ini _EXTENSION FIX_PROGRESSIVE_RATE; derived]
 */
const progressiveForce = (rateRise: number) => rateRise / 2;
/**
 * The mod measures its stops from the suspension's design position, with the springs working on their rod lengths
 * (`mod-suspension.ts`): at static ride the fronts hang 33 mm below it and the rears 28 mm, so the stops are these far
 * from static [spec ROD_LENGTH, PACKER_RANGE, BUMPSTOP_UP / DN, PROGRESSIVE_SPRING_RATE; derived]. The fronts are 1.9
 * mm off their droop stop at rest, the rears 12.5 mm: as the data has them
 */
const FRONT_STOPS = modCornerStops({
  staticLoadN: FRONT_STATIC_LOAD_N,
  springRate: FRONT_SPRING,
  progressiveRate: progressiveForce(FRONT_PROGRESSIVE),
  rodLength: 0.07,
  packerRange: 0.108,
  bumpStopUp: 0.055,
  bumpStopDn: 0.035,
});
const REAR_STOPS = modCornerStops({
  staticLoadN: REAR_STATIC_LOAD_N,
  springRate: REAR_SPRING,
  progressiveRate: progressiveForce(REAR_PROGRESSIVE),
  rodLength: 0.055,
  packerRange: 0.09,
  bumpStopUp: 0.06,
  bumpStopDn: 0.04,
});
const mm = (m: number) => Number(m.toFixed(4));
/** No heave element: a spring that never engages */
const NO_HEAVE = { rate: 0, gap: 1, packerGap: 1, packerRate: 0 };

/**
 * Double wishbones front and rear: the mod's wheel rates with their progression, anti-roll bars, bump rubbers, bump
 * stops and dampers [spec suspensions.ini], the stops at their distance from static ride (above). The bump rubbers
 * come first, 71 mm up at the front and 63 mm at the rear, then the bump stops, 17 and 25 mm further, at
 * BUMP_STOP_RATE too. The springs stiffen 123 / 168 kN/m per metre of their deflection (PROGRESSIVE_SPRING_RATE, the
 * extension's corrected form): 6 % / 5 % stiffer than SPRING_RATE at static ride, 16 % / 14 % at the bump rubbers.
 * Hardpoints are [x inboard, y up, z forward] from the wheel centre [spec]. Camber gain and roll-centre heights are what
 * the kinematic solver gives on them at static [derived]: the front gains 7.5° of negative camber per metre of bump,
 * its roll centre 88 mm up; the rear 37.9° per metre, its roll centre 144 mm up.
 */
const SUSPENSIONS: SuspensionsData = {
  front: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // A coilover on the lower arm: the data's springs are wheel rates with no motion-ratio table [est]
    rockerProgressivityPerM: 0,
    // [spec STATIC_CAMBER]
    staticCamber: -2.5,
    camberGainKinematic: -7.5,
    // [spec SPRING_RATE, PROGRESSIVE_SPRING_RATE]
    springs: { wheel_rate: FRONT_SPRING, helper_rate: 0, helper_range: 0, progressiveRate: progressiveForce(FRONT_PROGRESSIVE) },
    heave: NO_HEAVE,
    // The bump rubber, then the bump stop, both at BUMP_STOP_RATE [spec PACKER_RANGE, BUMPSTOP_UP, BUMP_STOP_RATE]
    bumpStop: { range: mm(FRONT_STOPS.packerGapM), rate: 230_800, progression: 0, hardStop: { range: mm(FRONT_STOPS.bumpStopGapM), rate: 230_800 } },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(FRONT_STOPS.droopM),
    rollCentreHeight: 0.0882,
    // [spec ARB FRONT, FRONT_MOTION_RATIO 1]
    arb: 141_500,
    camberComplianceDegPerKN: 0.018,
    hardpoints: [
      [0.38302, 0.12311, 0.1348],
      [0.38302, 0.12451, -0.1669],
      [0.4552, -0.0696, -0.0333],
      [0.4259, -0.0811, -0.39616],
      [0.15479, 0.10951, -0.0321],
      [0.1005, -0.10102, -0.0025],
      [0.4552, -0.0296, 0.0589],
      [0.0948, -0.06012, 0.11691],
    ],
  },
  rear: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // [est as the front]
    rockerProgressivityPerM: 0,
    // [spec STATIC_CAMBER]
    staticCamber: -3.0,
    camberGainKinematic: -37.9,
    // [spec SPRING_RATE, PROGRESSIVE_SPRING_RATE]
    springs: { wheel_rate: REAR_SPRING, helper_rate: 0, helper_range: 0, progressiveRate: progressiveForce(REAR_PROGRESSIVE) },
    heave: NO_HEAVE,
    // [spec PACKER_RANGE, BUMPSTOP_UP, BUMP_STOP_RATE]
    bumpStop: { range: mm(REAR_STOPS.packerGapM), rate: 301_700, progression: 0, hardStop: { range: mm(REAR_STOPS.bumpStopGapM), rate: 301_700 } },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(REAR_STOPS.droopM),
    rollCentreHeight: 0.1441,
    // [spec ARB REAR, REAR_MOTION_RATIO 1]
    arb: 95_600,
    camberComplianceDegPerKN: 0.018,
    latToeComplianceDegPerKN: 0.015,
    longToeComplianceDegPerKN: 0.015,
    hardpoints: [
      [0.39022, 0.08701, 0.04129],
      [0.42022, 0.09469, -0.24111],
      [0.441, -0.0701, 0.22113],
      [0.44042, -0.08989, -0.10935],
      [0.11, 0.1122, 0],
      [0.0913, -0.10511, -0.01],
      [0.3899, -0.0454, 0.1602],
      [0.0913, -0.05342, 0.14988],
    ],
  },
  dampers_controller: {
    // The data's dampers are tables of force against shaft speed, one per setup click (DAMPER_LUTS 1 overrides the
    // DAMP_* values) [spec dampers.ini, damp_*_*.lut]: two straight lines fitted to the default click's tables, each
    // with its knee [derived]
    front: {
      base: damper(5282, 2282, 6724, 3079),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.125,
      fastReboundThresholdMs: 0.125,
    },
    rear: {
      base: damper(5909, 2722, 7564, 3464),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.115,
      fastReboundThresholdMs: 0.125,
    },
  },
};

/** Tyre radius [spec tyres.ini RADIUS] */
const FRONT_RADIUS = 0.3175;
const REAR_RADIUS = 0.325;
/**
 * The body's height at each axle is the tyre's loaded radius less the wheel centre's height in the body frame (BASEY
 * −0.075 / −0.095 below the CG's level, plus the static offset): 0.415 m at the front, 0.437 m at the rear, so the CG,
 * 51 % of the weight forward, rides 0.425 m up [spec BASEY, RADIUS; derived]. Both ride-height pickups sit 0.345 m below
 * the CG's level [spec car.ini RIDE]: 70 / 92 mm off the ground at rest, a 22 mm rake.
 */
const PICKUP_Y = -0.345;
const FRONT_BODY_HEIGHT = modBodyHeightM(FRONT_RADIUS, (FRONT_STATIC_LOAD_N + FRONT_HUB_KG * 9.81) / HOT_TYRE_RATE, -0.075, FRONT_STOPS.staticOffsetM);
const REAR_BODY_HEIGHT = modBodyHeightM(REAR_RADIUS, (REAR_STATIC_LOAD_N + REAR_HUB_KG * 9.81) / HOT_TYRE_RATE, -0.095, REAR_STOPS.staticOffsetM);
const CG_HEIGHT = Number((FRONT_BODY_HEIGHT + (REAR_BODY_HEIGHT - FRONT_BODY_HEIGHT) * (1 - FRONT_WEIGHT)).toFixed(4));
const FRONT_TARGET_HEIGHT = Number((FRONT_BODY_HEIGHT + PICKUP_Y).toFixed(4));
const REAR_TARGET_HEIGHT = Number((REAR_BODY_HEIGHT + PICKUP_Y).toFixed(4));
/** Floor plane between the pickups [spec RIDE]: the height this model reads the ride at, both axles */
const FLOOR_Y = PICKUP_Y;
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
 * The data's pitch tables read the element's ANGLE with the body at rest; this model's floor elements read the body's
 * whole pitch, rake included, so their tables move by the static rake less that angle (as the M6's and the AMG's)
 * [derived]
 */
const toRake = (lut: LutPoints, angleDeg: number): LutPoints => shiftX(lut, STATIC_RAKE_DEG - angleDeg);
/** YAW_CL_GAIN as a table: CL × (1 + gain · |yaw| in radians), at the slide angles the car meets (|deg| → ×) [spec, derived] */
const yawTable = (yawGain: number): LutPoints =>
  [0, 2, 5, 10, 20, 30].map((deg) => [deg, Number(Math.max(0, 1 + (yawGain * deg * Math.PI) / 180).toFixed(4))]);
/** A table that is 1 whatever its input [spec empty.lut, the elements with no ground-height tables] */
const ONE: LutPoints = [
  [-10, 1],
  [10, 1],
];
/**
 * A ground-height table read at the element's own height: the data reads it there, this model at the floor plane, so it
 * moves by how far the element sits below the plane (POSITION y less the pickups' −0.345: the splitter is 35 mm above
 * the plane, the diffuser 85 mm) [derived]
 */
const atElement = (lut: LutPoints, elementY: number): LutPoints => shiftX(lut, Number((FLOOR_Y - elementY).toFixed(4)));

/** The body's drag [spec wing_body_AOA_CD.lut]; its lift table is 0 and its CL_GAIN 0 */
const BODY_CD: LutPoints = [
  [-10, 1],
  [-5, 0.41],
  [-2, 0.32],
  [-1, 0.305],
  [0, 0.3],
  [1, 0.305],
  [2, 0.32],
  [5, 0.41],
  [10, 1],
];
const ZERO: LutPoints = [
  [-10, 0],
  [10, 0],
];
/** The splitter's tables [spec wing_front_AOA_CL.lut, wing_front_AOA_CD.lut, wing_front_gh_cl.lut, _cd.lut] */
const FRONT_CL: LutPoints = [
  [-10, 0.33],
  [-5, 0.37],
  [0, 0.4],
  [5, 0.42],
  [10, 0.43],
];
const FRONT_CD: LutPoints = [
  [-10, 0.115],
  [-5, 0.112],
  [0, 0.11],
  [5, 0.115],
  [10, 0.121],
];
const FRONT_GH_CL: LutPoints = [
  [0.077, 1.21],
  [0.081, 1.2],
  [0.085, 1.18],
  [0.088, 1.15],
  [0.092, 1.1],
  [0.097, 1.05],
  [0.1, 1],
  [0.104, 0.97],
  [0.108, 0.95],
  [0.112, 0.93],
  [0.115, 0.91],
  [0.119, 0.89],
  [0.123, 0.88],
  [0.127, 0.87],
  [0.131, 0.86],
  [0.135, 0.85],
  [0.138, 0.84],
  [0.142, 0.83],
  [0.146, 0.82],
  [0.15, 0.81],
  [0.154, 0.8],
  [0.158, 0.792],
  [0.162, 0.785],
  [0.165, 0.78],
  [0.169, 0.775],
];
const FRONT_GH_CD: LutPoints = [
  [0.077, 1.19],
  [0.081, 1.15],
  [0.085, 1.12],
  [0.088, 1.09],
  [0.092, 1.06],
  [0.097, 1.03],
  [0.1, 1],
  [0.104, 0.99],
  [0.108, 0.98],
  [0.112, 0.97],
  [0.115, 0.96],
  [0.119, 0.95],
  [0.123, 0.94],
  [0.127, 0.93],
  [0.131, 0.92],
  [0.135, 0.91],
  [0.138, 0.9],
  [0.142, 0.89],
  [0.146, 0.882],
  [0.15, 0.875],
  [0.154, 0.87],
  [0.158, 0.865],
  [0.162, 0.86],
  [0.165, 0.855],
  [0.169, 0.852],
];
/** The diffuser's tables [spec wing_diffuser_aoa_cl.lut, _aoa_cd.lut, _gh_cl.lut, _gh_cd.lut] */
const DIFFUSER_CL: LutPoints = [
  [-10, 0.2],
  [-5, 0.208],
  [0, 0.215],
  [5, 0.221],
  [10, 0.22],
];
const DIFFUSER_CD: LutPoints = [
  [-10, 0.045],
  [-5, 0.044],
  [0, 0.042],
  [5, 0.046],
  [10, 0.047],
];
const DIFFUSER_GH_CL: LutPoints = [
  [0.138, 1.2],
  [0.142, 1.1],
  [0.147, 1.05],
  [0.151, 1],
  [0.156, 0.97],
  [0.16, 0.95],
  [0.165, 0.93],
  [0.17, 0.91],
  [0.174, 0.89],
  [0.179, 0.87],
  [0.183, 0.85],
  [0.188, 0.83],
  [0.193, 0.81],
  [0.197, 0.79],
  [0.202, 0.77],
  [0.206, 0.75],
  [0.211, 0.74],
  [0.215, 0.73],
  [0.22, 0.72],
  [0.225, 0.715],
  [0.229, 0.71],
];
const DIFFUSER_GH_CD: LutPoints = [
  [0.138, 1.085],
  [0.142, 1.05],
  [0.147, 1.02],
  [0.151, 1],
  [0.156, 0.99],
  [0.16, 0.98],
  [0.165, 0.97],
  [0.17, 0.96],
  [0.174, 0.95],
  [0.179, 0.94],
  [0.183, 0.93],
  [0.188, 0.92],
  [0.193, 0.91],
  [0.197, 0.9],
  [0.202, 0.89],
  [0.206, 0.882],
  [0.211, 0.875],
  [0.215, 0.87],
  [0.22, 0.865],
  [0.225, 0.86],
  [0.229, 0.855],
];
/** The rear wing's tables against its angle, −10–75° [spec wing_rear_AOA_CL.lut, wing_rear_AOA_CD.lut] */
const REAR_WING_CL: LutPoints = [
  [-10, 0.52],
  [-5, 0.575],
  [0, 0.65],
  [5, 0.7],
  [10, 0.75],
  [15, 0.795],
  [20, 0.84],
  [25, 0.88],
  [30, 0.92],
  [35, 0.955],
  [40, 0.99],
  [45, 1.02],
  [50, 1.05],
  [55, 1.075],
  [60, 1.1],
  [65, 1.125],
  [70, 1.15],
  [75, 1.17],
];
const REAR_WING_CD: LutPoints = [
  [-10, 0.41],
  [-5, 0.37],
  [0, 0.34],
  [5, 0.365],
  [10, 0.39],
  [15, 0.415],
  [20, 0.44],
  [25, 0.47],
  [30, 0.5],
  [35, 0.53],
  [40, 0.56],
  [45, 0.59],
  [50, 0.62],
  [55, 0.66],
  [60, 0.7],
  [65, 0.74],
  [70, 0.79],
  [75, 0.84],
];

/**
 * An element that reads the body's pitch (this model's floor element): the body, the splitter and the diffuser. Each
 * reads the ride height nearest it: the splitter the front axle's (it sits 0.53 m ahead of it, so it drops a little more
 * than this under braking [est]), the diffuser, 0.18 m ahead of the rear axle, the rear's, the body the mean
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
 * Four elements [spec aero.ini; WING_4–6, the pedals' animation helpers, carry no force]. At rest (pickups 70 / 92 mm
 * up, the rear wing at 40°) CL·A ≈ 1.2 m², 45 % of it on the splitter, for CD·A ≈ 0.87 m²:
 *  - the splitter 1.7 m ahead of the CG (0.53 m ahead of the front axle), 35 mm above the floor plane: CL·A 0.55; its
 *    downforce grows as it nears the road, 21 % more at 77 mm, the lowest its table reads;
 *  - the rear wing 1.92 m behind (0.70 m behind the rear axle): CL·A 0.39, CD·A 0.13;
 *  - the diffuser 1.4 m behind, 85 mm above the plane: CL·A 0.27, more as the rear squats;
 *  - the body: CD·A 0.56, most of the drag, and no lift.
 * The setup moves only the rear wing, 0–70° in 10° steps, 40° by default [spec setup.ini WING_2, aero.ini ANGLE]. The
 * body's drag acts at the CG, the splitter's 0.31 m below it, the wing's 0.65 m above, the diffuser's 0.26 m below
 * [spec POSITION].
 */
const AERO: AeroData = {
  front_lift: 0,
  rear_lift: 0,
  drag: 0,
  // What drag the elements don't carry acts with the body's [spec WING_0 POSITION]
  dragCentreY: 0,
  wings: [
    // [spec WING_0 BODY: 1.23 × 1.7 m at 0°, CL_GAIN 0, CD_GAIN 0.9]
    pitchElement({ chordSpan: [1.23, 1.7], y: 0, z: 0, angleDeg: 0, heightRef: 'mean', cl: ZERO, cd: BODY_CD, clGain: 0, cdGain: 0.9, yawGain: 0 }),
    // [spec WING_1 FRONT: 0.6 × 1.75 m at 0°, CL_GAIN 1.35, CD_GAIN 1]
    pitchElement({ chordSpan: [0.6, 1.75], y: -0.31, z: 1.7, angleDeg: 0, heightRef: 'front', cl: FRONT_CL, cd: FRONT_CD, clGain: 1.35, cdGain: 1, ghCl: FRONT_GH_CL, ghCd: FRONT_GH_CD, yawGain: 0 }),
    // [spec WING_2 REAR: 0.26 × 1.5 m at 40°, CL_GAIN 1, CD_GAIN 0.6]; no ground-height tables
    {
      name: 'REAR_WING',
      area: 0.39,
      positionZ: -1.92,
      angleDeg: 40,
      heightRef: 'rear',
      lutAOA_CL: REAR_WING_CL,
      lutAOA_CD: scaleY(REAR_WING_CD, 0.6),
      lutGH_CL_mult: ONE,
      lutGH_CD_mult: ONE,
      lutYaw_CL_mult: yawTable(0),
      dragY: 0.65,
    },
    // [spec WING_3 Diffuser: 1.2 × 1.2 m at 0°, CL_GAIN 1, CD_GAIN 1, YAW_CL_GAIN −0.04]
    pitchElement({ chordSpan: [1.2, 1.2], y: -0.26, z: -1.4, angleDeg: 0, heightRef: 'rear', cl: DIFFUSER_CL, cd: DIFFUSER_CD, clGain: 1, cdGain: 1, ghCl: DIFFUSER_GH_CL, ghCd: DIFFUSER_GH_CD, yawGain: -0.04 }),
  ],
  wakeSensitivity: { damageDragMult: 0.18, frontLiftWakeMult: 1, diffuserDraftLiftMult: 1 },
  // A closed body, as the GT3s: a tow takes ≈ 25 % off its drag a car length behind another car, ≈ 14 % 30 m back
  // (aero-wake.ts `TOW_DRAG_CUT`)
  towDragMult: 1.15,
  front_target_height: FRONT_TARGET_HEIGHT,
  rear_target_height: REAR_TARGET_HEIGHT,
  floorOffsetY: FLOOR_Y,
  // The body's ground collider: its underside 0.30 m below the CG, from 1.70 m ahead of it to 1.60 m behind [spec
  // colliders.ini COLLIDER_0 CENTRE, SIZE]
  plank: { y: -0.3, frontZ: 1.7, rearZ: -1.6 },
  drsTransitionS: 0.25,
  drsCloseThrottle: 0.5,
  airDensity: 1.225,
};

/**
 * 0.245 m wide at the front, 0.265 m at the rear, R 0.3175 / 0.325 m on a 0.2413 m rim radius [spec tyres.ini WIDTH,
 * RADIUS, RIM_RADIUS]; the radius grows 0.005 mm per rad/s of spin, ≈ 1 mm at 250 km/h [spec RADIUS_ANGULAR_K]
 */
const geometry = (width: number, radius: number): TyreGeometry => ({
  width,
  radius,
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
const pressureSpring = (rate: number, perPsi: number, staticPsi: number): LutPoints =>
  [15, 21, 24, 28, 32, 36, 40, 48].map((p) => [p, Math.round(rate + perPsi * (p - staticPsi))]);

/**
 * Lateral grip against camber [spec GT4_camber.lut, front and rear the same]: 2 % less at 2° leaning out, 5 % more at
 * 5° leaning in, 20 % more at 15°, held past its ends as the data's table is
 */
const CAMBER_LUT: LutPoints = [
  [-15, 1.2],
  [-10, 1.12],
  [-5, 1.05],
  [0, 1],
  [2, 0.98],
];

/**
 * The slick [spec tyres.ini FRONT / REAR "Slick Hard", the only compound]: peak μ from the load tables, ≈ 1.62 on the
 * fronts and 1.70 on the rears at FZ0, 1.31 at 5.6 kN (front) and 6.8 kN (rear), peaking at 6.9° of slip, the peak
 * growing 8.9 % per FZ0 of load, and falling to 76.5 % past it. Heat capacities and cooling are this sim's GT3 slick's
 * (the AMG's) [est]: the data's thermal constants are for another tyre model.
 */
const SLICK: TyresCompoundData = {
  name: 'Slick Hard',
  shortName: 'H',
  tyre_compound: 'PhysicsTyreCompound_GT3_Hard',
  // Sliding under load wears in proportion [spec VIRTUALKM USE_LOAD, WEAR_CURVE GT4_front.lut]: the front's table, the
  // faster wearing (90 % at 28.7 km, the rear's at 34.4 km); this model keeps one table for both axles
  wear: {
    curve: [
      [0, 99.5],
      [0.4, 100],
      [1.2, 100],
      [2.4, 99.5],
      [25.97, 95],
      [28.65, 90],
      [51.9, 60],
    ],
    loadScaled: true,
  },
  front: geometry(0.245, FRONT_RADIUS),
  rear: geometry(0.265, REAR_RADIUS),
  modelData: {
    // The load tables at FZ0 [spec DY_CURVE, DX_CURVE, FZ0], and the power law they replace [spec LS_EXPY, LS_EXPX]
    Dy0: 1.6158,
    Dx0: 1.7574,
    lsExpY: 0.8805,
    lsExpX: 0.8905,
    Fz0: 2980,
    // [spec GT4_dyF.lut, GT4_dxF.lut]: peak μ against load (N)
    dyCurve: [
      [0, 2.37],
      [3240, 1.55],
      [5610, 1.31],
      [18000, 1],
      [20000, 1],
    ],
    dxCurve: [
      [0, 2.44],
      [3580, 1.62],
      [6820, 1.38],
      [18000, 1],
      [20000, 1],
    ],
    // A brush tyre on the mod's shape data: the peak slip angle [spec FRICTION_LIMIT_ANGLE], its growth with load and
    // with a soft tyre [spec FLEX_GAIN, PRESSURE_FLEX_GAIN], the fuller rising branch [spec XMU], the combined-slip
    // exponent [spec: the data leaves COMBINED_FACTOR at its default, 2], the longitudinal stiffness [spec CX_MULT] and
    // the grip lost to sliding speed [spec SPEED_SENSITIVITY]
    curve: 'brush',
    curveFullness: 0.2,
    friction_limit_angle: 6.9,
    peakSlipLoadGain: 0.089,
    peakSlipPressureGain: -0.03,
    combinedExponent: 2,
    longStiffnessMult: 1.1,
    speedSensitivity: 0.002615,
    // Unused by a brush tyre (the magic-formula family's stiffness law)
    pKy2: 3.65,
    slip_ratio_limit: peakSlipRatio(6.9, 1.1),
    new_combined: false,
    fx_shift_SA: 0,
    fx_scale_SA: 0,
    fy_shift_SR: 0,
    fy_scale_SR: 0,
    // [spec FALLOFF_LEVEL, FALLOFF_SPEED]
    use_slip_falloff: true,
    falloff_level: 0.765,
    falloff_slope: 1.8,
    // [spec RELAXATION_LENGTH]
    relaxationLengthX: 0.327,
    relaxationLengthY: 0.327,
    // 10 N + 0.00055 N·s²/m² per kN of load [spec ROLLING_RESISTANCE_0 / _1]
    rollingResistance: 0.01,
    rollingResistanceSpeedSq: 5.5e-7,
    // [spec ROLLING_RESISTANCE_SLIP]
    rollingResistanceSlipGain: 0.895,
    rollingResistanceSlipMax: 1,
    // [spec DAMP]
    verticalDamping: 500,
    // [spec BRAKE_DX_MOD]
    brakeDxMod: 0.07,
  },
  thermalData: {
    // Grip against tread temperature (°C) [spec tcurve_GT4.lut, front and rear the same]: full from 80 to 100 °C, 60 % at 0 °C
    thermalPerformanceCurve: [
      [0, 0.6],
      [10, 0.72],
      [20, 0.8],
      [30, 0.87],
      [40, 0.915],
      [50, 0.95],
      [60, 0.975],
      [70, 0.99],
      [80, 1],
      [100, 1],
      [120, 0.98],
      [150, 0.87],
      [200, 0.65],
      [250, 0.22],
    ],
    // The curve's full span [derived]
    optimalTempC: [80, 100],
    // [spec THERMAL_FRONT / _REAR GRAIN_GAIN, GRAIN_GAMMA, BLISTER_GAIN, BLISTER_GAMMA]; the graining wears off as the
    // tread slides
    tread: { grainGain: 0.5, grainGamma: 1, blisterGain: 0.5, blisterGamma: 1, wearOffWithSlip: true },
    // As the AMG's slicks [est]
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
    optimalPsi: 28,
    // [spec PRESSURE_STATIC], set cold in the garage
    setPsi: 21,
    pressureSpringCurve: pressureSpring(226_227, 6200, 21),
    // [spec PRESSURE_RR_GAIN]
    pressureRollingGain: 0.086,
    pressureGripSensitivity: 1.0,
    // 0.5 % of grip per psi off the ideal [spec PRESSURE_D_GAIN]
    pressureGripLossPerPsi: 0.005,
    // Set in the garage's 25 °C [est]; out of the blankets at 60 °C [spec ADDITIONAL1 BLANKETS_TEMP]
    coldRefC: 25,
    blanketC: 60,
  },
  camberData: {
    // [spec CAMBER_GAIN, DCAMBER_0, DCAMBER_1, DCAMBER_LUT]
    camberGain: 0.133,
    contact_camber_c1: 1,
    contact_camber_c2: 40,
    dcamber0: 1.65,
    dcamber1: -13,
    dcamberLut: CAMBER_LUT,
    dcamber0_x: 0,
    dcamber1_x: -6,
  },
  // The wider rear: its own load tables, FZ0, relaxation, rolling resistance from slip and camber gain [spec REAR]
  rearOverride: {
    modelData: {
      Dy0: 1.6989,
      Dx0: 1.7689,
      Fz0: 2930,
      dyCurve: [
        [0, 2.37],
        [3580, 1.55],
        [6820, 1.31],
        [18000, 1],
        [20000, 1],
      ],
      dxCurve: [
        [0, 2.44],
        [3580, 1.62],
        [6820, 1.38],
        [18000, 1],
        [20000, 1],
      ],
      relaxationLengthX: 0.2288,
      relaxationLengthY: 0.2288,
      rollingResistanceSlipGain: 0.95,
    },
    camberData: { camberGain: 0.152 },
  },
};

/** The slick in all three dry slots, and rain tyres on its carcass [est]: the mod has none */
const TYRES = {
  PhysicsTyreCompound_GT3_Hard: SLICK,
  PhysicsTyreCompound_GT3_Intermediate: deriveRainCompound(SLICK, 'intermediate', 'PhysicsTyreCompound_GT3_Intermediate', 'Intermediate'),
  PhysicsTyreCompound_GT3_Wet: deriveRainCompound(SLICK, 'wet', 'PhysicsTyreCompound_GT3_Wet', 'Wet'),
} satisfies Partial<Record<PhysicsTyreCompound, TyresCompoundData>>;

/** Equivalent box 1.69 × 0.98 × 3.55 m [spec car.ini INERTIA, derived] */
const box = (a: number, b: number) => (MASS / 12) * (a * a + b * b);

export const MX5_GT4_CONFIG = {
  screenName: 'Mazda MX-5 NE GT4',
  chassis: {
    // With driver, no fuel [spec TOTALMASS]
    totalMassKg: MASS,
    // [spec CG_LOCATION]
    frontWeightFraction: FRONT_WEIGHT,
    // [spec WHEELBASE, TRACK]
    wheelbase: WHEELBASE,
    trackWidthFront: 1.499,
    trackWidthRear: 1.479,
    cgHeight: CG_HEIGHT,
    inertia: { pitch: box(0.98, 3.55), roll: box(1.69, 0.98), yaw: box(1.69, 3.55) },
    // [spec HUB_MASS]
    unsprungMassFront: FRONT_HUB_KG,
    unsprungMassRear: REAR_HUB_KG,
    // The tank sits 0.95 m behind the CG and 0.115 m below it [spec FUELTANK POSITION]
    fuelTank: { y: -0.115, z: -0.95 },
    // [spec tyres.ini ANGULAR_INERTIA]
    wheelInertiaFront: 1.56,
    wheelInertiaRear: 1.56,
    // 450° of rim lock each way on a 15.3:1 rack [spec STEER_LOCK, STEER_RATIO]
    maxRoadWheelDeg: 450 / 15.3,
    // Motorsport rack, tie-rod and upright flex under lateral load, as the GT3s' [est]
    steerComplianceDegPerKN: 0.22,
    // The kingpin (WBTYRE_BOTTOM → WBTYRE_TOP) leans back 8.0° and meets the ground 28 mm ahead of the contact patch
    // [derived]
    ffbMechanicalTrailM: 0.028,
    // Speed-sensitive power steering on the 15.3:1 rack, as the GT3s' [est]
    powerSteering: { steeringRatio: 15.3, deadbandNm: 2, rampNm: 15, maxRatio: 1.4, speedFadeMs: [20 / 3.6, 80 / 3.6] },
    // At 1195 kg on 245 mm fronts the rack peaks around 300 Nm at 150 km/h (lap p98 0.39 on 600 Nm); a 400 Nm full-force
    // scale lifts the RISE lap's p98 to about 0.59 with its most at 0.87, so it never clips [est]
    ffbReferenceNm: 400,
    // The body's plan at barrier height, measured from mx5-gt4.glb (`scripts/cars/measure-car-plans.ts`)
    bodyPlan: [[0.00, 1.98], [0.43, 1.94], [0.82, 1.62], [0.95, -0.01], [0.80, -1.65], [0.52, -1.98], [0.00, -2.08]],
    // Torsional stiffness between the axle structures: a small open steel unibody with a welded GT4 cage [est]
    chassisTorsion: { torsionalStiffnessNmPerDeg: 20_000, torsionalDampingNmsPerDeg: 200, frontRollInertiaShare: 0.5 },
  },
  engine: ENGINE,
  ers: ERS,
  performanceModes: { PSH: mode('PSH'), RAC: mode('RAC'), BAL: mode('BAL'), LIC: mode('LIC'), CHR: mode('CHR') },
  gearbox: GEARBOX,
  // 550 Nm clutch; the auto clutch closes by 1500 rpm [spec CLUTCH, AUTOCLUTCH MAX_RPM]. The data's MIN_RPM 0 is under the
  // idle: it bites from the 1210 rpm idle here [est]
  clutch: { maxTorqueNm: 550, biteRpm: 1210, lockRpm: 1500, antiStall: true },
  // Locking torque = preload + POWER / COAST × input torque [spec DIFFERENTIAL]
  differential: {
    type: 'LSD_Ramp',
    settings: { power: 0.4, coast: 0.4, preload: 30, friction_faces: 1, power_ramp_deg: 45, coast_ramp_deg: 45 },
    // Solid steel halfshafts with CV joints, as the GT3s' [est]
    halfshaft: { stiffnessNmPerRad: 11_500, dampingNmsPerRad: 31 },
  },
  // 3230 Nm at full pedal, 62 % of it on the fronts [spec brakes.ini MAX_TORQUE, FRONT_SHARE]; the bias moves in 0.5 %
  // steps in the cockpit [spec ADJUST_STEP], no handbrake. The pads grip 76 % cold, 99 % at 250 °C and fully from 330 to
  // 440 °C, falling to 92 % at 740 and 80 % at 800 [spec TEMPS_FRONT PERF_CURVE; the rear's peaks 50 °C lower]. Iron
  // discs [est]; 35 °C out of the garage, as the GT3s'
  brakes: {
    maxTorqueNm: 3230,
    front_bias: 0.62,
    handbrakeTorqueNm: 0,
    ebbStep: 0.005,
    brakeByWire: false,
    discMaterial: 'endurance-steel',
    padMuCurve: [
      [0, 0.76],
      [250, 0.99],
      [330, 1],
      [440, 1],
      [540, 0.99],
      [640, 0.97],
      [740, 0.92],
      [800, 0.8],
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
const PEAK_BRAKE_SLIP = 0.0991;
const PEAK_DRIVE_SLIP = 0.1236;
/** TC 1 is the data's loosest position, 30 % [spec tc.lut] */
const TC1_SHARE = tcOneShare(0.3, PEAK_DRIVE_SLIP);
const TC_LEVELS = tcLevelsForPeak(PEAK_DRIVE_SLIP, TC1_SHARE);

/**
 * Driver aids [spec electronics.ini]: ABS at 14 % slip and TC at 15 % wheelspin, both cycling at 333 Hz, the TC off
 * under 40 km/h. The data's switch positions (TC 3–30 %, tc.lut; ABS 2–22 %, abs.lut) are on the one scale every car
 * shares (abs-levels.ts, tc-levels.ts), from the slick's peak slips [derived]: TC 1 the data's loosest position. The
 * car is new, with no switch positions of its own to keep, so the autopilot reads the same tables. The lateral and
 * rear-slide terms are the GT3s' [est]
 */
export const MX5_GT4_ELECTRONICS = {
  absLevels: [...ABS_LEVEL_PEAK_SHARE].reverse().map((share) => share * PEAK_BRAKE_SLIP),
  absDefault: 0.14,
  absRateHz: 333,
  tc1PeakShare: TC1_SHARE,
  tcLevels: TC_LEVELS,
  autopilotTcLevels: TC_LEVELS,
  tcDefault: 0.15,
  tcRateHz: 333,
  tcMinSpeedKmh: 40,
  tcLateralTightening: { gain: 0.055, exponent: 1.3, floor: 0.5 },
  tcDryRearSlide: { gain: 1.0, from: 0.65 },
};
