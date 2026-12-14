/**
 * ETSEIB Motorsport CAT04 vehicle data for `VehiclePhysics` (same data model as the f12026-car, see `F12026CarConfig`):
 * a Formula Student single-seater, 319 kg with its driver, a 600 cc motorcycle engine behind the driver turning to
 * 12 000 rpm through its own six-speed sequential box, a chain to a ramp differential and rear-wheel drive.
 *
 * The numbers come from iballobar13's ETSEIB Motorsport CAT04, mapped onto this model:
 *  - [spec]     taken from the mod's data (car / engine / drivetrain / suspensions / dampers / tyres / aero / brakes /
 *               setup / electronics); the file and key are named where it helps
 *  - [derived]  computed from other values in this file
 *  - [est]      an estimate where this model needs a value the mod's data doesn't have
 *
 * No hybrid, turbo, DRS, ABS or traction control (electronics.ini PRESENT 0 for both). Double wishbones at both ends
 * on pushrods with progressive springs and no heave element, one dry tyre (the Hoosier R20), and one aero element: the
 * body, which lifts a little and drags a lot (no wings). 43 % of the weight on the front axle.
 *
 * The gearbox is a motorcycle's: neutral sits between first and second (`GearBoxData.pattern` 'motorcycle'), as the
 * mod's own gearbox script has it.
 *
 * Not carried: the tyres' camber-dependent vertical rate (CAMBER_SPRING_MULT) and their DROPOFF factors, the brakes'
 * own heat model (this sim's), the fuel-flow table (its consumption is the per-rpm figure), the AI's hints (ai.ini) and
 * the damage data.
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
} from '../f12026-car/F12026CarConfig';
import { deriveRainCompound } from '../f12026-car/F12026CarConfig';
import { modBodyHeightM } from '../mod-suspension';
import { tcLevelsForPeak } from '../tc-levels';
import { ABS_LEVEL_PEAK_SHARE } from '../abs-levels';

/** Driveline efficiency of this model; the wheel torque curve is divided by it for crank torque */
const DRIVELINE_EFFICIENCY = 0.92;

/**
 * Wheel torque curve (rpm → Nm) [spec power.lut]: 60 Nm at 7000 rpm, ≈ 52 kW (70 hp) at the wheels from 9500 to
 * 10 500 rpm, falling to the 12 000 rpm limiter
 */
const WHEEL_TORQUE: [number, number][] = [
  [0, 0],
  [500, 0],
  [1500, 12.98],
  [2000, 22.51],
  [2500, 32.04],
  [3000, 40.31],
  [3500, 45.07],
  [4000, 41.2],
  [4500, 41.35],
  [5000, 48.92],
  [5500, 49.23],
  [6000, 52.48],
  [6500, 53.26],
  [7000, 60.04],
  [7500, 57.84],
  [8000, 54.06],
  [8500, 47.71],
  [9000, 46.68],
  [9500, 48.76],
  [10000, 49.33],
  [10500, 48.5],
  [11000, 44.51],
  [11500, 38.32],
  [12000, 32.63],
];

/** Crank power (kW) at the curve's points [derived]: ≈ 57 kW (77 hp) at 10 000 rpm */
const POWER_CURVE: LutPoints = WHEEL_TORQUE.map(([rpm, nm]) => [rpm, ((nm / DRIVELINE_EFFICIENCY) * rpm * Math.PI) / 30 / 1000]);

/** The idle [spec engine.ini MINIMUM] */
const IDLE_RPM = 3400;
/** The limiter [spec LIMITER] */
const LIMITER_RPM = 12_000;

const ENGINE = {
  powerCurve: POWER_CURVE,
  // Linear overrun torque from nothing at idle, 27.6 Nm at 12 000 rpm [spec COAST_REF, NON_LINEARITY 0]
  coastCurve: [
    [0, 0],
    [IDLE_RPM, 0],
    [LIMITER_RPM, 27.6],
  ] as LutPoints,
  // A linear pedal (the data has no throttle table)
  throttleResponseCurve: [
    [0, 0],
    [1, 1],
  ] as LutPoints,
  // Throttle and intake filling, as the 496R's [est]
  torqueResponseS: { rise: 0.03, fall: 0.02 },
  idleRpm: IDLE_RPM,
  // Engine 0.0238 + gearbox 0.023 [spec engine.ini / drivetrain.ini INERTIA]
  inertia: 0.0468,
  // 25 Hz limiter: the cut lasts one cycle [spec LIMITER_HZ]
  limiterCutS: 1 / 25,
  // A tenth of a change in air density reaches the torque [spec ALTITUDE_SENSITIVITY]
  airDensitySensitivity: 0.1,
};

const NONE: LutPoints = [
  [0, 0],
  [13_000, 0],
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
    [200, 0],
  ],
  socFloor: 0,
  brakeHarvestScale: 0,
  liftHarvestScale: 0,
  topGearClipHarvestW: 0,
  partThrottleHarvestW: 0,
  coastTorqueScale: 1,
  ebbOffset: 0,
});

/** The engine's six ratios [spec drivetrain.ini GEAR_1..6, GEAR_R] */
const RATIOS = [5.805, 4.222, 3.519, 3.048, 2.753, 2.55];
const REVERSE = 5.805;

/**
 * The garage's nine chain sprockets, the front's teeth over the rear's [spec setup.ini FINAL_GEAR_RATIO, final.rto]:
 * 12/51 (4.25, the data's FINAL) reaches ≈ 108 km/h at the limiter in sixth, 14/47 (3.357) ≈ 137
 */
const SPROCKETS: [string, number][] = [
  ['12/51', 4.25],
  ['12/49', 4.083],
  ['13/51', 3.923],
  ['12/47', 3.917],
  ['13/49', 3.769],
  ['14/51', 3.643],
  ['13/47', 3.615],
  ['14/49', 3.5],
  ['14/47', 3.357],
];
const GEAR_SETS = SPROCKETS.map(([label, finalDrive]) => ({ label, ratios: RATIOS, reverse: REVERSE, finalDrive }));

/**
 * Six-speed sequential on the 12/51 sprockets [spec drivetrain.ini], neutral between first and second as a
 * motorcycle's (`pattern`). 110 ms up with the ignition cut for 115 ms, 120 ms down [spec CHANGE_UP_TIME,
 * AUTO_CUTOFF_TIME, CHANGE_DN_TIME]. The clutch works on the changes (USE_ON_CHANGES 1): up, it is out from 15 to
 * 130 ms and home by 230; down, out from 15 to 140 and home by 240 [spec UPSHIFT_PROFILE, DOWNSHIFT_PROFILE]. The data
 * has no electronic blip (no AUTOBLIP): the driver's own, 60 % over 20 ms [est], without which the engine's inertia
 * through the short gears drags the rears to a lock on every down-shift. No down-shift protection (DOWNSHIFT_PROTECTION
 * ACTIVE 0): a gear lands as far over the limiter as the engine survives, to its damage threshold [spec engine.ini
 * DAMAGE RPM_THRESHOLD 15 500]
 */
const GEARBOX = {
  ratios: [...RATIOS],
  reverse: REVERSE,
  finalDrive: 4.25,
  shiftTimeS: 0.11,
  downshiftTimeS: 0.12,
  // As the 496R's [est]
  shiftTorqueFraction: 0.1,
  upshiftNeutralS: 0.11,
  upshiftCutS: 0.115,
  downshift: {
    neutralS: 0.12,
    clutchReleaseS: 0.14,
    clutchHomeS: 0.24,
    blip: { level: 0.6, riseS: 0.02 },
    overRevRpm: 15_500 - LIMITER_RPM,
  },
  // The engine's own box, neutral between first and second, by the mod author's gearbox script
  pattern: 'motorcycle' as const,
  efficiency: DRIVELINE_EFFICIENCY,
  gears: {
    redline_rpm: LIMITER_RPM,
    // [spec AUTO_SHIFTER UP, DOWN]
    upshift_rpm: 11_600,
    downshift_rpm: 6200,
    // Into a braking zone the auto box clicks down while the lower gear lands under 11 000 rpm [est]
    brake_downshift_rpm: 11_000,
  },
};

const damper = (slow_bump: number, fast_bump: number, slow_rebound: number, fast_rebound: number): DamperSettingsUnits => ({
  slow_bump,
  fast_bump,
  slow_rebound,
  fast_rebound,
});

const NO_DAMPER = damper(0, 0, 0, 0);

const MASS = 319;
const WHEELBASE = 1.525;
/** Share of the sprung weight on the front axle [spec CG_LOCATION] */
const FRONT_WEIGHT = 0.43;
/** Hub masses [spec HUB_MASS] */
const FRONT_HUB_KG = 11.3;
const REAR_HUB_KG = 11.7;
/** Sprung load on a front / rear spring at static ride (N): the car less its hubs [derived] */
const SPRUNG_KG = MASS - 2 * FRONT_HUB_KG - 2 * REAR_HUB_KG;
const FRONT_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * FRONT_WEIGHT) / 2;
const REAR_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * (1 - FRONT_WEIGHT)) / 2;
/** Tyre radial rate at the static pressure [spec RATE, PRESSURE_STATIC] and its gain per psi [spec PRESSURE_SPRING_GAIN] */
const TYRE_RATE = 98_600;
const TYRE_RATE_PER_PSI = 5697;
const STATIC_PSI = 8;
const IDEAL_PSI = 12;
/** The tyres' radial rate at the ideal pressure they run at hot (N/m) [spec, derived] */
const HOT_TYRE_RATE = TYRE_RATE + TYRE_RATE_PER_PSI * (IDEAL_PSI - STATIC_PSI);

/**
 * A corner of the mod's suspension at static ride: its spring works on its rod length plus the travel from the design
 * position, with the progressive rate the data adds per metre of that (FIX_PROGRESSIVE_RATE 1: F = k·x + ½·p·x²). The
 * stops are measured from the design position (`mod-suspension.ts`), so they sit these far from static [spec
 * SPRING_RATE, PROGRESSIVE_SPRING_RATE, ROD_LENGTH, PACKER_RANGE, BUMPSTOP_UP / DN; derived]
 */
function progressiveCorner(c: { staticLoadN: number; k: number; p: number; rodLength: number; packerRange: number; bumpStopUp: number; bumpStopDn: number }) {
  // ½·p·x² + k·x − load = 0
  const x = (-c.k + Math.sqrt(c.k * c.k + 2 * c.p * c.staticLoadN)) / c.p;
  const d = x - c.rodLength;
  // The rate at static ride, and its growth per metre of travel from there
  const rate = c.k + c.p * x;
  // This model's rocker leverage scales the whole spring force by (1 + ρ·z)²: matched to the data's force at static
  // ride to second order, its slope (rate + 2ρ·load) and its curvature (2ρ·rate + ρ²·load = ½·p)
  const a = 3 * c.staticLoadN;
  const rho = (2 * rate - Math.sqrt(4 * rate * rate - 4 * a * 0.5 * c.p)) / (2 * a);
  return {
    staticOffsetM: d,
    packerGapM: c.packerRange - c.rodLength - d,
    bumpStopGapM: c.bumpStopUp - d,
    droopM: c.bumpStopDn + d,
    wheelRate: rate - 2 * rho * c.staticLoadN,
    rockerProgressivityPerM: rho,
  };
}

/**
 * Front: 10 580 N/m + 32 700 N/m per metre, on a 29 mm rod: static ride sits 21.5 mm into the travel, where the rate
 * is 12 230 N/m. The packer is 49.5 mm up, the bump stop 30.5 mm (at BUMP_STOP_RATE 10 N/m: none), the droop stop
 * 23.5 mm down [spec, derived]
 */
const FRONT_CORNER = progressiveCorner({
  staticLoadN: FRONT_STATIC_LOAD_N,
  k: 10_580,
  p: 32_700,
  rodLength: 0.029,
  packerRange: 0.1,
  bumpStopUp: 0.052,
  bumpStopDn: 0.002,
});
/**
 * Rear: 23 090 N/m + 70 530 N/m per metre on a 29 mm rod: static ride 2.5 mm into the travel, 25 310 N/m there. The
 * packer 68.5 mm up, the bump stop 26.5 mm (10 N/m: none), the droop stop 23.5 mm down [spec, derived]
 */
const REAR_CORNER = progressiveCorner({
  staticLoadN: REAR_STATIC_LOAD_N,
  k: 23_090,
  p: 70_530,
  rodLength: 0.029,
  packerRange: 0.1,
  bumpStopUp: 0.029,
  bumpStopDn: 0.021,
});
const mm = (m: number) => Number(m.toFixed(4));
/** No heave element: a spring that never engages */
const NO_HEAVE = { rate: 0, gap: 1, packerGap: 1, packerRate: 0 };
/**
 * The packers: the data's are its travel limit, a stop it doesn't state the rate of. A stiff one [est, the Zonda's
 * stops]. Its bump stops, at 10 N/m [spec BUMP_STOP_RATE], are left out: they hold nothing
 */
const PACKER_RATE = 250_000;

/**
 * Double wishbones front and rear on pushrods: the mod's springs (their progressive rate as the rocker's leverage,
 * above), anti-roll bars, packers and dampers [spec suspensions.ini, dampers.ini], the stops at their distance from
 * static ride. Hardpoints are [x inboard, y up, z forward] from the wheel centre [spec]. Camber gain and roll-centre
 * heights are what the kinematic solver gives on them at static [derived]: −76.5 °/m at both ends, the roll centre
 * 109 mm up at the front and 53 mm at the rear. The tie rods steer each wheel as it moves, as the data's do: a front
 * toes out 0.3° at 20 mm of droop and in 0.46° at 20 mm of bump, a rear 0.6° the other way.
 *
 * The data's dampers are tables (DAMPER_LUTS 1, dampers.ini), this model's two slopes and a knee: fitted over
 * 0–0.5 m/s, they stay within 7 N (front bump), 11 N (front rebound), 3 N (rear bump) and 14 N (rear rebound) of the
 * tables, 4–6 % of the force there. The rear tables have a "0.05" row between 0.0025 and 0.01 m/s, read as 0.005
 * [spec, derived]
 */
const SUSPENSIONS: SuspensionsData = {
  front: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // [spec STATIC_CAMBER]
    staticCamber: 0,
    camberGainKinematic: -76.5,
    springs: { wheel_rate: Math.round(FRONT_CORNER.wheelRate), helper_rate: 0, helper_range: 0 },
    rockerProgressivityPerM: Number(FRONT_CORNER.rockerProgressivityPerM.toFixed(3)),
    heave: NO_HEAVE,
    // [spec PACKER_RANGE]
    bumpStop: { range: mm(FRONT_CORNER.packerGapM), rate: PACKER_RATE, progression: 0 },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(FRONT_CORNER.droopM),
    rollCentreHeight: 0.1093,
    // [spec ARB FRONT, FRONT_MOTION_RATIO 1]
    arb: 8170,
    // As the Zonda's [est]
    camberComplianceDegPerKN: 0.035,
    hardpoints: [
      [0.275, 0.0455, 0.153],
      [0.285, 0.0435, -0.165],
      [0.36, -0.113, 0.15],
      [0.36, -0.108, -0.14],
      [0.032, 0.127, -0.003],
      [0.007, -0.111, 0.011],
      [0.385, -0.095, 0.077],
      [0.03, -0.088, 0.048],
    ],
  },
  rear: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // [spec STATIC_CAMBER]
    staticCamber: -1.2,
    camberGainKinematic: -76.8,
    springs: { wheel_rate: Math.round(REAR_CORNER.wheelRate), helper_rate: 0, helper_range: 0 },
    rockerProgressivityPerM: Number(REAR_CORNER.rockerProgressivityPerM.toFixed(3)),
    heave: NO_HEAVE,
    bumpStop: { range: mm(REAR_CORNER.packerGapM), rate: PACKER_RATE, progression: 0 },
    droopTravel: mm(REAR_CORNER.droopM),
    rollCentreHeight: 0.0527,
    // [spec ARB REAR, REAR_MOTION_RATIO 1]
    arb: 5920,
    // As the Zonda's [est]
    camberComplianceDegPerKN: 0.035,
    latToeComplianceDegPerKN: 0.02,
    longToeComplianceDegPerKN: 0.015,
    hardpoints: [
      [0.3, 0.01, 0.075],
      [0.27, -0.01, -0.205],
      [0.31, -0.135, 0.1],
      [0.31, -0.135, -0.22],
      [0.028, 0.12, 0.02],
      [0.012, -0.1, 0],
      [0.27, -0.005, -0.235],
      [0.028, 0.12, -0.025],
    ],
  },
  dampers_controller: {
    front: {
      // [spec damp_bump_f_0.lut, damp_reb_f_0.lut; fitted]
      base: damper(1070, 142, 1500, 193),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.08,
      fastReboundThresholdMs: 0.095,
    },
    rear: {
      // [spec damp_bump_r_0.lut, damp_reb_r_0.lut; fitted]
      base: damper(1730, 273, 2395, 365),
      heave: NO_DAMPER,
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.062,
      fastReboundThresholdMs: 0.063,
    },
  },
};

/** Tyre radius [spec tyres.ini RADIUS] */
const TYRE_RADIUS = 0.26035;
/** The wheel centres sit 20 mm below the CG's level in the body frame [spec BASEY] */
const BASE_Y = -0.02;
/**
 * The body's height at each axle is the tyre's loaded radius less the wheel centre's height in the body frame (BASEY
 * plus the static offset): 0.253 m at the front, 0.271 m at the rear, so the CG, 43 % of the weight forward, rides
 * 0.263 m up [spec BASEY, RADIUS; derived]. The ride-height pickups sit 0.15 m (front) and 0.17 m (rear) below the CG's
 * level [spec car.ini RIDE]: 103 / 101 mm off the ground at rest.
 */
const FRONT_PICKUP_Y = -0.15;
const REAR_PICKUP_Y = -0.17;
const FRONT_BODY_HEIGHT = modBodyHeightM(TYRE_RADIUS, (FRONT_STATIC_LOAD_N + FRONT_HUB_KG * 9.81) / HOT_TYRE_RATE, BASE_Y, FRONT_CORNER.staticOffsetM);
const REAR_BODY_HEIGHT = modBodyHeightM(TYRE_RADIUS, (REAR_STATIC_LOAD_N + REAR_HUB_KG * 9.81) / HOT_TYRE_RATE, BASE_Y, REAR_CORNER.staticOffsetM);
const CG_HEIGHT = Number((FRONT_BODY_HEIGHT + (REAR_BODY_HEIGHT - FRONT_BODY_HEIGHT) * (1 - FRONT_WEIGHT)).toFixed(4));
const FRONT_TARGET_HEIGHT = Number((FRONT_BODY_HEIGHT + FRONT_PICKUP_Y).toFixed(4));
const REAR_TARGET_HEIGHT = Number((REAR_BODY_HEIGHT + REAR_PICKUP_Y).toFixed(4));
/** Floor plane between the pickups [spec RIDE]: the height this model reads the ride at, both axles */
const FLOOR_Y = 0.5 * (FRONT_PICKUP_Y + REAR_PICKUP_Y);

/**
 * The body element [spec aero.ini WING_0]: chord 1 × span 1 m at 0°, 0.155 m ahead of the CG, CL −0.18 (lift) and CD
 * 0.717 there [spec wing_body_AOA_CL.lut, wing_body_AOA_CD.lut × CL_GAIN 1, CD_GAIN 1]: 0.18 m² of lift and 0.717 m² of
 * drag, as body lift at the axles. Its angle-of-attack tables move it little over the car's ±1° of pitch (CL −0.17 to
 * −0.19). No ground-height table (empty.lut) and no yaw gain. The data's three other elements (Gas, Brake, Clutch) have
 * no lift or drag: they only move the pedals in the model
 */
const BODY_CLA = -0.18;
/** The front axle carries the share of a load at the CG-to-rear-axle distance (FRONT_WEIGHT × wheelbase) plus 0.155 m */
const BODY_FRONT_SHARE = (FRONT_WEIGHT * WHEELBASE + 0.155) / WHEELBASE;

const AERO: AeroData = {
  front_lift: Number((BODY_CLA * BODY_FRONT_SHARE).toFixed(4)),
  rear_lift: Number((BODY_CLA * (1 - BODY_FRONT_SHARE)).toFixed(4)),
  drag: 0.717,
  // [spec WING_0 POSITION]
  dragCentreY: 0,
  wings: [],
  // An open-wheeler with no wings: a tow takes ≈ 25 % off its drag a car length behind (aero-wake.ts `TOW_DRAG_CUT`),
  // as the kart's body
  towDragMult: 1,
  front_target_height: FRONT_TARGET_HEIGHT,
  rear_target_height: REAR_TARGET_HEIGHT,
  floorOffsetY: FLOOR_Y,
  // The body's ground collider: its underside 0.177 m below the CG, from 1.89 m ahead of it to 0.904 m behind [spec
  // collider.kn5, placed by GRAPHICS_OFFSET]
  plank: { y: -0.177, frontZ: 1.89, rearZ: -0.904 },
  drsTransitionS: 0.25,
  drsCloseThrottle: 0.5,
  airDensity: 1.225,
};

/**
 * 0.178 m (7") wide on R 0.260 / rim R 0.19 (10"), the same front and rear [spec tyres.ini WIDTH, RADIUS, RIM_RADIUS];
 * the radius grows 0.021 mm per rad/s of spin, ≈ 2.5 mm at 110 km/h [spec RADIUS_ANGULAR_K]
 */
const GEOMETRY: TyreGeometry = {
  width: 0.1778,
  radius: TYRE_RADIUS,
  rimRadius: 0.1905,
  verticalRateScale: 1,
  radiusGrowthPerRadS: 2.1e-5,
};

/** Slip ratio at the peak of the drive force: tan(FRICTION_LIMIT_ANGLE) / CX_MULT of theoretical slip [derived] */
const peakSlipRatio = (frictionLimitDeg: number, cxMult: number) => {
  const theoretical = Math.tan((frictionLimitDeg * Math.PI) / 180) / cxMult;
  return Number((theoretical / (1 - theoretical)).toFixed(4));
};

/** Radial stiffness against inflation (psi gauge → N/m): RATE at the static pressure + PRESSURE_SPRING_GAIN per psi [spec] */
const PRESSURE_SPRING: LutPoints = [1, 4, 8, 12, 16, 20, 25].map((p) => [p, Math.round(TYRE_RATE + TYRE_RATE_PER_PSI * (p - STATIC_PSI))]);

/** A load table's value at a load (N), linear between its points */
const at = (lut: LutPoints, fz: number): number => {
  for (let i = 1; i < lut.length; i++) {
    if (fz <= lut[i][0]) return lut[i - 1][1] + ((lut[i][1] - lut[i - 1][1]) * (fz - lut[i - 1][0])) / (lut[i][0] - lut[i - 1][0]);
  }
  return lut[lut.length - 1][1];
};

/** Reference load [spec FZ0] */
const FZ0 = 1112;

/** Peak μ sideways against load (N) [spec dy_R20.lut]: 1.67 at a front's static 0.7 kN, 1.45 at 2 kN */
const DY: LutPoints = [
  [0, 2],
  [200, 1.7717],
  [450, 1.7199],
  [700, 1.6703],
  [950, 1.6286],
  [1200, 1.5806],
  [1450, 1.5228],
  [2000, 1.4507],
  [2500, 1.4104],
  [3000, 1.3783],
];
/** Peak μ along the tyre against load (N) [spec dx_R20.lut] */
const DX: LutPoints = [
  [0, 2],
  [200, 1.597],
  [450, 1.6548],
  [700, 1.6835],
  [950, 1.6508],
  [1200, 1.6239],
  [1450, 1.6062],
  [2000, 1.4714],
  [2500, 1.4396],
  [3000, 1.4141],
];

/**
 * Lateral grip against camber (degrees → ×) [spec DCAMBER_LUT R20_camber.lut]: best upright, 97 % at 4° either way and
 * 89 % at 10°, in place of the DCAMBER_0 / _1 parabola (both 0 in the data)
 */
const CAMBER_GRIP: LutPoints = [
  [-10, 0.8879],
  [-4, 0.97143],
  [-2, 0.99926],
  [0, 1],
  [2, 0.99926],
  [4, 0.97143],
  [10, 0.8879],
];

/**
 * The Hoosier R20 [spec tyres.ini FRONT / REAR, the same at both ends; THERMAL_FRONT / _REAR]: grip from the load
 * tables (above); a brush tyre peaking at 7.5° of slip, the peak growing 7.1 % per FZ0 of load [spec
 * FRICTION_LIMIT_ANGLE, FLEX_GAIN] and falling to 85 % past it [spec FALLOFF_LEVEL, FALLOFF_SPEED]; 12 psi hot for the
 * most grip, 0.47 % of it lost per psi away [spec PRESSURE_IDEAL, PRESSURE_D_GAIN]. Full grip from 55 to 70 °C, 90 % at
 * 20 °C [spec tcurve_R20.lut]. No blankets [spec ADDITIONAL1 BLANKETS_TEMP 20]: warm after an out lap, cold from the garage.
 *
 * The tyre's heat [est]: the data's thermal constants are for another tyre model. An FSAE tyre's: a 10" tyre's thin
 * tread over a light carcass, between the kart's and a road car's, from the air's temperature into its 55–70 °C window
 * in two or three hard laps
 */
const DRY: TyresCompoundData = {
  name: 'Hoosier R20',
  shortName: 'S',
  tyre_compound: 'PhysicsTyreCompound_Proto_Soft',
  // Sliding under load wears in proportion, counted per 2000 N of it [spec VIRTUALKM USE_LOAD, WEAR_CURVE
  // R20_wear_front.lut, the rear's the same]
  wear: {
    curve: [
      [0, 99],
      [0.021, 100],
      [0.21, 100],
      [0.5, 99],
      [1, 98],
      [1.6, 96],
      [2, 94],
      [3, 89],
      [4, 83],
      [5, 71],
    ],
    loadScaled: true,
    loadRefN: 2000,
  },
  front: GEOMETRY,
  rear: GEOMETRY,
  modelData: {
    // The tables at FZ0, and the power law the tables replace [spec FZ0, LS_EXPY, LS_EXPX]
    Dy0: Number(at(DY, FZ0).toFixed(4)),
    Dx0: Number(at(DX, FZ0).toFixed(4)),
    lsExpY: 0.71,
    lsExpX: 0.71,
    Fz0: FZ0,
    dyCurve: DY,
    dxCurve: DX,
    // A brush tyre on the mod's shape data: the peak slip angle [spec FRICTION_LIMIT_ANGLE], its growth with load and
    // with a soft tyre [spec FLEX_GAIN, PRESSURE_FLEX_GAIN 0], the fuller rising branch [spec XMU], the combined-slip
    // exponent [spec COMBINED_FACTOR], the longitudinal stiffness [spec CX_MULT] and the grip lost to sliding speed
    // [spec SPEED_SENSITIVITY]
    curve: 'brush',
    curveFullness: 0.25,
    friction_limit_angle: 7.5,
    peakSlipLoadGain: 0.071,
    peakSlipPressureGain: 0,
    combinedExponent: 2.07,
    longStiffnessMult: 1.29,
    speedSensitivity: 0.002189,
    // Unused by a brush tyre (the magic-formula family's stiffness law)
    pKy2: 3.65,
    slip_ratio_limit: peakSlipRatio(7.5, 1.29),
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
    relaxationLengthX: 0.1,
    relaxationLengthY: 0.1,
    // 8 N + 0.000404 N·s²/m² per kN of load [spec ROLLING_RESISTANCE_0 / _1]
    rollingResistance: 0.008,
    rollingResistanceSpeedSq: 4.04e-7,
    // [spec ROLLING_RESISTANCE_SLIP]; no more past the peak slip, as the M6's [est]
    rollingResistanceSlipGain: 0.304,
    rollingResistanceSlipMax: 1,
    // [spec DAMP]
    verticalDamping: 500,
    // [spec BRAKE_DX_MOD]
    brakeDxMod: 0.052,
  },
  thermalData: {
    // Grip against tread temperature (°C) [spec tcurve_R20.lut]
    thermalPerformanceCurve: [
      [0, 0.85],
      [10, 0.88],
      [20, 0.9],
      [25, 0.91],
      [30, 0.92],
      [35, 0.95],
      [40, 0.97],
      [45, 0.985],
      [50, 0.99],
      [55, 1],
      [60, 1],
      [65, 1],
      [70, 1],
      [75, 0.99],
      [80, 0.97],
      [100, 0.95],
      [120, 0.86],
      [160, 0.72],
      [200, 0.61],
    ],
    // The curve's full span [spec]
    optimalTempC: [55, 70],
    // [spec GRAIN_GAIN / GRAIN_GAMMA, BLISTER_GAIN / BLISTER_GAMMA]; the graining wears off as the tread slides
    tread: { grainGain: 0.28, grainGamma: 1, blisterGain: 0.28, blisterGamma: 1, wearOffWithSlip: true },
    pressureHeat: { slipGain: 0.5, crownGain: 0.05 },
    // [est, see above]
    surfaceHeatCapacity: 260,
    coreHeatCapacity: 1500,
    slipHeatShare: 0.6,
    // Its rolling loss: the rolling resistance's 0.008 [spec ROLLING_RESISTANCE_0]
    hysteresis: 0.008,
    surfaceToCore: 30,
    surfaceCooling: [1.8, 0.2],
    coreCooling: [1.2, 0.04],
    roadConductance: 6,
    thermalVerticalK: -0.001,
    thermalVerticalRefC: 60,
  },
  pressureData: {
    // [spec PRESSURE_IDEAL]
    optimalPsi: IDEAL_PSI,
    // [spec PRESSURE_STATIC]: set cold, it rises to the ideal as the tyres reach their window
    setPsi: STATIC_PSI,
    pressureSpringCurve: PRESSURE_SPRING,
    // [spec PRESSURE_RR_GAIN]
    pressureRollingGain: 1,
    pressureGripSensitivity: 1.0,
    // [spec PRESSURE_D_GAIN]
    pressureGripLossPerPsi: 0.0047,
    // Set at the air's 20 °C [spec BLANKETS_TEMP]
    coldRefC: 20,
    // Raced without blankets, as the kart is: the tyres reach the grid after an out lap at ≈ 60 °C, in their window and
    // near the ideal 12 psi [est], and on a cold start from the garage (full realism) at the air's
    blanketC: 60,
  },
  camberData: {
    // [spec CAMBER_GAIN, DCAMBER_LUT]; the longitudinal grip 95 % at 4° of camber [spec DX_CAMBER_REF, DX_CAMBER_MULT:
    // 1 + dcamber1_x·γ²]
    camberGain: 0.099,
    contact_camber_c1: 1,
    contact_camber_c2: 40,
    dcamber0: 0,
    dcamber1: 0,
    dcamberLut: CAMBER_GRIP,
    dcamber0_x: 0,
    dcamber1_x: Number((-0.05 / ((4 * Math.PI) / 180) ** 2).toFixed(2)),
  },
};

/** The dry tyre in all three dry slots, and rain tyres on its carcass [est]: the mod has none */
const TYRES = {
  PhysicsTyreCompound_Proto_Soft: DRY,
  PhysicsTyreCompound_Proto_Intermediate: deriveRainCompound(DRY, 'intermediate', 'PhysicsTyreCompound_Proto_Intermediate', 'Intermediate'),
  PhysicsTyreCompound_Proto_Wet: deriveRainCompound(DRY, 'wet', 'PhysicsTyreCompound_Proto_Wet', 'Wet'),
} satisfies Partial<Record<PhysicsTyreCompound, TyresCompoundData>>;

/** Inertia of a box of the car's mass (a × b m across the axis) [spec car.ini INERTIA 0.735 × 0.584 × 2.128 m, derived] */
const box = (a: number, b: number) => (MASS / 12) * (a * a + b * b);

export const CAT04_CONFIG = {
  screenName: 'ETSEIB Motorsport CAT04',
  chassis: {
    // With driver, no fuel [spec TOTALMASS]
    totalMassKg: MASS,
    // [spec CG_LOCATION]
    frontWeightFraction: FRONT_WEIGHT,
    // [spec WHEELBASE, TRACK]
    wheelbase: WHEELBASE,
    trackWidthFront: 1.12,
    trackWidthRear: 1.1,
    cgHeight: CG_HEIGHT,
    // From the data's box: pitch 129, roll 23 and yaw 135 kg·m² (a dynamic index k²/ab of 0.74)
    inertia: { pitch: box(0.584, 2.128), roll: box(0.735, 0.584), yaw: box(0.735, 2.128) },
    // [spec HUB_MASS]
    unsprungMassFront: FRONT_HUB_KG,
    unsprungMassRear: REAR_HUB_KG,
    // The tank sits 0.03 m behind the CG and 0.08 m below it [spec FUELTANK POSITION]
    fuelTank: { y: -0.08, z: -0.03 },
    // [spec tyres.ini ANGULAR_INERTIA]
    wheelInertiaFront: 0.42,
    wheelInertiaRear: 0.42,
    // 100° of rim lock each way on a 5.04:1 rack [spec STEER_LOCK, STEER_RATIO]
    maxRoadWheelDeg: 100 / 5.04,
    // A light car's tie-rods and rack, as the Zonda's [est]
    steerComplianceDegPerKN: 0.05,
    // The kingpin (WBTYRE_BOTTOM → WBTYRE_TOP) meets the ground 20 mm ahead of the contact patch [derived]
    ffbMechanicalTrailM: 0.0198,
    // No power steering. Its rack peaks near 70 Nm at the grip limit from 50 to 100 km/h and takes 118 Nm parked at 30 %
    // lock: on 125 a corner peaks at 57 % of the wheel's range and parking stays under it (94 %)
    ffbReferenceNm: 125,
  },
  engine: ENGINE,
  ers: ERS,
  performanceModes: { PSH: mode('PSH'), RAC: mode('RAC'), BAL: mode('BAL'), LIC: mode('LIC'), CHR: mode('CHR') },
  gearbox: GEARBOX,
  gearSets: GEAR_SETS,
  // A 100 Nm clutch; the auto clutch bites at 1000 rpm and closes by 3500 [spec CLUTCH, AUTOCLUTCH], under the 3400
  // rpm idle, so on a launch it would hold the engine down near 2000 rpm. At full pedal in first it holds the engine at
  // its 7000 rpm torque peak instead [est]. A pneumatic paddle shift with an actuated clutch: the actuator lets go before
  // the engine stalls [est]
  clutch: { maxTorqueNm: 100, biteRpm: 1000, lockRpm: 3500, launchRpm: 7000, antiStall: true },
  // Locking torque = preload + POWER / COAST × input torque [spec DIFFERENTIAL]
  differential: {
    type: 'LSD_Ramp',
    settings: { power: 0.55, coast: 0.25, preload: 25, friction_faces: 1, power_ramp_deg: 45, coast_ramp_deg: 45 },
  },
  // 710 Nm at full pedal, 62 % of it on the front [spec brakes.ini MAX_TORQUE, FRONT_SHARE], set from 55 to 71 % in the
  // garage [spec setup.ini FRONT_BIAS] in 0.5 % steps [spec ADJUST_STEP]. No handbrake [spec HANDBRAKE_TORQUE 0]. The
  // pads grip 96 % cold and fully from 250 to 350 °C, 87 % at 600 [spec PERF_CURVE, front and rear the same; its
  // "350=0.1" read as 1.0, between 1.0 and 0.991]. Steel discs [est]
  brakes: {
    maxTorqueNm: 710,
    front_bias: 0.62,
    handbrakeTorqueNm: 0,
    ebbStep: 0.005,
    brakeByWire: false,
    discMaterial: 'endurance-steel',
    padMuCurve: [
      [0, 0.963],
      [100, 0.98],
      [200, 0.991],
      [250, 1],
      [350, 1],
      [400, 0.991],
      [500, 0.972],
      [600, 0.867],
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

/** The tyre's peak brake and drive slip as the tyre model reads them (`nominalPeakBrakeSlip`, `nominalPeakDriveSlip`) */
const PEAK_BRAKE_SLIP = 0.0926;
const PEAK_DRIVE_SLIP = 0.1137;
const TC_LEVELS = tcLevelsForPeak(PEAK_DRIVE_SLIP);

/**
 * No driver aids in the data [spec electronics.ini: ABS and TRACTION_CONTROL PRESENT 0]: pro drives without them. The
 * tables only feed the assisted presets and the autopilot, both on the one scale every car shares (abs-levels.ts,
 * tc-levels.ts) from the tyre's peak slips [derived]. The data's 10 Hz belongs to systems the car doesn't have: the
 * assisted presets cycle at the Zonda's rates [est]. TC from 10 km/h [spec MIN_SPEED_KMH]
 *
 * The ABS gives the pressure back at 0.75 of its rate, not the F1 calibration's 0.16 [est]: the wheels are 0.42 kg·m²
 * (a GT's are 1.6–2.1) and the calipers small, so a wheel the ABS lets go spins back up in a fraction of a GT wheel's
 * time and refills fast. At 0.16 the 710 Nm brakes, far over what the slicks hold, kept the ABS working the whole stop
 * and the wheels sat under-braked after every pulse: the semi-pro driver aid stopped 17 % longer than a skilled
 * threshold braker (warm, 100 → 25 km/h, `verify-cat04`), against the 6–10 % the aid is made to cost. At 0.75 it stops
 * 8.6 % longer; anywhere from 0.65 to 1.0 lands 7–9 %. The autopilot's stop barely moves (100 → 0 cold: 30.7 m → 29.9 m)
 */
export const CAT04_ELECTRONICS = {
  absLevels: [...ABS_LEVEL_PEAK_SHARE].reverse().map((share) => share * PEAK_BRAKE_SLIP),
  absDefault: 0.1,
  absRateHz: 200,
  control: { absReleaseShare: 0.75 },
  tcLevels: TC_LEVELS,
  autopilotTcLevels: TC_LEVELS,
  tcDefault: 0.1,
  tcRateHz: 150,
  tcMinSpeedKmh: 10,
  tcLateralTightening: { gain: 0.055, exponent: 1.3, floor: 0.5 },
  tcDryRearSlide: { gain: 1.0, from: 0.65 },
};
