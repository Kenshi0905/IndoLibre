/**
 * Porsche 911 RSR (991.II, 2018) vehicle data for `VehiclePhysics` (same data model as the f12026-car, see
 * `F12026CarConfig`): a GTE with a naturally aspirated 4.0 L flat-six ahead of the rear axle, a six-speed sequential box
 * and rear-wheel drive.
 *
 * The numbers come from Yezhrod's 2018 Porsche 911 (991.II) RSR GTE for Assetto Corsa, mapped onto this model:
 *  - [spec]     taken from the mod's data (car / engine / drivetrain / suspensions / tyres / aero / brakes /
 *               electronics / setup / colliders); the file and key are named where it helps
 *  - [derived]  computed from other values in this file
 *  - [est]      an estimate where this model needs a value the mod's data doesn't have
 *
 * No turbo, hybrid or DRS; traction control with eleven switch positions and no ABS (electronics.ini ABS PRESENT 0).
 * Double wishbones at both ends on linear springs, three dry slicks (Soft, Medium, Hard) and four aero elements: the
 * body, a front splitter, the rear wing and a diffuser. 46.3 % of the sprung weight sits on the front wheels.
 *
 * Not carried: the data's Super Soft and Super Hard slicks (the game has a soft, a medium and a hard slot), the speed
 * controller that tilts the diffuser up to 12° further under 70 km/h (aero.ini DYNAMIC_CONTROLLER_0, nothing at racing
 * speed), the brake-power setting (setup.ini BRAKE_POWER_MULT, 80–100 %, the default 100 % is carried), the tyres' heat
 * constants (this sim's own heat model; see the slicks) and the aero damage zones.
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
import { ABS_LEVEL_PEAK_SHARE } from '../abs-levels';
import { tcLevelsForPeak, tcOneShare } from '../tc-levels';
import { GT_BOP, withGtBop } from './gt-bop';

/** Driveline efficiency of this model; the wheel torque curve is divided by it for crank torque */
const DRIVELINE_EFFICIENCY = 0.92;

/** Wheel torque (rpm → Nm) [spec power.lut]: 418 Nm at 6750 rpm, 397 Nm at 8250 where the power peaks; none at 10000 */
const WHEEL_TORQUE: [number, number][] = [
  [0, 100],
  [500, 200],
  [1000, 206],
  [1500, 239],
  [2000, 274],
  [2500, 285],
  [3000, 284],
  [3500, 287],
  [4000, 294],
  [4500, 328],
  [5000, 368],
  [5500, 390],
  [6000, 402],
  [6250, 413],
  [6500, 412],
  [6750, 418],
  [7000, 412],
  [7500, 404],
  [8000, 403],
  [8250, 397],
  [8500, 377],
  [9000, 352],
  [10000, 0],
];

/**
 * Crank power (kW) at the curve's points [derived]: ≈ 373 kW (500 hp, the 500 ch ui_car.json gives) at 8250 rpm, ≈ 343
 * kW of it at the wheels, and 454 Nm of crank torque at 6750 rpm (its 454 Nm)
 */
const POWER_CURVE: LutPoints = WHEEL_TORQUE.map(([rpm, nm]) => [rpm, Number((((nm / DRIVELINE_EFFICIENCY) * rpm * Math.PI) / 30 / 1000).toFixed(3))]);

const ENGINE = {
  powerCurve: POWER_CURVE,
  // Linear overrun torque from nothing at idle, 100 Nm at 9000 rpm [spec COAST_REF, NON_LINEARITY 0]
  coastCurve: [
    [0, 0],
    [900, 0],
    [9000, 100],
    [9500, 106.173],
  ] as LutPoints,
  // Pedal → throttle: a soft first half, 20 % of the throttle at 40 % of the pedal, then linear from 60 % [spec
  // throttle.lut]
  throttleResponseCurve: [
    [0, 0],
    [0.1, 0.05],
    [0.2, 0.1],
    [0.3, 0.15],
    [0.4, 0.2],
    [0.5, 0.4],
    [0.6, 0.6],
    [0.7, 0.7],
    [0.8, 0.8],
    [0.9, 0.9],
    [1, 1],
  ] as LutPoints,
  // Throttle and intake filling, as the GT3s' [est]
  torqueResponseS: { rise: 0.03, fall: 0.02 },
  // [spec MINIMUM]
  idleRpm: 900,
  // Engine 0.106 + gearbox 0.018 [spec engine.ini / drivetrain.ini INERTIA]
  inertia: 0.124,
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
 * Six-speed sequential on a 3.7857 final drive (14/53; the setup offers sixteen, 2.17–5.0, and each gear its own
 * ratios) [spec drivetrain.ini, final.rto]: ≈ 290 km/h in sixth at the 9000 rpm limiter, a little past where power and
 * drag stop it. An up-shift is 60 ms between gears with the ignition cut for 63 ms [spec CHANGE_UP_TIME,
 * AUTO_CUTOFF_TIME]; the auto clutch stays out of an up-shift [spec UPSHIFT_PROFILE NONE]
 */
const GEARBOX = {
  ratios: [3.1538, 2.294, 1.85, 1.5263, 1.2926, 1.0967],
  reverse: 3.55,
  finalDrive: 3.7857,
  shiftTimeS: 0.063,
  // [spec CHANGE_DN_TIME]
  downshiftTimeS: 0.15,
  // As the GT3s' [est]
  shiftTorqueFraction: 0.1,
  upshiftNeutralS: 0.06,
  upshiftCutS: 0.063,
  // Down: 150 ms between gears with the control unit's 80 % blip, risen in 10 ms; the clutch let out from 155 ms and
  // home at 165 [spec CHANGE_DN_TIME, DOWNSHIFT_PROFILE, AUTOBLIP (ELECTRONIC=1, LEVEL 0.8)]; the down-shift protection
  // takes a gear that lands up to 100 rpm over the limiter [spec DOWNSHIFT_PROTECTION OVERREV]
  downshift: { neutralS: 0.15, clutchReleaseS: 0.155, clutchHomeS: 0.165, blip: { level: 0.8, riseS: 0.01 }, overRevRpm: 100 },
  efficiency: DRIVELINE_EFFICIENCY,
  gears: {
    // [spec LIMITER]
    redline_rpm: 9000,
    // [spec AUTO_SHIFTER UP]
    upshift_rpm: 8800,
    // [spec AUTO_SHIFTER DOWN]
    downshift_rpm: 5000,
    // Into a braking zone the auto box clicks down while the lower gear lands under 8400 rpm, the shift animation's
    // preload [spec driver3d.ini PRELOAD_RPM] and 93 % of the limiter, as the M6's [est]
    brake_downshift_rpm: 8400,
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
const WHEELBASE = 2.523;
/** Share of the sprung weight on the front axle [spec CG_LOCATION]: the flat-six sits ahead of the rear axle */
const FRONT_WEIGHT = 0.463;
/** Hub masses [spec HUB_MASS] */
const FRONT_HUB_KG = 36.05;
const REAR_HUB_KG = 45;
/** Sprung load on a front / rear spring at static ride (N): the car less its hubs [derived] */
const SPRUNG_KG = MASS - 2 * FRONT_HUB_KG - 2 * REAR_HUB_KG;
const FRONT_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * FRONT_WEIGHT) / 2;
const REAR_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * (1 - FRONT_WEIGHT)) / 2;
/** The slicks' cold pressure [spec PRESSURE_STATIC] and the pressure they run at hot [spec PRESSURE_IDEAL] (psi) */
const STATIC_PSI = 16;
const IDEAL_PSI = 26;
/** The tyres' radial rate at the 26 psi they run at hot (N/m): RATE at the static pressure + PRESSURE_SPRING_GAIN per psi [spec] */
const HOT_FRONT_TYRE_RATE = 272_675 + 12_667 * (IDEAL_PSI - STATIC_PSI);
const HOT_REAR_TYRE_RATE = 274_378 + 12_774 * (IDEAL_PSI - STATIC_PSI);
/**
 * The mod measures its stops from the suspension's design position, with the springs working on their rod lengths
 * (`mod-suspension.ts`): at static ride the fronts sit 21 mm into it and the rears 46 mm, so the stops are these far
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
 * 29 mm up, then the bump stop 25 mm further; at the rear the bump stop comes first, 25 mm up, then the packers 25 mm
 * further: both at BUMP_STOP_RATE, each adding its own. The fronts droop 71 mm to their stop, the rears 116 mm.
 * Hardpoints are [x inboard, y up, z forward] from the wheel centre [spec]. Camber gain and roll-centre heights are
 * what the kinematic solver gives on them at static [derived].
 */
const SUSPENSIONS: SuspensionsData = {
  front: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // A coilover on the lower arm: the data's springs are wheel rates with no motion-ratio table [est as the MX-5's]
    rockerProgressivityPerM: 0,
    // [spec STATIC_CAMBER]
    staticCamber: -3.2,
    camberGainKinematic: -15.1,
    // [spec SPRING_RATE; PROGRESSIVE_SPRING_RATE 0]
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
    // [spec SPRING_RATE; PROGRESSIVE_SPRING_RATE 0]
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
 * −0.070 / −0.083 below the CG's level, plus the static offset): 0.381 m at the front, 0.384 m at the rear, so the CG,
 * 46.3 % of the weight forward, rides 0.383 m up [spec BASEY, RADIUS; derived]. The ride-height pickups sit 0.315 m
 * (front) and 0.307 m (rear) below the CG's level [spec car.ini RIDE]: 66 / 77 mm off the ground at rest, an 11 mm rake.
 */
const FRONT_PICKUP_Y = -0.315;
const REAR_PICKUP_Y = -0.307;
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
// (all 1)
// ---------------------------------------------------------------------------

/** A table moved along its axis */
const shiftX = (lut: LutPoints, dx: number): LutPoints => lut.map(([x, v]) => [Number((x + dx).toFixed(5)), v]);
/**
 * The data's pitch tables read the element's ANGLE with the body at rest; this model's floor elements read the body's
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
 * moves by how far the element sits below the plane (POSITION y less the plane's −0.311: the splitter is 4 mm below it,
 * the diffuser 1 mm above) [derived]
 */
const atElement = (lut: LutPoints, elementY: number): LutPoints => shiftX(lut, Number((FLOOR_Y - elementY).toFixed(4)));

/** The body's tables [spec wing_body_aoa_cl.lut, wing_body_aoa_cd.lut] */
const BODY_CL: LutPoints = [
  [-10, 0],
  [-2, -0.024],
  [0, -0.02],
  [2, 0.02],
  [5, 0.03],
  [8, 0.04],
  [10, 0.05],
];
const BODY_CD: LutPoints = [
  [-10, 1],
  [-2, 0.345],
  [0, 0.34],
  [2, 0.345],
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
  [-2, 0.3927],
  [1, 0.46122],
  [2, 0.4705],
  [4, 0.49973],
  [5, 0.49551],
  [6, 0.4709],
];
const FRONT_CD: LutPoints = [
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
const FRONT_GH_CL: LutPoints = [
  [0, 0],
  [0.01, 0],
  [0.02, 0.2],
  [0.03, 1.15],
  [0.06, 1.02],
  [0.09, 1],
  [0.1, 0.98],
  [0.17, 0.95],
  [0.2, 0.7],
];
/** The splitter's and the diffuser's drag against their height [spec height_front_cd.lut, height_diffuser_cd.lut, the same] */
const GH_CD: LutPoints = [
  [0, 0.99],
  [0.01, 0.996],
  [0.052, 0.998],
  [0.065, 0.999],
  [0.0764, 1],
  [0.0884, 1.002],
  [0.09, 1.004],
];
/** The rear wing's tables against its angle [spec wing_rear_aoa_cl.lut, wing_rear_aoa_cd.lut]; it stalls past 12° */
const REAR_WING_CL: LutPoints = [
  [-10, -0.18],
  [-2, 0.04],
  [0, 0.22],
  [2, 0.34],
  [4, 0.405],
  [6, 0.5],
  [8, 0.54],
  [10, 0.55],
  [12, 0.555],
  [14, 0.54],
];
const REAR_WING_CD: LutPoints = [
  [-10, 1],
  [-2, 0.0225],
  [0, 0.015],
  [2, 0.02],
  [3, 0.055],
  [4, 0.07],
  [6, 0.09],
  [8, 0.11],
  [10, 0.14],
  [12, 0.16],
  [14, 0.18],
  [16, 0.21],
  [18, 0.25],
  [20, 0.3],
];
/** The diffuser's tables [spec wing_diffuser_aoa_cl.lut, height_diffuser_cl.lut]; its drag table is 0 [spec wing_diffuser_aoa_cd.lut] */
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
];
const DIFFUSER_GH_CL: LutPoints = [
  [0, 0],
  [0.03, 0.5],
  [0.04, 1.1],
  [0.055, 1.05],
  [0.0664, 1],
  [0.0754, 0.95],
  [0.08, 0.9],
  [0.085, 0.82],
  [0.095, 0.5],
  [0.11, 0.3],
  [0.135, 0.2],
  [0.155, 0],
];
const ZERO: LutPoints = [
  [-10, 0],
  [10, 0],
];

/**
 * An element that reads the body's pitch (this model's floor element): the body and the diffuser. The diffuser, 0.6 m
 * behind the CG and 77 % of the way from the front axle to the rear, reads the rear's ride height; the body the mean
 */
const pitchElement = (o: {
  chordSpan: [number, number];
  y: number;
  z: number;
  angleDeg: number;
  heightRef: WingData['heightRef'];
  cl: LutPoints;
  cd: LutPoints;
  ghCl?: LutPoints;
  ghCd?: LutPoints;
  yawGain: number;
}): WingData => ({
  name: 'VENTURI_FLOOR',
  area: Number((o.chordSpan[0] * o.chordSpan[1]).toFixed(4)),
  positionZ: o.z,
  angleDeg: o.angleDeg,
  heightRef: o.heightRef,
  lutAOA_CL: toRake(o.cl, o.angleDeg),
  lutAOA_CD: toRake(o.cd, o.angleDeg),
  lutGH_CL_mult: o.ghCl ? atElement(o.ghCl, o.y) : ONE,
  lutGH_CD_mult: o.ghCd ? atElement(o.ghCd, o.y) : ONE,
  lutYaw_CL_mult: yawTable(o.yawGain),
  dragY: o.y,
});

/**
 * Four elements [spec aero.ini]. At rest (pickups 66 / 77 mm up, the splitter at 4°, the rear wing at 7°) CL·A ≈ 2.8
 * m², 46 % of it on the front axle as 46 % of the weight is, for CD·A ≈ 0.99 m²; ≈ 2.9 m² from 120 to 280 km/h, the
 * front's share growing to 49 % as the nose settles:
 *  - the splitter 2.2 m ahead of the CG (0.85 m ahead of the front axle), 4 mm below the floor plane: CL·A 1.14; its
 *    downforce grows as it nears the road, 15 % more at 30 mm, and stalls under 20 mm;
 *  - the rear wing 1.9 m behind (0.73 m behind the rear axle), 0.79 m above the CG: CL·A 1.15, CD·A 0.22;
 *  - the diffuser 0.6 m behind, 1 mm above the plane: CL·A 0.56, more as the rear squats to 40 mm and much less as it
 *    rises past 85 mm;
 *  - the body: CD·A 0.76, most of the drag, and a little lift.
 * The setup moves the splitter (0–5°, 4° by default) and the rear wing (0–20°, 7° by default), each in 1° steps [spec
 * setup.ini WING_1, WING_2, aero.ini ANGLE]. The body's drag acts 0.18 m above the CG, the splitter's 0.315 m below
 * it, the wing's 0.79 m above [spec POSITION].
 */
const AERO: AeroData = {
  front_lift: 0,
  rear_lift: 0,
  drag: 0,
  // What drag the elements don't carry acts with the body's [spec WING_0 POSITION]
  dragCentreY: 0.18,
  wings: [
    // [spec WING_0 BODY: 1 × 2.24 m at 0°, YAW_CL_GAIN 0]
    pitchElement({ chordSpan: [1, 2.24], y: 0.18, z: -0.1, angleDeg: 0, heightRef: 'mean', cl: BODY_CL, cd: BODY_CD, yawGain: 0 }),
    // [spec WING_1 FRONT: 1 × 2.24 m at 4°, YAW_CL_GAIN −0.1]: the splitter, adjustable in the setup, reads its angle
    // plus the body's pitch from rest
    {
      name: 'FRONT_WING',
      area: 2.24,
      positionZ: 2.2,
      angleDeg: 4,
      heightRef: 'front',
      lutAOA_CL: FRONT_CL,
      lutAOA_CD: FRONT_CD,
      lutGH_CL_mult: atElement(FRONT_GH_CL, -0.315),
      lutGH_CD_mult: atElement(GH_CD, -0.315),
      lutYaw_CL_mult: yawTable(-0.1),
      dragY: -0.315,
    },
    // [spec WING_2 REAR: 1 × 2.21 m at 7°, YAW_CL_GAIN −0.1]; no ground-height tables
    {
      name: 'REAR_WING',
      area: 2.21,
      positionZ: -1.9,
      angleDeg: 7,
      heightRef: 'rear',
      lutAOA_CL: REAR_WING_CL,
      lutAOA_CD: REAR_WING_CD,
      lutGH_CL_mult: ONE,
      lutGH_CD_mult: ONE,
      lutYaw_CL_mult: yawTable(-0.1),
      dragY: 0.79,
    },
    // [spec WING_3 DIFFUSER: 1 × 2.21 m at 1°, YAW_CL_GAIN −0.05]
    pitchElement({ chordSpan: [1, 2.21], y: -0.31, z: -0.6, angleDeg: 1, heightRef: 'rear', cl: DIFFUSER_CL, cd: ZERO, ghCl: DIFFUSER_GH_CL, ghCd: GH_CD, yawGain: -0.05 }),
  ],
  wakeSensitivity: { damageDragMult: 0.18, frontLiftWakeMult: 1, diffuserDraftLiftMult: 1 },
  // A closed body, as the GT3s: a tow takes ≈ 25 % off its drag a car length behind another car, ≈ 14 % 30 m back
  // (aero-wake.ts `TOW_DRAG_CUT`)
  towDragMult: 1.15,
  front_target_height: FRONT_TARGET_HEIGHT,
  rear_target_height: REAR_TARGET_HEIGHT,
  floorOffsetY: FLOOR_Y,
  // The body's ground colliders: their undersides 0.315–0.32 m below the CG, from 2.25 m ahead of it to 1.53 m behind
  // [spec colliders.ini COLLIDER_0–2 CENTRE, SIZE]
  plank: { y: -0.315, frontZ: 2.25, rearZ: -1.525 },
  drsTransitionS: 0.25,
  drsCloseThrottle: 0.5,
  airDensity: 1.225,
};

/**
 * 0.30 m wide at the front, 0.31 m at the rear, R 0.34 / 0.355 m on a 0.2413 m rim radius [spec tyres.ini WIDTH,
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
  [15, 16, 20, 24, 26, 28, 32, 36, 40].map((p) => [p, Math.round(rate + perPsi * (p - staticPsi))]);

/** One of the data's slicks, on the values every compound shares; the compounds differ in grip, heat window and wear */
const slick = (o: {
  name: string;
  shortName: TyresCompoundData['shortName'];
  tyre_compound: PhysicsTyreCompound;
  /** [spec DY_REF, DX_REF] */
  mu: number;
  /** Grip against tread temperature (°C) [spec tcurve_*.lut, front and rear the same] */
  thermal: LutPoints;
  /** The curve's full span [derived] */
  optimal: [number, number];
  /** Grip (% of new) against km slid [spec WEAR_CURVE *_front.lut, the rear's the same] */
  wear: LutPoints;
}): TyresCompoundData => ({
  name: o.name,
  shortName: o.shortName,
  tyre_compound: o.tyre_compound,
  // Sliding under load wears in proportion [spec VIRTUALKM USE_LOAD]
  wear: { curve: o.wear, loadScaled: true },
  front: geometry(0.3, FRONT_RADIUS),
  rear: geometry(0.31, REAR_RADIUS),
  modelData: {
    // μ at the reference load and its fall with load [spec DY_REF, DX_REF, LS_EXPY, LS_EXPX, FZ0]
    Dy0: o.mu,
    Dx0: o.mu,
    lsExpY: 0.7884,
    lsExpX: 0.7984,
    Fz0: 3868,
    // A brush tyre on the mod's shape data: the peak slip angle [spec FRICTION_LIMIT_ANGLE], its growth with load and
    // with a soft tyre [spec FLEX_GAIN, PRESSURE_FLEX_GAIN], the fuller rising branch [spec XMU], the longitudinal
    // stiffness [spec CX_MULT] and the grip lost to sliding speed [spec SPEED_SENSITIVITY]; the friction circle (no
    // COMBINED_FACTOR in the data, Assetto Corsa's 2)
    curve: 'brush',
    curveFullness: 0.17,
    friction_limit_angle: 6.3,
    peakSlipLoadGain: 0.016,
    peakSlipPressureGain: 0.35,
    combinedExponent: 2,
    longStiffnessMult: 1.12,
    speedSensitivity: 0.002632,
    // Unused by a brush tyre (the magic-formula family's stiffness law)
    pKy2: 3.65,
    slip_ratio_limit: peakSlipRatio(6.3, 1.12),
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
    relaxationLengthX: 0.09872,
    relaxationLengthY: 0.09872,
    // 8 N + 0.000215 N·s²/m² per kN of load [spec ROLLING_RESISTANCE_0 / _1]
    rollingResistance: 0.008,
    rollingResistanceSpeedSq: 2.15e-7,
    // [spec ROLLING_RESISTANCE_SLIP]; no more past the peak slip, as the M6's [est]
    rollingResistanceSlipGain: 5.256,
    rollingResistanceSlipMax: 1,
    // [spec DAMP]
    verticalDamping: 500,
    // [spec BRAKE_DX_MOD]
    brakeDxMod: 0.09,
  },
  thermalData: {
    thermalPerformanceCurve: o.thermal,
    optimalTempC: o.optimal,
    // [spec THERMAL_FRONT / _REAR GRAIN_GAIN, GRAIN_GAMMA, BLISTER_GAIN, BLISTER_GAMMA]; the graining wears off as the
    // tread slides
    tread: { grainGain: 0.5, grainGamma: 1, blisterGain: 0.5, blisterGamma: 1, wearOffWithSlip: true },
    // As the AMG's slicks [est]: the data's heat constants are for another tyre model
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
    pressureSpringCurve: pressureSpring(272_675, 12_667, STATIC_PSI),
    // [spec PRESSURE_RR_GAIN]
    pressureRollingGain: 0.4,
    pressureGripSensitivity: 1.0,
    // 0.5 % of grip per psi off the ideal [spec PRESSURE_D_GAIN]
    pressureGripLossPerPsi: 0.005,
    // Set in the garage's 25 °C [est]. The data has no blankets: mid-window (at most 80 °C) after a formation lap, or
    // where the realism level warms them anyway, as the AMG's [est]
    coldRefC: 25,
    blanketC: Math.min(80, Math.round(0.5 * (o.optimal[0] + o.optimal[1]))),
  },
  camberData: {
    // [spec CAMBER_GAIN, DCAMBER_0, DCAMBER_1]
    camberGain: 0.133,
    contact_camber_c1: 1,
    contact_camber_c2: 40,
    dcamber0: 1.65,
    dcamber1: -14,
    dcamber0_x: 0,
    dcamber1_x: -6,
  },
  // The wider rear: its own reference load, load sensitivity, peak slip angle and its growth, relaxation, rolling
  // resistance, radial rate and camber gain [spec REAR]
  rearOverride: {
    modelData: {
      lsExpY: 0.8095,
      lsExpX: 0.8195,
      Fz0: 4045,
      friction_limit_angle: 6.26,
      slip_ratio_limit: peakSlipRatio(6.26, 1.12),
      peakSlipLoadGain: 0.0157,
      peakSlipPressureGain: 0.3,
      speedSensitivity: 0.002626,
      relaxationLengthX: 0.10243,
      relaxationLengthY: 0.10243,
      rollingResistanceSpeedSq: 2.21e-7,
      rollingResistanceSlipGain: 5.353,
    },
    pressureData: { pressureSpringCurve: pressureSpring(274_378, 12_774, STATIC_PSI) },
    camberData: { camberGain: 0.152 },
  },
});

/** Slick Soft [spec tyres.ini FRONT_1 / REAR_1]: μ 1.58, full grip from 70 to 85 °C */
const SOFT = slick({
  name: 'Slick Soft',
  shortName: 'S',
  tyre_compound: 'PhysicsTyreCompound_GT3_Soft',
  mu: 1.58,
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
  optimal: [70, 85],
  wear: [
    [0, 99.5],
    [0.72, 100],
    [1.44, 100],
    [4.8, 98],
    [12, 94],
    [19.2, 90],
    [28.8, 88],
  ],
});

/** Slick Medium, the data's default [spec tyres.ini COMPOUND_DEFAULT 2, FRONT_2 / REAR_2]: μ 1.57, full from 80 to 95 °C */
const MEDIUM = slick({
  name: 'Slick Medium',
  shortName: 'M',
  tyre_compound: 'PhysicsTyreCompound_GT3_Medium',
  mu: 1.57,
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
  optimal: [80, 95],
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
});

/** Slick Hard [spec tyres.ini FRONT_3 / REAR_3]: μ 1.56, full from 80 to 105 °C */
const HARD = slick({
  name: 'Slick Hard',
  shortName: 'H',
  tyre_compound: 'PhysicsTyreCompound_GT3_Hard',
  mu: 1.56,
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
  optimal: [80, 105],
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
});

/** The three slicks in their slots, and rain tyres on the Medium's carcass [est]: the mod has none */
const TYRES = {
  PhysicsTyreCompound_GT3_Soft: SOFT,
  PhysicsTyreCompound_GT3_Medium: MEDIUM,
  PhysicsTyreCompound_GT3_Hard: HARD,
  PhysicsTyreCompound_GT3_Intermediate: deriveRainCompound(MEDIUM, 'intermediate', 'PhysicsTyreCompound_GT3_Intermediate', 'Intermediate'),
  PhysicsTyreCompound_GT3_Wet: deriveRainCompound(MEDIUM, 'wet', 'PhysicsTyreCompound_GT3_Wet', 'Wet'),
} satisfies Partial<Record<PhysicsTyreCompound, TyresCompoundData>>;

/** Equivalent box 1.75 × 1.15 × 3.51 m [spec car.ini INERTIA, derived] */
const box = (a: number, b: number) => (MASS / 12) * (a * a + b * b);

/** The car as the mod's data has it, before its balance of performance (see `PORSCHE_911_RSR_CONFIG`) */
export const PORSCHE_911_RSR_DATA_CONFIG = {
  screenName: 'Porsche 911 RSR',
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
    // From the data's box: pitch 140, roll 484 and yaw 1698 kg·m² (a dynamic index k²/ab of 0.81)
    inertia: { pitch: box(1.15, 3.51), roll: box(1.75, 1.15), yaw: box(1.75, 3.51) },
    // [spec HUB_MASS]
    unsprungMassFront: FRONT_HUB_KG,
    unsprungMassRear: REAR_HUB_KG,
    // The tank sits 1.6 m ahead of the CG and 0.1 m below it, in the nose [spec FUELTANK POSITION]
    fuelTank: { y: -0.1, z: 1.6 },
    // [spec tyres.ini ANGULAR_INERTIA: the Medium's; the Soft's rear is 1.8]
    wheelInertiaFront: 1.6,
    wheelInertiaRear: 1.9,
    // 240° of rim lock each way on an 11.5:1 rack [spec STEER_LOCK, STEER_RATIO]
    maxRoadWheelDeg: 240 / 11.5,
    // Motorsport hydraulic rack, tie-rod and upright flex under lateral load, as the GT3s' [est]
    steerComplianceDegPerKN: 0.22,
    // The kingpin (WBTYRE_BOTTOM → WBTYRE_TOP) leans back 9.0° and meets the ground 42 mm ahead of the contact patch
    // [derived]
    ffbMechanicalTrailM: 0.042,
    // Speed-sensitive power steering on the 11.5:1 rack, as the GT3s' [est]
    powerSteering: { steeringRatio: 11.5, deadbandNm: 2, rampNm: 15, maxRatio: 1.4, speedFadeMs: [20 / 3.6, 80 / 3.6] },
    // Its downforce and 42 mm trail load the rack a little past the M6's: at the GT3s' 600 Nm a RISE lap's p98 reads
    // 0.63, over the class's other cars (0.57-0.62). Full force at 620 Nm puts it at 0.61, a 150 km/h corner at 0.78 and
    // parked at 30 % lock at 0.52 [est], on the mod's tyres; its balance of performance raises it with the grip (gt-bop.ts)
    ffbReferenceNm: 620,
    // The body's plan at barrier height, measured from porsche-911-rsr.glb (`scripts/cars/measure-car-plans.ts`): 4.59 m
    // long, 2.04 m wide
    bodyPlan: [[0.0, 2.26], [0.28, 2.26], [0.86, 2.01], [1.0, 1.82], [1.02, -1.62], [0.67, -2.26], [0.0, -2.33]],
    // Torsional stiffness between the axle structures: a steel unibody with a welded cage, as the M6's [est]
    chassisTorsion: { torsionalStiffnessNmPerDeg: 32_000, torsionalDampingNmsPerDeg: 270, frontRollInertiaShare: 0.48 },
  },
  engine: ENGINE,
  ers: ERS,
  performanceModes: { PSH: mode('PSH'), RAC: mode('RAC'), BAL: mode('BAL'), LIC: mode('LIC'), CHR: mode('CHR') },
  gearbox: GEARBOX,
  // 850 Nm clutch; the auto clutch bites at 1000 rpm and closes by 1600 [spec CLUTCH, AUTOCLUTCH]
  clutch: { maxTorqueNm: 850, biteRpm: 1000, lockRpm: 1600, antiStall: true },
  // Locking torque = preload + POWER / COAST × input torque [spec DIFFERENTIAL]
  differential: {
    type: 'LSD_Ramp',
    settings: { power: 0.3, coast: 0.6, preload: 100, friction_faces: 1, power_ramp_deg: 45, coast_ramp_deg: 45 },
    // Solid steel halfshafts with CV joints, as the GT3s' [est]
    halfshaft: { stiffnessNmPerRad: 11_500, dampingNmsPerRad: 31 },
  },
  // 3900 Nm at full pedal [spec brakes.ini MAX_TORQUE], 67 % of it on the fronts [setup]: the data's 64 % [spec
  // FRONT_SHARE] left too much on the rears of a car with no ABS braking into a corner (part braking near the limit slid
  // it 9-13°, the AMG under 4°; at 67 % it holds under 6°). Its full braking stays the data's (1.85 g from 162 km/h
  // against 1.86; at 68 % it fell to 1.66 there, the fronts locking first). The bias moves in 0.5 % steps in the
  // cockpit [spec COCKPIT_ADJUSTABLE, ADJUST_STEP], the setup's 55–70 % [spec setup.ini FRONT_BIAS]. The data has no
  // pad temperature curve: the pads grip the same at any heat. Iron discs [est]; 35 °C out of the garage, as the GT3s'.
  // No handbrake: a GTE car has none for the driver, and the class's other data (the 488 GTE's and Vantage GTE's from
  // the same modder, the GT3s', the GT-R GT1's) all carry 0. The data's 200 Nm [spec HANDBRAKE_TORQUE] isn't carried:
  // pulled at 90 km/h for 1.2 s it slowed the car 2.9 km/h more than coasting, where a car's working handbrake takes
  // 12 km/h or more (verify-handbrake), so it was nothing a handbrake is for
  brakes: {
    maxTorqueNm: 3900,
    front_bias: 0.67,
    handbrakeTorqueNm: 0,
    ebbStep: 0.005,
    brakeByWire: false,
    discMaterial: 'endurance-steel',
    padMuCurve: [
      [0, 1],
      [1200, 1],
    ],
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
 * `PORSCHE_911_RSR_DATA_CONFIG`, which the car's suite checks against the mod's files
 */
export const PORSCHE_911_RSR_CONFIG = withGtBop(PORSCHE_911_RSR_DATA_CONFIG, GT_BOP['porsche-911-rsr']);

/** The rear Soft's peak brake and drive slip as the tyre model reads them (`nominalPeakBrakeSlip`, `nominalPeakDriveSlip`) */
const PEAK_BRAKE_SLIP = 0.0892;
const PEAK_DRIVE_SLIP = 0.1086;
/** TC 1 is the data's loosest position, 20 % [spec traction_control.lut] */
const TC1_SHARE = tcOneShare(0.2, PEAK_DRIVE_SLIP);
const TC_LEVELS = tcLevelsForPeak(PEAK_DRIVE_SLIP, TC1_SHARE);

/**
 * Traction control at 10 % wheelspin by default, cycling at 200 Hz, off under 30 km/h [spec electronics.ini]; its
 * eleven switch positions run from 8 % to 20 % [spec traction_control.lut]. The driver's levels are on the one TC
 * scale every car shares (tc-levels.ts), from the Soft's peak drive slip: TC 1 the data's loosest position. The car is
 * new, with no switch positions of its own to keep, so the autopilot reads the same table. The car has no ABS (ABS
 * PRESENT 0): the ABS table, on the shared scale from the Soft's peak brake slip (abs-levels.ts), only feeds the
 * assisted presets and the autopilot, at the data's unused 12 % and 333 Hz. The lateral and rear-slide terms are the
 * GT3s' [est]
 */
export const PORSCHE_911_RSR_ELECTRONICS = {
  absLevels: [...ABS_LEVEL_PEAK_SHARE].reverse().map((share) => share * PEAK_BRAKE_SLIP),
  absDefault: 0.12,
  absRateHz: 333,
  tc1PeakShare: TC1_SHARE,
  tcLevels: TC_LEVELS,
  autopilotTcLevels: TC_LEVELS,
  tcDefault: 0.1,
  tcRateHz: 200,
  tcMinSpeedKmh: 30,
  tcLateralTightening: { gain: 0.055, exponent: 1.3, floor: 0.5 },
  tcDryRearSlide: { gain: 1.0, from: 0.65 },
};
