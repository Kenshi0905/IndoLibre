/**
 * Audi R8 Hypercar vehicle data for `VehiclePhysics` (same data model as the f12026-car, see `F12026CarConfig`): a
 * closed-cockpit hypercar with a turbocharged engine behind the driver, a hybrid motor on its gearbox, a seven-speed
 * paddle-shift sequential box and rear-wheel drive.
 *
 * The numbers come from iballobar13's Audi R8 Hypercar, mapped onto this model:
 *  - [spec]     taken from the mod's data (car / engine / drivetrain / suspensions / tyres / aero / brakes / ers /
 *               electronics / colliders); the file and key are named where it helps
 *  - [derived]  computed from other values in this file
 *  - [est]      an estimate where this model needs a value the mod's data doesn't have
 *
 * The data's extended physics (car.ini VERSION=extended-2): its aero is a ride-height map with wings on top, and it
 * has heave springs at both ends. Its High Downforce kit is the one carried (aero.ini MAP_0, the setup's default
 * setup.ini [AEROMAP] DEFAULT=0 and WING_0 at 0); the Low Drag kit (MAP_1, its own wing and the gas-blown flap,
 * WING_6) is not: this model has no switch between body kits. Its DRS (drs.ini WING_5, EFFECT 0) is not carried either.
 *
 * Not carried: the tyres' heat flow (this sim's own model), the engine-brake setting's overrun throttle (coast.lut, 10 %
 * at its default), the setup's per-gear ratio choices beyond the gear sets below, and the AI's hints (ai.ini).
 */
import type { LutPoints } from '../lut';
import type {
  AeroData,
  CarPhysicsConfig,
  DamperSettingsUnits,
  ElectricDriveData,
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
import { ABS_LEVEL_PEAK_SHARE } from '../abs-levels';

/** Driveline efficiency of this model; the wheel torque curve is divided by it for crank torque */
const DRIVELINE_EFFICIENCY = 0.92;

/**
 * One turbo [spec TURBO_0]: it asks for MAX_BOOST 1.6 × (throttle × rpm / 3200)^3.5, never past 1.6 (its WASTEGATE,
 * 1.75, is above that), and the torque is × (1 + the boost). Flat out the boost is full from 3200 rpm and 4 % of it at
 * the 1230 rpm idle. LAG_UP 0.995 / LAG_DN 0.997, per step at the data's 333 Hz (`acLagSeconds`): a 0.60 s spool-up
 * and a 1.0 s run-down [derived]. This model spools faster with the exhaust flow, so the 0.60 s is set at 7000 rpm,
 * the middle of the power band [est]. DISPLAY_MAX_BOOST 1.75 on the gauge [spec]
 */
const TURBO: TurboData = {
  maxBoost: 1.6,
  referenceRpm: 3200,
  gamma: 3.5,
  spoolUpS: acLagSeconds(0.995),
  spoolRefRpm: 7000,
  spoolDownS: acLagSeconds(0.997),
  displayMaxBoostBar: 1.75,
  throttleInBoostLaw: true,
};

/**
 * Wheel torque before the turbo (rpm → Nm) [spec power.lut]: 214 Nm at 6888 rpm, 558 Nm there with the boost; 25 Nm
 * at 10100. The default engine map is the flat one (×1 at every rpm) [spec engine.ini MAP DEFAULT=2,
 * engine_map2.lut]; maps 0 and 1 ease the middle of the range
 */
const WHEEL_TORQUE: [number, number][] = [
  [0, 144.42],
  [475, 144.42],
  [950, 144.42],
  [1230, 140.42],
  [1425, 137.03],
  [1900, 127.24],
  [2375, 127.92],
  [2850, 138.19],
  [3200, 161.95],
  [3325, 169.55],
  [3800, 179.69],
  [4275, 191.73],
  [4750, 202.77],
  [5225, 209.8],
  [5700, 213.31],
  [6200, 213.07],
  [6650, 214.09],
  [6888, 214.45],
  [7125, 212.82],
  [7363, 211.48],
  [7600, 209.8],
  [8075, 208.13],
  [8550, 202.44],
  [9025, 188.05],
  [9500, 174.23],
  [9700, 145.65],
  [9900, 96.74],
  [10100, 25.33],
];

/** Points added between the table's, so the curve follows the boost's power law to where it is full (rpm) [derived] */
const BOOST_RPMS = [1600, 2100, 2600, 3000];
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
 * Crank power (kW) at full throttle with the boost the turbo makes there in steady state, as this model's curve is (the
 * lag, and at part throttle the smaller boost, act on it at run time): ≈ 512 kW (687 hp) at 8550 rpm, ≈ 471 kW of it at
 * the wheels [derived]
 */
const POWER_CURVE: LutPoints = CURVE_POINTS.map(([rpm, nm]) => [
  rpm,
  Number(((((nm * (1 + turboSteadyBoost(TURBO, rpm))) / DRIVELINE_EFFICIENCY) * rpm * Math.PI) / 30 / 1000).toFixed(3)),
]);

const ENGINE = {
  powerCurve: POWER_CURVE,
  // Linear overrun torque from nothing at idle, 68 Nm at 9500 rpm [spec COAST_REF, NON_LINEARITY 0]
  coastCurve: [
    [0, 0],
    [1230, 0],
    [9500, 68],
    [10100, 72.934],
  ] as LutPoints,
  // A linear pedal [spec throttle.lut]
  throttleResponseCurve: [
    [0, 0],
    [1, 1],
  ] as LutPoints,
  // Throttle and intake filling, as the JS P4's [est]
  torqueResponseS: { rise: 0.03, fall: 0.02 },
  // [spec MINIMUM]
  idleRpm: 1230,
  // Engine 0.086 + gearbox 0.012 [spec engine.ini / drivetrain.ini INERTIA]
  inertia: 0.098,
  // 20 Hz limiter: the cut lasts one cycle [spec LIMITER_HZ]
  limiterCutS: 0.05,
  // [spec ALTITUDE_SENSITIVITY]
  airDensitySensitivity: 0.17,
  turbo: TURBO,
};

/**
 * The hybrid motor on the gearbox [spec ers.ini KINETIC]: 223 Nm to 8550 rpm, easing to 201 at 9500 and nothing at
 * 10000 (≈ 200 kW at most) [spec TORQUE_CURVE kers_torque.lut]; it drags 40 Nm off the throttle to 8550 rpm, none from
 * 9700 [spec COAST_CURVE kers_torque_coast.lut]. Its battery holds 10 s of that peak [spec DISCHARGE_TIME 10000], 2.0
 * MJ for the HUD [derived]; MAX_KJ_PER_LAP is a road car's figure, no ration a lap [spec]. The battery and the motor
 * run as the data's ERS runs them (`ELECTRIC_DRIVE`); the fields of the F1 car's modes below are unused
 */
const KERS_TORQUE: LutPoints = [
  [0, 223.3],
  [8550, 223.3],
  [8788, 217.3],
  [9025, 211.6],
  [9263, 206.2],
  [9500, 201],
  [9750, 120],
  [10000, 0],
];
const KERS_PEAK_W = 223.3 * ((8550 * Math.PI) / 30);
const ERS = {
  torqueLut: KERS_TORQUE,
  coastLut: [
    [0, 40],
    [8550, 40],
    [8788, 30],
    [9025, 15],
    [9263, 5],
    [9500, 1],
    [9700, 0],
  ] as LutPoints,
  ERS_MAX_DEPLOY: Math.round(KERS_PEAK_W),
  // The coast table's peak power: 40 Nm at 8550 rpm [derived]
  maxHarvestW: Math.round(40 * ((8550 * Math.PI) / 30)),
  ERS_MAX_CHARGE: Math.round(10 * KERS_PEAK_W),
  deployPerLapJ: 0,
  harvestPerLapJ: 0,
  deployEfficiency: 1,
  harvestEfficiency: 1,
  liftThrottle: 0,
  topGearLiftHarvestW: 0,
};

/**
 * Each of the data's delivery tables follows its input through a FILTER of 0.96 [spec ctrl_ers_n.ini]: a 55 ms time
 * constant, as the AC importer reads a controller's filter (`ac-physics-patch.ts`) [derived]
 */
const ERS_FILTER_S = 0.05474;
const GEARS_ALL: LutPoints = [
  [-1, -1],
  [0, 1],
  [7, 1],
];

/**
 * The driver's four deployment maps [spec ers.ini, ctrl_ers_0–3.ini], MEDIUM the default [spec DEFAULT_CONTROLLER=2]:
 * each the throttle's table × its oversteer, rpm, speed and gear tables. The motor deploys only from 140 km/h: under it
 * every map but Manual gives nothing; Low fades from 200 km/h to nothing at 320, Medium holds 70 % of the motor to 280
 * and fades to nothing at 320, Full gives all of it to 320; Manual deploys only on the push button, which asks for all
 * of it in any map [spec HAS_BUTTON_OVERRIDE]. Oversteer (the rears' slide past the fronts', degrees) cuts it in Low,
 * Medium and Full. The data's top gear is 7th: Low's gear table cuts it there
 */
const ELECTRIC_DRIVE: ElectricDriveData = {
  modes: [
    {
      name: 'MANUAL DEPLOY',
      crank: [{ input: 'throttle', combine: 'add', lut: [[0, 0], [1, 0]], min: 0, max: 1, filterS: ERS_FILTER_S }],
    },
    {
      name: 'LOW OUTPUT',
      crank: [
        { input: 'throttle', combine: 'add', lut: [[0, 0], [0.2, 0], [0.5, 0.1], [0.6, 0.2], [1, 1]], min: 0, max: 1, filterS: ERS_FILTER_S },
        { input: 'oversteer', combine: 'mult', lut: [[-2, 0], [-1, 0], [0, 1], [1, 1]], min: 0, max: 1, filterS: ERS_FILTER_S },
        {
          input: 'rpm',
          combine: 'mult',
          lut: [
            [0, 0.5],
            [950, 0.5],
            [5225, 0.4092],
            [5700, 0.3751],
            [6650, 0.3463],
            [6888, 0.3215],
            [7125, 0.3104],
            [7363, 0.3001],
            [7600, 0.2904],
            [7838, 0.2814],
            [8075, 0.2728],
            [8313, 0.2648],
            [8550, 0.2572],
            [8788, 0.25],
            [9500, 0.25],
            [9750, 0.1],
            [10000, 0],
          ],
          min: 0,
          max: 1,
          filterS: ERS_FILTER_S,
        },
        { input: 'speedKmh', combine: 'mult', lut: [[0, 0], [139, 0], [140, 1], [200, 1], [280, 0.6], [320, 0]], min: 0, max: 1, filterS: ERS_FILTER_S },
        { input: 'gear', combine: 'mult', lut: [[-1, -1], [0, 1], [6, 1], [7, 0]], min: 0, max: 1, filterS: ERS_FILTER_S },
      ],
    },
    {
      name: 'MEDIUM OUTPUT',
      crank: [
        { input: 'throttle', combine: 'add', lut: [[0, 0], [0.2, 0.05], [0.5, 0.22], [0.6, 0.35], [1, 1]], min: 0, max: 1, filterS: ERS_FILTER_S },
        { input: 'oversteer', combine: 'mult', lut: [[-2, 0], [-1, 0.6], [0, 1], [1, 1]], min: 0, max: 1, filterS: ERS_FILTER_S },
        { input: 'rpm', combine: 'mult', lut: [[0, 0.7], [9500, 0.7]], min: 0, max: 1, filterS: ERS_FILTER_S },
        { input: 'speedKmh', combine: 'mult', lut: [[0, 0], [139, 0], [140, 1], [280, 1], [320, 0]], min: 0, max: 1, filterS: ERS_FILTER_S },
        { input: 'gear', combine: 'mult', lut: GEARS_ALL, min: 0, max: 1, filterS: ERS_FILTER_S },
      ],
    },
    {
      name: 'FULL OUTPUT',
      crank: [
        { input: 'throttle', combine: 'add', lut: [[0, 0], [0.2, 0.1], [0.5, 0.35], [0.6, 0.6], [1, 1]], min: 0, max: 1, filterS: ERS_FILTER_S },
        { input: 'oversteer', combine: 'mult', lut: [[-2, 0], [-1, 0.8], [0, 1], [1, 1]], min: 0, max: 1, filterS: ERS_FILTER_S },
        { input: 'speedKmh', combine: 'mult', lut: [[0, 0], [139, 0], [140, 1], [320, 1], [321, 0]], min: 0, max: 1, filterS: ERS_FILTER_S },
        { input: 'gear', combine: 'mult', lut: GEARS_ALL, min: 0, max: 1, filterS: ERS_FILTER_S },
      ],
    },
  ],
  defaultMode: 2,
  // The battery as the data's ERS keeps it [spec KINETIC]: emptied in 10 s at full delivery, filled by the brakes' and
  // the engine's overrun work at 0.00085 × 0.001 of full a joule and half recovery [spec CHARGE_K, the game's default
  // recovery], no turbo charging [spec HEAT CHARGE_K 0], no rear brake give-back [spec BRAKE_REAR_CORRECTION 0]
  accounting: { crankDischargeS: 10, chargePerJ: 0.00085 * 0.001, recovery: 0.5, buttonOverride: true },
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
 * Seven-speed paddle-shift sequential on the short 5.924 final drive of the setup's three (5.142 / 5.573 / 5.924)
 * [spec drivetrain.ini, final.rto]: ≈ 354 km/h in seventh at the 9500 rpm limiter, past where power and drag stop it.
 * 35 ms between gears going up, the ignition cut for 40 ms [spec CHANGE_UP_TIME, AUTO_CUTOFF_TIME]
 */
const RATIOS = [1.696, 1.391, 1.13, 0.96, 0.799, 0.69, 0.606];
/** The setup's other ratios for 1st and 3rd–6th [spec 1st.rto … 6th.rto]: a closer set */
const CLOSE_RATIOS = [1.56, 1.391, 1.083, 0.923, 0.774, 0.678, 0.606];
const GEARBOX = {
  ratios: RATIOS,
  reverse: 1.696,
  finalDrive: 5.924,
  shiftTimeS: 0.04,
  // [spec CHANGE_DN_TIME]
  downshiftTimeS: 0.04,
  // As the JS P4's [est]
  shiftTorqueFraction: 0.1,
  upshiftNeutralS: 0.035,
  upshiftCutS: 0.04,
  // Down: 40 ms between gears with the control unit's 20 % blip, risen in 5 ms; the clutch let out from 25 ms and home
  // at 35 [spec CHANGE_DN_TIME, DOWNSHIFT_PROFILE, AUTOBLIP (ELECTRONIC=1, LEVEL 0.2)]; the down-shift protection takes
  // a gear that lands up to 750 rpm over the limiter [spec DOWNSHIFT_PROTECTION OVERREV]
  downshift: { neutralS: 0.04, clutchReleaseS: 0.025, clutchHomeS: 0.035, blip: { level: 0.2, riseS: 0.005 }, overRevRpm: 750 },
  efficiency: DRIVELINE_EFFICIENCY,
  gears: {
    // [spec LIMITER]
    redline_rpm: 9500,
    // [spec AUTO_SHIFTER UP]
    upshift_rpm: 9250,
    // [spec AUTO_SHIFTER DOWN]
    downshift_rpm: 6000,
    // Into a braking zone the auto box clicks down while the lower gear lands under 8500 rpm, on the flat of the
    // boosted torque [est]
    brake_downshift_rpm: 8500,
  },
};

/** The setup's final drives on the data's ratios, and the closer ratios on the short final [spec final.rto, *.rto] */
const GEAR_SETS = [
  { label: 'Short', ratios: RATIOS, reverse: 1.696, finalDrive: 5.924 },
  { label: 'Mid', ratios: RATIOS, reverse: 1.696, finalDrive: 5.573 },
  { label: 'Long', ratios: RATIOS, reverse: 1.696, finalDrive: 5.142 },
  { label: 'Close', ratios: CLOSE_RATIOS, reverse: 1.696, finalDrive: 5.924 },
];

const damper = (slow_bump: number, fast_bump: number, slow_rebound: number, fast_rebound: number): DamperSettingsUnits => ({
  slow_bump,
  fast_bump,
  slow_rebound,
  fast_rebound,
});

const NO_DAMPER = damper(0, 0, 0, 0);

const MASS = 1006;
const WHEELBASE = 2.65;
/** Share of the sprung weight on the front axle [spec CG_LOCATION] */
const FRONT_WEIGHT = 0.42;
/** Hub masses [spec HUB_MASS] */
const HUB_FRONT_KG = 40.16;
const HUB_REAR_KG = 44.82;
/** Sprung load on a front / rear spring at static ride (N): the car less its hubs [derived] */
const SPRUNG_KG = MASS - 2 * HUB_FRONT_KG - 2 * HUB_REAR_KG;
const FRONT_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * FRONT_WEIGHT) / 2;
const REAR_STATIC_LOAD_N = (SPRUNG_KG * 9.81 * (1 - FRONT_WEIGHT)) / 2;
/** Tyre radial rates at the static pressure [spec RATE, PRESSURE_STATIC] and their gain per psi [spec PRESSURE_SPRING_GAIN] */
const FRONT_TYRE_RATE = 354_000;
const REAR_TYRE_RATE = 366_000;
const TYRE_RATE_PER_PSI = 4800;
const STATIC_PSI = 22;
const IDEAL_PSI = 29;
/** The tyres' radial rates at the ideal pressure they run at hot (N/m) [spec, derived] */
const HOT_FRONT_TYRE_RATE = FRONT_TYRE_RATE + TYRE_RATE_PER_PSI * (IDEAL_PSI - STATIC_PSI);
const HOT_REAR_TYRE_RATE = REAR_TYRE_RATE + TYRE_RATE_PER_PSI * (IDEAL_PSI - STATIC_PSI);
/** The heave springs [spec HEAVE_FRONT / HEAVE_REAR] */
const FRONT_HEAVE = { springRate: 115_000, rodLength: 0.025, packerRange: 0.12, bumpStopUp: 0.055 };
const REAR_HEAVE = { springRate: 140_000, rodLength: 0.05, packerRange: 0.08, bumpStopUp: 0.1 };
/**
 * The mod measures its stops from the suspension's design position, with the springs (corner and heave) working on
 * their rod lengths (`mod-suspension.ts`): at static ride the fronts sit 1.5 mm out of it and the rears 13 mm, so the
 * stops are these far from static [spec ROD_LENGTH, PACKER_RANGE, BUMPSTOP_UP / DN; derived]
 */
const FRONT_STOPS = modCornerStops({
  staticLoadN: FRONT_STATIC_LOAD_N,
  springRate: 92_000,
  rodLength: 0.0055,
  packerRange: 0.021,
  bumpStopUp: 0.055,
  bumpStopDn: 0.06,
  heave: FRONT_HEAVE,
});
const REAR_STOPS = modCornerStops({
  staticLoadN: REAR_STATIC_LOAD_N,
  springRate: 210_000,
  rodLength: 0.012,
  packerRange: 0.016,
  bumpStopUp: 0.08,
  bumpStopDn: 0.035,
  heave: REAR_HEAVE,
});
const mm = (m: number) => Number(m.toFixed(4));

/**
 * Double wishbones front and rear on linear springs, with a heave spring on each axle, anti-roll bars, packers, bump
 * stops and two-stage dampers [spec suspensions.ini], the stops at their distance from static ride (above). The packers
 * come first, 17 mm up at both ends, then the bump stops 56 / 93 mm up, both at BUMP_STOP_RATE; the fronts droop 59 mm to
 * their stop, the rears 22 mm. The heave springs carry their share from static ride; their stops are 56 mm (the front's
 * bump stop) and 43 mm (the rear's packer) up. Hardpoints are [x inboard, y up, z forward] from the wheel centre [spec].
 * Camber gain and roll-centre heights are what the kinematic solver gives on them at static [derived].
 */
const SUSPENSIONS: SuspensionsData = {
  front: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // [spec STATIC_CAMBER]
    staticCamber: -3.1,
    camberGainKinematic: -21.3,
    // [spec SPRING_RATE, PROGRESSIVE_SPRING_RATE 0]
    springs: { wheel_rate: 92_000, helper_rate: 0, helper_range: 0 },
    // In contact from static ride; its bump stop at the corners' [spec HEAVE_FRONT SPRING_RATE, BUMPSTOP_UP,
    // BUMP_STOP_RATE; PACKER_RANGE 0.12 is past it]
    heave: { rate: FRONT_HEAVE.springRate, gap: 0, packerGap: mm(Math.min(FRONT_STOPS.heavePackerGapM, FRONT_STOPS.heaveBumpStopGapM)), packerRate: 200_000 },
    // The packers, then the bump stop, both at BUMP_STOP_RATE [spec PACKER_RANGE, BUMPSTOP_UP, BUMP_STOP_RATE]
    bumpStop: { range: mm(FRONT_STOPS.packerGapM), rate: 80_000, progression: 0, hardStop: { range: mm(FRONT_STOPS.bumpStopGapM), rate: 80_000 } },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(FRONT_STOPS.droopM),
    rollCentreHeight: 0.126,
    // [spec ARB FRONT]
    arb: 52_000,
    // As the JS P4's [est]
    camberComplianceDegPerKN: 0.035,
    hardpoints: [
      [0.48, 0.063, 0.22],
      [0.43, 0.088, -0.24],
      [0.515, -0.099, 0.2],
      [0.465, -0.08, -0.225],
      [0.078, 0.075, 0.004],
      [0.041, -0.125, 0.0185],
      [0.48, 0.075, 0.1],
      [0.041, 0.07, 0.1],
    ],
  },
  rear: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    // [spec STATIC_CAMBER]
    staticCamber: -2.6,
    camberGainKinematic: -16.7,
    // [spec SPRING_RATE, PROGRESSIVE_SPRING_RATE 0]
    springs: { wheel_rate: 210_000, helper_rate: 0, helper_range: 0 },
    // In contact from static ride, stiffening 15 kN/m per metre [spec HEAVE_REAR SPRING_RATE, PROGRESSIVE_SPRING_RATE];
    // its packers [spec PACKER_RANGE, BUMP_STOP_RATE]
    heave: {
      rate: REAR_HEAVE.springRate,
      gap: 0,
      packerGap: mm(Math.min(REAR_STOPS.heavePackerGapM, REAR_STOPS.heaveBumpStopGapM)),
      packerRate: 200_000,
      progressiveRate: 15_000,
    },
    // [spec PACKER_RANGE, BUMPSTOP_UP, BUMP_STOP_RATE]
    bumpStop: { range: mm(REAR_STOPS.packerGapM), rate: 250_000, progression: 0, hardStop: { range: mm(REAR_STOPS.bumpStopGapM), rate: 250_000 } },
    // [spec BUMPSTOP_DN]
    droopTravel: mm(REAR_STOPS.droopM),
    rollCentreHeight: 0.0565,
    // [spec ARB REAR]
    arb: 68_000,
    // As the JS P4's [est]
    camberComplianceDegPerKN: 0.035,
    latToeComplianceDegPerKN: 0.02,
    longToeComplianceDegPerKN: 0.015,
    hardpoints: [
      [0.525, 0.046, 0.32],
      [0.555, 0.043, 0.05],
      [0.54, -0.08, 0.32],
      [0.58, -0.095, -0.062],
      [0.1356, 0.063, 0.062],
      [0.0964, -0.09, 0.02],
      [0.59, -0.0123, -0.16],
      [0.12, 0.0055, -0.14],
    ],
  },
  dampers_controller: {
    front: {
      // [spec DAMP_BUMP, DAMP_FAST_BUMP, DAMP_REBOUND, DAMP_FAST_REBOUND, DAMP_FAST_*THRESHOLD]
      base: damper(2500, 2100, 6700, 4000),
      // [spec HEAVE_FRONT DAMP_*]
      heave: damper(5400, 2100, 6700, 4000),
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.1,
      fastReboundThresholdMs: 0.1,
      heaveFastThresholdMs: 0.1,
      heaveFastReboundThresholdMs: 0.2,
    },
    rear: {
      base: damper(5300, 6500, 11_400, 9000),
      // [spec HEAVE_REAR DAMP_*]
      heave: damper(5300, 6500, 11_400, 9000),
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.1,
      fastReboundThresholdMs: 0.1,
      heaveFastThresholdMs: 0.09,
      heaveFastReboundThresholdMs: 0.2,
    },
  },
};

/** Tyre radius [spec tyres.ini RADIUS] */
const TYRE_RADIUS = 0.355;
/** The ride-height pickups' level, 0.32 m below the CG at both ends [spec car.ini RIDE PICKUP_FRONT_HEIGHT / _REAR_] */
const PICKUP_Y = -0.32;
/**
 * The body's height at each axle is the tyre's loaded radius less the wheel centre's height in the body frame (BASEY
 * 0.02 m below the CG, plus the static offset): 0.371 m at the front, 0.381 m at the rear, so the CG, 42 % of the
 * weight forward, rides 0.377 m up [spec BASEY, RADIUS; derived]. The pickups sit 51 / 61 mm off the ground at rest,
 * inside the aero map's 0–80 mm.
 */
const FRONT_BODY_HEIGHT = modBodyHeightM(TYRE_RADIUS, (FRONT_STATIC_LOAD_N + HUB_FRONT_KG * 9.81) / HOT_FRONT_TYRE_RATE, -0.02, FRONT_STOPS.staticOffsetM);
const REAR_BODY_HEIGHT = modBodyHeightM(TYRE_RADIUS, (REAR_STATIC_LOAD_N + HUB_REAR_KG * 9.81) / HOT_REAR_TYRE_RATE, -0.02, REAR_STOPS.staticOffsetM);
const CG_HEIGHT = Number((FRONT_BODY_HEIGHT + (REAR_BODY_HEIGHT - FRONT_BODY_HEIGHT) * (1 - FRONT_WEIGHT)).toFixed(4));
const FRONT_TARGET_HEIGHT = Number((FRONT_BODY_HEIGHT + PICKUP_Y).toFixed(4));
const REAR_TARGET_HEIGHT = Number((REAR_BODY_HEIGHT + PICKUP_Y).toFixed(4));

// ---------------------------------------------------------------------------
// Aero [spec aero.ini MAP_0, the map0_* tables and the wing_*.lut files]
// ---------------------------------------------------------------------------

/** A table's values × a gain (CL_GAIN / CD_GAIN, and the ground-height table's value where the element rides) */
const gain = (lut: LutPoints, k: number): LutPoints => lut.map(([x, v]) => [x, Number((v * k).toFixed(4))]);
/** Unread with the map: the element's ground-height value is folded into its angle table (`gain`) */
const FLAT: LutPoints = [
  [0, 1],
  [2, 1],
];
/** YAW_CL_GAIN as a table: CL × (1 + gain · |yaw| in radians), at the slide angles the car meets (|deg| → ×) */
const yawTable = (yawGain: number): LutPoints =>
  [0, 2, 5, 10, 20, 30].map((deg) => [deg, Number(Math.max(0, 1 + (yawGain * deg * Math.PI) / 180).toFixed(4))]);

/** A wing that only drags: the brake ducts [spec WING_11 / WING_12, CHORD 0.22 × SPAN 0.1, ANGLE 0, CD_GAIN 1] */
const duct = (positionZ: number): WingData => ({
  name: 'FRONT_WING',
  area: 0.22 * 0.1,
  positionZ,
  angleDeg: 0,
  heightRef: positionZ > 0 ? 'front' : 'rear',
  lutAOA_CL: [
    [0, 0],
    [50, 0],
  ],
  // [spec wing_duct_AOA_CD.lut]
  lutAOA_CD: [
    [0, 0.6],
    [50, 0.24],
  ],
  lutGH_CL_mult: FLAT,
  lutGH_CD_mult: FLAT,
  lutYaw_CL_mult: yawTable(0),
});

/** A dive plane [spec WING_3 L / WING_4 R]: 0.63 × 0.1 m at 60°, its tables × CL_GAIN 1.2 / CD_GAIN 1.4 × ground 1.035 / 1.05 */
const divePlane = (): WingData => ({
  name: 'FRONT_WING',
  area: 0.63 * 0.1,
  positionZ: 2.15,
  angleDeg: 60,
  heightRef: 'front',
  lutAOA_CL: gain(
    [
      [-10, 0],
      [19, 0],
      [20, 0.5],
      [30, 0.6],
      [40, 0.7],
      [49, 0.9],
      [50, 1.1],
      [60, 1.3],
      [70, 1.5],
    ],
    1.2 * 1.035
  ),
  lutAOA_CD: gain(
    [
      [-10, 0],
      [19, 0],
      [20, 0.1],
      [30, 0.12],
      [40, 0.14],
      [49, 0.18],
      [50, 0.22],
      [60, 0.26],
      [70, 0.3],
    ],
    1.4 * 1.05
  ),
  lutGH_CL_mult: FLAT,
  lutGH_CD_mult: FLAT,
  // [spec YAW_CL_GAIN 0]
  lutYaw_CL_mult: yawTable(0),
});

/**
 * The aero as the data's extended physics has it (aero.ini MAP_0, High Downforce):
 *  - The body: CL·A 1.2 and CD·A 1.3 [spec CL_MULT, CD_MULT] × the 2D ride-height tables, read at the RIDE pickups'
 *    ground clearance (rows the rear ride height, columns the front, 0–80 mm), × the roll and yaw tables; the front share
 *    from the balance table plus its roll and yaw offsets; each force lags 30 ms [spec map0_*.2Dlut, map0_roll_*,
 *    map0_yaw_*, *_FORCE_DELAY]. At rest that is CL·A ≈ 2.46 m², 41 % on the front, and CD·A ≈ 0.92 m²; the downforce
 *    falls away under 10 mm at either end. Its speed tables are 1 (the balance's moves 1 % rearward by 400 km/h) and
 *    its steering tables flat to 5° of steer: neither is carried.
 *  - On top, each element at its angle-of-attack table × CL_GAIN / CD_GAIN [spec aero.ini]: the front's fixed and
 *    adjustable elements (24°), the two dive planes (60°), the rear element at its setup default (42° of 20–50) and its
 *    Gurney (60°), ≈ 0.04, 0.24, 0.20, 0.64 and 0.11 m² of CL·A; the two brake ducts only drag (0.026 m² of CD·A). At
 *    rest the car makes CL·A ≈ 3.69 m², 40 % on the front, for CD·A ≈ 1.25 m².
 *  - The elements' ground-height tables, read as the game reads them in metres at each element's own height at rest
 *    [derived]: the rear element and Gurney ride ≈ 1.02 m up, under their tables' first point (930: 0.994 / 0.991);
 *    the adjustable front element and the dive planes 0.16–0.18 m up, under theirs (100 / 120: 1.035 / 1.05); the
 *    fixed front element 76 mm up on its table's steep start (0 → 0.25, 5 → 1.6: 0.27 / 2.5). Those values are folded
 *    into each element's angle table: they barely move as the car rides up and down.
 *  - Left out, as the game reads them as nothing: the kit switch, pedal, clutch and damage elements (WING_0, WING_8–10,
 *    WING_13, CL_GAIN and CD_GAIN 0) and the gas-blown flap (WING_6, 0 at its 0° and Low Drag only).
 *  - Approximated: with a map this model splits each element's downforce to the axles by where it sits between them,
 *    held to the axles (the front elements, 0.6–0.7 m ahead of the front axle, put all of theirs on the front; the rear
 *    element and Gurney, 0.6–0.85 m behind the rear axle, all of theirs on the rear), and drops their YAW_CL_GAIN (−0.05
 *    / −0.04: under 1 % at 10° of slide).
 */
const AERO: AeroData = {
  front_lift: 0,
  rear_lift: 0,
  // The body's drag is the map's
  drag: 0,
  wings: [
    {
      name: 'FRONT_WING',
      // [spec WING_1 Front Fixed: CHORD 0.65 × SPAN 1.8, POSITION, ANGLE 0; CL_GAIN 1.2, CD_GAIN 0.4; ground 0.27 / 2.5]
      area: 0.65 * 1.8,
      positionZ: 2.25,
      angleDeg: 0,
      heightRef: 'front',
      lutAOA_CL: gain(
        [
          [-10, 0.05],
          [0, 0.1],
          [10, 0.15],
        ],
        1.2 * 0.27
      ),
      lutAOA_CD: gain(
        [
          [-10, 0.001],
          [0, 0.008],
          [10, 0.01],
        ],
        0.4 * 2.497
      ),
      lutGH_CL_mult: FLAT,
      lutGH_CD_mult: FLAT,
      lutYaw_CL_mult: yawTable(-0.05),
    },
    {
      name: 'FRONT_WING',
      // [spec WING_2 Front Adjustable: CHORD 0.4 × SPAN 1.6, POSITION, ANGLE 24; CL_GAIN 1.1, CD_GAIN 1.2; ground 1.035 /
      // 1.05]
      area: 0.4 * 1.6,
      positionZ: 2.25,
      angleDeg: 24,
      heightRef: 'front',
      lutAOA_CL: gain(
        [
          [-10, 0.06],
          [0, 0.22],
          [10, 0.25],
          [20, 0.3],
          [30, 0.38],
          [40, 0.48],
          [50, 0.62],
          [60, 0.8],
        ],
        1.1 * 1.035
      ),
      lutAOA_CD: gain(
        [
          [-10, 0.005],
          [0, 0.021],
          [10, 0.025],
          [20, 0.03],
          [30, 0.038],
          [40, 0.05],
          [50, 0.067],
          [60, 0.09],
        ],
        1.2 * 1.05
      ),
      lutGH_CL_mult: FLAT,
      lutGH_CD_mult: FLAT,
      lutYaw_CL_mult: yawTable(-0.05),
    },
    divePlane(),
    divePlane(),
    {
      name: 'REAR_WING',
      // [spec WING_5 Rear Element: CHORD 0.46 × SPAN 1.985, POSITION, ANGLE 42 of the setup's 20–50; CL_GAIN 1.05,
      // CD_GAIN 1.2; ground 0.994 / 0.991]
      area: 0.46 * 1.985,
      positionZ: -1.73,
      angleDeg: 42,
      heightRef: 'rear',
      lutAOA_CL: gain(
        [
          [-10, -0.05],
          [-5, 0.05],
          [0, 0.14],
          [5, 0.15],
          [15, 0.2],
          [20, 0.27],
          [25, 0.37],
          [30, 0.47],
          [35, 0.56],
          [40, 0.64],
          [45, 0.72],
          [50, 0.78],
          [55, 0.8],
          [60, 0.51],
        ],
        1.05 * 0.994
      ),
      lutAOA_CD: gain(
        [
          [-10, 0.018],
          [-5, 0.007],
          [0, 0],
          [5, 0.007],
          [15, 0.033],
          [20, 0.06],
          [25, 0.082],
          [30, 0.105],
          [35, 0.126],
          [40, 0.147],
          [45, 0.168],
          [50, 0.19],
          [55, 0.22],
          [60, 0.27],
        ],
        1.2 * 0.991
      ),
      lutGH_CL_mult: FLAT,
      lutGH_CD_mult: FLAT,
      lutYaw_CL_mult: yawTable(-0.04),
    },
    {
      name: 'REAR_WING',
      // [spec WING_7 Rear Gurney: CHORD 0.05 × SPAN 1.985, POSITION, ANGLE 60; CL_GAIN 1.1, CD_GAIN 1.2; ground 0.994 /
      // 0.991]
      area: 0.05 * 1.985,
      positionZ: -1.96,
      angleDeg: 60,
      heightRef: 'rear',
      lutAOA_CL: gain(
        [
          [-10, 0],
          [10, 0],
          [50, 1],
          [60, 1.01],
          [70, 1],
        ],
        1.1 * 0.994
      ),
      lutAOA_CD: gain(
        [
          [-10, 0],
          [10, 0],
          [50, 0.45],
          [60, 0.5],
          [70, 0.55],
        ],
        1.2 * 0.991
      ),
      lutGH_CL_mult: FLAT,
      lutGH_CD_mult: FLAT,
      // [spec YAW_CL_GAIN 0]
      lutYaw_CL_mult: yawTable(0),
    },
    // [spec WING_11 Duct F, WING_12 Duct R POSITION]
    duct(1),
    duct(-1),
  ],
  front_target_height: FRONT_TARGET_HEIGHT,
  rear_target_height: REAR_TARGET_HEIGHT,
  // The map's forces act at the pickups' level [spec RIDE]
  floorOffsetY: PICKUP_Y,
  // The body's ground collider: a skid 0.315 m wide, its underside 0.19 m below the CG, from 1.375 m ahead of it to
  // 0.775 m behind [spec colliders.ini COLLIDER_0 CENTRE, SIZE, GROUND_ENABLE]
  plank: { y: -0.19, frontZ: 1.375, rearZ: -0.775 },
  drsTransitionS: 0.25,
  drsCloseThrottle: 0.5,
  // A closed body: a tow takes ≈ 25 % off its drag a car length behind, ≈ 14 % 30 m back (aero-wake.ts `TOW_DRAG_CUT`)
  towDragMult: 1.15,
  airDensity: 1.225,
  rhMap: {
    clA: 1.2,
    cdA: 1.3,
    frontPickupY: PICKUP_Y,
    rearPickupY: PICKUP_Y,
    rearRh: [0, 0.005, 0.01, 0.015, 0.02, 0.025, 0.03, 0.035, 0.04, 0.045, 0.05, 0.055, 0.06, 0.065, 0.07, 0.075, 0.08],
    frontRh: [0, 0.005, 0.01, 0.015, 0.02, 0.025, 0.03, 0.035, 0.04, 0.045, 0.05, 0.055, 0.06, 0.065, 0.07, 0.075, 0.08],
    // [spec map0_cl.2Dlut]
    cl: [
      [0.2, 0.448, 1.0036, 1.1362, 1.1476, 1.159, 1.1706, 1.1708, 1.1788, 1.1776, 1.1716, 1.16, 1.143, 1.1152, 1.0776, 1.0314, 0.976],
      [0.7372, 1.6513, 1.6844, 1.6546, 1.6253, 1.6013, 1.5776, 1.562, 1.5465, 1.5312, 1.5161, 1.5011, 1.4788, 1.4642, 1.4497, 1.4354, 1.4211],
      [1.517, 2.2499, 2.2949, 2.2543, 2.2144, 2.1817, 2.1495, 2.1282, 2.1071, 2.0863, 2.0656, 2.0452, 2.0149, 1.9949, 1.9752, 1.9556, 1.9363],
      [1.5322, 2.2724, 2.3178, 2.2768, 2.2366, 2.2035, 2.171, 2.1495, 2.1282, 2.1071, 2.0863, 2.0656, 2.035, 2.0149, 1.9949, 1.9752, 1.9556],
      [1.5628, 2.2951, 2.341, 2.2996, 2.259, 2.2256, 2.1927, 2.171, 2.1495, 2.1282, 2.1071, 2.0863, 2.0554, 2.035, 2.0149, 1.9949, 1.9752],
      [1.5941, 2.3181, 2.3644, 2.3226, 2.2815, 2.2478, 2.2146, 2.1927, 2.171, 2.1495, 2.1282, 2.1071, 2.0759, 2.0554, 2.035, 2.0149, 1.9949],
      [1.626, 2.3412, 2.3881, 2.3458, 2.3044, 2.2703, 2.2368, 2.2146, 2.1927, 2.171, 2.1495, 2.1282, 2.0967, 2.0759, 2.0554, 2.035, 2.0149],
      [1.6382, 2.3415, 2.4, 2.3576, 2.3159, 2.2817, 2.2479, 2.2257, 2.2036, 2.1818, 2.1602, 2.1388, 2.1177, 2.0967, 2.0759, 2.0554, 2.035],
      [1.6494, 2.3575, 2.3928, 2.3505, 2.309, 2.2748, 2.2412, 2.219, 2.197, 2.1753, 2.1538, 2.1324, 2.1113, 2.0904, 2.0697, 2.0492, 2.0289],
      [1.6477, 2.355, 2.3786, 2.3365, 2.2952, 2.2613, 2.2278, 2.2058, 2.1839, 2.1623, 2.1409, 2.1197, 2.0987, 2.0779, 2.0574, 2.037, 2.0168],
      [1.6395, 2.3433, 2.355, 2.3134, 2.2725, 2.2389, 2.2058, 2.1839, 2.1623, 2.1409, 2.1197, 2.0987, 2.0779, 2.0574, 2.037, 2.0168, 1.9969],
      [1.6233, 2.3202, 2.3202, 2.2792, 2.2389, 2.2058, 2.1732, 2.1517, 2.1304, 2.1093, 2.0884, 2.0677, 2.0472, 2.027, 2.0069, 1.987, 1.9674],
      [1.5994, 2.2861, 2.2747, 2.2345, 2.195, 2.1625, 2.1306, 2.1095, 2.0886, 2.0679, 2.0474, 2.0272, 2.0071, 1.9872, 1.9676, 1.9481, 1.9288],
      [1.5606, 2.2305, 2.2084, 2.1694, 2.131, 2.0995, 2.0685, 2.048, 2.0278, 2.0077, 1.9878, 1.9681, 1.9486, 1.9293, 1.9102, 1.8913, 1.8726],
      [1.508, 2.1554, 2.1235, 2.086, 2.0491, 2.0188, 1.989, 1.9693, 1.9498, 1.9305, 1.9114, 1.8924, 1.8737, 1.8551, 1.8368, 1.8186, 1.8006],
      [1.4433, 2.0628, 2.0224, 1.9866, 1.9515, 1.9227, 1.8942, 1.8755, 1.8569, 1.8385, 1.8203, 1.8023, 1.7845, 1.7668, 1.7493, 1.732, 1.7148],
      [1.3657, 1.9519, 1.9043, 1.8707, 1.8376, 1.8104, 1.7837, 1.766, 1.7485, 1.7312, 1.7141, 1.6971, 1.6803, 1.6637, 1.6472, 1.6309, 1.6147],
    ],
    // [spec map0_cd.2Dlut]
    cd: [
      [0.5385, 0.5466, 0.5548, 0.5631, 0.5715, 0.5801, 0.5888, 0.5977, 0.6066, 0.6157, 0.625, 0.6343, 0.6438, 0.6535, 0.6633, 0.6732, 0.6833],
      [0.5439, 0.552, 0.5603, 0.5687, 0.5773, 0.5859, 0.5947, 0.6036, 0.6127, 0.6219, 0.6312, 0.6407, 0.6503, 0.66, 0.6699, 0.68, 0.6902],
      [0.5493, 0.5576, 0.5659, 0.5744, 0.583, 0.5918, 0.6007, 0.6097, 0.6188, 0.6281, 0.6375, 0.6471, 0.6568, 0.6666, 0.6766, 0.6868, 0.6971],
      [0.5548, 0.5631, 0.5716, 0.5802, 0.5889, 0.5977, 0.6067, 0.6158, 0.625, 0.6344, 0.6439, 0.6535, 0.6633, 0.6733, 0.6834, 0.6937, 0.7041],
      [0.5604, 0.5688, 0.5773, 0.586, 0.5948, 0.6037, 0.6127, 0.6219, 0.6312, 0.6407, 0.6503, 0.6601, 0.67, 0.68, 0.6902, 0.7006, 0.7111],
      [0.566, 0.5745, 0.5831, 0.5918, 0.6007, 0.6097, 0.6189, 0.6281, 0.6376, 0.6471, 0.6568, 0.6667, 0.6767, 0.6868, 0.6971, 0.7076, 0.7182],
      [0.5716, 0.5802, 0.5889, 0.5977, 0.6067, 0.6158, 0.625, 0.6344, 0.6439, 0.6536, 0.6634, 0.6733, 0.6834, 0.6937, 0.7041, 0.7147, 0.7254],
      [0.5773, 0.586, 0.5948, 0.6037, 0.6128, 0.622, 0.6313, 0.6408, 0.6504, 0.6601, 0.67, 0.6801, 0.6903, 0.7006, 0.7111, 0.7218, 0.7326],
      [0.5831, 0.5919, 0.6007, 0.6098, 0.6189, 0.6282, 0.6376, 0.6472, 0.6569, 0.6667, 0.6767, 0.6869, 0.6972, 0.7076, 0.7183, 0.729, 0.74],
      [0.5889, 0.5978, 0.6068, 0.6159, 0.6251, 0.6345, 0.644, 0.6536, 0.6634, 0.6734, 0.6835, 0.6938, 0.7042, 0.7147, 0.7254, 0.7363, 0.7474],
      [0.5948, 0.6038, 0.6128, 0.622, 0.6313, 0.6408, 0.6504, 0.6602, 0.6701, 0.6801, 0.6903, 0.7007, 0.7112, 0.7219, 0.7327, 0.7437, 0.7548],
      [0.6008, 0.6098, 0.6189, 0.6282, 0.6377, 0.6472, 0.6569, 0.6668, 0.6768, 0.6869, 0.6972, 0.7077, 0.7183, 0.7291, 0.74, 0.7511, 0.7624],
      [0.6068, 0.6159, 0.6251, 0.6345, 0.644, 0.6537, 0.6635, 0.6734, 0.6836, 0.6938, 0.7042, 0.7148, 0.7255, 0.7364, 0.7474, 0.7586, 0.77],
      [0.6129, 0.6221, 0.6314, 0.6409, 0.6505, 0.6602, 0.6701, 0.6802, 0.6904, 0.7007, 0.7113, 0.7219, 0.7328, 0.7437, 0.7549, 0.7662, 0.7777],
      [0.619, 0.6283, 0.6377, 0.6473, 0.657, 0.6668, 0.6768, 0.687, 0.6973, 0.7077, 0.7184, 0.7291, 0.7401, 0.7512, 0.7624, 0.7739, 0.7855],
      [0.6252, 0.6346, 0.6441, 0.6537, 0.6635, 0.6735, 0.6836, 0.6939, 0.7043, 0.7148, 0.7255, 0.7364, 0.7475, 0.7587, 0.7701, 0.7816, 0.7933],
      [0.6314, 0.6409, 0.6505, 0.6603, 0.6702, 0.6802, 0.6904, 0.7008, 0.7113, 0.722, 0.7328, 0.7438, 0.755, 0.7663, 0.7778, 0.7894, 0.8013],
    ],
    // [spec map0_b.2Dlut, BALANCE_OFFSET 0]
    balance: [
      [0.3861, 0.3764, 0.3682, 0.3601, 0.3521, 0.3444, 0.3368, 0.3294, 0.3222, 0.3151, 0.3081, 0.3014, 0.2947, 0.2883, 0.2819, 0.2757, 0.2696],
      [0.3837, 0.3792, 0.3708, 0.3627, 0.3547, 0.3469, 0.3392, 0.3318, 0.3245, 0.3173, 0.3104, 0.3035, 0.2969, 0.2903, 0.2839, 0.2777, 0.2716],
      [0.3813, 0.3768, 0.3723, 0.3641, 0.3561, 0.3483, 0.3406, 0.3331, 0.3258, 0.3186, 0.3116, 0.3048, 0.2981, 0.2915, 0.2851, 0.2788, 0.2727],
      [0.3789, 0.3745, 0.37, 0.3656, 0.3576, 0.3497, 0.342, 0.3345, 0.3271, 0.3199, 0.3129, 0.306, 0.2993, 0.2927, 0.2863, 0.28, 0.2738],
      [0.3766, 0.3721, 0.3677, 0.3634, 0.359, 0.3511, 0.3434, 0.3359, 0.3285, 0.3212, 0.3142, 0.3073, 0.3005, 0.2939, 0.2874, 0.2811, 0.2749],
      [0.3742, 0.3698, 0.3654, 0.3611, 0.3568, 0.3526, 0.3448, 0.3372, 0.3298, 0.3226, 0.3155, 0.3085, 0.3017, 0.2951, 0.2886, 0.2823, 0.276],
      [0.3853, 0.3807, 0.3762, 0.3717, 0.3673, 0.363, 0.3587, 0.3508, 0.3431, 0.3355, 0.3281, 0.3209, 0.3139, 0.307, 0.3002, 0.2936, 0.2871],
      [0.3967, 0.392, 0.3873, 0.3827, 0.3782, 0.3737, 0.3693, 0.3649, 0.3569, 0.349, 0.3413, 0.3338, 0.3265, 0.3193, 0.3123, 0.3054, 0.2987],
      [0.4084, 0.4035, 0.3987, 0.394, 0.3893, 0.3847, 0.3802, 0.3756, 0.3712, 0.363, 0.355, 0.3472, 0.3396, 0.3321, 0.3248, 0.3177, 0.3107],
      [0.4204, 0.4154, 0.4105, 0.4056, 0.4008, 0.3961, 0.3914, 0.3867, 0.3821, 0.3776, 0.3693, 0.3612, 0.3532, 0.3455, 0.3379, 0.3304, 0.3232],
      [0.4328, 0.4277, 0.4226, 0.4176, 0.4126, 0.4077, 0.4029, 0.3981, 0.3934, 0.3887, 0.3841, 0.3757, 0.3674, 0.3593, 0.3514, 0.3437, 0.3361],
      [0.4456, 0.4403, 0.4351, 0.4299, 0.4248, 0.4198, 0.4148, 0.4099, 0.405, 0.4002, 0.3955, 0.3908, 0.3822, 0.3738, 0.3656, 0.3575, 0.3496],
      [0.4587, 0.4533, 0.4479, 0.4426, 0.4373, 0.4322, 0.427, 0.422, 0.417, 0.412, 0.4071, 0.4023, 0.3975, 0.3888, 0.3802, 0.3719, 0.3637],
      [0.4723, 0.4667, 0.4611, 0.4557, 0.4502, 0.4449, 0.4396, 0.4344, 0.4293, 0.4242, 0.4192, 0.4142, 0.4093, 0.4044, 0.3955, 0.3868, 0.3783],
      [0.4862, 0.4804, 0.4747, 0.4691, 0.4635, 0.458, 0.4526, 0.4472, 0.4419, 0.4367, 0.4315, 0.4264, 0.4213, 0.4163, 0.4114, 0.4024, 0.3935],
      [0.5005, 0.4946, 0.4887, 0.4829, 0.4772, 0.4715, 0.466, 0.4604, 0.455, 0.4496, 0.4442, 0.439, 0.4338, 0.4286, 0.4235, 0.4185, 0.4093],
      [0.5153, 0.5092, 0.5031, 0.4972, 0.4913, 0.4855, 0.4797, 0.474, 0.4684, 0.4628, 0.4574, 0.4519, 0.4466, 0.4413, 0.436, 0.4309, 0.4258],
    ],
    // [spec map0_roll_*.lut]
    rollCl: [
      [-8, 0.8],
      [-6, 0.86],
      [-4, 0.92],
      [-2, 0.95],
      [-1, 0.97],
      [-0.75, 0.98],
      [-0.5, 0.99],
      [-0.25, 1],
      [0.25, 1],
      [0.5, 0.99],
      [0.75, 0.98],
      [1, 0.97],
      [2, 0.95],
      [4, 0.92],
      [6, 0.86],
      [8, 0.8],
    ],
    rollCd: [
      [-6, 1],
      [6, 1],
    ],
    rollBalance: [
      [-8, 0.025],
      [-6, 0.013],
      [-4, 0.007],
      [-2, 0.0025],
      [-1, 0.001],
      [-0.5, 0.0002],
      [0, 0],
      [0.5, 0.0002],
      [1, 0.001],
      [2, 0.0025],
      [4, 0.007],
      [6, 0.013],
      [8, 0.025],
    ],
    // [spec map0_yaw_*.lut]
    yawCl: [
      [-90, 0.6],
      [-10, 0.9],
      [-8, 0.92],
      [-5, 0.99],
      [-3, 1.04],
      [-1.5, 1.06],
      [0, 1],
      [1.5, 1.06],
      [3, 1.04],
      [5, 0.99],
      [8, 0.92],
      [10, 0.9],
      [90, 0.6],
    ],
    yawCd: [
      [-90, 2],
      [-10, 1.6],
      [-8, 1.4],
      [-5, 1.2],
      [-3, 1.12],
      [-1.5, 1.05],
      [0, 1],
      [1.5, 1.05],
      [3, 1.12],
      [5, 1.2],
      [8, 1.4],
      [10, 1.6],
      [90, 2],
    ],
    yawBalance: [
      [-90, 0],
      [-10, 0.005],
      [-8, 0.004],
      [-5, 0.002],
      [-3, 0.001],
      [-1.5, 0.0002],
      [0, 0],
      [1.5, 0.0002],
      [3, 0.001],
      [5, 0.002],
      [8, 0.004],
      [10, 0.005],
      [90, 0],
    ],
    // [spec FRONT_FORCE_DELAY, REAR_FORCE_DELAY, DRAG_FORCE_DELAY]
    frontDelayS: 0.03,
    rearDelayS: 0.03,
    dragDelayS: 0.03,
    activeAero: { dClAFront: 0, dClARear: 0, dCdA: 0 },
  },
};

/**
 * 0.33 m wide at the front and 0.355 m at the rear, both R 0.355 on a R 0.2413 rim [spec tyres.ini WIDTH, RADIUS,
 * RIM_RADIUS]; the radius grows 0.007 mm per rad/s of spin, ≈ 1.4 mm at 250 km/h [spec RADIUS_ANGULAR_K]
 */
const geometry = (width: number): TyreGeometry => ({
  width,
  radius: TYRE_RADIUS,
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
  [12, 16, 22, 26, 29, 34, 40].map((p) => [p, Math.round(rate + perPsi * (p - STATIC_PSI))]);

/** Grip against tread temperature (°C) [spec tcurve_Q.lut, tcurve_R.lut] */
const Q_THERMAL: LutPoints = [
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
  [140, 0.85],
  [160, 0.77],
  [180, 0.68],
  [200, 0.56],
  [250, 0.22],
];
const R_THERMAL: LutPoints = [
  [0, 0.55],
  [10, 0.7],
  [20, 0.79],
  [30, 0.86],
  [40, 0.91],
  [50, 0.945],
  [60, 0.97],
  [70, 0.99],
  [75, 0.995],
  [80, 1],
  [100, 1],
  [105, 0.99],
  [110, 0.98],
  [120, 0.95],
  [140, 0.88],
  [160, 0.8],
  [180, 0.71],
  [200, 0.62],
  [250, 0.35],
];

/** A dry compound on the data's shape: the two share every key the tables below don't name [spec tyres.ini] */
const dryCompound = (c: {
  name: string;
  shortName: TyresCompoundData['shortName'];
  tyre_compound: PhysicsTyreCompound;
  wear: LutPoints;
  rearWear: LutPoints;
  dy: number;
  dx: number;
  lsExpY: number;
  lsExpX: number;
  fla: number;
  damp: number;
  rates: { front: number; rear: number; perPsiFront: number; perPsiRear: number };
  thermal: LutPoints;
  optimalTempC: [number, number];
}): TyresCompoundData => ({
  name: c.name,
  shortName: c.shortName,
  tyre_compound: c.tyre_compound,
  // Sliding under load wears in proportion, counted per 2000 N of it, as the JS P4's [spec VIRTUALKM USE_LOAD]
  wear: { curve: c.wear, loadScaled: true, loadRefN: 2000 },
  front: geometry(0.33),
  rear: geometry(0.355),
  modelData: {
    // μ = DY_REF · (Fz / FZ0)^(LS_EXPY − 1), and DX the same [spec DY_REF, DX_REF, LS_EXPY, LS_EXPX, FZ0]
    Dy0: c.dy,
    Dx0: c.dx,
    lsExpY: c.lsExpY,
    lsExpX: c.lsExpX,
    Fz0: 4020,
    // A brush tyre, on the mod's own shape data: the peak slip angle [spec FRICTION_LIMIT_ANGLE], its growth with load
    // and with a soft tyre [spec FLEX_GAIN, PRESSURE_FLEX_GAIN], the fuller rising branch [spec XMU], the longitudinal
    // stiffness [spec CX_MULT] and the grip lost to sliding speed [spec SPEED_SENSITIVITY]; the friction circle (no
    // COMBINED_FACTOR in the data: 2)
    curve: 'brush',
    curveFullness: 0.17,
    friction_limit_angle: c.fla,
    peakSlipLoadGain: 0.0157,
    peakSlipPressureGain: -0.03,
    combinedExponent: 2,
    longStiffnessMult: 1.1,
    speedSensitivity: 0.002715,
    // Unused by a brush tyre (the magic-formula family's stiffness law)
    pKy2: 3.65,
    slip_ratio_limit: peakSlipRatio(c.fla, 1.1),
    new_combined: false,
    fx_shift_SA: 0,
    fx_scale_SA: 0,
    fy_shift_SR: 0,
    fy_scale_SR: 0,
    // [spec FALLOFF_LEVEL, FALLOFF_SPEED]
    use_slip_falloff: true,
    falloff_level: 0.88,
    falloff_slope: 2,
    // [spec RELAXATION_LENGTH]
    relaxationLengthX: 0.08243,
    relaxationLengthY: 0.08243,
    // 5 N + 0.00039 N·s²/m² per kN of load [spec ROLLING_RESISTANCE_0 / _1]
    rollingResistance: 0.005,
    rollingResistanceSpeedSq: 3.9e-7,
    // [spec ROLLING_RESISTANCE_SLIP]; no more past the peak slip, as the M6's [est]
    rollingResistanceSlipGain: 5.45,
    rollingResistanceSlipMax: 1,
    // [spec DAMP]
    verticalDamping: c.damp,
    // [spec BRAKE_DX_MOD]
    brakeDxMod: 0.1,
  },
  thermalData: {
    thermalPerformanceCurve: c.thermal,
    // The curve's full span [spec]
    optimalTempC: c.optimalTempC,
    // [spec GRAIN_GAIN / GRAIN_GAMMA, BLISTER_GAIN / BLISTER_GAMMA]; the graining wears off as the tread slides
    tread: { grainGain: 0.5, grainGamma: 1, blisterGain: 0.5, blisterGamma: 1, wearOffWithSlip: true },
    // As the JS P4's slicks [est]: the data's thermal constants are for another tyre model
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
    pressureSpringCurve: pressureSpring(c.rates.front, c.rates.perPsiFront),
    // [spec PRESSURE_RR_GAIN]
    pressureRollingGain: 0.4,
    pressureGripSensitivity: 1.0,
    // 0.5 % of grip per psi off the ideal [spec PRESSURE_D_GAIN]
    pressureGripLossPerPsi: 0.005,
    // Out of the data's 60 °C blankets [spec tyres.ini ADDITIONAL1 BLANKETS_TEMP]
    coldRefC: 60,
  },
  camberData: {
    // [spec CAMBER_GAIN, DCAMBER_0, DCAMBER_1]; no DCAMBER_LUT
    camberGain: 0.152,
    contact_camber_c1: 1,
    contact_camber_c2: 40,
    dcamber0: 1.65,
    dcamber1: -13,
    dcamber0_x: 0,
    dcamber1_x: -6,
  },
  // The rear: its own reference load, radial rate and wear [spec REAR FZ0, RATE, PRESSURE_SPRING_GAIN, WEAR_CURVE];
  // every other value the front's
  rearOverride: {
    modelData: { Fz0: 4045 },
    pressureData: { pressureSpringCurve: pressureSpring(c.rates.rear, c.rates.perPsiRear) },
    wear: { curve: c.rearWear, loadScaled: true, loadRefN: 2000 },
  },
});

/**
 * The "Qualy Compound", the data's default [spec tyres.ini FRONT / REAR, COMPOUND_DEFAULT 0]: μ 1.63 sideways and 1.64
 * along the tyre at FZ0 (4020 N front, 4045 rear), falling with load as LS_EXPY 0.89 / LS_EXPX 0.90; it peaks at 6.5° of
 * slip angle and holds 88 % past it. Grip full from 80 to 90 °C [spec tcurve_Q.lut]. It wears fast: 80 % at 1.6 on its
 * table's distance (the race tyre's 9.5), and the rear's runs about twice as far, 80 % at 2.9 [spec Q_front.lut,
 * Q_rear.lut]
 */
const QUALY = dryCompound({
  name: 'Qualy Compound',
  // The data's Q, on the soft slot's letter
  shortName: 'S',
  tyre_compound: 'PhysicsTyreCompound_Proto_Soft',
  wear: [
    [0, 99.5],
    [0.22, 100],
    [0.95, 100],
    [1, 99.8],
    [1.05, 99.5],
    [1.1, 99.2],
    [1.2, 98],
    [1.3, 95],
    [1.4, 91],
    [1.5, 86],
    [1.6, 80],
    [1.7, 73],
    [1.8, 65],
    [1.9, 56],
    [2.1, 46],
    [2.6, 36],
    [3.1, 26],
    [3.6, 16],
    [4.1, 6],
    [4.4, 0],
  ],
  rearWear: [
    [0, 99.5],
    [0.44, 100],
    [1.7, 100],
    [1.8, 99.8],
    [1.9, 99.5],
    [2, 99.2],
    [2.1, 98],
    [2.3, 95],
    [2.5, 91],
    [2.7, 86],
    [2.9, 80],
    [3.1, 73],
    [3.3, 65],
    [3.5, 56],
    [3.9, 46],
    [4.9, 36],
    [5.9, 26],
    [6.9, 16],
    [7.9, 6],
    [8.5, 0],
  ],
  dy: 1.629,
  dx: 1.637,
  lsExpY: 0.8895,
  lsExpX: 0.8996,
  fla: 6.5,
  damp: 520,
  rates: { front: FRONT_TYRE_RATE, rear: REAR_TYRE_RATE, perPsiFront: TYRE_RATE_PER_PSI, perPsiRear: TYRE_RATE_PER_PSI },
  thermal: Q_THERMAL,
  optimalTempC: [80, 90],
});

/**
 * The "Race Compound" [spec tyres.ini FRONT_1 / REAR_1]: μ 1.57 at FZ0, falling faster with load (LS_EXPY 0.85), its
 * peak at 6.3°, stiffer (RATE 374 / 386 kN/m), full grip from 80 to 100 °C [spec tcurve_R.lut], 80 % at 9.5 on its wear
 * table, the rear's at 16 [spec R_front.lut, R_rear.lut]. Its wheels are 7 % heavier to spin (ANGULAR_INERTIA 1.88), which this model keeps per car,
 * at the qualifier's 1.75
 */
const RACE = dryCompound({
  name: 'Race Compound',
  // The data's R, on the medium slot's letter
  shortName: 'M',
  tyre_compound: 'PhysicsTyreCompound_Proto_Medium',
  wear: [
    [0, 99.5],
    [0.4, 100],
    [1.5, 100],
    [2, 99],
    [9.5, 80],
    [41.1, 0],
  ],
  rearWear: [
    [0, 99.5],
    [0.55, 100],
    [2.6, 100],
    [3.5, 99],
    [16, 80],
    [68.63, 0],
  ],
  dy: 1.566,
  dx: 1.572,
  lsExpY: 0.8495,
  lsExpX: 0.8596,
  fla: 6.3,
  damp: 540,
  rates: { front: 374_000, rear: 386_000, perPsiFront: 4950, perPsiRear: 5250 },
  thermal: R_THERMAL,
  optimalTempC: [80, 100],
});

/** The two dry tyres (the race tyre in the hard slot too), and rain tyres on the race tyre's carcass [est]: the mod has none */
const TYRES = {
  PhysicsTyreCompound_Proto_Soft: QUALY,
  PhysicsTyreCompound_Proto_Medium: RACE,
  PhysicsTyreCompound_Proto_Intermediate: deriveRainCompound(RACE, 'intermediate', 'PhysicsTyreCompound_Proto_Intermediate', 'Intermediate'),
  PhysicsTyreCompound_Proto_Wet: deriveRainCompound(RACE, 'wet', 'PhysicsTyreCompound_Proto_Wet', 'Wet'),
} satisfies Partial<Record<PhysicsTyreCompound, TyresCompoundData>>;

/** Inertia of a box of the car's mass (a × b m across the axis) [spec car.ini INERTIA 1.42 × 0.70 × 2.47 m, derived] */
const box = (a: number, b: number) => (MASS / 12) * (a * a + b * b);

export const AUDI_R8_HIT_CONFIG = {
  screenName: 'Audi R8 Hypercar',
  chassis: {
    // With driver, no fuel [spec TOTALMASS]
    totalMassKg: MASS,
    // [spec CG_LOCATION]
    frontWeightFraction: FRONT_WEIGHT,
    // [spec WHEELBASE, TRACK]
    wheelbase: WHEELBASE,
    trackWidthFront: 1.608,
    trackWidthRear: 1.608,
    cgHeight: CG_HEIGHT,
    // [spec INERTIA]
    inertia: { pitch: box(0.7, 2.47), roll: box(1.42, 0.7), yaw: box(1.42, 2.47) },
    // [spec HUB_MASS]
    unsprungMassFront: HUB_FRONT_KG,
    unsprungMassRear: HUB_REAR_KG,
    // The tank sits 0.52 m behind the CG and 0.1 m above it [spec FUELTANK POSITION]
    fuelTank: { y: 0.1, z: -0.52 },
    // [spec tyres.ini ANGULAR_INERTIA, the qualifier's]
    wheelInertiaFront: 1.75,
    wheelInertiaRear: 1.75,
    // 180° of rim lock each way on an 18:1 rack [spec STEER_LOCK, STEER_RATIO]
    maxRoadWheelDeg: 180 / 18,
    // A carbon-tub racing car's tie-rods and rack, as the JS P4's [est]
    steerComplianceDegPerKN: 0.05,
    // The kingpin (WBTYRE_BOTTOM → WBTYRE_TOP) leans back 4.1° and meets the ground 35 mm ahead of the contact patch
    // [derived]
    ffbMechanicalTrailM: 0.035,
    // Its downforce and 35 mm trail load the rack well past the JS P4's: at that car's 400 Nm the force clips parked at
    // 30 % lock and in a 150 km/h corner. Full force at 550 Nm puts a RISE lap's p98 at 0.59, with the class's other cars
    // (0.57-0.62), that corner at 0.90 and parked at 0.89 [est]
    ffbReferenceNm: 550,
    // Hydraulic assist on the 18:1 rack, as the JS P4's [est]
    powerSteering: { steeringRatio: 18, deadbandNm: 24, rampNm: 12, maxRatio: 0.75 },
    // The body's plan at barrier height, measured from audi-r8-hit.glb (`scripts/cars/measure-car-plans.ts`): 4.48 m
    // long, from 1.89 m behind the CG to 2.59 m ahead of it
    bodyPlan: [[0, 2.38], [0.4, 2.38], [1, 1.99], [1, -0.96], [0.96, -1.9], [0.62, -2.1], [0, -2.1]],
    // A carbon tub with the engine behind it, as the JS P4's [est]
    chassisTorsion: { torsionalStiffnessNmPerDeg: 40_000, torsionalDampingNmsPerDeg: 320, frontRollInertiaShare: 0.45 },
  },
  engine: ENGINE,
  ers: ERS,
  electricDrive: ELECTRIC_DRIVE,
  performanceModes: { PSH: mode('PSH'), RAC: mode('RAC'), BAL: mode('BAL'), LIC: mode('LIC'), CHR: mode('CHR') },
  gearbox: GEARBOX,
  gearSets: GEAR_SETS,
  // 850 Nm clutch; the auto clutch closes by 1800 rpm [spec CLUTCH, AUTOCLUTCH MAX_RPM]. Its MIN_RPM is 0, under the
  // engine's idle: it bites from 1400 rpm here, 400 rpm under the closing point, as the road cars' [est]. On the
  // throttle in first it slips at 4000 instead: closed at 1500 rpm the engine has no boost and 0-100 took 4.83 s; from
  // 4000 it is 3.11 s with the rears at 16 % slip, from 4500 3.04 s at 19 % [est, flat-pad launches 8 Dec 2026]
  clutch: { maxTorqueNm: 850, biteRpm: 1400, lockRpm: 1800, launchRpm: 4000, antiStall: true },
  // Locking torque = preload + POWER / COAST × input torque [spec DIFFERENTIAL]
  differential: {
    type: 'LSD_Ramp',
    settings: { power: 0.45, coast: 0.4, preload: 110, friction_faces: 1, power_ramp_deg: 45, coast_ramp_deg: 45 },
    // Steel transaxle halfshafts with CV joints, as the JS P4's [est]
    halfshaft: { stiffnessNmPerRad: 12_500, dampingNmsPerRad: 65 },
  },
  // 4300 Nm at full pedal, 61 % of it on the front [spec brakes.ini MAX_TORQUE, FRONT_SHARE; USE_ADVANCED_SYSTEM 0],
  // bias adjustable in 0.2 % steps [spec ADJUST_STEP]. The pads' grip peaks from 350 to 450 °C, 75 % of it cold, 80 %
  // at 100 °C, 97 % at 900 and 60 % at 2000 [spec PERF_CURVE brake_temp_F.lut]; the rears' holds its peak to 500 °C
  // (brake_temp_R.lut), and this model takes one curve. Iron discs, as the curve's low peak reads [est]
  brakes: {
    maxTorqueNm: 4300,
    front_bias: 0.61,
    ebbStep: 0.002,
    brakeByWire: false,
    discMaterial: 'endurance-steel',
    padMuCurve: [
      [0, 0.75],
      [100, 0.8],
      [350, 1],
      [450, 1],
      [900, 0.97],
      [1100, 0.91],
      [1500, 0.8],
      [2000, 0.6],
    ],
    migration: { amount: 0, rampStart: 0 },
  },
  suspensions: SUSPENSIONS,
  aero: AERO,
  tyreCompounds: TYRES,
  compoundSlots: {
    soft: 'PhysicsTyreCompound_Proto_Soft',
    medium: 'PhysicsTyreCompound_Proto_Medium',
    hard: 'PhysicsTyreCompound_Proto_Medium',
    intermediate: 'PhysicsTyreCompound_Proto_Intermediate',
    wet: 'PhysicsTyreCompound_Proto_Wet',
  },
  // The qualifier lasts two or three laps at Daytona: the AI races on the race tyre
  qualifyingSlot: 'soft',
} satisfies CarPhysicsConfig;

/** The qualifier's peak brake and drive slip as the tyre model reads them (`nominalPeakBrakeSlip`, `nominalPeakDriveSlip`) */
const PEAK_BRAKE_SLIP = 0.0939;
const PEAK_DRIVE_SLIP = 0.1155;
/** TC 1 is the data's loosest position, 35 % [spec tc.lut] */
const TC1_SHARE = tcOneShare(0.35, PEAK_DRIVE_SLIP);
const TC_LEVELS = tcLevelsForPeak(PEAK_DRIVE_SLIP, TC1_SHARE);

/**
 * Driver aids [spec electronics.ini]: ABS at 15 % slip cycling at 240 Hz, TC at 20 % wheelspin at 120 Hz, off under 40
 * km/h. The data's switch positions (TC 1.5–35 %, tc.lut; ABS 3–25 %, abs.lut) are on the one scale every car shares
 * (abs-levels.ts, tc-levels.ts), from the qualifier's peak slips [derived]: TC 1 the data's loosest position. The car is
 * new, with no switch positions of its own to keep, so the autopilot reads the same tables. The lateral and rear-slide
 * terms are the GT3s' [est]
 */
export const AUDI_R8_HIT_ELECTRONICS = {
  absLevels: [...ABS_LEVEL_PEAK_SHARE].reverse().map((share) => share * PEAK_BRAKE_SLIP),
  absDefault: 0.15,
  absRateHz: 240,
  tc1PeakShare: TC1_SHARE,
  tcLevels: TC_LEVELS,
  autopilotTcLevels: TC_LEVELS,
  tcDefault: 0.2,
  tcRateHz: 120,
  tcMinSpeedKmh: 40,
  tcLateralTightening: { gain: 0.055, exponent: 1.3, floor: 0.5 },
  tcDryRearSlide: { gain: 1.0, from: 0.65 },
};
