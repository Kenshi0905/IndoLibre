/**
 * LC-GT3 vehicle data for `VehiclePhysics` (same data model as the f12026-car, see `F12026CarConfig`).
 *
 * LibreCorsa's own GT3 car: an original design, not modelled on any real car. Front-mid-engined (the V8 sits behind
 * the front axle line), rear-wheel drive through a rear transaxle, built to the FIA GT3 rules (Appendix J, Art. 257A
 * and the GT3 homologation regulations) and trimmed to the same endurance balance of performance as the other GT3s:
 *  - [reg]      what the GT3 rules fix or bound (see docs/cars/lc-gt3.md)
 *  - [bop]      the balance-of-performance target it shares with the Mercedes-AMG GT3 and BMW M6 GT3
 *  - [design]   a choice of this car's design
 *  - [platform] the GT3 platform calibration it shares with `AmgGt3Config` (tyres, dampers, kinematics, aero maps,
 *               electronics): those were fitted to reference GT3 telemetry and describe the class, not that car's
 *               shape, so the LC-GT3 starts from them and moves only what its own design changes
 *  - [derived]  computed from other values in this file
 *  - [ref]      the range the front-engined GT3s of the class span (docs/cars/lc-gt3.md, "Class reference")
 *
 * Its own design: a 5.4 L naturally aspirated flat-plane V8 that revs to 8000 rpm (more top end and less low-down
 * torque than the AMG's 6.2 L cross-plane), a 2.70 m wheelbase, a little more weight on the rear axle (47.5 %
 * front), a lighter crank, and gearing to suit the higher limiter.
 */
import type { LutPoints } from '../lut';
import type { CarPhysicsConfig } from '../f12026-car/F12026CarConfig';
import { AMG_GT3_CONFIG, AMG_GT3_ELECTRONICS } from './AmgGt3Config';

const BASE = AMG_GT3_CONFIG;
const DRIVELINE_EFFICIENCY = BASE.gearbox.efficiency;

/**
 * Wheel torque curve (rpm → Nm at the wheels) [design]: the flat-plane V8 builds its torque later and holds it higher
 * than a cross-plane, peaking at 6500 rpm and still pulling at the 8000 rpm limiter
 */
const WHEEL_TORQUE: [number, number][] = [
  [0, 90],
  [500, 220],
  [1000, 250],
  [1500, 290],
  [2000, 320],
  [2500, 370],
  [3000, 410],
  [3500, 440],
  [4000, 465],
  [4500, 485],
  [5000, 500],
  [5500, 512],
  [6000, 522],
  [6500, 528],
  [7000, 520],
  [7500, 500],
  [8000, 470],
  [8500, 420],
  [9000, 300],
  [9500, 120],
  [10000, 0],
];

/** The air restrictors of the balance of performance [bop]: the curve × 0.97, ≈ 408 kW (547 hp) at the crank */
const TORQUE_SCALE = 0.97;

/**
 * The regulated power at the driveshafts (rpm → kW after the gearbox's losses) [bop]: the same 354 kW (475 hp) as
 * the other GT3s, held from 6400 to 7900 rpm and easing off into the limiter
 */
const SHAFT_POWER_CAP: LutPoints = [
  [0, 354.5],
  [6400, 354.5],
  [7900, 354],
  [8000, 349],
  [8150, 330],
];

/** Crank power (kW) at the curve's points [derived] */
const POWER_CURVE: LutPoints = WHEEL_TORQUE.map(([rpm, nm]) => [
  rpm,
  (((nm * TORQUE_SCALE) / DRIVELINE_EFFICIENCY) * rpm * Math.PI) / 30 / 1000,
]);

const ENGINE = {
  ...BASE.engine,
  powerCurve: POWER_CURVE,
  outputPowerCap: { curve: SHAFT_POWER_CAP },
  // Linear overrun torque, 95 Nm at 8000 rpm: the smaller engine pumps a little less [design]
  coastCurve: [
    [0, 0],
    [8000, 95],
    [10000, 118.75],
  ] as LutPoints,
  idleRpm: 1900,
  // A flat-plane crank and a lighter flywheel: engine 0.118 + gearbox 0.017 [design]
  inertia: 0.135,
};

/**
 * Six-speed sequential on the rear transaxle [reg: GT3 cars run at most six forward gears]. Spaced as the AMG's are, on
 * finals that put the same road speed at the 8000 rpm limiter as the AMG's 7450 [bop, derived]: ≈ 311 km/h in the
 * low-drag set's 6th
 */
const SPRINT_GEARS = { label: 'Sprint', ratios: [2.49, 1.94, 1.515, 1.238, 1.08, 0.955], reverse: 3.818, finalDrive: 3.7 };
const LOW_DRAG_GEARS = { label: 'Low drag', ratios: [2.49, 1.94, 1.515, 1.238, 1.06, 0.927], reverse: 3.818, finalDrive: 3.5 };
const GEARBOX = {
  ...BASE.gearbox,
  ratios: [...SPRINT_GEARS.ratios],
  reverse: SPRINT_GEARS.reverse,
  finalDrive: SPRINT_GEARS.finalDrive,
  gears: {
    redline_rpm: 8000,
    upshift_rpm: 7800,
    downshift_rpm: 4300,
    // Into a braking zone the auto box clicks down while the lower gear lands under 6800 rpm, in the power band [design]
    brake_downshift_rpm: 6800,
  },
};

/** CG height at static ride height (m) [design]: the dry-sump V8 set low and behind the front axle */
const CG_HEIGHT = 0.365;
const WHEELBASE = 2.7;
const FRONT_WEIGHT = 0.475;

/** Where an aero element of the AMG's sits, moved with this car's axles (front axle ahead of the CG, rear behind) */
const frontAxleZ = (wheelbase: number, front: number) => (1 - front) * wheelbase;
const AXLE_SHIFT_FRONT = frontAxleZ(WHEELBASE, FRONT_WEIGHT) - frontAxleZ(BASE.chassis.wheelbase, BASE.chassis.frontWeightFraction);
const AXLE_SHIFT_REAR =
  -FRONT_WEIGHT * WHEELBASE - -BASE.chassis.frontWeightFraction * BASE.chassis.wheelbase;

const AERO = {
  ...BASE.aero,
  wings: BASE.aero.wings.map((wing) => ({
    ...wing,
    positionZ:
      wing.positionZ +
      (wing.heightRef === 'front' ? AXLE_SHIFT_FRONT : wing.heightRef === 'rear' ? AXLE_SHIFT_REAR - 0.03 : 0),
  })),
  floorOffsetY: -(CG_HEIGHT - 0.5 * (BASE.aero.front_target_height + BASE.aero.rear_target_height)),
};

const SUSPENSIONS = {
  ...BASE.suspensions,
  // A touch less front roll stiffness for the lighter nose, a touch more at the rear [design]
  front: { ...BASE.suspensions.front, arb: 71_000 },
  rear: { ...BASE.suspensions.rear, arb: 37_500 },
};

/** With the driver, no fuel: the endurance balance-of-performance weight the other GT3s run [bop] */
const MASS = 1365;

export const LC_GT3_CONFIG = {
  ...BASE,
  screenName: 'LC-GT3',
  chassis: {
    ...BASE.chassis,
    totalMassKg: MASS,
    frontWeightFraction: FRONT_WEIGHT,
    wheelbase: WHEELBASE,
    // The tyres' outer faces 1.0075 m a side on both axles (315 front, 325 rear), inside the body's 1.024 m half-width,
    // so the arches cover the wheels from above [reg: Art. 1102.1]; the front-engined GT3s of the class run 1.62–1.75 m
    // front and 1.64–1.72 m rear [ref]. Narrower than the AMG's 1.75/1.72 by 5 and 3 cm, which costs < 0.5 % of steady
    // lateral g and leaves the understeer gradient as it was, so the anti-roll bars are unchanged
    trackWidthFront: 1.7,
    trackWidthRear: 1.69,
    cgHeight: CG_HEIGHT,
    // The AMG's box scaled to the longer wheelbase [derived]
    inertia: { pitch: 1915, roll: 500, yaw: 2265 },
    // The body's plan at barrier height, measured from the model (as `scripts/cars/measure-car-plans.ts` does): 4.24 m
    // from the nose to the diffuser's end, 2.03 m over the front wings' trailing edges [measured]
    bodyPlan: [
      [0.0, 2.17],
      [0.43, 2.15],
      [0.85, 2.08],
      [0.98, 1.92],
      [1.02, 0.88],
      [0.99, -1.64],
      [0.9, -1.88],
      [0.66, -2.07],
      [0.0, -2.07],
    ],
  },
  engine: ENGINE,
  gearbox: GEARBOX,
  gearSets: [SPRINT_GEARS, LOW_DRAG_GEARS],
  clutch: { ...BASE.clutch, biteRpm: 2100, lockRpm: 3000 },
  // A little more preload, a little freer on the coast than the AMG's [design]
  differential: {
    ...BASE.differential,
    settings: { ...BASE.differential.settings, power: 0.32, coast: 0.55, preload: 70 },
  },
  brakes: { ...BASE.brakes, front_bias: 0.635 },
  suspensions: SUSPENSIONS,
  aero: AERO,
} satisfies CarPhysicsConfig;

/** The GT3 electronics: twelve ABS maps and three traction dials [reg: ESC forbidden, TC on engine output only] */
export const LC_GT3_ELECTRONICS = AMG_GT3_ELECTRONICS;
