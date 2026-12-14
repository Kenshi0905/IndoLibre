/**
 * Vanwall Vandervell 680 vehicle data for `VehiclePhysics` (same data model as the f12026-car, see `F12026CarConfig`): a
 * 2023 Le Mans Hypercar with a naturally aspirated engine behind the driver (the data names no more of it), a six-speed
 * paddle-shift sequential box and rear-wheel drive.
 *
 * The numbers come from Yezhrod's Vanwall Vandervell 680, mapped onto this model:
 *  - [spec]     taken from the mod's data (car / engine / drivetrain / suspensions / tyres / aero / brakes /
 *               electronics / colliders / setup); the file and key are named where it helps
 *  - [derived]  computed from other values in this file
 *  - [est]      an estimate where this model needs a value the mod's data doesn't have
 *
 * No hybrid (the data has no ers.ini), turbo or ABS (electronics.ini has traction control only). Double wishbones at
 * both ends on linear springs with a heave spring on each axle, one slick, and five aero elements: a front splitter and
 * a diffuser that work in ground effect, a rear wing, the body, which only drags, and a dorsal fin. Its two last wings
 * (throttle, brake) carry no gain: they drive the pedal animations and are left out.
 *
 * Not carried: the tyres' heat flow (this sim's own model), the speed controller on the rear wing (a lone MULT on a
 * chain that starts at 0, as the game reads it: nothing), the diffuser's opening under 110 km/h (below), and the AI's
 * hints (ai.ini).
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
import { tcLevelsForPeak, tcOneShare } from '../tc-levels';
import { ABS_LEVEL_PEAK_SHARE } from '../abs-levels';

/** Driveline efficiency of this model; the wheel torque curve is divided by it for crank torque */
const DRIVELINE_EFFICIENCY = 0.92;

/**
 * Wheel torque curve (rpm → Nm) [spec power.lut]: 662 Nm at 5500 rpm, ≈ 475 kW (637 hp) at the wheels at 8750 rpm,
 * just under the 8850 rpm limiter. Past it the curve falls to nothing at 10 250
 */
const WHEEL_TORQUE: [number, number][] = [
  [0, 23],
  [250, 41.862],
  [500, 65.41],
  [750, 87.213],
  [1000, 117.738],
  [1250, 156.984],
  [1500, 209.312],
  [1750, 254.165],
  [2000, 300.887],
  [2250, 354.668],
  [2500, 397.693],
  [2750, 437.035],
  [3000, 473.984],
  [3250, 507.18],
  [3500, 535.922],
  [3750, 560.708],
  [4000, 582.15],
  [4250, 600.833],
  [4500, 617.66],
  [4750, 633.445],
  [5000, 648.107],
  [5250, 658.768],
  [5500, 662.402],
  [5750, 657.646],
  [6000, 647.703],
  [6250, 636.31],
  [6500, 625.924],
  [6750, 615.34],
  [7000, 602.707],
  [7250, 591.849],
  [7500, 579.983],
  [7750, 567.107],
  [8000, 554.351],
  [8250, 542.44],
  [8500, 530.976],
  [8750, 518.273],
  [9000, 501.404],
  [9250, 480.43],
  [9500, 374.004],
  [9750, 238.402],
  [10000, 114.853],
  [10250, 0],
];

/** Crank power (kW) at the curve's points [derived]: ≈ 516 kW (692 hp) at 8750 rpm */
const POWER_CURVE: LutPoints = WHEEL_TORQUE.map(([rpm, nm]) => [rpm, ((nm / DRIVELINE_EFFICIENCY) * rpm * Math.PI) / 30 / 1000]);

const ENGINE = {
  powerCurve: POWER_CURVE,
  // Linear overrun torque, 80 Nm at 8900 rpm, from the 2500 rpm idle [spec COAST_REF, NON_LINEARITY 0]
  coastCurve: [
    [0, 0],
    [2500, 0],
    [8900, 80],
    [9345, 85.5625],
  ] as LutPoints,
  // A linear pedal [spec throttle.lut]
  throttleResponseCurve: [
    [0, 0],
    [1, 1],
  ] as LutPoints,
  // Throttle and intake filling, as the JS P4's [est]
  torqueResponseS: { rise: 0.03, fall: 0.02 },
  // [spec MINIMUM]
  idleRpm: 2500,
  // Engine 0.0357 + gearbox 0.018 [spec engine.ini / drivetrain.ini INERTIA]
  inertia: 0.0537,
  // 250 Hz limiter: the cut lasts one cycle [spec LIMITER_HZ]
  limiterCutS: 0.004,
  // A tenth of a change in air density reaches the torque [spec ALTITUDE_SENSITIVITY]
  airDensitySensitivity: 0.1,
};

const NONE: LutPoints = [
  [0, 0],
  [10_000, 0],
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

/** The data's ratios [spec drivetrain.ini GEARS] */
const RATIOS = [2.846, 2.2, 1.975, 1.625, 1.421, 1.272];

/**
 * Six-speed paddle-shift sequential on a 2.625 final drive [spec drivetrain.ini]: ≈ 157 km/h in first and 358 km/h in
 * sixth at the 8850 rpm limiter, past where power and drag stop it. 50 ms between gears going up, the ignition cut for
 * 60 ms [spec CHANGE_UP_TIME, AUTO_CUTOFF_TIME]
 */
const GEARBOX = {
  ratios: RATIOS,
  reverse: 3,
  finalDrive: 2.625,
  shiftTimeS: 0.06,
  // [spec CHANGE_DN_TIME]
  downshiftTimeS: 0.1,
  // As the JS P4's [est]
  shiftTorqueFraction: 0.1,
  upshiftNeutralS: 0.05,
  upshiftCutS: 0.06,
  // Down: 100 ms between gears with the control unit's 90 % blip, risen in 20 ms; the clutch let out from 50 ms and home
  // at 130 [spec CHANGE_DN_TIME, DOWNSHIFT_PROFILE, AUTOBLIP (ELECTRONIC=1, LEVEL 0.9)]. No down-shift protection: a gear
  // may land up to the engine's 9700 rpm damage line, 850 rpm over the limiter [spec engine.ini DAMAGE RPM_THRESHOLD]
  downshift: { neutralS: 0.1, clutchReleaseS: 0.05, clutchHomeS: 0.13, blip: { level: 0.9, riseS: 0.02 }, overRevRpm: 850 },
  efficiency: DRIVELINE_EFFICIENCY,
  gears: {
    // [spec LIMITER]
    redline_rpm: 8850,
    // [spec AUTO_SHIFTER UP]
    upshift_rpm: 8000,
    // [spec AUTO_SHIFTER DOWN]
    downshift_rpm: 5700,
    // Into a braking zone the auto box clicks down while the lower gear lands under 8200 rpm, where the power is within
    // 1 % of its peak [est]
    brake_downshift_rpm: 8200,
  },
};

/** The setup's gear sets on the one final drive [spec setup.ini GEAR_SET_0..2, USE_GEARSET 1] */
const GEAR_SETS = [
  { label: 'Default', ratios: RATIOS, reverse: 3, finalDrive: 2.625 },
  { label: 'High Speed', ratios: [2.846, 2.2, 1.833, 1.6, 1.388, 1.222], reverse: 3, finalDrive: 2.625 },
  { label: 'Le Mans', ratios: [2.846, 2.2, 1.833, 1.555, 1.35, 1.181], reverse: 3, finalDrive: 2.625 },
];

const damper = (slow_bump: number, fast_bump: number, slow_rebound: number, fast_rebound: number): DamperSettingsUnits => ({
  slow_bump,
  fast_bump,
  slow_rebound,
  fast_rebound,
});

const NO_DAMPER = damper(0, 0, 0, 0);

const MASS = 1110;
const WHEELBASE = 2.922;
/** Share of the sprung weight on the front axle [spec CG_LOCATION] */
const FRONT_WEIGHT = 0.48;
/** Hub masses [spec HUB_MASS] */
const HUB_FRONT_KG = 38;
const HUB_REAR_KG = 40;
/** Sprung load on a front / rear spring at static ride (N): the car less its hubs [derived] */
const SPRUNG_KG = MASS - 2 * HUB_FRONT_KG - 2 * HUB_REAR_KG;
const FRONT_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * FRONT_WEIGHT) / 2;
const REAR_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * (1 - FRONT_WEIGHT)) / 2;
/** Tyre radial rate at the static pressure [spec RATE, PRESSURE_STATIC] and its gain per psi [spec PRESSURE_SPRING_GAIN] */
const TYRE_RATE = 355_500;
const TYRE_RATE_PER_PSI = 8000;
const STATIC_PSI = 25;
const IDEAL_PSI = 30;
/** The tyres' radial rate at the ideal pressure they run at hot (N/m) [spec, derived] */
const HOT_TYRE_RATE = TYRE_RATE + TYRE_RATE_PER_PSI * (IDEAL_PSI - STATIC_PSI);
/** The heave springs [spec HEAVE_FRONT / HEAVE_REAR] */
const FRONT_HEAVE = { springRate: 120_000, rodLength: 0.02, packerRange: 0.1, bumpStopUp: 0.06 };
const REAR_HEAVE = { springRate: 150_000, rodLength: 0.005, packerRange: 0.07, bumpStopUp: 0.05 };
/**
 * The mod measures its stops from the suspension's design position, with the springs (corner and heave) working on
 * their rod lengths (`mod-suspension.ts`): at static ride the fronts sit 1.8 mm into it and the rears 13.2 mm, so the
 * stops are these far from static [spec ROD_LENGTH, PACKER_RANGE, BUMPSTOP_UP / DN; derived]
 */
const FRONT_STOPS = modCornerStops({
  staticLoadN: FRONT_STATIC_LOAD_N,
  springRate: 80_000,
  rodLength: 0.01,
  packerRange: 0.06,
  bumpStopUp: 0.055,
  bumpStopDn: 0.055,
  heave: FRONT_HEAVE,
});
const REAR_STOPS = modCornerStops({
  staticLoadN: REAR_STATIC_LOAD_N,
  springRate: 70_000,
  rodLength: 0.002,
  packerRange: 0.07,
  bumpStopUp: 0.05,
  bumpStopDn: 0.05,
  heave: REAR_HEAVE,
});
const mm = (m: number) => Number(m.toFixed(4));

/**
 * Double wishbones front and rear on linear springs, with a heave spring on each axle, anti-roll bars, packers, bump
 * stops and two-stage dampers [spec suspensions.ini], the stops at their distance from static ride (above). The fronts
 * meet their packers 48 mm up and their bump stops 53 mm up; the rears their bump stops first, 37 mm up, then their
 * packers at 55, all at BUMP_STOP_RATE; the fronts droop 57 mm to their stop, the rears 63 mm. The heave springs carry
 * their share from static ride and stiffen 10 kN/m per metre; their first stops are 58 mm (the front's bump stop) and 37
 * mm (the rear's) up. Hardpoints are [x inboard, y up, z forward] from the wheel centre [spec]. Camber gain and
 * roll-centre heights are what the kinematic solver gives on them at static [derived].
 */
const SUSPENSIONS: SuspensionsData = {
  front: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // [spec STATIC_CAMBER]
    staticCamber: -3,
    camberGainKinematic: -11,
    // [spec SPRING_RATE, PROGRESSIVE_SPRING_RATE 0]
    springs: { wheel_rate: 80_000, helper_rate: 0, helper_range: 0 },
    // In contact from static ride, stiffening 10 kN/m per metre; its first stop, the bump stop, at its own rate [spec
    // HEAVE_FRONT SPRING_RATE, PROGRESSIVE_SPRING_RATE, BUMPSTOP_UP, PACKER_RANGE, BUMP_STOP_RATE]
    heave: {
      rate: FRONT_HEAVE.springRate,
      gap: 0,
      packerGap: mm(Math.min(FRONT_STOPS.heavePackerGapM, FRONT_STOPS.heaveBumpStopGapM)),
      packerRate: 250_000,
      progressiveRate: 10_000,
    },
    // The packers, then the bump stop, both at BUMP_STOP_RATE [spec PACKER_RANGE, BUMPSTOP_UP, BUMP_STOP_RATE]
    bumpStop: {
      range: mm(Math.min(FRONT_STOPS.packerGapM, FRONT_STOPS.bumpStopGapM)),
      rate: 150_000,
      progression: 0,
      hardStop: { range: mm(Math.max(FRONT_STOPS.packerGapM, FRONT_STOPS.bumpStopGapM)), rate: 150_000 },
    },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(FRONT_STOPS.droopM),
    rollCentreHeight: 0.0507,
    // [spec ARB FRONT]
    arb: 130_000,
    // As the JS P4's [est]
    camberComplianceDegPerKN: 0.035,
    hardpoints: [
      [0.4488, 0.11955, 0.0813],
      [0.448, 0.10824, -0.18343],
      [0.4836, -0.1449, 0.07665],
      [0.47867, -0.1496, -0.2252],
      [0.1393, 0.12335, -0.024131],
      [0.08018, -0.15867, 0.01136],
      [0.4488, 0.11955, 0.1004],
      [0.1393, 0.12335, 0.11826],
    ],
  },
  rear: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // [spec STATIC_CAMBER]
    staticCamber: -2.1,
    camberGainKinematic: -18,
    // [spec SPRING_RATE, PROGRESSIVE_SPRING_RATE 0]
    springs: { wheel_rate: 70_000, helper_rate: 0, helper_range: 0 },
    // In contact from static ride, stiffening 10 kN/m per metre; its first stop, the bump stop [spec HEAVE_REAR
    // SPRING_RATE, PROGRESSIVE_SPRING_RATE, BUMPSTOP_UP, PACKER_RANGE, BUMP_STOP_RATE]
    heave: {
      rate: REAR_HEAVE.springRate,
      gap: 0,
      packerGap: mm(Math.min(REAR_STOPS.heavePackerGapM, REAR_STOPS.heaveBumpStopGapM)),
      packerRate: 150_000,
      progressiveRate: 10_000,
    },
    // The bump stop, then the packers, both at BUMP_STOP_RATE [spec BUMPSTOP_UP, PACKER_RANGE, BUMP_STOP_RATE]
    bumpStop: {
      range: mm(Math.min(REAR_STOPS.packerGapM, REAR_STOPS.bumpStopGapM)),
      rate: 140_000,
      progression: 0,
      hardStop: { range: mm(Math.max(REAR_STOPS.packerGapM, REAR_STOPS.bumpStopGapM)), rate: 140_000 },
    },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(REAR_STOPS.droopM),
    rollCentreHeight: 0.0454,
    // [spec ARB REAR]
    arb: 35_000,
    // As the JS P4's [est]
    camberComplianceDegPerKN: 0.035,
    latToeComplianceDegPerKN: 0.02,
    longToeComplianceDegPerKN: 0.015,
    hardpoints: [
      [0.5819, 0.01368, 0.2359],
      [0.64303, 0.02113, -0.24558],
      [0.5819, -0.13553, 0.2359],
      [0.64303, -0.13, -0.24557],
      [0.14689, 0.0445, 0.068],
      [0.1373, -0.13, 0.011],
      [0.64303, -0.0406, -0.24557],
      [0.14689, -0.0234, -0.1505],
    ],
  },
  dampers_controller: {
    front: {
      // [spec DAMP_BUMP, DAMP_FAST_BUMP, DAMP_REBOUND, DAMP_FAST_REBOUND, DAMP_FAST_*THRESHOLD]
      base: damper(5000, 2400, 5000, 4000),
      // [spec HEAVE_FRONT DAMP_*]
      heave: damper(3900, 1220, 6560, 3140),
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.1,
      fastReboundThresholdMs: 0.1,
      heaveFastThresholdMs: 0.088,
      heaveFastReboundThresholdMs: 0.18,
    },
    rear: {
      base: damper(8200, 3000, 6200, 4000),
      // [spec HEAVE_REAR DAMP_*]
      heave: damper(3900, 1220, 6560, 2900),
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.1,
      fastReboundThresholdMs: 0.1,
      heaveFastThresholdMs: 0.088,
      heaveFastReboundThresholdMs: 0.18,
    },
  },
};

/** Tyre radius, the same front and rear [spec tyres.ini RADIUS] */
const TYRE_RADIUS = 0.3525;
/** The ride-height pickups' level, 0.205 m below the CG at both ends [spec car.ini RIDE PICKUP_FRONT_HEIGHT / _REAR_] */
const PICKUP_Y = -0.205;
/**
 * The body's height at each axle is the tyre's loaded radius less the wheel centre's height in the body frame (BASEY
 * 0.096 m above the CG at the front, 0.086 m at the rear, plus the static offset): 0.248 m at the front, 0.246 m at the
 * rear, so the CG, 48 % of the weight forward, rides 0.247 m up [spec BASEY, RADIUS; derived]. The pickups sit 43 / 41
 * mm off the ground at rest.
 */
const FRONT_BODY_HEIGHT = modBodyHeightM(TYRE_RADIUS, (FRONT_STATIC_LOAD_N + HUB_FRONT_KG * 9.81) / HOT_TYRE_RATE, 0.096, FRONT_STOPS.staticOffsetM);
const REAR_BODY_HEIGHT = modBodyHeightM(TYRE_RADIUS, (REAR_STATIC_LOAD_N + HUB_REAR_KG * 9.81) / HOT_TYRE_RATE, 0.086, REAR_STOPS.staticOffsetM);
const CG_HEIGHT = Number((FRONT_BODY_HEIGHT + (REAR_BODY_HEIGHT - FRONT_BODY_HEIGHT) * (1 - FRONT_WEIGHT)).toFixed(4));
const FRONT_TARGET_HEIGHT = Number((FRONT_BODY_HEIGHT + PICKUP_Y).toFixed(4));
const REAR_TARGET_HEIGHT = Number((REAR_BODY_HEIGHT + PICKUP_Y).toFixed(4));
/** The body's pitch at rest (deg, + nose down) [derived] */
const STATIC_RAKE_DEG = (Math.asin((REAR_TARGET_HEIGHT - FRONT_TARGET_HEIGHT) / WHEELBASE) * 180) / Math.PI;
/** The axles' distance from the CG (m) [spec WHEELBASE, CG_LOCATION] */
const FRONT_AXLE_Z = WHEELBASE * (1 - FRONT_WEIGHT);
const REAR_AXLE_Z = -WHEELBASE * FRONT_WEIGHT;

// ---------------------------------------------------------------------------
// Aero [spec aero.ini, the wing_*.lut and height_*.lut files]: each element's CHORD × SPAN, POSITION and ANGLE, its
// tables × CL_GAIN / CD_GAIN
// ---------------------------------------------------------------------------

/** A table's values × a gain (CL_GAIN / CD_GAIN) */
const gain = (lut: LutPoints, k: number): LutPoints => lut.map(([x, v]) => [x, Number((v * k).toFixed(4))]);
/** A table moved along its axis */
const shiftX = (lut: LutPoints, dx: number): LutPoints => lut.map(([x, v]) => [Number((x + dx).toFixed(4)), v]);
/** YAW_CL_GAIN as a table: CL × (1 + gain · |yaw| in radians), at the slide angles the car meets (|deg| → ×) */
const yawTable = (yawGain: number): LutPoints =>
  [0, 2, 5, 10, 20, 30].map((deg) => [deg, Number(Math.max(0, 1 + (yawGain * deg * Math.PI) / 180).toFixed(4))]);
/**
 * The floor element reads its angle as the body's rake, which the mod's diffuser reads as its ANGLE plus the body's pitch
 * from rest: its table shifts by the rake at rest less the angle it is folded in at
 */
const toRake = (lut: LutPoints, angleDeg: number): LutPoints => shiftX(lut, STATIC_RAKE_DEG - angleDeg);
/**
 * An element's ground-height table against the ride height this model reads it at: the element's own height is the
 * pickups' plane at its POSITION (that plane tilts with the rake) plus its height above that plane [spec POSITION,
 * derived], so its table moves by the difference at rest. `ref`: the axle whose ride height it reads
 */
const atOwnHeight = (lut: LutPoints, y: number, z: number, ref: 'front' | 'rear'): LutPoints => {
  const slope = (REAR_TARGET_HEIGHT - FRONT_TARGET_HEIGHT) / WHEELBASE;
  const own = y - PICKUP_Y - slope * (z - (ref === 'front' ? FRONT_AXLE_Z : REAR_AXLE_Z));
  return shiftX(lut, -own);
};

/** All four lifting elements and the fin share one plan area: CHORD 1 × SPAN 1.6504 m [spec aero.ini] */
const SPAN = 1.6504;

/**
 * The diffuser's angle: its speed controller adds 20° up to 30 km/h, 10° at 60 and 2° from 110 km/h on, onto its 0° ANGLE
 * [spec DYNAMIC_CONTROLLER_0 COMBINATOR ADD, wing_controller_speed.lut]. It is folded in at the 2° it holds at racing
 * speed: under 110 km/h, where it opens, the aero barely loads the car
 */
const DIFFUSER_ANGLE_DEG = 2;

/** The fin: CHORD 1.701 × SPAN 0.501 m, 1.061 m behind the CG [spec FIN_0] */
const FIN_AREA = 1.701 * 0.501;
const FIN_Z = -1.061;

/**
 * The fin's drag as the car slides: CD 2.2 side on, 0 straight [spec fin_AOA_CD.lut, CD_GAIN 1]. As this model's
 * element, a drag that the body's yaw sets (as the M6's side fins)
 */
const finDrag = (): WingData => ({
  name: 'VENTURI_FLOOR',
  area: FIN_AREA,
  positionZ: FIN_Z,
  angleDeg: 0,
  heightRef: 'mean',
  lutAOA_CL: [
    [-10, 0],
    [10, 0],
  ],
  lutAOA_CD: [
    [-10, 2.2],
    [10, 2.2],
  ],
  lutGH_CL_mult: [
    [0, 1],
    [1, 1],
  ],
  lutGH_CD_mult: [
    [0, 1],
    [1, 1],
  ],
  lutYaw_CL_mult: [
    [0, 1],
    [90, 1],
  ],
  lutYaw_CD_mult: [
    [0, 0],
    [90, 1],
  ],
  dragY: 0.501,
});

/**
 * Splitter, diffuser and rear wing with the mod's angle-of-attack and ground-height tables, their gains folded in [spec
 * aero.ini]; the body's drag as a constant (CD 0.31 × CD_GAIN 1.3 on 1.65 m², no lift). The splitter (4°) and
 * diffuser read the ground at their own heights, 0.6 / 0.4 mm below the pickups at rest, so their tables move by that;
 * the rear wing (4°) has no ground-height table. At rest the splitter reads 1.07 of its table, the diffuser 0.95. At
 * racing speed CL·A ≈ 3.44 m² (splitter 1.17, diffuser 1.38, rear wing 0.89), 47 % of it on the front axle, for CD·A ≈
 * 0.89 m².
 *
 * The fin [spec FIN_0]: its side force rises 0.67 CL per 6° of slide (fin_AOA_CL.lut), flat to 10° and gone by 40°. This
 * model's side force is the body's, linear in the slide: it takes the fin's slope (0.852 m² × 6.4 per radian) at the
 * fin's position [derived]. Past 6° of slide it overstates the fin's force, more as the slide grows.
 */
const AERO: AeroData = {
  front_lift: 0,
  rear_lift: 0,
  // [spec WING_0 CD_GAIN 1.3, CHORD × SPAN, wing_body_AOA_CD.lut 0.31 at 0°; CL_GAIN 0]
  drag: Number((0.31 * 1.3 * SPAN).toFixed(4)),
  // [spec WING_0 POSITION]
  dragCentreY: 0.21,
  sideForceSlopeArea: Number(((FIN_AREA * 0.67) / ((6 * Math.PI) / 180)).toFixed(3)),
  sideForcePosZ: FIN_Z,
  wings: [
    {
      name: 'FRONT_WING',
      // [spec WING_1 FRONT: POSITION, ANGLE 4 (the setup's 0–6 in 1° steps); CL_GAIN 1.2, CD_GAIN 1.05]
      area: SPAN,
      positionZ: 2.101,
      angleDeg: 4,
      heightRef: 'front',
      lutAOA_CL: gain(
        [
          [-10, -0.02],
          [-2, 0.3],
          [0, 0.36],
          [4, 0.55],
          [6, 0.6],
          [8, 0.55],
          [10, 0.01],
        ],
        1.2
      ),
      lutAOA_CD: gain(
        [
          [-10, 0],
          [-2, 0.015],
          [0, 0],
          [2, 0.01],
          [5, 0.02],
          [8, 0.06],
          [10, 0.09],
          [12, 0.12],
          [14, 0.15],
        ],
        1.05
      ),
      // [spec height_front_cl.lut, height_front_cd.lut]
      lutGH_CL_mult: atOwnHeight(
        [
          [0, 0],
          [0.025, 1.15],
          [0.055, 1.02],
          [0.065, 1],
          [0.075, 1],
          [0.0854, 1],
          [0.095, 1],
          [0.105, 0.95],
          [0.115, 0.9],
          [0.13, 0.8],
          [0.14, 0.7],
        ],
        -0.206,
        2.101,
        'front'
      ),
      lutGH_CD_mult: atOwnHeight(
        [
          [0, 0.99],
          [0.01, 0.996],
          [0.052, 0.998],
          [0.065, 0.999],
          [0.0764, 1],
          [0.0884, 1.002],
          [0.09, 1.004],
        ],
        -0.206,
        2.101,
        'front'
      ),
      // [spec YAW_CL_GAIN]
      lutYaw_CL_mult: yawTable(-0.07),
      dragY: -0.206,
    },
    {
      name: 'VENTURI_FLOOR',
      // [spec WING_3 DIFFUSER: POSITION, ANGLE 0 + its controller (above); CL_GAIN 0.98, CD_GAIN 1.04]
      area: SPAN,
      positionZ: -0.501,
      angleDeg: DIFFUSER_ANGLE_DEG,
      heightRef: 'rear',
      lutAOA_CL: toRake(
        gain(
          [
            [-10, -0.1],
            [-2, 0.4],
            [0, 0.8],
            [2, 0.9],
            [8, 0.8],
            [10, 0.65],
            [12, 0.6],
            [14, 0.5],
            [16, 0.4],
            [20, 0.3],
            [24, 0],
            [26, 0],
          ],
          0.98
        ),
        DIFFUSER_ANGLE_DEG
      ),
      lutAOA_CD: toRake(
        gain(
          [
            [-10, 0],
            [0, 0],
            [1, 0.01],
            [3, 0.03],
            [5, 0.05],
            [8, 0.08],
            [10, 0.1],
            [30, 0.1],
          ],
          1.04
        ),
        DIFFUSER_ANGLE_DEG
      ),
      // [spec height_diffuser_cl.lut, height_diffuser_cd.lut]
      lutGH_CL_mult: atOwnHeight(
        [
          [0, 0],
          [0.015, 0],
          [0.03, 0.9],
          [0.04, 0.95],
          [0.06, 0.95],
          [0.08, 0.9],
          [0.1, 0.8],
          [0.12, 0.6],
          [0.14, 0.4],
        ],
        -0.206,
        -0.501,
        'rear'
      ),
      lutGH_CD_mult: atOwnHeight(
        [
          [0, 0.97],
          [0.005, 0.99],
          [0.01, 0.994],
          [0.02, 0.998],
          [0.03, 1],
          [0.04, 1.002],
          [0.05, 1.004],
          [0.06, 1.006],
        ],
        -0.206,
        -0.501,
        'rear'
      ),
      lutYaw_CL_mult: yawTable(-0.061),
      dragY: -0.206,
    },
    {
      name: 'REAR_WING',
      // [spec WING_2 REAR: POSITION, ANGLE 4 (the setup's 1–10 in 1° steps); CL_GAIN 1, CD_GAIN 1.15; no ground-height
      // table]
      area: SPAN,
      positionZ: -1.801,
      angleDeg: 4,
      heightRef: 'rear',
      lutAOA_CL: [
        [-10, -0.18],
        [-2, 0.04],
        [0, 0.48],
        [2, 0.51],
        [3, 0.53],
        [4, 0.54],
        [6, 0.545],
        [8, 0.555],
        [10, 0.555],
        [12, 0.555],
        [14, 0.54],
      ],
      lutAOA_CD: gain(
        [
          [-10, 1],
          [-2, 0.0225],
          [0, 0.025],
          [2, 0.035],
          [3, 0.06],
          [4, 0.085],
          [6, 0.1],
          [8, 0.12],
          [10, 0.14],
          [12, 0.16],
          [14, 0.18],
          [16, 0.21],
          [18, 0.25],
          [20, 0.3],
        ],
        1.15
      ),
      lutGH_CL_mult: [
        [0, 1],
        [2, 1],
      ],
      lutGH_CD_mult: [
        [0, 1],
        [2, 1],
      ],
      lutYaw_CL_mult: yawTable(-0.051),
      dragY: 0.61,
    },
    finDrag(),
  ],
  // A closed body: a tow takes ≈ 25 % off its drag a car length behind, ≈ 14 % 30 m back (aero-wake.ts `TOW_DRAG_CUT`)
  towDragMult: 1.15,
  front_target_height: FRONT_TARGET_HEIGHT,
  rear_target_height: REAR_TARGET_HEIGHT,
  // The floor plane at the pickups' level [spec RIDE, derived]
  floorOffsetY: -(CG_HEIGHT - 0.5 * (FRONT_TARGET_HEIGHT + REAR_TARGET_HEIGHT)),
  // The body's ground collider: a skid 1.85 m wide, its underside 0.12 m below the CG, from 2.4 m ahead of it to 1.6 m
  // behind [spec colliders.ini COLLIDER_0 CENTRE, SIZE]
  plank: { y: -0.12, frontZ: 2.4, rearZ: -1.6 },
  drsTransitionS: 0.25,
  drsCloseThrottle: 0.5,
  airDensity: 1.225,
};

/**
 * 0.32 m wide on R 0.3525 at both ends, rims R 0.2413 [spec tyres.ini WIDTH, RADIUS, RIM_RADIUS]; the radius grows
 * 0.0022 mm per rad/s of spin, ≈ 0.4 mm at 250 km/h [spec RADIUS_ANGULAR_K]
 */
const geometry = (): TyreGeometry => ({
  width: 0.32,
  radius: TYRE_RADIUS,
  rimRadius: 0.2413,
  verticalRateScale: 1,
  radiusGrowthPerRadS: 2.2e-6,
});

/** Slip ratio at the peak of the drive force: tan(FRICTION_LIMIT_ANGLE) / CX_MULT of theoretical slip [derived] */
const peakSlipRatio = (frictionLimitDeg: number, cxMult: number) => {
  const theoretical = Math.tan((frictionLimitDeg * Math.PI) / 180) / cxMult;
  return Number((theoretical / (1 - theoretical)).toFixed(4));
};

/** Radial stiffness against inflation (psi gauge → N/m): RATE at the static pressure + PRESSURE_SPRING_GAIN per psi [spec] */
const PRESSURE_SPRING: LutPoints = [15, 20, 25, 30, 35, 40].map((p) => [p, Math.round(TYRE_RATE + TYRE_RATE_PER_PSI * (p - STATIC_PSI))]);

/** Peak μ against load (N), the same front and rear [spec DY_CURVE tyre_dy.lut, DX_CURVE tyre_dx.lut] */
const DY_CURVE: LutPoints = [
  [0, 2.1351],
  [3000, 1.7711],
  [6000, 1.4735],
  [9000, 1.2402],
  [12000, 1.0585],
  [15000, 0.9437],
  [18000, 0.8582],
  [21000, 0.7938],
  [24000, 0.7415],
];
const DX_CURVE: LutPoints = [
  [0, 2.0278],
  [3000, 1.7374],
  [6000, 1.4999],
  [9000, 1.3137],
  [12000, 1.1687],
  [15000, 1.0771],
  [18000, 1.0089],
  [21000, 0.9575],
  [24000, 0.9156],
];

/**
 * The "Dry" slick, the data's one compound, the same front and rear [spec tyres.ini FRONT / REAR]: its peak μ against
 * load from the mod's tables, 1.77 sideways and 1.74 along the tyre at 3000 N, 1.47 / 1.50 at FZ0 (6000 N), 1.06 / 1.17
 * at 12 000 N [spec DY_CURVE, DX_CURVE]. A brush tyre on the mod's shape data: it peaks at 6.4° of slip angle, the peak
 * growing 2 % per FZ0 of load, and holds 85 % past it [spec]. Grip against tread temperature from its curve, full from 75
 * to 90 °C [spec tyre_tcurve.lut]; heat capacities and cooling are the JS P4's [est]: the data's thermal constants are
 * for another tyre model. Wear against distance slid from its curve [spec tyre_wear.lut], 88 % at 36 on its table.
 */
const DRY: TyresCompoundData = {
  name: 'Dry',
  shortName: 'M',
  tyre_compound: 'PhysicsTyreCompound_Proto_Medium',
  // Sliding under load wears in proportion, counted per 2000 N of it, as the JS P4's [spec VIRTUALKM USE_LOAD]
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
    loadRefN: 2000,
  },
  front: geometry(),
  rear: geometry(),
  modelData: {
    // The tables at FZ0, and the power law through them that they replace [spec FZ0, DY_CURVE, DX_CURVE; derived]
    Dy0: 1.4735,
    Dx0: 1.4999,
    lsExpY: Number((1 + Math.log(1.0585 / 1.7711) / Math.log(4)).toFixed(4)),
    lsExpX: Number((1 + Math.log(1.1687 / 1.7374) / Math.log(4)).toFixed(4)),
    Fz0: 6000,
    dyCurve: DY_CURVE,
    dxCurve: DX_CURVE,
    // A brush tyre, on the mod's own shape data: the peak slip angle [spec FRICTION_LIMIT_ANGLE], its growth with load
    // and with a soft tyre [spec FLEX_GAIN, PRESSURE_FLEX_GAIN], the fuller rising branch [spec XMU], the longitudinal
    // stiffness [spec CX_MULT], the grip lost to sliding speed [spec SPEED_SENSITIVITY] and the combined slip's
    // exponent [spec COMBINED_FACTOR]
    curve: 'brush',
    curveFullness: 0.2,
    friction_limit_angle: 6.4,
    peakSlipLoadGain: 0.02,
    peakSlipPressureGain: 0.75,
    combinedExponent: 2.21,
    longStiffnessMult: 1.2,
    speedSensitivity: 0.001,
    // Unused by a brush tyre (the magic-formula family's stiffness law)
    pKy2: 3.65,
    slip_ratio_limit: peakSlipRatio(6.4, 1.2),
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
    relaxationLengthX: 0.085,
    relaxationLengthY: 0.085,
    // 10 N + 0.0004 N·s²/m² per kN of load [spec ROLLING_RESISTANCE_0 / _1]
    rollingResistance: 0.01,
    rollingResistanceSpeedSq: 4e-7,
    // [spec ROLLING_RESISTANCE_SLIP]; no more past the peak slip, as the JS P4's [est]
    rollingResistanceSlipGain: 0.25,
    rollingResistanceSlipMax: 1,
    // [spec DAMP]
    verticalDamping: 650,
    // [spec BRAKE_DX_MOD]
    brakeDxMod: 0.02,
  },
  thermalData: {
    // Grip against tread temperature (°C) [spec tyre_tcurve.lut, front and rear]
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
    // The curve's full span [spec]
    optimalTempC: [75, 90],
    // [spec GRAIN_GAIN / GRAIN_GAMMA, BLISTER_GAIN / BLISTER_GAMMA]; the graining wears off as the tread slides
    tread: { grainGain: 0.05, grainGamma: 1, blisterGain: 0.05, blisterGamma: 1, wearOffWithSlip: true },
    // As the JS P4's slicks [est]
    surfaceHeatCapacity: 1800,
    coreHeatCapacity: 11000,
    slipHeatShare: 0.35,
    hysteresis: 0.0072,
    surfaceToCore: 40,
    surfaceCooling: [5, 0.6],
    coreCooling: [4, 0.1],
    thermalVerticalK: -0.001,
    thermalVerticalRefC: 85,
    pressureHeat: { slipGain: 0.5, crownGain: 0.05 },
  },
  pressureData: {
    // [spec PRESSURE_IDEAL]
    optimalPsi: IDEAL_PSI,
    // [spec PRESSURE_STATIC]: set cold, it reaches the ideal hot
    setPsi: STATIC_PSI,
    pressureSpringCurve: PRESSURE_SPRING,
    // [spec PRESSURE_RR_GAIN]
    pressureRollingGain: 0.5,
    pressureGripSensitivity: 1.0,
    // 0.3 % of grip per psi off the ideal [spec PRESSURE_D_GAIN]
    pressureGripLossPerPsi: 0.003,
    // Out of the data's 84 °C blankets [spec tyres.ini ADDITIONAL1 BLANKETS_TEMP]
    coldRefC: 84,
  },
  camberData: {
    // [spec CAMBER_GAIN, DCAMBER_0, DCAMBER_1]; no DCAMBER_LUT
    camberGain: 0.11,
    contact_camber_c1: 1,
    contact_camber_c2: 40,
    dcamber0: 1.8,
    dcamber1: -14,
    dcamber0_x: 0,
    dcamber1_x: -6,
  },
};

/** The dry tyre in all three dry slots, and rain tyres on its carcass [est]: the mod has none */
const TYRES = {
  PhysicsTyreCompound_Proto_Medium: DRY,
  PhysicsTyreCompound_Proto_Intermediate: deriveRainCompound(DRY, 'intermediate', 'PhysicsTyreCompound_Proto_Intermediate', 'Intermediate'),
  PhysicsTyreCompound_Proto_Wet: deriveRainCompound(DRY, 'wet', 'PhysicsTyreCompound_Proto_Wet', 'Wet'),
} satisfies Partial<Record<PhysicsTyreCompound, TyresCompoundData>>;

/** Inertia of a box of the car's mass (a × b m across the axis) [spec car.ini INERTIA 1.7 × 1.05 × 3.75 m, derived] */
const box = (a: number, b: number) => (MASS / 12) * (a * a + b * b);

export const VANWALL_680_CONFIG = {
  screenName: 'Vanwall Vandervell 680',
  chassis: {
    // With driver, no fuel [spec TOTALMASS]
    totalMassKg: MASS,
    // [spec CG_LOCATION]
    frontWeightFraction: FRONT_WEIGHT,
    // [spec WHEELBASE, TRACK]
    wheelbase: WHEELBASE,
    trackWidthFront: 1.524,
    trackWidthRear: 1.486,
    cgHeight: CG_HEIGHT,
    // [spec INERTIA]
    inertia: { pitch: box(1.05, 3.75), roll: box(1.7, 1.05), yaw: box(1.7, 3.75) },
    // [spec HUB_MASS]
    unsprungMassFront: HUB_FRONT_KG,
    unsprungMassRear: HUB_REAR_KG,
    // The tank sits 0.2 m behind the CG and 0.08 m below it [spec FUELTANK POSITION]
    fuelTank: { y: -0.08, z: -0.2 },
    // [spec tyres.ini ANGULAR_INERTIA]
    wheelInertiaFront: 1.85,
    wheelInertiaRear: 1.85,
    // 180° of rim lock each way on a 13:1 rack [spec STEER_LOCK, STEER_RATIO]
    maxRoadWheelDeg: 180 / 13,
    // A carbon-tub racing car's tie-rods and rack, as the JS P4's [est]
    steerComplianceDegPerKN: 0.05,
    // The kingpin (WBTYRE_BOTTOM → WBTYRE_TOP) leans back 7.2° and meets the ground 35 mm ahead of the contact patch
    // [derived]
    ffbMechanicalTrailM: 0.035,
    // Full force at 600 Nm of rack torque: at the R8 Hypercar's 550 a RISE lap's p98 read 0.64, over the class's
    // 0.57-0.62 (150 km/h corner 0.67, parked 0.79); at 600 it reads 0.58 (0.61, 0.72) [est, verify-fleet-parity
    // 10 Dec 2026]
    ffbReferenceNm: 600,
    // Hydraulic assist on the 13:1 rack, as the JS P4's [est]
    powerSteering: { steeringRatio: 13, deadbandNm: 24, rampNm: 12, maxRatio: 0.75 },
    // The body's plan at barrier height, measured from vanwall-680.glb (`scripts/cars/measure-car-plans.ts`): 4.77 m
    // long, 1.92 m wide
    bodyPlan: [[0.0, 2.54], [0.94, 2.23], [0.96, -1.14], [0.96, -2.21], [0.0, -2.22]],
    // A carbon tub with the engine behind it, as the JS P4's [est]
    chassisTorsion: { torsionalStiffnessNmPerDeg: 40_000, torsionalDampingNmsPerDeg: 320, frontRollInertiaShare: 0.45 },
  },
  engine: ENGINE,
  ers: ERS,
  performanceModes: { PSH: mode('PSH'), RAC: mode('RAC'), BAL: mode('BAL'), LIC: mode('LIC'), CHR: mode('CHR') },
  gearbox: GEARBOX,
  gearSets: GEAR_SETS,
  // 900 Nm clutch; the auto clutch bites from 2000 rpm and closes by 2500 [spec CLUTCH, AUTOCLUTCH MIN_RPM / MAX_RPM].
  // On the throttle in first it slips at 3500 instead, where first gear turns the rears as hard as they grip: closed at
  // 2500 the engine sags to 2200 rpm and 0-100 took 3.62 s; from 3500 it is 2.98 s with the rears at 16 % slip, from
  // 4000 3.02 s at 57 % [est, flat-pad launches 10 Dec 2026]
  clutch: { maxTorqueNm: 900, biteRpm: 2000, lockRpm: 2500, launchRpm: 3500, antiStall: true },
  // Locking torque = preload + POWER / COAST × input torque [spec DIFFERENTIAL]
  differential: {
    type: 'LSD_Ramp',
    settings: { power: 0.2, coast: 0.7, preload: 40, friction_faces: 1, power_ramp_deg: 45, coast_ramp_deg: 45 },
    // Steel transaxle halfshafts with CV joints, as the JS P4's [est]
    halfshaft: { stiffnessNmPerRad: 12_500, dampingNmsPerRad: 65 },
  },
  // 4000 Nm at full pedal, 58 % of it on the front [spec brakes.ini MAX_TORQUE, FRONT_SHARE], bias adjustable in 0.5 %
  // steps [spec ADJUST_STEP]. The front pads' grip peaks from 300 to 680 °C, 80 % of it cold, 98 % at 150 °C, falling
  // past 680 to 70 % at 1000 [spec PERF_CURVE front]; the rears' peaks from 300 to 550 °C (90 % cold), and this model
  // takes one curve. Steel discs [est]
  brakes: {
    maxTorqueNm: 4000,
    front_bias: 0.58,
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
    migration: { amount: 0, rampStart: 0 },
  },
  suspensions: SUSPENSIONS,
  aero: AERO,
  tyreCompounds: TYRES,
  compoundSlots: {
    soft: 'PhysicsTyreCompound_Proto_Medium',
    medium: 'PhysicsTyreCompound_Proto_Medium',
    hard: 'PhysicsTyreCompound_Proto_Medium',
    intermediate: 'PhysicsTyreCompound_Proto_Intermediate',
    wet: 'PhysicsTyreCompound_Proto_Wet',
  },
} satisfies CarPhysicsConfig;

/** The slick's peak brake and drive slip as the tyre model reads them (`nominalPeakBrakeSlip`, `nominalPeakDriveSlip`) */
const PEAK_BRAKE_SLIP = 0.0855;
const PEAK_DRIVE_SLIP = 0.1031;
/** TC 1 at the data's loosest switch position, 16 % [spec traction_control.lut] */
const TC1_SHARE = tcOneShare(0.16, PEAK_DRIVE_SLIP);

/**
 * Traction control at 10 % wheelspin by default, cycling at 488 Hz, off under 20 km/h [spec electronics.ini]; its
 * switch positions run from 5 % to 16 % [spec traction_control.lut: electronics.ini names a table the data doesn't
 * ship, and this is the one it has]. The driver's levels are on the one TC scale every car shares (tc-levels.ts), on the
 * slick's peak drive slip: TC 1 at the data's loosest position. The switch positions are the autopilot's. The car has
 * no ABS: the ABS table only feeds the assisted presets and the autopilot, on the shared scale (abs-levels.ts) from the
 * slick's peak brake slip [derived]. The lateral and rear-slide terms are the GT3s' [est]
 */
export const VANWALL_680_ELECTRONICS = {
  absLevels: [...ABS_LEVEL_PEAK_SHARE].reverse().map((share) => share * PEAK_BRAKE_SLIP),
  absDefault: 0.1,
  absRateHz: 200,
  tc1PeakShare: TC1_SHARE,
  tcLevels: tcLevelsForPeak(PEAK_DRIVE_SLIP, TC1_SHARE),
  autopilotTcLevels: [0.05, 0.06, 0.07, 0.08, 0.09, 0.1, 0.11, 0.12, 0.13, 0.14, 0.15, 0.16],
  tcDefault: 0.1,
  tcRateHz: 488,
  tcMinSpeedKmh: 20,
  tcLateralTightening: { gain: 0.055, exponent: 1.3, floor: 0.5 },
  tcDryRearSlide: { gain: 1.0, from: 0.65 },
};
