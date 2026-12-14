/**
 * Oreca 07 vehicle data for `VehiclePhysics` (same data model as the f12026-car, see `F12026CarConfig`): the 2022 LMP2, a
 * closed-cockpit prototype with a naturally aspirated Gibson V8 behind the driver, a six-speed paddle-shift sequential
 * box and rear-wheel drive.
 *
 * The numbers come from Yezhrod's 2022 Oreca 07 LMP2, mapped onto this model:
 *  - [spec]     taken from the mod's data (car / engine / drivetrain / suspensions / tyres / aero / brakes /
 *               electronics / colliders / setup); the file and key are named where it helps
 *  - [derived]  computed from other values in this file
 *  - [est]      an estimate where this model needs a value the mod's data doesn't have, or a departure from it
 *
 * No hybrid, turbo, DRS or ABS (electronics.ini has traction control only, ABS PRESENT=0). Double wishbones at both ends
 * on linear springs with a heave spring on each axle, one slick (the data's Medium), and the data's element aero: the
 * body's drag against pitch, a front element that reads the body's pitch, a front element that works in ground effect,
 * four diffuser channels in ground effect and a rear wing.
 *
 * Not carried: the tyres' heat flow and their DY0 / DY1 lines (this sim's own thermal model; the load tables replace the
 * lines), the fin's side force and drag in a slide (FIN_0: this model has its own body side force), the two winglets
 * (WING_1, nothing at their 0°) and the antenna (WING_9, gains 0: a setup switch for the model's shark fin), the brake
 * power setting (setup.ini BRAKE_POWER_MULT), the fuel evaluation (fuel_cons.ini) and the AI's hints (ai.ini).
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
 * Wheel torque curve (rpm → Nm) [spec power.lut]: 474 Nm at 6500 rpm, ≈ 384 kW (515 hp) at the wheels at 8500, 400 Nm at
 * the 9000 rpm limiter. The data has no engine maps
 */
const WHEEL_TORQUE: [number, number][] = [
  [0, 129],
  [250, 129],
  [500, 149],
  [750, 153],
  [1000, 171],
  [1500, 196],
  [2000, 235],
  [2500, 292],
  [3000, 330],
  [3500, 351],
  [4000, 358],
  [4500, 380],
  [5000, 396],
  [5500, 426],
  [6000, 443],
  [6500, 474],
  [7000, 469],
  [7500, 466],
  [8000, 454],
  [8500, 431],
  [9000, 400],
  [9250, 336],
  [9500, 0],
];

/** Crank power (kW) at the curve's points [derived]: ≈ 417 kW (559 hp) at 8500 rpm */
const POWER_CURVE: LutPoints = WHEEL_TORQUE.map(([rpm, nm]) => [rpm, ((nm / DRIVELINE_EFFICIENCY) * rpm * Math.PI) / 30 / 1000]);

const ENGINE = {
  powerCurve: POWER_CURVE,
  // Linear overrun torque from nothing at idle, 90 Nm at 8100 rpm [spec COAST_REF, NON_LINEARITY 0], carried on to the
  // limiter's top [derived]
  coastCurve: [
    [0, 0],
    [2600, 0],
    [8100, 90],
    [9500, 112.91],
  ] as LutPoints,
  // The pedal's table: 5 % of the torque at 10 % pedal, 39 % at 30 %, then linear [spec throttle.lut]
  throttleResponseCurve: [
    [0, 0],
    [0.1, 0.05],
    [0.2, 0.17],
    [0.3, 0.39],
    [0.4, 0.4],
    [1, 1],
  ] as LutPoints,
  // Throttle and intake filling, as the JS P4's [est]
  torqueResponseS: { rise: 0.03, fall: 0.02 },
  // [spec MINIMUM]
  idleRpm: 2600,
  // Engine 0.105 + gearbox 0.012 [spec engine.ini / drivetrain.ini INERTIA]
  inertia: 0.117,
  // 40 Hz limiter: the cut lasts one cycle [spec LIMITER_HZ]
  limiterCutS: 0.025,
  // A tenth of a change in air density reaches the torque [spec ALTITUDE_SENSITIVITY]
  airDensitySensitivity: 0.1,
};

const NONE: LutPoints = [
  [0, 0],
  [9500, 0],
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
 * Six-speed paddle-shift sequential on its fixed 2.88 final drive, the setup's "LONG" gear set [spec drivetrain.ini,
 * setup.ini GEAR_SET_1]: ≈ 329 km/h in sixth at the 9000 rpm limiter. 80 ms between gears going up, the ignition cut
 * for 90 ms [spec CHANGE_UP_TIME, AUTO_CUTOFF_TIME]
 */
const RATIOS = [2.85, 2.2, 1.88, 1.63, 1.42, 1.27];
const GEARBOX = {
  ratios: RATIOS,
  reverse: 2.85,
  finalDrive: 2.88,
  shiftTimeS: 0.09,
  // [spec CHANGE_DN_TIME]
  downshiftTimeS: 0.1,
  // As the JS P4's [est]
  shiftTorqueFraction: 0.1,
  upshiftNeutralS: 0.08,
  upshiftCutS: 0.09,
  // Down: 100 ms between gears with the control unit's 70 % blip, risen in 50 ms; the clutch let out from 50 ms and home
  // at 140 [spec CHANGE_DN_TIME, DOWNSHIFT_PROFILE, AUTOBLIP (ELECTRONIC=1, LEVEL 0.7)]; the down-shift protection
  // refuses a gear that lands past 100 rpm under the limiter [spec DOWNSHIFT_PROTECTION OVERREV -100]
  downshift: { neutralS: 0.1, clutchReleaseS: 0.05, clutchHomeS: 0.14, blip: { level: 0.7, riseS: 0.05 }, overRevRpm: -100 },
  efficiency: DRIVELINE_EFFICIENCY,
  gears: {
    // [spec LIMITER]
    redline_rpm: 9000,
    // [spec AUTO_SHIFTER UP]
    upshift_rpm: 8550,
    // [spec AUTO_SHIFTER DOWN]
    downshift_rpm: 4500,
    // Into a braking zone the auto box clicks down while the lower gear lands under 8500 rpm, where the power is flat
    // to the limiter [est]
    brake_downshift_rpm: 8500,
  },
};

/** The setup's three gear sets on the fixed final drive, the default "LONG" first [spec setup.ini GEAR_SET_0–2] */
const GEAR_SETS = [
  { label: 'Long', ratios: RATIOS, reverse: 2.85, finalDrive: 2.88 },
  { label: 'Short', ratios: [2.85, 2.2, 1.94, 1.72, 1.53, 1.35], reverse: 2.85, finalDrive: 2.88 },
  { label: 'Le Mans', ratios: [2.85, 2.2, 1.88, 1.58, 1.35, 1.17], reverse: 2.85, finalDrive: 2.88 },
];

const damper = (slow_bump: number, fast_bump: number, slow_rebound: number, fast_rebound: number): DamperSettingsUnits => ({
  slow_bump,
  fast_bump,
  slow_rebound,
  fast_rebound,
});

const NO_DAMPER = damper(0, 0, 0, 0);

const MASS = 1025;
const WHEELBASE = 3.005;
/** Share of the sprung weight on the front axle [spec CG_LOCATION] */
const FRONT_WEIGHT = 0.46;
/** Hub masses [spec HUB_MASS] */
const HUB_FRONT_KG = 36;
const HUB_REAR_KG = 39;
/** Sprung load on a front / rear spring at static ride (N): the car less its hubs [derived] */
const SPRUNG_KG = MASS - 2 * HUB_FRONT_KG - 2 * HUB_REAR_KG;
const FRONT_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * FRONT_WEIGHT) / 2;
const REAR_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * (1 - FRONT_WEIGHT)) / 2;
/** Tyre radial rates at the static pressure [spec RATE, PRESSURE_STATIC] and their gain per psi [spec PRESSURE_SPRING_GAIN] */
const FRONT_TYRE_RATE = 364_400;
const REAR_TYRE_RATE = 383_579;
const TYRE_RATE_PER_PSI = 4085;
const STATIC_PSI = 24;
const IDEAL_PSI = 30;
/** The tyres' radial rates at the ideal pressure they run at hot (N/m) [spec, derived] */
const HOT_FRONT_TYRE_RATE = FRONT_TYRE_RATE + TYRE_RATE_PER_PSI * (IDEAL_PSI - STATIC_PSI);
const HOT_REAR_TYRE_RATE = REAR_TYRE_RATE + TYRE_RATE_PER_PSI * (IDEAL_PSI - STATIC_PSI);
/** The heave springs [spec HEAVE_FRONT / HEAVE_REAR] */
const FRONT_HEAVE = { springRate: 144_000, rodLength: 0.02, packerRange: 0.1, bumpStopUp: 0.06 };
const REAR_HEAVE = { springRate: 193_000, rodLength: 0.005, packerRange: 0.08, bumpStopUp: 0.08 };
/**
 * The mod measures its stops from the suspension's design position, with the springs (corner and heave) working on
 * their rod lengths (`mod-suspension.ts`): at static ride the fronts sit 2.5 mm into it and the rears 6.8 mm out of it,
 * so the stops are these far from static [spec ROD_LENGTH, PACKER_RANGE, BUMPSTOP_UP / DN; derived]
 */
const FRONT_STOPS = modCornerStops({
  staticLoadN: FRONT_STATIC_LOAD_N,
  springRate: 100_000,
  rodLength: 0.001,
  packerRange: 0.05,
  bumpStopUp: 0.055,
  bumpStopDn: 0.055,
  heave: FRONT_HEAVE,
});
const REAR_STOPS = modCornerStops({
  staticLoadN: REAR_STATIC_LOAD_N,
  springRate: 120_000,
  rodLength: 0.0275,
  packerRange: 0.05,
  bumpStopUp: 0.05,
  bumpStopDn: 0.05,
  heave: REAR_HEAVE,
});
const mm = (m: number) => Number(m.toFixed(4));

/**
 * Double wishbones front and rear on linear springs, with a heave spring on each axle, anti-roll bars, packers, bump
 * stops and two-stage dampers [spec suspensions.ini], the stops at their distance from static ride (above). The packers
 * come first, 47 / 29 mm up, then the bump stops 53 / 57 mm up, both at BUMP_STOP_RATE; the fronts droop 58 mm to their
 * stop, the rears 43 mm. The heave springs carry their share from static ride; their stops are 58 mm (the front's bump
 * stop) and 82 mm (the rear's packer) up, at their own BUMP_STOP_RATE. Hardpoints are [x inboard, y up, z forward] from
 * the wheel centre [spec]. Camber gain and roll-centre heights are what the kinematic solver gives on them at static
 * [derived].
 */
const SUSPENSIONS: SuspensionsData = {
  front: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // [spec STATIC_CAMBER]
    staticCamber: -3,
    // The hardpoints' camber gain and roll centre (`solveCornerKinematics3D`) [derived]
    camberGainKinematic: -4.3,
    // [spec SPRING_RATE, PROGRESSIVE_SPRING_RATE 0]
    springs: { wheel_rate: 100_000, helper_rate: 0, helper_range: 0 },
    // In contact from static ride; its bump stop before its packer [spec HEAVE_FRONT SPRING_RATE, BUMPSTOP_UP,
    // PACKER_RANGE, BUMP_STOP_RATE]
    heave: { rate: FRONT_HEAVE.springRate, gap: 0, packerGap: mm(Math.min(FRONT_STOPS.heavePackerGapM, FRONT_STOPS.heaveBumpStopGapM)), packerRate: 85_000 },
    // The packers, then the bump stop, both at BUMP_STOP_RATE [spec PACKER_RANGE, BUMPSTOP_UP, BUMP_STOP_RATE]
    bumpStop: { range: mm(FRONT_STOPS.packerGapM), rate: 150_000, progression: 0, hardStop: { range: mm(FRONT_STOPS.bumpStopGapM), rate: 150_000 } },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(FRONT_STOPS.droopM),
    rollCentreHeight: 0.0164,
    // [spec ARB FRONT]
    arb: 143_500,
    // As the JS P4's [est]
    camberComplianceDegPerKN: 0.035,
    hardpoints: [
      [0.6192, 0.06933, -0.0029],
      [0.6192, 0.06786, -0.3122],
      [0.6233, -0.0993, 0.0011],
      [0.6233, -0.1008, -0.2271],
      [0.078, 0.07802, -0.0191],
      [0.0418, -0.101, 0.005],
      [0.48, 0.0751, 0.0645],
      [0.04058, 0.0703, 0.1],
    ],
  },
  rear: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // [spec STATIC_CAMBER]
    staticCamber: -2.3,
    // The hardpoints' camber gain and roll centre (`solveCornerKinematics3D`) [derived]
    camberGainKinematic: -20.1,
    // [spec SPRING_RATE, PROGRESSIVE_SPRING_RATE 0]
    springs: { wheel_rate: 120_000, helper_rate: 0, helper_range: 0 },
    // In contact from static ride; its packer before its bump stop [spec HEAVE_REAR SPRING_RATE, PACKER_RANGE,
    // BUMPSTOP_UP, BUMP_STOP_RATE]
    heave: { rate: REAR_HEAVE.springRate, gap: 0, packerGap: mm(Math.min(REAR_STOPS.heavePackerGapM, REAR_STOPS.heaveBumpStopGapM)), packerRate: 85_000 },
    // [spec PACKER_RANGE, BUMPSTOP_UP, BUMP_STOP_RATE]
    bumpStop: { range: mm(REAR_STOPS.packerGapM), rate: 150_000, progression: 0, hardStop: { range: mm(REAR_STOPS.bumpStopGapM), rate: 150_000 } },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(REAR_STOPS.droopM),
    rollCentreHeight: 0.0686,
    // [spec ARB REAR]
    arb: 31_000,
    // As the JS P4's [est]
    camberComplianceDegPerKN: 0.035,
    latToeComplianceDegPerKN: 0.02,
    longToeComplianceDegPerKN: 0.015,
    hardpoints: [
      [0.5019, -0.02798, 0.42],
      [0.6046, -0.01233, -0.1433],
      [0.5902, -0.0989, 0.4],
      [0.6026, -0.0989, -0.1483],
      [0.1356, -0.0033, 0.0018],
      [0.0964, -0.0989, 0.06],
      [0.6046, -0.01233, -0.1433],
      [0.1356, -0.0033, -0.1623],
    ],
  },
  dampers_controller: {
    front: {
      // [spec DAMP_BUMP, DAMP_FAST_BUMP, DAMP_REBOUND, DAMP_FAST_REBOUND, DAMP_FAST_*THRESHOLD]
      base: damper(5000, 2400, 5000, 4000),
      // [spec HEAVE_FRONT DAMP_*]
      heave: damper(4660, 1700, 5610, 2660),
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
      heave: damper(4850, 1340, 5040, 2180),
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.1,
      fastReboundThresholdMs: 0.1,
      heaveFastThresholdMs: 0.088,
      heaveFastReboundThresholdMs: 0.18,
    },
  },
};

/** Tyre radius [spec tyres.ini RADIUS] */
const TYRE_RADIUS = 0.355;
/**
 * The ride-height pickups sit 0.207 m below the CG at the front and 0.215 m at the rear [spec car.ini RIDE
 * PICKUP_FRONT_HEIGHT / _REAR_]; the floor plane this model measures ride heights on is at their mean
 */
const PICKUP_FRONT_Y = -0.207;
const PICKUP_REAR_Y = -0.215;
const PICKUP_Y = 0.5 * (PICKUP_FRONT_Y + PICKUP_REAR_Y);
/**
 * The body's height at each axle is the tyre's loaded radius less the wheel centre's height in the body frame (BASEY
 * 0.085 m at the front, 0.080 m at the rear, plus the static offset): 0.262 m at the front, 0.275 m at the rear, so the
 * CG, 46 % of the weight forward, rides 0.269 m up [spec BASEY, RADIUS; derived]. The pickups sit 54 / 60 mm off the
 * ground at rest.
 */
const FRONT_BODY_HEIGHT = modBodyHeightM(TYRE_RADIUS, (FRONT_STATIC_LOAD_N + HUB_FRONT_KG * 9.81) / HOT_FRONT_TYRE_RATE, 0.085, FRONT_STOPS.staticOffsetM);
const REAR_BODY_HEIGHT = modBodyHeightM(TYRE_RADIUS, (REAR_STATIC_LOAD_N + HUB_REAR_KG * 9.81) / HOT_REAR_TYRE_RATE, 0.08, REAR_STOPS.staticOffsetM);
const CG_HEIGHT = Number((FRONT_BODY_HEIGHT + (REAR_BODY_HEIGHT - FRONT_BODY_HEIGHT) * (1 - FRONT_WEIGHT)).toFixed(4));
const FRONT_TARGET_HEIGHT = Number((FRONT_BODY_HEIGHT + PICKUP_Y).toFixed(4));
const REAR_TARGET_HEIGHT = Number((REAR_BODY_HEIGHT + PICKUP_Y).toFixed(4));
/** The body's pitch at rest (deg, + nose down) [derived] */
const STATIC_RAKE_DEG = (Math.asin((REAR_TARGET_HEIGHT - FRONT_TARGET_HEIGHT) / WHEELBASE) * 180) / Math.PI;
/** The axles' distance from the CG (m) [spec WHEELBASE, CG_LOCATION] */
const FRONT_AXLE_Z = WHEELBASE * (1 - FRONT_WEIGHT);
const REAR_AXLE_Z = -WHEELBASE * FRONT_WEIGHT;

// ---------------------------------------------------------------------------
// Aero [spec aero.ini, the *.lut files it names]: each element's CHORD × SPAN, POSITION and ANGLE, its tables × CL_GAIN /
// CD_GAIN
// ---------------------------------------------------------------------------

/** A table's values × a gain (CL_GAIN / CD_GAIN) */
const gain = (lut: LutPoints, k: number): LutPoints => lut.map(([x, v]) => [x, Number((v * k).toFixed(4))]);
/** A table moved along its axis */
const shiftX = (lut: LutPoints, dx: number): LutPoints => lut.map(([x, v]) => [Number((x + dx).toFixed(4)), v]);
/** A table that reads 1 everywhere [spec Neutral.lut] */
const NEUTRAL: LutPoints = [
  [-10, 1],
  [10, 1],
];
/** YAW_CL_GAIN as a table: CL × (1 + gain · |yaw| in radians), at the slide angles the car meets (|deg| → ×) */
const yawTable = (yawGain: number): LutPoints =>
  [0, 2, 5, 10, 20, 30].map((deg) => [deg, Number(Math.max(0, 1 + (yawGain * deg * Math.PI) / 180).toFixed(4))]);
/**
 * A floor element reads the body's whole rake as its angle; the data's elements read their ANGLE plus the body's pitch
 * from rest. Its table moves so that at rest it reads the element's ANGLE [derived]
 */
const atAngle = (lut: LutPoints, angleDeg: number): LutPoints => shiftX(lut, STATIC_RAKE_DEG - angleDeg);
/**
 * An element's ground-height table against the ride height this model reads it at: the element's own height is the
 * floor plane at its POSITION (that plane tilts with the rake) plus its height above that plane [spec POSITION,
 * derived], so its table moves by the difference at rest. `ref`: the axle whose ride height it reads
 */
const atOwnHeight = (lut: LutPoints, y: number, z: number, ref: 'front' | 'rear'): LutPoints => {
  const slope = (REAR_TARGET_HEIGHT - FRONT_TARGET_HEIGHT) / WHEELBASE;
  const own = y - PICKUP_Y - slope * (z - (ref === 'front' ? FRONT_AXLE_Z : REAR_AXLE_Z));
  return shiftX(lut, -own);
};

/** The body's drag against its pitch [spec WING_0 BODYCD.lut; its lift table, BODYCL.lut, is 0 at every angle] */
const BODY_CD: LutPoints = [
  [-2, 0.8],
  [0, 0.48],
  [2, 0.75],
];

/** The front element that reads the body's pitch [spec WING_3 FRONTAOACL.lut], −0.8 below −1.7° */
const FRONT_AOA_CL: LutPoints = [
  [-3, -0.8],
  [-1.72131, -0.8],
  [-1.62295, -0.76101],
  [-1.42623, -0.66679],
  [-1.22951, -0.57821],
  [-1.03279, -0.49458],
  [-0.83607, -0.41518],
  [-0.63934, -0.33932],
  [-0.44262, -0.26629],
  [-0.2459, -0.1954],
  [-0.04918, -0.12593],
  [0.14754, -0.05718],
  [0.34426, 0.01155],
  [0.54098, 0.08096],
  [0.7377, 0.15176],
  [0.93443, 0.22464],
  [1.13115, 0.30033],
  [1.32787, 0.37951],
  [1.52459, 0.46288],
  [1.72131, 0.55117],
  [1.91803, 0.64506],
  [2.11475, 0.74526],
  [2.31148, 0.85247],
  [2.5082, 0.9674],
  [2.70492, 1.09075],
  [2.90164, 1.22323],
];

/**
 * The front ground-effect element's lift against its height [spec WING_4 FRONTGHCL.lut]: 1.72 at 5 mm falling to 1.12 at
 * 50 mm, the table's end. The element rides ≈ 0.15 m up, past it, so it reads the end's 1.12 at any ride height the car
 * reaches
 */
const FRONT_GH_CL: LutPoints = [
  [0, 0],
  [0.005, 1.72239],
  [0.01034, 1.68861],
  [0.01568, 1.64458],
  [0.02102, 1.59028],
  [0.02636, 1.52573],
  [0.0317, 1.45091],
  [0.03703, 1.36584],
  [0.04237, 1.2705],
  [0.04771, 1.16491],
  [0.05, 1.11651],
];
/** Its drag against its height [spec FRONTGHCD.lut]: none at 135 mm, more either side */
const FRONT_GH_CD: LutPoints = [
  [0.115, 0.03],
  [0.135, 0],
  [0.155, 0.05],
];

/** The diffuser channels' angle tables [spec DIFFUSERAOACL.lut, DIFFUSERAOACD.lut]; at their ANGLE 25 they read the end */
const DIFFUSER_AOA_CL: LutPoints = [
  [0, 0],
  [8, 0.57],
  [10, 0.68],
  [12, 0.7],
  [14, 0.75],
  [16, 0.876],
  [18, 0.88],
  [20, 0.89],
  [22, 0.89],
  [24, 0.878],
];
const DIFFUSER_AOA_CD: LutPoints = [
  [0, 0],
  [8, 0.085],
  [10, 0.102],
  [12, 0.105],
  [14, 0.112],
  [16, 0.131],
  [18, 0.137],
  [20, 0.143],
  [22, 0.147],
  [24, 0.154],
];
/** Against their own height [spec DIFFUSERGHCL.lut, DIFFUSERGHCD.lut]: 1.10 at 187 mm, 1.28 from 212 */
const DIFFUSER_GH_CL: LutPoints = [
  [0, 0],
  [0.1865, 1.103],
  [0.199, 1.126],
  [0.2115, 1.281],
  [0.224, 1.288],
  [0.2365, 1.222],
  [0.249, 1.187],
];
const DIFFUSER_GH_CD: LutPoints = [
  [0, 0],
  [0.1865, 0.962],
  [0.199, 1.284],
  [0.2115, 1.29],
  [0.224, 1.284],
  [0.2365, 1.206],
  [0.249, 1.167],
];
/** The diffuser's POSITION [spec WING_5–8]: 0.07 m below the CG, 1.93 m behind it */
const DIFFUSER_Y = -0.07;
const DIFFUSER_Z = -1.934831;

/**
 * A diffuser channel [spec WING_5–8 DIFFUSER1–4]: 0.4 m long, 0.2 m wide outboard and 0.31 m inboard, at 25°, CL_GAIN 3
 * (2.5 on the right-hand outer one, DIFFUSER4) and CD_GAIN 1. This model has no element off the centre line, so the
 * four act on it
 */
const diffuser = (span: number, clGain: number): WingData => ({
  name: 'VENTURI_FLOOR',
  area: 0.4 * span,
  positionZ: DIFFUSER_Z,
  angleDeg: 0,
  heightRef: 'rear',
  lutAOA_CL: atAngle(gain(DIFFUSER_AOA_CL, clGain), 25),
  lutAOA_CD: atAngle(DIFFUSER_AOA_CD, 25),
  lutGH_CL_mult: atOwnHeight(DIFFUSER_GH_CL, DIFFUSER_Y, DIFFUSER_Z, 'rear'),
  lutGH_CD_mult: atOwnHeight(DIFFUSER_GH_CD, DIFFUSER_Y, DIFFUSER_Z, 'rear'),
  // [spec YAW_CL_GAIN −0.4]
  lutYaw_CL_mult: yawTable(-0.4),
  dragY: DIFFUSER_Y,
});

/**
 * The data's elements with their angle-of-attack and ground-height tables, their gains folded in [spec aero.ini]:
 *  - The body (WING_0): no lift, CD·A 0.48 m² level, 0.75–0.80 at 2° of pitch either way; it reads the body's pitch.
 *  - The front: one element that reads only the body's pitch (WING_3, −0.11 m² of CL·A level, a lift; 0.26 m² at 1° nose
 *    down, 0.55 at 1.7°) and one in ground effect at the same place (WING_4, CL_GAIN 1.5: 1.67 m² at the 1.12 its table
 *    ends on, as it rides 0.15 m up; its drag 0.035 m² there). Both 0.47 m ahead of the front axle.
 *  - The four diffuser channels (WING_5–8) at their 25°, past their angle tables' end (0.878): CL·A 0.93 m² × their
 *    ground table, 1.13–1.28 as the rear rides 2 mm lower or 11 mm higher than at rest; 0.55 m behind the rear axle.
 *  - The rear wing (WING_2) at its default 80 of the setup's 0–100: CL 0.249 × CL_GAIN 9.27 and CD 0.22 × CD_GAIN 1.35
 *    on 0.23 × 1.77 m, 0.94 / 0.12 m² of CL·A / CD·A, 0.61 m behind the rear axle.
 * Each element reads the ground at its own height: the front ones 91 mm above the floor plane at the front axle and the
 * diffuser 141 mm above it at the rear, so their tables move by that. At rest CL·A ≈ 3.7 m², ≈ 37 % of it on the front
 * axle, for CD·A ≈ 0.72 m².
 */
const AERO: AeroData = {
  front_lift: 0,
  rear_lift: 0,
  // The body's drag is its element's
  drag: 0,
  // [spec WING_0 POSITION]
  dragCentreY: 0.2,
  wings: [
    {
      // A floor element here only for its pitch-sensitive drag: no lift [spec WING_0, CHORD × SPAN 1 m², ANGLE 0]
      name: 'VENTURI_FLOOR',
      area: 1,
      positionZ: 0,
      angleDeg: 0,
      heightRef: 'mean',
      lutAOA_CL: [
        [-2, 0],
        [2, 0],
      ],
      lutAOA_CD: atAngle(BODY_CD, 0),
      lutGH_CL_mult: NEUTRAL,
      lutGH_CD_mult: NEUTRAL,
      dragY: 0.2,
    },
    {
      // [spec WING_3 FRONTAOA: CHORD × SPAN 1 m², POSITION, ANGLE 0, CL_GAIN 1, CD_GAIN 0; Neutral.lut on the ground]
      name: 'FRONT_WING',
      area: 1,
      positionZ: 2.09,
      angleDeg: 0,
      heightRef: 'front',
      lutAOA_CL: FRONT_AOA_CL,
      lutAOA_CD: [
        [-3, 0],
        [3, 0],
      ],
      lutGH_CL_mult: NEUTRAL,
      lutGH_CD_mult: NEUTRAL,
      lutYaw_CL_mult: yawTable(-0.18),
      dragY: -0.12,
    },
    {
      // [spec WING_4 FRONTGH: CHORD × SPAN 1 m², POSITION, ANGLE 0, CL_GAIN 1.5, CD_GAIN 1; Neutral.lut on the angle]
      name: 'FRONT_WING',
      area: 1,
      positionZ: 2.09,
      angleDeg: 0,
      heightRef: 'front',
      lutAOA_CL: gain(NEUTRAL, 1.5),
      lutAOA_CD: NEUTRAL,
      lutGH_CL_mult: atOwnHeight(FRONT_GH_CL, -0.12, 2.09, 'front'),
      lutGH_CD_mult: atOwnHeight(FRONT_GH_CD, -0.12, 2.09, 'front'),
      lutYaw_CL_mult: yawTable(-0.3),
      dragY: -0.12,
    },
    diffuser(0.2, 3),
    diffuser(0.31, 3),
    diffuser(0.31, 3),
    diffuser(0.2, 2.5),
    {
      name: 'REAR_WING',
      // [spec WING_2 RearWing: CHORD 0.23 × SPAN 1.77, POSITION, ANGLE 80 of the setup's 0–100; Neutral.lut on the ground]
      area: 0.23 * 1.77,
      positionZ: -1.994831,
      angleDeg: 80,
      heightRef: 'rear',
      // [spec RearWingCL.lut × CL_GAIN 9.27]: 0.1665 at 0, 0.249 at 80, 0.27 at 100, near linear
      lutAOA_CL: gain(
        [
          [-2, 0.1644],
          [0, 0.1665],
          [20, 0.1872],
          [40, 0.2079],
          [60, 0.2286],
          [80, 0.2493],
          [100, 0.27],
          [101, 0.271],
        ],
        9.27
      ),
      // [spec RearWingCD.lut × CD_GAIN 1.35]: 0.15 at 0, 0.22 at 80, 0.25 at 100
      lutAOA_CD: gain(
        [
          [-2, 0.1493],
          [0, 0.15],
          [10, 0.1544],
          [20, 0.16],
          [30, 0.1669],
          [40, 0.175],
          [50, 0.1844],
          [60, 0.195],
          [70, 0.2069],
          [80, 0.22],
          [90, 0.2344],
          [100, 0.25],
          [101, 0.2516],
        ],
        1.35
      ),
      lutGH_CL_mult: NEUTRAL,
      lutGH_CD_mult: NEUTRAL,
      lutYaw_CL_mult: yawTable(-0.18),
      dragY: 0.65,
    },
  ],
  // A closed body: a tow takes ≈ 25 % off its drag a car length behind, ≈ 14 % 30 m back (aero-wake.ts `TOW_DRAG_CUT`)
  towDragMult: 1.15,
  front_target_height: FRONT_TARGET_HEIGHT,
  rear_target_height: REAR_TARGET_HEIGHT,
  // The floor plane at the pickups' mean level [spec RIDE, derived]
  floorOffsetY: -(CG_HEIGHT - 0.5 * (FRONT_TARGET_HEIGHT + REAR_TARGET_HEIGHT)),
  // The body's ground collider: a skid 1.6 m wide, its underside 0.201 m below the CG, from 1.95 m ahead of it to 1.75 m
  // behind [spec colliders.ini COLLIDER_0 CENTRE, SIZE]
  plank: { y: -0.201, frontZ: 1.95, rearZ: -1.75 },
  drsTransitionS: 0.25,
  drsCloseThrottle: 0.5,
  airDensity: 1.225,
};

/**
 * 0.31 m wide on R 0.355 at both ends, rims R 0.254 [spec tyres.ini WIDTH, RADIUS, RIM_RADIUS]; the radius grows 0.021
 * mm per rad/s of spin, ≈ 4 mm at 250 km/h [spec RADIUS_ANGULAR_K]
 */
const GEOMETRY: TyreGeometry = {
  width: 0.31,
  radius: TYRE_RADIUS,
  rimRadius: 0.254,
  verticalRateScale: 1,
  radiusGrowthPerRadS: 2.1e-5,
};

/** Slip ratio at the peak of the drive force: tan(FRICTION_LIMIT_ANGLE) / CX_MULT of theoretical slip [derived] */
const peakSlipRatio = (frictionLimitDeg: number, cxMult: number) => {
  const theoretical = Math.tan((frictionLimitDeg * Math.PI) / 180) / cxMult;
  return Number((theoretical / (1 - theoretical)).toFixed(4));
};

/** Radial stiffness against inflation (psi gauge → N/m): RATE at the static pressure + PRESSURE_SPRING_GAIN per psi [spec] */
const pressureSpring = (rate: number): LutPoints =>
  [14, 18, 24, 27, 30, 33, 38].map((p) => [p, Math.round(rate + TYRE_RATE_PER_PSI * (p - STATIC_PSI))]);

/**
 * The "Medium" [spec tyres.ini FRONT / REAR, the only compound]: its peak μ against load from the data's own tables, 2.18
 * sideways and 2.05 along the tyre unloaded, 1.85 / 1.90 at FZ0 (2500 N), 1.58 / 1.61 at 5000 N, 1.21 / 1.30 at 10 kN
 * (the rear's 2–3 % more) [spec DY_CURVE, DX_CURVE]: they replace DY_REF / DX_REF and the LS_EXP power law. A brush tyre on
 * the data's shape: it peaks at 6.75° of slip angle (6.62° at the rear), the peak growing 3.4 % (3.8 %) per FZ0 of load,
 * and holds 88 % past it; the friction ellipse's exponent 2.135 [spec FRICTION_LIMIT_ANGLE, FLEX_GAIN, FALLOFF_LEVEL,
 * COMBINED_FACTOR]. Grip against tread temperature from the front's curve, full from 95 to 105 °C and never under 95 % of
 * it (the rear's within 0.3 % of it) [spec F_T_M.lut, R_T_M.lut]; heat capacities and cooling are this sim's GT3 slick's,
 * as the JS P4's [est]: the data's thermal constants are for another tyre model. Wear against distance slid from the
 * front's curve, 96 % at its end [spec F_W_M.lut]; the rear's keeps 0.6 % more (R_W_M.lut), and this model takes one
 * curve per compound.
 */
const MEDIUM: TyresCompoundData = {
  name: 'Medium',
  shortName: 'M',
  tyre_compound: 'PhysicsTyreCompound_Proto_Medium',
  // Sliding under load wears in proportion, counted per 2000 N of it, as the JS P4's [spec VIRTUALKM USE_LOAD]
  wear: {
    curve: [
      [0, 100],
      [0.225, 100],
      [0.7, 99.9],
      [3, 99.8],
      [5, 99.4],
      [7, 99.2],
      [12, 98.5],
      [15, 98.2],
      [20, 97.86],
      [28, 96.9],
      [32, 96.4],
    ],
    loadScaled: true,
    loadRefN: 2000,
  },
  front: GEOMETRY,
  rear: GEOMETRY,
  modelData: {
    // The tables at FZ0, and the power law the tables replace [spec FZ0, LS_EXPY, LS_EXPX]
    Dy0: 1.853,
    Dx0: 1.902,
    lsExpY: 0.5,
    lsExpX: 0.5,
    Fz0: 2500,
    // [spec DY_CURVE] peak μ against load (N)
    dyCurve: [
      [0, 2.176],
      [1000, 2.04],
      [2000, 1.9124],
      [3000, 1.7935],
      [4000, 1.682],
      [5000, 1.5768],
      [6000, 1.4796],
      [7000, 1.3926],
      [8000, 1.318],
      [9000, 1.2579],
      [10000, 1.214],
      [11000, 1.1786],
      [12000, 1.1476],
      [13000, 1.1206],
      [14000, 1.0974],
      [15000, 1.0775],
      [16000, 1.0607],
      [17000, 1.0465],
      [18000, 1.0348],
      [19000, 1.0251],
      [20000, 1.017],
      [21000, 1.0103],
      [22000, 1.0047],
      [23000, 0.9997],
      [24000, 0.995],
    ],
    // [spec DX_CURVE]
    dxCurve: [
      [0, 2.052],
      [1000, 1.95],
      [2000, 1.8539],
      [3000, 1.7647],
      [4000, 1.682],
      [5000, 1.6056],
      [6000, 1.5349],
      [7000, 1.4698],
      [8000, 1.4097],
      [9000, 1.3541],
      [10000, 1.303],
      [11000, 1.2581],
      [12000, 1.2198],
      [13000, 1.1877],
      [14000, 1.1613],
      [15000, 1.14],
      [16000, 1.1233],
      [17000, 1.1108],
      [18000, 1.1018],
      [19000, 1.096],
      [20000, 1.0927],
      [21000, 1.0915],
      [22000, 1.0918],
      [23000, 1.0931],
      [24000, 1.095],
    ],
    // A brush tyre, on the mod's own shape data: the peak slip angle [spec FRICTION_LIMIT_ANGLE], its growth with load
    // and with a soft tyre [spec FLEX_GAIN, PRESSURE_FLEX_GAIN], the fuller rising branch [spec XMU], the longitudinal
    // stiffness [spec CX_MULT], the grip lost to sliding speed [spec SPEED_SENSITIVITY] and the friction ellipse
    // [spec COMBINED_FACTOR]
    curve: 'brush',
    curveFullness: 0.2,
    friction_limit_angle: 6.75,
    peakSlipLoadGain: 0.0342,
    peakSlipPressureGain: 0.12,
    combinedExponent: 2.135,
    longStiffnessMult: 1.2,
    speedSensitivity: 0.0013,
    // Unused by a brush tyre (the magic-formula family's stiffness law)
    pKy2: 3.65,
    slip_ratio_limit: peakSlipRatio(6.75, 1.2),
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
    relaxationLengthX: 0.08,
    relaxationLengthY: 0.08,
    // 12 N + 0.000782 N·s²/m² per kN of load [spec ROLLING_RESISTANCE_0 / _1]
    rollingResistance: 0.012,
    rollingResistanceSpeedSq: 7.82e-7,
    // [spec ROLLING_RESISTANCE_SLIP]; no more past the peak slip, as the M6's [est]
    rollingResistanceSlipGain: 0.21,
    rollingResistanceSlipMax: 1,
    // [spec DAMP]
    verticalDamping: 1979,
    // [spec BRAKE_DX_MOD]
    brakeDxMod: -0.03,
  },
  thermalData: {
    // Grip against tread temperature (°C) [spec F_T_M.lut]
    thermalPerformanceCurve: [
      [20, 0.954],
      [30, 0.957],
      [40, 0.962],
      [50, 0.968],
      [60, 0.976],
      [70, 0.985],
      [80, 0.993],
      [90, 0.998],
      [95, 1],
      [105, 1],
      [110, 0.999],
      [120, 0.998],
      [130, 0.995],
      [140, 0.991],
      [150, 0.987],
      [160, 0.982],
      [170, 0.978],
      [180, 0.973],
      [190, 0.969],
      [200, 0.965],
    ],
    // The curve's full span [spec]
    optimalTempC: [95, 105],
    // [spec GRAIN_GAIN / GRAIN_GAMMA, BLISTER_GAIN / BLISTER_GAMMA]; the graining wears off as the tread slides
    tread: { grainGain: 0.13, grainGamma: 1.5, blisterGain: 0.08, blisterGamma: 1.5, wearOffWithSlip: true },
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
    pressureSpringCurve: pressureSpring(FRONT_TYRE_RATE),
    // [spec PRESSURE_RR_GAIN]
    pressureRollingGain: 1.15,
    pressureGripSensitivity: 1.0,
    // 0.2 % of grip per psi off the ideal [spec PRESSURE_D_GAIN]
    pressureGripLossPerPsi: 0.002,
    // Out of the data's 80 °C blankets [spec tyres.ini ADDITIONAL1 BLANKETS_TEMP]
    coldRefC: 80,
  },
  camberData: {
    // [spec CAMBER_GAIN, DCAMBER_0, DCAMBER_1]; no DCAMBER_LUT
    camberGain: 0.1327,
    contact_camber_c1: 1,
    contact_camber_c2: 40,
    dcamber0: 1.364,
    dcamber1: -9.77,
    dcamber0_x: 0,
    dcamber1_x: -6,
  },
  // The rear: its own load tables, peak slip angle and its load gain, relaxation length, scrub, damping, radial rate and
  // camber gain [spec REAR DY_CURVE, DX_CURVE, FRICTION_LIMIT_ANGLE, FLEX_GAIN, RELAXATION_LENGTH, ROLLING_RESISTANCE_1,
  // ROLLING_RESISTANCE_SLIP, DAMP, RATE, CAMBER_GAIN]; every other value the front's
  rearOverride: {
    modelData: {
      Dy0: 1.9,
      Dx0: 1.922,
      dyCurve: [
        [0, 2.2086],
        [1000, 2.0808],
        [2000, 1.9581],
        [3000, 1.8416],
        [4000, 1.7308],
        [5000, 1.6253],
        [6000, 1.5271],
        [7000, 1.4388],
        [8000, 1.3627],
        [9000, 1.3014],
        [10000, 1.2565],
        [11000, 1.2203],
        [12000, 1.1885],
        [13000, 1.1609],
        [14000, 1.1372],
        [15000, 1.1168],
        [16000, 1.0996],
        [17000, 1.0852],
        [18000, 1.0732],
        [19000, 1.0633],
        [20000, 1.0551],
        [21000, 1.0483],
        [22000, 1.0426],
        [23000, 1.0375],
        [24000, 1.0328],
      ],
      dxCurve: [
        [0, 2.0623],
        [1000, 1.9675],
        [2000, 1.8769],
        [3000, 1.7913],
        [4000, 1.7106],
        [5000, 1.6349],
        [6000, 1.564],
        [7000, 1.4982],
        [8000, 1.4371],
        [9000, 1.3808],
        [10000, 1.3291],
        [11000, 1.2837],
        [12000, 1.2451],
        [13000, 1.2127],
        [14000, 1.1861],
        [15000, 1.1646],
        [16000, 1.1478],
        [17000, 1.1352],
        [18000, 1.1263],
        [19000, 1.1205],
        [20000, 1.1173],
        [21000, 1.1162],
        [22000, 1.1167],
        [23000, 1.1182],
        [24000, 1.1202],
      ],
      friction_limit_angle: 6.62,
      peakSlipLoadGain: 0.038,
      slip_ratio_limit: peakSlipRatio(6.62, 1.2),
      relaxationLengthX: 0.0835,
      relaxationLengthY: 0.0835,
      rollingResistanceSpeedSq: 8.2e-7,
      rollingResistanceSlipGain: 0.23,
      verticalDamping: 2031,
    },
    pressureData: { pressureSpringCurve: pressureSpring(REAR_TYRE_RATE) },
    camberData: { camberGain: 0.1375 },
  },
};

/** The one dry tyre in all three dry slots, and rain tyres on its carcass [est]: the mod has none */
const TYRES = {
  PhysicsTyreCompound_Proto_Medium: MEDIUM,
  PhysicsTyreCompound_Proto_Intermediate: deriveRainCompound(MEDIUM, 'intermediate', 'PhysicsTyreCompound_Proto_Intermediate', 'Intermediate'),
  PhysicsTyreCompound_Proto_Wet: deriveRainCompound(MEDIUM, 'wet', 'PhysicsTyreCompound_Proto_Wet', 'Wet'),
} satisfies Partial<Record<PhysicsTyreCompound, TyresCompoundData>>;

/** Inertia of a box of the car's mass (a × b m across the axis) [spec car.ini INERTIA 1.78 × 0.92 × 4.03 m, derived] */
const box = (a: number, b: number) => (MASS / 12) * (a * a + b * b);

export const ORECA_07_CONFIG = {
  screenName: 'Oreca 07',
  chassis: {
    // With driver, no fuel [spec TOTALMASS]
    totalMassKg: MASS,
    // [spec CG_LOCATION]
    frontWeightFraction: FRONT_WEIGHT,
    // [spec WHEELBASE, TRACK]
    wheelbase: WHEELBASE,
    trackWidthFront: 1.57,
    trackWidthRear: 1.55,
    cgHeight: CG_HEIGHT,
    // [spec INERTIA]
    inertia: { pitch: box(0.92, 4.03), roll: box(1.78, 0.92), yaw: box(1.78, 4.03) },
    // [spec HUB_MASS]
    unsprungMassFront: HUB_FRONT_KG,
    unsprungMassRear: HUB_REAR_KG,
    // The tank sits 0.2 m behind the CG and 0.08 m below it [spec FUELTANK POSITION]
    fuelTank: { y: -0.08, z: -0.2 },
    // [spec tyres.ini ANGULAR_INERTIA]
    wheelInertiaFront: 2.02,
    wheelInertiaRear: 2.14,
    // 180° of rim lock each way on a 15:1 rack [spec STEER_LOCK, STEER_RATIO]
    maxRoadWheelDeg: 180 / 15,
    // A carbon-tub racing car's tie-rods and rack, as the JS P4's [est]
    steerComplianceDegPerKN: 0.05,
    // The kingpin (WBTYRE_BOTTOM → WBTYRE_TOP) leans back 7.7° and meets the ground 39 mm ahead of the contact patch
    // [derived]
    ffbMechanicalTrailM: 0.039,
    // Full force at 600 Nm of rack torque puts a RISE lap's p98 at 0.60, with the class's other cars (0.57-0.62), a
    // 150 km/h corner at 0.68 and parked at 30 % lock at 0.75 (at the R8 Hypercar's 550 Nm the lap read 0.66) [est]
    ffbReferenceNm: 600,
    // Hydraulic assist on the 15:1 rack, as the JS P4's [est]
    powerSteering: { steeringRatio: 15, deadbandNm: 24, rampNm: 12, maxRatio: 0.75 },
    // The body's plan at barrier height, measured from oreca-07.glb (`scripts/cars/measure-car-plans.ts`): 4.73 m long
    // and 1.9 m wide, from 2.12 m behind the CG to 2.61 m ahead of it
    bodyPlan: [[0, 2.49], [0.53, 2.48], [0.88, 2.1], [0.95, 1.84], [0.92, -2.24], [0, -2.24]],
    // A carbon tub with the engine behind it, as the JS P4's [est]
    chassisTorsion: { torsionalStiffnessNmPerDeg: 40_000, torsionalDampingNmsPerDeg: 320, frontRollInertiaShare: 0.45 },
  },
  engine: ENGINE,
  ers: ERS,
  performanceModes: { PSH: mode('PSH'), RAC: mode('RAC'), BAL: mode('BAL'), LIC: mode('LIC'), CHR: mode('CHR') },
  gearbox: GEARBOX,
  gearSets: GEAR_SETS,
  // 600 Nm clutch; the auto clutch bites at 1100 rpm and closes by 1320 [spec CLUTCH, AUTOCLUTCH MIN_RPM / MAX_RPM],
  // under the engine's 2600 rpm idle. On the throttle in first it slips at 5500 instead: closed at 1320 the engine bogs
  // to 1180 rpm and 0-100 took 5.06 s; from 5500 it is 3.32 s with the rears at 17 % slip, from 6500 3.02 s at 43 % (the
  // TC is off under 50 km/h) [est, flat-pad launches 10 Dec 2026]
  clutch: { maxTorqueNm: 600, biteRpm: 1100, lockRpm: 1320, launchRpm: 5500, antiStall: true },
  // Locking torque = preload + POWER / COAST × input torque [spec DIFFERENTIAL]
  differential: {
    type: 'LSD_Ramp',
    settings: { power: 0.45, coast: 0.6, preload: 40, friction_faces: 1, power_ramp_deg: 45, coast_ramp_deg: 45 },
    // Steel transaxle halfshafts with CV joints, as the JS P4's [est]
    halfshaft: { stiffnessNmPerRad: 12_500, dampingNmsPerRad: 65 },
  },
  // 3900 Nm at full pedal, 58 % of it on the front [spec brakes.ini MAX_TORQUE, FRONT_SHARE], bias adjustable in 0.2 %
  // steps [spec ADJUST_STEP]. No [TEMPS_*] in the data: the pads grip the same at every temperature. Iron discs [est]
  brakes: {
    maxTorqueNm: 3900,
    front_bias: 0.58,
    ebbStep: 0.002,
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
    soft: 'PhysicsTyreCompound_Proto_Medium',
    medium: 'PhysicsTyreCompound_Proto_Medium',
    hard: 'PhysicsTyreCompound_Proto_Medium',
    intermediate: 'PhysicsTyreCompound_Proto_Intermediate',
    wet: 'PhysicsTyreCompound_Proto_Wet',
  },
} satisfies CarPhysicsConfig;

/** The slick's peak brake and drive slip as the tyre model reads them (`nominalPeakBrakeSlip`, `nominalPeakDriveSlip`) */
const PEAK_BRAKE_SLIP = 0.0882;
const PEAK_DRIVE_SLIP = 0.1071;
/**
 * The switch's five positions [spec traction_control.lut]: 7, 9, 11, 13 and 15 % wheelspin. The table's second reads 0.9
 * (90 %, traction control all but off), between positions of 7 and 11 % in 2 % steps: a slip of the pen for 0.09 [est]
 */
const TC_POSITIONS = [0.07, 0.09, 0.11, 0.13, 0.15];
/** TC 1 is the data's loosest position, 15 % [spec traction_control.lut] */
const TC1_SHARE = tcOneShare(TC_POSITIONS[TC_POSITIONS.length - 1], PEAK_DRIVE_SLIP);
const TC_LEVELS = tcLevelsForPeak(PEAK_DRIVE_SLIP, TC1_SHARE);

/**
 * Traction control at 7 % wheelspin by default (the switch's first position), cycling at 333 Hz, off under 50 km/h [spec
 * electronics.ini]. The driver's levels are on the one TC scale every car shares (tc-levels.ts), on the slick's peak
 * drive slip: TC 1 at the data's loosest position. The car is new, with no switch positions of its own to keep, so the
 * autopilot reads the same table. The car has no ABS [spec ABS PRESENT=0]: the ABS table only feeds the assisted presets
 * and the autopilot, on the shared scale (abs-levels.ts) from the slick's peak brake slip, at the data's unused 14 % and
 * 100 Hz [derived]. The lateral and rear-slide terms are the GT3s' [est]
 */
export const ORECA_07_ELECTRONICS = {
  absLevels: [...ABS_LEVEL_PEAK_SHARE].reverse().map((share) => share * PEAK_BRAKE_SLIP),
  absDefault: 0.14,
  absRateHz: 100,
  tc1PeakShare: TC1_SHARE,
  tcLevels: TC_LEVELS,
  autopilotTcLevels: TC_LEVELS,
  tcDefault: TC_POSITIONS[0],
  tcRateHz: 333,
  tcMinSpeedKmh: 50,
  tcLateralTightening: { gain: 0.055, exponent: 1.3, floor: 0.5 },
  tcDryRearSlide: { gain: 1.0, from: 0.65 },
};
