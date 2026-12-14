/**
 * LC-LMDH (LibreCorsa LMDh Prototype) vehicle data for `VehiclePhysics` (same data model as the f12026-car, see
 * `F12026CarConfig`): a closed-cockpit endurance prototype to the LMDh technical regulations, with a twin-turbo V8, the
 * class's spec hybrid system on a seven-speed spec gearbox, rear-wheel drive and brake-by-wire rear brakes.
 *
 * Where each number comes from:
 *  - [spec]     read from a retrieved document: the LMDh technical regulations, the article named (the 2026 season's
 *               issue of 16 October 2025; Articles 4 to 9 read the same in the 2027 issue of 19 October 2026), or where
 *               said the spec gearbox's or the hybrid's published data or a simulator's manual for the car
 *  - [claim]    a published balance-of-performance or supplier figure taken from the car's brief, whose source
 *               document was not retrieved: to be checked against the bulletin before it is relied on
 *  - [est]      an estimate: nothing public gives it (centre of gravity, inertia, gear ratios, spring and damper
 *               rates, the aero map, the tyres)
 *  - [derived]  computed from other values in this file
 *  - [963]      the project's own Porsche 963 reference set (the car's mass properties, platform, aero sensitivities,
 *               turbo, fuel use and driveline), read for what each figure means physically and re-derived for this
 *               engine's model, not copied: its own tyre and aero models differ from the reference's
 *
 * The regulations cap the power at the driveshafts (engine and hybrid together) on a curve against engine speed, so
 * the engine here is trimmed while the motor deploys (`EngineData.outputPowerCap`): the hybrid fills the turbos' lag
 * and brakes the rear axle, and adds no power at the limit. No ABS (Art. 11.5.1); traction control is allowed
 * (Art. 9.3).
 *
 * Trimmed to the class's low-drag endurance balance of performance [bop]: 1055 kg dry (1135 kg with the driver), 46.5 %
 * of the sprung weight on the front axle [963], an 8300 rpm limiter, the long 3.00 gear set, the motor's deployment and
 * regeneration on their own dials, unblanketed slicks and cold carbon brakes out of the garage.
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
import { tcLevelsForPeak, tcOneShare } from '../tc-levels';

/**
 * Measured on the car's body (`scripts/cars/port_lmdh_body.py` writes them to `artifacts/lmdh_hardpoints.json`, scaled
 * to the 3148 mm wheelbase): the track widths, and each axle's tyre radius and width (m). The model is 28 mm wider than
 * the 2000 mm the regulations allow (Art. 3.1.2), so the tracks are ≈ 1.4 % wide of a real car's, and its rear tyre
 * stands 4 mm over the 28 in the regulations allow (Art. 12.3.1): the physics follows the body, so the wheels sit in
 * their arches and on the road. Copy the file's numbers here when the body is rebuilt
 */
export const LC_LMDH_HARDPOINTS = {
  trackWidthFront: 1.69096,
  trackWidthRear: 1.62913,
  wheelRadiusFront: 0.35056,
  wheelRadiusRear: 0.3594,
  tyreWidthFront: 0.295,
  tyreWidthRear: 0.358,
};

/** Gearbox and final-drive efficiency [est]. The regulated power is measured after it, at the driveshafts */
const DRIVELINE_EFFICIENCY = 0.94;

/**
 * The engine speed the regulated power curve is normalised to (rpm): the endurance trim's 8300 rpm limiter over the
 * curve's 1.025 Nmax, so the 507 kW peak falls at 7693 rpm [bop: inside the maximum engine speeds IMSA lists for the
 * twin-turbo V8s in 2026, 8000 to 8158 rpm]; engines may not exceed 10 000 rpm (Art. 5.2.1) [spec]
 */
const N_MAX = 8098;

/**
 * The regulated power curve at the wheels (Art. 5.1.2) [spec]: N / Nmax → kW on its 500 kW line. It peaks at
 * 0.95 Nmax; under 0.55 Nmax the power must stay below the curve's first point; the table ends at 1.025 Nmax
 */
const POWER_CURVE_500: [number, number][] = [
  [0.55, 246],
  [0.575, 269],
  [0.6, 289],
  [0.625, 309],
  [0.65, 330],
  [0.675, 351],
  [0.7, 372],
  [0.725, 393],
  [0.75, 413],
  [0.775, 432],
  [0.8, 449],
  [0.825, 464],
  [0.85, 475],
  [0.875, 485],
  [0.9, 492],
  [0.925, 497],
  [0.95, 500],
  [0.975, 498],
  [1.0, 495],
  [1.025, 427],
];

/**
 * The car's peak on that curve (kW) [bop: IMSA's two-stage form; its 2026 bulletins give these cars 500.76 to 520 kW
 * below 230 km/h and 503.88 to 520 kW from 240 km/h]: 507 kW up to 230 km/h and 506 kW from 240 km/h, in a straight
 * line between. The whole curve scales with it
 */
const P_MAX_KW = 507;
const POWER_SCALE_VS_KMH: LutPoints = [
  [0, P_MAX_KW / 500],
  [230, P_MAX_KW / 500],
  [240, 506 / 500],
  [400, 506 / 500],
];

/** The limit at the driveshafts on the 500 kW line (rpm → kW), held at its first point below 0.55 Nmax [derived] */
const SHAFT_POWER_CAP: LutPoints = [[0, POWER_CURVE_500[0][1]], ...POWER_CURVE_500.map(([n, kw]) => [Math.round(n * N_MAX), kw] as [number, number])];

/** The limiter: the end of the regulated curve, 1.025 Nmax [derived] */
const LIMITER_RPM = Math.round(1.025 * N_MAX);

/**
 * What the engine can make on its own at the crank (rpm → kW) [est]: 5 % over the car's limit through the gearbox's
 * losses from 0.55 Nmax up, so the limit is what the car runs on with or without the hybrid, and a twin-turbo V8's
 * rising torque below it (≈ 590 Nm at 4500 rpm)
 */
const ENGINE_MARGIN = 1.05;
const POWER_CURVE: LutPoints = [
  [0, 0],
  [1000, 21],
  [2000, 80],
  [3000, 157],
  [4000, 243],
  ...POWER_CURVE_500.map(
    ([n, kw]) => [Math.round(n * N_MAX), Number(((kw * (P_MAX_KW / 500) * ENGINE_MARGIN) / DRIVELINE_EFFICIENCY).toFixed(1))] as [number, number]
  ),
  [LIMITER_RPM + 250, 380],
  [LIMITER_RPM + 600, 0],
];

const ENGINE = {
  powerCurve: POWER_CURVE,
  outputPowerCap: { curve: SHAFT_POWER_CAP, vsSpeedKmh: POWER_SCALE_VS_KMH },
  // Linear overrun torque: 50 kW of engine braking at Nmax [claim], 58.5 Nm there [derived]
  coastCurve: [
    [0, 0],
    [2000, 0],
    [N_MAX, 58.5],
    [LIMITER_RPM + 600, 63],
  ] as LutPoints,
  // The engine control is torque-based (Art. 5.2.3) [spec], its pedal map progressive as the 963's default is [963]:
  // ≈ pedal^1.15, so half the pedal asks 45 % of the torque and the first of the travel is gentler out of a slow corner.
  // The engine maps 3 to 5 soften it further
  throttleResponseCurve: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1].map(
    (x) => [x, Number((x ** 1.15).toFixed(4))] as [number, number]
  ) as LutPoints,
  // Drive-by-wire actuator and intake filling [est]; the turbos' lag is its own (below)
  torqueResponseS: { rise: 0.03, fall: 0.02 },
  // Two turbos on a 4.6 L V8 [963]: 1.2 bar of boost made from 2800 rpm on a fixed wastegate, spooling in ≈ 0.3 s at
  // 5000 rpm, and the rotors holding their speed through a lift (1.4 s to run down), so a short lift costs little boost
  // and a long one most of it. The hybrid motor fills what the lag costs while it may deploy
  turbo: { maxBoost: 1.2, referenceRpm: 2800, gamma: 1.2, spoolUpS: 0.3, spoolRefRpm: 5000, spoolDownS: 1.4, displayMaxBoostBar: 1.2 },
  idleRpm: 2000,
  // Crank, flywheel and clutch [963], and the motor's rotor through its gear [est]
  inertia: 0.13,
  // 25 Hz limiter: the cut lasts one cycle [est]
  limiterCutS: 0.04,
};

/**
 * The spec hybrid system: one motor-generator on the gearbox's clutch shaft (Art. 5.3.2) [spec], so here on the crank
 * whenever the clutch is closed. 50 kW of deployment, the motor's continuous output [spec: Bosch's and the spec
 * gearbox's published data; the regulations leave the figure to the balance of performance] and up to 200 kW of
 * regeneration [spec: Bosch], about 170 kW in use [IMSA: 173 kW], on a 1.35 kWh store [spec: Porsche's 963 press kit]
 * with 3.6 MJ of usable charge [est]. The regulations do not ration its energy by lap or distance (Art. 5.3.10)
 * [spec]: no per-lap allowance. Regeneration is on the brake pedal only [est: the regulations also allow it off the
 * throttle, as each team chooses (Art. 5.3.11)]. Below 160 km/h on the throttle the motor's torque demand may not vary
 * faster than 50 Hz (Art. 5.5.2) [spec]: it is no fast traction control
 */
const ERS = {
  // The motor's torque at the crank [est]; the power limits bind above ≈ 3400 rpm (deploy) and 6000 rpm (harvest)
  torqueLut: [
    [0, 140],
    [10_000, 140],
  ] as LutPoints,
  coastLut: [
    [0, 320],
    [10_000, 320],
  ] as LutPoints,
  ERS_MAX_DEPLOY: 50_000,
  maxHarvestW: 200_000,
  ERS_MAX_CHARGE: 3_600_000,
  deployPerLapJ: Number.POSITIVE_INFINITY,
  harvestPerLapJ: Number.POSITIVE_INFINITY,
  // Motor, inverter and cells [est]
  deployEfficiency: 0.95,
  harvestEfficiency: 0.9,
  liftThrottle: 0,
  topGearLiftHarvestW: 0,
  mguDemandFilter: { maxHz: 50, belowKmh: 160 },
  // Out of the pit box on the motor alone [963; the class's cars run electric in the garage and the pit lane, and footage
  // of the 963 leaving its box at Imola has the motor's whine rising for ≈ 4 s before the V8 fires at the pit limiter's
  // speed]: the engine fires after a second steady over 30 km/h, past 65 km/h, or with a tenth of the store left
  pitLaneElectric: { cruiseKmh: 30, cruiseS: 1, maxKmh: 65, minSoc: 0.1 },
};

const FLAT: LutPoints = [
  [0, 1],
  [400, 1],
];

const mode = (
  performance_mode_name: PerformanceModeName,
  deployFraction: number,
  socFloor: number,
  brakeHarvestScale: number
): PerformanceModeData => ({
  performance_mode_name,
  deployFraction,
  deployVsSpeed: FLAT,
  socFloor,
  brakeHarvestScale,
  liftHarvestScale: 0,
  topGearClipHarvestW: 0,
  partThrottleHarvestW: 0,
  coastTorqueScale: 1,
  ebbOffset: 0,
});

/**
 * The wheel's hybrid modes on the simulator's five positions [est]: qualifying (all 50 kW until the store is empty),
 * attack, balanced, build (a little deployment, full regeneration) and no deployment
 */
const PERFORMANCE_MODES = {
  PSH: mode('PSH', 1, 0, 1),
  RAC: mode('RAC', 1, 0.15, 1),
  BAL: mode('BAL', 0.6, 0.3, 1),
  LIC: mode('LIC', 0.25, 0.5, 1),
  CHR: mode('CHR', 0, 1, 1),
};

/**
 * Seven forward gears (Art. 9.6.1) [spec] with two homologated sets (Art. 9.6.2) [spec]: a long one whose seventh
 * (3.12 overall) runs past 330 km/h with headroom for a tow, and a short one for the other circuits [bop]. An
 * up-shift cuts the engine for
 * at least 30 ms (Art. 9.8.2) [spec], here 38 ms [est]; a down-shift that would land over the limiter is refused
 * (Art. 9.8.4 allows the protection) [spec]
 */
/** The two homologated sets [bop]: the short one for the sprint circuits, the long low-drag one for long straights */
export const LMDH_GEAR_SETS = {
  short: { label: 'Short', ratios: [2.85, 2.29, 1.86, 1.55, 1.32, 1.15, 1.04], reverse: 2.69, finalDrive: 3.28 },
  long: { label: 'Long', ratios: [2.69, 2.25, 1.82, 1.53, 1.31, 1.14, 1.04], reverse: 2.69, finalDrive: 3.0 },
};
type GearSet = (typeof LMDH_GEAR_SETS)['short'];

const gearbox = (set: GearSet) => ({
  ratios: [...set.ratios],
  reverse: set.reverse,
  finalDrive: set.finalDrive,
  shiftTimeS: 0.038,
  downshiftTimeS: 0.08,
  shiftTorqueFraction: 0.1,
  // A pneumatic dog box: 30 ms between gears inside the 38 ms cut [est]
  upshiftNeutralS: 0.03,
  upshiftCutS: 0.038,
  // Down: 80 ms between gears, the clutch home by 120 ms, a 60 % blip [est]; a shift that would land within 200 rpm
  // of the limiter is refused (no `overRevRpm`)
  downshift: { neutralS: 0.08, clutchReleaseS: 0.05, clutchHomeS: 0.12, blip: { level: 0.6, riseS: 0.01 } },
  efficiency: DRIVELINE_EFFICIENCY,
  gears: {
    redline_rpm: LIMITER_RPM,
    // The auto box changes up just past Nmax, where the regulated curve starts to fall [derived]
    upshift_rpm: N_MAX,
    downshift_rpm: 5200,
    // Into a braking zone it clicks down while the lower gear lands under 7600 rpm, short of the refusal [est]
    brake_downshift_rpm: 7600,
  },
});

const damper = (slow_bump: number, fast_bump: number, slow_rebound: number, fast_rebound: number): DamperSettingsUnits => ({
  slow_bump,
  fast_bump,
  slow_rebound,
  fast_rebound,
});

const NO_DAMPER = damper(0, 0, 0, 0);

/** Dry mass [bop: the low-drag bulletin's 1053–1055 kg; the regulations' floor is 1030 kg, Art. 4.1] and an 80 kg driver [est] */
const DRY_MASS = 1055;
const MASS = DRY_MASS + 80;
/** [spec Art. 3.1.5] */
const WHEELBASE = 3.148;
/**
 * Front share of the sprung weight (where the CG sits) [963]; with the hubs the front axle carries 46.7 % of the car. The
 * split is homologated per car (Art. 4.2)
 */
const FRONT_WEIGHT = 0.465;
const CG_HEIGHT = 0.275;
/** The floor's height at the axles at rest (m) [est] */
const FRONT_TARGET_HEIGHT = 0.05;
const REAR_TARGET_HEIGHT = 0.064;

/**
 * Double wishbones on push rods at both ends; all rates at the wheel. The platform is the 963 reference's [963], re-derived
 * for this model's springs: a decoupled front, where the third (heave) element carries the ride (30 N/mm corner springs
 * beside a 470 N/mm heave element, 265 N/mm a wheel in heave) and a stiff blade bar alone carries the roll; a rear on its
 * corner springs (140 N/mm) with a softer third spring (210 N/mm) and a light bar. ≈ 860 kNm/rad of roll stiffness on the
 * springs and bars, 68 % of it at the front (≈ 60 % of the lateral load transfer once the tub's 46 kNm/° twist is in
 * series with it), so the front takes the load transfer and the rear its traction: ≈ 0.5° of body roll at 3 g. Ride
 * frequencies ≈ 5.4 Hz front and 4.9 Hz rear on the sprung mass. Packers on the heave
 * elements catch the last of the travel. Four-way dampers with their knee at 80 mm/s, the corner dampers doing most of
 * the work as the reference's do (ζ ≈ 0.55 front and 0.6 rear in bump, 0.65 and 0.72 in rebound, in heave), the heave
 * dampers a light trim; the rear corners damped harder than the front, holding the body on the throttle.
 *
 * The car's own pickup points are not public: the hardpoints are the simulator's GT push-rod wishbone layout [est],
 * `[x inboard, y up, z forward]` from the wheel centre, and the camber gain and roll-centre heights are what the
 * kinematic solver gives for it on this car's tracks and tyres [derived]: roll centres 63 mm front and 59 mm rear, a
 * third of the braking load carried by the front links (anti-dive), ≈ 3 °/m of toe-out in bump at the front and
 * ≈ 7 °/m of toe-in at the rear.
 */
const SUSPENSIONS: SuspensionsData = {
  front: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    staticCamber: -3.0,
    camberGainKinematic: -46,
    springs: { wheel_rate: 30_000, helper_rate: 0, helper_range: 0 },
    // Third-spring packers 11 mm (front) and 12 mm (rear) from static [bop]
    heave: { rate: 470_000, gap: 0, packerGap: 0.011, packerRate: 900_000 },
    bumpStop: { range: 0.032, rate: 150_000, progression: 4_000_000 },
    droopTravel: 0.035,
    // The prototype's own uprights put the front roll centre higher than the GT layout's 30 mm [derived]
    rollCentreHeight: 0.0628,
    arb: 190_000,
    allowNoArb: true,
    camberComplianceDegPerKN: 0.035,
    hardpoints: [
      [0.44, 0.0804, 0.197],
      [0.44, -0.0062, -0.145],
      [0.487, -0.167, 0.215],
      [0.487, -0.1906, -0.155],
      // The prototype's own uprights: KPI 6.8°, caster 5.6°, 25 mm kingpin scrub and 34 mm trail at the ground
      [0.084, 0.146, -0.015],
      [0.05, -0.138, 0.013],
      [0.447, -0.1554, 0.16],
      [0.097, -0.112, 0.14],
    ],
  },
  rear: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    staticCamber: -2.2,
    camberGainKinematic: -25,
    springs: { wheel_rate: 140_000, helper_rate: 0, helper_range: 0 },
    heave: { rate: 210_000, gap: 0, packerGap: 0.012, packerRate: 700_000 },
    // 8 mm of packers on the rear dampers [bop]
    bumpStop: { range: 0.04, rate: 150_000, progression: 4_000_000, packerGap: 0.008 },
    droopTravel: 0.045,
    rollCentreHeight: 0.0594,
    arb: 34_000,
    allowNoArb: true,
    camberComplianceDegPerKN: 0.035,
    latToeComplianceDegPerKN: 0.02,
    longToeComplianceDegPerKN: 0.015,
    hardpoints: [
      [0.44, 0.0838, 0.251],
      [0.44, 0.1086, -0.123],
      [0.52, -0.1092, 0.16],
      [0.52, -0.1337, -0.221],
      [0.128, 0.148, 0.052],
      [0.11, -0.112, -0.055],
      [0.505, -0.1117, -0.25],
      [0.11, -0.1, -0.165],
    ],
  },
  dampers_controller: {
    front: {
      base: damper(7800, 3600, 8800, 3800),
      heave: damper(1800, 1200, 3000, 1800),
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.08,
    },
    rear: {
      base: damper(8600, 4000, 10_000, 4600),
      heave: damper(1800, 1200, 2600, 1600),
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.08,
    },
  },
};

/** Reference area of the aero coefficients (m²) [est] */
const REF_AREA = 1.92;
/** A table of CL·A or CD·A (m²) as coefficients on the reference area */
const perArea = (lut: LutPoints): LutPoints => lut.map(([x, v]) => [x, Number((v / REF_AREA).toFixed(4))]);

/**
 * Splitter and front floor, rear floor and diffuser, rear wing, with the body's drag as a constant. Nothing public gives
 * the car's map: the regulations homologate each car inside a window of downforce and drag measured in one wind tunnel
 * (Art. 3.9), across ride heights, and the figures for it are in an appendix that was not retrieved. The level is held
 * where it was [est]: CL·A ≈ 4.25 m² and CD·A ≈ 1.1 m² at 250 km/h on a 5.5° rear wing, near the window's ≈ 4 : 1
 * efficiency. The drag is held by the class's speed-trap figures (scripts/verify/verify-lc-lmdh.ts); the downforce was
 * raised from 3.96 m² after the corner speeds read off a race lap's onboard footage of one of the class's cars came out
 * about a tenth above what the car could hold between 110 and 145 km/h.
 *
 * How it moves with the platform is the 963 reference's [963], at about two fifths of its strength and with the stalls
 * a real floor has: the nose coming down loads the front (≈ 1.1 % of balance forward for 10 mm, where the reference
 * moves ≈ 2.6 %, the splitter and the floor's front gaining as they near the road), and the rake feeds the diffuser. So the balance comes forward on the
 * brakes and goes back as the car squats on the throttle, and it moves forward as the car settles with speed: 42.8 % at
 * 100 km/h, 44.7 % at 250 and 45.5 % at 300, always behind the 46.5 % of the weight on the front axle. (An earlier map
 * whose balance passed the weight near 300 km/h lost the rears in fast corners on a lift, a quick change of direction or
 * full throttle at 230 km/h.) The downforce grows by ≈ 7 % from 100 to 300 km/h:
 *  - the splitter and the floor's front (CL·A 1.69 m² at 30 mm) gain ≈ 0.5 % a mm as the nose comes down, to 17 mm,
 *    choking below 13 mm
 *  - the floor's rear and the diffuser (1.65 m²) read the mean ride height and the rake: a little more down nearer the
 *    road, more with the rake to ≈ 0.6°, stalling past it
 *  - the rear wing (0.95 m² at 5.5°) gains 0.065 m² of CL·A and 0.022 m² of CD·A a degree over its 1–9° range; it sits
 *    0.72 m behind the rear axle
 * The diffuser and the wing work in the body's wake once the car slides, so the balance creeps forward with yaw [963],
 * held under a quarter of a per cent at 8° (verify-car-physics-wave2: the low-drag trim snapped round past that).
 */
const AERO: AeroData = {
  front_lift: 0,
  rear_lift: 0,
  // The body's drag, held to the low-drag trim's speed trap: ≈ 330 km/h alone on the 507 kW at sea level (CD·A ≈ 0.98 m²
  // with the wing at 1°) [bop, derived]
  drag: 0.73,
  dragCentreY: 0.08,
  wings: [
    {
      name: 'FRONT_WING',
      area: REF_AREA,
      // The splitter and the floor's front, 0.38 m ahead of the front axle
      positionZ: 2.064,
      angleDeg: 0,
      heightRef: 'front',
      // Against the body's pitch from its static rake (deg, + nose down): the dive planes and flick, their change an
      // offset on the front floor's own 1.7 m². Below -3° it is the dive planes and flick coming off for the low-drag
      // package
      lutAOA_CL: perArea([
        [-9, 1.115],
        [-6, 1.295],
        [-3, 1.495],
        [-1, 1.63],
        [0, 1.69],
        [1, 1.74],
        [2, 1.78],
        [4, 1.82],
      ]),
      lutAOA_CD: perArea([
        [-9, 0.04],
        [-3, 0.045],
        [0, 0.05],
        [4, 0.06],
      ]),
      // In ground effect [963]: it gains as the nose comes down, ≈ 0.5 % a mm at its running height, to a peak at 17 mm,
      // and chokes below 13 mm
      lutGH_CL_mult: [
        [0, 0.62],
        [0.008, 0.9],
        [0.013, 1.06],
        [0.017, 1.07],
        [0.022, 1.045],
        [0.03, 1.0],
        [0.04, 0.95],
        [0.052, 0.895],
        [0.065, 0.84],
        [0.08, 0.785],
        [0.12, 0.68],
      ],
      lutGH_CD_mult: [
        [0, 1.05],
        [0.03, 1],
        [0.12, 0.97],
      ],
      lutYaw_CL_mult: [[0, 1], [5, 0.988], [10, 0.958], [20, 0.88], [30, 0.79]],
      dragY: -0.2,
    },
    {
      name: 'VENTURI_FLOOR',
      area: REF_AREA,
      // The floor's rear and the diffuser, 0.46 m ahead of the rear axle
      positionZ: -1.0,
      angleDeg: 0,
      heightRef: 'mean',
      // Against the rake (deg) [963]: the diffuser gains as the rear comes up, to ≈ 0.6°, and stalls past it; 0.13° at
      // 250 km/h, 0.26° at rest
      lutAOA_CL: perArea([
        [-1, 1.39],
        [-0.3, 1.57],
        [0.175, 1.645],
        [0.6, 1.685],
        [1, 1.675],
        [1.6, 1.59],
        [2.5, 1.39],
      ]),
      lutAOA_CD: perArea([
        [-1, 0.11],
        [0.2, 0.12],
        [2.5, 0.14],
      ]),
      // A little more down as the floor comes closer, until it chokes under ≈ 16 mm
      lutGH_CL_mult: [
        [0, 0.45],
        [0.01, 0.8],
        [0.016, 1.02],
        [0.022, 1.04],
        [0.03, 1.02],
        [0.0353, 1.0],
        [0.045, 0.985],
        [0.06, 0.96],
        [0.08, 0.92],
        [0.11, 0.86],
        [0.15, 0.78],
      ],
      lutGH_CD_mult: [
        [0, 1.04],
        [0.036, 1],
        [0.15, 0.95],
      ],
      // The diffuser works in the body's wake once the car slides [963]
      lutYaw_CL_mult: [[0, 1], [5, 0.988], [10, 0.957], [20, 0.87], [30, 0.76]],
      dragY: -0.22,
    },
    {
      name: 'REAR_WING',
      area: REF_AREA,
      // 0.72 m behind the rear axle
      positionZ: -2.187,
      // The middle of its 1–9° range
      angleDeg: 5.5,
      heightRef: 'rear',
      lutAOA_CL: perArea([
        [-6, 0.2],
        [0, 0.5925],
        [9, 1.1775],
        [12, 1.3],
        [15, 1.32],
      ]),
      lutAOA_CD: perArea([
        [-6, 0.03],
        [0, 0.079],
        [9, 0.277],
        [12, 0.36],
        [15, 0.47],
      ]),
      lutGH_CL_mult: [
        [0, 1],
        [0.3, 1],
      ],
      lutGH_CD_mult: [
        [0, 1],
        [0.3, 1],
      ],
      // Deeper in the body's wake than the floor once the car slides, so the balance creeps forward as it yaws [963]
      lutYaw_CL_mult: [[0, 1], [5, 0.987], [10, 0.952], [20, 0.84], [30, 0.7]],
      dragY: 0.5,
    },
  ],
  // Its underfloor loses more in another car's wake than a wing does [bop, est]
  wakeSensitivity: { damageDragMult: 0.1, frontLiftWakeMult: 1, diffuserDraftLiftMult: 1.28 },
  // A closed body: a tow takes ≈ 25 % off its drag a car length behind another prototype, ≈ 14 % 30 m back (aero-wake.ts
  // `TOW_DRAG_CUT`: a stock car's ≈ one third close up, a road car's 25 % at 5 m and 15 % at 31 m)
  towDragMult: 1.15,
  // Each brake duct and radiator step's drag and downforce [bop, est]
  cooling: {
    brakeDuctFrontCdAPerStep: 0.0048,
    brakeDuctFrontClAPerStep: -0.008,
    brakeDuctRearCdAPerStep: 0.0032,
    brakeDuctRearClAPerStep: -0.005,
    radiatorCdAPerStep: 0.0068,
    radiatorClAPerStep: -0.011,
  },
  // The skid block, 5 mm over its wear limit new [est]
  plankPhysics: { kLinearNm: 650_000, kExpNm: 420_000, betaPerM: 180, dampNsPerM: 16_000, frictionMu: 0.24, initialWearMarginMm: 5, wearMmPerMJ: 0.42 },
  front_target_height: FRONT_TARGET_HEIGHT,
  rear_target_height: REAR_TARGET_HEIGHT,
  // Floor plane level with the ride heights' mean [derived]
  floorOffsetY: -(CG_HEIGHT - 0.5 * (FRONT_TARGET_HEIGHT + REAR_TARGET_HEIGHT)),
  drsTransitionS: 0.25,
  drsCloseThrottle: 0.5,
  airDensity: 1.225,
  // Mandatory dorsal shark fin + tall rear endplates give strong rear-biased weathercock stability [est]
  sideForceSlopeArea: 3.4,
  sideForcePosZ: -0.68,
};

/** 29/71-18 front and 34/71-18 rear on 18 in rims (Art. 12.3.3, 12.5.2) [spec], at the size the body's own are */
const RIM_RADIUS = 0.2286;
const LMDH_FRONT: TyreGeometry = { width: LC_LMDH_HARDPOINTS.tyreWidthFront, radius: LC_LMDH_HARDPOINTS.wheelRadiusFront, rimRadius: RIM_RADIUS, verticalRateScale: 1 };
const LMDH_REAR: TyreGeometry = { width: LC_LMDH_HARDPOINTS.tyreWidthRear, radius: LC_LMDH_HARDPOINTS.wheelRadiusRear, rimRadius: RIM_RADIUS, verticalRateScale: 1 };

/** The tyres' reference load (N) [est] */
const FZ0 = 3500;
/**
 * Lateral grip over longitudinal [derived]: what this engine's brush tyre needs to give a slick's real cornering grip,
 * as the GT3's slick fitted to its logs needs 1.131. Originally derived at 1.12 when the contact-patch strip load model
 * lacked lateral-force load shift (leaving the loaded outside front tyre at −3° camber on an inner-biased patch with a
 * −1.8 % strip-load penalty); with V3 lateral contact-patch shift flattening the loaded patch (stripLoadGrip ≈ 1.00),
 * 1.10 (1.12 × 0.982) holds the same physical cornering grip (≈ 2.13 g at 115 km/h, ≈ 2.29 g at 142 km/h)
 */
const LATERAL_GRIP = 1.10;

/**
 * Peak grip against load (N → μ) [est]: μ0 · (Fz / Fz0)^(n − 1), held below a fifth of the reference load, with the
 * contact patch saturating a little more above 8 kN (a prototype's tyre under downforce and braking)
 */
function loadCurve(mu0: number, lsExp: number): LutPoints {
  const loads = [0, 700, 1500, 2500, 3500, 4500, 5500, 6500, 8000, 9500, 11_000, 13_000, 16_000];
  return loads.map((fz) => {
    const mu = mu0 * Math.max(0.2, fz / FZ0) ** (lsExp - 1);
    const saturation = fz > 8000 ? 1 - 0.02 * ((fz - 8000) / 4000) ** 1.3 : 1;
    return [fz, Number((mu * saturation).toFixed(4))];
  });
}

/**
 * Grip (% of new) against km slid at the reference load [bop, est]: little lost over the first 10 km, then down to
 * 80 % by 18.5 km; with the soft's tread life of 0.7 (medium 0.9, hard 1.12) ≈ 3.5 % a lap of Le Mans in the low-drag
 * trim
 */
const LMDH_WEAR_CURVE: [number, number][] = [
  [0, 100],
  [2.8, 99.6],
  [6.5, 98.6],
  [10.5, 96.8],
  [14, 94],
  [16.5, 89],
  [18.5, 80],
];

/**
 * A prototype's 18" rim and its tyre's air [est]: the carbon discs run hot, so the barrel is shielded and ducted more
 * than a GT3's, half the disc's heat reaching the rim through its air
 */
const LMDH_RIM_GAS = {
  rimHeatCapacityJK: 4400,
  rimBrakeOverlapAreaM2: 0.06,
  discToRimEmissivity: 0.5,
  discToRimConvectionWK: [1.4, 0.04] as const,
  rimToAmbientConvectionWK: [6.5, 0.52] as const,
  rimToGasConductanceWK: 16.5,
  carcassToGasConductanceWK: 22,
  gasHeatCapacityJK: 52,
  carcassVolumeStretchPerPsi: 0.0018,
};

/** Radial rate against pressure (psi gauge → N/m) [est]: `rate` at the 26 psi the tyre runs at, 9 kN/m a psi */
const pressureSpring = (rate: number): LutPoints => [18, 22, 26, 30, 34].map((p) => [p, rate + 9000 * (p - 26)]);

/**
 * The class's spec slick [est]: nothing of the supplier's data is public. A brush tyre of μ 1.68 front and 1.72 rear at
 * 3.5 kN along the car and 10 % more across it, peaking near 10 % of slip ratio; the thermal and pressure terms are the
 * simulator's closed-wheel slick estimates. The lateral grip was raised with the downforce (see the aero map's note):
 * braking read off the same footage, about 3.2 g from 280 km/h, already matched, so the longitudinal grip stayed.
 * `grip` scales a compound. Its character is the 963 reference's [963]: a gentle loss of grip with load (≈ 11–12 % less
 * μ per doubling across the car, 10 % along it, the wider rear a little less), slip peaks near 6° (6.1° front, the rear's a little wider at 6.3° with
 * its gentler falloff, so it lets go progressively: verify-car-physics-wave2), and a camber optimum near 3.4° front and
 * 2.7° rear of running camber, where the static camber and the squat at speed put it
 */
function lmdhCompound(
  tyre_compound: PhysicsTyreCompound,
  name: string,
  shortName: 'S' | 'M' | 'H',
  grip: number,
  thermalCurve: LutPoints,
  window: [number, number],
  /** Tread life (× the wear curve's distance) */
  wearLife: number
): TyresCompoundData {
  const front = Number((1.68 * grip).toFixed(4));
  const rear = Number((1.72 * grip).toFixed(4));
  const frontLat = Number((front * LATERAL_GRIP).toFixed(4));
  const rearLat = Number((rear * LATERAL_GRIP).toFixed(4));
  return {
    name,
    shortName,
    tyre_compound,
    wear: { curve: LMDH_WEAR_CURVE.map(([km, pct]) => [Number((km * wearLife).toFixed(2)), pct]), loadScaled: true, loadRefN: FZ0 },
    front: LMDH_FRONT,
    rear: LMDH_REAR,
    modelData: {
      Dy0: frontLat,
      Dx0: front,
      lsExpY: 0.82,
      lsExpX: 0.84,
      Fz0: FZ0,
      dyCurve: loadCurve(frontLat, 0.82),
      dxCurve: loadCurve(front, 0.84),
      curve: 'brush',
      friction_limit_angle: 6.1,
      peakSlipLoadGain: 0.05,
      peakSlipPressureGain: 0.05,
      combinedExponent: 2,
      longStiffnessMult: 1.1,
      speedSensitivity: 0.0005,
      // Unused by a brush tyre (the magic-formula family's stiffness law)
      pKy2: 4,
      slip_ratio_limit: 0.1,
      new_combined: false,
      fx_shift_SA: 0,
      fx_scale_SA: 0,
      fy_shift_SR: 0,
      fy_scale_SR: 0,
      use_slip_falloff: true,
      falloff_level: 0.86,
      falloff_slope: 4,
      relaxationLengthX: 0.1,
      relaxationLengthY: 0.1,
      rollingResistance: 0.01,
      rollingResistanceSpeedSq: 4e-7,
      verticalDamping: 520,
      brakeDxMod: 0,
    },
    thermalData: {
      thermalPerformanceCurve: thermalCurve,
      optimalTempC: window,
      surfaceHeatCapacity: 1800,
      coreHeatCapacity: 11_000,
      slipHeatShare: 0.35,
      // Raced without blankets: a carcass, tread bulk and liner, that warms itself on the out-lap under the
      // downforce's load [bop, est]
      hysteresis: 0.0077,
      surfaceToCore: 40,
      surfaceCooling: [5, 0.6],
      // Through the sidewalls; the rest of the carcass's heat leaves through the gas and the rim [est]
      coreCooling: [4, 0.1],
      thermalVerticalK: -0.001,
      thermalVerticalRefC: 90,
      // Graining below the window, blistering above it [est]
      tread: { grainGain: 0.55, grainGamma: 1, blisterGain: 0.6, blisterGamma: 1, wearOffWithSlip: true },
      pressureHeat: { slipGain: 0.48, crownGain: 0.65 },
      rimGas: LMDH_RIM_GAS,
    },
    pressureData: {
      optimalPsi: 26.5,
      // 135 kPa in the garage at 25 °C, the class's minimum [bop]
      setPsi: 19.58,
      pressureSpringCurve: pressureSpring(290_000),
      pressureRollingGain: 0.18,
      pressureGripSensitivity: 1,
      pressureGripLossPerPsi: 0.0025,
      // No tyre blankets (Art. 12) [bop]; in the window (80 °C) after a formation lap, or where the realism level warms
      // them anyway
      coldRefC: 25,
      blanketC: 80,
    },
    camberData: {
      camberGain: 0.14,
      contact_camber_c1: 1,
      contact_camber_c2: 40,
      // Lateral grip peaks at 3.4° of camber leaning into the force, 3.6 % over upright [963]; along the car it costs
      // 2 % there
      dcamber0: 1.2,
      dcamber1: -10,
      dcamber0_x: 0,
      dcamber1_x: -6,
    },
    // The 34 cm rear: its own grip at the same reference load, a little less load-sensitive, a wider slip peak and a
    // gentler post-peak falloff for progressive breakaway on low-downforce trims, and its camber optimum at 2.7° [963]
    rearOverride: {
      modelData: {
        Dy0: rearLat,
        Dx0: rear,
        Fz0: FZ0,
        lsExpY: 0.835,
        lsExpX: 0.855,
        dyCurve: loadCurve(rearLat, 0.835),
        dxCurve: loadCurve(rear, 0.855),
        friction_limit_angle: 6.3,
        longStiffnessMult: 1.19,
        falloff_level: 0.9,
        falloff_slope: 3,
      },
      camberData: { dcamber0: 1.5, dcamber1: -16 },
      pressureData: { pressureSpringCurve: pressureSpring(320_000), setPsi: 19.58 },
    },
  };
}

const TYRES = {
  PhysicsTyreCompound_Proto_Soft: lmdhCompound(
    'PhysicsTyreCompound_Proto_Soft',
    'Slick Soft',
    'S',
    1,
    [[0, 0.72], [20, 0.76], [45, 0.88], [60, 0.96], [70, 1], [90, 1], [105, 0.96], [125, 0.88], [150, 0.8], [300, 0.6]],
    [70, 90],
    0.7
  ),
  PhysicsTyreCompound_Proto_Medium: lmdhCompound(
    'PhysicsTyreCompound_Proto_Medium',
    'Slick Medium',
    'M',
    0.985,
    [[0, 0.7], [20, 0.74], [45, 0.85], [60, 0.93], [75, 0.98], [80, 1], [98, 1], [112, 0.96], [130, 0.88], [150, 0.8], [300, 0.6]],
    [80, 98],
    0.9
  ),
  PhysicsTyreCompound_Proto_Hard: lmdhCompound(
    'PhysicsTyreCompound_Proto_Hard',
    'Slick Hard',
    'H',
    0.97,
    [[0, 0.68], [20, 0.72], [45, 0.82], [60, 0.9], [75, 0.96], [88, 1], [105, 1], [120, 0.96], [140, 0.86], [160, 0.8], [300, 0.6]],
    [88, 105],
    1.12
  ),
} satisfies Partial<Record<PhysicsTyreCompound, TyresCompoundData>>;

/** The slicks plus rain tyres on the medium's carcass, as the simulator's other closed-wheel cars [est] */
const TYRES_WITH_RAIN = {
  ...TYRES,
  PhysicsTyreCompound_Proto_Intermediate: deriveRainCompound(
    TYRES.PhysicsTyreCompound_Proto_Medium,
    'intermediate',
    'PhysicsTyreCompound_Proto_Intermediate',
    'Intermediate'
  ),
  PhysicsTyreCompound_Proto_Wet: deriveRainCompound(TYRES.PhysicsTyreCompound_Proto_Medium, 'wet', 'PhysicsTyreCompound_Proto_Wet', 'Wet'),
} satisfies Partial<Record<PhysicsTyreCompound, TyresCompoundData>>;

const config = (set: GearSet, rearWingDeg: number, frontWingDeg = 0) =>
  ({
    screenName: 'LC-LMDH',
    chassis: {
      // With driver, no fuel
      totalMassKg: MASS,
      frontWeightFraction: FRONT_WEIGHT,
      wheelbase: WHEELBASE,
      trackWidthFront: LC_LMDH_HARDPOINTS.trackWidthFront,
      trackWidthRear: LC_LMDH_HARDPOINTS.trackWidthRear,
      // [est]
      cgHeight: CG_HEIGHT,
      // [963]: radii of gyration of 1.26 m in yaw and 1.22 m in pitch on the car's mass, the V8 and the transaxle
      // stretched out behind the cockpit; 0.58 m in roll, the tub, the engine and the driver low on the floor
      inertia: { pitch: 1690, roll: 380, yaw: 1800 },
      // A corner's wheel, tyre, brake, upright and half its links [963, derived]: the rim at least 8.75 / 9.25 kg (Art.
      // 12.5.3), a 29/71-18 slick ≈ 12.5 kg and a 34/71-18 ≈ 14 kg, a 381 mm carbon disc, its bell and a six-piston
      // caliper ≈ 7 kg, the upright, hub and bearing ≈ 6 kg, and at the rear half a driveshaft
      unsprungMassFront: 37.5,
      unsprungMassRear: 41,
      // The cell sits between the cockpit and the engine, its centre a little behind the CG [963]
      fuelTank: { y: -0.05, z: -0.12 },
      // The spinning parts [963, derived]: the tyre's 12.5 / 14 kg at a 0.3 m radius of gyration, the rim's barrel at
      // 0.21 m, the disc and its bell, the hub (and at the rear the driveshaft's half that turns with the wheel)
      wheelInertiaFront: 1.65,
      wheelInertiaRear: 1.82,
      // 18.5° at the road wheels, 388.5° (~390°) of rim lock to lock on a 10.5 : 1 prototype rack (194.25° each way,
      // keeping the butterfly steering wheel upright through hairpins)
      maxRoadWheelDeg: 18.5,
      // Carbon-tub prototype with all-spherical-joint tie-rods and hydraulic rack: slightly more compliance than F1's 0.05 [est]
      steerComplianceDegPerKN: 0.07,
      ffbMechanicalTrailM: 0.02,
      // Power steering, engine-driven: the same assist at any speed [est]
      powerSteering: { steeringRatio: 10.5, deadbandNm: 2, rampNm: 15, maxRatio: 1.2 },
      // Engine-driven hydraulic boost (1.2×) holds the driver's share around 200–257 Nm in fast corners (p98 0.33–0.39 on
      // 600 Nm); scaling full force to 350 Nm puts peak and p98 use in the LC25 / AMG GT3 band without clipping [est]
      ffbReferenceNm: 350,
      // The body's plan at barrier height, measured from lc-lmdh.glb (`scripts/cars/measure-car-plans.ts`)
      bodyPlan: [[0.00, 2.69], [0.55, 2.61], [0.92, 2.45], [1.00, 2.00], [1.00, 0.72], [0.96, -2.40], [0.00, -2.41]],
      // Torsional stiffness between the axle structures: a carbon tub with the V8 as a stressed member [est]
      chassisTorsion: { torsionalStiffnessNmPerDeg: 46_000, torsionalDampingNmsPerDeg: 340, frontRollInertiaShare: 0.45 },
    },
    engine: ENGINE,
    ers: ERS,
    performanceModes: PERFORMANCE_MODES,
    gearbox: gearbox(set),
    gearSets: [LMDH_GEAR_SETS.short, LMDH_GEAR_SETS.long],
    // The motor's deployment (0–50 kW in 10 kW steps, 40 by default) and the braking regeneration (up to 200 kW, 170 by
    // default) on their own dials, deploying at any speed: the LMDh regulations set no speed for it (Art. 5.3.10–11),
    // and the balance of performance's front-axle deployment speed is the LMH cars' (120 km/h once, 190 km/h in 2025);
    // it shows "-" for every LMDh [spec]
    hybridDials: {
      deployStepsKw: [0, 10, 20, 30, 40, 50],
      defaultDeployIndex: 4,
      regenStepsKw: [0, 20, 40, 60, 80, 100, 120, 140, 160, 170, 180, 190, 200],
      defaultRegenIndex: 9,
      minDeploySpeedKmh: 0,
    },
    // [est]: the launch slips the clutch at 4500 rpm
    clutch: { maxTorqueNm: 1300, biteRpm: 1800, lockRpm: 1900, launchRpm: 4500, antiStall: true },
    // The spec mechanical plate differential (Art. 9.9) [spec]: six friction faces of μ 0.075, set as the 963 reference
    // sets it [963]: a 56° drive ramp (~30 % drive lock) so the inside rear can turn on the power, a 34.7° coast ramp
    // (~65 % coast lock) holding the rear on the brakes and a lift, and 90 Nm of preload
    differential: {
      type: 'LSD_Ramp',
      settings: { power: 0.075, coast: 0.075, preload: 90, friction_faces: 6, power_ramp_deg: 56, coast_ramp_deg: 34.7 },
      // Steel halfshafts from the transaxle, with their joints [est]
      halfshaft: { stiffnessNmPerRad: 13_500, dampingNmsPerRad: 34 },
    },
    // Carbon discs of up to 381 mm (Art. 11.3.2) [spec], with their weak cold bite: 35 °C out of the garage, 290 °C after
    // a formation lap [est]. 6400 Nm an axle pair at full pedal, 58 % front in 0.2 % clicks [963], the brake-by-wire
    // moving it forward from 40 % of the pedal's travel, 1.8 % by full pedal [963], so a stamp has the ≈ 60 % that keeps
    // the fronts' 3830 Nm (the high-speed stop) and the rears' lock ≈ 20 points of pedal after the fronts'
    // (`scripts/verify/verify-lc-lmdh.ts`), while a trail of the brake into the corner keeps the rears working. (The bias of an
    // earlier brief, 56.4 % of 6800 Nm on a car with 48.5 % of its weight on the front, locked the rears at 70 % pedal at
    // 80 km/h and a stamp spun the car.) The rear ducts get 55 % of the front's air.
    // The rear circuit is brake-by-wire (Art. 5.3.9, 11.7) [spec]: the rear calipers give way to the motor's
    // regeneration and the engine's overrun, so the axle brakes what the pedal asks
    brakes: {
      maxTorqueNm: 6400,
      front_bias: 0.58,
      ebbStep: 0.002,
      brakeByWire: true,
      discMaterial: 'endurance-carbon',
      discStartTempC: 290,
      garageDiscTempC: 35,
      rearDuctShare: 0.55,
      migration: { amount: 0.018, rampStart: 0.4 },
    },
    suspensions: SUSPENSIONS,
    aero: {
      ...AERO,
      wings: AERO.wings.map((w) =>
        w.name === 'REAR_WING' ? { ...w, angleDeg: rearWingDeg } : w.name === 'FRONT_WING' ? { ...w, angleDeg: frontWingDeg } : w
      ),
    },
    tyreCompounds: TYRES_WITH_RAIN,
    compoundSlots: {
      soft: 'PhysicsTyreCompound_Proto_Soft',
      medium: 'PhysicsTyreCompound_Proto_Medium',
      hard: 'PhysicsTyreCompound_Proto_Hard',
      intermediate: 'PhysicsTyreCompound_Proto_Intermediate',
      wet: 'PhysicsTyreCompound_Proto_Wet',
    },
  }) satisfies CarPhysicsConfig;

/** The car as the game drives it: the short gear set, the rear wing in the middle of its range */
export const LC_LMDH_CONFIG = config(LMDH_GEAR_SETS.short, 5.5);

/**
 * The same car in its low-drag trim: the long gear set, the rear wing at its 1° minimum and the front trimmed 4.9° off,
 * as the garage's gear set and low-drag package make it: `scripts/verify/verify-lc-lmdh.ts` checks its top speed
 */
export const LC_LMDH_LONG_CONFIG = config(LMDH_GEAR_SETS.long, 1, -4.9);

/** What the regulations and the bulletin fix, for the checks: Nmax, the 500 kW line and the car's scale on it */
export const LC_LMDH_POWER = { nMax: N_MAX, curve500Kw: POWER_CURVE_500, scaleVsKmh: POWER_SCALE_VS_KMH };

/**
 * Traction control (Art. 9.3) [spec]: allowed wheelspin for each of the twelve switch positions, 8 % by default,
 * working from 40 km/h [est]. It allows less wheelspin as the rears slide sideways: from 45 % of their peak slip angle
 * the target falls by twice the excess, down to a quarter of the switch's figure [est], so the 507 kW out of a 130 or
 * 180 km/h corner does not take the rears past their grip. Starting at 65 % and stopping at half the figure, it let
 * them go. The car has no ABS (Art. 11.5.1) [spec]: the ABS table is the simulator's own, for the driver-assist
 * presets that add one
 */
export const LC_LMDH_ELECTRONICS = {
  absLevels: [0.06, 0.07, 0.08, 0.09, 0.1, 0.11, 0.12, 0.13, 0.14, 0.15, 0.16, 0.17],
  absDefault: 0.09,
  absRateHz: 240,
  // The driver's levels on the one TC scale every car shares (tc-levels.ts), on the soft tyre's 10.2 % peak drive
  // slip. TC 1: the switch's loosest position, 12 % (1.17 × the peak), is tighter than the scale's TC 2, so TC 1 holds
  // at 1.4 ×. The switch positions below are the autopilot's, which the AI races on as before
  tc1PeakShare: tcOneShare(0.12, 0.1023),
  tcLevels: tcLevelsForPeak(0.1023, tcOneShare(0.12, 0.1023)),
  autopilotTcLevels: [0.05, 0.055, 0.06, 0.065, 0.07, 0.075, 0.08, 0.085, 0.09, 0.1, 0.11, 0.12],
  tcDefault: 0.08,
  tcRateHz: 250,
  tcMinSpeedKmh: 40,
  tcLateralTightening: { gain: 0.055, exponent: 1.3, floor: 0.25 },
  tcDryRearSlide: { gain: 2, from: 0.45 },
  // It reads the steering too [963]: the wheelspin it allows falls to half by 160° of rim (of the rack's 194° each
  // way), so a hairpin's exit on full lock gets less than a straight
  tcSteerTightening: { fullAtRimDeg: 160, floor: 0.5 },
};
