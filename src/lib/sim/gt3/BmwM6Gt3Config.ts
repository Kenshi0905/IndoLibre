/**
 * BMW M6 GT3 (2016) vehicle data for `VehiclePhysics` (same data model as the f12026-car, see `F12026CarConfig`): a
 * 4.4 L twin-turbo V8 in the front, a six-speed sequential box at the rear and rear-wheel drive.
 *
 * The numbers come from vityaz's BMW M6 GT3 for Assetto Corsa (made with Bonny), mapped onto this model:
 *  - [spec]     taken from the mod's data (car / engine / drivetrain / suspensions / tyres / aero / brakes /
 *               electronics / setup); the file and key are named where it helps
 *  - [derived]  computed from other values in this file
 *  - [est]      an estimate where this model needs a value the mod's data doesn't have
 *
 * Two turbos and no hybrid or DRS; ABS and traction control (electronics.ini). Double wishbones at both ends, one set
 * of dry tyres, and nine aero elements: the front and rear floor, the diffuser's two halves, the front dive planes,
 * the rear wing and the body's front and rear, with two side fins that drag only as the car slides. 52.5 % of the weight sits on the front wheels.
 *
 * Not carried: the mod's script (its throttle maps, its torque wobble through a change), the engine maps (the default,
 * map 4, is full power), the progressive spring rates, and the brakes' heat model (their torque comes from the data's calipers and line
 * pressure).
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
import { tcLevelsForPeak, tcOneShare } from '../tc-levels';

/** Driveline efficiency of this model; the wheel torque curve is divided by it for crank torque */
const DRIVELINE_EFFICIENCY = 0.92;

/**
 * Two turbos [spec TURBO_0, TURBO_1], the same: each asks for MAX_BOOST 0.5 × (throttle × rpm / 2300)^0.8, held to its
 * WASTEGATE 0.5, and the torque is × (1 + the two boosts). As one turbo here: 1.0 bar × the same law. Flat out the
 * boost is full from 2300 rpm, and 93 % of it at the 2100 rpm idle; half throttle has it all from 4600 rpm. LAG_UP
 * 0.988 / LAG_DN 0.99, per step at Assetto Corsa's 333 Hz (`acLagSeconds`): a 0.25 s spool-up and a 0.30 s run-down
 * [derived]. This model spools faster with the exhaust flow, so the 0.25 s is set at 5000 rpm, the middle of the power
 * band [est]: 0.31 s at 4000, 0.18 s at 7000.
 * DISPLAY_MAX_BOOST 0.5 each, 1.0 on the gauge [spec]. The car's anti-lag holds each turbo at 0.1 (± 0.01 of noise)
 * whenever the pedal is under 20 % in gear over 500 rpm: 0.2 of the 1.0 between them, ready when the throttle opens
 * [spec script.lua antilag baseBoost, gas < 0.2, minRpmForBoost]; its noise and its hold through an up-shift are left out
 */
const TURBO: TurboData = {
  maxBoost: 1.0,
  referenceRpm: 2300,
  gamma: 0.8,
  spoolUpS: acLagSeconds(0.988),
  spoolRefRpm: 5000,
  spoolDownS: acLagSeconds(0.99),
  displayMaxBoostBar: 1.0,
  throttleInBoostLaw: true,
  antiLag: { boost: 0.2, belowPlate: 0.2, minRpm: 500 },
};

/** Wheel torque before the turbos (rpm → Nm) [spec power.lut]: 326 Nm at 4000 rpm, 652 Nm there with the boost */
const WHEEL_TORQUE: [number, number][] = [
  [0, 53],
  [500, 194.92],
  [1000, 189.91],
  [1500, 200.73],
  [2000, 240.9],
  [2500, 275.8],
  [3000, 300],
  [3500, 321.1],
  [4000, 326.1],
  [4500, 324.2],
  [5000, 318],
  [5500, 308.5],
  [6000, 286.2],
  [6500, 266.7],
  [7000, 259],
  [7500, 225],
];

/** Points added between the table's, so the curve follows the boost's power law to where it is full (rpm) [derived] */
const BOOST_RPMS = [250, 750, 1250, 1750, 2100, 2300];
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
 * Crank power (kW) at full throttle with the boost the turbos make there in steady state, as this model's curve is (the
 * lag, and at part throttle the smaller boost, act on it at run time): ≈ 413 kW (554 hp) at the 7000 rpm limiter, ≈ 380
 * kW of it at the wheels, and 709 Nm of crank torque at 4000 rpm [derived]
 */
const POWER_CURVE: LutPoints = CURVE_POINTS.map(([rpm, nm]) => [
  rpm,
  Number(((((nm * (1 + turboSteadyBoost(TURBO, rpm))) / DRIVELINE_EFFICIENCY) * rpm * Math.PI) / 30 / 1000).toFixed(3)),
]);

const ENGINE = {
  powerCurve: POWER_CURVE,
  // Linear overrun torque from nothing at idle, 100 Nm at 7000 rpm [spec COAST_REF, NON_LINEARITY 0]
  coastCurve: [
    [0, 0],
    [2100, 0],
    [7000, 100],
    [7500, 110.204],
  ] as LutPoints,
  // A linear pedal: the data has no throttle table (its script's "linear" map) [spec throttle_linear.lut]
  throttleResponseCurve: [
    [0, 0],
    [1, 1],
  ] as LutPoints,
  // Throttle and intake filling, as the AMG's [est]; the turbos' lag comes on top
  torqueResponseS: { rise: 0.03, fall: 0.02 },
  turbo: TURBO,
  // [spec MINIMUM]
  idleRpm: 2100,
  // Engine 0.130 + gearbox 0.018 [spec engine.ini / drivetrain.ini INERTIA]
  inertia: 0.148,
  // 25 Hz limiter: the cut lasts one cycle [spec LIMITER_HZ]
  limiterCutS: 1 / 25,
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
 * Six-speed sequential on a 2.625 final drive, the setup has no other ratios [spec drivetrain.ini]: ≈ 310 km/h in sixth
 * at the 7000 rpm limiter, past where power and drag stop it (≈ 285 km/h at sea level). An up-shift is 50 ms between gears with the ignition cut for 63 ms [spec CHANGE_UP_TIME,
 * AUTO_CUTOFF_TIME]
 */
const GEARBOX = {
  ratios: [2.846154, 2.235294, 1.823529, 1.526316, 1.304348, 1.142857],
  reverse: 3.818,
  finalDrive: 2.625,
  shiftTimeS: 0.063,
  // [spec CHANGE_DN_TIME]
  downshiftTimeS: 0.15,
  // As the AMG's [est]
  shiftTorqueFraction: 0.1,
  upshiftNeutralS: 0.05,
  upshiftCutS: 0.063,
  // Down: 150 ms between gears with the control unit's 60 % blip, risen in 20 ms; the clutch let out from 50 ms and
  // home at 150 [spec CHANGE_DN_TIME, DOWNSHIFT_PROFILE, AUTOBLIP (ELECTRONIC=1, LEVEL 0.6)]; the down-shift protection
  // takes a gear that lands up to 200 rpm over the limiter [spec DOWNSHIFT_PROTECTION OVERREV]
  downshift: { neutralS: 0.15, clutchReleaseS: 0.05, clutchHomeS: 0.15, blip: { level: 0.6, riseS: 0.02 }, overRevRpm: 200 },
  efficiency: DRIVELINE_EFFICIENCY,
  gears: {
    // [spec LIMITER]
    redline_rpm: 7000,
    // [spec AUTO_SHIFTER UP]
    upshift_rpm: 6900,
    // [spec AUTO_SHIFTER DOWN]
    downshift_rpm: 3800,
    // Into a braking zone the auto box clicks down while the lower gear lands under 6500 rpm, where the rev lights
    // start to flash [est]
    brake_downshift_rpm: 6500,
  },
};

const damper = (slow_bump: number, fast_bump: number, slow_rebound: number, fast_rebound: number): DamperSettingsUnits => ({
  slow_bump,
  fast_bump,
  slow_rebound,
  fast_rebound,
});

const NO_DAMPER = damper(0, 0, 0, 0);

const MASS = 1395;
const WHEELBASE = 2.9;
/** Share of the sprung weight on the front axle [spec CG_LOCATION]: the V8 sits behind the front axle */
const FRONT_WEIGHT = 0.525;
/** Hub masses [spec HUB_MASS] */
const FRONT_HUB_KG = 38;
const REAR_HUB_KG = 45;
/** Sprung load on a front / rear spring at static ride (N): the car less its hubs [derived] */
const SPRUNG_KG = MASS - 2 * FRONT_HUB_KG - 2 * REAR_HUB_KG;
const FRONT_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * FRONT_WEIGHT) / 2;
const REAR_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * (1 - FRONT_WEIGHT)) / 2;
/**
 * The tyres' radial rate at the 27 psi they run at hot (N/m): RATE at the 19 psi static pressure + PRESSURE_SPRING_GAIN
 * per psi [spec tyres.ini FRONT / REAR]
 */
const HOT_FRONT_TYRE_RATE = 292_500 + 12_667 * (27 - 19);
const HOT_REAR_TYRE_RATE = 322_500 + 12_774 * (27 - 19);
/**
 * The mod measures its stops from the suspension's design position, with the springs working on their rod lengths
 * (`mod-suspension.ts`): at static ride the fronts sit 1.3 mm into it and the rears 11.5 mm, so the stops are these far
 * from static [spec ROD_LENGTH, PACKER_RANGE, BUMPSTOP_UP / DN; derived]
 */
const FRONT_STOPS = modCornerStops({
  staticLoadN: FRONT_STATIC_LOAD_N,
  springRate: 280_000,
  rodLength: 0.01,
  packerRange: 0.055,
  bumpStopUp: 0.08,
  bumpStopDn: 0.05,
});
const REAR_STOPS = modCornerStops({
  staticLoadN: REAR_STATIC_LOAD_N,
  springRate: 250_000,
  rodLength: 0,
  packerRange: 0.055,
  bumpStopUp: 0.06,
  bumpStopDn: 0.035,
});
const mm = (m: number) => Number(m.toFixed(4));
/** No heave element: a spring that never engages */
const NO_HEAVE = { rate: 0, gap: 1, packerGap: 1, packerRate: 0 };

/**
 * Double wishbones front and rear: the mod's wheel rates, anti-roll bars, packers, bump stops and two-stage dampers
 * [spec suspensions.ini], the stops at their distance from static ride (above). The packers come first, 44 mm up at
 * both ends, then the bump stops, at BUMP_STOP_RATE too; the fronts droop 51 mm to their stop, the rears 46 mm. The
 * data's springs also stiffen 10 / 20 kN/m per metre of travel (PROGRESSIVE_SPRING_RATE); this model's are linear.
 * Hardpoints are [x inboard, y up, z forward] from the wheel centre [spec]. Camber gain and roll-centre heights are
 * what the kinematic solver gives on them at static [derived]: the front's arms lie near level, so its camber hardly
 * moves in bump and its roll centre is 19 mm up; the rear gains 42° of negative camber per metre of bump, its roll
 * centre 146 mm up.
 */
const SUSPENSIONS: SuspensionsData = {
  front: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // The data's motion ratio table (sus_motion_ratio_f.lut) [est as the AMG's coilovers]
    rockerProgressivityPerM: 0.4,
    // [spec STATIC_CAMBER]
    staticCamber: -3.5,
    camberGainKinematic: -0.1,
    // [spec SPRING_RATE]; its progression, 10 kN/m per metre of travel, makes it 0.3 % stiffer at the bump stop and is
    // left out [spec PROGRESSIVE_SPRING_RATE]
    springs: { wheel_rate: 280_000, helper_rate: 0, helper_range: 0 },
    heave: NO_HEAVE,
    // The packers, then the bump stop, both at BUMP_STOP_RATE [spec PACKER_RANGE, BUMPSTOP_UP, BUMP_STOP_RATE]
    bumpStop: { range: mm(FRONT_STOPS.packerGapM), rate: 110_000, progression: 0, hardStop: { range: mm(FRONT_STOPS.bumpStopGapM), rate: 110_000 } },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(FRONT_STOPS.droopM),
    rollCentreHeight: 0.0192,
    // [spec ARB FRONT]
    arb: 20_000,
    camberComplianceDegPerKN: 0.018,
    hardpoints: [
      [0.32148, 0.074082, 0.086242],
      [0.324755, 0.054359, -0.139897],
      [0.44279, -0.164836, 0.241178],
      [0.467245, -0.138836, -0.086994],
      [0.097157, 0.05826, -0.041454],
      [0.043259, -0.15454, -0.002842],
      [0.399616, -0.047227, 0.12],
      [0.041399, -0.055302, 0.112],
    ],
  },
  rear: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // [est as the front]
    rockerProgressivityPerM: 0.4,
    // [spec STATIC_CAMBER]
    staticCamber: -2.7,
    camberGainKinematic: -41.6,
    // [spec SPRING_RATE]; its progression, 20 kN/m per metre, 0.5 % stiffer at the bump stop: left out [spec
    // PROGRESSIVE_SPRING_RATE]
    springs: { wheel_rate: 250_000, helper_rate: 0, helper_range: 0 },
    heave: NO_HEAVE,
    // [spec PACKER_RANGE, BUMPSTOP_UP, BUMP_STOP_RATE]
    bumpStop: { range: mm(REAR_STOPS.packerGapM), rate: 100_000, progression: 0, hardStop: { range: mm(REAR_STOPS.bumpStopGapM), rate: 100_000 } },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(REAR_STOPS.droopM),
    rollCentreHeight: 0.1464,
    // [spec ARB REAR]
    arb: 15_400,
    camberComplianceDegPerKN: 0.018,
    latToeComplianceDegPerKN: 0.015,
    longToeComplianceDegPerKN: 0.015,
    hardpoints: [
      [0.312185, 0.0807, 0.123],
      [0.311585, 0.102044, -0.241352],
      [0.414685, -0.12415, 0.207],
      [0.428885, -0.156822, -0.155584],
      [0.113687, 0.118995, -0.025894],
      [0.081922, -0.147029, 0.082395],
      [0.388685, -0.084, -0.178],
      [0.077206, -0.079912, -0.133],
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
      base: damper(7851, 3875, 10_770, 4600),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.06,
      fastReboundThresholdMs: 0.12,
    },
  },
};

/** Tyre radius [spec tyres.ini RADIUS] */
const FRONT_RADIUS = 0.3375;
const REAR_RADIUS = 0.3525;
/**
 * The body's height at each axle is the tyre's loaded radius less the wheel centre's height in the body frame (BASEY
 * −0.035 / −0.045 below the CG's level, plus the static offset): 0.362 m at the front, 0.378 m at the rear, so the CG,
 * 52.5 % of the weight forward, rides 0.370 m up [spec BASEY, RADIUS; derived]. The ride-height pickups sit 0.300 m
 * (front) and 0.304 m (rear) below the CG's level [spec car.ini RIDE]: 62 / 74 mm off the ground at rest, a 12 mm rake.
 */
const FRONT_PICKUP_Y = -0.3;
const REAR_PICKUP_Y = -0.304;
const FRONT_BODY_HEIGHT = modBodyHeightM(FRONT_RADIUS, (FRONT_STATIC_LOAD_N + FRONT_HUB_KG * 9.81) / HOT_FRONT_TYRE_RATE, -0.035, FRONT_STOPS.staticOffsetM);
const REAR_BODY_HEIGHT = modBodyHeightM(REAR_RADIUS, (REAR_STATIC_LOAD_N + REAR_HUB_KG * 9.81) / HOT_REAR_TYRE_RATE, -0.045, REAR_STOPS.staticOffsetM);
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
 * The data's pitch tables read the element's ANGLE with the body at rest; this model's floor elements read the body's
 * whole pitch, rake included, so their tables move by the static rake less that angle (as the AMG's diffuser and the
 * F1 2007's floor) [derived]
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
/** The floor's and the diffuser's height below the floor plane this model reads (POSITION y −0.31) [spec, derived] */
const FLOOR_ELEMENT_DROP = Number((FLOOR_Y - -0.31).toFixed(4));
/** A ground-height table read at the element's own height, the floor plane's less the drop [derived] */
const atElement = (lut: LutPoints): LutPoints => shiftX(lut, FLOOR_ELEMENT_DROP);

/** The body's tables [spec wing_body_aoa_cl.lut, wing_body_aoa_cd.lut], at gain 1 */
const BODY_CL: LutPoints = [
  [-10, 0],
  [-2, 0.024],
  [0, 0.02],
  [5, 0.03],
  [8, 0.04],
  [10, 0.05],
];
const BODY_CD: LutPoints = [
  [-10, 1],
  [-2, 0.445],
  [0, 0.44],
  [2, 0.445],
  [5, 0.475],
  [8, 0.51],
  [10, 0.56],
  [12, 0.58],
  [14, 0.6],
  [16, 0.63],
  [20, 0.68],
  [24, 0.74],
  [26, 0.8],
  [30, 1],
];
/** The floor's and the dive planes' tables [spec wing_front_aoa_cl.lut, wing_front_aoa_cd.lut] */
const FLOOR_CL: LutPoints = [
  [-10, -0.05],
  [-2, 0.2927],
  [1, 0.36122],
  [2, 0.3705],
  [4, 0.39973],
  [5, 0.39551],
  [6, 0.3709],
];
const FLOOR_CD: LutPoints = [
  [-10, 0.1],
  [-2, 0],
  [0, 0],
  [2, 0.0025],
  [4, 0.004],
  [6, 0.0055],
  [8, 0.01],
  [10, 0.0125],
  [12, 0.015],
];
/** The floor's ground-height tables [spec height_front_cl.lut, height_front_cd.lut] */
const FLOOR_GH_CL: LutPoints = [
  [0, 0],
  [0.01, 0],
  [0.02, 1],
  [0.055, 1],
  [0.06, 1],
  [0.09, 0.98],
  [0.1, 0.97],
  [0.17, 0.95],
  [0.2, 0.7],
];
const GH_CD: LutPoints = [
  [0, 0.99],
  [0.01, 0.996],
  [0.052, 0.998],
  [0.065, 0.999],
  [0.0764, 1],
  [0.0884, 1.002],
  [0.09, 1.004],
];
/** The diffuser's tables [spec wing_diffuser_aoa_cl.lut, wing_diffuser_aoa_cd.lut, height_diffuser_cl.lut, _cd.lut] */
const DIFFUSER_CL: LutPoints = [
  [-10, 0],
  [-1, 0.16034],
  [0, 0.203],
  [1, 0.279],
  [2, 0.241],
  [5, 0.153],
  [8, 0.102],
  [10, 0.11],
  [12, 0],
  [14, 0],
  [16, 0],
  [20, 0],
  [24, 0],
  [26, 0],
];
const DIFFUSER_CD: LutPoints = [
  [-10, 0],
  [30, 0],
];
const DIFFUSER_GH_CL: LutPoints = [
  [0, 0],
  [0.03, 0.5],
  [0.04, 1],
  [0.055, 1],
  [0.0664, 1],
  [0.07, 1],
  [0.0754, 1],
  [0.08, 0.99],
  [0.085, 0.95],
  [0.095, 0.8],
  [0.11, 0.3],
  [0.135, 0.2],
  [0.155, 0],
];
/** The rear wing's tables against its setup angle, 0–10 [spec wing_rear_aoa_cl.lut, wing_rear_aoa_cd.lut] */
const REAR_WING_CL: LutPoints = [
  [0, 0.4],
  [2, 0.45],
  [4, 0.5],
  [6, 0.56],
  [8, 0.565],
  [10, 0.57],
];
const REAR_WING_CD: LutPoints = [
  [0, 0.09],
  [10, 0.15],
];

/**
 * An element that reads the body's pitch (this model's floor element): the body's two, the floor's two and the
 * diffuser's halves. Each reads the ride height nearest it: the front floor the front axle's (it sits 0.72 m ahead of
 * it, so it drops a little more than this under braking [est]), the rear floor, at the CG, the mean, the diffuser, 0.18
 * m behind the rear axle, the rear's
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
  lutGH_CL_mult: o.ghCl ? atElement(o.ghCl) : ONE,
  lutGH_CD_mult: o.ghCd ? atElement(o.ghCd) : ONE,
  lutYaw_CL_mult: yawTable(o.yawGain),
  dragY: o.y,
});

/** A table that is 0 whatever its input [spec CL_GAIN 0] */
const ZERO: LutPoints = [
  [-10, 0],
  [10, 0],
];

/**
 * A side fin [spec FIN_0 / FIN_1]: 1.2 × 1 m, no side force (CL_GAIN 0), only drag as the car slides, CD 0 straight
 * on to 0.5 side on [spec wing_side.lut, CD_GAIN 1]: as this model's element, a drag that the body's yaw sets
 */
const sideFin = (z: number): WingData => ({
  name: 'VENTURI_FLOOR',
  area: 1.2,
  positionZ: z,
  angleDeg: 0,
  heightRef: 'mean',
  lutAOA_CL: ZERO,
  lutAOA_CD: ONE,
  lutGH_CL_mult: ONE,
  lutGH_CD_mult: ONE,
  lutYaw_CL_mult: ONE,
  lutYaw_CD_mult: [
    [0, 0],
    [90, 0.5],
  ],
  dragY: 0.13,
});

/** A front dive plane [spec WING_4 / WING_5]: 0.5 × 0.2 m at 6°, the floor's tables, no ground-height tables */
const divePlane = (): WingData => ({
  name: 'FRONT_WING',
  area: 0.1,
  positionZ: 2.1,
  angleDeg: 6,
  heightRef: 'front',
  lutAOA_CL: FLOOR_CL,
  lutAOA_CD: FLOOR_CD,
  lutGH_CL_mult: ONE,
  lutGH_CD_mult: ONE,
  lutYaw_CL_mult: yawTable(-0.1),
  dragY: -0.053,
});

/**
 * Nine elements and two fins [spec aero.ini]. At rest (pickups 62 / 74 mm up, the rear wing on 7 of 10) CL·A ≈ 3.17
 * m², 43 % of it on the front axle, for CD·A ≈ 1.26 m²:
 *  - the rear floor, at the CG: CL·A 0.99, no drag to speak of;
 *  - the rear wing 1.7 m behind (0.18 m behind the rear axle): CL·A 1.27, CD·A 0.30;
 *  - the front floor 2.1 m ahead (0.72 m ahead of the front axle): CL·A 0.61; it stalls when its leading edge comes to
 *    within 20 mm of the road;
 *  - the diffuser's halves, beside the rear wing: CL·A 0.15 between them;
 *  - the dive planes at the front corners: CL·A 0.07 between them;
 *  - the body, front and rear: CD·A 0.96 between them (most of the drag) and CL·A 0.08;
 *  - the side fins: no drag straight on, 0.05 m² each at 5° of slide.
 * The setup moves only the rear wing, in whole steps of its table (0–10) [spec setup.ini WING_3]. The body's drag acts
 * 0.18 m above the CG, the floor's 0.31 m below it, the wing's 0.7 m above [spec POSITION].
 */
const AERO: AeroData = {
  front_lift: 0,
  rear_lift: 0,
  drag: 0,
  // What drag the elements don't carry (the cooling openings) acts with the body's [spec WING_0 POSITION]
  dragCentreY: 0.18,
  wings: [
    // [spec WING_0 BODY R: 1.3 × 1.8 m at 0°, CL_GAIN 1, CD_GAIN 0.5, YAW_CL_GAIN 0]
    pitchElement({ chordSpan: [1.3, 1.8], y: 0.18, z: -0.1, angleDeg: 0, heightRef: 'mean', cl: BODY_CL, cd: BODY_CD, clGain: 1, cdGain: 0.5, yawGain: 0 }),
    // [spec WING_1 FLOOR F: 1 × 1.8 m at 0.01°, CL_GAIN 1, CD_GAIN 1, YAW_CL_GAIN −0.1]
    pitchElement({ chordSpan: [1, 1.8], y: -0.31, z: 2.1, angleDeg: 0.01, heightRef: 'front', cl: FLOOR_CL, cd: FLOOR_CD, clGain: 1, cdGain: 1, ghCl: FLOOR_GH_CL, ghCd: GH_CD, yawGain: -0.1 }),
    // [spec WING_2 FLOOR R: 1.8 × 1.8 m at 0.01°, CL_GAIN 0.9, CD_GAIN 1, YAW_CL_GAIN −0.1]
    pitchElement({ chordSpan: [1.8, 1.8], y: -0.31, z: 0, angleDeg: 0.01, heightRef: 'mean', cl: FLOOR_CL, cd: FLOOR_CD, clGain: 0.9, cdGain: 1, ghCl: FLOOR_GH_CL, ghCd: GH_CD, yawGain: -0.1 }),
    // [spec WING_3 REAR: 1.5 × 1.5 m at 7 of 10, CL_GAIN 1, CD_GAIN 1, YAW_CL_GAIN −0.1]; no ground-height tables
    {
      name: 'REAR_WING',
      area: 2.25,
      positionZ: -1.7,
      angleDeg: 7,
      heightRef: 'rear',
      lutAOA_CL: REAR_WING_CL,
      lutAOA_CD: REAR_WING_CD,
      lutGH_CL_mult: ONE,
      lutGH_CD_mult: ONE,
      lutYaw_CL_mult: yawTable(-0.1),
      dragY: 0.7,
    },
    // [spec WING_4, WING_5 FRONT L / R]
    divePlane(),
    divePlane(),
    // [spec WING_6, WING_7 DIFFUSER: 0.7 × 0.5 m at 3°, CL_GAIN 1, CD_GAIN 1, YAW_CL_GAIN −0.05]
    ...[0, 1].map(() =>
      pitchElement({ chordSpan: [0.7, 0.5], y: -0.31, z: -1.7, angleDeg: 3, heightRef: 'rear', cl: DIFFUSER_CL, cd: DIFFUSER_CD, clGain: 1, cdGain: 1, ghCl: DIFFUSER_GH_CL, ghCd: GH_CD, yawGain: -0.05 })
    ),
    // [spec WING_8 BODY F: 1 × 1 m at 4°, CL_GAIN 1.2, CD_GAIN 0.95, YAW_CL_GAIN 0]
    pitchElement({ chordSpan: [1, 1], y: 0.18, z: 1.8, angleDeg: 4, heightRef: 'mean', cl: BODY_CL, cd: BODY_CD, clGain: 1.2, cdGain: 0.95, yawGain: 0 }),
    // [spec FIN_0 SIDE F, FIN_1 SIDE R]
    sideFin(0.3),
    sideFin(-0.9),
  ],
  wakeSensitivity: { damageDragMult: 0.18, frontLiftWakeMult: 1, diffuserDraftLiftMult: 1 },
  // A closed body, as the AMG: a tow takes ≈ 25 % off its drag a car length behind another GT3, ≈ 14 % 30 m back
  // (aero-wake.ts `TOW_DRAG_CUT`)
  towDragMult: 1.15,
  front_target_height: FRONT_TARGET_HEIGHT,
  rear_target_height: REAR_TARGET_HEIGHT,
  floorOffsetY: FLOOR_Y,
  // The body's ground collider: its underside 0.27 m below the CG, from 1.95 m ahead of it to 1.55 m behind [spec
  // colliders.ini COLLIDER_0 CENTRE, SIZE]
  plank: { y: -0.27, frontZ: 1.95, rearZ: -1.55 },
  drsTransitionS: 0.25,
  drsCloseThrottle: 0.5,
  airDensity: 1.225,
};

/**
 * 0.30 m wide at the front, 0.31 m at the rear, R 0.3375 / 0.3525 m on a 0.2413 m rim radius [spec tyres.ini WIDTH,
 * RADIUS, RIM_RADIUS]; the radius grows 0.02 mm per rad/s of spin, ≈ 4 mm at 250 km/h [spec RADIUS_ANGULAR_K]
 */
const geometry = (width: number, radius: number): TyreGeometry => ({
  width,
  radius,
  rimRadius: 0.2413,
  verticalRateScale: 1,
  radiusGrowthPerRadS: 2e-5,
});

/** Slip ratio at the peak of the drive force: tan(FRICTION_LIMIT_ANGLE) / CX_MULT of theoretical slip [derived] */
const peakSlipRatio = (frictionLimitDeg: number, cxMult: number) => {
  const theoretical = Math.tan((frictionLimitDeg * Math.PI) / 180) / cxMult;
  return Number((theoretical / (1 - theoretical)).toFixed(4));
};

/** Radial stiffness against inflation (psi gauge → N/m): RATE at the static pressure + PRESSURE_SPRING_GAIN per psi [spec] */
const pressureSpring = (rate: number, perPsi: number, staticPsi: number): LutPoints =>
  [15, 19, 23, 27, 31, 35, 40, 48].map((p) => [p, Math.round(rate + perPsi * (p - staticPsi))]);

/** Lateral grip against camber [spec tyre_f_camber.lut, tyre_r_camber.lut, the same]: best at 5° leaning in (× 1.052) */
const CAMBER_LUT: LutPoints = [
  [-90, 0.5],
  [-40, 0.84],
  [-20, 0.98],
  [-15, 1.0097],
  [-10, 1.0383],
  [-7.5, 1.0485],
  [-5, 1.0522],
  [-2.5, 1.0361],
  [0, 1],
  [2, 0.959],
  [4, 0.935],
  [8, 0.902],
  [90, 0.5],
];

/**
 * The dry tyre [spec tyres.ini FRONT / REAR, "Dry", the only compound]: peak μ from the load tables, ≈ 1.53 on the
 * fronts and 1.56 on the rears at the static loads, 1.29 / 1.33 under 10 kN, peaking at 6.6° (front) and 6.45° (rear)
 * of slip, the peak growing 4.1 % per FZ0 of load, and falling to 85 % past it. Heat capacities and cooling are this
 * sim's GT3 slick's (the AMG's) [est]: the data's thermal constants are for another tyre model.
 */
const DRY: TyresCompoundData = {
  name: 'Dry',
  shortName: 'H',
  tyre_compound: 'PhysicsTyreCompound_GT3_Hard',
  // Sliding under load wears in proportion [spec VIRTUALKM USE_LOAD, WEAR_CURVE tyre_f_wear.lut, the rear's the same]
  wear: {
    curve: [
      [0, 99],
      [0.3, 100],
      [0.7, 100],
      [2.5, 99.5],
      [5, 99],
      [12, 97],
      [19, 96],
      [26, 95],
      [29, 90],
      [36, 88],
    ],
    loadScaled: true,
  },
  front: geometry(0.3, FRONT_RADIUS),
  rear: geometry(0.31, REAR_RADIUS),
  modelData: {
    // The load tables at FZ0 [spec DY_CURVE, DX_CURVE, FZ0], and the power law they replace [spec LS_EXPY, LS_EXPX]
    Dy0: 1.6401,
    Dx0: 1.6057,
    lsExpY: 0.7884,
    lsExpX: 0.7984,
    Fz0: 3000,
    // [spec tyre_f_dy.lut, tyre_f_dx.lut]: peak μ against load (N)
    dyCurve: [
      [0, 1.97388],
      [2500, 1.6795],
      [5000, 1.48257],
      [7500, 1.35633],
      [10000, 1.2625],
      [12500, 1.17984],
      [15000, 1.12488],
      [17500, 1.07467],
      [20000, 1.02912],
    ],
    dxCurve: [
      [0, 1.87518],
      [2500, 1.63747],
      [5000, 1.47845],
      [7500, 1.37651],
      [10000, 1.30075],
      [12500, 1.23399],
      [15000, 1.18962],
      [17500, 1.14907],
      [20000, 1.11229],
    ],
    // A brush tyre on the mod's shape data: the peak slip angle [spec FRICTION_LIMIT_ANGLE], its growth with load and
    // with a soft tyre [spec FLEX_GAIN, PRESSURE_FLEX_GAIN], the fuller rising branch [spec XMU], the combined-slip
    // exponent [spec COMBINED_FACTOR], the longitudinal stiffness [spec CX_MULT] and the grip lost to sliding speed
    // [spec SPEED_SENSITIVITY]
    curve: 'brush',
    curveFullness: 0.17,
    friction_limit_angle: 6.62,
    peakSlipLoadGain: 0.041,
    peakSlipPressureGain: 0.55,
    combinedExponent: 2.06,
    longStiffnessMult: 1.25,
    speedSensitivity: 0.00001,
    // Unused by a brush tyre (the magic-formula family's stiffness law)
    pKy2: 3.65,
    slip_ratio_limit: peakSlipRatio(6.62, 1.25),
    new_combined: false,
    fx_shift_SA: 0,
    fx_scale_SA: 0,
    fy_shift_SR: 0,
    fy_scale_SR: 0,
    // [spec FALLOFF_LEVEL, FALLOFF_SPEED]
    use_slip_falloff: true,
    falloff_level: 0.85,
    falloff_slope: 4,
    // [spec RELAXATION_LENGTH]
    relaxationLengthX: 0.104,
    relaxationLengthY: 0.104,
    // 8 N + 0.000215 N·s²/m² per kN of load [spec ROLLING_RESISTANCE_0 / _1]
    rollingResistance: 0.008,
    rollingResistanceSpeedSq: 2.15e-7,
    // [spec ROLLING_RESISTANCE_SLIP]
    rollingResistanceSlipGain: 0.3,
    rollingResistanceSlipMax: 1,
    // [spec DAMP]
    verticalDamping: 500,
    // [spec BRAKE_DX_MOD]
    brakeDxMod: 0.045,
  },
  thermalData: {
    // Grip against tread temperature (°C) [spec tyre_f_tcurve.lut, the rear's the same]: full from 80 to 95 °C, 81 % cold
    thermalPerformanceCurve: [
      [0, 0.81],
      [20, 0.865],
      [60, 0.964],
      [70, 0.988],
      [75, 0.997],
      [80, 1],
      [85, 1],
      [90, 1],
      [95, 1],
      [110, 0.98],
      [115, 0.93],
      [150, 0.85],
      [170, 0.75],
    ],
    // The curve's full span [derived]
    optimalTempC: [80, 95],
    // The data has no graining or blistering
    tread: { grainGain: 0, grainGamma: 1, blisterGain: 0, blisterGamma: 1, wearOffWithSlip: true },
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
    optimalPsi: 27,
    // [spec PRESSURE_STATIC], set cold in the garage
    setPsi: 19,
    pressureSpringCurve: pressureSpring(292_500, 12_667, 19),
    // [spec PRESSURE_RR_GAIN]
    pressureRollingGain: 0.3,
    pressureGripSensitivity: 1.0,
    // 0.3 % of grip per psi off the ideal [spec PRESSURE_D_GAIN]
    pressureGripLossPerPsi: 0.003,
    // Set in the garage's 25 °C [est]; out of the blankets at 85 °C [spec ADDITIONAL1 BLANKETS_TEMP]
    coldRefC: 25,
    blanketC: 85,
  },
  camberData: {
    // [spec CAMBER_GAIN, DCAMBER_0, DCAMBER_1, DCAMBER_LUT]
    camberGain: 0.11,
    contact_camber_c1: 1,
    contact_camber_c2: 40,
    dcamber0: 1.65,
    dcamber1: -13,
    dcamberLut: CAMBER_LUT,
    dcamber0_x: 0,
    dcamber1_x: -6,
  },
  // The wider rear: its own load tables, peak slip angle, load sensitivity, relaxation, rolling resistance and radial
  // rate [spec REAR]
  rearOverride: {
    modelData: {
      Dy0: 1.6536,
      Dx0: 1.6182,
      lsExpY: 0.8095,
      lsExpX: 0.8195,
      dyCurve: [
        [0, 1.985],
        [2500, 1.69262],
        [5000, 1.49769],
        [7500, 1.37545],
        [10000, 1.28362],
        [12500, 1.20296],
        [15000, 1.15],
        [17500, 1.10179],
        [20000, 1.05824],
      ],
      dxCurve: [
        [0, 1.88575],
        [2500, 1.64965],
        [5000, 1.49225],
        [7500, 1.39354],
        [10000, 1.31939],
        [12500, 1.25425],
        [15000, 1.21149],
        [17500, 1.17256],
        [20000, 1.1374],
      ],
      friction_limit_angle: 6.45,
      slip_ratio_limit: peakSlipRatio(6.45, 1.25),
      relaxationLengthX: 0.105,
      relaxationLengthY: 0.105,
      rollingResistanceSpeedSq: 2.21e-7,
    },
    pressureData: { pressureSpringCurve: pressureSpring(322_500, 12_774, 19) },
  },
};

/** The dry tyre in all three dry slots, and rain tyres on its carcass [est]: the mod has none */
const TYRES = {
  PhysicsTyreCompound_GT3_Hard: DRY,
  PhysicsTyreCompound_GT3_Intermediate: deriveRainCompound(DRY, 'intermediate', 'PhysicsTyreCompound_GT3_Intermediate', 'Intermediate'),
  PhysicsTyreCompound_GT3_Wet: deriveRainCompound(DRY, 'wet', 'PhysicsTyreCompound_GT3_Wet', 'Wet'),
} satisfies Partial<Record<PhysicsTyreCompound, TyresCompoundData>>;

/** Equivalent box 2.046 × 1 × 4.944 m [spec car.ini INERTIA, derived] */
const box = (a: number, b: number) => (MASS / 12) * (a * a + b * b);

export const BMW_M6_GT3_CONFIG = {
  screenName: 'BMW M6 GT3',
  chassis: {
    // With driver, no fuel [spec TOTALMASS]
    totalMassKg: MASS,
    // [spec CG_LOCATION]
    frontWeightFraction: FRONT_WEIGHT,
    // [spec WHEELBASE, TRACK]
    wheelbase: WHEELBASE,
    trackWidthFront: 1.74,
    trackWidthRear: 1.74,
    cgHeight: CG_HEIGHT,
    inertia: { pitch: box(1, 4.944), roll: box(2.046, 1), yaw: box(2.046, 4.944) },
    // [spec HUB_MASS]
    unsprungMassFront: FRONT_HUB_KG,
    unsprungMassRear: REAR_HUB_KG,
    // The tank sits 0.85 m behind the CG and 0.15 m below it [spec FUELTANK POSITION]
    fuelTank: { y: -0.15, z: -0.85 },
    // [spec tyres.ini ANGULAR_INERTIA]
    wheelInertiaFront: 1.56,
    wheelInertiaRear: 1.71,
    // 283° of rim lock each way on a 15:1 rack [spec STEER_LOCK, STEER_RATIO]
    maxRoadWheelDeg: 283 / 15,
    // Motorsport hydraulic rack, tie-rod and upright flex under lateral load, slightly stiffer than a road-bushed GT3 [est]
    steerComplianceDegPerKN: 0.22,
    // The kingpin (WBTYRE_BOTTOM → WBTYRE_TOP) leans back 10.3° and meets the ground 29 mm ahead of the contact patch
    // [derived]
    ffbMechanicalTrailM: 0.029,
    // Electro-hydraulic speed-sensitive power steering (peer of the AMG GT3's pump on the 15:1 rack): keeps parked
    // torque inside full scale and fades out cleanly by 80 km/h so high-speed cornering keeps its unassisted weight [est]
    powerSteering: { steeringRatio: 15, deadbandNm: 2, rampNm: 15, maxRatio: 1.4, speedFadeMs: [20 / 3.6, 80 / 3.6] },
    // The body's plan at barrier height, measured from bmw-m6-gt3.glb (`scripts/cars/measure-car-plans.ts`)
    bodyPlan: [[0.00, 2.41], [0.39, 2.37], [0.88, 2.19], [1.02, 1.90], [1.02, 1.24], [1.02, -1.85], [0.69, -2.45], [0.00, -2.53]],
    // Torsional stiffness between the axle structures: a steel unibody reinforced with a full welded FIA GT3 cage [est]
    chassisTorsion: { torsionalStiffnessNmPerDeg: 32_000, torsionalDampingNmsPerDeg: 270, frontRollInertiaShare: 0.48 },
  },
  engine: ENGINE,
  ers: ERS,
  performanceModes: { PSH: mode('PSH'), RAC: mode('RAC'), BAL: mode('BAL'), LIC: mode('LIC'), CHR: mode('CHR') },
  gearbox: GEARBOX,
  // 1100 Nm clutch; the auto clutch bites at 2300 rpm and closes by 3200 [spec CLUTCH, AUTOCLUTCH]
  clutch: { maxTorqueNm: 1100, biteRpm: 2300, lockRpm: 3200, antiStall: true },
  // Locking torque = preload + POWER / COAST × input torque [spec DIFFERENTIAL]
  differential: {
    type: 'LSD_Ramp',
    settings: { power: 0.3, coast: 0.7, preload: 100, friction_faces: 1, power_ramp_deg: 45, coast_ramp_deg: 45 },
    // Solid steel GT3 transaxle halfshafts with CV joints, peer of the AMG GT3's [est]
    halfshaft: { stiffnessNmPerRad: 11_500, dampingNmsPerRad: 31 },
  },
  // The data's brakes work from the line pressure (an extension's advanced brakes, USE_ADVANCED_SYSTEM 1): 1500 psi
  // between the axles, 55 % of it to the front [spec MAX_PRESSURE_SUM, FRONT_SHARE], on six pistons a side at the front
  // (38 / 34 / 30 mm) and four at the rear (36 / 30 mm) at a 85.5 mm disc radius [spec PISTON_DIAMETER_n,
  // DISC_EFFECTIVE_RADIUS], times the pads' best μ of 1.0: 2674 Nm at the front and 1373 at the rear, 4046 Nm with 66.1 %
  // of it on the front [derived]. Its MAX_TORQUE of 4000 is the copy the game's AI brakes with. Bias adjustable in 0.3 %
  // steps of the pressure, no handbrake [spec]. The pads grip 70 % cold, 94 % at 250 °C and fully from 470 to 590 °C,
  // falling to 90 % at 780 and 40 % at 1200 [spec PERF_CURVE, front and rear the same]. Iron discs on a GT3's ducts
  // [est]; 35 °C out of the garage, as the AMG's
  brakes: {
    maxTorqueNm: 4046.38,
    front_bias: 0.6608,
    handbrakeTorqueNm: 0,
    ebbStep: 0.003,
    brakeByWire: false,
    discMaterial: 'endurance-steel',
    padMuCurve: [
      [-100, 0.6],
      [20, 0.7],
      [50, 0.72],
      [88, 0.82],
      [154, 0.88],
      [197, 0.91],
      [251, 0.94],
      [307, 0.94],
      [366, 0.98],
      [467, 1],
      [585, 1],
      [670, 0.98],
      [777, 0.9],
      [1200, 0.4],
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

/**
 * Driver aids [spec electronics.ini]: ABS at 12 % slip cycling at 240 Hz, TC at 10 % wheelspin cycling at 150 Hz, off
 * under 40 km/h. The ABS's switch positions, 8, 10, 12, 14 and 16 % [spec abs_control.lut], and the TC's, 8, 8.5, 9,
 * 9.5, 10, 12, 14, 16, 18 and 20 % [spec traction_control.lut], are all on these tables; the positions between and past
 * them step 1 % [est]. The data's ABS also eases its target with lateral and longitudinal g (ABS_TARGET_CONTROLLER_*):
 * not carried. The lateral and rear-slide terms are the AMG's [est]
 */
export const BMW_M6_GT3_ELECTRONICS = {
  absLevels: [0.07, 0.08, 0.09, 0.1, 0.11, 0.12, 0.13, 0.14, 0.15, 0.16, 0.17, 0.18],
  absDefault: 0.12,
  absRateHz: 240,
  // The driver's levels on the one TC scale every car shares (tc-levels.ts), on the soft tyre's 9.9 % peak drive
  // slip, TC 1 the data's loosest position, 20 % (2 × the peak). The switch positions below are the autopilot's, which
  // the AI races on as before
  tc1PeakShare: tcOneShare(0.2, 0.0994),
  tcLevels: tcLevelsForPeak(0.0994, tcOneShare(0.2, 0.0994)),
  autopilotTcLevels: [0.06, 0.07, 0.08, 0.085, 0.09, 0.095, 0.1, 0.12, 0.14, 0.16, 0.18, 0.2],
  tcDefault: 0.1,
  tcRateHz: 150,
  tcMinSpeedKmh: 40,
  tcLateralTightening: { gain: 0.055, exponent: 1.3, floor: 0.5 },
  tcDryRearSlide: { gain: 1.0, from: 0.65 },
};
