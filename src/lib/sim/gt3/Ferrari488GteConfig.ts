/**
 * Ferrari 488 GTE Evo (2018) vehicle data for `VehiclePhysics` (same data model as the f12026-car, see
 * `F12026CarConfig`): a 3.9 L twin-turbo V8 behind the driver, a six-speed sequential box and rear-wheel drive.
 *
 * The numbers come from Yezhrod's Ferrari 488 GTE Evo for Assetto Corsa (data by Kallig), mapped onto this model:
 *  - [spec]     taken from the mod's data (car / engine / drivetrain / suspensions / tyres / aero / brakes /
 *               electronics / setup); the file and key are named where it helps
 *  - [derived]  computed from other values in this file
 *  - [est]      an estimate where this model needs a value the mod's data doesn't have
 *
 * Two turbos and no hybrid or DRS; traction control and no ABS (electronics.ini). Double wishbones at both ends, one
 * dry slick, and seven aero elements: the body's drag, a front element, the rear wing, the splitter's two halves and
 * the diffuser's, with two side fins that drag only as the car slides. 46.3 % of the sprung weight sits on the front
 * wheels.
 *
 * Not carried: the tyres' heat model (this sim's GT3 slick's, below), the rear brakes' own pad curve (the front's is
 * used), and the damage zones of the aero elements.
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
import { GT_BOP, withGtBop } from './gt-bop';

/** Driveline efficiency of this model; the wheel torque curve is divided by it for crank torque */
const DRIVELINE_EFFICIENCY = 0.92;

/**
 * Two turbos [spec TURBO_0, TURBO_1], the same: each asks for MAX_BOOST 1.0 × (throttle × rpm / 3500)², held to its
 * WASTEGATE 0.5 (its boost controller, ctrl_turbo0/1.ini, asks for the same 0.5 at every rpm), and the torque is × (1 +
 * the two boosts). As one turbo here: 1.0 bar × (throttle × rpm / 2475)², the same law, 3500 / √2 its reference
 * [derived]. Flat out the boost is full from 2475 rpm and 86 % of it at the 2300 rpm idle. LAG_UP 0.987 / LAG_DN 0.9993,
 * per step at Assetto Corsa's 333 Hz (`acLagSeconds`): a 0.23 s spool-up and a 4.3 s run-down, so the boost outlasts a
 * lift [derived]. This model spools faster with the exhaust flow, so the 0.23 s is set at 5000 rpm, the middle of the
 * power band [est]. DISPLAY_MAX_BOOST 0.5 each, 1.0 on the gauge [spec]
 */
const TURBO: TurboData = {
  maxBoost: 1.0,
  referenceRpm: Number((3500 / Math.SQRT2).toFixed(2)),
  gamma: 2,
  spoolUpS: acLagSeconds(0.987),
  spoolRefRpm: 5000,
  spoolDownS: acLagSeconds(0.9993),
  displayMaxBoostBar: 1.0,
  throttleInBoostLaw: true,
};

/** Wheel torque before the turbos (rpm → Nm) [spec power.lut]: 350 Nm at 4500 rpm, 700 Nm there with the boost */
const WHEEL_TORQUE: [number, number][] = [
  [0, 98],
  [250, 98],
  [500, 144],
  [750, 183],
  [1000, 197],
  [1250, 211],
  [1500, 226],
  [1750, 233],
  [2000, 232],
  [2250, 237],
  [2500, 249],
  [2750, 277],
  [3000, 308],
  [3250, 333],
  [3500, 346],
  [3750, 346],
  [4000, 346],
  [4250, 348],
  [4500, 350],
  [4750, 346],
  [5000, 343],
  [5250, 332],
  [5500, 319],
  [5750, 310],
  [6000, 299],
  [6250, 288],
  [6500, 278],
  [6750, 266],
  [7000, 247],
  [7250, 201],
  [7500, 150],
  [7750, 100],
  [8000, 0],
];

/** Points added between the table's, so the curve follows the boost's power law to where it is full (rpm) [derived] */
const BOOST_RPMS = [2125, 2300, 2375, 2475];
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
 * lag, and at part throttle the smaller boost, act on it at run time): ≈ 411 kW (551 hp) at 6500 rpm, ≈ 378 kW of it
 * at the wheels, and 761 Nm of crank torque at 4500 rpm [derived]
 */
const POWER_CURVE: LutPoints = CURVE_POINTS.map(([rpm, nm]) => [
  rpm,
  Number(((((nm * (1 + turboSteadyBoost(TURBO, rpm))) / DRIVELINE_EFFICIENCY) * rpm * Math.PI) / 30 / 1000).toFixed(3)),
]);

const ENGINE = {
  powerCurve: POWER_CURVE,
  // Linear overrun torque from nothing at idle, 175 Nm at 7000 rpm [spec COAST_REF, NON_LINEARITY 0]
  coastCurve: [
    [0, 0],
    [2300, 0],
    [7000, 175],
    [7500, 193.617],
  ] as LutPoints,
  // A linear pedal [spec throttle.lut]
  throttleResponseCurve: [
    [0, 0],
    [1, 1],
  ] as LutPoints,
  // Throttle and intake filling, as the GT3s' [est]; the turbos' lag comes on top
  torqueResponseS: { rise: 0.03, fall: 0.02 },
  turbo: TURBO,
  // [spec MINIMUM]
  idleRpm: 2300,
  // Engine 0.170 + gearbox 0.018 [spec engine.ini / drivetrain.ini INERTIA]
  inertia: 0.188,
  // 23 Hz limiter: the cut lasts one cycle [spec LIMITER_HZ]
  limiterCutS: 1 / 23,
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
 * Six-speed sequential on a 3.1818 final drive (11:35), longer than the data's 3.4285 (14:48; its setup's others run
 * 2.8125 to 3.9166) [spec drivetrain.ini, final.rto], which ran out of revs at 269 km/h on the loaded tyre, short of
 * what the car does on a banking or a long straight: 290 km/h in sixth at the 6810 rpm limiter, which it just reaches
 * in still air on its power and drag (they would stop it at 290.3 km/h; 305 km/h in a full tow) [design, measured in
 * scripts/verify/verify-ferrari-488-gte.ts]. An up-shift is 50 ms between
 * gears with the ignition cut for 60 ms [spec CHANGE_UP_TIME, AUTO_CUTOFF_TIME]; no clutch on the way up (UPSHIFT_PROFILE
 * NONE)
 */
const GEARBOX = {
  ratios: [2.5, 1.875, 1.5, 1.258, 1.098, 0.964],
  reverse: 3.0,
  finalDrive: 3.1818,
  shiftTimeS: 0.06,
  // [spec CHANGE_DN_TIME]
  downshiftTimeS: 0.07,
  // As the GT3s' [est]
  shiftTorqueFraction: 0.1,
  upshiftNeutralS: 0.05,
  upshiftCutS: 0.06,
  // Down: 70 ms between gears with the control unit's 50 % blip, risen in 10 ms; the clutch let out from 150 ms and home
  // at 220 [spec CHANGE_DN_TIME, DOWNSHIFT_PROFILE, AUTOBLIP (ELECTRONIC=1, LEVEL 0.5)]; the down-shift protection takes a
  // gear that lands up to 2300 rpm over the limiter [spec DOWNSHIFT_PROTECTION OVERREV]
  downshift: { neutralS: 0.07, clutchReleaseS: 0.15, clutchHomeS: 0.22, blip: { level: 0.5, riseS: 0.01 }, overRevRpm: 2300 },
  efficiency: DRIVELINE_EFFICIENCY,
  gears: {
    // [spec LIMITER]
    redline_rpm: 6810,
    // [spec AUTO_SHIFTER UP]
    upshift_rpm: 6500,
    // [spec AUTO_SHIFTER DOWN, ai.ini DOWN]
    downshift_rpm: 4600,
    // Into a braking zone the auto box clicks down while the lower gear lands under 6300 rpm, 500 under the limiter as
    // the M6's and the MX-5's [est]
    brake_downshift_rpm: 6300,
  },
};

const damper = (slow_bump: number, fast_bump: number, slow_rebound: number, fast_rebound: number): DamperSettingsUnits => ({
  slow_bump,
  fast_bump,
  slow_rebound,
  fast_rebound,
});

const NO_DAMPER = damper(0, 0, 0, 0);

const MASS = 1315;
const WHEELBASE = 2.7;
/** Share of the sprung weight on the front axle [spec CG_LOCATION]: the V8 sits behind the driver */
const FRONT_WEIGHT = 0.463;
/** Hub masses [spec HUB_MASS] */
const FRONT_HUB_KG = 36.05;
const REAR_HUB_KG = 45;
/** Sprung load on a front / rear spring at static ride (N): the car less its hubs [derived] */
const SPRUNG_KG = MASS - 2 * FRONT_HUB_KG - 2 * REAR_HUB_KG;
const FRONT_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * FRONT_WEIGHT) / 2;
const REAR_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * (1 - FRONT_WEIGHT)) / 2;
/**
 * The tyres' radial rate at the 26 psi they run at hot (N/m): RATE at the 21 psi static pressure + PRESSURE_SPRING_GAIN
 * per psi [spec tyres.ini FRONT / REAR]
 */
const HOT_FRONT_TYRE_RATE = 272_675 + 12_667 * (26 - 21);
const HOT_REAR_TYRE_RATE = 274_378 + 12_774 * (26 - 21);
/**
 * The mod measures its stops from the suspension's design position, with the springs working on their rod lengths
 * (`mod-suspension.ts`): at static ride the fronts sit 21.2 mm into it and the rears 45.3 mm, so the stops are these far
 * from static [spec ROD_LENGTH, PACKER_RANGE, BUMPSTOP_UP / DN; derived]
 */
const FRONT_STOPS = modCornerStops({
  staticLoadN: FRONT_STATIC_LOAD_N,
  springRate: 100_000,
  rodLength: 0.005,
  packerRange: 0.055,
  bumpStopUp: 0.075,
  bumpStopDn: 0.05,
});
const REAR_STOPS = modCornerStops({
  staticLoadN: REAR_STATIC_LOAD_N,
  springRate: 120_000,
  rodLength: -0.02,
  packerRange: 0.075,
  bumpStopUp: 0.07,
  bumpStopDn: 0.07,
});
const mm = (m: number) => Number(m.toFixed(4));
/** No heave element: a spring that never engages */
const NO_HEAVE = { rate: 0, gap: 1, packerGap: 1, packerRate: 0 };

/**
 * Double wishbones front and rear: the mod's wheel rates, anti-roll bars, packers, bump stops and two-stage dampers
 * [spec suspensions.ini], the stops at their distance from static ride (above). At the front the packers come first,
 * 29 mm up, then the bump stop 25 mm further; at the rear the bump stop first, 25 mm up, then the packers 25 mm further,
 * all at BUMP_STOP_RATE; the fronts droop 71 mm to their stop, the rears 115 mm. Hardpoints are [x inboard, y up, z
 * forward] from the wheel centre [spec]. Camber gain and roll-centre heights are what the kinematic solver gives on them
 * at static [derived]: the front gains 15.1° of negative camber per metre of bump, its roll centre 80 mm up; the rear
 * 7.5° per metre, its roll centre 70 mm up.
 */
const SUSPENSIONS: SuspensionsData = {
  front: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // A coilover on the wishbones: the data's springs are wheel rates with no motion-ratio table [est]
    rockerProgressivityPerM: 0,
    // [spec STATIC_CAMBER]
    staticCamber: -3.2,
    camberGainKinematic: -15.1,
    // [spec SPRING_RATE, PROGRESSIVE_SPRING_RATE 0]
    springs: { wheel_rate: 100_000, helper_rate: 0, helper_range: 0 },
    heave: NO_HEAVE,
    // The packers, then the bump stop, both at BUMP_STOP_RATE [spec PACKER_RANGE, BUMPSTOP_UP, BUMP_STOP_RATE]
    bumpStop: { range: mm(FRONT_STOPS.packerGapM), rate: 130_000, progression: 0, hardStop: { range: mm(FRONT_STOPS.bumpStopGapM), rate: 130_000 } },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(FRONT_STOPS.droopM),
    rollCentreHeight: 0.0801,
    // [spec ARB FRONT]
    arb: 74_000,
    camberComplianceDegPerKN: 0.018,
    hardpoints: [
      [0.4374, 0.1487, 0.0533],
      [0.3914, 0.1109, -0.2175],
      [0.5694, -0.1303, 0.1444],
      [0.5323, -0.1095, -0.2163],
      [0.1693, 0.145, -0.0336],
      [0.103, -0.1432, 0.0119],
      [0.535, -0.0317, 0.119],
      [0.0982, -0.04, 0.1298],
    ],
  },
  rear: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // [est as the front]
    rockerProgressivityPerM: 0,
    // [spec STATIC_CAMBER]
    staticCamber: -2.5,
    camberGainKinematic: -7.5,
    // [spec SPRING_RATE, PROGRESSIVE_SPRING_RATE 0]
    springs: { wheel_rate: 120_000, helper_rate: 0, helper_range: 0 },
    heave: NO_HEAVE,
    // The bump stop, then the packers, both at BUMP_STOP_RATE [spec BUMPSTOP_UP, PACKER_RANGE, BUMP_STOP_RATE]
    bumpStop: { range: mm(REAR_STOPS.bumpStopGapM), rate: 110_000, progression: 0, hardStop: { range: mm(REAR_STOPS.packerGapM), rate: 110_000 } },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(REAR_STOPS.droopM),
    rollCentreHeight: 0.07,
    // [spec ARB REAR]
    arb: 16_000,
    camberComplianceDegPerKN: 0.018,
    latToeComplianceDegPerKN: 0.015,
    longToeComplianceDegPerKN: 0.015,
    hardpoints: [
      [0.5108, 0.1255, 0.1259],
      [0.4916, 0.1375, -0.1954],
      [0.6333, -0.0829, 0.2425],
      [0.6995, -0.1116, -0.1301],
      [0.1222, 0.1272, -0.1598],
      [0.0946, -0.1441, -0.103],
      [0.5108, 0.1255, 0.1259],
      [0.1536, 0.121, 0.1039],
    ],
  },
  dampers_controller: {
    front: {
      // [spec DAMP_BUMP, DAMP_FAST_BUMP, DAMP_REBOUND, DAMP_FAST_REBOUND, DAMP_FAST_*THRESHOLD]
      base: damper(20_200, 6200, 18_475, 9199),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.03,
      fastReboundThresholdMs: 0.08,
    },
    rear: {
      base: damper(17_187, 6150, 18_770, 7000),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.03,
      fastReboundThresholdMs: 0.08,
    },
  },
};

/** Tyre radius [spec tyres.ini RADIUS] */
const FRONT_RADIUS = 0.34;
const REAR_RADIUS = 0.355;
/**
 * The body's height at each axle is the tyre's loaded radius less the wheel centre's height in the body frame (BASEY
 * −0.070 / −0.083 below the CG's level, plus the static offset): 0.380 m at the front, 0.382 m at the rear, so the CG,
 * 46.3 % of the weight forward, rides 0.381 m up [spec BASEY, RADIUS; derived]. The ride-height pickups sit 0.320 m
 * (front) and 0.325 m (rear) below the CG's level [spec car.ini RIDE]: 60 / 57 mm off the ground at rest, the nose 3 mm
 * up.
 */
const FRONT_PICKUP_Y = -0.32;
const REAR_PICKUP_Y = -0.325;
const FRONT_BODY_HEIGHT = modBodyHeightM(FRONT_RADIUS, (FRONT_STATIC_LOAD_N + FRONT_HUB_KG * 9.81) / HOT_FRONT_TYRE_RATE, -0.07, FRONT_STOPS.staticOffsetM);
const REAR_BODY_HEIGHT = modBodyHeightM(REAR_RADIUS, (REAR_STATIC_LOAD_N + REAR_HUB_KG * 9.81) / HOT_REAR_TYRE_RATE, -0.083, REAR_STOPS.staticOffsetM);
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
 * whole pitch, rake included, so their tables move by the static rake less that angle (as the M6's and the MX-5's)
 * [derived]
 */
const toRake = (lut: LutPoints, angleDeg: number): LutPoints => shiftX(lut, STATIC_RAKE_DEG - angleDeg);
/** YAW_CL_GAIN as a table: CL × (1 + gain · |yaw| in radians), at the slide angles the car meets (|deg| → ×) [spec, derived] */
const yawTable = (yawGain: number): LutPoints =>
  [0, 2, 5, 10, 20, 30].map((deg) => [deg, Number(Math.max(0, 1 + (yawGain * deg * Math.PI) / 180).toFixed(4))]);
/** A table that is 1 whatever its input [spec wing_dud.lut, the elements with no ground-height tables] */
const ONE: LutPoints = [
  [-10, 1],
  [10, 1],
];
/** A table that is 0 whatever its input [spec CL_GAIN 0, CD_GAIN 0] */
const ZERO: LutPoints = [
  [-10, 0],
  [10, 0],
];
/**
 * A ground-height table read at the element's own height: the data reads it there, this model at the floor plane, so it
 * moves by how far the element sits below the plane (POSITION y less the pickups' mean, −0.3225: the splitter is 5.5 mm
 * below it, the diffuser 8.5 mm above, the body's drag 0.31 m above) [derived]
 */
const atElement = (lut: LutPoints, elementY: number): LutPoints => shiftX(lut, Number((FLOOR_Y - elementY).toFixed(4)));

/** The body's drag [spec wing_body_aoa_cd.lut]; its lift table is CL_GAIN 0 */
const BODY_CD: LutPoints = [
  [-10, 1],
  [-2, 0.895],
  [0, 0.9],
  [2, 0.905],
  [5, 0.92],
  [10, 1.02],
  [30, 1.2],
];
/** The body's drag against its height [spec wing_body_gh_cd.lut] */
const BODY_GH_CD: LutPoints = [
  [0.35, 0.99],
  [0.365, 0.995],
  [0.38, 1],
  [0.395, 1.005],
  [0.41, 1.01],
];
/** The front element's tables [spec wing_front_aoa_cl.lut, wing_front_aoa_cd.lut] */
const FRONT_CL: LutPoints = [
  [-10, -0.05],
  [0, 0.12],
  [10, 0.32],
];
const FRONT_CD: LutPoints = [
  [-10, 0.01],
  [0, 0],
  [10, 0.03],
];
/** The rear wing's tables against its angle [spec wing_rear_aoa_cl.lut, wing_rear_aoa_cd.lut] */
const REAR_WING_CL: LutPoints = [
  [-20, -0.1],
  [0, 0.4],
  [20, 0.9],
];
const REAR_WING_CD: LutPoints = [
  [-20, 0.38],
  [0, 0.08],
  [20, 0.38],
];
/** The splitter's tables [spec wing_splitter_aoa_cl.lut, wing_splitter_gh_cl.lut]; no drag (CD_GAIN 0) */
const SPLITTER_CL: LutPoints = [
  [-10, -0.1],
  [-2, 1.11],
  [0, 1.17],
  [2, 1.19],
  [5, 1.19],
  [10, 0.8],
];
const SPLITTER_GH_CL: LutPoints = [
  [0, 0.5],
  [0.01, 1.27],
  [0.04, 1.16],
  [0.06, 1.06],
  [0.08, 0.96],
  [0.1, 0.85],
  [0.12, 0.76],
  [0.14, 0.68],
  [0.16, 0.61],
];
/** The diffuser's tables [spec wing_diffuser_aoa_cl.lut, wing_diffuser_gh_cl.lut]; no drag (CD_GAIN 0) */
const DIFFUSER_CL: LutPoints = [
  [-10, -0.1],
  [-2, 1.29],
  [0, 1.31],
  [2, 1.33],
  [5, 1.32],
  [10, 0.7],
];
const DIFFUSER_GH_CL: LutPoints = [
  [0, 0.5],
  [0.01, 1.1],
  [0.04, 1.15],
  [0.06, 1.13],
  [0.08, 0.99],
  [0.1, 0.85],
  [0.12, 0.68],
  [0.14, 0.55],
  [0.16, 0.44],
];

/**
 * An element that reads the body's pitch (this model's floor element): the body, the splitter's halves and the
 * diffuser's. Each reads the ride height nearest it: the splitter the front axle's (it sits 0.35 m ahead of it, so it
 * drops a little more than this under braking [est]), the diffuser, 0.2 m behind the rear axle, the rear's, the body the
 * mean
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
 * A side fin [spec FIN_0 / FIN_1]: 1.2 × 1 m, no side force (CL_GAIN 0), only drag as the car slides, CD 0 straight on
 * to 0.52 side on [spec wing_side.lut, CD_GAIN 1]: as this model's element, a drag that the body's yaw sets
 */
const sideFin = (z: number, y: number): WingData => ({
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
    [90, 0.52],
  ],
  dragY: y,
});

/**
 * Seven elements and two fins [spec aero.ini]. At rest (pickups 60 / 57 mm up, the front element at 5, the rear wing at
 * 8) CL·A ≈ 3.5 m² for CD·A ≈ 1.1 m²:
 *  - the splitter's halves 1.8 m ahead of the CG (0.35 m ahead of the front axle), 5.5 mm under the floor plane: CL·A
 *    1.3 between them, more as the nose drops (× 1.27 at 10 mm off the road, half at 0);
 *  - the diffuser's halves 1.45 m behind (0.2 m behind the rear axle): CL·A 1.3 between them, most at 40 mm;
 *  - the rear wing 2.55 m behind, 0.72 m above the CG: CL·A 0.6, CD·A 0.2;
 *  - the front element at the front axle's height, 1.8 m ahead: CL·A 0.22;
 *  - the body: CD·A 0.9, most of the drag, and no lift;
 *  - the side fins: no drag straight on, 0.05 m² each at 5° of slide.
 * The setup moves the rear wing 1–12 in whole steps (8 by default) and the front element between 1 and 5 [spec setup.ini
 * WING_1, WING_2]. The body's drag acts at the CG, the wing's 0.72 m above it.
 */
const AERO: AeroData = {
  front_lift: 0,
  rear_lift: 0,
  drag: 0,
  // What drag the elements don't carry acts with the body's [spec WING_0 POSITION]
  dragCentreY: -0.016,
  wings: [
    // [spec WING_0 BODY: 1 × 1 m at 0°, CL_GAIN 0, CD_GAIN 1, its drag against its own height]
    pitchElement({ chordSpan: [1, 1], y: -0.016, z: 0.01, angleDeg: 0, heightRef: 'mean', cl: ZERO, cd: BODY_CD, clGain: 0, cdGain: 1, ghCd: BODY_GH_CD, yawGain: 0 }),
    // [spec WING_1 FRONT: 1 × 1 m at 5, CL_GAIN 1, CD_GAIN 1, YAW_CL_GAIN −0.05]; no ground-height tables
    {
      name: 'FRONT_WING',
      area: 1,
      positionZ: 1.8,
      angleDeg: 5,
      heightRef: 'front',
      lutAOA_CL: FRONT_CL,
      lutAOA_CD: FRONT_CD,
      lutGH_CL_mult: ONE,
      lutGH_CD_mult: ONE,
      lutYaw_CL_mult: yawTable(-0.05),
      dragY: -0.017,
    },
    // [spec WING_2 REAR: 0.5 × 2 m at 8, CL_GAIN 1, CD_GAIN 1, YAW_CL_GAIN −0.05]; no ground-height tables
    {
      name: 'REAR_WING',
      area: 1,
      positionZ: -2.55,
      angleDeg: 8,
      heightRef: 'rear',
      lutAOA_CL: REAR_WING_CL,
      lutAOA_CD: REAR_WING_CD,
      lutGH_CL_mult: ONE,
      lutGH_CD_mult: ONE,
      lutYaw_CL_mult: yawTable(-0.05),
      dragY: 0.717,
    },
    // [spec WING_3, WING_4 SPLITTER L / R: 1 × 0.5 m at 0.01°, CL_GAIN 1, CD_GAIN 0, YAW_CL_GAIN −0.15]
    ...[0, 1].map(() =>
      pitchElement({ chordSpan: [1, 0.5], y: -0.328, z: 1.8, angleDeg: 0.01, heightRef: 'front', cl: SPLITTER_CL, cd: ZERO, clGain: 1, cdGain: 0, ghCl: SPLITTER_GH_CL, yawGain: -0.15 })
    ),
    // [spec WING_5, WING_6 DIFFUSER L / R: 1 × 0.5 m at 0.01°, CL_GAIN 1, CD_GAIN 0, YAW_CL_GAIN −0.15]
    ...[0, 1].map(() =>
      pitchElement({ chordSpan: [1, 0.5], y: -0.314, z: -1.45, angleDeg: 0.01, heightRef: 'rear', cl: DIFFUSER_CL, cd: ZERO, clGain: 1, cdGain: 0, ghCl: DIFFUSER_GH_CL, yawGain: -0.15 })
    ),
    // [spec FIN_0 SIDE F, FIN_1 SIDE R]
    sideFin(0.2, 0.174),
    sideFin(-1.0, 0.175),
  ],
  wakeSensitivity: { damageDragMult: 0.18, frontLiftWakeMult: 1, diffuserDraftLiftMult: 1 },
  // A closed body, as the GT3s: a tow takes ≈ 25 % off its drag a car length behind another car, ≈ 14 % 30 m back
  // (aero-wake.ts `TOW_DRAG_CUT`)
  towDragMult: 1.15,
  front_target_height: FRONT_TARGET_HEIGHT,
  rear_target_height: REAR_TARGET_HEIGHT,
  floorOffsetY: FLOOR_Y,
  // The body's three ground colliders as one: their undersides 0.315-0.32 m below the CG (the lowest here), from 2.25 m
  // ahead of it to 1.525 m behind [spec colliders.ini COLLIDER_0–2 CENTRE, SIZE, GROUND_ENABLE]
  plank: { y: -0.32, frontZ: 2.25, rearZ: -1.525 },
  drsTransitionS: 0.25,
  drsCloseThrottle: 0.5,
  airDensity: 1.225,
};

/**
 * 0.30 m wide at the front, 0.31 m at the rear, R 0.340 / 0.355 m on a 0.2413 m rim radius [spec tyres.ini WIDTH,
 * RADIUS, RIM_RADIUS]; the radius grows 0.007 mm per rad/s of spin, ≈ 1.4 mm at 250 km/h [spec RADIUS_ANGULAR_K]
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
const pressureSpring = (rate: number, perPsi: number, staticPsi: number): LutPoints =>
  [15, 21, 26, 30, 34, 40, 48].map((p) => [p, Math.round(rate + perPsi * (p - staticPsi))]);

/**
 * The slick [spec tyres.ini FRONT / REAR "Slick", the only compound]: peak μ from the load tables, ≈ 1.63 on the fronts
 * and 1.64 on the rears at FZ0 (4.4 kN), 1.23 / 1.25 under 9 kN, peaking at 6.5° (front) and 6.9° (rear) of slip, the
 * peak growing 2 % per FZ0 of load, and falling to 78 % past it. Heat capacities and cooling are this sim's GT3 slick's
 * (the AMG's) [est]: the data's thermal constants are for another tyre model.
 */
const SLICK: TyresCompoundData = {
  name: 'Slick',
  shortName: 'S',
  tyre_compound: 'PhysicsTyreCompound_GT3_Hard',
  // Sliding under load wears in proportion [spec VIRTUALKM USE_LOAD, WEAR_CURVE tyre_wear.lut, front and rear the same]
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
    Dy0: 1.6319,
    Dx0: 1.6213,
    lsExpY: 0.7884,
    lsExpX: 0.7984,
    Fz0: 4400,
    // [spec tyre_f_dy.lut, tyre_f_dx.lut]: peak μ against load (N)
    dyCurve: [
      [0, 2.1312],
      [3000, 1.7742],
      [6000, 1.4692],
      [9000, 1.2321],
      [12000, 1.0505],
      [15000, 0.9351],
      [18000, 0.8502],
      [21000, 0.7855],
      [24000, 0.7366],
    ],
    dxCurve: [
      [0, 2.0235],
      [3000, 1.7362],
      [6000, 1.4899],
      [9000, 1.2984],
      [12000, 1.1518],
      [15000, 1.0586],
      [18000, 0.9901],
      [21000, 0.9378],
      [24000, 0.8983],
    ],
    // A brush tyre on the mod's shape data: the peak slip angle [spec FRICTION_LIMIT_ANGLE], its growth with load and
    // with a soft tyre [spec FLEX_GAIN, PRESSURE_FLEX_GAIN], the fuller rising branch [spec XMU], the combined-slip
    // exponent [spec COMBINED_FACTOR], the longitudinal stiffness [spec CX_MULT] and the grip lost to sliding speed
    // [spec SPEED_SENSITIVITY]
    curve: 'brush',
    curveFullness: 0.17,
    friction_limit_angle: 6.5,
    peakSlipLoadGain: 0.02,
    peakSlipPressureGain: 0.75,
    combinedExponent: 2.11,
    longStiffnessMult: 1.15,
    speedSensitivity: 0.001,
    // Unused by a brush tyre (the magic-formula family's stiffness law)
    pKy2: 3.65,
    slip_ratio_limit: peakSlipRatio(6.5, 1.15),
    new_combined: false,
    fx_shift_SA: 0,
    fx_scale_SA: 0,
    fy_shift_SR: 0,
    fy_scale_SR: 0,
    // [spec FALLOFF_LEVEL, FALLOFF_SPEED]
    use_slip_falloff: true,
    falloff_level: 0.78,
    falloff_slope: 3.3,
    // [spec RELAXATION_LENGTH]
    relaxationLengthX: 0.09872,
    relaxationLengthY: 0.09872,
    // 8 N + 0.00035 N·s²/m² per kN of load [spec ROLLING_RESISTANCE_0 / _1]
    rollingResistance: 0.008,
    rollingResistanceSpeedSq: 3.5e-7,
    // [spec ROLLING_RESISTANCE_SLIP]
    rollingResistanceSlipGain: 0.3,
    rollingResistanceSlipMax: 1,
    // [spec DAMP]
    verticalDamping: 600,
    // [spec BRAKE_DX_MOD]
    brakeDxMod: 0.04,
  },
  thermalData: {
    // Grip against tread temperature (°C) [spec tyre_tcurve.lut, front and rear the same]: full from 75 to 90 °C, 80 % cold
    thermalPerformanceCurve: [
      [0, 0.8],
      [10, 0.87],
      [20, 0.9],
      [30, 0.9],
      [40, 0.9],
      [50, 0.91],
      [60, 0.94],
      [70, 0.99],
      [75, 1],
      [80, 1],
      [90, 1],
      [95, 0.995],
      [100, 0.99],
      [120, 0.985],
      [140, 0.98],
      [160, 0.965],
      [180, 0.95],
      [200, 0.93],
      [220, 0.87],
      [240, 0.8],
      [260, 0.74],
      [280, 0.68],
      [300, 0.6],
    ],
    // The curve's full span [derived]
    optimalTempC: [75, 90],
    // [spec THERMAL_FRONT / _REAR GRAIN_GAIN, GRAIN_GAMMA, BLISTER_GAIN, BLISTER_GAMMA]; the graining wears off as the
    // tread slides
    tread: { grainGain: 0.1, grainGamma: 1, blisterGain: 0.1, blisterGamma: 1, wearOffWithSlip: true },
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
    optimalPsi: 26,
    // [spec PRESSURE_STATIC], set cold in the garage
    setPsi: 21,
    pressureSpringCurve: pressureSpring(272_675, 12_667, 21),
    // [spec PRESSURE_RR_GAIN]
    pressureRollingGain: 0.4,
    pressureGripSensitivity: 1.0,
    // 0.33 % of grip per psi off the ideal [spec PRESSURE_D_GAIN]
    pressureGripLossPerPsi: 0.0033,
    // Set in the garage's 25 °C [est]; out of the blankets at 80 °C [spec ADDITIONAL1 BLANKETS_TEMP]
    coldRefC: 25,
    blanketC: 80,
  },
  camberData: {
    // [spec CAMBER_GAIN, DCAMBER_0, DCAMBER_1]; no DCAMBER_LUT
    camberGain: 0.11,
    contact_camber_c1: 1,
    contact_camber_c2: 40,
    dcamber0: 1.65,
    dcamber1: -14,
    dcamber0_x: 0,
    dcamber1_x: -6,
  },
  // The wider rear: its own load tables, peak slip angle, load sensitivity, combined-slip exponent, relaxation and
  // radial rate [spec REAR]
  rearOverride: {
    modelData: {
      Dy0: 1.6422,
      Dx0: 1.6366,
      lsExpY: 0.8095,
      lsExpX: 0.8195,
      dyCurve: [
        [0, 2.1451],
        [3000, 1.7811],
        [6000, 1.4835],
        [9000, 1.2502],
        [12000, 1.0685],
        [15000, 0.9537],
        [18000, 0.8682],
        [21000, 0.8038],
        [24000, 0.7515],
      ],
      dxCurve: [
        [0, 2.0378],
        [3000, 1.7474],
        [6000, 1.5099],
        [9000, 1.3237],
        [12000, 1.1787],
        [15000, 1.0871],
        [18000, 1.0189],
        [21000, 0.9675],
        [24000, 0.9256],
      ],
      friction_limit_angle: 6.9,
      slip_ratio_limit: peakSlipRatio(6.9, 1.15),
      combinedExponent: 2.15,
      relaxationLengthX: 0.10243,
      relaxationLengthY: 0.10243,
    },
    pressureData: { pressureSpringCurve: pressureSpring(274_378, 12_774, 21) },
  },
};

/** The slick in all three dry slots, and rain tyres on its carcass [est]: the mod has none */
const TYRES = {
  PhysicsTyreCompound_GT3_Hard: SLICK,
  PhysicsTyreCompound_GT3_Intermediate: deriveRainCompound(SLICK, 'intermediate', 'PhysicsTyreCompound_GT3_Intermediate', 'Intermediate'),
  PhysicsTyreCompound_GT3_Wet: deriveRainCompound(SLICK, 'wet', 'PhysicsTyreCompound_GT3_Wet', 'Wet'),
} satisfies Partial<Record<PhysicsTyreCompound, TyresCompoundData>>;

/** Equivalent box 1.78 × 1 × 4.02 m [spec car.ini INERTIA, derived] */
const box = (a: number, b: number) => (MASS / 12) * (a * a + b * b);

/** The car as the mod's data has it, before its balance of performance (see `FERRARI_488_GTE_CONFIG`) */
export const FERRARI_488_GTE_DATA_CONFIG = {
  screenName: 'Ferrari 488 GTE Evo',
  chassis: {
    // With driver, no fuel [spec TOTALMASS]
    totalMassKg: MASS,
    // [spec CG_LOCATION]
    frontWeightFraction: FRONT_WEIGHT,
    // [spec WHEELBASE, TRACK]
    wheelbase: WHEELBASE,
    trackWidthFront: 1.6832,
    trackWidthRear: 1.6758,
    cgHeight: CG_HEIGHT,
    inertia: { pitch: box(1, 4.02), roll: box(1.78, 1), yaw: box(1.78, 4.02) },
    // [spec HUB_MASS]
    unsprungMassFront: FRONT_HUB_KG,
    unsprungMassRear: REAR_HUB_KG,
    // The tank sits 0.5 m behind the CG and 0.1 m below it [spec FUELTANK POSITION]
    fuelTank: { y: -0.1, z: -0.5 },
    // [spec tyres.ini ANGULAR_INERTIA]
    wheelInertiaFront: 1.66,
    wheelInertiaRear: 1.93,
    // 240° of rim lock each way on an 11.9:1 rack [spec STEER_LOCK, STEER_RATIO]
    maxRoadWheelDeg: 240 / 11.9,
    // Motorsport rack, tie-rod and upright flex under lateral load, as the GT3s' [est]
    steerComplianceDegPerKN: 0.22,
    // The kingpin (WBTYRE_BOTTOM → WBTYRE_TOP) leans back 9.0° and meets the ground 42 mm ahead of the contact patch
    // [derived]
    ffbMechanicalTrailM: 0.042,
    // At the default 600 Nm a RISE lap's p98 read 0.67 and a 150 km/h corner 0.87. Full force at 670 Nm puts the lap's
    // p98 at 0.60, with the GT class's other cars (0.58-0.69), that corner at 0.78 and parked at 30 % lock at 0.50 [est]
    ffbReferenceNm: 670,
    // Speed-sensitive power steering on the 11.9:1 rack, as the GT3s' [est]
    powerSteering: { steeringRatio: 11.9, deadbandNm: 2, rampNm: 15, maxRatio: 1.4, speedFadeMs: [20 / 3.6, 80 / 3.6] },
    // The body's plan at barrier height, measured from ferrari-488-gte.glb (`scripts/cars/measure-car-plans.ts`, its
    // band topped at 0.66 m so the door mirrors, 0.76-0.88 m up and 9 cm proud of the body, stay out): 4.68 m long and
    // 2.04 m wide
    bodyPlan: [[0.00, 2.49], [0.45, 2.47], [0.95, 2.14], [1.02, 1.73], [1.02, -1.79], [0.68, -2.19], [0.00, -2.19]],
    // Torsional stiffness between the axle structures: an aluminium spaceframe with a welded cage, as the M6's [est];
    // the engine behind the driver, so less of the roll inertia forward, as the R8 Hypercar's [est]
    chassisTorsion: { torsionalStiffnessNmPerDeg: 32_000, torsionalDampingNmsPerDeg: 270, frontRollInertiaShare: 0.45 },
  },
  engine: ENGINE,
  ers: ERS,
  performanceModes: { PSH: mode('PSH'), RAC: mode('RAC'), BAL: mode('BAL'), LIC: mode('LIC'), CHR: mode('CHR') },
  gearbox: GEARBOX,
  // 820 Nm clutch [spec CLUTCH]. The data's auto clutch closes between 1400 and 1800 rpm [spec AUTOCLUTCH], both under
  // the 2300 rpm idle: here it bites 200 rpm over the idle and closes 1100 over it, as the GT3s' do over theirs, so the
  // idle controller never drives the car against its brakes [est]
  clutch: { maxTorqueNm: 820, biteRpm: 2500, lockRpm: 3400, antiStall: true },
  // Locking torque = preload + POWER / COAST × input torque [spec DIFFERENTIAL]
  differential: {
    type: 'LSD_Ramp',
    settings: { power: 0.4, coast: 0.8, preload: 100, friction_faces: 1, power_ramp_deg: 45, coast_ramp_deg: 45 },
    // Solid steel halfshafts with CV joints, as the GT3s' [est]
    halfshaft: { stiffnessNmPerRad: 11_500, dampingNmsPerRad: 31 },
  },
  // 3800 Nm at full pedal, 61 % of it on the fronts [spec brakes.ini MAX_TORQUE, FRONT_SHARE]; the bias moves in 0.5 %
  // steps in the cockpit [spec ADJUST_STEP], no handbrake. The pads grip 80 % cold, 98 % at 150 °C and fully from 300 to
  // 680 °C, falling to 70 % at 1000 [spec TEMPS_FRONT PERF_CURVE; the rear's peaks from 300 to 550 °C]. Iron discs
  // [est]; 35 °C out of the garage, as the GT3s'
  brakes: {
    maxTorqueNm: 3800,
    front_bias: 0.61,
    handbrakeTorqueNm: 0,
    ebbStep: 0.005,
    brakeByWire: false,
    discMaterial: 'endurance-steel',
    padMuCurve: [
      [0, 0.8],
      [150, 0.98],
      [300, 1],
      [680, 1],
      [1000, 0.7],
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
 * The car that races: its data with the GT class's balance of performance laid over it [bop] (`GT_BOP` in gt-bop.ts;
 * with the Mercedes-AMG GT3 it sets the class's pace, so it has no line and races as its data). The data stays as it is in
 * `FERRARI_488_GTE_DATA_CONFIG`, which the car's suite checks against the mod's files
 */
export const FERRARI_488_GTE_CONFIG = withGtBop(FERRARI_488_GTE_DATA_CONFIG, GT_BOP['ferrari-488-gte']);

/** The slick's peak brake and drive slip as the tyre model reads them (`nominalPeakBrakeSlip`, `nominalPeakDriveSlip`) */
const PEAK_BRAKE_SLIP = 0.0901;
const PEAK_DRIVE_SLIP = 0.1176;
/** TC 1 is the data's loosest position, 18 % [spec traction_control.lut] */
const TC1_SHARE = tcOneShare(0.18, PEAK_DRIVE_SLIP);
const TC_LEVELS = tcLevelsForPeak(PEAK_DRIVE_SLIP, TC1_SHARE);

/**
 * Traction control at 11 % wheelspin by default, cycling at 135 Hz, off under 50 km/h [spec electronics.ini]; its
 * switch positions run from 8 % to 18 % [spec traction_control.lut]. The driver's levels are on the one TC scale every
 * car shares (tc-levels.ts), on the slick's peak drive slip: TC 1 at the data's loosest position. The car is new, with
 * no switch positions of its own to keep, so the autopilot reads the same table. The car has no ABS (PRESENT=0): the
 * ABS table only feeds the assisted presets and the autopilot, on the shared scale (abs-levels.ts) from the slick's
 * peak brake slip [derived]; its default and rate are the data's unit that isn't fitted [spec ABS SLIP_RATIO_LIMIT,
 * RATE_HZ]. The lateral and rear-slide terms are the GT3s' [est]
 */
export const FERRARI_488_GTE_ELECTRONICS = {
  absLevels: [...ABS_LEVEL_PEAK_SHARE].reverse().map((share) => share * PEAK_BRAKE_SLIP),
  absDefault: 0.12,
  absRateHz: 250,
  tc1PeakShare: TC1_SHARE,
  tcLevels: TC_LEVELS,
  autopilotTcLevels: TC_LEVELS,
  tcDefault: 0.11,
  tcRateHz: 135,
  tcMinSpeedKmh: 50,
  tcLateralTightening: { gain: 0.055, exponent: 1.3, floor: 0.5 },
  tcDryRearSlide: { gain: 1.0, from: 0.65 },
};
