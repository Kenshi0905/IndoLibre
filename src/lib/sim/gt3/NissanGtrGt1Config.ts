/**
 * Nissan GT-R NISMO GT1 (R35, 2010) vehicle data for `VehiclePhysics` (same data model as the f12026-car, see
 * `F12026CarConfig`): a 5.6 L naturally aspirated V8 in the front, a six-speed sequential box and rear-wheel drive, on
 * GT1 slicks.
 *
 * The numbers come from Yezhrod's Nissan GT-R NISMO GT1 (R35) 2010 for Assetto Corsa, mapped onto this model:
 *  - [spec]     taken from the mod's data (car / engine / drivetrain / suspensions / tyres / aero / brakes /
 *               electronics / colliders / setup); the file and key are named where it helps
 *  - [derived]  computed from other values in this file
 *  - [est]      an estimate where this model needs a value the mod's data doesn't have
 *
 * No turbo, hybrid or DRS. Traction control but no ABS (electronics.ini ABS PRESENT 0). Double wishbones at both ends
 * on linear springs, five dry compounds of which the setup's three middle ones are carried, and four aero elements: the
 * body, a front splitter and a diffuser that read the ground's height, and the rear wing at a fixed angle. 54 % of the
 * sprung weight sits on the front wheels.
 *
 * Not carried: the SuperSoft and SuperHard compounds (this model's dry slots hold three: the data's Soft, its default,
 * Medium and Hard), the diffuser's speed controller (DYNAMIC_CONTROLLER_0 adds 12° to its angle below 60 km/h, nothing
 * from 100 km/h up, where its downforce counts), the tyres' heat flow (this sim's own model) and the AI's hints
 * (ai.ini), but for its up-shift point: the auto-shifter's own is past the limiter (`GEARBOX`).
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

/**
 * Wheel torque (rpm → Nm) [spec power.lut, which notes 11 % off the crank's for the driveline]: 578 Nm at 6500 rpm,
 * falling past the 7250 rpm limiter
 */
const WHEEL_TORQUE: [number, number][] = [
  [0, 0],
  [500, 86],
  [1000, 129],
  [1500, 205],
  [2000, 267],
  [2500, 336],
  [3000, 414],
  [3500, 498],
  [4000, 534],
  [4500, 565],
  [5000, 569],
  [5500, 570],
  [6000, 574],
  [6500, 578],
  [7000, 533],
  [7500, 429],
  [8000, 356],
  [8500, 299],
];

/** Crank power (kW) at the curve's points [derived]: ≈ 428 kW (574 hp) at 6500 rpm, ≈ 393 kW of it at the wheels */
const POWER_CURVE: LutPoints = WHEEL_TORQUE.map(([rpm, nm]) => [rpm, Number((((nm / DRIVELINE_EFFICIENCY) * rpm * Math.PI) / 30 / 1000).toFixed(3))]);

const ENGINE = {
  powerCurve: POWER_CURVE,
  // Linear overrun torque from nothing at idle, 80 Nm at 7250 rpm [spec COAST_REF, NON_LINEARITY 0]
  coastCurve: [
    [0, 0],
    [2200, 0],
    [7250, 80],
    [8500, 99.802],
  ] as LutPoints,
  // Pedal → throttle: linear to a fifth, then 15 % a tenth of pedal to half throttle, then slower to 80 % [spec
  // throttle.lut]
  throttleResponseCurve: [
    [0, 0],
    [0.1, 0.1],
    [0.2, 0.2],
    [0.3, 0.35],
    [0.4, 0.5],
    [0.5, 0.65],
    [0.6, 0.7],
    [0.7, 0.75],
    [0.8, 0.8],
    [0.9, 0.9],
    [1, 1],
  ] as LutPoints,
  // Throttle and intake filling, as the GT3s' [est]
  torqueResponseS: { rise: 0.03, fall: 0.02 },
  // [spec MINIMUM]
  idleRpm: 2200,
  // Engine 0.150 + gearbox 0.018 [spec engine.ini / drivetrain.ini INERTIA]
  inertia: 0.168,
  // 20 Hz limiter: the cut lasts one cycle [spec LIMITER_HZ]
  limiterCutS: 1 / 20,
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
 * Six-speed sequential on a 3.79 final drive, the setup has no other ratios [spec drivetrain.ini, setup.ini
 * USE_GEARSET 0]: ≈ 273 km/h in sixth at the 7250 rpm limiter, which it reaches well before power and drag would stop
 * it. An up-shift is 100 ms between gears with the ignition cut for 130 ms, the clutch left to the driver (UPSHIFT_PROFILE
 * NONE) [spec CHANGE_UP_TIME, AUTO_CUTOFF_TIME]
 */
const GEARBOX = {
  ratios: [2.5, 2.0, 1.5217, 1.2, 1.0312, 0.8857],
  reverse: 3.818,
  finalDrive: 3.79,
  shiftTimeS: 0.13,
  // [spec CHANGE_DN_TIME]
  downshiftTimeS: 0.15,
  // As the GT3s' [est]
  shiftTorqueFraction: 0.1,
  upshiftNeutralS: 0.1,
  upshiftCutS: 0.13,
  // Down: 150 ms between gears with the control unit's 80 % blip, risen in 10 ms; the clutch let out from 160 ms and
  // home at 200 [spec CHANGE_DN_TIME, DOWNSHIFT_PROFILE, AUTOBLIP (ELECTRONIC=1, LEVEL 0.8)]; the down-shift protection
  // takes a gear that lands up to 200 rpm over the limiter [spec DOWNSHIFT_PROTECTION OVERREV]
  downshift: { neutralS: 0.15, clutchReleaseS: 0.16, clutchHomeS: 0.2, blip: { level: 0.8, riseS: 0.01 }, overRevRpm: 200 },
  efficiency: DRIVELINE_EFFICIENCY,
  gears: {
    // [spec LIMITER]
    redline_rpm: 7250,
    // The data's auto-shifter goes up at 7900 rpm, past the limiter, so it would never shift: up where its AI does
    // [spec ai.ini GEARS UP], with the torque falling from 6500 rpm
    upshift_rpm: 7130,
    // [spec AUTO_SHIFTER DOWN, ai.ini DOWN]
    downshift_rpm: 4500,
    // Into a braking zone the auto box clicks down while the lower gear lands under 6800 rpm [est]
    brake_downshift_rpm: 6800,
  },
};

const damper = (slow_bump: number, fast_bump: number, slow_rebound: number, fast_rebound: number): DamperSettingsUnits => ({
  slow_bump,
  fast_bump,
  slow_rebound,
  fast_rebound,
});

const NO_DAMPER = damper(0, 0, 0, 0);

const MASS = 1325;
const WHEELBASE = 2.59;
/** Share of the sprung weight on the front axle [spec CG_LOCATION]: the V8 sits behind the front axle */
const FRONT_WEIGHT = 0.54;
/** Hub masses [spec HUB_MASS] */
const FRONT_HUB_KG = 59;
const REAR_HUB_KG = 66;
/** Sprung load on a front / rear spring at static ride (N): the car less its hubs [derived] */
const SPRUNG_KG = MASS - 2 * FRONT_HUB_KG - 2 * REAR_HUB_KG;
const FRONT_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * FRONT_WEIGHT) / 2;
const REAR_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * (1 - FRONT_WEIGHT)) / 2;
/** Tyre pressures [spec tyres.ini PRESSURE_STATIC, PRESSURE_IDEAL]: set at 25 psi cold, best at 35 hot */
const STATIC_PSI = 25;
const IDEAL_PSI = 35;
/** Radial rates at the static pressure and their gain per psi [spec RATE, PRESSURE_SPRING_GAIN; every compound the same] */
const FRONT_TYRE_RATE = 364_220;
const FRONT_TYRE_RATE_PER_PSI = 2200;
const REAR_TYRE_RATE = 422_080;
const REAR_TYRE_RATE_PER_PSI = 1760;
/** The tyres' radial rate at the ideal pressure they run at hot (N/m) [derived] */
const HOT_FRONT_TYRE_RATE = FRONT_TYRE_RATE + FRONT_TYRE_RATE_PER_PSI * (IDEAL_PSI - STATIC_PSI);
const HOT_REAR_TYRE_RATE = REAR_TYRE_RATE + REAR_TYRE_RATE_PER_PSI * (IDEAL_PSI - STATIC_PSI);
/**
 * The mod measures its stops from the suspension's design position, with the springs working on their rod lengths
 * (`mod-suspension.ts`): at static ride the fronts hang 13 mm below it and the rears sit 29 mm into it, so the stops
 * are these far from static [spec ROD_LENGTH, PACKER_RANGE, BUMPSTOP_UP / DN; derived]
 */
const FRONT_STOPS = modCornerStops({
  staticLoadN: FRONT_STATIC_LOAD_N,
  springRate: 170_000,
  rodLength: 0.03,
  packerRange: 0.045,
  bumpStopUp: 0.045,
  bumpStopDn: 0.03,
});
const REAR_STOPS = modCornerStops({
  staticLoadN: REAR_STATIC_LOAD_N,
  springRate: 75_000,
  rodLength: 0.003,
  packerRange: 0.055,
  bumpStopUp: 0.05,
  bumpStopDn: 0.03,
});
const mm = (m: number) => Number(m.toFixed(4));
/** No heave element: a spring that never engages */
const NO_HEAVE = { rate: 0, gap: 1, packerGap: 1, packerRate: 0 };

/**
 * Double wishbones front and rear: the mod's wheel rates, anti-roll bars, packers, bump stops and two-stage dampers
 * [spec suspensions.ini], the stops at their distance from static ride (above). At the front the packers come first,
 * 28 mm up, then the bump stop 58 mm up; the fronts droop 17 mm to their stop. At the rear the bump stop comes first,
 * 21 mm up, then the packers 23 mm up, both at BUMP_STOP_RATE; the rears droop 59 mm. Hardpoints are [x inboard, y up,
 * z forward] from the wheel centre [spec]. Camber gain and roll-centre heights are what the kinematic solver gives on
 * them at static [derived]: the front gains 38° of negative camber per metre of bump, its roll centre 40 mm below the
 * ground; the rear 51° per metre, its roll centre 12 mm below.
 */
const SUSPENSIONS: SuspensionsData = {
  front: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // A coilover on the lower arm: the data's springs are wheel rates with no motion-ratio table [est]
    rockerProgressivityPerM: 0,
    // [spec STATIC_CAMBER]
    staticCamber: -2.8,
    camberGainKinematic: -38,
    // [spec SPRING_RATE, PROGRESSIVE_SPRING_RATE 0]
    springs: { wheel_rate: 170_000, helper_rate: 0, helper_range: 0 },
    heave: NO_HEAVE,
    // The packers, then the bump stop, both at BUMP_STOP_RATE [spec PACKER_RANGE, BUMPSTOP_UP, BUMP_STOP_RATE]
    bumpStop: { range: mm(FRONT_STOPS.packerGapM), rate: 100_000, progression: 0, hardStop: { range: mm(FRONT_STOPS.bumpStopGapM), rate: 100_000 } },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(FRONT_STOPS.droopM),
    rollCentreHeight: -0.0396,
    // [spec ARB FRONT]
    arb: 55_000,
    // As the GT3s' uprights [est]
    camberComplianceDegPerKN: 0.018,
    hardpoints: [
      [0.38995, 0.3445, 0.09135],
      [0.39595, 0.2785, -0.13765],
      [0.44595, -0.1835, 0.01435],
      [0.44995, -0.1835, -0.34965],
      [0.2005, 0.41825, -0.05316],
      [0.11121, -0.11753, 0.01839],
      [0.42095, -0.15127, -0.1468],
      [0.13095, -0.08929, -0.1315],
    ],
  },
  rear: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // [est as the front]
    rockerProgressivityPerM: 0,
    // [spec STATIC_CAMBER]
    staticCamber: -1.4,
    camberGainKinematic: -50.7,
    // [spec SPRING_RATE, PROGRESSIVE_SPRING_RATE 0]
    springs: { wheel_rate: 75_000, helper_rate: 0, helper_range: 0 },
    heave: NO_HEAVE,
    // The bump stop, then the packers, both at BUMP_STOP_RATE [spec BUMPSTOP_UP, PACKER_RANGE, BUMP_STOP_RATE]
    bumpStop: { range: mm(REAR_STOPS.bumpStopGapM), rate: 120_000, progression: 0, hardStop: { range: mm(REAR_STOPS.packerGapM), rate: 120_000 } },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(REAR_STOPS.droopM),
    rollCentreHeight: -0.0122,
    // [spec ARB REAR]
    arb: 22_000,
    // As the GT3s' [est]
    camberComplianceDegPerKN: 0.018,
    latToeComplianceDegPerKN: 0.015,
    longToeComplianceDegPerKN: 0.015,
    hardpoints: [
      [0.425962, 0.015709, 0.11759],
      [0.501202, 0.027289, -0.0792],
      [0.291262, -0.094691, 0.32548],
      [0.480002, -0.159311, 0.10478],
      [0.165066, 0.150372, 0.04021],
      [0.151896, -0.093012, 0.03269],
      [0.623202, -0.128711, -0.1552],
      [0.157345, 0.00194, -0.137522],
    ],
  },
  dampers_controller: {
    front: {
      // [spec DAMP_BUMP, DAMP_FAST_BUMP, DAMP_REBOUND, DAMP_FAST_REBOUND, DAMP_FAST_*THRESHOLD]
      base: damper(10_600, 3800, 12_375, 5485),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.06,
      fastReboundThresholdMs: 0.12,
    },
    rear: {
      base: damper(6017, 3875, 10_770, 4600),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.06,
      fastReboundThresholdMs: 0.12,
    },
  },
};

/** Tyre radius [spec tyres.ini RADIUS, front and rear the same] */
const RADIUS = 0.335;
/**
 * The body's height at each axle is the tyre's loaded radius less the wheel centre's height in the body frame (BASEY
 * −0.055 / −0.125 below the CG's level, plus the static offset): 0.394 m at the front, 0.424 m at the rear, so the CG,
 * 54 % of the weight forward, rides 0.408 m up [spec BASEY, RADIUS; derived]. The ride-height pickups sit 0.300 m
 * (front) and 0.298 m (rear) below the CG's level [spec car.ini RIDE]: 94 / 126 mm off the ground at rest, a 31 mm rake.
 */
const FRONT_PICKUP_Y = -0.3;
const REAR_PICKUP_Y = -0.298;
const FRONT_BODY_HEIGHT = modBodyHeightM(RADIUS, (FRONT_STATIC_LOAD_N + FRONT_HUB_KG * 9.81) / HOT_FRONT_TYRE_RATE, -0.055, FRONT_STOPS.staticOffsetM);
const REAR_BODY_HEIGHT = modBodyHeightM(RADIUS, (REAR_STATIC_LOAD_N + REAR_HUB_KG * 9.81) / HOT_REAR_TYRE_RATE, -0.125, REAR_STOPS.staticOffsetM);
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
/** YAW_CL_GAIN as a table: CL × (1 + gain · |yaw| in radians), at the slide angles the car meets (|deg| → ×) [spec, derived] */
const yawTable = (yawGain: number): LutPoints =>
  [0, 2, 5, 10, 20, 30].map((deg) => [deg, Number(Math.max(0, 1 + (yawGain * deg * Math.PI) / 180).toFixed(4))]);
/** A table that is 1 whatever its input [spec, the elements with no ground-height tables] */
const ONE: LutPoints = [
  [-10, 1],
  [10, 1],
];
/**
 * A ground-height table read at the element's own height: the data reads it there, this model at the floor plane, so it
 * moves by how far the element sits below the plane (POSITION y less the pickups' mean −0.299: the splitter is 36 mm
 * below the plane, the diffuser 11 mm) [derived]
 */
const atElement = (lut: LutPoints, elementY: number): LutPoints => shiftX(lut, Number((FLOOR_Y - elementY).toFixed(4)));

/** The body's tables [spec wing_body_aoa_cl.lut, wing_body_aoa_cd.lut], at gain 1: a little lift */
const BODY_CL: LutPoints = [
  [-10, -0.04],
  [-2, -0.03],
  [0, -0.02],
  [2, -0.015],
  [5, -0.01],
  [8, -0.02],
  [10, -0.03],
];
const BODY_CD: LutPoints = [
  [-10, 1],
  [-2, 0.365],
  [0, 0.36],
  [2, 0.365],
  [5, 0.375],
  [8, 0.41],
  [10, 0.46],
  [12, 0.48],
  [14, 0.5],
  [16, 0.53],
  [20, 0.58],
  [24, 0.64],
  [26, 0.7],
  [30, 1],
];
/** The splitter's tables [spec wing_front_aoa_cl.lut, wing_front_aoa_cd.lut, height_front_cl.lut, height_front_cd.lut] */
const FRONT_CL: LutPoints = [
  [-10, -0.05],
  [-2, 0.325],
  [0, 0.285],
  [2, 0.3],
  [4, 0.29],
  [6, 0.24],
  [8, 0.2],
  [10, 0.15],
];
const FRONT_CD: LutPoints = [
  [-10, 0],
  [-2, 0],
  [0, 0],
  [2, 0.0025],
  [4, 0.005],
  [6, 0.0075],
  [8, 0.01],
  [10, 0.0125],
  [12, 0.015],
];
const FRONT_GH_CL: LutPoints = [
  [0, 0],
  [0.01, 1.25],
  [0.035, 1.2],
  [0.045, 1.15],
  [0.05, 1.1],
  [0.06, 1.05],
  [0.065, 1],
  [0.0754, 0.96],
  [0.08, 0.92],
  [0.085, 0.8],
  [0.09, 0.7],
];
/** The splitter's and the diffuser's drag against ground height [spec height_front_cd.lut, height_diffuser_cd.lut, the same] */
const GH_CD: LutPoints = [
  [0, 0.99],
  [0.01, 0.996],
  [0.052, 0.998],
  [0.065, 0.999],
  [0.0764, 1],
  [0.0884, 1.002],
  [0.09, 1.004],
];
/** The diffuser's tables [spec wing_diffuser_aoa_cl.lut, wing_diffuser_aoa_cd.lut (0 throughout), height_diffuser_cl.lut] */
const DIFFUSER_CL: LutPoints = [
  [-10, 0],
  [-1, 0.06],
  [0, 0.123],
  [1, 0.13],
  [2, 0.145],
  [5, 0.13],
  [8, 0.07],
  [10, 0.01],
  [12, 0],
  [26, 0],
];
const ZERO: LutPoints = [
  [-10, 0],
  [30, 0],
];
/**
 * The data lists its last two heights out of order (0.0754 before 0.0700); they are put in order here, 0.98 at 70 mm and
 * 0.99 at 75 mm, a 1 % step either way [spec, sorted]
 */
const DIFFUSER_GH_CL: LutPoints = [
  [0, 0],
  [0.01, 1.05],
  [0.048, 1.02],
  [0.055, 1.01],
  [0.0664, 1],
  [0.07, 0.98],
  [0.0754, 0.99],
];
/** The rear wing's tables against its angle [spec wing_rear_aoa_cl.lut, wing_rear_aoa_cd.lut] */
const REAR_WING_CL: LutPoints = [
  [-10, -0.2],
  [0, 0.22],
  [2, 0.27],
  [4, 0.335],
  [6, 0.358],
  [8, 0.385],
  [10, 0.425],
  [12, 0.44],
  [14, 0.48],
  [16, 0.505],
  [18, 0.505],
];
const REAR_WING_CD: LutPoints = [
  [-10, 0],
  [-2, 0.02],
  [0, 0.01],
  [2, 0.02],
  [4, 0.03],
  [6, 0.04],
  [8, 0.05],
  [10, 0.065],
  [12, 0.14],
  [14, 0.215],
  [16, 0.27],
];

/**
 * An element that reads the body's pitch (this model's floor element): the body, the splitter and the diffuser. Each
 * reads the ride height nearest it: the splitter the front axle's (it sits 0.61 m ahead of it, so it drops a little
 * more than this under braking [est]), the diffuser, 0.25 m behind the CG, and the body the mean
 */
const pitchElement = (o: {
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
  // [spec CHORD 1 × SPAN 2.55, every element's]
  area: 2.55,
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
 * Four elements, each 1 × 2.55 m [spec aero.ini]. At rest (pickups 94 / 126 mm up) CL·A ≈ 2.09 m², 34 % of it on the
 * front axle, for CD·A ≈ 0.54 m²: a low-drag body that reaches the limiter in sixth (≈ 273 km/h) well before its drag
 * would stop it:
 *  - the rear wing 2.36 m behind the CG (0.96 m behind the rear axle), at 9°: CL·A 1.03, CD·A 0.07;
 *  - the splitter 1.8 m ahead (0.61 m ahead of the front axle), 36 mm below the floor plane: CL·A 0.78; its downforce
 *    grows as it nears the road, 25 % over its 65 mm value at 10 mm, and it stalls below that;
 *  - the diffuser 0.25 m behind the CG, 11 mm below the plane: CL·A 0.33;
 *  - the body: CD·A 0.46, most of the drag, and a little lift (CL·A −0.05).
 * The setup moves no element [spec setup.ini]. The body's drag acts 0.18 m above the CG, the splitter's 0.335 m below,
 * the wing's 0.74 m above, the diffuser's 0.31 m below [spec POSITION].
 */
const AERO: AeroData = {
  front_lift: 0,
  rear_lift: 0,
  drag: 0,
  // What drag the elements don't carry acts with the body's [spec WING_0 POSITION]
  dragCentreY: 0.18,
  wings: [
    // [spec WING_0 BODY at 0°, CL_GAIN 1, CD_GAIN 0.5, YAW_CL_GAIN 0]
    pitchElement({ y: 0.18, z: -0.1, angleDeg: 0, heightRef: 'mean', cl: BODY_CL, cd: BODY_CD, clGain: 1, cdGain: 0.5, yawGain: 0 }),
    // [spec WING_1 FRONT at 1°, CL_GAIN 1, CD_GAIN 1, YAW_CL_GAIN −0.02]
    pitchElement({ y: -0.335, z: 1.8, angleDeg: 1, heightRef: 'front', cl: FRONT_CL, cd: FRONT_CD, clGain: 1, cdGain: 1, ghCl: FRONT_GH_CL, ghCd: GH_CD, yawGain: -0.02 }),
    // [spec WING_2 REAR at 9°, CL_GAIN 1, CD_GAIN 0.5, YAW_CL_GAIN −0.15]; no ground-height tables, and the setup can't
    // move it
    {
      name: 'REAR_WING',
      area: 2.55,
      positionZ: -2.36,
      angleDeg: 9,
      heightRef: 'rear',
      lutAOA_CL: REAR_WING_CL,
      lutAOA_CD: scaleY(REAR_WING_CD, 0.5),
      lutGH_CL_mult: ONE,
      lutGH_CD_mult: ONE,
      lutYaw_CL_mult: yawTable(-0.15),
      dragY: 0.74,
    },
    // [spec WING_3 DIFFUSER at 1°, CL_GAIN 1, CD_GAIN 0.5 (on a table of 0), YAW_CL_GAIN −0.10]
    pitchElement({ y: -0.31, z: -0.25, angleDeg: 1, heightRef: 'mean', cl: DIFFUSER_CL, cd: ZERO, clGain: 1, cdGain: 0.5, ghCl: DIFFUSER_GH_CL, ghCd: GH_CD, yawGain: -0.1 }),
  ],
  wakeSensitivity: { damageDragMult: 0.18, frontLiftWakeMult: 1, diffuserDraftLiftMult: 1 },
  // A closed body, as the GT3s: a tow takes ≈ 25 % off its drag a car length behind another car, ≈ 14 % 30 m back
  // (aero-wake.ts `TOW_DRAG_CUT`)
  towDragMult: 1.15,
  front_target_height: FRONT_TARGET_HEIGHT,
  rear_target_height: REAR_TARGET_HEIGHT,
  floorOffsetY: FLOOR_Y,
  // The body's ground collider: its underside 0.292 m below the CG, from 1.95 m ahead of it to 1.75 m behind [spec
  // colliders.ini COLLIDER_0 CENTRE, SIZE]
  plank: { y: -0.292, frontZ: 1.95, rearZ: -1.75 },
  drsTransitionS: 0.25,
  drsCloseThrottle: 0.5,
  airDensity: 1.225,
};

/**
 * 0.30 m wide at the front, 0.31 m at the rear, R 0.335 m on a 0.2413 m rim radius [spec tyres.ini WIDTH, RADIUS,
 * RIM_RADIUS]; the radius grows 0.007 mm per rad/s of spin, ≈ 1.5 mm at 250 km/h [spec RADIUS_ANGULAR_K]
 */
const geometry = (width: number): TyreGeometry => ({
  width,
  radius: RADIUS,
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
  [15, 20, 25, 30, 35, 40, 48].map((p) => [p, Math.round(rate + perPsi * (p - STATIC_PSI))]);

/**
 * A dry compound on the data's shape [spec tyres.ini]: the three share every key but their grip at FZ0, their wear and
 * their temperature window. Heat capacities and cooling are this sim's GT3 slick's (the AMG's) [est]: the data's thermal
 * constants are for another tyre model
 */
const dryCompound = (c: {
  name: string;
  shortName: TyresCompoundData['shortName'];
  tyre_compound: PhysicsTyreCompound;
  wear: LutPoints;
  dy: number;
  dx: number;
  thermal: LutPoints;
  optimalTempC: [number, number];
}): TyresCompoundData => ({
  name: c.name,
  shortName: c.shortName,
  tyre_compound: c.tyre_compound,
  // Grip (% of new) against the distance the tread has slid [spec WEAR_CURVE, the front's and the rear's the same]
  wear: { curve: c.wear },
  front: geometry(0.3),
  rear: geometry(0.31),
  modelData: {
    // μ = DY_REF · (Fz / FZ0)^(LS_EXPY − 1), and DX the same [spec DY_REF, DX_REF, LS_EXPY, LS_EXPX, FZ0]
    Dy0: c.dy,
    Dx0: c.dx,
    lsExpY: 0.7698,
    lsExpX: 0.8278,
    Fz0: 3621,
    // A brush tyre on the mod's shape data: the peak slip angle [spec FRICTION_LIMIT_ANGLE], its growth with load and
    // with a soft tyre [spec FLEX_GAIN, PRESSURE_FLEX_GAIN], the fuller rising branch [spec XMU], the longitudinal
    // stiffness [spec CX_MULT] and the grip lost to sliding speed [spec SPEED_SENSITIVITY]; the friction circle (no
    // COMBINED_FACTOR in the data: Assetto Corsa's 2)
    curve: 'brush',
    curveFullness: 0.17,
    friction_limit_angle: 6.25,
    peakSlipLoadGain: 0.062,
    peakSlipPressureGain: 0.35,
    combinedExponent: 2,
    longStiffnessMult: 1.2,
    speedSensitivity: 0.002726,
    // Unused by a brush tyre (the magic-formula family's stiffness law)
    pKy2: 3.65,
    slip_ratio_limit: peakSlipRatio(6.25, 1.2),
    new_combined: false,
    fx_shift_SA: 0,
    fx_scale_SA: 0,
    fy_shift_SR: 0,
    fy_scale_SR: 0,
    // [spec FALLOFF_LEVEL, FALLOFF_SPEED]
    use_slip_falloff: true,
    falloff_level: 0.88,
    falloff_slope: 3,
    // [spec RELAXATION_LENGTH]
    relaxationLengthX: 0.07524,
    relaxationLengthY: 0.07524,
    // 5 N + 0.000395 N·s²/m² per kN of load [spec ROLLING_RESISTANCE_0 / _1]
    rollingResistance: 0.005,
    rollingResistanceSpeedSq: 3.95e-7,
    // [spec ROLLING_RESISTANCE_SLIP]; no more past the peak slip, as the M6's [est]
    rollingResistanceSlipGain: 4.764,
    rollingResistanceSlipMax: 1,
    // [spec DAMP]
    verticalDamping: 500,
    // The data has no BRAKE_DX_MOD [spec]
    brakeDxMod: 0,
  },
  thermalData: {
    thermalPerformanceCurve: c.thermal,
    // The curve's full span [spec]
    optimalTempC: c.optimalTempC,
    // [spec GRAIN_GAIN / GRAIN_GAMMA, BLISTER_GAIN / BLISTER_GAMMA]; the graining wears off as the tread slides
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
    optimalPsi: IDEAL_PSI,
    // [spec PRESSURE_STATIC], set cold in the garage
    setPsi: STATIC_PSI,
    pressureSpringCurve: pressureSpring(FRONT_TYRE_RATE, FRONT_TYRE_RATE_PER_PSI),
    // [spec PRESSURE_RR_GAIN]
    pressureRollingGain: 0.4,
    pressureGripSensitivity: 1.0,
    // 0.5 % of grip per psi off the ideal [spec PRESSURE_D_GAIN]
    pressureGripLossPerPsi: 0.005,
    // Set in the garage's 25 °C [est]. The data names no blankets: mid-window, at most a blanket's 80 °C, after a
    // formation lap or where the realism level warms them anyway, as the AMG's and the other ports' with none in their
    // data (the 911 RSR's, the Vantage's) [est]. Without it the tyres left the pits at 25 °C at every level, 47-62 °C
    // through the first three laps on the 90-100 °C soft
    coldRefC: 25,
    blanketC: Math.min(TYRE_BLANKET_MAX_C, 0.5 * (c.optimalTempC[0] + c.optimalTempC[1])),
  },
  camberData: {
    // [spec CAMBER_GAIN, DCAMBER_0, DCAMBER_1]; no DCAMBER_LUT
    camberGain: 0.115,
    contact_camber_c1: 1,
    contact_camber_c2: 40,
    dcamber0: 1.5,
    dcamber1: -13,
    dcamber0_x: 0,
    dcamber1_x: -6,
  },
  // The wider rear: its own reference load, load sensitivity, peak slip angle and its growth, relaxation, rolling
  // resistance, radial rate and camber gain [spec REAR]; every other value the front's
  rearOverride: {
    modelData: {
      Fz0: 3945,
      lsExpY: 0.8095,
      lsExpX: 0.8596,
      friction_limit_angle: 6.29,
      slip_ratio_limit: peakSlipRatio(6.29, 1.2),
      peakSlipLoadGain: 0.057,
      peakSlipPressureGain: 0.3,
      speedSensitivity: 0.002715,
      relaxationLengthX: 0.08243,
      relaxationLengthY: 0.08243,
      rollingResistanceSpeedSq: 3.9e-7,
      rollingResistanceSlipGain: 4.953,
    },
    pressureData: { pressureSpringCurve: pressureSpring(REAR_TYRE_RATE, REAR_TYRE_RATE_PER_PSI) },
    camberData: { camberGain: 0.152 },
  },
});

/**
 * The "Slick Soft", the data's default [spec tyres.ini FRONT_1 / REAR_1, COMPOUND_DEFAULT 1]: μ 1.575 sideways and
 * 1.55 along the tyre at FZ0 (3621 N front, 3945 rear), falling with load as LS_EXPY 0.77 / 0.81; it peaks at 6.25° of
 * slip angle (6.29° rear) and holds 88 % past it. Grip full from 90 to 100 °C, 94 % cold [spec tcurve_soft.lut]; 92 %
 * of it left at 8 on its wear table's distance [spec soft_front.lut, soft_rear.lut]
 */
const SOFT = dryCompound({
  name: 'Slick Soft',
  shortName: 'S',
  tyre_compound: 'PhysicsTyreCompound_GT3_Soft',
  wear: [
    [0, 99.5],
    [0.3, 100],
    [0.6, 100],
    [1, 99],
    [2, 96],
    [4, 94],
    [8, 92],
    [11, 92],
    [12, 88],
  ],
  dy: 1.575,
  dx: 1.55,
  thermal: [
    [0, 0.94],
    [20, 0.94],
    [60, 0.94],
    [70, 0.96],
    [80, 0.98],
    [90, 1],
    [100, 1],
    [140, 0.95],
    [160, 0.94],
    [200, 0.8],
  ],
  optimalTempC: [90, 100],
});

/**
 * The "Slick Medium" [spec FRONT_2 / REAR_2]: 0.6 % less grip than the soft (μ 1.565 / 1.54 at FZ0), full from 85 to
 * 100 °C [spec tcurve_medium.lut], 97 % left at 8 on its wear table [spec medium_front.lut]. Its rear wheels are 6 %
 * heavier to spin (ANGULAR_INERTIA 1.9), which this model keeps per car, at the soft's 1.8
 */
const MEDIUM = dryCompound({
  name: 'Slick Medium',
  shortName: 'M',
  tyre_compound: 'PhysicsTyreCompound_GT3_Medium',
  wear: [
    [0, 99.5],
    [0.2, 100],
    [0.3, 100],
    [0.5, 99.5],
    [2, 99],
    [4, 98],
    [8, 97],
    [11, 97],
    [12, 90],
  ],
  dy: 1.565,
  dx: 1.54,
  thermal: [
    [0, 0.94],
    [20, 0.94],
    [60, 0.94],
    [70, 0.96],
    [80, 0.98],
    [85, 1],
    [100, 1],
    [140, 0.95],
    [160, 0.94],
    [200, 0.8],
  ],
  optimalTempC: [85, 100],
});

/**
 * The "Slick Hard" [spec FRONT_3 / REAR_3]: 1.3 % less grip than the soft (μ 1.555 / 1.53 at FZ0), full from 80 to
 * 95 °C [spec tcurve_hard.lut], 97 % left at 10 on its wear table and 88 % at 15 [spec hard_front.lut]
 */
const HARD = dryCompound({
  name: 'Slick Hard',
  shortName: 'H',
  tyre_compound: 'PhysicsTyreCompound_GT3_Hard',
  wear: [
    [0, 99],
    [0.2, 100],
    [0.3, 100],
    [0.5, 100],
    [1, 100],
    [2.5, 100],
    [4, 99],
    [10, 97],
    [13, 96],
    [15, 88],
  ],
  dy: 1.555,
  dx: 1.53,
  thermal: [
    [0, 0.94],
    [20, 0.94],
    [60, 0.94],
    [70, 0.98],
    [80, 1],
    [90, 1],
    [95, 1],
    [140, 0.95],
    [160, 0.94],
    [200, 0.8],
  ],
  optimalTempC: [80, 95],
});

/** Three of the data's five dry tyres, and rain tyres on the medium's carcass [est]: the mod has none */
const TYRES = {
  PhysicsTyreCompound_GT3_Soft: SOFT,
  PhysicsTyreCompound_GT3_Medium: MEDIUM,
  PhysicsTyreCompound_GT3_Hard: HARD,
  PhysicsTyreCompound_GT3_Intermediate: deriveRainCompound(MEDIUM, 'intermediate', 'PhysicsTyreCompound_GT3_Intermediate', 'Intermediate'),
  PhysicsTyreCompound_GT3_Wet: deriveRainCompound(MEDIUM, 'wet', 'PhysicsTyreCompound_GT3_Wet', 'Wet'),
} satisfies Partial<Record<PhysicsTyreCompound, TyresCompoundData>>;

/** Inertia of a box of the car's mass (a × b m across the axis) [spec car.ini INERTIA 2.04 × 1.35 × 4.73 m, derived] */
const box = (a: number, b: number) => (MASS / 12) * (a * a + b * b);

/** The car as the mod's data has it, before its balance of performance (see `NISSAN_GTR_GT1_CONFIG`) */
export const NISSAN_GTR_GT1_DATA_CONFIG = {
  screenName: 'Nissan GT-R NISMO GT1',
  chassis: {
    // With driver, no fuel [spec TOTALMASS]
    totalMassKg: MASS,
    // [spec CG_LOCATION]
    frontWeightFraction: FRONT_WEIGHT,
    // [spec WHEELBASE, TRACK]
    wheelbase: WHEELBASE,
    trackWidthFront: 1.67,
    trackWidthRear: 1.71,
    cgHeight: CG_HEIGHT,
    // [spec INERTIA]
    inertia: { pitch: box(1.35, 4.73), roll: box(2.04, 1.35), yaw: box(2.04, 4.73) },
    // [spec HUB_MASS]
    unsprungMassFront: FRONT_HUB_KG,
    unsprungMassRear: REAR_HUB_KG,
    // The tank sits 0.85 m behind the CG and 0.15 m below it [spec FUELTANK POSITION]
    fuelTank: { y: -0.15, z: -0.85 },
    // [spec tyres.ini ANGULAR_INERTIA, the soft's]
    wheelInertiaFront: 1.6,
    wheelInertiaRear: 1.8,
    // 320° of rim lock each way on a 22.5:1 rack [spec STEER_LOCK, STEER_RATIO]
    maxRoadWheelDeg: 320 / 22.5,
    // Motorsport hydraulic rack, tie-rod and upright flex under lateral load, as the M6's [est]
    steerComplianceDegPerKN: 0.22,
    // The kingpin (WBTYRE_BOTTOM → WBTYRE_TOP) leans back 7.6° and meets the ground 47 mm ahead of the contact patch
    // [derived]
    ffbMechanicalTrailM: 0.047,
    // Speed-sensitive power steering on the 22.5:1 rack, as the GT3s' [est]
    powerSteering: { steeringRatio: 22.5, deadbandNm: 2, rampNm: 15, maxRatio: 1.4, speedFadeMs: [20 / 3.6, 80 / 3.6] },
    // Full force at 600 Nm of rack torque, the GT3s': a RISE lap's p98 reads 0.61, with the class's other cars
    // (0.57-0.62, the M6 0.62), a 150 km/h corner 0.81 and parked at 30 % lock 0.54, unclipped (verify-fleet-parity) [est]
    ffbReferenceNm: 600,
    // The body's plan at barrier height, measured from nissan-gtr-gt1.glb (`scripts/cars/measure-car-plans.ts`): 4.38 m
    // long, from 2.08 m ahead of the CG to 2.30 m behind
    bodyPlan: [[0.0, 2.18], [0.39, 2.17], [0.91, 1.84], [0.96, 0.96], [0.95, -1.68], [0.8, -2.02], [0.5, -2.14], [0.0, -2.2]],
    // Torsional stiffness between the axle structures: a GT1's steel-framed body on a welded cage, as the M6's [est]
    chassisTorsion: { torsionalStiffnessNmPerDeg: 32_000, torsionalDampingNmsPerDeg: 270, frontRollInertiaShare: 0.48 },
  },
  engine: ENGINE,
  ers: ERS,
  performanceModes: { PSH: mode('PSH'), RAC: mode('RAC'), BAL: mode('BAL'), LIC: mode('LIC'), CHR: mode('CHR') },
  gearbox: GEARBOX,
  // 1000 Nm clutch; the auto clutch bites at 2300 rpm and closes by 3200 [spec CLUTCH, AUTOCLUTCH]
  clutch: { maxTorqueNm: 1000, biteRpm: 2300, lockRpm: 3200, antiStall: true },
  // Locking torque = preload + POWER / COAST × input torque [spec DIFFERENTIAL]
  differential: {
    type: 'LSD_Ramp',
    settings: { power: 0.3, coast: 0.5, preload: 98, friction_faces: 1, power_ramp_deg: 45, coast_ramp_deg: 45 },
    // Solid steel transaxle halfshafts with CV joints, as the M6's [est]
    halfshaft: { stiffnessNmPerRad: 11_500, dampingNmsPerRad: 31 },
  },
  // 3650 Nm at full pedal, 65 % of it on the front [spec brakes.ini MAX_TORQUE, FRONT_SHARE], the bias adjustable in
  // 0.5 % steps in the cockpit [spec COCKPIT_ADJUSTABLE, ADJUST_STEP], no handbrake. No [TEMPS_*] in the data: the pads
  // grip the same at every temperature. Iron discs [est]
  brakes: {
    maxTorqueNm: 3650,
    front_bias: 0.65,
    handbrakeTorqueNm: 0,
    ebbStep: 0.005,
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
 * `NISSAN_GTR_GT1_DATA_CONFIG`, which the car's suite checks against the mod's files
 */
export const NISSAN_GTR_GT1_CONFIG = withGtBop(NISSAN_GTR_GT1_DATA_CONFIG, GT_BOP['nissan-gtr-gt1']);

/** The soft's peak brake and drive slip as the tyre model reads them (`nominalPeakBrakeSlip`, `nominalPeakDriveSlip`) */
const PEAK_BRAKE_SLIP = 0.0841;
const PEAK_DRIVE_SLIP = 0.1011;
/** TC 1 is the data's loosest position, 18 % [spec traction_control.lut] */
const TC1_SHARE = tcOneShare(0.18, PEAK_DRIVE_SLIP);
const TC_LEVELS = tcLevelsForPeak(PEAK_DRIVE_SLIP, TC1_SHARE);

/**
 * Driver aids [spec electronics.ini]: TC at 17 % wheelspin cycling at 35 Hz, off under 50 km/h; no ABS (PRESENT 0), so
 * its table only feeds the assisted presets, at the data's unused 11 % and 100 Hz. The data's TC positions (6-18 %,
 * traction_control.lut) are on the one scale every car shares (tc-levels.ts), from the soft's peak drive slip
 * [derived]: TC 1 the data's loosest position; the ABS levels on the shared scale from its peak brake slip
 * (abs-levels.ts). The car is new, with no switch positions of its own to keep, so the autopilot reads the same tables.
 * The lateral and rear-slide terms are the GT3s' [est]
 */
export const NISSAN_GTR_GT1_ELECTRONICS = {
  absLevels: [...ABS_LEVEL_PEAK_SHARE].reverse().map((share) => share * PEAK_BRAKE_SLIP),
  absDefault: 0.11,
  absRateHz: 100,
  tc1PeakShare: TC1_SHARE,
  tcLevels: TC_LEVELS,
  autopilotTcLevels: TC_LEVELS,
  tcDefault: 0.17,
  tcRateHz: 35,
  tcMinSpeedKmh: 50,
  tcLateralTightening: { gain: 0.055, exponent: 1.3, floor: 0.5 },
  tcDryRearSlide: { gain: 1.0, from: 0.65 },
};
