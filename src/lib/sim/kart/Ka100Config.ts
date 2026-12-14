/**
 * KA100 Senior sprint kart vehicle data for `VehiclePhysics` (same data model as the f12026-car, see `F12026CarConfig`):
 * a 1050 mm wheelbase sprint kart on an air-cooled 100 cc two-stroke, a centrifugal clutch and a solid rear axle, with
 * no springs, no differential and a brake on the rear axle only.
 *
 * Its physics are ported from ohyeah2389's kart mod (https://github.com/ohyeah2389/Modular-Kart, commit 70189a03,
 * `Source/base/data` with the KA100 Senior's `car.addon.ini`), whose physics configuration is licensed under Creative
 * Commons Attribution-NonCommercial-ShareAlike 4.0 (https://creativecommons.org/licenses/by-nc-sa/4.0/). This file, as
 * an adaptation of it, is under the same licence, not the code's. Changes: the values mapped onto this sim's model and
 * units, the frame's flex taken as one torsion spring between the front and rear structures, stiffer than the
 * author's whole-frame rate so the inside rear lifts at a kart's 1 g, the kingpins' steering lift handed to
 * `steerJacking`, vertical damping in the tyres to settle the body (none in the data), the hubs' and axle's mass
 * placed at their wheels (the 43 % front weight is the whole kart's, the hubs' yaw inertia added, the wheels hanging no
 * lower than the frame holds them), the tyres' cornering peak set to a kart slick's 7° / 6° at every load with their grip held below 300 N, the
 * tyres' heat and warm start set to a kart tyre's temperatures, and the estimates this model needs that the data
 * doesn't state, each marked [est].
 *  - [spec]     taken from the mod's data (car / engine / drivetrain / suspensions / tyres / aero / brakes); the file
 *               and key are named where it helps
 *  - [derived]  computed from other values in this file
 *  - [est]      an estimate where this model needs a value the data doesn't have
 *
 * A kart has no suspension. The tyres are its springs, and the frame twists between its front and its rear: steering
 * through the front kingpins' 10° of inclination and 12.5° of caster on their long spindles pushes the inside front
 * wheel down and lifts the inside rear, which lets the solid axle turn. Here the corners carry the frame's stiffness in
 * bending (stiff springs), the frame's twist is the chassis torsion, and the kingpins lift the body as they turn
 * (`steerJacking`).
 */
import type { LutPoints } from '../lut';
import type {
  AeroData,
  CarPhysicsConfig,
  DamperSettingsUnits,
  PerformanceModeData,
  PerformanceModeName,
  SuspensionsData,
  TyreGeometry,
  TyresCompoundData,
} from '../f12026-car/F12026CarConfig';
import { SLICK_TRAITS } from '../wet-tyres';
import { modBodyHeightM, modCornerStops } from '../mod-suspension';
import { tcLevelsForPeak } from '../tc-levels';

/** Driveline efficiency of this model; the wheel torque curve is divided by it for crank torque */
const DRIVELINE_EFFICIENCY = 0.92;

/**
 * Torque after the driveline (rpm → Nm) [spec power.lut]: 12.8 Nm at 10 000 rpm, ≈ 18 hp at the wheels at 11 000,
 * falling away past 12 000 as a restricted two-stroke's does; nothing left by 30 000
 */
const WHEEL_TORQUE: [number, number][] = [
  [0, 5.79],
  [1000, 6.08],
  [2000, 6.58],
  [4000, 7.82],
  [6000, 9.5],
  [7113, 10.63],
  [7212, 10.68],
  [7305, 10.85],
  [7404, 10.95],
  [7591, 10.83],
  [7789, 10.89],
  [8010, 11.04],
  [8284, 11.66],
  [8412, 11.83],
  [8552, 12.08],
  [8697, 12.22],
  [8796, 12.23],
  [8942, 12.37],
  [9070, 12.54],
  [9169, 12.61],
  [9309, 12.57],
  [9572, 12.38],
  [9671, 12.34],
  [9764, 12.38],
  [9875, 12.51],
  [9968, 12.69],
  [10055, 12.78],
  [10166, 12.76],
  [10283, 12.59],
  [10429, 12.33],
  [10872, 11.41],
  [10977, 11.27],
  [11299, 10.54],
  [11445, 10.35],
  [11619, 10.31],
  [11923, 10.12],
  [12057, 10.11],
  [12605, 9.52],
  [13189, 8.69],
  [13305, 8.49],
  [13895, 8.13],
  [14052, 7.84],
  [14239, 7.64],
  [14355, 7.56],
  [14513, 7.61],
  [14641, 7.5],
  [14711, 7.39],
  [14909, 7.3],
  [15090, 7.13],
  [15219, 7.13],
  [15586, 6.85],
  [15883, 6.79],
  [16000, 6.58],
  [18000, 4.78],
  [20000, 3.62],
  [22000, 2.63],
  [24000, 1.7],
  [28000, 0.36],
  [30000, 0],
];

/** Crank power (kW) at the curve's points [derived] */
const POWER_CURVE: LutPoints = WHEEL_TORQUE.map(([rpm, nm]) => [rpm, ((nm / DRIVELINE_EFFICIENCY) * rpm * Math.PI) / 30 / 1000]);

/** The limiter [spec engine.ini LIMITER] */
const LIMITER_RPM = 16_000;

const ENGINE = {
  powerCurve: POWER_CURVE,
  // Linear overrun torque, 2.4 Nm at 10 000 rpm [spec COAST_REF, NON_LINEARITY 0]
  coastCurve: [
    [0, 0],
    [10_000, 2.4],
    [16_000, 3.84],
  ] as LutPoints,
  // A cable throttle on a gamma of 1.1 [spec THROTTLE_LUA THROTTLE_GAMMA]
  throttleResponseCurve: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1].map((x) => [x, Number((x ** 1.1).toFixed(4))]) as LutPoints,
  // [spec THROTTLE_LUA IDLE_RPM]
  idleRpm: 1600,
  // Engine 0.005 + gearbox 0.0005 [spec engine.ini / drivetrain.ini INERTIA]
  inertia: 0.0055,
  // 333 Hz limiter: the cut lasts one cycle [spec LIMITER_HZ]
  limiterCutS: 0.003,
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
 * One gear: a 10-tooth sprocket on the engine driving an 84-tooth one on the axle, 8.4:1, the data's default of its 23
 * gearings [spec drivetrain.ini FINAL, setup.ini FINAL_GEAR_RATIO]: ≈ 98 km/h at the 16 000 rpm limiter on the
 * 0.136 m rears, past the drag-limited top speed. No gearbox and no reverse
 */
const GEARBOX = {
  ratios: [1],
  // A kart has no reverse; the data's is imaginary [spec GEAR_R]
  reverse: 1,
  finalDrive: 8.4,
  shiftTimeS: 0.24,
  downshiftTimeS: 0.27,
  shiftTorqueFraction: 0,
  efficiency: DRIVELINE_EFFICIENCY,
  gears: {
    redline_rpm: LIMITER_RPM,
    upshift_rpm: LIMITER_RPM,
    downshift_rpm: 0,
    brake_downshift_rpm: 0,
  },
};

const damper = (slow_bump: number, fast_bump: number, slow_rebound: number, fast_rebound: number): DamperSettingsUnits => ({
  slow_bump,
  fast_bump,
  slow_rebound,
  fast_rebound,
});

const NO_DAMPER = damper(0, 0, 0, 0);

/** Total mass with the driver, no fuel [spec car.addon.ini TOTALMASS: 161 kg, SKUSA's KA100 Senior minimum] */
const MASS = 161;
/** [spec suspensions.ini HUB_MASS]: the front spindle and hub; the rear's share of the axle, hubs and sprocket */
const HUB_FRONT_KG = 5;
const HUB_REAR_KG = 20;
const G = 9.81;
/** The body: the kart and driver less the hubs [derived] */
const SPRUNG_KG = MASS - 2 * HUB_FRONT_KG - 2 * HUB_REAR_KG;
/** The kart's weight on its front axle [spec CG_LOCATION 0.43; 43/57 is a sprint kart's usual split, KartBalance] */
const KART_FRONT_WEIGHT = 0.43;
/**
 * The body's own CG, which this sim's `frontWeightFraction` places: the hubs (5 kg a side at the front, 20 at the rear)
 * ride at their axles, so the body sits further forward than the whole kart's 43 % [derived]
 */
const FRONT_WEIGHT = (KART_FRONT_WEIGHT * MASS - 2 * HUB_FRONT_KG) / SPRUNG_KG;
/** Sprung load on a front / rear corner at static ride (N) [derived] */
const FRONT_STATIC_LOAD_N = (SPRUNG_KG * G * FRONT_WEIGHT) / 2;
const REAR_STATIC_LOAD_N = (SPRUNG_KG * G * (1 - FRONT_WEIGHT)) / 2;

/**
 * The frame in bending at each corner (N/m at the wheel) [est]: the data has no springs, its chassis being rigid in
 * heave and flexing only in twist (below). Stiff enough that the tyres do the springing, short of what the sub-steps
 * can't hold on a 5 kg hub
 */
const FRAME_RATE = 300_000;
/**
 * The frame bottoms on its floor pan this far up [est]. The spindles and the axle's bearings are bolted to the frame, so
 * a wheel hangs no lower than the frame holds it: once the frame lifts off a corner its hub goes up with it [derived]
 */
const FRONT_STOPS = modCornerStops({ staticLoadN: FRONT_STATIC_LOAD_N, springRate: FRAME_RATE, rodLength: 0, packerRange: 0, bumpStopUp: 0.02, bumpStopDn: 0 });
const REAR_STOPS = modCornerStops({ staticLoadN: REAR_STATIC_LOAD_N, springRate: FRAME_RATE, rodLength: 0, packerRange: 0, bumpStopUp: 0.02, bumpStopDn: 0 });
const mm = (m: number) => Number(m.toFixed(4));

/**
 * No springs, bars or dampers in the data: each corner is the frame (above), damped lightly [est]. Hardpoints are
 * [x inboard, y up, z forward] from the wheel centre:
 *  - front: the kingpin's top and bottom joints [spec J0_POS, J1_POS]: 10° of inclination and 12.5° of caster, 0.158 m
 *    inboard of the wheel centre, on two short parallel virtual arms that stand in for the frame; the tie rod from the
 *    steering shaft's arm to the spindle at the data's default holes [spec DJ0_POS_A_2, DJ0_POS_B; setup.ini DEFAULT]
 *  - rear: the solid axle, as two parallel virtual arms and a toe link that hold the wheel square [derived]
 */
const SUSPENSIONS: SuspensionsData = {
  front: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    rockerProgressivityPerM: 0,
    // [spec STATIC_CAMBER]
    staticCamber: 0,
    camberGainKinematic: 0,
    springs: { wheel_rate: FRAME_RATE, helper_rate: 0, helper_range: 0 },
    heave: { rate: 0, gap: 1, packerGap: 1, packerRate: 0 },
    bumpStop: { range: mm(FRONT_STOPS.bumpStopGapM), rate: 1_000_000, progression: 0, hardStop: { range: mm(FRONT_STOPS.bumpStopGapM + 0.005), rate: 2_000_000 } },
    droopTravel: mm(FRONT_STOPS.droopM),
    rollCentreHeight: 0,
    // [spec ARB FRONT]
    arb: 0,
    steerJacking: true,
    hardpoints: [
      [0.463719, 0.033, 0.092684],
      [0.463719, 0.033, -0.107316],
      [0.452081, -0.033, 0.107316],
      [0.452081, -0.033, -0.092684],
      [0.163719, 0.033, -0.007316],
      [0.152081, -0.033, 0.007316],
      [0.485, -0.035, -0.086],
      [0.187, -0.043, -0.118],
    ],
  },
  rear: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    rockerProgressivityPerM: 0,
    staticCamber: 0,
    camberGainKinematic: 0,
    springs: { wheel_rate: FRAME_RATE, helper_rate: 0, helper_range: 0 },
    heave: { rate: 0, gap: 1, packerGap: 1, packerRate: 0 },
    bumpStop: { range: mm(REAR_STOPS.bumpStopGapM), rate: 1_000_000, progression: 0, hardStop: { range: mm(REAR_STOPS.bumpStopGapM + 0.005), rate: 2_000_000 } },
    droopTravel: mm(REAR_STOPS.droopM),
    rollCentreHeight: 0,
    // [spec ARB REAR]
    arb: 0,
    hardpoints: [
      [0.45, 0.05, 0.1],
      [0.45, 0.05, -0.1],
      [0.45, -0.05, 0.1],
      [0.45, -0.05, -0.1],
      [0.05, 0.05, 0],
      [0.05, -0.05, 0],
      [0.45, 0, -0.1],
      [0.05, 0, -0.1],
    ],
  },
  dampers_controller: {
    // The frame's own damping, and a little for the hub on its undamped tyre [est]
    front: {
      base: damper(600, 600, 600, 600),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.1,
      fastReboundThresholdMs: 0.1,
    },
    rear: {
      base: damper(1200, 1200, 1200, 1200),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.1,
      fastReboundThresholdMs: 0.1,
    },
  },
};

/** [spec suspensions.ini WHEELBASE] */
const WHEELBASE = 1.05;
/** Front 130 / rear 136 mm tyres [spec tyres.ini RADIUS] */
const FRONT_RADIUS = 0.13;
const REAR_RADIUS = 0.136;
/** Tyre rates at their 16 psi static pressure [spec RATE] */
const FRONT_TYRE_RATE = 65_000;
const REAR_TYRE_RATE = 90_000;
/**
 * The body's height at each axle: the loaded radius less the wheel centre's height in the body frame (BASEY −0.185)
 * [spec BASEY, RADIUS, RATE; derived]: the CG rides ≈ 0.31 m up with the driver
 */
const FRONT_BODY_HEIGHT = modBodyHeightM(FRONT_RADIUS, (FRONT_STATIC_LOAD_N + HUB_FRONT_KG * G) / FRONT_TYRE_RATE, -0.185, FRONT_STOPS.staticOffsetM);
const REAR_BODY_HEIGHT = modBodyHeightM(REAR_RADIUS, (REAR_STATIC_LOAD_N + HUB_REAR_KG * G) / REAR_TYRE_RATE, -0.185, REAR_STOPS.staticOffsetM);
const CG_HEIGHT = Number((FRONT_BODY_HEIGHT + (REAR_BODY_HEIGHT - FRONT_BODY_HEIGHT) * (1 - FRONT_WEIGHT)).toFixed(4));
/** The floor pan's 30 mm of ground clearance [est] */
const FLOOR_CLEARANCE = 0.03;

/**
 * The kart and its driver as one body element [spec aero.ini WING_0]: CD·A 0.41 m² at 0° (the table × CD_GAIN 0.7,
 * which the author tuned to an onboard top speed) and a little lift, CL·A −0.16, 0.1 m above the CG
 */
const AERO: AeroData = {
  front_lift: -0.16 * KART_FRONT_WEIGHT,
  rear_lift: -0.16 * (1 - KART_FRONT_WEIGHT),
  drag: 0.413,
  wings: [],
  front_target_height: FLOOR_CLEARANCE,
  rear_target_height: FLOOR_CLEARANCE,
  floorOffsetY: -(CG_HEIGHT - FLOOR_CLEARANCE),
  drsTransitionS: 0.25,
  drsCloseThrottle: 0.5,
  airDensity: 1.225,
};

const geometry = (width: number, radius: number): TyreGeometry => ({
  width,
  radius,
  // 5" rims [spec RIM_RADIUS]
  rimRadius: 0.0631,
  verticalRateScale: 1,
  // [spec RADIUS_ANGULAR_K, mm per rad/s]
  radiusGrowthPerRadS: 2.5e-5,
});

/**
 * Peak μ against load (N) [spec DY_CURVE / DX_CURVE tire_R70_*.lut]: a kart tyre's grip is high at its light loads. Below
 * 300 N the grip is held at its 300 N value [est]: the tables climb to μ 4 and 5 as the load goes to nothing, and a
 * lifting inside rear kept scrubbing on a few newtons at that grip, so the axle let go of the corner in a step
 */
const holdBelow = (lut: LutPoints, n: number): LutPoints => {
  const i = lut.findIndex(([x]) => x >= n);
  const [x0, y0] = lut[i - 1];
  const [x1, y1] = lut[i];
  const mu = y0 + ((y1 - y0) * (n - x0)) / (x1 - x0);
  return [[0, mu], [n, mu], ...lut.slice(lut[i][0] === n ? i + 1 : i)];
};
const LIGHT_LOAD_N = 300;
const FRONT_Y: LutPoints = [[0, 4], [60, 4], [100, 3.259], [200, 2.261], [300, 1.923], [400, 1.75], [500, 1.643], [600, 1.57], [800, 1.471], [1000, 1.406], [1500, 1.301], [2000, 1.228], [3000, 1.118], [5000, 0.944], [10000, 0.61]];
const FRONT_X: LutPoints = [[0, 4], [60, 4], [100, 3.364], [200, 2.369], [300, 2.033], [400, 1.863], [500, 1.758], [600, 1.687], [800, 1.593], [1000, 1.533], [1500, 1.439], [2000, 1.379], [3000, 1.292], [5000, 1.162], [10000, 0.922]];
const REAR_Y: LutPoints = [[0, 5], [80, 5], [100, 4.593], [200, 3.086], [300, 2.579], [400, 2.322], [500, 2.165], [600, 2.058], [800, 1.919], [1000, 1.83], [1500, 1.695], [2000, 1.61], [3000, 1.492], [5000, 1.317], [10000, 0.983]];
const REAR_X: LutPoints = [[0, 5], [80, 5], [100, 4.724], [200, 3.22], [300, 2.715], [400, 2.461], [500, 2.307], [600, 2.203], [800, 2.069], [1000, 1.986], [1500, 1.865], [2000, 1.794], [3000, 1.703], [5000, 1.582], [10000, 1.37]];

/** Tyre spring rate against pressure (psi → N/m): RATE at 16 psi plus PRESSURE_SPRING_GAIN per psi [spec] */
const pressureSpring = (rate: number, perPsi: number): LutPoints => [6, 16, 22, 32].map((psi) => [psi, rate + perPsi * (psi - 16)]);

/** The slip ratio at the drive force's peak for a peak slip angle (deg): a brush tyre's, tan α over 1 + tan α [derived] */
const peakSlipRatio = (deg: number) => {
  const t = Math.tan((deg * Math.PI) / 180);
  return Number((t / (1 + t)).toFixed(3));
};

/**
 * The kart's slicks [spec tyres.ini FRONT / REAR, "Hoosier R70"; MG SM2 sizes, 130 / 200 mm wide]: grip from the load
 * tables, ≈ 1.85 on the fronts and 2.25 on the rears at the static loads, peaking at 7° (front) and 6° (rear) of slip
 * and falling to 74 % past it
 */
const KART_SLICK: TyresCompoundData = {
  name: 'Kart slicks',
  shortName: 'S',
  tyre_compound: 'PhysicsTyreCompound_Kart_Slick',
  wetTraits: SLICK_TRAITS,
  // Grip (% of new) against km slid, under load [spec WEAR_CURVE tire_R70_wear.lut, VIRTUALKM USE_LOAD]
  wear: {
    curve: [
      [0, 99.95],
      [0.01, 100],
      [0.1, 100],
      [0.25, 99.7],
      [0.5, 98.2],
      [0.7, 97.6],
      [1.3, 97],
      [1.55, 95.5],
      [1.8, 92],
      [4.5, 75],
    ],
    loadScaled: true,
    loadRefN: 2000,
  },
  front: geometry(0.13, FRONT_RADIUS),
  rear: geometry(0.2, REAR_RADIUS),
  modelData: {
    // The load tables carry the grip; FZ0 is the data's reference load [spec FZ0]
    Dy0: 1.118,
    Dx0: 1.292,
    lsExpY: 1,
    lsExpX: 1,
    Fz0: 3000,
    dyCurve: holdBelow(FRONT_Y, LIGHT_LOAD_N),
    dxCurve: holdBelow(FRONT_X, LIGHT_LOAD_N),
    // A brush tyre on the data's shape. The peak slip angle: 7° at any load [est]. The data's 10° (8° at the rear)
    // shrinks under load by its FLEX_GAIN about the 3000 N reference load, which at a kart's 300 to 900 N puts the peak
    // at 15° (12°): a car tyre's, where kart slicks peak at 4 to 7° [Racecar Engineering]. Its growth with a soft tyre
    // [spec PRESSURE_FLEX_GAIN] and the combined slip's exponent [spec COMBINED_FACTOR]
    curve: 'brush',
    friction_limit_angle: 7,
    peakSlipLoadGain: 0,
    peakSlipPressureGain: -0.15,
    combinedExponent: 2.05,
    longStiffnessMult: 1,
    speedSensitivity: 0,
    // Unused by a brush tyre (the magic-formula family's stiffness law)
    pKy2: 4,
    // The drive and braking peak: the slip ratio of the data's 10° (8° at the rear) [spec FRICTION_LIMIT_ANGLE]
    slip_ratio_limit: peakSlipRatio(10),
    new_combined: false,
    fx_shift_SA: 0,
    fx_scale_SA: 0,
    fy_shift_SR: 0,
    fy_scale_SR: 0,
    // [spec FALLOFF_LEVEL, FALLOFF_SPEED]
    use_slip_falloff: true,
    falloff_level: 0.74,
    falloff_slope: 10,
    // [spec RELAXATION_LENGTH]
    relaxationLengthX: 0.1,
    relaxationLengthY: 0.1,
    // 14 N + 0.0004 N·s²/m² per kN of load [spec ROLLING_RESISTANCE_0 / _1]
    rollingResistance: 0.014,
    rollingResistanceSpeedSq: 4e-7,
    // [spec ROLLING_RESISTANCE_SLIP]
    rollingResistanceSlipGain: 0.4,
    rollingResistanceSlipMax: 1,
    // The data's DAMP is 0: its frame flex dampers settle the body there, and the stiff corners here leave them almost
    // still, so the tyres take it [est]: a kart slick at 16 psi is soft-walled and lossy. Without it the body bounces on
    // the tyres at 7 Hz for seconds. At 300 the kart hopped through 30 km/h hairpins at 11-13° of lock, between four
    // wheels and three: the inside rear landed, the solid axle shoved it forward, the yaw rate fell from 100 to 20°/s
    // and the kart vaulted onto its outside rear, the outside front in the air a fifth of the time. 400 still bounces
    // at 7-9 Hz; 800 holds it steady from 20 to 50 km/h at any lock, with cold or hot tyres (scripts/kart/hop-stats.ts)
    verticalDamping: 800,
    // [spec BRAKE_DX_MOD]
    brakeDxMod: 0.015,
  },
  thermalData: {
    // Grip against tread temperature (°C) [spec THERMAL_FRONT PERFORMANCE_CURVE tire_heat_slick_90_mu_A.lut]
    thermalPerformanceCurve: [
      [0, 0.66],
      [20, 0.77],
      [40, 0.875],
      [50, 0.92],
      [60, 0.959],
      [70, 0.986],
      [80, 0.997],
      [90, 1],
      [100, 0.997],
      [110, 0.989],
      [120, 0.976],
      [140, 0.937],
      [160, 0.887],
      [200, 0.782],
      [250, 0.64],
      [300, 0.5],
    ],
    optimalTempC: [85, 95],
    tread: { grainGain: 0, grainGamma: 1, blisterGain: 0, blisterGamma: 1, wearOffWithSlip: true },
    pressureHeat: { slipGain: 0.5, crownGain: 0.05 },
    // The tyre's heat [est], set to what kart tyres do: from the air's temperature to ≈ 70 °C in two or three hard laps,
    // then 75 to 85 °C (TKart, tyre makers' window). A front kart tyre's thin tread warms through quickly: its heat
    // capacities a fourteenth of the Liana's road tyre's, most of the sliding heat kept in the rubber, and its air and
    // road cooling scaled to its tread (about a quarter of a road car's, 0.86 m round and 0.11 m across) and its patch
    // (about a sixth, 300 N at 16 psi)
    surfaceHeatCapacity: 80,
    coreHeatCapacity: 475,
    slipHeatShare: 0.8,
    // Its rolling loss: the rolling resistance's 0.014 [spec ROLLING_RESISTANCE_0], the soft kart compound's hysteresis
    hysteresis: 0.014,
    surfaceToCore: 40,
    surfaceCooling: [0.72, 0.09],
    coreCooling: [0.54, 0.018],
    roadConductance: 2.7,
    thermalVerticalK: -0.001,
    thermalVerticalRefC: 80,
    // A 5" magnesium wheel in the open, with no brake inside it [est]
    rimGas: {
      rimHeatCapacityJK: 900,
      rimBrakeOverlapAreaM2: 0,
      discToRimEmissivity: 0,
      discToRimConvectionWK: [0, 0],
      rimToAmbientConvectionWK: [3, 0.2],
      rimToGasConductanceWK: 6,
      carcassToGasConductanceWK: 8,
      gasHeatCapacityJK: 6,
    },
  },
  pressureData: {
    // [spec PRESSURE_IDEAL]
    optimalPsi: 22,
    // [spec PRESSURE_STATIC], set cold
    setPsi: 16,
    pressureSpringCurve: pressureSpring(FRONT_TYRE_RATE, 2700),
    // [spec PRESSURE_RR_GAIN]
    pressureRollingGain: 0.6,
    pressureGripSensitivity: 1.0,
    // 0.3 % of grip per psi off the ideal [spec PRESSURE_D_GAIN]
    pressureGripLossPerPsi: 0.003,
    coldRefC: 20,
    // Raced without blankets: a kart's tyres reach the grid after an out lap at ≈ 60 °C [est], and on a cold start from
    // the garage (full realism) at the air's
    blanketC: 60,
  },
  camberData: {
    // [spec CAMBER_GAIN, DCAMBER_0, DCAMBER_1]
    camberGain: 0.04,
    contact_camber_c1: 1,
    contact_camber_c2: 40,
    dcamber0: 1.1,
    dcamber1: -13,
    dcamber0_x: 0,
    dcamber1_x: -6,
  },
  // The wider rear: its own tables, peak slip angle and its growth, relaxation length and rate [spec REAR]
  rearOverride: {
    modelData: {
      Dy0: 1.492,
      Dx0: 1.703,
      dyCurve: holdBelow(REAR_Y, LIGHT_LOAD_N),
      dxCurve: holdBelow(REAR_X, LIGHT_LOAD_N),
      friction_limit_angle: 6,
      peakSlipLoadGain: 0,
      slip_ratio_limit: peakSlipRatio(8),
      relaxationLengthX: 0.08,
      relaxationLengthY: 0.08,
      rollingResistanceSpeedSq: 2e-7,
    },
    pressureData: { pressureSpringCurve: pressureSpring(REAR_TYRE_RATE, 3200) },
    // The rear's heat [est], set to its temperature rather than its size: kart rears run ≈ 10 °C over the fronts
    // (TKart), from the drive, the rear-only brake and the solid axle's scrub. The rear tyre here does less of that work
    // than a real one, and on the front's values it ran 15 to 20 °C under them; with these it runs 5 to 10 °C over
    thermalData: {
      surfaceHeatCapacity: 24,
      coreHeatCapacity: 142.5,
      surfaceCooling: [0.18, 0.0225],
      coreCooling: [0.135, 0.0045],
      roadConductance: 0.675,
    },
  },
};

/** The body's equivalent box, 0.65 × 0.3 × 0.8 m, of its own mass [spec car.ini INERTIA, derived] */
const box = (a: number, b: number) => (SPRUNG_KG / 12) * (a * a + b * b);
/**
 * The hubs' own m·r² in yaw about the body's CG, at their axles and half the track out [derived]: they ride at their
 * wheels (`unsprungInertiaAtHubs`), and with them the kart's yaw inertia comes to ≈ 40 kg·m²
 */
const HUB_YAW =
  2 * HUB_FRONT_KG * ((0.98 / 2) ** 2 + (WHEELBASE * (1 - FRONT_WEIGHT)) ** 2) +
  2 * HUB_REAR_KG * ((1.157 / 2) ** 2 + (WHEELBASE * FRONT_WEIGHT) ** 2);

export const KA100_KART_CONFIG = {
  screenName: 'KA100 Kart',
  drivenAxle: 'rear',
  chassis: {
    totalMassKg: MASS,
    frontWeightFraction: FRONT_WEIGHT,
    wheelbase: WHEELBASE,
    // [spec TRACK less twice RIM_OFFSET]: 1.0 − 0.02 front, 1.217 − 0.06 rear
    trackWidthFront: 0.98,
    trackWidthRear: 1.157,
    cgHeight: CG_HEIGHT,
    inertia: { pitch: box(0.3, 0.8), roll: box(0.65, 0.3), yaw: box(0.65, 0.8) + HUB_YAW },
    unsprungMassFront: HUB_FRONT_KG,
    unsprungMassRear: HUB_REAR_KG,
    // The hubs and axle, a third of the kart, ride at their wheels: their inertia acts there, below and fore and aft of
    // the body's CG, not at it
    unsprungInertiaAtHubs: true,
    // [spec car.ini FUELTANK POSITION]
    fuelTank: { y: -0.147, z: 0.28 },
    // [spec ANGULAR_INERTIA]
    wheelInertiaFront: 0.15,
    wheelInertiaRear: 0.2,
    // 70° each way at the wheel on a 2.41:1 steering [spec STEER_LOCK, STEER_RATIO]
    maxRoadWheelDeg: 70 / 2.41,
    // 12.5° of caster on a 0.13 m tyre [derived]
    ffbMechanicalTrailM: 0.029,
    // The frame twists between its front and rear. The author's own figure for the whole frame is 350 Nm/deg
    // [spec suspensions.ini _EXTENSION_FLEX TORSIONAL_STIFFNESS, left in the file commented out]; the hinges the data
    // uses instead (FRONT_TORSION_0's 250 in series with FRONT_TORSION_1's 450 at each side) come to 196. On this
    // one-spring frame both are too soft to carry the kingpins' lift to the inside rear in time: at 196 the kart ploughs
    // at 0.5 g through a 30 km/h hairpin at full lock, and at 350 it lifts only past ≈ 1.2 g, with its fronts already at
    // their peak, so a driver who keeps them there never gets it off four wheels. At 500 [est] it lifts at ≈ 1 g, where
    // a sprint kart does (0.8 to 1.2 g), and holds 1.6 g on three wheels. The twist's damping [spec FRONT_DAMPER_0
    // 150 N·s/m at 0.5 m]. The front structure's share of the roll inertia: its 35 kg of 161 [spec BODY_1_MASS,
    // BODY_3_MASS], at the solver's floor [est]
    chassisTorsion: { torsionalStiffnessNmPerDeg: 500, torsionalDampingNmsPerDeg: 0.65, frontRollInertiaShare: 0.2, maxTwistDeg: 6 },
  },
  engine: ENGINE,
  ers: ERS,
  performanceModes: { PSH: mode('PSH'), RAC: mode('RAC'), BAL: mode('BAL'), LIC: mode('LIC'), CHR: mode('CHR') },
  gearbox: GEARBOX,
  // A centrifugal clutch: it bites at 4300 rpm and is home by 4700 [spec CLUTCH MAX_TORQUE, AUTOCLUTCH MIN_RPM, MAX_RPM]
  clutch: { maxTorqueNm: 14, biteRpm: 4300, lockRpm: 4700, antiStall: true },
  // A solid axle [spec DIFFERENTIAL POWER 1, COAST 1]: the preload holds the two rears together under any torque the
  // tyres can make [derived]
  differential: {
    type: 'LSD_Ramp',
    settings: { power: 1, coast: 1, preload: 5000, friction_faces: 1, power_ramp_deg: 45, coast_ramp_deg: 45 },
  },
  // One disc on the rear axle [spec brakes.ini FRONT_SHARE 0.001]. Its torque at each rear wheel [est]: a full pedal
  // takes the rears to their grip, ≈ 0.85 g from 80 km/h, and locks them only as the kart comes to rest, so most of the
  // pedal is usable; a locked solid axle swaps ends. The data's MAX_TORQUE of 42 is marked a guess, and its brakes run
  // on the extension's caliper model (MAX_PRESSURE_SUM, piston and disc sizes) instead
  brakes: {
    maxTorqueNm: 100,
    front_bias: 0.001,
    ebbStep: 0.01,
    brakeByWire: false,
    discMaterial: 'endurance-steel',
    padMuCurve: [[0, 1]],
    migration: { amount: 0, rampStart: 0 },
  },
  suspensions: SUSPENSIONS,
  aero: AERO,
  tyreCompounds: { PhysicsTyreCompound_Kart_Slick: KART_SLICK },
  compoundSlots: {
    soft: 'PhysicsTyreCompound_Kart_Slick',
    medium: 'PhysicsTyreCompound_Kart_Slick',
    hard: 'PhysicsTyreCompound_Kart_Slick',
    intermediate: 'PhysicsTyreCompound_Kart_Slick',
    wet: 'PhysicsTyreCompound_Kart_Slick',
  },
} satisfies CarPhysicsConfig;

/** No ABS and no traction control [spec electronics.ini PRESENT 0]; the tables only feed the assisted aids */
export const KA100_KART_ELECTRONICS = {
  absLevels: [0.06, 0.07, 0.08, 0.09, 0.1, 0.11, 0.12, 0.13, 0.14, 0.15, 0.16, 0.17],
  absDefault: 0.11,
  absRateHz: 250,
  // The driver's levels on the one TC scale every car shares (tc-levels.ts), on the soft tyre's 11.7 % peak drive
  // slip. The switch positions above are the autopilot's, which the AI races on as before
  tcLevels: tcLevelsForPeak(0.1174),
  autopilotTcLevels: [0.05, 0.06, 0.07, 0.08, 0.09, 0.1, 0.11, 0.12, 0.13, 0.14, 0.15, 0.16],
  tcDefault: 0.1,
  tcRateHz: 150,
  tcMinSpeedKmh: 20,
  tcLateralTightening: { gain: 0.05, exponent: 1.3, floor: 0.6 },
  /** A kart has no engine computer to cut its spark: the assisted TC closes its throttle, as the road class's do */
  tcStyle: 'road' as const,
};
