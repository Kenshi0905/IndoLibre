/**
 * The Grand Prix LC26 for `VehiclePhysics` (same data model as the f12026-car, see `F12026CarConfig`): the car of
 * `lc26-data.ts`, which `F1Physics2026` drives today, laid out for the rigid-body engine. Every number here is read
 * from that file's constants or computed from them, so the two engines run the same car and
 * `scripts/physics/compare-lc26-engines.ts` puts them side by side.
 *
 *  - [data]     a constant of `lc26-data.ts` (its own tags say where each comes from)
 *  - [derived]  computed from those
 *  - [est]      what this engine needs and that file does not have (as the f12026-car's unless noted)
 *
 * `buildLc26Config` takes overrides of that data and applies them before anything is derived from it (roll centres
 * from the tyre radius, the ground-height tables from the ride heights, the tyre's spring from its rate), so a car
 * tuned away from the data (`Lc26Tune.ts`) stays consistent with itself. Without overrides it is the data's car.
 */
import { Lut, type LutPoints } from '../lut';
import { LC26_CG_HEIGHT_M } from '../lc26-aero';
import {
  computeRollCentreHeight,
  LC26_BRAKES,
  LC26_CHASSIS,
  LC26_DRIVETRAIN,
  LC26_ENGINE,
  LC26_ERS,
  LC26_TYRES,
  LC26_WINGS,
  type Lc26AxleSuspension,
  type Lc26TyreSpec,
  type Lc26WingSpec,
} from '../lc26-data';
import { F1_2026_ERS } from './ers-2026';
import {
  deriveRainCompound,
  f1SlickWear,
  slickWindowCurve,
  type AeroData,
  type BrakesData,
  type CarPhysicsConfig,
  type DamperSettingsUnits,
  type EngineData,
  type ERSData,
  type PerformanceModeData,
  type PerformanceModeName,
  type PhysicsTyreCompound,
  type PlankOutlineData,
  type SuspensionsData,
  type TurboData,
  type TyresCompoundData,
  type WingData,
} from './F12026CarConfig';

const at = (points: LutPoints, x: number) => new Lut(points).evaluate(x);

/** Values to use in place of the data's. Everything derived from them follows */
export interface Lc26Overrides {
  front?: Partial<Lc26AxleSuspension>;
  rear?: Partial<Lc26AxleSuspension>;
  /** A compound's tyre on an axle, from the data's */
  tyre?: (spec: Lc26TyreSpec, axle: 'front' | 'rear') => Lc26TyreSpec;
  /** The combustion engine's power against the data's curve */
  icePowerScale?: number;
  /** Crank and flywheel inertia (kg·m²) */
  engineInertia?: number;
  /** Overrun torque against the data's */
  coastScale?: number;
  brakeTorqueNm?: number;
  /** The discs and pads: their grip against temperature, the temperature they start at, the rear ducts' airflow */
  brakes?: Pick<BrakesData, 'padMuCurve' | 'discStartTempC' | 'rearDuctShare'>;
  /** Differential lock under power, as a share of the input torque */
  diffPowerLock?: number;
  /** A managed up-shift: the drive is cut for this long (s) and the engine meets the new gear at the wheels' speed */
  upshiftCutS?: number;
  /** The combustion torque's lag behind the pedal, rising and falling (s) */
  torqueResponseS?: { rise: number; fall: number };
  /** Energy recovery values in place of the data's */
  ers?: Partial<ERSData>;
  /** Where the fuel sits, from the centre of gravity of the car without fuel (m: y up, z forward); absent: at it */
  fuelTank?: { y: number; z: number };
  /**
   * Inflation pressure in the tyres' heat, every compound alike (`TyresThermalPatchData.pressureHeat` and
   * `TyresPressureData.pressureRollingGain`); absent: pressure does not move the heat
   */
  tyreHeat?: Lc26TyreHeat;
  /**
   * Every aero element's drag at the element's own height, so the drag's line of action moves with the flaps, the ride
   * heights and the yaw; absent: all of it at the one height the elements give at rest with the flaps shut
   */
  dragAtElements?: boolean;
  /**
   * The floor's ground effect in place of the data's: the floor element's lift against the mean of the axles' heights
   * (m) as the data's table is, and against the body's rake (degrees, the rear up) as a multiplier of its lift at the
   * data's set angle; absent: the data's table, and no rake in it
   */
  floor?: Lc26FloorGroundEffect;
  /**
   * The plank pressed into the road at its own ends, where the 2026 rules put them (XF = 430 and XR = −350, the ends of
   * `plankOutline`), not at the axles: on a raked car the axle line's floor sits below the plank's leading edge and
   * above its trailing one. Absent: at the axles
   */
  plankAtRulesSpan?: boolean;
  /**
   * The aero elements' lift square to the air's flow past the car (`AeroData.liftNormalToAir`), not along the body's up
   * axis; absent: along it
   */
  liftNormalToAir?: boolean;
  /**
   * Drag gains in place of the data's (`Lc26WingSpec.cdGain`), by the data's element name: the bodywork's, or the rear
   * wing flap's, which it sheds in the straight-line mode. Lift is untouched
   */
  elementCdGain?: Partial<Record<'BODY' | 'DRS', number>>;
}

export interface Lc26FloorGroundEffect {
  heightCl: LutPoints;
  rakeCl: LutPoints;
}

export interface Lc26TyreHeat {
  pressureHeat: NonNullable<TyresCompoundData['thermalData']['pressureHeat']>;
  pressureRollingGain: number;
}

// ---------------------------------------------------------------------------
// Power unit
// ---------------------------------------------------------------------------

/**
 * The boost on the curve [data boostCurve: 0 below 4000 rpm, 2.2 bar from 7000 to 10 500, easing to 1.5 at 13 000] as
 * this engine's turbo: full boost 2.2 reached at 7000 rpm. Its lag is the data's (0.32 s up at 10 000 rpm, 0.18 s
 * down); the power curve below carries the boost curve's own shape
 */
const TURBO: TurboData = {
  maxBoost: 2.2,
  referenceRpm: 7000,
  gamma: 2,
  spoolUpS: LC26_ENGINE.turboSpoolTauS,
  spoolRefRpm: 10_000,
  spoolDownS: LC26_ENGINE.turboDecayTauS,
  displayMaxBoostBar: 2.2,
};

/** Crank power with the boost made (kW): the torque curve × (1 + boost) [derived] */
const POWER_CURVE: LutPoints = LC26_ENGINE.torqueCurve
  .filter(([rpm]) => rpm > 0 && rpm <= LC26_ENGINE.maxRpm)
  .map(([rpm, nm]) => [rpm, (nm * (1 + at(LC26_ENGINE.boostCurve, rpm)) * rpm * Math.PI) / 30 / 1000]);

const ENGINE: EngineData = {
  powerCurve: POWER_CURVE,
  // Overrun torque as a positive magnitude [data coastCurve]
  coastCurve: LC26_ENGINE.coastCurve.map(([rpm, nm]) => [rpm, -nm]),
  throttleResponseCurve: [
    [0, 0],
    [1, 1],
  ],
  torqueResponseS: { rise: 0.03, fall: 0.02 },
  wetPedalMap: true,
  turbo: TURBO,
  idleRpm: LC26_ENGINE.idleRpm,
  // Crank and flywheel + the gearbox's input side [data]
  inertia: LC26_ENGINE.inertia + LC26_DRIVETRAIN.gearboxInertia,
  limiterCutS: 0.02,
};

/** MGU-K harvest torque at the crank: the deploy torque's ceiling up to the power limit's knee, then the power hyperbola */
function harvestTorque(maxW: number, maxNm: number): LutPoints {
  const kneeRpm = (maxW / maxNm) * (30 / Math.PI);
  const pts: [number, number][] = [
    [0, maxNm],
    [kneeRpm, maxNm],
  ];
  for (let rpm = 6000; rpm <= 16_000; rpm += 1000) if (rpm > kneeRpm) pts.push([rpm, maxW / ((rpm * Math.PI) / 30)]);
  return pts;
}

/**
 * The 2026 F1 rules' energy (`ers-2026.ts`, FIA 2026 Section C5.2): the ERS-K's power against road speed in place of a
 * fixed deploy limit, 500 Nm at the crank, 350 kW of DC power either way, a 4 MJ window, 8.5 MJ recharged a lap and no
 * limit on what is deployed in one, and the FIA's fixed 0.97 between the DC bus and the shaft [regulation]
 */
const ERS: ERSData = {
  regulations: 'f1-2026',
  // The data's torque curve under the rules' 500 Nm (C5.2.11); the data peaks at 654 [mod, regulation]
  torqueLut: LC26_ERS.kineticTorque.map(([rpm, nm]) => [rpm, Math.min(nm, F1_2026_ERS.maxTorqueNm)] as [number, number]),
  // Harvest on the same 500 Nm, up to 350 kW of DC power into the store (C5.2.7, C5.2.21) [regulation]
  coastLut: harvestTorque(F1_2026_ERS.maxDcW / F1_2026_ERS.mechPerDc, F1_2026_ERS.maxTorqueNm),
  // The motor's peak at the shaft, for the gauges (the deployment itself runs from the speed curve)
  ERS_MAX_DEPLOY: F1_2026_ERS.maxDcW * F1_2026_ERS.mechPerDc,
  maxHarvestW: F1_2026_ERS.maxDcW / F1_2026_ERS.mechPerDc,
  ERS_MAX_CHARGE: F1_2026_ERS.storeJ,
  // Not read under the 2026 rules, which limit no energy deployed in a lap
  deployPerLapJ: Number.POSITIVE_INFINITY,
  harvestPerLapJ: F1_2026_ERS.rechargePerLapJ,
  deployEfficiency: F1_2026_ERS.mechPerDc,
  harvestEfficiency: F1_2026_ERS.mechPerDc,
  liftThrottle: 0.15,
  topGearLiftHarvestW: 90_000,
  deployVsGear: LC26_ERS.deployVsGear,
};

/**
 * A delivery map's low-speed part, where the rear tyres and not the motor set the drive: the mode's own speed curve
 * up to where it reaches full delivery, full from there [data modes.*.speed]. The rules' speed curve takes over above
 * (`ers-2026.ts`), and the mode's energy management decides how far up each straight it deploys
 */
function lowSpeedDelivery(speed: LutPoints): LutPoints {
  const out: [number, number][] = [];
  for (const [kmh, f] of speed) {
    out.push([kmh, Math.min(1, f)]);
    if (f >= 1) break;
  }
  return out;
}

const mode = (
  performance_mode_name: PerformanceModeName,
  deploy: LutPoints,
  socFloor: number,
  rest: Partial<PerformanceModeData> = {}
): PerformanceModeData => ({
  performance_mode_name,
  deployFraction: 1,
  deployVsSpeed: deploy,
  socFloor,
  brakeHarvestScale: 1,
  liftHarvestScale: 1,
  topGearClipHarvestW: 0,
  partThrottleHarvestW: 0,
  coastTorqueScale: 1,
  ebbOffset: 0,
  ...rest,
});

const M = LC26_ERS.modes;
/**
 * The modes' energy management (`ers-2026.ts`), against the charge left (0..1 of the 4 MJ): the lap time a joule must
 * buy where the car is for the control unit to deploy it, and under which it harvests flat out (superclipping) once
 * the cut is done. A team's own and not public [est: shaped on the 2026 cars' speed traces, full power off the
 * corners and the speed flattening and falling flat out at the end of the long straights; tuned: over laps of Qiddiya,
 * Spielberg, Monaco, Rwanda and the Sachsenring, quicker than without any management, the charge cycling and never
 * empty under power, a few seconds' superclipping a lap as the FIA aimed for from Miami]. `socFloor` is not read under
 * the 2026 rules
 */
const PERFORMANCE_MODES: Record<PerformanceModeName, PerformanceModeData> = {
  // Attack: the whole of the rules' curve until the store is empty, no superclipping (the override and the Boost)
  PSH: mode('PSH', lowSpeedDelivery(M.PSH.speed), 0),
  // Race: the charge spent on the lap and won back on it
  RAC: mode('RAC', lowSpeedDelivery(M.RAC.speed), 0, {
    liftHarvestScale: M.RAC.coastHarvest,
    energyManagement: {
      deployAboveSPerMJ: [[0, 3.6], [0.18, 1.55], [0.38, 0.92], [0.65, 0.48], [0.88, 0.14], [1, 0]],
      superclipBelowSPerMJ: [[0, 0.28], [0.3, 0.18], [0.6, 0.08], [0.78, 0]],
    },
  }),
  // Balanced: more charge held back for the next straight
  BAL: mode('BAL', lowSpeedDelivery(M.BAL.speed), 0, {
    liftHarvestScale: M.BAL.coastHarvest,
    energyManagement: {
      deployAboveSPerMJ: [[0, 4.4], [0.22, 1.95], [0.45, 1.15], [0.72, 0.6], [0.92, 0.18], [1, 0]],
      superclipBelowSPerMJ: [[0, 0.38], [0.35, 0.25], [0.65, 0.11], [0.85, 0]],
    },
  }),
  // Low speed: deploys off the slow corners only, and coasts further on a lift [est: the data has no such mode]
  LIC: mode('LIC', lowSpeedDelivery(M.RAC.speed), 0, {
    coastTorqueScale: 0.35,
    energyManagement: {
      deployAboveSPerMJ: [[0, 5.5], [0.5, 2.8], [1, 1.8]],
      superclipBelowSPerMJ: [[0, 0.45], [0.6, 0.22], [1, 0]],
    },
  }),
  // Charge: no deployment; harvests at part throttle, and flat out from 210 km/h up to the recharge limit
  // [data: its throttle curve is negative throughout]
  CHR: mode('CHR', lowSpeedDelivery(M.CHR.speed), 0, {
    deployFraction: 0,
    partThrottleHarvestW: 80_000,
    coastTorqueScale: 1.15,
    energyManagement: { deployAboveSPerMJ: [[0, 1e9], [1, 1e9]], superclipBelowSPerMJ: [[0, 1e9], [1, 1e9]] },
  }),
};

// ---------------------------------------------------------------------------
// Suspension
// ---------------------------------------------------------------------------

const damper = (slow_bump: number, fast_bump: number, slow_rebound: number, fast_rebound: number): DamperSettingsUnits => ({
  slow_bump,
  fast_bump,
  slow_rebound,
  fast_rebound,
});
const NO_DAMPER = damper(0, 0, 0, 0);

/**
 * An axle of the data on this engine: its wheel rate, bump rubber, droop, heave element and bar as they are; the six
 * wishbone points [data] plus a tie rod (front) or toe link (rear) that this engine's solver needs and the data does
 * not have, laid beside the upper wishbone so it adds next to no bump steer [est]
 */
function axle(a: Lc26AxleSuspension, tyreRadius: number, link: [[number, number, number], [number, number, number]], isRear = false): SuspensionsData['front'] {
  return {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'push_rod',
    staticCamber: a.staticCamberDeg,
    camberGainKinematic: a.camberGainDegPerM,
    springs: { wheel_rate: a.springRate, helper_rate: 0, helper_range: 0 },
    heave: { rate: a.heaveRate, gap: 0, packerGap: a.heavePackerTravel, packerRate: a.heavePackerRate, progressiveRate: a.heaveProgressiveRate },
    bumpStop: { range: a.bumpStopTravel, rate: a.bumpStopRate, progression: 0 },
    droopTravel: a.droopTravel,
    rollCentreHeight: Number(computeRollCentreHeight(a, tyreRadius).toFixed(4)),
    arb: a.arbRate,
    camberComplianceDegPerKN: 0.025,
    ...(isRear ? { latToeComplianceDegPerKN: 0.015, longToeComplianceDegPerKN: 0.01 } : {}),
    hardpoints: [...a.hardpoints.map((p) => [p[0], p[1], p[2]] as [number, number, number]), ...link],
  };
}

function suspensionData(F: Lc26AxleSuspension, R: Lc26AxleSuspension, frontRadius: number, rearRadius: number): SuspensionsData {
  return {
    front: axle(F, frontRadius, [
      [F.hardpoints[0][0], F.hardpoints[0][1], 0.08],
      [F.hardpoints[4][0], F.hardpoints[4][1], 0.08],
    ], false),
    rear: axle(R, rearRadius, [
      [R.hardpoints[1][0], R.hardpoints[1][1], -0.06],
      [R.hardpoints[4][0], R.hardpoints[4][1], -0.06],
    ], true),
    dampers_controller: {
      front: {
        base: damper(F.damper.bumpSlow, F.damper.bumpFast, F.damper.reboundSlow, F.damper.reboundFast),
        // One rate for the heave damper [data heaveDamping]
        heave: damper(F.heaveDamping, F.heaveDamping, F.heaveDamping, F.heaveDamping),
        roll: NO_DAMPER,
        pitch: NO_DAMPER,
        fastThresholdMs: F.damper.bumpThreshold,
        fastReboundThresholdMs: F.damper.reboundThreshold,
      },
      rear: {
        base: damper(R.damper.bumpSlow, R.damper.bumpFast, R.damper.reboundSlow, R.damper.reboundFast),
        heave: damper(R.heaveDamping, R.heaveDamping, R.heaveDamping, R.heaveDamping),
        roll: NO_DAMPER,
        pitch: NO_DAMPER,
        fastThresholdMs: R.damper.bumpThreshold,
        fastReboundThresholdMs: R.damper.reboundThreshold,
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Aero
// ---------------------------------------------------------------------------

const wing = (name: string): Lc26WingSpec => {
  const w = LC26_WINGS.find((x) => x.name === name);
  if (!w) throw new Error(`LC26 has no aero element ${name}`);
  return w;
};
const scale = (points: LutPoints, k: number): LutPoints => points.map(([x, y]) => [x, Number((y * k).toFixed(5))]);
const shiftX = (points: LutPoints, dx: number): LutPoints => points.map(([x, y]) => [Number((x + dx).toFixed(4)), y]);
const flat = (y: number): LutPoints => [
  [-30, Number(y.toFixed(5))],
  [30, Number(y.toFixed(5))],
];
/** CL × (1 + gain × |yaw| in radians) as a table against |yaw| in degrees [data yawClGain] */
const yawTable = (gain: number): LutPoints => [0, 2, 5, 10, 20, 30].map((deg) => [deg, Number(Math.max(0, 1 + (gain * deg * Math.PI) / 180).toFixed(4))]);
/** What an element's flap opening to its straight-line angle does to its lift and drag [data xModeAngleDeg, derived] */
const flap = (w: Lc26WingSpec) => ({
  clMult: Number((at(w.aoaCl, w.xModeAngleDeg) / at(w.aoaCl, w.angleDeg)).toFixed(4)),
  cdMult: Number((at(w.aoaCd, w.xModeAngleDeg) / at(w.aoaCd, w.angleDeg)).toFixed(4)),
});

/**
 * The plank of the 2026 rules (Section C, Art. C3.6 and RV-PLANK) under this car, for the floor sparks' read-only probe
 * (`AeroData.plankOutline`). Its X planes run back from the front axle (XF) and forward from the rear one (XR, negative):
 * the plank runs from XF = 430, 150 mm wide, widening to 250 mm by XF = 690 and narrowing to 100 mm at XR = −350. A metal
 * skid is mandatory round the hole at XF = 500 (in three parts across it); the middle hole (XC −600 to −800) and the rear
 * one (on or ahead of XR = −500) may carry one too, and this car has both. Their X from this car's cockpit and power unit
 * positions [rules; est: XC = −700 at XF = 1150, the rear hole at XR = −600]
 */
function regulationPlankOutline(cgToFront: number, cgToRear: number, y: number): PlankOutlineData {
  const xf = (mm: number) => cgToFront - mm / 1000;
  const xr = (mm: number) => -cgToRear - mm / 1000;
  return {
    y,
    points: [
      // The plank's leading corners, then the front skid's three parts
      { x: 0.075, z: xf(430), skid: false },
      { x: -0.075, z: xf(430), skid: false },
      { x: 0.08, z: xf(500), skid: true },
      { x: 0, z: xf(500), skid: true },
      { x: -0.08, z: xf(500), skid: true },
      // Where it reaches its full width
      { x: 0.125, z: xf(690), skid: false },
      { x: -0.125, z: xf(690), skid: false },
      // The middle and rear skids, and the plank's trailing edge
      { x: 0, z: xf(1150), skid: true },
      { x: 0, z: xr(-600), skid: true },
      { x: 0, z: xr(-350), skid: false },
    ],
  };
}

/** The ends of that plank on the car's centre line, its leading edge (XF = 430) and its trailing one (XR = −350) [rules] */
function regulationPlankEnds(cgToFront: number, cgToRear: number, y: number): { y: number; frontZ: number; rearZ: number } {
  const { points } = regulationPlankOutline(cgToFront, cgToRear, y);
  return { y, frontZ: points[0].z, rearZ: points[points.length - 1].z };
}

/** The aero elements of the data with their ground-height tables laid on this engine's reference heights */
function aeroData(
  F: Lc26AxleSuspension,
  R: Lc26AxleSuspension,
  dragAtElements = false,
  floor?: Lc26FloorGroundEffect,
  plankAtRulesSpan = false,
  liftNormalToAir = false,
  cdGain: Lc26Overrides['elementCdGain'] = {}
): AeroData {
  /** The floor's reference plane below the CG: the floor elements' own height [data] */
  const FLOOR_Y = wing('FLOOR_FL').position[1];
  /** Static ride heights [data]; the body's static nose-down pitch they give */
  const STATIC_PITCH = (R.staticRideHeight - F.staticRideHeight) / LC26_CHASSIS.wheelbase;
  const CG_TO_FRONT = LC26_CHASSIS.wheelbase * (1 - LC26_CHASSIS.frontWeightFraction);
  const CG_TO_REAR = LC26_CHASSIS.wheelbase * LC26_CHASSIS.frontWeightFraction;
  /**
   * The data's ground-height tables are read at each element's own height above the road. This engine reads them at
   * the floor's height at an axle (or the mean), so each table moves by the element's height over that at static ride:
   * its own height over the floor plane, less the pitch across its distance from the axle
   */
  const overFront = (w: Lc26WingSpec) => w.position[1] - FLOOR_Y - (w.position[2] - CG_TO_FRONT) * STATIC_PITCH;
  const overRear = (w: Lc26WingSpec) => w.position[1] - FLOOR_Y - (w.position[2] + CG_TO_REAR) * STATIC_PITCH;

  const FRONT = wing('FRONT_L');
  const REAR = wing('REAR');
  const DRS = { ...wing('DRS'), cdGain: cdGain.DRS ?? wing('DRS').cdGain };
  const DIFFUSER = wing('DIFFUSER_RL');
  const FLOORS = LC26_WINGS.filter((w) => w.name.startsWith('FLOOR'));
  const BODY = { ...wing('BODY'), cdGain: cdGain.BODY ?? wing('BODY').cdGain };
  const area = (w: Lc26WingSpec) => w.chord * w.span;
  const floorArea = FLOORS.reduce((a, w) => a + area(w), 0);
  /** The four floor strips as one element: their areas, each with its own gain [derived] */
  const floorClGain = FLOORS.reduce((a, w) => a + area(w) * w.clGain, 0) / floorArea;

  const WINGS: WingData[] = [
    {
      // The two front wing halves [data FRONT_L / FRONT_R]
      name: 'FRONT_WING',
      area: 2 * area(FRONT),
      positionZ: FRONT.position[2],
      angleDeg: FRONT.angleDeg,
      heightRef: 'front',
      lutAOA_CL: scale(FRONT.aoaCl, FRONT.clGain),
      lutAOA_CD: scale(FRONT.aoaCd, FRONT.cdGain),
      lutGH_CL_mult: shiftX(FRONT.ghCl ?? [[0, 1]], -overFront(FRONT)),
      lutGH_CD_mult: shiftX(FRONT.ghCd ?? [[0, 1]], -overFront(FRONT)),
      drs: flap(FRONT),
      lutYaw_CL_mult: yawTable(FRONT.yawClGain),
    },
    {
      // The four floor strips [data FLOOR_*]: the data flies them at a fixed 3.5°, not at the body's rake
      name: 'VENTURI_FLOOR',
      area: floorArea,
      positionZ: FLOORS[0].position[2],
      angleDeg: FLOORS[0].angleDeg,
      heightRef: 'mean',
      // ... or with the floor's own ground effect, which this engine reads against the rake
      lutAOA_CL: floor
        ? scale(floor.rakeCl, at(FLOORS[0].aoaCl, FLOORS[0].angleDeg) * floorClGain)
        : flat(at(FLOORS[0].aoaCl, FLOORS[0].angleDeg) * floorClGain),
      lutAOA_CD: flat(at(FLOORS[0].aoaCd, FLOORS[0].angleDeg) * FLOORS[0].cdGain),
      lutGH_CL_mult: floor?.heightCl ?? FLOORS[0].ghCl ?? [[0, 1]],
      lutGH_CD_mult: FLOORS[0].ghCd ?? [[0, 1]],
      lutYaw_CL_mult: yawTable(FLOORS[0].yawClGain),
    },
    {
      // The two diffuser halves [data DIFFUSER_RL / RR], at their own fixed angle
      name: 'VENTURI_FLOOR',
      area: 2 * area(DIFFUSER),
      positionZ: DIFFUSER.position[2],
      angleDeg: DIFFUSER.angleDeg,
      heightRef: 'rear',
      lutAOA_CL: flat(at(DIFFUSER.aoaCl, DIFFUSER.angleDeg) * DIFFUSER.clGain),
      lutAOA_CD: flat(at(DIFFUSER.aoaCd, DIFFUSER.angleDeg) * DIFFUSER.cdGain),
      lutGH_CL_mult: shiftX(DIFFUSER.ghCl ?? [[0, 1]], -overRear(DIFFUSER)),
      lutGH_CD_mult: shiftX(DIFFUSER.ghCd ?? [[0, 1]], -overRear(DIFFUSER)),
      lutYaw_CL_mult: yawTable(DIFFUSER.yawClGain),
    },
    {
      // The rear wing's main plane [data REAR]
      name: 'REAR_WING',
      area: area(REAR),
      positionZ: REAR.position[2],
      angleDeg: REAR.angleDeg,
      heightRef: 'rear',
      lutAOA_CL: scale(REAR.aoaCl, REAR.clGain),
      lutAOA_CD: scale(REAR.aoaCd, REAR.cdGain),
      lutGH_CL_mult: [[0, 1]],
      lutGH_CD_mult: [[0, 1]],
      lutYaw_CL_mult: yawTable(REAR.yawClGain),
    },
    {
      // ... and its flap, which lies flat in the straight-line mode [data DRS]
      name: 'REAR_WING',
      area: area(DRS),
      positionZ: DRS.position[2],
      angleDeg: DRS.angleDeg,
      heightRef: 'rear',
      lutAOA_CL: scale(DRS.aoaCl, DRS.clGain),
      lutAOA_CD: scale(DRS.aoaCd, DRS.cdGain),
      lutGH_CL_mult: [[0, 1]],
      lutGH_CD_mult: [[0, 1]],
      drs: flap(DRS),
      lutYaw_CL_mult: yawTable(DRS.yawClGain),
    },
  ];

  /** Each element's drag area at its set angle and static height, for the height the total drag acts at [derived] */
  const dragParts: [number, number][] = [
    [area(BODY) * at(BODY.aoaCd, BODY.angleDeg) * BODY.cdGain, BODY.position[1]],
    [2 * area(FRONT) * at(FRONT.aoaCd, FRONT.angleDeg) * FRONT.cdGain, FRONT.position[1]],
    [area(REAR) * at(REAR.aoaCd, REAR.angleDeg) * REAR.cdGain, REAR.position[1]],
    [area(DRS) * at(DRS.aoaCd, DRS.angleDeg) * DRS.cdGain, DRS.position[1]],
    [floorArea * at(FLOORS[0].aoaCd, FLOORS[0].angleDeg) * FLOORS[0].cdGain, FLOOR_Y],
  ];
  const dragArea = dragParts.reduce((a, [cda]) => a + cda, 0);
  /** Each element's own height above the CG, in the order of WINGS [data] */
  const elementY = [FRONT.position[1], FLOOR_Y, DIFFUSER.position[1], REAR.position[1], DRS.position[1]];

  return {
    front_lift: 0,
    rear_lift: 0,
    // The body element: drag only at its 3.5° [data BODY]
    drag: Number((area(BODY) * at(BODY.aoaCd, BODY.angleDeg) * BODY.cdGain).toFixed(4)),
    // The one height of all the drag; with the elements at their own heights, the body element's alone
    dragCentreY: dragAtElements ? BODY.position[1] : Number((dragParts.reduce((a, [cda, y]) => a + cda * y, 0) / dragArea).toFixed(3)),
    wings: dragAtElements ? WINGS.map((w, i) => ({ ...w, dragY: elementY[i] })) : WINGS,
    front_target_height: F.staticRideHeight,
    rear_target_height: R.staticRideHeight,
    floorOffsetY: FLOOR_Y,
    // Probed for the floor sparks only: the plank's force acts on the floor plane at the axles, or at the plank's ends
    plankOutline: regulationPlankOutline(CG_TO_FRONT, CG_TO_REAR, FLOOR_Y),
    ...(plankAtRulesSpan ? { plank: regulationPlankEnds(CG_TO_FRONT, CG_TO_REAR, FLOOR_Y) } : {}),
    ...(liftNormalToAir ? { liftNormalToAir } : {}),
    drsTransitionS: 0.2,
    drsCloseThrottle: 0.5,
    airDensity: 1.225,
    // Engine cover + rear-wing endplates place the lateral CoP behind the CG [est]
    sideForceSlopeArea: 2.5,
    sideForcePosZ: -0.52,
  };
}

// ---------------------------------------------------------------------------
// Tyres
// ---------------------------------------------------------------------------

/** Radial stiffness against pressure: 40 % of the rate follows the pressure about its optimum, as `ac-tyre.ts` has it */
const pressureSpring = (rate: number, refPsi: number): LutPoints =>
  [refPsi - 8, refPsi - 4, refPsi, refPsi + 4, refPsi + 8].map((psi) => [psi, Math.round(rate * (0.6 + (0.4 * (psi + 14.7)) / (refPsi + 14.7)))]);

/** The temperatures a grip curve is at its peak between */
function peakWindow(curve: LutPoints): [number, number] {
  const peak = Math.max(...curve.map(([, g]) => g));
  const top = curve.filter(([, g]) => g >= peak - 1e-6);
  return [top[0][0], top[top.length - 1][0]];
}

function modelData(t: Lc26TyreSpec): TyresCompoundData['modelData'] {
  return {
    Dy0: t.dyRef,
    Dx0: t.dxRef,
    lsExpY: t.lsExpY,
    lsExpX: t.lsExpX,
    Fz0: t.fz0,
    dyCurve: t.dyCurve,
    dxCurve: t.dxCurve,
    // A brush tyre on the data's own shape: peak slip angle, sliding level and its decay, the slip ratio of the drive
    // force's peak, the grip lost to sliding speed [data]
    curve: 'brush',
    friction_limit_angle: t.frictionLimitAngleDeg,
    speedSensitivity: t.speedSensitivity,
    pKy2: 4.2,
    slip_ratio_limit: t.peakSlipRatio,
    new_combined: false,
    fx_shift_SA: 0,
    fx_scale_SA: 0,
    fy_shift_SR: 0,
    fy_scale_SR: 0,
    use_slip_falloff: true,
    falloff_level: t.falloffLevel,
    falloff_slope: t.falloffSpeed,
    relaxationLengthX: t.relaxationLength,
    relaxationLengthY: t.relaxationLength,
    rollingResistance: t.rollingResistance,
    verticalDamping: t.damp,
    brakeDxMod: t.brakeDxMod ?? 0,
  };
}

type TyreOf = (slot: 'soft' | 'medium' | 'hard', axle: 'front' | 'rear') => Lc26TyreSpec;

/**
 * Each compound's tread life: the sliding (km, counted once at the front tyre's Fz0 of load and in proportion over it)
 * that wears it through, on `F1_SLICK_WEAR_SHAPE` [est, from real stints]. A flat-out stint at Valencia (27 °C air,
 * 41 °C track, fixed fuel) wears its most worn tread band to the cliff, where an AI car stops, in 18 / 30 / 42 laps
 * (soft / medium / hard); the medium in 40 at Spielberg. Set with the working windows below: a tread sitting at its
 * window's top wears faster than one at its centre (2 % per °C), so these lives are longer than the windows of the
 * mod's data needed. The real stints these follow:
 *  - Pirelli, 2025 Spanish GP review: over 20 laps on a set of softs, 30 or more on mediums, at a high-degradation
 *    circuit; Pirelli's 2026 Austrian GP preview: two stops, windows at laps 12–18, 32–38 and 52–58 of 71
 *  - F1 Chronicle, "2026 F1 tyre degradation data" (13 Jul 2026; nine dry races, fuel-corrected medians of each
 *    stint's slope): soft 0.063, medium 0.065, hard 0.071 s a lap, Austria the highest circuit at 0.097
 * The rain tyres, on the medium's carcass, wear by the medium's tread as it was before the windows moved
 */
const LC26_WEAR_KM: Record<'soft' | 'medium' | 'hard', number> = { soft: 4.0, medium: 7.0, hard: 9.9 };
/** The medium's tread life under the mod data's own windows, which the rain tyres keep */
const LC26_RAIN_WEAR_KM = 5.0;

/**
 * Each compound's working window (°C of the tread temperature the grip reads: its bulk with a third of its surface),
 * placed where a pushed stint's hottest tread band settles at golden conditions (27 °C air, 41 °C track): at the top at
 * Valencia, a degree or two over it at Spielberg, further over on a hotter track and under it on a cooler one, so the
 * rubber cooks (`heatHistoryLoss`) on hot, high-energy days [est]. The softer compound works lower, a few degrees
 * apart: Pirelli's latest published table has the C5 at 85–115 °C, the C4 at 90–120 and the C3 at 105–135 ("What's
 * new with Pirelli's 2019 Formula 1 tyres?", 18 Feb 2019; ranges of surface temperature, which runs hotter than the
 * tread's bulk in a corner). The mod data's windows (95–110 / 100–125 / 105–140), read on this model's tread, left
 * the medium and the hard under theirs all stint (5–30 °C under the top), so they could never overheat: Pirelli made
 * the 2026 range with "an approach to thermal degradation aimed at allowing for a variety of choices" (24 Nov 2025),
 * and at Spielberg "thermal degradation is the limiting factor, not wear" (Coffee Corner Motorsport, 2026 Austrian GP
 * tyre preview, 23 Jun 2026). The curves keep the mod's warm-up and overheating shapes (`slickWindowCurve`)
 */
const LC26_WINDOW_C: Record<'soft' | 'medium' | 'hard', [number, number]> = { soft: [86, 100], medium: [89, 102], hard: [92, 105] };

/**
 * The F1 slick's tread rubber cooking: grip lost for good per √(1000 K·s) a band runs over its window's top, eight
 * times the gentle default (`heatHistoryGrip`) [est]. Set on the real stints: at Valencia (41 °C track) the medium
 * loses ≈0.01 s a lap to it; at Spielberg on a track as hot as 2026's race day (53 °C in qualifying, about 55 °C at
 * the start: Coffee Corner Motorsport's 2026 Austrian GP preview and race report, where the heat's thermal
 * degradation ruled out one stop) ≈0.04, most of its degradation there; F1 Chronicle's 2026 figure for Austria is
 * 0.097 s a lap. A cool track the other way: Pirelli on Suzuka ("Complete F1 tyre range for the first three Grands
 * Prix of 2026", 15 Dec 2025), "in 2025, the low track temperatures and greater resistance to graining allowed drivers
 * to extend their hard and medium stints, with just one pit stop. The situation was different back in 2024, when
 * thermal degradation prompted at least two stops"
 */
const LC26_HEAT_HISTORY_LOSS = 0.02;

function compound(
  tyre_compound: PhysicsTyreCompound,
  name: string,
  shortName: 'S' | 'M' | 'H',
  slot: 'soft' | 'medium' | 'hard',
  tyreOf: TyreOf,
  heat?: Lc26TyreHeat,
  rainCarcass = false
): TyresCompoundData {
  const f = tyreOf(slot, 'front');
  const r = tyreOf(slot, 'rear');
  const rear = modelData(r);
  // The rain tyres keep the mod data's medium as it was: its window, heat split and blankets, and its tread life
  const curve = rainCarcass ? f.thermalCurve : slickWindowCurve(f.thermalCurve, LC26_WINDOW_C[slot]);
  return {
    name,
    shortName,
    tyre_compound,
    wear: f1SlickWear(rainCarcass ? LC26_RAIN_WEAR_KM : LC26_WEAR_KM[slot], f.fz0),
    front: { width: f.width, radius: f.radius, rimRadius: f.rimRadius, verticalRateScale: 1 },
    rear: { width: r.width, radius: r.radius, rimRadius: r.rimRadius, verticalRateScale: 1 },
    modelData: modelData(f),
    thermalData: {
      thermalPerformanceCurve: curve,
      optimalTempC: peakWindow(curve),
      ...(rainCarcass ? {} : { heatHistoryLoss: LC26_HEAT_HISTORY_LOSS }),
      // Slow graining and blistering, as the f12026-car's slick [est]
      tread: { grainGain: 0.125, grainGamma: 0.5, blisterGain: 0.125, blisterGamma: 0.5 },
      // The f12026-car slick's heat capacities and cooling; the carcass heats by the tyre's rolling loss [est]
      surfaceHeatCapacity: 1500,
      coreHeatCapacity: 9500,
      slipHeatShare: 0.35,
      hysteresis: 0.0107,
      // Where the heat is made [est]: an F1 slick's rolling loss mostly in its thick, lossy tread compound, little in
      // the thin plies of its low 18-inch sidewall (the tread's bulk takes 0.85 of it, the default 0.6); and its
      // sliding heat half in the tread's bulk, as rubber sliding on a rough road deforms it well under the surface
      // (friction's hysteresis part, at the road's macro-texture's scale: millimetres), the default 0.22. A stint's
      // heat reaches the tread the grip reads instead of leaving from the surface to the air: 4–5 °C warmer
      ...(rainCarcass ? {} : { frictionHeatToSubsurface: 0.5, rollingHeatToSubsurface: 0.85 }),
      surfaceToCore: 40,
      surfaceCooling: [5, 0.6],
      // Through the sidewalls; the rest of the carcass's heat leaves through the gas and the rim [est]
      coreCooling: [4, 0.1],
      thermalVerticalK: -0.0012,
      thermalVerticalRefC: 100,
      ...(heat ? { pressureHeat: heat.pressureHeat } : {}),
    },
    pressureData: {
      optimalPsi: f.pressureRefPsi,
      pressureSpringCurve: pressureSpring(f.rate, f.pressureRefPsi),
      pressureGripSensitivity: 1.0,
      // Out of the blankets: 2026's prescriptions heat slicks to at most 70 °C (tread and sidewall), for up to 2 h
      // (FIA, 2026 British GP competition notes, Pirelli preview, 2 Jul 2026); the rain tyres keep the f12026-car's 80
      coldRefC: rainCarcass ? 80 : 70,
      ...(heat ? { pressureRollingGain: heat.pressureRollingGain } : {}),
    },
    camberData: {
      camberGain: f.camberGain,
      contact_camber_c1: f.contactCamberC1,
      contact_camber_c2: f.contactCamberC2,
      dcamber0: f.dcamber0,
      dcamber1: f.dcamber1,
      dcamber0_x: 0,
      dcamber1_x: -6,
    },
    rearOverride: {
      modelData: rear,
      pressureData: { optimalPsi: r.pressureRefPsi, pressureSpringCurve: pressureSpring(r.rate, r.pressureRefPsi) },
      camberData: { camberGain: r.camberGain, dcamber0: r.dcamber0, dcamber1: r.dcamber1 },
    },
  };
}

function tyreCompounds(tyreOf: TyreOf, heat?: Lc26TyreHeat) {
  const MEDIUM = compound('PhysicsTyreCompound_F1_Medium', 'Medium', 'M', 'medium', tyreOf, heat);
  const RAIN_CARCASS = compound('PhysicsTyreCompound_F1_Medium', 'Medium', 'M', 'medium', tyreOf, heat, true);
  return {
    PhysicsTyreCompound_F1_Soft: compound('PhysicsTyreCompound_F1_Soft', 'Soft', 'S', 'soft', tyreOf, heat),
    PhysicsTyreCompound_F1_Medium: MEDIUM,
    PhysicsTyreCompound_F1_Hard: compound('PhysicsTyreCompound_F1_Hard', 'Hard', 'H', 'hard', tyreOf, heat),
    // Rain tyres on the medium's carcass, as the data builds its own
    PhysicsTyreCompound_F1_Intermediate: deriveRainCompound(RAIN_CARCASS, 'intermediate', 'PhysicsTyreCompound_F1_Intermediate', 'Intermediate', true),
    PhysicsTyreCompound_F1_Wet: deriveRainCompound(RAIN_CARCASS, 'wet', 'PhysicsTyreCompound_F1_Wet', 'Full Wet', true),
  } satisfies Partial<Record<PhysicsTyreCompound, TyresCompoundData>>;
}

// ---------------------------------------------------------------------------
// Car
// ---------------------------------------------------------------------------

const MASS = LC26_CHASSIS.totalMassKg;
const B = LC26_CHASSIS.inertiaBox;
const box = (a: number, b: number) => (MASS / 12) * (a * a + b * b);

/** The LC26's car data for `VehiclePhysics`: the data's, or with `overrides` in place of some of it */
export function buildLc26Config(overrides: Lc26Overrides = {}) {
  const F: Lc26AxleSuspension = { ...LC26_CHASSIS.front, ...overrides.front };
  const R: Lc26AxleSuspension = { ...LC26_CHASSIS.rear, ...overrides.rear };
  const tyreOf: TyreOf = (slot, axle) => (overrides.tyre ? overrides.tyre(LC26_TYRES[slot][axle], axle) : LC26_TYRES[slot][axle]);
  const softFront = tyreOf('soft', 'front');
  const softRear = tyreOf('soft', 'rear');
  // The body rides where the ride heights put it: a change of their mean lifts the CG with it
  const rideChange = (F.staticRideHeight - LC26_CHASSIS.front.staticRideHeight + R.staticRideHeight - LC26_CHASSIS.rear.staticRideHeight) / 2;
  return {
    screenName: 'lc26',
    chassis: {
      totalMassKg: MASS,
      frontWeightFraction: LC26_CHASSIS.frontWeightFraction,
      wheelbase: LC26_CHASSIS.wheelbase,
      trackWidthFront: F.track,
      trackWidthRear: R.track,
      // Wheel radius + BASEY, the axles' mean [data, derived]
      cgHeight: Number((LC26_CG_HEIGHT_M + rideChange).toFixed(4)),
      inertia: { pitch: box(B.height, B.length), roll: box(B.width, B.height), yaw: box(B.width, B.length) },
      unsprungMassFront: F.unsprungMassKg,
      unsprungMassRear: R.unsprungMassKg,
      ...(overrides.fuelTank ? { fuelTank: overrides.fuelTank } : {}),
      wheelInertiaFront: softFront.angularInertia,
      wheelInertiaRear: softRear.angularInertia,
      maxRoadWheelDeg: LC26_CHASSIS.steering.lockDeg / LC26_CHASSIS.steering.ratio,
      ffbMechanicalTrailM: LC26_CHASSIS.steering.mechanicalTrail,
      // The rack's give under load and the hydraulic assist, as the f12026-car's [est]
      steerComplianceDegPerKN: 0.05,
      powerSteering: { steeringRatio: LC26_CHASSIS.steering.ratio, deadbandNm: 26, rampNm: 6, maxRatio: 0.45 },
      // The body's plan at barrier height, measured from f12026.glb (`scripts/cars/measure-car-plans.ts`)
      bodyPlan: [[0.00, 2.93], [0.90, 2.59], [0.88, 0.87], [0.57, -2.46], [0.00, -2.46]],
      // Torsional stiffness between the axle structures: a carbon tub, engine and gearbox as stressed members [est]
      chassisTorsion: { torsionalStiffnessNmPerDeg: 50_000, torsionalDampingNmsPerDeg: 300, frontRollInertiaShare: 0.42 },
    },
    engine: {
      ...ENGINE,
      inertia: (overrides.engineInertia ?? LC26_ENGINE.inertia) + LC26_DRIVETRAIN.gearboxInertia,
      torqueResponseS: overrides.torqueResponseS ?? ENGINE.torqueResponseS,
      powerCurve: overrides.icePowerScale === undefined ? ENGINE.powerCurve : (ENGINE.powerCurve.map(([rpm, kw]) => [rpm, kw * overrides.icePowerScale!]) as LutPoints),
      coastCurve: ENGINE.coastCurve.map(([rpm, nm]) => [rpm, nm * (overrides.coastScale ?? 1)]) as LutPoints,
    },
    ers: overrides.ers ? { ...ERS, ...overrides.ers } : ERS,
    performanceModes: PERFORMANCE_MODES,
    gearbox: {
      ratios: [...LC26_DRIVETRAIN.gearRatios],
      reverse: Math.abs(LC26_DRIVETRAIN.reverseRatio),
      finalDrive: LC26_DRIVETRAIN.finalDrive,
      shiftTimeS: LC26_DRIVETRAIN.upshiftTimeS,
      downshiftTimeS: LC26_DRIVETRAIN.downshiftTimeS,
      shiftTorqueFraction: 0.85,
      ...(overrides.upshiftCutS !== undefined ? { upshiftCutS: overrides.upshiftCutS } : {}),
      efficiency: LC26_DRIVETRAIN.efficiency,
      gears: { redline_rpm: LC26_ENGINE.limiterRpm, upshift_rpm: LC26_DRIVETRAIN.autoUpshiftRpm, downshift_rpm: LC26_DRIVETRAIN.autoDownshiftRpm },
    },
    clutch: {
      maxTorqueNm: LC26_DRIVETRAIN.clutchMaxTorqueNm,
      biteRpm: LC26_DRIVETRAIN.autoClutchStartRpm,
      lockRpm: LC26_DRIVETRAIN.autoClutchFullRpm,
      // In first gear the engine is held where it has its torque: at the anti-stall window it makes a third of it and
      // the car took 4 s to 100 km/h. 7000 rpm is chosen on the launches it gives: 3.0 s with or without traction
      // control, and without it the whole pedal spins the rear wheels past their grip while the car still runs
      // straight (from 7250 rpm up it turns round)
      launchRpm: 7000,
      antiStall: true,
    },
    // Locking torque = preload + POWER / COAST × input torque [data]
    differential: {
      type: 'LSD_Ramp',
      settings: {
        power: overrides.diffPowerLock ?? LC26_DRIVETRAIN.diffPowerLock,
        coast: LC26_DRIVETRAIN.diffCoastLock,
        preload: LC26_DRIVETRAIN.diffPreloadNm,
        friction_faces: 1,
        power_ramp_deg: 45,
        coast_ramp_deg: 45,
      },
      // The f12026-car's halfshafts [est]
      halfshaft: { stiffnessNmPerRad: 13_000, dampingNmsPerRad: 33 },
    },
    // The front share moves 6 % forward by full pedal [data migrationAtFullPedal]
    brakes: {
      maxTorqueNm: overrides.brakeTorqueNm ?? LC26_BRAKES.maxTorqueNm,
      front_bias: LC26_BRAKES.frontBias,
      ebbStep: 0.005,
      migration: { amount: LC26_BRAKES.migrationAtFullPedal, rampStart: 0 },
      ...overrides.brakes,
    },
    suspensions: suspensionData(F, R, softFront.radius, softRear.radius),
    aero: aeroData(F, R, overrides.dragAtElements, overrides.floor, overrides.plankAtRulesSpan, overrides.liftNormalToAir, overrides.elementCdGain),
    tyreCompounds: tyreCompounds(tyreOf, overrides.tyreHeat),
    compoundSlots: {
      soft: 'PhysicsTyreCompound_F1_Soft',
      medium: 'PhysicsTyreCompound_F1_Medium',
      hard: 'PhysicsTyreCompound_F1_Hard',
      intermediate: 'PhysicsTyreCompound_F1_Intermediate',
      wet: 'PhysicsTyreCompound_F1_Wet',
    },
  } satisfies CarPhysicsConfig;
}

/** The car of the data, as `F1Physics2026` runs it */
export const LC26_CAR_CONFIG = buildLc26Config();
