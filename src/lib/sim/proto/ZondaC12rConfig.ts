/**
 * Pagani Zonda C12R (2000) vehicle data for `VehiclePhysics` (same data model as the f12026-car, see `F12026CarConfig`):
 * a closed-cockpit racing silhouette with a naturally aspirated V12 behind the driver, a six-speed sequential box and
 * rear-wheel drive.
 *
 * The numbers come from Exzzeria's Pagani Zonda C12R for Assetto Corsa, mapped onto this model:
 *  - [spec]     taken from the mod's data (car / engine / drivetrain / suspensions / tyres / aero / brakes /
 *               electronics / colliders); the file and key are named where it helps
 *  - [derived]  computed from other values in this file
 *  - [est]      an estimate where this model needs a value the mod's data doesn't have
 *
 * No hybrid, turbo, DRS, ABS (electronics.ini PRESENT 0) or traction control (none in the data). Double wishbones at
 * both ends with no heave springs, one dry tyre, and five aero elements: the body (no lift or drag: both its gains are
 * 0), a front and a rear wing, and two diffuser elements under the car that make most of its downforce. Half the
 * weight on each axle. The brakes work on the rear wheels alone: the data puts none of their torque on the front
 * (brakes.ini FRONT_SHARE 0) and its setup offers no adjuster (setup.ini is empty).
 *
 * Not carried: the tyres' heat flow (this sim's own model; the data's grip doesn't change with temperature or wear
 * anyway), the fuel-economy hint and the AI's hints (ai.ini).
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

/** Wheel torque curve (rpm → Nm) [spec power.lut]: 600 Nm from 6000 to 6500 rpm, ≈ 448 kW at the wheels at 8000 */
const WHEEL_TORQUE: [number, number][] = [
  [0, 300],
  [500, 320],
  [1000, 350],
  [1500, 390],
  [2000, 430],
  [2500, 465],
  [3000, 495],
  [3500, 525],
  [4000, 550],
  [4500, 570],
  [5000, 585],
  [5500, 595],
  [6000, 600],
  [6500, 600],
  [7000, 590],
  [7500, 570],
  [8000, 535],
];

/** Crank power (kW) at the curve's points [derived]: ≈ 487 kW (653 hp) at the 8000 rpm limiter */
const POWER_CURVE: LutPoints = WHEEL_TORQUE.map(([rpm, nm]) => [rpm, ((nm / DRIVELINE_EFFICIENCY) * rpm * Math.PI) / 30 / 1000]);

const ENGINE = {
  powerCurve: POWER_CURVE,
  // Linear overrun torque from nothing at idle, 120 Nm at 8000 rpm [spec COAST_REF, NON_LINEARITY 0]
  coastCurve: [
    [0, 0],
    [1000, 0],
    [8000, 120],
  ] as LutPoints,
  // A linear pedal [spec throttle.lut: 0–100 % in steps of 10, each its own]
  throttleResponseCurve: [
    [0, 0],
    [1, 1],
  ] as LutPoints,
  // Throttle and intake filling, as the 496R's [est]
  torqueResponseS: { rise: 0.03, fall: 0.02 },
  // [spec MINIMUM]
  idleRpm: 1000,
  // Engine 0.05 + gearbox 0.0175 [spec engine.ini / drivetrain.ini INERTIA]
  inertia: 0.0675,
  // 60 Hz limiter: the cut lasts one cycle [spec LIMITER_HZ]
  limiterCutS: 1 / 60,
  // A tenth of a change in air density reaches the torque [spec ALTITUDE_SENSITIVITY]
  airDensitySensitivity: 0.1,
};

const NONE: LutPoints = [
  [0, 0],
  [9000, 0],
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
 * Six-speed sequential on a 3.5 final drive, no other ratios in the setup [spec drivetrain.ini]: ≈ 360 km/h in sixth at
 * the 8000 rpm limiter, past where power and drag stop it. 25 ms between gears either way, the ignition cut for 25 ms
 * [spec CHANGE_UP_TIME, CHANGE_DN_TIME, AUTO_CUTOFF_TIME]
 */
const GEARBOX = {
  ratios: [2.5, 2.009, 1.6144, 1.2973, 1.0425, 0.8378],
  reverse: 3,
  finalDrive: 3.5,
  shiftTimeS: 0.025,
  // [spec CHANGE_DN_TIME]
  downshiftTimeS: 0.025,
  // As the 496R's [est]
  shiftTorqueFraction: 0.1,
  upshiftNeutralS: 0.025,
  upshiftCutS: 0.025,
  // Down: 25 ms between gears with the control unit's 80 % blip, risen in 10 ms; the clutch let out from 40 ms and home
  // at 60 [spec CHANGE_DN_TIME, DOWNSHIFT_PROFILE, AUTOBLIP (ELECTRONIC=1, LEVEL 0.8)]; the down-shift protection takes
  // a gear that lands up to 300 rpm over the limiter [spec DOWNSHIFT_PROTECTION OVERREV]
  downshift: { neutralS: 0.025, clutchReleaseS: 0.04, clutchHomeS: 0.06, blip: { level: 0.8, riseS: 0.01 }, overRevRpm: 300 },
  efficiency: DRIVELINE_EFFICIENCY,
  gears: {
    // [spec LIMITER]
    redline_rpm: 8000,
    // The data has no auto-shifter: up where its AI shifts [spec ai.ini GEARS UP], with the power flat from there to
    // the limiter
    upshift_rpm: 7500,
    // Down where the next gear lands near the 6000-6500 rpm torque peak [est]
    downshift_rpm: 5000,
    // Into a braking zone the auto box clicks down while the lower gear lands under 7500 rpm [est]
    brake_downshift_rpm: 7500,
  },
};

const damper = (slow_bump: number, fast_bump: number, slow_rebound: number, fast_rebound: number): DamperSettingsUnits => ({
  slow_bump,
  fast_bump,
  slow_rebound,
  fast_rebound,
});

const NO_DAMPER = damper(0, 0, 0, 0);

const MASS = 1200;
const WHEELBASE = 2.8;
/** Share of the sprung weight on the front axle [spec CG_LOCATION] */
const FRONT_WEIGHT = 0.5;
/** Hub masses [spec HUB_MASS] */
const HUB_KG = 25;
/** Sprung load on a front / rear spring at static ride (N): the car less its hubs [derived] */
const SPRUNG_KG = MASS - 4 * HUB_KG;
const FRONT_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * FRONT_WEIGHT) / 2;
const REAR_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * (1 - FRONT_WEIGHT)) / 2;
/** Tyre radial rate at the static pressure [spec RATE, PRESSURE_STATIC] and its gain per psi [spec PRESSURE_SPRING_GAIN] */
const TYRE_RATE = 241_709;
const TYRE_RATE_PER_PSI = 8137;
const STATIC_PSI = 19;
const IDEAL_PSI = 30;
/** The tyres' radial rate at the ideal pressure they run at hot (N/m) [spec, derived] */
const HOT_TYRE_RATE = TYRE_RATE + TYRE_RATE_PER_PSI * (IDEAL_PSI - STATIC_PSI);
/**
 * The mod measures its stops from the suspension's design position, with the springs working on their rod lengths
 * (`mod-suspension.ts`): at static ride the fronts sit 6.7 mm into it and the rears 5.0 mm, so the stops are these far
 * from static [spec ROD_LENGTH, PACKER_RANGE, BUMPSTOP_UP / DN; derived]
 */
const FRONT_STOPS = modCornerStops({
  staticLoadN: FRONT_STATIC_LOAD_N,
  springRate: 85_000,
  rodLength: 0.025,
  packerRange: 0.08,
  bumpStopUp: 0.08,
  bumpStopDn: 0.05,
});
const REAR_STOPS = modCornerStops({
  staticLoadN: REAR_STATIC_LOAD_N,
  springRate: 90_000,
  rodLength: 0.025,
  packerRange: 0.08,
  bumpStopUp: 0.09,
  bumpStopDn: 0.06,
});
const mm = (m: number) => Number(m.toFixed(4));
/** No heave element: a spring that never engages */
const NO_HEAVE = { rate: 0, gap: 1, packerGap: 1, packerRate: 0 };

/**
 * Double wishbones front and rear: the mod's wheel rates, anti-roll bars, packers, bump stops and two-stage dampers
 * [spec suspensions.ini], the stops at their distance from static ride (above). The packers come first, 48 mm up at the
 * front and 50 mm at the rear, then the bump stops 73 / 85 mm up, both at BUMP_STOP_RATE; the fronts droop 57 mm to
 * their stop, the rears 65 mm. Hardpoints are [x inboard, y up, z forward] from the wheel centre [spec], but for the
 * front tie rod's inner joint (below). Camber gain and roll-centre heights are what the kinematic solver gives on them
 * at static [derived].
 */
const SUSPENSIONS: SuspensionsData = {
  front: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // [spec STATIC_CAMBER]
    staticCamber: -1,
    camberGainKinematic: -21.9,
    // [spec SPRING_RATE, PROGRESSIVE_SPRING_RATE 0]
    springs: { wheel_rate: 85_000, helper_rate: 0, helper_range: 0 },
    heave: NO_HEAVE,
    // The packers, then the bump stop, both at BUMP_STOP_RATE [spec PACKER_RANGE, BUMPSTOP_UP, BUMP_STOP_RATE]
    bumpStop: { range: mm(FRONT_STOPS.packerGapM), rate: 250_000, progression: 0, hardStop: { range: mm(FRONT_STOPS.bumpStopGapM), rate: 250_000 } },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(FRONT_STOPS.droopM),
    rollCentreHeight: 0.0513,
    // [spec ARB FRONT]
    arb: 25_000,
    // As the 496R's prototype uprights [est]
    camberComplianceDegPerKN: 0.035,
    hardpoints: [
      [0.5, 0.1, 0.05],
      [0.375, 0.1, -0.25],
      [0.5, -0.1, 0.05],
      [0.375, -0.1, -0.25],
      [0.125, 0.1425, -0.005],
      [0.075, -0.0875, 0.0375],
      // The tie rod's inner joint [est]. At the data's (0.5, 0.1, 0.125) [spec WBCAR_STEER] the rod's arc parts from
      // the upright's: each front wheel toed out 0.026° per mm of bump, 0.47° at 200 km/h on the downforce and 0.9° at
      // 280, and the body's roll steered both fronts out of a corner as it came, so the nose darted in on a quick input,
      // then eased back out. 57.5 mm further out and 17.5 mm lower the arcs meet: under 0.01° of toe over ±40 mm
      [0.4425, 0.0825, 0.125],
      [0.05, 0.125, 0.125],
    ],
  },
  rear: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // [spec STATIC_CAMBER]
    staticCamber: -1,
    camberGainKinematic: -44.1,
    // [spec SPRING_RATE, PROGRESSIVE_SPRING_RATE 0]
    springs: { wheel_rate: 90_000, helper_rate: 0, helper_range: 0 },
    heave: NO_HEAVE,
    // [spec PACKER_RANGE, BUMPSTOP_UP, BUMP_STOP_RATE]
    bumpStop: { range: mm(REAR_STOPS.packerGapM), rate: 250_000, progression: 0, hardStop: { range: mm(REAR_STOPS.bumpStopGapM), rate: 250_000 } },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(REAR_STOPS.droopM),
    rollCentreHeight: 0.137,
    // [spec ARB REAR]
    arb: 8000,
    // As the 496R's [est]
    camberComplianceDegPerKN: 0.035,
    latToeComplianceDegPerKN: 0.02,
    longToeComplianceDegPerKN: 0.015,
    hardpoints: [
      [0.5, 0.05, 0.25],
      [0.5, 0.05, -0.25],
      [0.5, -0.125, 0.25],
      [0.5, -0.125, -0.25],
      [0.125, 0.125, 0],
      [0.075, -0.125, 0],
      [0.5, 0.05, -0.125],
      [0.125, 0.125, -0.125],
    ],
  },
  dampers_controller: {
    front: {
      // [spec DAMP_BUMP, DAMP_FAST_BUMP, DAMP_REBOUND, DAMP_FAST_REBOUND, DAMP_FAST_*THRESHOLD]
      base: damper(4500, 3000, 6500, 4500),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.075,
      fastReboundThresholdMs: 0.0875,
    },
    rear: {
      base: damper(4800, 3200, 6800, 4800),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.075,
      fastReboundThresholdMs: 0.0875,
    },
  },
};

/** Tyre radius [spec tyres.ini RADIUS] */
const FRONT_RADIUS = 0.325;
const REAR_RADIUS = 0.35;
/**
 * The body's height at each axle is the tyre's loaded radius less the wheel centre's height in the body frame (BASEY 0,
 * level with the CG, plus the static offset): 0.310 m at the front, 0.336 m at the rear, so the CG, half the weight
 * forward, rides 0.323 m up [spec BASEY, RADIUS; derived].
 *
 * The data names no ride-height pickups (car.ini has no [RIDE]) and no element reads a ground height, so the floor
 * plane this model reads the ride at is the body's ground collider's underside, 0.245 m below the CG [spec colliders.ini
 * COLLIDER_0 CENTRE y − SIZE y / 2]: 65 / 91 mm off the ground at rest, a 26 mm rake from the bigger rear tyres.
 */
const FLOOR_Y = -0.245;
const FRONT_BODY_HEIGHT = modBodyHeightM(FRONT_RADIUS, (FRONT_STATIC_LOAD_N + HUB_KG * 9.81) / HOT_TYRE_RATE, 0, FRONT_STOPS.staticOffsetM);
const REAR_BODY_HEIGHT = modBodyHeightM(REAR_RADIUS, (REAR_STATIC_LOAD_N + HUB_KG * 9.81) / HOT_TYRE_RATE, 0, REAR_STOPS.staticOffsetM);
const CG_HEIGHT = Number((FRONT_BODY_HEIGHT + (REAR_BODY_HEIGHT - FRONT_BODY_HEIGHT) * (1 - FRONT_WEIGHT)).toFixed(4));
const FRONT_TARGET_HEIGHT = Number((FRONT_BODY_HEIGHT + FLOOR_Y).toFixed(4));
const REAR_TARGET_HEIGHT = Number((REAR_BODY_HEIGHT + FLOOR_Y).toFixed(4));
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
 * whole pitch, rake included, so their tables move by the static rake less that angle (as the M6's diffuser) [derived]
 */
const toRake = (lut: LutPoints, angleDeg: number): LutPoints => shiftX(lut, STATIC_RAKE_DEG - angleDeg);
/** A table that is 1 whatever its input [spec: no ground-height tables, no YAW_CL_GAIN] */
const ONE: LutPoints = [
  [-10, 1],
  [10, 1],
];

/** The wings' tables [spec aero_exzzeria_easeaero_CL.lut, _CD.lut], at gain 1 */
const WING_CL: LutPoints = [
  [-10, -0.05],
  [0, 0.025],
  [1, 0.1],
  [5, 0.14],
  [7, 0.15],
  [9, 0.17],
  [11, 0.18],
  [13, 0.2],
  [15, 0.22],
  [17, 0.23],
  [19, 0.25],
  [21, 0.26],
  [23, 0.28],
  [25, 0.3],
  [27, 0.32],
  [29, 0.35],
  [31, 0.35],
  [33, 0.35],
];
const WING_CD: LutPoints = [
  [-10, 0.9],
  [0, 0.018],
  [1, 0.033],
  [3, 0.042],
  [5, 0.052],
  [7, 0.061],
  [9, 0.071],
  [11, 0.08],
  [13, 0.09],
  [15, 0.1],
  [17, 0.1],
  [19, 0.11],
  [21, 0.12],
  [23, 0.13],
  [25, 0.14],
  [27, 0.15],
  [29, 0.16],
  [31, 0.17],
  [33, 0.17],
];
/** The diffuser's tables [spec aero_exzzeria_easeaero_diffuser_CL.lut, _CD.lut], at gain 1 */
const DIFFUSER_CL: LutPoints = [
  [-10, -0.1],
  [0, 0.95],
  [5, 1.25],
  [10, 0.25],
];
const DIFFUSER_CD: LutPoints = [
  [-10, 1],
  [0, 0.05],
  [5, 0.05],
  [10, 0.05],
  [20, 0.05],
  [30, 0.05],
];

/** A wing [spec WING_1 FRONT, WING_2 REAR]: 1 × 1.5 m, its own axle's ride height (no ground-height table reads it) */
const wing = (o: { name: 'FRONT_WING' | 'REAR_WING'; y: number; z: number; angleDeg: number; clGain: number; cdGain: number }): WingData => ({
  name: o.name,
  area: 1.5,
  positionZ: o.z,
  angleDeg: o.angleDeg,
  heightRef: o.name === 'FRONT_WING' ? 'front' : 'rear',
  lutAOA_CL: scaleY(WING_CL, o.clGain),
  lutAOA_CD: scaleY(WING_CD, o.cdGain),
  lutGH_CL_mult: ONE,
  lutGH_CD_mult: ONE,
  lutYaw_CL_mult: ONE,
  dragY: o.y,
});

/**
 * A diffuser element [spec WING_3 DIFFUSER_FRONT, WING_4 DIFFUSER_REAR]: 1 × 1.5 m at 1°, 0.3 m below the CG, 0.2 m
 * either side of it, CL_GAIN 1, CD_GAIN 1. As this model's floor element it reads the body's pitch (rake included)
 */
const diffuser = (z: number): WingData => ({
  name: 'VENTURI_FLOOR',
  area: 1.5,
  positionZ: z,
  angleDeg: 1,
  heightRef: 'mean',
  lutAOA_CL: toRake(DIFFUSER_CL, 1),
  lutAOA_CD: toRake(DIFFUSER_CD, 1),
  lutGH_CL_mult: ONE,
  lutGH_CD_mult: ONE,
  lutYaw_CL_mult: ONE,
  dragY: -0.3,
});

/**
 * Four elements [spec aero.ini]; the body (WING_0) has CL_GAIN 0 and CD_GAIN 0, so it neither lifts nor drags. At rest
 * CL·A ≈ 4.22 m², 45 % of it on the front axle, for CD·A ≈ 0.87 m²:
 *  - the two diffuser elements, 0.2 m ahead of and behind the CG: CL·A 1.51 each (most of the downforce), CD·A 0.075;
 *  - the rear wing at 22°, 1.4 m behind the CG (the rear axle): CL·A 0.81, CD·A 0.37;
 *  - the front wing at 20°, 1.4 m ahead (the front axle): CL·A 0.38, CD·A 0.35.
 * No element has a ground-height or yaw table. The wings' drag acts 0.2 m below (front) and above (rear) the CG, the
 * diffusers' 0.3 m below it [spec POSITION].
 */
const AERO: AeroData = {
  front_lift: 0,
  rear_lift: 0,
  // [spec WING_0 CD_GAIN 0]
  drag: 0,
  // [spec WING_0 POSITION]
  dragCentreY: 0,
  wings: [
    // [spec WING_1 FRONT: 1 × 1.5 m at 20°, CL_GAIN 1, CD_GAIN 2]
    wing({ name: 'FRONT_WING', y: -0.2, z: 1.4, angleDeg: 20, clGain: 1, cdGain: 2 }),
    // [spec WING_2 REAR: 1 × 1.5 m at 22°, CL_GAIN 2, CD_GAIN 2]
    wing({ name: 'REAR_WING', y: 0.2, z: -1.4, angleDeg: 22, clGain: 2, cdGain: 2 }),
    diffuser(0.2),
    diffuser(-0.2),
  ],
  // A closed body: a tow takes ≈ 25 % off its drag a car length behind, ≈ 14 % 30 m back (aero-wake.ts `TOW_DRAG_CUT`)
  towDragMult: 1.15,
  front_target_height: FRONT_TARGET_HEIGHT,
  rear_target_height: REAR_TARGET_HEIGHT,
  floorOffsetY: FLOOR_Y,
  // The body's ground collider: its underside 0.245 m below the CG, from 1.255 m ahead of it to 1.495 m behind [spec
  // colliders.ini COLLIDER_0 CENTRE, SIZE]
  plank: { y: FLOOR_Y, frontZ: 1.255, rearZ: -1.495 },
  drsTransitionS: 0.25,
  drsCloseThrottle: 0.5,
  airDensity: 1.225,
};

/**
 * 0.30 m wide at the front on R 0.325 / rim R 0.275, 0.35 m at the rear on R 0.35 / rim R 0.30 [spec tyres.ini WIDTH,
 * RADIUS, RIM_RADIUS]; the radius grows 0.0091 mm per rad/s of spin, ≈ 2 mm at 250 km/h [spec RADIUS_ANGULAR_K]
 */
const geometry = (width: number, radius: number, rimRadius: number): TyreGeometry => ({
  width,
  radius,
  rimRadius,
  verticalRateScale: 1,
  radiusGrowthPerRadS: 9.1e-6,
});

/** Slip ratio at the peak of the drive force: tan(FRICTION_LIMIT_ANGLE) / CX_MULT of theoretical slip [derived] */
const peakSlipRatio = (frictionLimitDeg: number, cxMult: number) => {
  const theoretical = Math.tan((frictionLimitDeg * Math.PI) / 180) / cxMult;
  return Number((theoretical / (1 - theoretical)).toFixed(4));
};

/** Radial stiffness against inflation (psi gauge → N/m): RATE at the static pressure + PRESSURE_SPRING_GAIN per psi [spec] */
const PRESSURE_SPRING: LutPoints = [9, 15, 19, 23, 27, 30, 35, 40].map((p) => [p, Math.round(TYRE_RATE + TYRE_RATE_PER_PSI * (p - STATIC_PSI))]);

/**
 * The "Gripcade Slick" [spec tyres.ini FRONT / REAR, the only compound]: the newer tyre data, peak μ 2.0 sideways and
 * 4.0 along the tyre at FZ0 (2625 N front, 2375 N rear) [spec DY_REF, DX_REF]. Sideways the μ falls with load by a
 * power law (LS_EXPY 0.6); along the tyre it rises with load (LS_EXPX 1.2) [spec]. It peaks at 7° of slip angle [est],
 * the peak growing 1.5 % per FZ0 of load, and holds 96 % past it. The data peaks it at 15° [spec FRICTION_LIMIT_ANGLE]:
 * a third of a slick's grip per degree of slip (0.23 g per g of load per degree against the 496R's and the AMG's
 * 0.6-0.75), so the car slid 2-3° to hold a corner at 200 km/h and swayed after every quick input before its rears took
 * hold; at 7°, as this class's slicks peak (the 496R's 6.2°, the AMG's 6.7°), it holds 1 g on 0.9° of body slip, the
 * 496R's 0.8°. Its grip at the peak is the data's. Its grip doesn't change with temperature or distance
 * [spec PERFORMANCE_CURVE, WEAR_CURVE: 1.0 / 100 % throughout]. Heat capacities and cooling are this sim's GT3 slick's
 * (the AMG's) [est]: the data's thermal constants are for another tyre model.
 */
const DRY: TyresCompoundData = {
  name: 'Slick',
  shortName: 'S',
  tyre_compound: 'PhysicsTyreCompound_Proto_Soft',
  // [spec WEAR_CURVE tyre_exzzeria_gripcade_wearcurve_front.lut, the rear's the same]
  wear: {
    curve: [
      [0, 100],
      [1, 100],
      [2, 100],
      [5, 100],
      [10, 100],
      [15, 100],
      [20, 100],
    ],
  },
  front: geometry(0.3, FRONT_RADIUS, 0.275),
  rear: geometry(0.35, REAR_RADIUS, 0.3),
  modelData: {
    // [spec DY_REF, DX_REF, LS_EXPY, LS_EXPX, FZ0]
    Dy0: 2,
    Dx0: 4,
    lsExpY: 0.6,
    lsExpX: 1.2,
    Fz0: 2625,
    // A brush tyre on the mod's shape data: the peak slip angle (above, [est]), its growth with load and
    // with a soft tyre [spec FLEX_GAIN, PRESSURE_FLEX_GAIN], the fuller rising branch [spec XMU], the longitudinal
    // stiffness [spec CX_MULT] and the grip lost to sliding speed [spec SPEED_SENSITIVITY]; the friction circle (no
    // COMBINED_FACTOR in the data, Assetto Corsa's 2)
    curve: 'brush',
    curveFullness: 0.22,
    friction_limit_angle: 7,
    peakSlipLoadGain: 0.0154,
    peakSlipPressureGain: 0.37,
    combinedExponent: 2,
    longStiffnessMult: 1.08,
    speedSensitivity: 0.00316,
    // Unused by a brush tyre (the magic-formula family's stiffness law)
    pKy2: 3.65,
    slip_ratio_limit: peakSlipRatio(7, 1.08),
    new_combined: false,
    fx_shift_SA: 0,
    fx_scale_SA: 0,
    fy_shift_SR: 0,
    fy_scale_SR: 0,
    // [spec FALLOFF_LEVEL, FALLOFF_SPEED]
    use_slip_falloff: true,
    falloff_level: 0.96,
    falloff_slope: 1,
    // [spec RELAXATION_LENGTH]
    relaxationLengthX: 0.10173,
    relaxationLengthY: 0.10173,
    // 9 N + 0.0003585 N·s²/m² per kN of load [spec ROLLING_RESISTANCE_0 / _1]
    rollingResistance: 0.009,
    rollingResistanceSpeedSq: 3.585e-7,
    // [spec ROLLING_RESISTANCE_SLIP]; no more past the peak slip, as the M6's [est]
    rollingResistanceSlipGain: 5.735,
    rollingResistanceSlipMax: 1,
    // [spec DAMP]
    verticalDamping: 500,
    // [spec BRAKE_DX_MOD]
    brakeDxMod: 0.07,
  },
  thermalData: {
    // Grip against tread temperature (°C) [spec tyre_exzzeria_gripcade_perfcurve_front.lut, the rear's the same]
    thermalPerformanceCurve: [
      [0, 1],
      [20, 1],
      [40, 1],
      [60, 1],
      [80, 1],
      [100, 1],
      [150, 1],
      [200, 1],
      [300, 1],
    ],
    // The curve is flat, so its window says nothing: a GT3 slick's, which sets where the tread grains and blisters [est]
    optimalTempC: [80, 100],
    // [spec GRAIN_GAIN / GRAIN_GAMMA, BLISTER_GAIN / BLISTER_GAMMA]; the graining wears off as the tread slides
    tread: { grainGain: 0.5, grainGamma: 1, blisterGain: 0.5, blisterGamma: 1, wearOffWithSlip: true },
    // As the AMG's slicks [est]
    surfaceHeatCapacity: 1800,
    coreHeatCapacity: 11000,
    slipHeatShare: 0.35,
    hysteresis: 0.009,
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
    // [spec PRESSURE_STATIC]: the setup has no pressures of its own, so the tyres start at it, set cold in the garage
    setPsi: STATIC_PSI,
    pressureSpringCurve: PRESSURE_SPRING,
    // [spec PRESSURE_RR_GAIN]
    pressureRollingGain: 0.4,
    pressureGripSensitivity: 1.0,
    // 0.44 % of grip per psi off the ideal [spec PRESSURE_D_GAIN]
    pressureGripLossPerPsi: 0.0044,
    // Set in the garage's 25 °C [est]
    coldRefC: 25,
  },
  camberData: {
    // [spec CAMBER_GAIN, DCAMBER_0, DCAMBER_1]
    camberGain: 0.093,
    contact_camber_c1: 1,
    contact_camber_c2: 40,
    dcamber0: 1.61,
    dcamber1: -13,
    dcamber0_x: 0,
    dcamber1_x: -6,
  },
  // The rear: its own reference load [spec REAR FZ0]; every other value the front's [spec]
  rearOverride: {
    modelData: { Fz0: 2375 },
  },
};

/** The dry tyre in all three dry slots, and rain tyres on its carcass [est]: the mod has none */
const TYRES = {
  PhysicsTyreCompound_Proto_Soft: DRY,
  PhysicsTyreCompound_Proto_Intermediate: deriveRainCompound(DRY, 'intermediate', 'PhysicsTyreCompound_Proto_Intermediate', 'Intermediate'),
  PhysicsTyreCompound_Proto_Wet: deriveRainCompound(DRY, 'wet', 'PhysicsTyreCompound_Proto_Wet', 'Wet'),
} satisfies Partial<Record<PhysicsTyreCompound, TyresCompoundData>>;

/** Inertia of a box of the car's mass (a × b m across the axis) [spec car.ini INERTIA 1 × 0.5 × 2.5 m, derived] */
const box = (a: number, b: number) => (MASS / 12) * (a * a + b * b);

export const ZONDA_C12R_CONFIG = {
  screenName: 'Pagani Zonda C12R',
  chassis: {
    // With driver, no fuel [spec TOTALMASS]
    totalMassKg: MASS,
    // [spec CG_LOCATION]
    frontWeightFraction: FRONT_WEIGHT,
    // [spec WHEELBASE, TRACK]
    wheelbase: WHEELBASE,
    trackWidthFront: 1.725,
    trackWidthRear: 1.675,
    cgHeight: CG_HEIGHT,
    // Pitch and roll from the data's box. Yaw from the C12's own outer box, 2.055 m wide and 4.395 m long [est], as the
    // data's box is meant to be the car's size: on its 1 × 2.5 m the yaw inertia was 725 kg·m², a third of the 496R's
    // on 1200 kg (a dynamic index k²/ab of 0.31; 1.0 here, as the 496R's), and the nose turned in three times faster than
    // the body's slip could follow
    inertia: { pitch: box(0.5, 2.5), roll: box(1, 0.5), yaw: box(2.055, 4.395) },
    // [spec HUB_MASS]
    unsprungMassFront: HUB_KG,
    unsprungMassRear: HUB_KG,
    // The tank sits 0.1 m behind the CG and 0.1 m below it [spec FUELTANK POSITION]
    fuelTank: { y: -0.1, z: -0.1 },
    // [spec tyres.ini ANGULAR_INERTIA]
    wheelInertiaFront: 2.1324,
    wheelInertiaRear: 2.1324,
    // 270° of rim lock each way on a 15:1 rack [spec STEER_LOCK, STEER_RATIO]
    maxRoadWheelDeg: 270 / 15,
    // A carbon-tub racing car's tie-rods and rack, as the 496R's [est]
    steerComplianceDegPerKN: 0.05,
    // The kingpin (WBTYRE_BOTTOM → WBTYRE_TOP) leans back 10.5° and meets the ground 80 mm ahead of the contact patch
    // [derived]
    ffbMechanicalTrailM: 0.08,
    // Scaled to the 80 mm caster trail so parking and 150 km/h corner loads sit cleanly inside the wheel range
    ffbReferenceNm: 850,
    // Hydraulic assist on the 15:1 rack, as the 496R's [est]
    powerSteering: { steeringRatio: 15, deadbandNm: 24, rampNm: 12, maxRatio: 0.75 },
    // The body's plan at barrier height, measured from zonda-c12r.glb (`scripts/cars/measure-car-plans.ts`): 5.03 m long
    // with its splitter and diffuser, 2.06 m wide
    bodyPlan: [[0.00, 2.52], [0.50, 2.40], [1.03, 2.15], [0.99, -2.23], [0.93, -2.38], [0.78, -2.43], [0.00, -2.50]],
    // Torsional stiffness between the axle structures: a carbon tub with the engine behind it, as the 496R's [est]
    chassisTorsion: { torsionalStiffnessNmPerDeg: 40_000, torsionalDampingNmsPerDeg: 320, frontRollInertiaShare: 0.45 },
  },
  engine: ENGINE,
  ers: ERS,
  performanceModes: { PSH: mode('PSH'), RAC: mode('RAC'), BAL: mode('BAL'), LIC: mode('LIC'), CHR: mode('CHR') },
  gearbox: GEARBOX,
  // 1000 Nm clutch; the auto clutch bites at 1000 rpm and closes by 1500 [spec CLUTCH, AUTOCLUTCH]
  clutch: { maxTorqueNm: 1000, biteRpm: 1000, lockRpm: 1500, antiStall: true },
  // Locking torque = preload + POWER / COAST × input torque [spec DIFFERENTIAL]
  differential: {
    type: 'LSD_Ramp',
    settings: { power: 0.25, coast: 0.25, preload: 250, friction_faces: 1, power_ramp_deg: 45, coast_ramp_deg: 45 },
    // Steel transaxle halfshafts with CV joints, as the 496R's [est]
    halfshaft: { stiffnessNmPerRad: 12_500, dampingNmsPerRad: 65 },
  },
  // 5000 Nm at full pedal, all of it on the rear wheels [spec brakes.ini MAX_TORQUE, FRONT_SHARE 0]: the setup has no
  // bias adjuster to move it (setup.ini is empty), so there is no bias to dial, as on the kart. A 5000 Nm handbrake
  // [spec HANDBRAKE_TORQUE]. No [TEMPS_*] in the data: the pads grip the same at every temperature. Iron discs [est]
  brakes: {
    maxTorqueNm: 5000,
    front_bias: 0,
    handbrakeTorqueNm: 5000,
    // No adjuster: the step a dialled bias would take [est as the kart's]
    ebbStep: 0.01,
    brakeByWire: false,
    discMaterial: 'endurance-steel',
    padMuCurve: [
      [0, 1],
      [1200, 1],
    ],
    migration: { amount: 0, rampStart: 0 },
  },
  suspensions: SUSPENSIONS,
  aero: AERO,
  tyreCompounds: TYRES,
  compoundSlots: {
    soft: 'PhysicsTyreCompound_Proto_Soft',
    medium: 'PhysicsTyreCompound_Proto_Soft',
    hard: 'PhysicsTyreCompound_Proto_Soft',
    intermediate: 'PhysicsTyreCompound_Proto_Intermediate',
    wet: 'PhysicsTyreCompound_Proto_Wet',
  },
} satisfies CarPhysicsConfig;

/** The slick's peak brake and drive slip as the tyre model reads them (`nominalPeakBrakeSlip`, `nominalPeakDriveSlip`) */
const PEAK_BRAKE_SLIP = 0.1021;
const PEAK_DRIVE_SLIP = 0.1283;
const TC_LEVELS = tcLevelsForPeak(PEAK_DRIVE_SLIP);

/**
 * No driver aids in the data [spec electronics.ini: ABS PRESENT 0, no traction control]: pro drives without them. The
 * tables only feed the assisted presets and the autopilot, both on the one scale every car shares (abs-levels.ts,
 * tc-levels.ts) from the slick's peak slips [derived]: the car never had switch positions of its own to keep, so the
 * autopilot reads the same tables. TC 1 sits at the scale's 2 × for a car with none of its own. The ABS cycles at the
 * data's 200 Hz [spec electronics.ini RATE_HZ]
 */
export const ZONDA_C12R_ELECTRONICS = {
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
