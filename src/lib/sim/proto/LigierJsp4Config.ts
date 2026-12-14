/**
 * Ligier JS P4 vehicle data for `VehiclePhysics` (same data model as the f12026-car, see `F12026CarConfig`): a small
 * closed-cockpit prototype with a 385 hp naturally aspirated engine behind the driver (the data names no more of it), a
 * six-speed paddle-shift sequential box and rear-wheel drive.
 *
 * The numbers come from iballobar13's Ligier JS P4, mapped onto this model:
 *  - [spec]     taken from the mod's data (car / engine / drivetrain / suspensions / tyres / aero / brakes /
 *               electronics / colliders); the file and key are named where it helps
 *  - [derived]  computed from other values in this file
 *  - [est]      an estimate where this model needs a value the mod's data doesn't have
 *
 * No hybrid, turbo, DRS (drs.ini is empty) or ABS (electronics.ini has traction control only). Double wishbones at both
 * ends on progressive springs, no heave elements, one slick, and six aero elements: a front splitter, two small
 * adjustable flaps beside it and a diffuser that all work in ground effect, a rear wing, and the body, which only drags.
 * Its last four elements (throttle, brake, clutch, number plate) carry no gain: they drive the pedal and plate
 * animations and are left out.
 *
 * Not carried: the tyres' heat flow and their camber stiffness table (this sim's own models), the fuel-flow limit and
 * the AI's hints (ai.ini).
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
 * Wheel torque curve (rpm → Nm) [spec power.lut]: 381 Nm at 4700 rpm, ≈ 249 kW (334 hp) at the wheels from 6500 to the
 * 7000 rpm limiter. The default engine map is the flat one (×1 at every rpm) [spec engine.ini MAP DEFAULT=3,
 * engine_map3.lut], the data's "Aggressive"; the setup only offers maps 0–2 (setup.ini ENGINE_MAPS), which keep the
 * peak and ease the torque below 6500 rpm, or take it to 330 hp (map 0)
 */
const WHEEL_TORQUE: [number, number][] = [
  [0, 200],
  [500, 200],
  [1000, 230],
  [1500, 271.4],
  [2000, 295.8],
  [2500, 320.2],
  [3000, 345],
  [3300, 364.5],
  [3800, 364.5],
  [4000, 367.7],
  [4500, 378.9],
  [4700, 380.9],
  [5000, 379.3],
  [5500, 373.2],
  [6000, 367.6],
  [6500, 365.7],
  [7000, 340.1],
  [7300, 220],
  [7500, 0],
];

/** Crank power (kW) at the curve's points [derived]: ≈ 271 kW at 6500 rpm */
const POWER_CURVE: LutPoints = WHEEL_TORQUE.map(([rpm, nm]) => [rpm, ((nm / DRIVELINE_EFFICIENCY) * rpm * Math.PI) / 30 / 1000]);

const ENGINE = {
  powerCurve: POWER_CURVE,
  // Linear overrun torque, 54.3 Nm at 7000 rpm, from the 2100 rpm the engine brake comes in at; its default setting
  // adds nothing back (coast.lut 3 → 0) [spec COAST_REF, NON_LINEARITY 0, COAST_SETTINGS ACTIVATION_RPM / DEFAULT]
  coastCurve: [
    [0, 0],
    [2100, 0],
    [7000, 54.3],
    [7500, 59.84],
  ] as LutPoints,
  // A linear pedal: the data has no throttle table
  throttleResponseCurve: [
    [0, 0],
    [1, 1],
  ] as LutPoints,
  // Throttle and intake filling, as the 496R's [est]
  torqueResponseS: { rise: 0.03, fall: 0.02 },
  // [spec MINIMUM]
  idleRpm: 1430,
  // Engine 0.0744 + gearbox 0.012 [spec engine.ini / drivetrain.ini INERTIA]
  inertia: 0.0864,
  // 20 Hz limiter: the cut lasts one cycle [spec LIMITER_HZ]
  limiterCutS: 0.05,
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

/**
 * Six-speed paddle-shift sequential on the long 3.647 final drive of the setup's three (3.647 / 3.875 / 4.133)
 * [spec drivetrain.ini, final.rto]: ≈ 264 km/h in sixth at the 7000 rpm limiter, about where power and drag stop it.
 * 50 ms between gears going up, the ignition cut for 60 ms [spec CHANGE_UP_TIME, AUTO_CUTOFF_TIME]
 */
const GEARBOX = {
  ratios: [2.605, 1.789, 1.438, 1.189, 1.025, 0.946],
  reverse: 2.605,
  finalDrive: 3.647,
  shiftTimeS: 0.06,
  // [spec CHANGE_DN_TIME]
  downshiftTimeS: 0.15,
  // As the 496R's [est]
  shiftTorqueFraction: 0.1,
  upshiftNeutralS: 0.05,
  upshiftCutS: 0.06,
  // Down: 150 ms between gears with the control unit's 30 % blip, risen in 10 ms; the clutch let out from 140 ms and
  // home at 230 [spec CHANGE_DN_TIME, DOWNSHIFT_PROFILE, AUTOBLIP (ELECTRONIC=1, LEVEL 0.3)]; the down-shift protection
  // takes a gear that lands up to 450 rpm over the limiter [spec DOWNSHIFT_PROTECTION OVERREV]
  downshift: { neutralS: 0.15, clutchReleaseS: 0.14, clutchHomeS: 0.23, blip: { level: 0.3, riseS: 0.01 }, overRevRpm: 450 },
  efficiency: DRIVELINE_EFFICIENCY,
  gears: {
    // [spec LIMITER]
    redline_rpm: 7000,
    // [spec AUTO_SHIFTER UP]
    upshift_rpm: 6800,
    // [spec AUTO_SHIFTER DOWN]
    downshift_rpm: 3100,
    // Into a braking zone the auto box clicks down while the lower gear lands under 6500 rpm, where the power is flat
    // to the limiter [est]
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

const MASS = 995;
const WHEELBASE = 2.86;
/** Share of the sprung weight on the front axle [spec CG_LOCATION] */
const FRONT_WEIGHT = 0.46;
/** Hub masses [spec HUB_MASS] */
const HUB_FRONT_KG = 32.5;
const HUB_REAR_KG = 37.75;
/** Sprung load on a front / rear spring at static ride (N): the car less its hubs [derived] */
const SPRUNG_KG = MASS - 2 * HUB_FRONT_KG - 2 * HUB_REAR_KG;
const FRONT_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * FRONT_WEIGHT) / 2;
const REAR_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * (1 - FRONT_WEIGHT)) / 2;
/** Tyre radial rate at the static pressure [spec RATE, PRESSURE_STATIC] and its gain per psi [spec PRESSURE_SPRING_GAIN] */
const TYRE_RATE = 256_945;
const TYRE_RATE_PER_PSI = 887;
const STATIC_PSI = 27;
const IDEAL_PSI = 33;
/** The tyres' radial rate at the ideal pressure they run at hot (N/m) [spec, derived] */
const HOT_TYRE_RATE = TYRE_RATE + TYRE_RATE_PER_PSI * (IDEAL_PSI - STATIC_PSI);
/** The springs' rates and their progression (N/m and N/m²) [spec SPRING_RATE, PROGRESSIVE_SPRING_RATE] */
const FRONT_SPRING = { rate: 105_600, progressive: 354_500 };
const REAR_SPRING = { rate: 191_000, progressive: 669_000 };
/**
 * The mod measures its stops from the suspension's design position, with the springs working on their rod lengths
 * (`mod-suspension.ts`), their progression counted: at static ride the fronts sit 9.8 mm into it and the rears 3.9 mm,
 * so the stops are these far from static [spec ROD_LENGTH, PACKER_RANGE, BUMPSTOP_UP / DN; derived]
 */
const FRONT_STOPS = modCornerStops({
  staticLoadN: FRONT_STATIC_LOAD_N,
  springRate: FRONT_SPRING.rate,
  progressiveRate: FRONT_SPRING.progressive,
  rodLength: 0.0075,
  packerRange: 0.035,
  bumpStopUp: 0.07,
  bumpStopDn: 0.065,
});
const REAR_STOPS = modCornerStops({
  staticLoadN: REAR_STATIC_LOAD_N,
  springRate: REAR_SPRING.rate,
  progressiveRate: REAR_SPRING.progressive,
  rodLength: 0.0075,
  packerRange: 0.03,
  bumpStopUp: 0.07,
  bumpStopDn: 0.065,
});
const mm = (m: number) => Number(m.toFixed(4));
/** No heave element: a spring that never engages */
const NO_HEAVE = { rate: 0, gap: 1, packerGap: 1, packerRate: 0 };

/**
 * Double wishbones front and rear: the mod's wheel rates with their progression (the front's 106 kN/m is 118 at static
 * ride and 144 at its packers, the rear's 191 kN/m 206 and 216), anti-roll bars, packers, bump stops and two-stage
 * dampers [spec suspensions.ini], the stops at their distance from static ride (above). The packers come first, 18 / 19
 * mm up, then the bump stops 60 / 66 mm up, both at BUMP_STOP_RATE; the fronts droop 75 mm to their stop, the rears
 * 69 mm. Hardpoints are [x inboard, y up, z forward] from the wheel centre [spec]. Camber gain and roll-centre heights
 * are what the kinematic solver gives on them at static [derived]; their tie rods hold the toe within 0.02° over ±40 mm
 * of travel.
 */
const SUSPENSIONS: SuspensionsData = {
  front: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // [spec STATIC_CAMBER]
    staticCamber: -3,
    camberGainKinematic: -6.7,
    // [spec SPRING_RATE, PROGRESSIVE_SPRING_RATE]
    springs: { wheel_rate: FRONT_SPRING.rate, helper_rate: 0, helper_range: 0, progressiveRate: FRONT_SPRING.progressive },
    heave: NO_HEAVE,
    // The packers, then the bump stop, both at BUMP_STOP_RATE [spec PACKER_RANGE, BUMPSTOP_UP, BUMP_STOP_RATE]
    bumpStop: { range: mm(FRONT_STOPS.packerGapM), rate: 90_000, progression: 0, hardStop: { range: mm(FRONT_STOPS.bumpStopGapM), rate: 90_000 } },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(FRONT_STOPS.droopM),
    rollCentreHeight: 0.0317,
    // [spec ARB FRONT]
    arb: 55_625,
    // As the 496R's prototype uprights [est]
    camberComplianceDegPerKN: 0.035,
    hardpoints: [
      [0.49, 0.072, 0.092],
      [0.493, 0.044, -0.282],
      [0.568, -0.127, 0.16],
      [0.57, -0.121, -0.291],
      [0.078, 0.067, -0.019],
      [0.041, -0.135, 0.005],
      [0.49, 0.072, 0.1],
      [0.066, 0.068, 0.08],
    ],
  },
  rear: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // [spec STATIC_CAMBER]
    staticCamber: -2.1,
    camberGainKinematic: -17.7,
    // [spec SPRING_RATE, PROGRESSIVE_SPRING_RATE]
    springs: { wheel_rate: REAR_SPRING.rate, helper_rate: 0, helper_range: 0, progressiveRate: REAR_SPRING.progressive },
    heave: NO_HEAVE,
    // [spec PACKER_RANGE, BUMPSTOP_UP, BUMP_STOP_RATE]
    bumpStop: { range: mm(REAR_STOPS.packerGapM), rate: 200_000, progression: 0, hardStop: { range: mm(REAR_STOPS.bumpStopGapM), rate: 200_000 } },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(REAR_STOPS.droopM),
    rollCentreHeight: 0.0829,
    // [spec ARB REAR]
    arb: 83_750,
    // As the 496R's [est]
    camberComplianceDegPerKN: 0.035,
    latToeComplianceDegPerKN: 0.02,
    longToeComplianceDegPerKN: 0.015,
    hardpoints: [
      [0.55, 0.085, 0.346],
      [0.555, 0.073, -0.095],
      [0.565, -0.052, 0.33],
      [0.58, -0.075, -0.08],
      [0.146, 0.072, 0.04],
      [0.109, -0.085, 0],
      [0.555, 0.023, -0.095],
      [0.13, 0.045, -0.053],
    ],
  },
  dampers_controller: {
    front: {
      // [spec DAMP_BUMP, DAMP_FAST_BUMP, DAMP_REBOUND, DAMP_FAST_REBOUND, DAMP_FAST_*THRESHOLD]
      base: damper(200, 1600, 5600, 2500),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.1,
      fastReboundThresholdMs: 0.1,
    },
    rear: {
      base: damper(3800, 2800, 6235, 2700),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.1,
      fastReboundThresholdMs: 0.1,
    },
  },
};

/** Tyre radius [spec tyres.ini RADIUS] */
const FRONT_RADIUS = 0.325;
const REAR_RADIUS = 0.345;
/** The ride-height pickups' level, 0.254 m below the CG at both ends [spec car.ini RIDE PICKUP_FRONT_HEIGHT / _REAR_] */
const PICKUP_Y = -0.254;
/**
 * The body's height at each axle is the tyre's loaded radius less the wheel centre's height in the body frame (BASEY
 * 0.007 m below the CG at the front, 0.010 m above it at the rear, plus the static offset): 0.314 m at the front, 0.321
 * m at the rear, so the CG, 46 % of the weight forward, rides 0.318 m up [spec BASEY, RADIUS; derived]. The pickups
 * sit 60 / 67 mm off the ground at rest.
 */
const FRONT_BODY_HEIGHT = modBodyHeightM(FRONT_RADIUS, (FRONT_STATIC_LOAD_N + HUB_FRONT_KG * 9.81) / HOT_TYRE_RATE, -0.007, FRONT_STOPS.staticOffsetM);
const REAR_BODY_HEIGHT = modBodyHeightM(REAR_RADIUS, (REAR_STATIC_LOAD_N + HUB_REAR_KG * 9.81) / HOT_TYRE_RATE, 0.01, REAR_STOPS.staticOffsetM);
const CG_HEIGHT = Number((FRONT_BODY_HEIGHT + (REAR_BODY_HEIGHT - FRONT_BODY_HEIGHT) * (1 - FRONT_WEIGHT)).toFixed(4));
const FRONT_TARGET_HEIGHT = Number((FRONT_BODY_HEIGHT + PICKUP_Y).toFixed(4));
const REAR_TARGET_HEIGHT = Number((REAR_BODY_HEIGHT + PICKUP_Y).toFixed(4));
/** The body's pitch at rest (deg, + nose down) [derived] */
const STATIC_RAKE_DEG = (Math.asin((REAR_TARGET_HEIGHT - FRONT_TARGET_HEIGHT) / WHEELBASE) * 180) / Math.PI;
/** The axles' distance from the CG (m) [spec WHEELBASE, CG_LOCATION] */
const FRONT_AXLE_Z = WHEELBASE * (1 - FRONT_WEIGHT);
const REAR_AXLE_Z = -WHEELBASE * FRONT_WEIGHT;

// ---------------------------------------------------------------------------
// Aero [spec aero.ini, the wing_*.lut files]: each element's CHORD × SPAN, POSITION and ANGLE, its tables × CL_GAIN /
// CD_GAIN
// ---------------------------------------------------------------------------

/** A table's values × a gain (CL_GAIN / CD_GAIN) */
const gain = (lut: LutPoints, k: number): LutPoints => lut.map(([x, v]) => [x, Number((v * k).toFixed(4))]);
/** A table moved along its axis */
const shiftX = (lut: LutPoints, dx: number): LutPoints => lut.map(([x, v]) => [Number((x + dx).toFixed(4)), v]);
/** YAW_CL_GAIN as a table: CL × (1 + gain · |yaw| in radians), at the slide angles the car meets (|deg| → ×) */
const yawTable = (yawGain: number): LutPoints =>
  [0, 2, 5, 10, 20, 30].map((deg) => [deg, Number(Math.max(0, 1 + (yawGain * deg * Math.PI) / 180).toFixed(4))]);
/** The floor element reads its angle with the body's rake added, which the mod's diffuser doesn't at rest: its table shifts by it */
const toRake = (lut: LutPoints): LutPoints => shiftX(lut, STATIC_RAKE_DEG);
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

/** The splitter, diffuser and flaps share one ground-height shape, each 5 mm further up the car [spec wing_*_gh_*.lut] */
const SPLITTER_GH_CL: LutPoints = [
  [0.02, 0.42],
  [0.025, 0.5],
  [0.033, 0.76],
  [0.035, 1.5],
  [0.04, 1.25],
  [0.045, 1.1],
  [0.05, 1],
  [0.055, 0.98],
  [0.06, 0.96],
  [0.065, 0.94],
  [0.07, 0.93],
];
const SPLITTER_GH_CD: LutPoints = [
  [0.02, 1.62],
  [0.025, 1.6],
  [0.033, 1.5],
  [0.035, 1.15],
  [0.04, 1.065],
  [0.045, 1.04],
  [0.05, 1.02],
  [0.055, 1],
  [0.06, 0.98],
  [0.065, 0.96],
  [0.07, 0.95],
];
const DIFFUSER_GH_CL: LutPoints = [
  [0.025, 0.42],
  [0.03, 0.5],
  [0.038, 0.76],
  [0.04, 1.5],
  [0.045, 1.25],
  [0.05, 1.1],
  [0.055, 1],
  [0.06, 0.96],
  [0.065, 0.94],
  [0.07, 0.92],
  [0.075, 0.91],
];
const DIFFUSER_GH_CD: LutPoints = [
  [0.025, 1.62],
  [0.03, 1.6],
  [0.038, 1.5],
  [0.04, 1.15],
  [0.045, 1.065],
  [0.05, 1.04],
  [0.055, 1.02],
  [0.06, 1],
  [0.065, 0.98],
  [0.07, 0.96],
  [0.075, 0.95],
];
const FLAP_GH_CL: LutPoints = shiftX(DIFFUSER_GH_CL, 0.005);
const FLAP_GH_CD: LutPoints = shiftX(DIFFUSER_GH_CD, 0.005);

/** An adjustable flap beside the splitter [spec WING_4 FL / WING_5 FR]: 0.22 × 0.22 m at 10° of the setup's 0–20 */
const flap = (): WingData => ({
  name: 'FRONT_WING',
  area: 0.22 * 0.22,
  positionZ: 2.0,
  angleDeg: 10,
  heightRef: 'front',
  lutAOA_CL: gain(
    [
      [-10, 0.15],
      [-5, 0.33],
      [0, 0.57],
      [20, 1.5],
      [25, 2.2],
    ],
    1.1
  ),
  lutAOA_CD: gain(
    [
      [-10, 0.16],
      [-5, 0.07],
      [0, 0.025],
      [20, 0.33],
      [25, 0.44],
    ],
    1.4
  ),
  lutGH_CL_mult: atOwnHeight(FLAP_GH_CL, -0.25, 2.0, 'front'),
  lutGH_CD_mult: atOwnHeight(FLAP_GH_CD, -0.25, 2.0, 'front'),
  // [spec YAW_CL_GAIN 0]
  lutYaw_CL_mult: yawTable(0),
  dragY: -0.25,
});

/**
 * Splitter, flaps, diffuser and rear wing with the mod's angle-of-attack and ground-height tables, their gains folded in
 * [spec aero.ini]; the body's drag as a constant (CD_GAIN 0.87 on 1 m², no lift). Each element reads the ground at its
 * own height: the splitter 7.5 mm below the front pickup at rest, the flaps 2.8 mm above it, the diffuser 6 mm below the
 * rear pickup and the rear wing 0.84 m above it, so their tables move by that. The splitter's, diffuser's and flaps'
 * tables peak 1.5 × at 35 / 40 / 45 mm and fall to half below it: the car rides above that, 52 / 61 mm at the splitter
 * and diffuser at rest. At rest CL·A ≈ 2.5 m² (rear wing 0.90, diffuser 0.91, splitter 0.59, flaps 0.11), a third of it
 * on the front axle, for CD·A ≈ 1.07 m².
 */
const AERO: AeroData = {
  front_lift: 0,
  rear_lift: 0,
  // [spec WING_0 CD_GAIN 0.87, CHORD × SPAN 1 m², empty tables at 1]
  drag: 0.87,
  // [spec WING_0 POSITION]
  dragCentreY: 0,
  wings: [
    {
      name: 'FRONT_WING',
      // [spec WING_1 CHORD 0.45 × SPAN 1.6, POSITION, ANGLE 0]
      area: 0.45 * 1.6,
      positionZ: 2.12,
      angleDeg: 0,
      heightRef: 'front',
      lutAOA_CL: gain(
        [
          [-10, 0.1],
          [-5, 0.5],
          [0, 0.75],
          [5, 0.9],
          [10, 0.98],
        ],
        1.1
      ),
      lutAOA_CD: gain(
        [
          [-10, 0.015],
          [-5, 0.025],
          [0, 0.045],
          [5, 0.06],
          [10, 0.09],
        ],
        1.4
      ),
      lutGH_CL_mult: atOwnHeight(SPLITTER_GH_CL, -0.26, 2.12, 'front'),
      lutGH_CD_mult: atOwnHeight(SPLITTER_GH_CD, -0.26, 2.12, 'front'),
      lutYaw_CL_mult: yawTable(-0.05),
      dragY: -0.26,
    },
    flap(),
    flap(),
    {
      name: 'VENTURI_FLOOR',
      // [spec WING_3 CHORD 2 × SPAN 1.6, POSITION, ANGLE 0]
      area: 2 * 1.6,
      positionZ: -0.92,
      angleDeg: 0,
      heightRef: 'rear',
      lutAOA_CL: toRake(
        gain(
          [
            [-10, 0.15],
            [-5, 0.21],
            [0, 0.27],
            [5, 0.32],
            [10, 0.35],
          ],
          1.1
        )
      ),
      lutAOA_CD: toRake(
        gain(
          [
            [-10, 0.0065],
            [-5, 0.005],
            [0, 0.006],
            [5, 0.007],
            [10, 0.0085],
          ],
          1.4
        )
      ),
      lutGH_CL_mult: atOwnHeight(DIFFUSER_GH_CL, -0.259, -0.92, 'rear'),
      lutGH_CD_mult: atOwnHeight(DIFFUSER_GH_CD, -0.259, -0.92, 'rear'),
      lutYaw_CL_mult: yawTable(-0.04),
      dragY: -0.259,
    },
    {
      name: 'REAR_WING',
      // [spec WING_2 CHORD 0.3 × SPAN 1.6, POSITION, ANGLE 30 of the setup's 0–60]
      area: 0.3 * 1.6,
      positionZ: -1.72,
      angleDeg: 30,
      heightRef: 'rear',
      lutAOA_CL: gain(
        [
          [-10, 1.2],
          [-5, 1.28],
          [0, 1.35],
          [5, 1.41],
          [10, 1.47],
          [15, 1.53],
          [20, 1.59],
          [25, 1.645],
          [30, 1.7],
          [35, 1.755],
          [40, 1.81],
          [45, 1.86],
          [50, 1.91],
          [55, 1.955],
          [60, 2],
          [65, 2.04],
          [70, 2.07],
          [75, 2.08],
        ],
        1.1
      ),
      lutAOA_CD: gain(
        [
          [-10, 0.099],
          [-5, 0.0995],
          [0, 0.1],
          [5, 0.105],
          [10, 0.11],
          [15, 0.12],
          [20, 0.13],
          [25, 0.145],
          [30, 0.16],
          [35, 0.18],
          [40, 0.2],
          [45, 0.225],
          [50, 0.25],
          [55, 0.29],
          [60, 0.33],
          [65, 0.38],
          [70, 0.44],
          [75, 0.51],
        ],
        1.4
      ),
      lutGH_CL_mult: atOwnHeight(
        [
          [0.85, 0.945],
          [0.86, 0.965],
          [0.87, 0.98],
          [0.88, 0.99],
          [0.89, 0.995],
          [0.9, 1],
          [0.91, 1.005],
          [0.92, 1.01],
          [0.93, 1.02],
          [0.94, 1.035],
          [0.95, 1.055],
        ],
        0.583,
        -1.72,
        'rear'
      ),
      lutGH_CD_mult: atOwnHeight(
        [
          [0.85, 1.02],
          [0.86, 1.005],
          [0.87, 0.995],
          [0.88, 1],
          [0.89, 1.005],
          [0.9, 1.01],
          [0.91, 1.016],
          [0.92, 1.023],
          [0.93, 1.031],
          [0.94, 1.04],
          [0.95, 1.05],
        ],
        0.583,
        -1.72,
        'rear'
      ),
      lutYaw_CL_mult: yawTable(-0.04),
      dragY: 0.583,
    },
  ],
  // A closed body: a tow takes ≈ 25 % off its drag a car length behind, ≈ 14 % 30 m back (aero-wake.ts `TOW_DRAG_CUT`)
  towDragMult: 1.15,
  front_target_height: FRONT_TARGET_HEIGHT,
  rear_target_height: REAR_TARGET_HEIGHT,
  // The floor plane at the pickups' level [spec RIDE, derived]
  floorOffsetY: -(CG_HEIGHT - 0.5 * (FRONT_TARGET_HEIGHT + REAR_TARGET_HEIGHT)),
  // The body's ground collider: a skid 0.315 m wide, its underside 0.265 m below the CG, from 1.075 m ahead of it to
  // 1.075 m behind [spec colliders.ini COLLIDER_0 CENTRE, SIZE]
  plank: { y: -0.265, frontZ: 1.075, rearZ: -1.075 },
  drsTransitionS: 0.25,
  drsCloseThrottle: 0.5,
  airDensity: 1.225,
};

/**
 * 0.27 m wide at the front on R 0.325, 0.30 m at the rear on R 0.345, rims R 0.2413 [spec tyres.ini WIDTH, RADIUS,
 * RIM_RADIUS]; the radius grows 0.005 mm per rad/s of spin, ≈ 1.1 mm at 250 km/h [spec RADIUS_ANGULAR_K]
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
const PRESSURE_SPRING: LutPoints = [15, 20, 27, 33, 36, 40, 45].map((p) => [p, Math.round(TYRE_RATE + TYRE_RATE_PER_PSI * (p - STATIC_PSI))]);

/**
 * The "Slick Hard" [spec tyres.ini FRONT / REAR, the only compound]: its peak μ against load from the mod's tables,
 * 2.37 sideways and 2.44 along the tyre unloaded, 1.45 / 1.52 at FZ0 (3140 N front, 3905 N rear), 1.21 / 1.28 at 5500
 * / 6800 N [spec DY_CURVE, DX_CURVE: H_dyF / H_dyR / H_dxF / H_dxR.lut]. A brush tyre on the mod's shape data: it
 * peaks at 6.9° of slip angle, the peak growing 8.9 % per FZ0 of load, and holds 76.5 % past it [spec]. Lateral grip
 * against camber from the mod's table (5 % more at 5° leaning in) [spec DCAMBER_LUT H_camber.lut]. Grip against tread
 * temperature from its curve, full from 80 to 90 °C [spec tcurve_H.lut]; heat capacities and cooling are this sim's GT3
 * slick's (the AMG's), as the 496R's [est]: the data's thermal constants are for another tyre model. Wear against
 * distance slid from the front's curve [spec H_front.lut]; the rear's runs 20 % longer to 80 % and lasts twice as far
 * past it (H_rear.lut), and this model takes one curve per compound.
 */
const DRY: TyresCompoundData = {
  name: 'Slick Hard',
  shortName: 'H',
  tyre_compound: 'PhysicsTyreCompound_Proto_Hard',
  // Sliding under load wears in proportion, counted per 2000 N of it, as the 496R's [spec VIRTUALKM USE_LOAD]
  wear: {
    curve: [
      [0, 99.5],
      [0.2, 100],
      [1.2, 100],
      [2.4, 99],
      [28.65, 80],
      [51.9, 0],
    ],
    loadScaled: true,
    loadRefN: 2000,
  },
  front: geometry(0.27, FRONT_RADIUS),
  rear: geometry(0.3, REAR_RADIUS),
  modelData: {
    // The tables at FZ0, and the power law the tables replace [spec FZ0, LS_EXPY, LS_EXPX]
    Dy0: 1.45,
    Dx0: 1.52,
    lsExpY: 0.8805,
    lsExpX: 0.8905,
    Fz0: 3140,
    dyCurve: [
      [0, 2.37],
      [3140, 1.45],
      [5500, 1.21],
    ],
    dxCurve: [
      [0, 2.44],
      [3140, 1.52],
      [5500, 1.28],
    ],
    // A brush tyre, on the mod's own shape data: the peak slip angle [spec FRICTION_LIMIT_ANGLE], its growth with load
    // and with a soft tyre [spec FLEX_GAIN, PRESSURE_FLEX_GAIN], the fuller rising branch [spec XMU], the longitudinal
    // stiffness [spec CX_MULT] and the grip lost to sliding speed [spec SPEED_SENSITIVITY]; the friction circle (no
    // COMBINED_FACTOR in the data: 2)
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
    // [spec ROLLING_RESISTANCE_SLIP]; no more past the peak slip, as the M6's [est]
    rollingResistanceSlipGain: 0.895,
    rollingResistanceSlipMax: 1,
    // [spec DAMP]
    verticalDamping: 500,
    // [spec BRAKE_DX_MOD]
    brakeDxMod: 0.07,
  },
  thermalData: {
    // Grip against tread temperature (°C) [spec tcurve_H.lut, front and rear]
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
    // The curve's full span [spec]
    optimalTempC: [80, 90],
    // [spec GRAIN_GAIN / GRAIN_GAMMA, BLISTER_GAIN / BLISTER_GAMMA]; the graining wears off as the tread slides
    tread: { grainGain: 0.5, grainGamma: 1, blisterGain: 0.5, blisterGamma: 1, wearOffWithSlip: true },
    // As the 496R's slicks [est]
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
    pressureRollingGain: 0.086,
    pressureGripSensitivity: 1.0,
    // 0.5 % of grip per psi off the ideal [spec PRESSURE_D_GAIN]
    pressureGripLossPerPsi: 0.005,
    // Out of the data's 60 °C blankets [spec tyres.ini ADDITIONAL1 BLANKETS_TEMP]
    coldRefC: 60,
  },
  camberData: {
    // [spec CAMBER_GAIN, DCAMBER_0, DCAMBER_1, DCAMBER_LUT]
    camberGain: 0.133,
    contact_camber_c1: 1,
    contact_camber_c2: 40,
    dcamber0: 1.65,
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
  // The rear: its own reference load and load tables, relaxation length, scrub and damping [spec REAR FZ0,
  // DY_CURVE, DX_CURVE, RELAXATION_LENGTH, ROLLING_RESISTANCE_SLIP, DAMP, CAMBER_GAIN]; every other value the front's
  rearOverride: {
    modelData: {
      Fz0: 3905,
      dyCurve: [
        [0, 2.37],
        [3905, 1.45],
        [6800, 1.21],
      ],
      dxCurve: [
        [0, 2.44],
        [3905, 1.52],
        [6800, 1.28],
      ],
      relaxationLengthX: 0.338,
      relaxationLengthY: 0.338,
      rollingResistanceSlipGain: 0.95,
      verticalDamping: 520,
    },
    camberData: { camberGain: 0.152 },
  },
};

/** The dry tyre in all three dry slots, and rain tyres on its carcass [est]: the mod has none */
const TYRES = {
  PhysicsTyreCompound_Proto_Hard: DRY,
  PhysicsTyreCompound_Proto_Intermediate: deriveRainCompound(DRY, 'intermediate', 'PhysicsTyreCompound_Proto_Intermediate', 'Intermediate'),
  PhysicsTyreCompound_Proto_Wet: deriveRainCompound(DRY, 'wet', 'PhysicsTyreCompound_Proto_Wet', 'Wet'),
} satisfies Partial<Record<PhysicsTyreCompound, TyresCompoundData>>;

/** Inertia of a box of the car's mass (a × b m across the axis) [spec car.ini INERTIA 1.27 × 0.9 × 2.527 m, derived] */
const box = (a: number, b: number) => (MASS / 12) * (a * a + b * b);

export const LIGIER_JSP4_CONFIG = {
  screenName: 'Ligier JS P4',
  chassis: {
    // With driver, no fuel [spec TOTALMASS]
    totalMassKg: MASS,
    // [spec CG_LOCATION]
    frontWeightFraction: FRONT_WEIGHT,
    // [spec WHEELBASE, TRACK]
    wheelbase: WHEELBASE,
    trackWidthFront: 1.6,
    trackWidthRear: 1.57,
    cgHeight: CG_HEIGHT,
    // Pitch and roll from the data's box. Yaw from the car's own outer box, 1.938 m wide and 4.53 m long [est], as the
    // data's box is meant to be the car's size: on its 1.27 × 2.527 m the yaw inertia was 663 kg·m², and a 200 km/h step
    // steer overshot 51 % (24 % on the outer box; the class's 16–19 %)
    inertia: { pitch: box(0.9, 2.527), roll: box(1.27, 0.9), yaw: box(1.938, 4.53) },
    // [spec HUB_MASS]
    unsprungMassFront: HUB_FRONT_KG,
    unsprungMassRear: HUB_REAR_KG,
    // The tank sits 0.3 m behind the CG and 0.09 m below it [spec FUELTANK POSITION]
    fuelTank: { y: -0.09, z: -0.3 },
    // [spec tyres.ini ANGULAR_INERTIA]
    wheelInertiaFront: 1.6,
    wheelInertiaRear: 1.92,
    // 180° of rim lock each way on a 15:1 rack [spec STEER_LOCK, STEER_RATIO]
    maxRoadWheelDeg: 180 / 15,
    // A carbon-tub racing car's tie-rods and rack, as the 496R's [est]
    steerComplianceDegPerKN: 0.05,
    // The kingpin (WBTYRE_BOTTOM → WBTYRE_TOP) leans back 6.8° and meets the ground 27 mm ahead of the contact patch
    // [derived]
    ffbMechanicalTrailM: 0.027,
    // The short trail and the assist leave about 280 Nm at the rack in a 150 km/h corner: full force at 400 Nm puts that
    // corner at 0.70 and a RISE lap's p98 at 0.60, with the class's other cars (0.57-0.62) [est]
    ffbReferenceNm: 400,
    // Hydraulic assist on the 15:1 rack, as the 496R's [est]
    powerSteering: { steeringRatio: 15, deadbandNm: 24, rampNm: 12, maxRatio: 0.75 },
    // The body's plan at barrier height, measured from ligier-jsp4.glb (`scripts/cars/measure-car-plans.ts`): 4.36 m long,
    // 1.94 m wide
    bodyPlan: [[0.00, 2.26], [0.73, 2.17], [0.84, 2.05], [0.93, 1.81], [0.97, 0.82], [0.94, -1.53], [0.86, -1.98], [0.82, -2.10], [0.00, -2.10]],
    // A carbon tub with the engine behind it, as the 496R's [est]
    chassisTorsion: { torsionalStiffnessNmPerDeg: 40_000, torsionalDampingNmsPerDeg: 320, frontRollInertiaShare: 0.45 },
  },
  engine: ENGINE,
  ers: ERS,
  performanceModes: { PSH: mode('PSH'), RAC: mode('RAC'), BAL: mode('BAL'), LIC: mode('LIC'), CHR: mode('CHR') },
  gearbox: GEARBOX,
  // 550 Nm clutch; the auto clutch closes by 1500 rpm [spec CLUTCH, AUTOCLUTCH MAX_RPM]. Its MIN_RPM is 0, under the
  // engine's idle: it bites from 1100 rpm here, 400 rpm under the closing point, as the road cars' [est]
  clutch: { maxTorqueNm: 550, biteRpm: 1100, lockRpm: 1500, antiStall: true },
  // Locking torque = preload + POWER / COAST × input torque [spec DIFFERENTIAL]
  differential: {
    type: 'LSD_Ramp',
    settings: { power: 0.45, coast: 0.2, preload: 80, friction_faces: 1, power_ramp_deg: 45, coast_ramp_deg: 45 },
    // Steel transaxle halfshafts with CV joints, as the 496R's [est]
    halfshaft: { stiffnessNmPerRad: 12_500, dampingNmsPerRad: 65 },
  },
  // The data's brakes work from the line pressure (an extension's advanced brakes, USE_ADVANCED_SYSTEM 1): 532.4 psi
  // between the axles, 57 % of it to the front [spec MAX_PRESSURE_SUM, FRONT_SHARE], on six 34 mm pistons a side at
  // both ends at a 152.3 mm disc radius [spec PISTON_DIAMETER_n, DISC_EFFECTIVE_RADIUS], times the pads' best μ of 1.0:
  // 1736 Nm at the front and 1310 at the rear, 3045 Nm with 57 % of it on the front [derived]. Its MAX_TORQUE of 3397
  // is the copy the game's AI brakes with. Bias adjustable in 0.2 % steps [spec ADJUST_STEP]; the pads' grip peaks from
  // 500 to 700 °C and is 37 % of it at 0 °C, 78 % at 100, 93 % at 300, falling past 850 to 64 % at 1000 (the same
  // curve front and rear) [spec PERF_CURVE brake_temp.lut]. Steel discs [est]
  brakes: {
    maxTorqueNm: 3045.48,
    front_bias: 0.57,
    ebbStep: 0.002,
    brakeByWire: false,
    discMaterial: 'endurance-steel',
    padMuCurve: [
      [0, 0.371],
      [100, 0.775],
      [200, 0.882],
      [300, 0.932],
      [350, 0.952],
      [400, 0.971],
      [450, 0.9889],
      [500, 1],
      [700, 1],
      [750, 0.99],
      [800, 0.978],
      [850, 0.954],
      [900, 0.88],
      [950, 0.769],
      [1000, 0.64],
      [1100, 0.433],
      [1200, 0.358],
      [1300, 0.321],
    ],
    migration: { amount: 0, rampStart: 0 },
  },
  suspensions: SUSPENSIONS,
  aero: AERO,
  tyreCompounds: TYRES,
  compoundSlots: {
    soft: 'PhysicsTyreCompound_Proto_Hard',
    medium: 'PhysicsTyreCompound_Proto_Hard',
    hard: 'PhysicsTyreCompound_Proto_Hard',
    intermediate: 'PhysicsTyreCompound_Proto_Intermediate',
    wet: 'PhysicsTyreCompound_Proto_Wet',
  },
} satisfies CarPhysicsConfig;

/** The slick's peak brake and drive slip as the tyre model reads them (`nominalPeakBrakeSlip`, `nominalPeakDriveSlip`) */
const PEAK_BRAKE_SLIP = 0.0991;
const PEAK_DRIVE_SLIP = 0.1236;

/**
 * Traction control at 15 % wheelspin by default, cycling at 333 Hz, off under 40 km/h [spec electronics.ini]; its
 * switch positions run from 3 % to 30 % [spec tc.lut]. The driver's levels are on the one TC scale every car shares
 * (tc-levels.ts), on the slick's peak drive slip: TC 1 at the data's loosest position, 30 %. The switch positions are
 * the autopilot's. The car has no ABS: the ABS table only feeds the assisted presets and the autopilot, on the shared
 * scale (abs-levels.ts) from the slick's peak brake slip [derived].
 */
export const LIGIER_JSP4_ELECTRONICS = {
  absLevels: [...ABS_LEVEL_PEAK_SHARE].reverse().map((share) => share * PEAK_BRAKE_SLIP),
  absDefault: 0.1,
  absRateHz: 200,
  tc1PeakShare: tcOneShare(0.3, PEAK_DRIVE_SLIP),
  tcLevels: tcLevelsForPeak(PEAK_DRIVE_SLIP, tcOneShare(0.3, PEAK_DRIVE_SLIP)),
  autopilotTcLevels: [0.03, 0.05, 0.07, 0.09, 0.11, 0.13, 0.15, 0.17, 0.2, 0.23, 0.26, 0.3],
  tcDefault: 0.15,
  tcRateHz: 333,
  tcMinSpeedKmh: 40,
  tcLateralTightening: { gain: 0.055, exponent: 1.3, floor: 0.5 },
  tcDryRearSlide: { gain: 1.0, from: 0.65 },
};
