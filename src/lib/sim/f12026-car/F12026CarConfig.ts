/**
 * f12026-car vehicle data for `VehiclePhysics`.
 *
 * Structured multibody vehicle configuration covering powertrain, hybrid ERS, gearbox, differential,
 * suspension geometry, 4-way dampers, aerodynamics, setup limits and normalized-slip tyre compounds.
 *
 * Values are tagged:
 *  - [spec]     f12026-car target specification / FIA F1 technical regulations figures
 *  - [est]      engineering estimate for a ground-effect F1 car
 *  - [derived]  computed from other values in this file
 *  - [ref_…]    2026 open-wheel reference data files
 */

import type { LutPoints } from '../lut';
import type { EnergyManagementData } from './ers-2026';
import { F1_RAIN_TYRE_PACK, f1RainTraits, WET_TYRE_TRAITS, type RainTyreDesign, type WetTyreTraits } from '../wet-tyres';

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

/** `SuspensionTypeEnum` */
export type SuspensionTypeEnum =
  | 'SuspensionType_DoubleWishbone'
  | 'SuspensionType_DoubleWishboneCoilover'
  | 'SuspensionType_Strut'
  | 'SuspensionType_Axle'
  | 'SuspensionType_Multilink'
  | 'SuspensionType_MultilinkNew'
  | 'SuspensionType_StrutMultilink';

/** `PhysicsTyreCompound`: F1, GT3 and prototype slicks, their treaded rain tyres, and a road car's street tyre */
export type PhysicsTyreCompound =
  | 'PhysicsTyreCompound_F1_SuperSoft'
  | 'PhysicsTyreCompound_F1_Soft'
  | 'PhysicsTyreCompound_F1_Medium'
  | 'PhysicsTyreCompound_F1_Hard'
  | 'PhysicsTyreCompound_F1_Intermediate'
  | 'PhysicsTyreCompound_F1_Wet'
  | 'PhysicsTyreCompound_GT3_Soft'
  | 'PhysicsTyreCompound_GT3_Medium'
  | 'PhysicsTyreCompound_GT3_Hard'
  | 'PhysicsTyreCompound_GT3_Intermediate'
  | 'PhysicsTyreCompound_GT3_Wet'
  | 'PhysicsTyreCompound_Proto_Soft'
  | 'PhysicsTyreCompound_Proto_Medium'
  | 'PhysicsTyreCompound_Proto_Hard'
  | 'PhysicsTyreCompound_Proto_Intermediate'
  | 'PhysicsTyreCompound_Proto_Wet'
  | 'PhysicsTyreCompound_Road_Street'
  | 'PhysicsTyreCompound_Kart_Slick';

/**
 * The simulator's compound choice: soft / medium / hard slicks, intermediate and full wet, and a super soft slick for a
 * car whose data has one (`CarPhysicsConfig.compoundSlots.supersoft`)
 */
export type CompoundSlot = 'supersoft' | 'soft' | 'medium' | 'hard' | 'intermediate' | 'wet';

/** The compounds every car has a slot for */
export type BaseCompoundSlot = Exclude<CompoundSlot, 'supersoft'>;

/** Every compound slot, softest first: the order the garage, the pit wall and the HUD list them in */
export const COMPOUND_SLOT_ORDER: readonly CompoundSlot[] = ['supersoft', 'soft', 'medium', 'hard', 'intermediate', 'wet'];

/** The compounds a car's data fills, softest first (a super soft only where the car has one) */
export function carCompoundSlots(slots: CarPhysicsConfig['compoundSlots']): CompoundSlot[] {
  return COMPOUND_SLOT_ORDER.filter((c) => slots[c] !== undefined);
}

/** The physics compound a slot asks for on a car: a slot the car lacks (a super soft) takes its soft */
export function compoundForSlot(slots: CarPhysicsConfig['compoundSlots'], slot: CompoundSlot): PhysicsTyreCompound {
  return slots[slot] ?? slots.soft;
}

/** `PerformanceModeData.performance_mode_name` */
export type PerformanceModeName = 'PSH' | 'RAC' | 'BAL' | 'LIC' | 'CHR';

/** Suspension types whose heave (third) element is active */
export function suspensionSupportsHeave(type: SuspensionTypeEnum): boolean {
  return type === 'SuspensionType_DoubleWishbone' || type === 'SuspensionType_DoubleWishboneCoilover';
}

// ---------------------------------------------------------------------------
// Chassis
// ---------------------------------------------------------------------------

export interface ChassisData {
  /** Car + driver, no fuel (kg) */
  totalMassKg: number;
  /**
   * Front share of the sprung mass's weight: the CG sits `wheelbase · (1 − f)` behind the front axle (a car.ini's
   * CG_LOCATION). Each hub's own weight adds to its axle, so the front axle carries `(sprung · f + 2 · unsprungMassFront)
   * / totalMassKg` of the car at rest
   */
  frontWeightFraction: number;
  wheelbase: number;
  trackWidthFront: number;
  trackWidthRear: number;
  /** CG height above the ground at static ride height (m) */
  cgHeight: number;
  /** Principal inertias about the CG (kg·m²) */
  inertia: { pitch: number; roll: number; yaw: number };
  /** Unsprung mass per corner (wheel, tyre, upright, brake) (kg) */
  unsprungMassFront: number;
  unsprungMassRear: number;
  /**
   * Where the fuel sits, from the CG of the car without fuel (m: y up, z forward). Its weight acts there, so a tank
   * behind the CG moves the weight split rearward as it fills. Absent: at the CG
   */
  fuelTank?: { y: number; z: number };
  /** Wheel + tyre spin inertia per corner (kg·m²) */
  wheelInertiaFront: number;
  wheelInertiaRear: number;
  /** Road-wheel angle at full steering-wheel lock (deg) */
  maxRoadWheelDeg: number;
  /** Caster (mechanical) trail used for the steering-wheel torque only (m); default 12 mm */
  ffbMechanicalTrailM?: number;
  /**
   * Rack torque (Nm, the kingpin sum after power steering) the wheel's full force stands for; default 600. Force
   * feedback only (the wheel, the HUD's force meter, the pad's rack rumble, telemetry out): a light car's rack is
   * played on the same share of the wheel's range as the others'
   */
  ffbReferenceNm?: number;
  /**
   * Steering compliance: road-wheel angle each front wheel gives up per kN of its own lateral force (deg/kN, rack /
   * tie-rod / bush flex). Adds understeer gradient roughly linearly in lateral g; default 0 (rigid)
   */
  steerComplianceDegPerKN?: number;
  /** Hydraulic power steering; none = an unassisted rack */
  powerSteering?: PowerSteeringData;
  /**
   * The body's plan for barrier contact: points round its right half, [half width, z from the axles' midpoint] (m, z
   * forward), mirrored to the left. Measured from the car's model where its rig fits it on this chassis (axle midpoint on
   * the physics'), the body from 8 cm to 0.8 m off its floor; the tyres are added to it. Absent: an outline built from
   * the axles, tyres and wings (an open-wheel car's)
   */
  bodyPlan?: readonly (readonly [number, number])[];
  /**
   * The chassis twisting between its front and rear axle structures (`ChassisTorsionData`). Absent: an infinitely stiff
   * body, the axles' roll stiffnesses alone sharing the load transfer
   */
  chassisTorsion?: ChassisTorsionData;
  /**
   * The hubs' horizontal inertia acts at the wheel centres rather than at the CG: below it, so it rolls and pitches the
   * body less (a kart's hubs and axle are a third of its mass, and at the CG they would add a fifth to its load
   * transfer), and fore and aft of it, so a yaw acceleration loads them across. Absent: the hubs' horizontal inertia
   * acts at the CG (their share is small on a car)
   */
  unsprungInertiaAtHubs?: boolean;
}

/**
 * Finite torsional stiffness between the front and rear axle structures, about the body's roll axis. It sits in series
 * with each axle's roll stiffness, so a softer chassis moves lateral load transfer away from the stiffer axle and lets
 * one corner of a diagonal (a kerb under one front wheel) unload less. One degree of freedom: the front structure rolls
 * by (1 − `frontRollInertiaShare`) of the twist and the rear by −`frontRollInertiaShare` of it, so the mean roll is the
 * rigid body's
 */
export interface ChassisTorsionData {
  /** Torsional stiffness between the axle structures (Nm/deg) */
  torsionalStiffnessNmPerDeg: number;
  /** Structural damping of the twist (Nms/deg) */
  torsionalDampingNmsPerDeg: number;
  /** Share of the body's roll inertia in the front structure (0.35..0.65); default 0.46 */
  frontRollInertiaShare?: number;
  /** Largest twist the structure takes (deg); default 2.5 */
  maxTwistDeg?: number;
}

/**
 * Hydraulic power steering: the boost valve shares the rack's torque between the driver and the assist piston by the
 * torque the driver puts through the column. Below `deadbandNm` the valve stays on its centre lap (no assist); over
 * the next `rampNm` its assist ratio (assist torque per Nm of the driver's) builds to `maxRatio` and holds there.
 * The rim feels the driver's share.
 */
export interface PowerSteeringData {
  /** Steering ratio between the column and the road wheels, through which the valve sees the rack */
  steeringRatio: number;
  /** Column torque the valve passes unassisted (Nm at the rim) */
  deadbandNm: number;
  /** Column torque past the deadband over which the assist ratio builds to its full value (Nm) */
  rampNm: number;
  /** Full assist ratio: assist torque per Nm of the driver's */
  maxRatio: number;
  /**
   * Road speed over which a speed-sensitive pump fades the assist out [from, gone by] (m/s). Omitted: an engine-driven
   * pump, the same assist at any speed
   */
  speedFadeMs?: readonly [number, number];
}

// ---------------------------------------------------------------------------
// Power unit & drivetrain
// ---------------------------------------------------------------------------

export interface EngineData {
  /** ICE crank power (rpm → kW) */
  powerCurve: LutPoints;
  /** Closed-throttle engine braking (rpm → Nm, positive magnitude) */
  coastCurve: LutPoints;
  /** Pedal → throttle-plate map (0..1 → 0..1) */
  throttleResponseCurve: LutPoints;
  /**
   * First-order lag of the ICE's air path behind the throttle (s), opening and closing: drive-by-wire actuator, manifold
   * filling and the ECU's torque ramp. One crank revolution, the intake-to-power-stroke delay of a four-stroke, is added
   * at run time. Absent: the torque follows the pedal at once
   */
  torqueResponseS?: { rise: number; fall: number };
  /**
   * The ECU softens the pedal in the low gears by itself on a wet road (an F1 power unit's wet pedal map). Absent: the
   * pedal map changes only when the driver picks engine map 4 or 5
   */
  wetPedalMap?: boolean;
  /** Turbocharger; absent: naturally aspirated */
  turbo?: TurboData;
  /** Additional turbochargers (twin/quad-turbo setups): each spools independently and adds to total boost */
  extraTurbos?: TurboData[];
  /**
   * A regulated limit on the power the driven axle's shafts carry, engine and hybrid motor together, as the torque
   * sensors on an LMDh car's driveshafts enforce it: `curve` is that power against engine speed (rpm → kW after the
   * gearbox's losses), × `vsSpeedKmh` at the road speed where the limit moves with it (km/h → ×, a balance-of-performance
   * table's speed bands). The engine gives way first: while the motor deploys, the combustion torque is trimmed until the
   * sum sits on the limit, so deploying adds no power there. Absent: no limit
   */
  outputPowerCap?: { curve: LutPoints; vsSpeedKmh?: LutPoints };
  /**
   * Ram-air intake: the airbox's dynamic pressure q = ½ρv² adds `ramAirGainPerKPa` × q (kPa) to the cylinders' torque,
   * before any output cap. Absent: none
   */
  ramAirGainPerKPa?: number;
  /**
   * Open-loop per-gear ICE torque multiplier (forward gear number → 0..1), modelling the gear-dependent boost /
   * torque-demand maps F1 power units run in 1st and 2nd gear. Neutral, reverse and omitted configs default to 1.
   */
  torqueByGear?: LutPoints;
  idleRpm: number;
  /** Crank + flywheel + MGU-K/H rotor inertia reflected to the crank (kg·m²) */
  inertia: number;
  /**
   * One cycle of the rev limiter (s), 1 / its frequency (an Assetto Corsa car's LIMITER_HZ). The limiter holds the
   * engine at `gears.redline_rpm` by tapering the combustion away just under it (`REV_LIMITER_BAND` in
   * VehiclePhysics.ts) with the throttle left open: it no longer shuts the throttle for this long, which put the whole
   * overrun drag on the car at every cut. What this sets now: how long the limiter counts as at work after the engine
   * last ran in its band, for which the MGU-H's harvest and the 2026 torque arbitration stay off
   */
  limiterCutS: number;
  /**
   * Share of a change in air density that reaches the engine's torque (0.1: a tenth less air costs 1 %), against the
   * density the car's data is given at (`aero.airDensity`). Unset: the engine makes its curve in any air
   */
  airDensitySensitivity?: number;
}

/**
 * Exhaust-driven turbocharger. The power curve is the steady state with the boost made; this is the boost the torque waits
 * for. Torque ∝ 1 + boost (an AC-style turbo), and the full-load boost at `rpm` is maxBoost·(rpm / referenceRpm)^gamma,
 * capped at maxBoost (`turboSteadyBoost`). The rotor spools toward the boost the throttle asks for with a time constant
 * spoolUpS·spoolRefRpm / rpm (the turbine's surplus power grows with the exhaust flow, ∝ rpm), and runs down with
 * spoolDownS once the exhaust stops pushing (rotor inertia against the compressor's work)
 */
export interface TurboData {
  maxBoost: number;
  referenceRpm: number;
  gamma: number;
  spoolUpS: number;
  spoolRefRpm: number;
  spoolDownS: number;
  /** Gauge pressure shown at full boost (bar), for the HUD and the sound */
  displayMaxBoostBar: number;
  /**
   * The throttle works inside the power law: the boost asked for is maxBoost·(plate·rpm / referenceRpm)^gamma, so a
   * part-open throttle makes far less boost than its share of the full-load boost, and the torque at part throttle is
   * plate × the unboosted curve × (1 + that boost). Unset: the boost asked for is the plate's share of the full-load
   * boost, and the torque the plate's share of the boosted curve
   */
  throttleInBoostLaw?: boolean;
  /**
   * With `throttleInBoostLaw`: the throttle plate as the boost law reads it, [plate, share] (a turbo that makes no
   * boost under part of its travel, Assetto Corsa's EXT_GAS_CURVE). The torque still follows the plate itself. Unset:
   * the plate
   */
  gasCurve?: LutPoints;
  /**
   * Anti-lag: with a forward gear in, the engine over `minRpm` and the throttle plate under `belowPlate`, the rotor is held
   * at no less than `boost` (in `maxBoost`'s units), so it has that much made when the throttle opens again. It adds no
   * torque while the throttle stays shut (the torque follows the boost the plate asks for). Unset: no anti-lag
   */
  antiLag?: { boost: number; belowPlate: number; minRpm: number };
}

/** A table read at `x`, linear between its points and held at its ends */
function lerpPoints(t: LutPoints, x: number): number {
  if (x <= t[0][0]) return t[0][1];
  for (let i = 1; i < t.length; i++) {
    if (x <= t[i][0]) {
      const [x0, y0] = t[i - 1];
      const [x1, y1] = t[i];
      return x1 === x0 ? y1 : y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return t[t.length - 1][1];
}

/** Full-load steady-state boost of `turbo` at `rpm` */
export function turboSteadyBoost(turbo: TurboData, rpm: number): number {
  return Math.min(turbo.maxBoost, turbo.maxBoost * Math.max(0, rpm / turbo.referenceRpm) ** turbo.gamma);
}

/** The steady-state boost `turbo` asks for at `rpm` with the throttle plate at `plate` (0..1) */
export function turboBoostAsked(turbo: TurboData, rpm: number, plate: number): number {
  if (!turbo.throttleInBoostLaw) return turboSteadyBoost(turbo, rpm) * plate;
  const gas = turbo.gasCurve ? lerpPoints(turbo.gasCurve, plate) : plate;
  return turbo.maxBoost * Math.min(1, Math.max(0, (gas * rpm) / turbo.referenceRpm)) ** turbo.gamma;
}

/**
 * Motor Generator Unit – Heat (2014–2025 F1 Technical Regulations, Art. 5.3.2 & 5.3.4): coaxial with the
 * turbocharger shaft (up to 125 000 rpm). Motors the compressor to eliminate turbo lag (while the active mode deploys
 * and the store has charge), harvests unlimited electrical energy from exhaust enthalpy, transfers power directly to
 * the MGU-K without counting against the 4 MJ/lap ES → MGU-K cap, and charges the store with any surplus without
 * counting against the 2 MJ/lap MGU-K → ES cap.
 */
export interface MguHData {
  /** Peak continuous electrical harvest from the exhaust turbine (W) */
  maxHarvestW: number;
  /** Fraction of `maxHarvestW` harvested against engine speed (rpm → 0..1) */
  harvestCurve: LutPoints;
  /** Peak electrical draw from the store to spool / hold the turbo (W) */
  motorMaxW: number;
  /** Turbo spool-up time constant while MGU-H anti-lag motoring is active (s) */
  spoolUpS: number;
  /** Minimum fraction of steady full-load boost held off-throttle at race revs (0..1) */
  liftFloorBoostFraction: number;
}

export interface ERSData {
  /** Max MGU-K deploy torque at the crank (rpm → Nm) */
  torqueLut: LutPoints;
  /** Max MGU-K harvest torque at the crank (rpm → Nm, positive magnitude) */
  coastLut: LutPoints;
  /** MGU-K deploy power limit (W) — telemetry `ERS_MAX_DEPLOY` */
  ERS_MAX_DEPLOY: number;
  /** MGU-K harvest power limit (W) */
  maxHarvestW: number;
  /** Energy store usable window (J) — telemetry `ERS_MAX_CHARGE` */
  ERS_MAX_CHARGE: number;
  /** ES → MGU-K energy allowed per lap (J) */
  deployPerLapJ: number;
  /** MGU-K → ES energy allowed per lap (J) */
  harvestPerLapJ: number;
  /** Electrical round-trip efficiencies */
  deployEfficiency: number;
  harvestEfficiency: number;
  /** Lift detection: pedal below this counts as a lift for the top-gear harvest (0..1) */
  liftThrottle: number;
  /** Harvest power while lifting in top gear (W, before the mode scale) */
  topGearLiftHarvestW: number;
  /**
   * The lift harvest in every gear, not in top gear alone: `topGearLiftHarvestW` × the mode's scale with the pedal
   * shut, easing to nothing as the pedal reaches `liftThrottle`, and never more than `maxAxleTorqueNm` at the driven
   * axle (Nm), which at low speed holds it to what the tyres there carry on a lift. The same power in every gear is the
   * same force at the wheels, so a lift slows the car alike whichever gear it is in. The brake pedal keeps it (as it
   * keeps the engine's overrun) until the pedal's own harvest is the greater, so a touch of the brake never slows the
   * car less than the lift did. Absent: top gear only, the whole of it below `liftThrottle`, and none on the brake
   */
  liftHarvestEveryGear?: { maxAxleTorqueNm: number };
  /** Deploy multiplier by gear (gear number → 0..1, the source's per-gear table); default 1 in every gear */
  deployVsGear?: LutPoints;
  /**
   * The rules the energy runs under:
   * - `'f1-2026'` (`ers-2026.ts`): the 2026 F1 car's FIA numbers — ERS-K power vs road speed, no per-lap deploy limit,
   *   `harvestPerLapJ` + Overtake extra, cuts at the rules' rates, and each mode's `energyManagement`.
   * - `'f1-2025'` (FIA 2025 Art. 5.3.2–5.3.4): 120 kW / 200 Nm MGU-K, 4 MJ/lap ES → MGU-K, 2 MJ/lap MGU-K → ES,
   *   unlimited MGU-H exhaust harvest + unlimited direct MGU-H → MGU-K transfer bypassing the 4 MJ ES cap, and
   *   standing-start MGU-K lockout until `standingStartLockoutKmh` (100 km/h).
   * - Absent: the mode tables as they stand.
   */
  regulations?: 'f1-2026' | 'f1-2025';
  /**
   * Under `regulations: 'f1-2026'`, a hot lap's run-up (`F12026CarSim.resetToStartGrid`) as the out-lap's end. 'idle':
   * the motor idle and the management released to the line, so the lap starts with the store as full as the out-lap
   * left it. 'fill': the run-up deploys as any lap does and the store is full at the step that crosses the line, as the
   * out-lap's charge leaves it; the top-up counts against no lap's recharge. Absent: the run-up deploys as any lap does
   * and the lap starts with what it left
   */
  runUp?: 'idle' | 'fill';
  /** Coaxial exhaust-turbine Motor Generator Unit – Heat (`regulations: 'f1-2025'`) */
  mguH?: MguHData;
  /** Standing-start MGU-K deploy lockout speed (km/h, FIA 2025 Art. 5.3.2: 100 km/h); absent: no lockout */
  standingStartLockoutKmh?: number;
  /**
   * The motor's torque demand may not vary faster than `maxHz` below `belowKmh` with the driver on the throttle (over
   * 10 %), off the brake and out of a shift, the drive torque positive (the LMDh regulations, Art. 5.5.2): the
   * traction control's cut reaches the motor through a filter there. Absent: the motor's share of a cut acts at once
   */
  mguDemandFilter?: { maxHz: number; belowKmh: number };
  /**
   * Electric running on the pit lane, as an LMDh leaves its pit box: with two wheels or more on the pit lane's surface,
   * in gear or neutral (an auto clutch), from a crawl under `cruiseKmh`, the engine is off (no torque, no drag, no fuel,
   * no boost) and the motor drives alone on the throttle from standstill, up to `ERS_MAX_DEPLOY`. The engine fires once
   * the car has held a steady speed over `cruiseKmh` for `cruiseS` (the pit limiter's), passes `maxKmh` or empties the
   * store to `minSoc`, and runs until the car is off the pit lane. Absent: never
   */
  pitLaneElectric?: { cruiseKmh: number; cruiseS: number; maxKmh: number; minSoc: number };
}

/** `PerformanceModeData`: one ERS / engine map selectable from the wheel */
export interface PerformanceModeData {
  performance_mode_name: PerformanceModeName;
  /** Fraction of `ERS_MAX_DEPLOY` available */
  deployFraction: number;
  /** Deploy multiplier vs road speed (km/h → 0..1) */
  deployVsSpeed: LutPoints;
  /** State of charge below which deployment stops (0..1) */
  socFloor: number;
  /** Brake-harvest power multiplier */
  brakeHarvestScale: number;
  /** Top-gear lift harvest multiplier */
  liftHarvestScale: number;
  /** ICE power diverted to the MGU-K at full throttle in top gear ("super clipping") (W) */
  topGearClipHarvestW: number;
  /** ICE power diverted to the MGU-K at part throttle (W) */
  partThrottleHarvestW: number;
  /** Under `ERSData.regulations` 'f1-2026': where the control unit deploys and superclips; absent, it deploys to the limit */
  energyManagement?: EnergyManagementData;
  /** Closed-throttle engine-braking multiplier */
  coastTorqueScale: number;
  /** Electronic brake balance offset in EBB steps (+ = forward) */
  ebbOffset: number;
}

export interface GearBoxData {
  /** Forward gear ratios, 1st..8th */
  ratios: number[];
  reverse: number;
  finalDrive: number;
  /** Seamless shift: torque dip duration (s) and the torque kept during it */
  shiftTimeS: number;
  /** The same for a down-shift, where it differs (s) */
  downshiftTimeS?: number;
  shiftTorqueFraction: number;
  /**
   * An up-shift managed by the control unit: for this long (s) it takes the drive away (spark and MGU-K), and the engine
   * meets the new gear at the wheels' speed, its excess taken up in the shift. Without it the closed clutch hands the
   * engine's excess to the driven wheels, which spins them up by the ratio step
   */
  upshiftCutS?: number;
  /**
   * A dog box: for this long (s) after an up-shift the dogs are out and the engine turns free of the wheels, slowing on
   * its own friction under the cut (`upshiftCutS`); then the dogs take the rest of its excess into the driveline, the
   * shove of a flat shift. With it the engine is not re-aligned
   */
  upshiftNeutralS?: number;
  /**
   * The control unit works the clutch on an up-shift, as it does on a down-shift (`downshift`): out from the paddle,
   * starting home at `releaseS` and fully home at `homeS` (s from the paddle), its capacity rising linearly between, so
   * the engine's excess over the new gear slips away instead of shoving the driven wheels. Unset: the clutch stays home
   */
  upshiftClutch?: { releaseS: number; homeS: number };
  /**
   * The up-shift cut (`upshiftCutS`) is the driver's foot off the pedal, a road car's: the throttle shuts as well as the
   * spark, so the engine slows on its overrun drag through the change. Without it, a race car's ignition cut: the
   * throttle stays open and only the spark goes
   */
  upshiftCutLift?: boolean;
  /**
   * A down-shift as the car's own gearbox and control unit make it, in place of an engine that is at the lower gear's
   * speed the moment the paddle is pulled. Times in s from the paddle
   */
  downshift?: {
    /** The box is between gears until here: the engine turns free of the wheels */
    neutralS: number;
    /**
     * The clutch starts home here (the later of this and `neutralS`) and is fully home at `clutchHomeS`, or as soon as
     * the engine turns at the wheels' speed
     */
    clutchReleaseS: number;
    clutchHomeS: number;
    /**
     * The throttle blip that lifts the free engine to the lower gear's speed (the control unit's, or a driver's heel and
     * toe): this much throttle, risen over `riseS`, held until the engine is there or the box is in gear. What it leaves,
     * the clutch takes up. Absent: the clutch takes it all
     */
    blip?: { level: number; riseS: number };
    /** A down-shift may land this far above the limiter (rpm); unset, it is refused from 200 rpm under it */
    overRevRpm?: number;
  };
  /**
   * The order the driver's paddles step through the gears by hand. Absent: a race car's sequential box, R-N-1-2…, first
   * out to neutral only near a standstill. 'motorcycle': a motorcycle's drum, neutral between first and second. From
   * neutral up is second and down first (down with the brake on at a standstill: reverse); from first up is second, or
   * neutral with the clutch pulled or at walking pace, and down stays in first; from second down is first, or neutral
   * with the clutch pulled or at walking pace; from reverse up is neutral. The automatic box, the AI and the touch
   * Drive / Reverse buttons go between first and second directly, as on every other car
   */
  pattern?: 'motorcycle';
  efficiency: number;
  gears: {
    redline_rpm: number;
    upshift_rpm: number;
    downshift_rpm: number;
    /**
     * Auto box on the brakes: click down a gear as soon as the lower gear's road rpm is under this, as a driver does
     * into a braking zone (absent: on the brakes too it waits for `downshift_rpm`)
     */
    brake_downshift_rpm?: number;
    /** Auto box: shift up by the engine through wheelspin (an open differential, see `AutoShiftSchedule.upshiftWhileSpinning`) */
    spin_upshift?: boolean;
  };
}

export interface ClutchData {
  maxTorqueNm: number;
  /** Auto-clutch: engine rpm where the clutch starts to bite and where it is fully closed */
  biteRpm: number;
  lockRpm: number;
  /**
   * Engine rpm the auto-clutch holds in first gear at full pedal: the bite window moves up to end there, so the engine
   * revs to where it has torque and the clutch slips until the wheels meet it, instead of closing on an engine near
   * its idle. Omitted = the window stays where it is
   */
  launchRpm?: number;
  /**
   * The car can't stall when it stops in gear on the driver's own clutch: a paddle-shift car's clutch actuator lets go
   * before the engine dies (anti-stall), a torque converter or a centrifugal clutch slips. The pedal still takes up the
   * drive for a launch. Absent (an H-pattern car with a pedal clutch): stopping in gear without the pedal stalls it
   */
  antiStall?: boolean;
}

/** `DifferentialSettingsUnits` */
export interface DifferentialSettingsUnits {
  /** Plate friction coefficient per face on power (ramp-LSD clamp gain) */
  power: number;
  /** Plate friction coefficient per face on coast */
  coast: number;
  /** Belleville preload (Nm) */
  preload: number;
  friction_faces: number;
  power_ramp_deg: number;
  coast_ramp_deg: number;
}

export interface DifferentialData {
  type: 'LSD_Ramp';
  settings: DifferentialSettingsUnits;
  /**
   * Torsional compliance of each rear halfshaft, diff side gear to hub with its CV joints: stiffness (Nm/rad) and damping
   * (Nm·s/rad). The driveline winds up against the tyres, and a throttle step rings at its shuffle frequency (the engine
   * on the shafts, √(2k / (r²·I_engine)) at overall ratio r). Absent: rigid shafts
   */
  halfshaft?: { stiffnessNmPerRad: number; dampingNmsPerRad: number };
  /**
   * Brake-operated diff lock of a road car's stability system: a brake torque (Nm) on the driven wheel that turns the
   * faster, growing from nothing at `deadZone` to all of it at `fullSpin` (how much faster than the other wheel it
   * turns: 1 = twice as fast), with its own numbers on the power and off it
   */
  brakeLock?: {
    power: { torqueNm: number; deadZone: number; fullSpin: number };
    coast: { torqueNm: number; deadZone: number; fullSpin: number };
  };
  /** Electronic diff: the coast locking (same units as `coast`) while braking, i.e. on corner entry; default `coast` */
  coastBraking?: number;
  /**
   * 2026 3-Phase Active Electronic Differential: Entry map on the brake, Exit / HiSpd map on the power or past
   * `hiSpdSwitchKmh`, Mid map between and at the apex; blended by the pedals and the steering, not switched
   */
  threePhase?: boolean;
  /** Default Entry coast locking dial (1..12, where locking = (level - 1) / 11; default 3 -> 18.2%) */
  diffEntryLevel?: number;
  /** Default Mid-corner apex locking dial (1..12; default 5 -> 36.4%) */
  diffMidLevel?: number;
  /** Default Exit / High-Speed power locking dial (1..12; default 5 -> 36.4%) */
  diffExitLevel?: number;
  /** High-speed stability threshold where the Exit/HiSpd lock engages whatever the pedals (km/h; default 250) */
  hiSpdSwitchKmh?: number;
}

/**
 * Four-wheel drive through a centre coupling (Assetto Corsa's AWD2 layout): the engine drives the primary axle
 * (`CarPhysicsConfig.drivenAxle`) through the clutch and `differential`, and a coupling on that axle's drive hands the
 * other axle torque as the primary axle's wheels run ahead of it: `rampNmPerRadS` per rad/s by which the primary axle's
 * mean wheel speed exceeds the secondary's, up to `maxTorqueNm`, both at the axles (rad/s of the wheels, Nm on the
 * axle). It works one way, in the drive direction while the engine drives (an electronically controlled clutch engaged
 * by the primary axle's wheelspin, as ATTESA E-TS): a secondary axle running ahead (its longer path round a corner, a
 * smaller rolling radius) gets nothing, and the coupling lets go off the throttle and on the brakes. The secondary axle
 * has its own differential
 */
export interface AwdData {
  centre: {
    rampNmPerRadS: number;
    maxTorqueNm: number;
    /**
     * The coupling's most torque in each forward gear (gear → Nm at the axles), where its controller locks it harder
     * in the low gears than the high ones (an Assetto Corsa car's ctrl_awd2.ini). Absent: `maxTorqueNm` in every gear
     */
    maxTorqueByGear?: LutPoints;
    /**
     * The most torque the coupling carries the other way off the throttle (Nm at the axles): with the primary axle's
     * wheels held back by the engine (a lift, a down-shift) and running behind the secondary's, it hands the secondary
     * axle that much of the engine braking at the same `rampNmPerRadS`, on the brakes too, so the primary axle's tyres
     * don't take all of it. Absent or 0: the coupling lets go off the throttle (it works one way only)
     */
    overrunTorqueNm?: number;
  };
  /** The secondary axle's differential: locking = preload + power / coast × the torque the coupling hands it */
  secondaryDiff: DifferentialSettingsUnits;
}

/**
 * An electric motor driving the axle the engine doesn't (a hybrid's electric front axle: Porsche's 918 Spyder, Honda's
 * NSX, an Assetto Corsa extension's `ers.ini [FRONT_MOTORS]`): its torque on that axle at full throttle against
 * the axle's wheel speed (`torqueLut`, rpm of the wheels → Nm on the axle, shared evenly by its two wheels, 0 where it
 * lets go, as the 918's front axle does at 265 km/h). It drives in the forward gears, by the throttle pedal, and eases
 * off as its wheels spin past the tyres' grip. A road hybrid's: no ration of energy a lap; with `battery`, as much as its
 * battery holds, else it never runs flat
 */
export interface EAxleData {
  torqueLut: LutPoints;
  battery?: EAxleBattery;
  /**
   * Torque vectoring by load (0..1, 0 or absent: none, the two wheels share it evenly): the left wheel's share is
   * 0.5 + vectoring × (its share of the two wheels' load − 0.5), so at 1 each wheel drives by the load on it, the loaded
   * outside wheel more in a corner. With both wheels in the air the axle doesn't drive. Assetto Corsa's
   * `[FRONT_MOTORS] FRONT_TORQUE_VECTORING_BIAS`
   */
  vectoring?: number;
}

/**
 * The peak power (W) of a torque table against rpm (rpm → Nm, straight between its points): where torque × speed is
 * highest, at a point or inside a segment
 */
export function lutPeakPowerW(lut: LutPoints): number {
  let best = 0;
  const powerW = (rpm: number, nm: number) => (Math.max(0, nm) * Math.max(0, rpm) * Math.PI) / 30;
  for (let i = 0; i < lut.length; i++) {
    const [r0, t0] = lut[i];
    best = Math.max(best, powerW(r0, t0));
    if (i === 0) continue;
    const [rp, tp] = lut[i - 1];
    if (r0 <= rp) continue;
    // torque = a + b·rpm along the segment: power ∝ a·rpm + b·rpm², highest at rpm = -a / 2b where b < 0
    const b = (t0 - tp) / (r0 - rp);
    const a = tp - b * rp;
    const r = b < 0 ? -a / (2 * b) : NaN;
    if (r > rp && r < r0) best = Math.max(best, powerW(r, a + b * r));
  }
  return best;
}

/**
 * The electric axle's battery, run as a road hybrid's sporting mode runs it (the 918 Spyder's Race Hybrid: charge
 * sustaining). It holds `dischargeS` seconds of the motors at their table's peak power (Assetto Corsa's
 * `[FRONT_MOTORS] DISCHARGE_TIME`), starts full, and pays for the power the motors deliver. It fills:
 * - under braking, the motors as generators taking the brakes' work up to 0.5 g of the car's deceleration (Porsche's
 *   figure for the 918), within their own table's torque at that speed and `engineChargeW`; blended with the brakes,
 *   so the car's braking is the same (nothing from a locked wheel);
 * - off full throttle, the engine charging through the motor at the crank (`engineChargeW`, the rear motor's peak
 *   power), as much as the pedal is short of full and not on the brakes.
 * 90 % of what is taken comes back. Over its last 2 % the axle's torque fades out. The older form of a hybrid's battery,
 * kept for cars converted before `ElectricDriveData`, which replaces it (a car with both runs the latter)
 */
export interface EAxleBattery {
  dischargeS: number;
  /** Power the engine charges it with through a motor at the crank, at a closed throttle (W); none without one */
  engineChargeW?: number;
}

/**
 * A hybrid's or an electric car's drive as its own controls run it, in place of the performance modes (a road hybrid, a
 * prototype or an electric car, rather than an F1 car under its rules). One battery, `ers.ERS_MAX_CHARGE` (J), that every
 * motor draws on and charges: the motor at the gearbox (`ers.torqueLut`, rpm → Nm; its coast drag `ers.coastLut`) and the
 * one on the other axle (`eAxle`), each delivering the share of its table that its delivery control asks for in the
 * driver's mode (`ElectricDriveMode`). The motors charge it:
 * - under braking, blended with the brakes: the brakes' work up to `regenMaxG` of deceleration, within the motors' power,
 *   the braking itself unchanged;
 * - off the throttle, the motor at the gearbox as its coast drag (`ers.coastLut`);
 * - in a mode that holds the charge, from the engine at part throttle (`ElectricDriveMode.engineChargeW`): a generator
 *   load the engine makes up (and burns fuel for, where the car's fuel follows the engine's work).
 * 90 % of what is taken comes back; the motors take from it the power they deliver, and ease off over its last 2 %. It is
 * full at the start, and counts against no lap's ration unless `deployPerLapJ` sets one
 */
export interface ElectricDriveData {
  /** The modes the driver chooses between (`ElectricDriveMode`), at least one */
  modes: ReadonlyArray<ElectricDriveMode>;
  /** The mode a car starts in (index into `modes`) */
  defaultMode: number;
  /** The energy the motors may take from the battery a lap (J, a race hybrid's ration); absent: none */
  deployPerLapJ?: number;
  /** An electric car: no engine runs, the motor at the gearbox drives the car alone (its rpm the engine's) */
  electricOnly?: boolean;
  /** The deceleration (g) up to which the motors take the brakes' work as charge; default 0.5 */
  regenMaxG?: number;
  /** The battery kept as Assetto Corsa keeps it (`ElectricDriveAccounting`), in place of the above; absent: as above */
  accounting?: ElectricDriveAccounting;
}

/**
 * A hybrid's battery kept as Assetto Corsa's ERS keeps it (a car converted from one), in place of the motors' power and
 * charging in `ElectricDriveData`: a share of full, 0..1, that `ers.ERS_MAX_CHARGE` (J) only scales for the HUD. Full at
 * the start, on a reset and at a pit stop.
 * - The motors' delivery shares (0..1) draw it down: each share empties it in its motor's discharge time at full
 *   delivery, at any speed or torque. On the step it runs out, both shares shrink to what was left.
 * - Short of full and in gear, it fills by the work of half the four brakes' torque and of the engine's overrun (its own
 *   engine braking, less any drive) at the gearbox's input speed, × `chargePerJ` × `recovery`; by a turbo's boost
 *   (`heatChargePerS`); and in a mode that holds the charge by the engine (`ElectricDriveMode.engineChargeW`: a mod's
 *   own, the importer gives such a battery none).
 * - The motor at the gearbox drags by its coast table (`ers.coastLut`) × `recovery`, through the clutch, as the throttle
 *   closes, short of full and in gear: engine braking, not charge. Each rear brake gives back `brakeRearCorrectionNm`
 *   × `recovery` × the gearing in the forward gears; with it the brakes are the game's hydraulic ones (a rear
 *   brake-by-wire doesn't also give way to the engine's braking).
 * - Both motors stop with the battery empty or a lap's `deployPerLapJ` (the work they deliver) spent, with the pit
 *   limiter on, and out of the forward gears; the one at the gearbox also at the limiter. With `buttonOverride` the push button asks both for all.
 */
export interface ElectricDriveAccounting {
  /** Seconds the motor at the gearbox empties a full battery in at full delivery (Assetto Corsa's `DISCHARGE_TIME`) */
  crankDischargeS: number;
  /** The same for the motor on the other axle (`[FRONT_MOTORS] DISCHARGE_TIME`); absent: it draws nothing */
  axleDischargeS?: number;
  /** Share of full a joule of braking or overrun work puts back at full recovery (`[KINETIC] CHARGE_K` × 0.001) */
  chargePerJ: number;
  /** The recovery (0..1) braking and the engine's overrun charge by and the coast drag works at; default 0.5 */
  recovery?: number;
  /** Nm each rear brake gives back a unit of gearing at full recovery (`BRAKE_REAR_CORRECTION`); absent: none */
  brakeRearCorrectionNm?: number;
  /** Share of full a second a turbo's full boost puts back (`[HEAT] CHARGE_K`); absent: none */
  heatChargePerS?: number;
  /** The push button asks both motors for their all, and stops the turbo's charging while held (`HAS_BUTTON_OVERRIDE`) */
  buttonOverride?: boolean;
  /**
   * A KERS's (kers.ini): only braking fills it, in any gear (not the engine's overrun), and only with the driven
   * wheels turning at 3 rad/s or more
   */
  brakeChargeOnly?: boolean;
  /** The AI holds the push button (`buttonOverride`) where the next braking is over 100 m away, below the top two gears */
  aiButton?: boolean;
}

/** One of a hybrid's modes (`ElectricDriveData`): what each motor delivers in it, and whether the engine charges */
export interface ElectricDriveMode {
  /** Its name, as the driver reads it (Race Hybrid, Hot Lap…) */
  name: string;
  /** The share (0..1) of the torque of the motor at the gearbox that it delivers (`DeliveryControl`); absent: none */
  crank?: DeliveryControl;
  /** The same for the motor on the other axle (`eAxle`); absent: none */
  axle?: DeliveryControl;
  /**
   * The power the engine charges the battery with through the motor at the gearbox at part throttle (W): a mode that
   * holds the charge. Below `holdCharge` the engine charges at part throttle before the motor deploys there, and the
   * motors deliver less, down to nothing half the battery below it, so the charge settles where what they deliver meets
   * what comes back; above it the engine charges only where the mode leaves the motor idle, up to full. Absent or 0: a
   * mode that spends the battery, charged only by braking and lifting
   */
  engineChargeW?: number;
  /** The charge (0..1) a mode that holds it keeps the battery at (`engineChargeW`); default 0.8 */
  holdCharge?: number;
}

/** What a delivery control reads (`DeliveryStage.input`) */
export type DeliveryInput =
  | 'throttle'
  | 'brake'
  | 'gear'
  | 'speedKmh'
  | 'rpm'
  | 'slipRatioMax'
  | 'slipRatioAvg'
  | 'latG'
  | 'steer'
  | 'oversteer'
  | 'frontSlipAngleMax'
  | 'frontSlipAngleAvg'
  | 'rearSlipAngleMax'
  | 'rearSlipAngleAvg'
  | 'rearSpeedRatio'
  | 'none';

export const DELIVERY_INPUTS: ReadonlySet<DeliveryInput> = new Set<DeliveryInput>([
  'throttle',
  'brake',
  'gear',
  'speedKmh',
  'rpm',
  'slipRatioMax',
  'slipRatioAvg',
  'latG',
  'steer',
  'oversteer',
  'frontSlipAngleMax',
  'frontSlipAngleAvg',
  'rearSlipAngleMax',
  'rearSlipAngleAvg',
  'rearSpeedRatio',
  'none',
]);

/**
 * A motor's delivery control, as Assetto Corsa's ERS controllers are written: stages taken in turn, each a table of one
 * input (`DeliveryStage`) added to or multiplying the value so far (from 0), which its limits then hold. The result,
 * held to 0..1, is the share of the motor's torque table it delivers
 */
export type DeliveryControl = ReadonlyArray<DeliveryStage>;

export interface DeliveryStage {
  input: DeliveryInput;
  /** Added to the value so far, or multiplying it */
  combine: 'add' | 'mult';
  /**
   * input → value. The pedals 0..1; the driven wheels' slip ratios (their most and their mean, signed); slip angles in
   * degrees (an axle's mean signed, its most by size); the oversteer (the rear axle's mean slip angle by size past the
   * front's) in degrees; g sideways in g, by size; the steering −1..1; the rear wheels' speed over the front's (0 with
   * the front still); `none` reads 0 (the table's value at 0: a constant)
   */
  lut: LutPoints;
  /** The value so far is held between these */
  min: number;
  max: number;
  /**
   * The table's value follows its input with this time constant (s), from 0 when the mode is chosen, and takes it at once
   * within 0.001 of it; absent: at once
   */
  filterS?: number;
}

export interface BrakesData {
  /** Brake torque at full pedal before the bias split (Nm per wheel pair-equivalent) */
  maxTorqueNm: number;
  /**
   * Rear brake-by-wire: rear friction yields to the engine / MGU-K braking already on the rear axle (F1).
   * false = conventional hydraulic brakes. Default true.
   */
  brakeByWire?: boolean;
  /** Base front bias (0..1) */
  front_bias: number;
  /** Handbrake: brake torque on each rear wheel at full pull (Nm), outside the pedal's bias and ABS. Absent: none */
  handbrakeTorqueNm?: number;
  /** One EBB step moves the bias this much (0..1) */
  ebbStep: number;
  /**
   * Disc / pad material for the brake thermal model and pad μ(T): F1 carbon-carbon (`'carbon-ceramic'`, the default),
   * prototype carbon-carbon with its weak cold bite (`'endurance-carbon'`), or iron discs (`'endurance-steel'`)
   */
  discMaterial?: 'carbon-ceramic' | 'endurance-carbon' | 'endurance-steel';
  /**
   * The pads' friction against disc temperature (°C → share of `maxTorqueNm`, linear between points, held past the
   * ends), in place of the material's built-in curve. Pad glazing still acts on top. Absent: the material's curve
   */
  padMuCurve?: LutPoints;
  /** Disc temperature the car starts and restarts with (°C), and on a rolling start; default 380 */
  discStartTempC?: number;
  /**
   * Disc temperature leaving the garage on a cold start (°C): the full realism level starts a car with this from the
   * pits or a standing grid it reached from the garage. Absent: the car always starts at `discStartTempC`
   */
  garageDiscTempC?: number;
  /** New disc thickness, front and rear (mm); the discs lose heat capacity as they wear thinner. Default the material's */
  discThicknessMm?: { front: number; rear: number };
  /**
   * The cooling air the rear discs get against the front's (0..1), on top of the garage's duct setting: rear ducts
   * blanked down on a car whose MGU-K takes most of the rear axle's braking, so the rear discs keep the heat of the
   * little work left to them. Absent: 1, the front's airflow
   */
  rearDuctShare?: number;
  /**
   * The cooling air both axles' discs get against the material's own ducts (0..1, on top of the garage's duct setting
   * and `rearDuctShare`): a car with smaller ducts than the ones the material's model is set for, so its discs run in
   * the temperature range its pads are made for. Absent: 1
   */
  ductShare?: number;
  /**
   * Brake-by-wire migration: the bias moves forward by `amount` at full pedal, starting at `rampStart` of the pedal
   * travel (BRAKE_MIGRATION + BMIG_RAMP), along the pedal's share past the ramp raised to `exponent` (default 1, a
   * straight line; above 1 the shift comes off early as the driver releases into the corner). Default 0.015 from the
   * first of the travel
   */
  migration?: { amount: number; rampStart: number; exponent?: number };
}

// ---------------------------------------------------------------------------
// Suspension (`SuspensionsData`)
// ---------------------------------------------------------------------------

/** `DamperSettingsUnits` (wheel-rate damping, Ns/m) */
export interface DamperSettingsUnits {
  slow_bump: number;
  fast_bump: number;
  slow_rebound: number;
  fast_rebound: number;
}

/** `DamperControllerData`: base corner damper plus the heave / roll / pitch mode dampers */
export interface DamperControllerData {
  base: DamperSettingsUnits;
  heave: DamperSettingsUnits;
  roll: DamperSettingsUnits;
  pitch: DamperSettingsUnits;
  /** Slow/fast knee (m/s) */
  fastThresholdMs: number;
  /** Rebound slow/fast knee of the base damper (m/s); default `fastThresholdMs` */
  fastReboundThresholdMs?: number;
  /** The heave damper's own bump and rebound knees (m/s); default the base damper's */
  heaveFastThresholdMs?: number;
  heaveFastReboundThresholdMs?: number;
}

/**
 * `BumpStopSettingsUnits`: a microcellular urethane bump rubber. Its force is elastic (rate, progression) plus a
 * damping that grows the deeper it is squeezed; coming back out it gives back only part of its elastic force and of
 * that damping (the rubber's hysteresis loop), so a car bouncing off a kerb on its stops loses energy each time instead
 * of being thrown back up
 */
export interface BumpStopSettingsUnits {
  /** Free travel from static ride height to bump-rubber contact (m), before any corner packer */
  range: number;
  /** Bump-rubber rate at the wheel (N/m), progressive with `progression` */
  rate: number;
  /** Extra rate per metre of rubber compression (N/m²) */
  progression: number;
  /** A second stop further up the travel (m from static ride) adding its own rate (N/m at the wheel) */
  hardStop?: { range: number; rate: number };
  /** Packer shims on the damper shaft taking free travel off `range` (m); the garage adds its own. Default 0 */
  packerGap?: number;
  /** Damping in the rubber at contact (Ns/m at the wheel); default 2400 */
  damper?: number;
  /** Damping added per metre the rubber is squeezed (Ns/m²); default 60 000 */
  risingDamper?: number;
  /** Share of the elastic force the rubber gives back while extending (0.2..1); default 0.55 */
  reboundElasticShare?: number;
  /** Share of its damping it keeps while extending (0..0.5); default 0.15 */
  reboundDamperShare?: number;
}

/** `SuspensionSettingUnits` */
export interface SuspensionSettingUnits {
  /** Main spring rate at the wheel (N/m) */
  wheel_rate: number;
  /** Helper spring rate in series with the main spring (N/m) */
  helper_rate: number;
  /** Helper travel before it goes coil-bound (m) */
  helper_range: number;
  /**
   * Extra rate per metre of the spring's own compression (N/m², at the wheel), as the heave element's: force =
   * (wheel_rate + this · x) · x, x its compression from free length (its static preload plus the travel from static
   * ride). A garage spring change scales `wheel_rate` only. Absent: linear. Not read with a helper spring
   */
  progressiveRate?: number;
}

/** Third (heave) element on the axle */
export interface HeaveSpringData {
  /** Rate at the wheel per unit axle heave (N/m) */
  rate: number;
  /**
   * Heave travel before the element engages (m). 0: in contact at static ride height, where it carries its rate's share
   * of the weight (a preloaded coilover), so its rate runs on into droop
   */
  gap: number;
  /** Packer: rate added once heave exceeds `packerGap` (N/m) */
  packerGap: number;
  packerRate: number;
  /** Extra rate per metre of the element's own compression (N/m²): force = (rate + this · x) · x. Absent: linear */
  progressiveRate?: number;
}

/** `SuspensionGeometryData` + the axle's setup values */
export interface AxleSuspensionData {
  type: SuspensionTypeEnum;
  actuation: 'pull_rod' | 'push_rod';
  /** `BasicSuspensionData.staticCamber` (deg, negative = top inward) */
  staticCamber: number;
  /**
   * Kinematic camber change with bump at static (deg per m of compression): what `hardpoints` give, for reference (the
   * physics solves the camber from the hardpoints; the verify suites check the two agree)
   */
  camberGainKinematic: number;
  springs: SuspensionSettingUnits;
  heave: HeaveSpringData;
  bumpStop: BumpStopSettingsUnits;
  /** Rebound travel from static to the droop limiter (m) */
  droopTravel: number;
  /**
   * Kinematic roll-centre height above the ground at static (m): what `hardpoints` give, for reference (the tyre forces
   * reach the body through the solved link geometry; the verify suites check the two agree)
   */
  rollCentreHeight: number;
  /** Anti-roll bar rate at the wheel (`MechanicalBalanceUnits.arbs`, N/m) */
  arb: number;
  /** The garage may disconnect this anti-roll bar altogether (0 N/m), below its softest blade setting */
  allowNoArb?: boolean;
  /**
   * How fast the spring's and damper's leverage over the wheel grows with bump (per m of wheel travel, 1 at static):
   * a pushrod or pullrod rocker's rising rate, the wheel rate × leverage² and the damper's force × leverage at a shaft
   * speed × leverage. 0: a coilover whose leverage stays put. Default by `actuation`: 1.35 pullrod, 1.15 pushrod
   */
  rockerProgressivityPerM?: number;
  /**
   * Steering lifts the body (front axle only): as each upright turns about its kingpin, the wheel centre's drop that
   * the kingpin's inclination and caster give it (`CornerKinematicsState.steerHubDropM`) goes into that corner's travel,
   * so the corner rises on the road and the chassis carries the weight across its diagonal. A kart turns on it: with
   * its long spindles the inside front pushes down and the inside rear wheel lifts, letting the solid axle turn.
   * Absent: the wheel centre keeps its height as the wheel turns (every other car, whose short spindles make it small)
   */
  steerJacking?: boolean;
  /**
   * 3D wishbone + steering link pickup coordinates `[x_inboard, y_up, z_fwd]` from the wheel center (m):
   * `[WBCAR_TOP_FRONT, WBCAR_TOP_REAR, WBCAR_BOTTOM_FRONT, WBCAR_BOTTOM_REAR, WBTYRE_TOP, WBTYRE_BOTTOM, WBCAR_STEER?, WBTYRE_STEER?]`
   */
  hardpoints?: ReadonlyArray<readonly [number, number, number]>;
  /**
   * Elastokinematic camber compliance under lateral force Fy (deg/kN, + = loaded outer wheel loses negative camber
   * as upright and bushings deflect; filtered at 15 ms). Absent: 0 (rigid).
   */
  camberComplianceDegPerKN?: number;
  /**
   * Rear lateral toe compliance under cornering force Fy (deg/kN, + = rear wheels steer into the turn / outer wheel
   * toes in for stabilizing compliance understeer; filtered at 15 ms). Ignored on front axles. Absent: 0 (rigid).
   */
  latToeComplianceDegPerKN?: number;
  /**
   * Rear longitudinal toe compliance under braking / traction Fx (deg/kN, + = toes out under braking Fx < 0 and toes
   * in under drive Fx > 0; filtered at 15 ms). Ignored on front axles. Absent: 0 (rigid).
   */
  longToeComplianceDegPerKN?: number;
}

export interface SuspensionsData {
  front: AxleSuspensionData;
  rear: AxleSuspensionData;
  dampers_controller: { front: DamperControllerData; rear: DamperControllerData };
}

// ---------------------------------------------------------------------------
// Aero (`AeroData`, `WingData`)
// ---------------------------------------------------------------------------

export interface WingData {
  name: 'FRONT_WING' | 'VENTURI_FLOOR' | 'REAR_WING';
  /** Reference area (m²): CL·area and CD·area are the force coefficients */
  area: number;
  /** Longitudinal centre of pressure from the CG (m, + = forward) */
  positionZ: number;
  /** Setup angle of attack (deg); body rake is added at run time */
  angleDeg: number;
  /** Ride height that drives the ground-height LUTs */
  heightRef: 'front' | 'rear' | 'mean';
  /** Lift coefficient vs angle of attack (deg → CL, + = downforce) */
  lutAOA_CL: LutPoints;
  lutAOA_CD: LutPoints;
  /** Ground-height multipliers (ride height m → ×) */
  lutGH_CL_mult: LutPoints;
  lutGH_CD_mult: LutPoints;
  /** DRS multipliers on this element (only the rear wing has a flap) */
  drs?: { clMult: number; cdMult: number };
  /**
   * Body yaw (air slip angle, |deg|) → CL / CD multipliers on this element: a wing working in the body's wake loses
   * load when the car slides. Absent = no yaw sensitivity (the map-aero cars carry theirs in `rhMap.yawCl`).
   */
  lutYaw_CL_mult?: LutPoints;
  lutYaw_CD_mult?: LutPoints;
  /**
   * Height of this element's drag above the CG, body frame (m). When any element has one, the total drag acts at the
   * height its parts give it as they stand (flaps open or shut, ride heights, yaw), with the bodywork's drag at
   * `AeroData.dragCentreY` and an element without a height there too. Absent on every element: all the drag at
   * `dragCentreY`
   */
  dragY?: number;
}

/** `ZoneData_DRSZone` (fractions of a lap) */
export interface ZoneData_DRSZone {
  id: string;
  detection: number;
  start: number;
  end: number;
}

export interface AeroData {
  /** Bodywork (non-wing) lift coefficient × area at each axle (m², + = downforce) */
  front_lift: number;
  rear_lift: number;
  /** Bodywork drag coefficient × area (m²) */
  drag: number;
  /**
   * Height of the total drag's line of action above the CG, body frame (m). Wings, wheels and body each drag at their
   * own height, so the sum pitches the car (nose up when it acts above the CG). Absent: through the CG, no pitch moment.
   * Set it for wing-element aero; a ride-height map whose balance is an axle split already carries the drag's moment.
   * With `WingData.dragY` on the elements it is the height of the bodywork's drag alone
   */
  dragCentreY?: number;
  wings: WingData[];
  /**
   * The wings' and the body's lift act square to the air's flow past the car, in the plane of the flow and the body's
   * up axis, as a wind tunnel's lift does. Absent: along the body's up axis, so a car pitched nose-down at speed tips
   * part of its downforce back against its travel, drag its CD·A does not hold (`applyAero`'s path; a ride-height map
   * acts at the axles as before)
   */
  liftNormalToAir?: boolean;
  /** `AeroSettingsUnits.front_target_height` / `rear_target_height`: static floor heights (m) */
  front_target_height: number;
  rear_target_height: number;
  /** Floor reference plane below the CG in the body frame (m) */
  floorOffsetY: number;
  /**
   * The plank's skid surface in the body frame (m): its height and its front and rear ends (z, + forward). Absent,
   * the skids sit on the floor reference plane under the axles.
   */
  plank?: { y: number; frontZ: number; rearZ: number };
  /**
   * The skid block's contact and wear (`ExponentialPlankData`). Absent: a stiff linear contact that never wears
   */
  plankPhysics?: ExponentialPlankData;
  /**
   * The plank's outline, probed against the road and its texture once a physics step for the floor sparks
   * (`PlankContactTelemetry.outline`). Read-only: the plank's force still comes from `plank` (or the floor plane at the
   * axles), so the physics is the same with or without it. Absent: no outline in the telemetry
   */
  plankOutline?: PlankOutlineData;
  /**
   * What the garage's brake ducts and radiator opening cost in drag and downforce (`AeroCoolingCouplingData`). Absent:
   * they change the cooling alone
   */
  cooling?: AeroCoolingCouplingData;
  /**
   * How hard this car's aero feels another car's wake (`AeroWakeCarSensitivity`), as multipliers on the wake's
   * downforce losses and the damage's drag. Absent: 1 on each
   */
  wakeSensitivity?: AeroWakeCarSensitivity;
  /**
   * On the drag a tow saves this car (aero-wake.ts `TOW_DRAG_CUT`, an open-wheeler's): ≈ 1.15 for a closed body, which
   * loses more of its drag in another car's wake. Absent: 1
   */
  towDragMult?: number;
  /** DRS flap travel time (s) */
  drsTransitionS: number;
  /** DRS closes when the throttle falls below this (a lift), as well as on the brake */
  drsCloseThrottle: number;
  /** Air density (kg/m³) */
  airDensity: number;
  /**
   * 2D ride-height aero map (`MAP_CL_RH` / `MAP_CD_RH` / `MAP_BALANCE_RH`): when present the body's downforce, drag and
   * balance come from it, and `wings` only add their angle-dependent offsets on top
   */
  rhMap?: AeroRideHeightMap;
  /**
   * Aerodynamic side-force slope × reference area d(Cy·A)/dβ at small sideslip (m²/rad). Drives lateral crosswind
   * push and high-speed sideslip resistance. Absent: derived from wheelbase and bodywork drag area.
   */
  sideForceSlopeArea?: number;
  /**
   * Longitudinal centre of pressure of aerodynamic side force from the CG (m, + forward, − rearward).
   * Rear-biased (< 0) on cars with rear wing endplates, engine covers, or dorsal shark fins for weathercock
   * yaw stability. Absent: derived from wheelbase and aero layout.
   */
  sideForcePosZ?: number;
}

/**
 * Drag and downforce of the cooling openings, per garage step away from the baseline (brake duct step 3, the
 * radiator's baseline tape): an open duct spills the wheel arch's low pressure and drags more, a taped-up radiator
 * drags less. The radiator's downforce change splits 65 / 35 front / rear
 */
export interface AeroCoolingCouplingData {
  /** CD·A per front brake duct step (m²) */
  brakeDuctFrontCdAPerStep: number;
  /** CL·A per front brake duct step (m², + = downforce) */
  brakeDuctFrontClAPerStep: number;
  brakeDuctRearCdAPerStep: number;
  brakeDuctRearClAPerStep: number;
  /** CD·A per radiator opening step (m²) */
  radiatorCdAPerStep: number;
  /** CL·A per radiator opening step (m², + = downforce) */
  radiatorClAPerStep: number;
}

/** Multipliers on the wake's effects on this car (1 = the wake model as it stands); the tow's is `towDragMult` */
export interface AeroWakeCarSensitivity {
  /**
   * On the drag the aero damage adds (car-damage.ts). It once scaled the tow's drag saving too, and keeps the value it
   * had then, so a damaged car's laps (practice damage in a time trial) stay as they were
   */
  damageDragMult: number;
  /** On the front's downforce loss */
  frontLiftWakeMult: number;
  /** On the rear's (underbody and diffuser) downforce loss: a ground-effect car loses more in dirty air */
  diffuserDraftLiftMult: number;
}

/**
 * The plank's outline in the body frame (m: x left, z forward, from the CG), for the read-only probe of
 * `AeroData.plankOutline`: its underside's height and the points along it, each on a metal skid or on the plank's own
 * material. At most `PLANK_OUTLINE_MAX` (plank-contact.ts) points
 */
export interface PlankOutlineData {
  y: number;
  points: ReadonlyArray<{ x: number; z: number; skid: boolean }>;
}

/**
 * A skid block that stiffens as it is pressed into the road (the resin, then the car's structure behind it) and wears
 * with the work it slides against the road: k_lin·δ + (k_exp / β)(e^{βδ} − 1), the exponential capped at 25 mm
 */
export interface ExponentialPlankData {
  /** Linear stiffness (N/m) */
  kLinearNm: number;
  /** Exponential stiffness at contact (N/m) */
  kExpNm: number;
  /** Exponential growth (1/m) */
  betaPerM: number;
  /** Contact damping (Ns/m) */
  dampNsPerM: number;
  /** Sliding friction against the road */
  frictionMu: number;
  /** New skid thickness above the wear limit (mm) */
  initialWearMarginMm: number;
  /** Wear per MJ of sliding work (mm/MJ) */
  wearMmPerMJ: number;
}

/** 2D ride-height aero map: coefficients × area, scaled by 2D ride-height tables and by roll / yaw */
export interface AeroRideHeightMap {
  /** CL·A and CD·A (m²) the tables multiply */
  clA: number;
  cdA: number;
  /** Ride-height pickups below the CG in the body frame (m), at the axles; the tables read their ground clearance */
  frontPickupY: number;
  rearPickupY: number;
  /** Table axes (m): rows are the rear ride height, columns the front */
  rearRh: number[];
  frontRh: number[];
  /** [row][col] multipliers on CL·A and CD·A, and the front share of the downforce */
  cl: number[][];
  cd: number[][];
  balance: number[][];
  /** Body roll (deg) → CL / CD multipliers and balance offset */
  rollCl: LutPoints;
  rollCd: LutPoints;
  rollBalance: LutPoints;
  /** Body yaw (slip, deg) → CL / CD multipliers and balance offset */
  yawCl: LutPoints;
  yawCd: LutPoints;
  yawBalance: LutPoints;
  /** First-order lags on the front / rear downforce and the drag (s) */
  frontDelayS: number;
  rearDelayS: number;
  dragDelayS: number;
  /** Active aero (straight-line mode) at full open: CL·A change at each axle and CD·A change (m², negative) */
  activeAero: { dClAFront: number; dClARear: number; dCdA: number };
}

// ---------------------------------------------------------------------------
// Tyres (`TyresCompoundData`)
// ---------------------------------------------------------------------------

export interface TyreGeometry {
  /** Section width (m) */
  width: number;
  /** Unloaded radius (m) */
  radius: number;
  rimRadius: number;
  /** Vertical-rate multiplier on `pressureSpringCurve` for this axle */
  verticalRateScale: number;
  /**
   * Growth of the free radius with spin (m per rad/s): the belt stretches as the wheel turns faster, which lifts the car
   * and lengthens its gearing at speed. Absent: the model's own small growth, on the steering arms only
   */
  radiusGrowthPerRadS?: number;
}

/** Peak slip angle used when `friction_limit_angle` is unset or 0 (deg) */
export const DEFAULT_FRICTION_LIMIT_ANGLE_DEG = 7.5;

/**
 * `TyresModelData`: load-sensitive normalized-slip tyre parameters with combined-slip cross terms
 * and past-peak falloff.
 */
export interface TyresModelData {
  /** Reference friction coefficients at `Fz0` (lateral / longitudinal) */
  Dy0: number;
  Dx0: number;
  /** Load-sensitivity exponents: μ ∝ (Fz / Fz0)^(exp − 1) */
  lsExpY: number;
  lsExpX: number;
  /**
   * Reference load (N) for the front section width. Without a `rearOverride.modelData.Fz0` the rear's scales with
   * its width: load sensitivity follows contact pressure, so a wider tyre at the same load keeps more μ
   */
  Fz0: number;
  /**
   * Slip angle at peak lateral force at `Fz0` (deg); `DEFAULT_FRICTION_LIMIT_ANGLE_DEG` when unset or 0. With the peak
   * μ at Fz0 it fixes the cornering stiffness there; away from Fz0 the stiffness follows `pKy2` and the peak slip
   * angle follows from the two
   */
  friction_limit_angle?: number;
  /**
   * Pacejka MF pKy2: cornering stiffness saturates with load as Kyα ∝ sin(2·atan(Fz / (pKy2·Fz0))), peaking at
   * Fz = pKy2·Fz0. The lateral relaxation length follows the stiffness (σ = Kyα / lateral carcass stiffness)
   */
  pKy2: number;
  /** Slip ratio at peak longitudinal force */
  slip_ratio_limit: number;
  /**
   * Enables the asymmetric cross-axis shift / scale terms below. Either way the combined force is the pure-slip curve
   * at the normalised slip vector's length, split along it, so it stays inside the μx / μy friction ellipse
   */
  new_combined: boolean;
  /** Longitudinal slip: s_x·(1 − fx_scale_SA·min(1, |s_y|)) + fx_shift_SA·s_y */
  fx_shift_SA: number;
  fx_scale_SA: number;
  /** Lateral slip: s_y·(1 − fy_scale_SR·min(1, |s_x|)) + fy_shift_SR·s_x */
  fy_shift_SR: number;
  fy_scale_SR: number;
  /**
   * Past-peak shape. false: the Magic Formula curve is fitted so the force at 3 × peak slip is
   * `falloff_level`. true: the curve follows the Magic Formula to the peak, then decays as
   * falloff_level + (1 − falloff_level)·exp(−falloff_slope·(s − 1)²).
   */
  use_slip_falloff: boolean;
  /** High-slip force as a fraction of the peak */
  falloff_level: number;
  /** Decay rate past the peak (per unit (s − 1)²), used with `use_slip_falloff` */
  falloff_slope: number;
  /** Carcass relaxation lengths (m); the lateral one at `Fz0` (it scales with the cornering stiffness, see `pKy2`) */
  relaxationLengthX: number;
  relaxationLengthY: number;
  /** Rolling-resistance coefficient at walking speed */
  rollingResistance: number;
  /**
   * Its growth with speed, per (m/s)²: f = rollingResistance + rollingResistanceSpeedSq·v², the standard tyre form (the
   * carcass's hysteresis work per second rises with the deflection rate). Absent: 0, no speed term
   */
  rollingResistanceSpeedSq?: number;
  /**
   * Its growth with slip: × (1 + this × the combined slip over the peak slip), on a rolling wheel. A tyre working at
   * its limit scrubs: a street tyre several times its free-rolling drag, a racing slick a few per cent. Absent: 0
   */
  rollingResistanceSlipGain?: number;
  /**
   * The combined slip (over the peak slip) past which the scrub term above grows no further: 1 holds it at its value at
   * the peak, so a slide drags no more than a tyre at its limit. Absent: 3
   */
  rollingResistanceSlipMax?: number;
  /** Radial damping (Ns/m) */
  verticalDamping: number;
  /**
   * Pneumatic trail at zero slip as a share of the contact patch's half-length (it shrinks to nothing at the peak slip).
   * Absent: a third, the brush model's under a parabolic pressure
   */
  trailShare?: number;
  /**
   * Tabulated load sensitivity (DY_CURVE / DX_CURVE): vertical load (N) → peak μ. When set it replaces
   * `Dy0`·(Fz/Fz0)^(lsExp−1) for that axis; Fz0 / lsExp then only matter to code that reads them directly
   */
  dyCurve?: LutPoints;
  dxCurve?: LutPoints;
  /**
   * Force curve family (see `brush-tyre.ts`). 'magic' (default): sin(C·atan(B·s)) to the peak and the falloff above.
   * 'brush': the brush model's cubic to the peak, so the cornering stiffness is 3 × the peak force over the peak slip,
   * then a gentle decay toward `falloff_level` (`falloff_slope` per unit of slip past the peak; none without
   * `use_slip_falloff`). A brush tyre also works on the theoretical slips (κ / (1 + κ), tan α / (1 + κ)), takes camber
   * as a slip-angle shift of sin γ × `camberGain`, moves its peak slip with load, grip and pressure by the fields
   * below, and lags by twice its relaxation length at small slip. `pKy2` and `slip_ratio_limit` are then unused
   * (the limit only when `longStiffnessMult` is given)
   */
  curve?: 'magic' | 'brush';
  /** 'brush': a fuller rising branch, the cubic plus this × 3s(1 − s)² (0: the plain cubic) */
  curveFullness?: number;
  /**
   * 'brush': growth of the peak slip angle with load. The angle at twice the reference load is (1 + this) × the angle
   * at the reference load, and the peak slip is linear in load between and beyond. May be negative
   */
  peakSlipLoadGain?: number;
  /** 'brush': the reference load of `peakSlipLoadGain` (N); default the tyre's Fz0 */
  peakSlipLoadRefN?: number;
  /** 'brush': the peak slip divides by 1 + this × (pressure / optimal pressure − 1): a softer tyre peaks later */
  peakSlipPressureGain?: number;
  /** 'brush': exponent of the combined slip, (|s_x|^p + |s_y|^p)^(1/p); 2 (default) is the friction circle */
  combinedExponent?: number;
  /**
   * 'brush': longitudinal over lateral slip stiffness, so the longitudinal force peaks at the peak slip over this.
   * Absent: taken from `slip_ratio_limit` at Fz0
   */
  longStiffnessMult?: number;
  /** 'brush': grip lost to sliding speed, μ ÷ (1 + this × sliding speed in m/s) */
  speedSensitivity?: number;
  /** BRAKE_DX_MOD: longitudinal μ × (1 + brakeDxMod) while the tyre is braking (negative slip ratio) */
  brakeDxMod?: number;
}

/** `TyresThermalPatchData` + the lumped 2-node thermal model */
export interface TyresThermalPatchData {
  /** Surface temperature (°C) → grip multiplier (peak is the compound's peak grip) */
  thermalPerformanceCurve: LutPoints;
  /** Optimal surface window (°C), for the UI */
  optimalTempC: [number, number];
  /** Heat capacities (J/K) */
  surfaceHeatCapacity: number;
  coreHeatCapacity: number;
  /** Share of sliding power that heats the tread surface */
  slipHeatShare: number;
  /**
   * Rolling hysteresis power coefficient (W per N per m/s): the share of the load that the rolling tyre turns into
   * heat in its carcass. A tyre's rolling resistance is that loss, so it sits near the rolling-resistance coefficient
   */
  hysteresis: number;
  /** Surface → core conductance (W/K) */
  surfaceToCore: number;
  /**
   * Convective cooling: G = g0 + g1·v (W/K) for surface and core. The surface's may add a third term, g2·v² (W/K per
   * (m/s)²), for a tread whose air cooling grows with the square of its speed
   */
  surfaceCooling: [number, number] | [number, number, number];
  coreCooling: [number, number];
  /**
   * The sliding heat taken from the grip the tyre could give rather than the force it gives: its peak force at this
   * load (μ × load, every grip factor in) × its sliding speed, so a tyre sliding below its peak heats as one at it.
   * Absent: the force it gives × its sliding speed
   */
  slipHeatAtPeak?: boolean;
  /**
   * Rolling heat made in the tread surface (W per N per m/s, × the same pressure factor as `hysteresis`), on top of
   * `hysteresis`'s in the bulk and liner. Absent: none
   */
  surfaceHysteresis?: number;
  /** The tread surface's conductance to the road under it (W/K at the front tyre's size). Absent: the shared 30 */
  roadConductance?: number;
  /**
   * Shift of the contact pressure onto the inner strip per radian of camber leaning toward the car, which moves the
   * heat and the grip temperature across the strips. Absent: the shared 6.5
   */
  stripCamberShift?: number;
  /** Vertical-rate change per °C of core temperature away from the reference */
  thermalVerticalK: number;
  thermalVerticalRefC: number;
  /**
   * A brush tyre's slow tread condition (GRAIN_* / BLISTER_* of its data): worked below the temperature where its grip
   * curve first reaches its peak the tread grains, above the last it blisters, each at `gain` × slip^`gamma` × rolling
   * speed × the degrees past the threshold. Graining softens the tyre (it peaks later) and wears off with rolling;
   * blisters cost grip and stay. Both take many laps. Absent: a brush tyre neither grains nor blisters.
   * `wearOffWithSlip`: the graining wears off only as the tread slides, with the same slip^`grainGamma` it grows by, so
   * a grained tyre does not clean up on a straight. Absent: it wears off with rolling alone
   */
  tread?: { grainGain: number; grainGamma: number; blisterGain: number; blisterGamma: number; wearOffWithSlip?: boolean };
  /**
   * Inflation pressure in the tyre, with p = pressure / optimal − 1: the sliding heat × (1 − `slipGain` × p), the rolling
   * heat × the rolling-resistance factor of `TyresPressureData.pressureRollingGain` (a soft tyre flexes more and heats
   * more), and the middle strip's share of the contact pressure + `crownGain` × p (an over-inflated tyre runs on its
   * crown, an under-inflated one on its shoulders), which moves both the heat and the grip across the strips. Absent:
   * pressure moves neither
   */
  pressureHeat?: { slipGain: number; crownGain: number };
  /**
   * The third rubber layer: each band is a tread surface over the tread's bulk (subsurface) over the carcass liner the
   * inflation gas touches. Heat capacity of the bulk layer (J/K at the front tyre's size), on top of the liner's
   * `coreHeatCapacity`. Absent: 0.62 × `coreHeatCapacity`
   */
  subsurfaceHeatCapacity?: number;
  /** Surface → bulk conductance (W/K); absent: 2.2 × `surfaceToCore` */
  surfaceToSubsurfaceTransfer?: number;
  /** Bulk → liner conductance (W/K); absent: 1.4 × `surfaceToCore` */
  subsurfaceToCoreTransfer?: number;
  /** Share of the sliding heat taken into the tyre that lands in the bulk rather than the flash surface; default 0.22 */
  frictionHeatToSubsurface?: number;
  /** Share of the rolling (hysteresis) heat made in the bulk rather than the liner; default 0.6 */
  rollingHeatToSubsurface?: number;
  /**
   * Optional override for dry-road viscoelastic overheating sensitivity (0 = off, ~1.0 = racing slick, ~0.5 = street).
   * Absent: derived from the compound's grip level, thermal mass, and rain traits (`dryOverheatSensitivityForCompound`)
   */
  dryOverheatSensitivity?: number;
  /**
   * The wheel rim and the inflation gas (`RimGasCavityThermalData`): the gas warmed by the carcass liner and by the rim
   * the brake disc heats. Absent (or any value absent): typical 18" racing-wheel values
   */
  rimGas?: Partial<RimGasCavityThermalData>;
  /**
   * Heat history's strength: the grip the rubber loses for good per √(1000 K·s) its band runs over the window's top
   * (`heatHistoryGrip`). Absent: the gentle default every compound without data of its own has
   */
  heatHistoryLoss?: number;
}

/**
 * The wheel and the air inside the tyre: the brake disc heats the rim by radiation and by the air in the barrel, the
 * rim and the carcass liner heat the gas, the outside air cools the rim. The gas temperature sets the pressure
 */
export interface RimGasCavityThermalData {
  /** Rim heat capacity (J/K) */
  rimHeatCapacityJK: number;
  /** Disc area facing the inner barrel (m²) */
  rimBrakeOverlapAreaM2: number;
  /** Disc → barrel radiation view factor × emissivity (0..1) */
  discToRimEmissivity: number;
  /** Disc → rim convection through the barrel air: g0 + g1·v (W/K, v in m/s) */
  discToRimConvectionWK: readonly [number, number];
  /** Rim → outside air: g0 + g1·v (W/K) */
  rimToAmbientConvectionWK: readonly [number, number];
  /** Rim → gas (W/K) */
  rimToGasConductanceWK: number;
  /** Carcass liner → gas (W/K) */
  carcassToGasConductanceWK: number;
  /** Gas heat capacity at constant volume (J/K) */
  gasHeatCapacityJK: number;
  /**
   * The carcass stretches with pressure, so the gas's pressure rises less than its temperature: volume gain per psi.
   * Default 0.0018
   */
  carcassVolumeStretchPerPsi?: number;
}

/** `TyresPressureData` */
export interface TyresPressureData {
  /** Hot inflation pressure for peak grip (psi gauge) */
  optimalPsi: number;
  /**
   * The pressure the tyre is set to in the garage, at `coldRefC`, where the car's data states one (psi gauge). Absent:
   * the pressure that reaches `optimalPsi` with the carcass at the centre of the working window
   */
  setPsi?: number;
  /** Inflation pressure (psi gauge) → radial stiffness (N/m) */
  pressureSpringCurve: LutPoints;
  /**
   * Rolling resistance against pressure: × (1 + this × (optimalPsi / pressure − 1)), so a soft tyre drags more.
   * Absent: 0, no change with pressure
   */
  pressureRollingGain?: number;
  /** Grip loss per (ΔP / P_opt)² */
  pressureGripSensitivity: number;
  /** Grip loss per psi away from the optimum, μ ÷ (1 + this × |ΔP|); when set it replaces the parabola above */
  pressureGripLossPerPsi?: number;
  /** Temperature the cold pressure is set at (°C, tyre blankets) */
  coldRefC: number;
  /**
   * A tyre raced without blankets, its cold pressure set at the garage's `coldRefC`: the temperature its tyres leave
   * the garage at when the realism level warms them anyway, and on a rolling start (after a formation lap). Absent:
   * blankets at `coldRefC`, whatever the level
   */
  blanketC?: number;
}

/** `TyresCamberData` + `TyreCompoundGeneratorGeneralData` contact-camber terms */
export interface TyresCamberData {
  /** Camber thrust gain (N per N of load at the cubic's slope) */
  camberGain: number;
  /** Camber thrust shape: thrust ∝ c1·γ − c2·γ³ (γ in rad) */
  contact_camber_c1: number;
  contact_camber_c2: number;
  /** Lateral grip vs camber leaning into the force: 1 + dcamber0·γ + dcamber1·γ² (rad) */
  dcamber0: number;
  dcamber1: number;
  /**
   * Lateral grip against camber as a table, in place of the dcamber0 / dcamber1 parabola: degrees of camber (negative:
   * the tyre's top leaning into the force) → grip multiplier. Absent: the parabola
   */
  dcamberLut?: LutPoints;
  /** Longitudinal grip vs camber magnitude: 1 + dcamber0_x·|γ| + dcamber1_x·γ² (rad) */
  dcamber0_x: number;
  dcamber1_x: number;
}

export interface TyresCompoundData {
  name: string;
  shortName: 'SS' | 'S' | 'M' | 'H' | 'I' | 'W';
  tyre_compound: PhysicsTyreCompound;
  /** Behaviour on a wet road (`wet-tyres.ts`); absent = a slick */
  wetTraits?: WetTyreTraits;
  /**
   * The compound's own wear (WEAR_CURVE of its data): grip (% of new) against the distance the tread has slid over
   * the road (km). The tyre is worn out at the curve's last point. `loadScaled`: sliding under more than Fz0 of load
   * counts for more, in proportion (`loadRefN`: the load it counts once at, where that is not the model's Fz0).
   * Absent: the model's generic wear
   */
  wear?: { curve: LutPoints; loadScaled?: boolean; loadRefN?: number };
  /**
   * How readily a locked wheel grinds a flat spot into this compound, × the build-up of the tread worn away at the
   * grounded spot (a softer compound flat-spots sooner). Absent: 1
   */
  flatSpotSoftness?: number;
  front: TyreGeometry;
  rear: TyreGeometry;
  modelData: TyresModelData;
  thermalData: TyresThermalPatchData;
  pressureData: TyresPressureData;
  camberData: TyresCamberData;
  /**
   * The rear tyre's own values where it differs from the front (the source's [REAR] tyre data); everything else is shared.
   * A rear `Fz0` given here is used as is, instead of the front's scaled by section width
   */
  rearOverride?: {
    modelData?: Partial<TyresModelData>;
    camberData?: Partial<TyresCamberData>;
    pressureData?: Partial<TyresPressureData>;
    /** The rear's own heat values (at the front tyre's size: the rear's capacities and conductances scale with it) */
    thermalData?: Partial<TyresThermalPatchData>;
    /** The rear's own wear (its data's rear WEAR_CURVE), in place of the compound's */
    wear?: TyresCompoundData['wear'];
  };
}

// ---------------------------------------------------------------------------
// Car
// ---------------------------------------------------------------------------

export interface CarPhysicsConfig {
  screenName: string;
  /** The axle the engine drives through the clutch and differential; absent: the rear */
  drivenAxle?: 'front' | 'rear';
  /** Four-wheel drive: the other axle is driven through a centre coupling (`AwdData`); absent: two-wheel drive */
  awd?: AwdData;
  /** An electric motor on the axle the engine doesn't drive (`EAxleData`); absent: none */
  eAxle?: EAxleData;
  /** A hybrid's or an electric car's own drive modes and battery (`ElectricDriveData`), in place of the performance modes */
  electricDrive?: ElectricDriveData;
  chassis: ChassisData;
  engine: EngineData;
  ers: ERSData;
  performanceModes: Record<PerformanceModeName, PerformanceModeData>;
  gearbox: GearBoxData;
  clutch: ClutchData;
  differential: DifferentialData;
  brakes: BrakesData;
  suspensions: SuspensionsData;
  aero: AeroData;
  /**
   * The car's compounds; `compoundSlots` picks one for each of the simulator's soft / medium / hard / intermediate / wet,
   * and for its super soft where the car's data has a fourth dry compound
   */
  tyreCompounds: Partial<Record<PhysicsTyreCompound, TyresCompoundData>>;
  compoundSlots: Record<BaseCompoundSlot, PhysicsTyreCompound> & { supersoft?: PhysicsTyreCompound };
  /**
   * A slot whose compound is a qualifying tyre, a lap or two of grip (the Audi R8 Hypercar's): an AI car starts a race
   * on the next slot instead, and never fits it at a stop. Absent: none
   */
  qualifyingSlot?: CompoundSlot;
  /** A prototype's own hybrid controls in place of the performance modes (`EnduranceHybridDialsData`) */
  hybridDials?: EnduranceHybridDialsData;
  /**
   * The homologated gear sets the garage chooses between (`ChassisSetup.gearRatioSet`), the first the one `gearbox`
   * holds. Absent: the one set
   */
  gearSets?: ReadonlyArray<{ label: string; ratios: readonly number[]; reverse: number; finalDrive: number }>;
}

/**
 * A prototype's hybrid as its driver runs it: the motor's deployment and the braking regeneration each on their own
 * dial (kW caps), the battery's charge cycling between them, instead of an F1 car's combined modes. Deployment only
 * above `minDeploySpeedKmh` where the class has such a speed (an LMH car's front axle; an LMDh has none)
 */
export interface EnduranceHybridDialsData {
  /** The deploy dial's steps (kW) and the one a car starts on */
  deployStepsKw: ReadonlyArray<number>;
  defaultDeployIndex: number;
  /** The regeneration dial's steps (kW) and the one a car starts on */
  regenStepsKw: ReadonlyArray<number>;
  defaultRegenIndex: number;
  /** No deployment below this road speed (km/h); 0 for none */
  minDeploySpeedKmh: number;
  /**
   * The charge the controller holds the battery about (0..1): above it the motor deploys at the shaft limit (the engine
   * giving way), below it only where the engine leaves room. Default 0.5
   */
  socTarget?: number;
}

/** A compound of `config`, or an error when the car does not have it */
export function compoundData(config: CarPhysicsConfig, compound: PhysicsTyreCompound): TyresCompoundData {
  const data = config.tyreCompounds[compound];
  if (!data) throw new Error(`${config.screenName} has no ${compound}`);
  return data;
}

/**
 * Whether a tyre's data has it raced on blankets: its cold pressure is set at a blanket's warmth (`coldRefC` 40 °C or
 * more) rather than in the garage's air, and it is not one raced without them (`blanketC`)
 */
export function racesOnBlankets(p: TyresPressureData): boolean {
  return p.blanketC === undefined && p.coldRefC >= 40;
}

/** The hottest a tyre blanket heats a tyre (°C) */
export const TYRE_BLANKET_MAX_C = 80;

/**
 * The temperature a compound's tyres leave their blankets at: the data's own (`blanketC`, or `coldRefC` for a tyre
 * raced on blankets); for a tyre whose data has none, the middle of its grip window, at most `TYRE_BLANKET_MAX_C`
 */
export function blanketTempC(t: TyresCompoundData): number {
  const p = t.pressureData;
  if (p.blanketC !== undefined) return p.blanketC;
  if (racesOnBlankets(p)) return p.coldRefC;
  const [lo, hi] = t.thermalData.optimalTempC;
  return Math.min(TYRE_BLANKET_MAX_C, 0.5 * (lo + hi));
}

/**
 * An F1 slick's grip (% of new) against the share of its tread worn away, read per tread band: a slow loss through most
 * of the tread's life (≈ 4 % by 70 %, ≈ 6 % by 90 %, where the cliff starts and an AI car stops for tyres), then the
 * cliff as the band wears through to the base rubber, its last 5 % costing a fifth of its grip [est]. A band at the
 * cliff takes its tyre down by its share of the load, so the cambered inner band leads. This is the wear part of a
 * stint's degradation only: a tyre run over its window loses grip on top of it (temperature, blistering, heat history)
 */
export const F1_SLICK_WEAR_SHAPE: ReadonlyArray<readonly [number, number]> = [
  [0, 100],
  [0.2, 99.2],
  [0.4, 98.2],
  [0.6, 97.0],
  [0.7, 96.3],
  [0.8, 95.4],
  [0.9, 94.2],
  [0.95, 92.4],
  [0.975, 86.0],
  [1.0, 75.0],
];

/**
 * A grip-against-temperature curve moved onto a new working window: the points below the curve's own peak window move
 * with its bottom edge, the points above it with its top edge, so its warm-up and overheating shapes stay as they are
 */
export function slickWindowCurve(curve: LutPoints, window: readonly [number, number]): LutPoints {
  const peak = Math.max(...curve.map(([, g]) => g));
  const top = curve.filter(([, g]) => g >= peak - 1e-6);
  const lo = top[0][0];
  const hi = top[top.length - 1][0];
  return curve.map(([t, g]) => [t <= lo ? t + window[0] - lo : t >= hi ? t + window[1] - hi : window[0] + ((t - lo) / (hi - lo)) * (window[1] - window[0]), g] as [number, number]);
}

/**
 * An F1 slick's wear data: `F1_SLICK_WEAR_SHAPE` over the compound's tread life, `wearKm` of sliding counted once at
 * `loadRefN` of load and in proportion over it
 */
export function f1SlickWear(wearKm: number, loadRefN: number): NonNullable<TyresCompoundData['wear']> {
  return { curve: F1_SLICK_WEAR_SHAPE.map(([frac, pct]) => [Number((frac * wearKm).toFixed(3)), pct]), loadScaled: true, loadRefN };
}

/**
 * A treaded rain tyre on a slick's carcass [est]: the grip (D, the load tables) scaled by the compound's dry grip, the
 * temperature curve moved down to its cooler window and falling off twice as fast again above it (a rain tyre on a dry
 * track overheats), cooler blankets, and a longer, softer tread (relaxation length, peak slip angle). The water
 * response, and the extra heat and wear on a dry road, come from `wetTraits` at run time.
 * `f1Pack`: an F1 car's rain tyres take the 2026 Pirelli pack's temperature curve, window and wear ratio instead
 * (`F1_RAIN_TYRE_PACK`).
 */
export function deriveRainCompound(
  base: TyresCompoundData,
  kind: 'intermediate' | 'wet',
  tyre_compound: PhysicsTyreCompound,
  name: string,
  f1Pack = false,
  design?: RainTyreDesign
): TyresCompoundData {
  const unblanketed = !racesOnBlankets(base.pressureData);
  const th = base.thermalData;
  const peakC = 0.5 * (th.optimalTempC[0] + th.optimalTempC[1]);
  const baseTraits = f1Pack ? f1RainTraits(kind, peakC) : WET_TYRE_TRAITS[kind];
  const traits: WetTyreTraits = design
    ? {
        ...baseTraits,
        clearMm: design.clearMm,
        treadDepthMm: design.treadDepthMm,
        dryHeatScale: design.dryHeatScale,
      }
    : baseTraits;
  const k = traits.dryGrip;
  const tread = kind === 'wet' ? 1.10 : 1.05;
  const angle = kind === 'wet' ? 1.12 : 1.06;
  const slipRatioScale = kind === 'wet' ? 1.12 : 1.06;
  const scaleLut = (lut: LutPoints | undefined) => lut?.map(([fz, mu]) => [fz, Number((mu * k).toFixed(4))] as [number, number]);
  const scaleModel = (m: Partial<TyresModelData> | undefined): Partial<TyresModelData> => {
    if (!m) return {};
    const out: Partial<TyresModelData> = { ...m };
    if (m.Dy0 !== undefined) out.Dy0 = m.Dy0 * k;
    if (m.Dx0 !== undefined) out.Dx0 = m.Dx0 * k;
    if (m.dyCurve) out.dyCurve = scaleLut(m.dyCurve);
    if (m.dxCurve) out.dxCurve = scaleLut(m.dxCurve);
    if (m.relaxationLengthX !== undefined) out.relaxationLengthX = m.relaxationLengthX * tread;
    if (m.relaxationLengthY !== undefined) out.relaxationLengthY = m.relaxationLengthY * tread;
    if (m.friction_limit_angle) out.friction_limit_angle = m.friction_limit_angle * angle;
    if (m.slip_ratio_limit) out.slip_ratio_limit = m.slip_ratio_limit * slipRatioScale;
    if (design && m.speedSensitivity !== undefined) out.speedSensitivity = m.speedSensitivity * design.speedSensitivityScale;
    return out;
  };
  const thermalPerformanceCurve: LutPoints = f1Pack
    ? F1_RAIN_TYRE_PACK[kind].thermalCurve
    : th.thermalPerformanceCurve.map(([t, g]) => {
        const over = Math.max(0, t - peakC);
        const loss = (1 - g) * (1 + 2 * Math.min(1, over / 40));
        return [t + traits.tempShiftC, Number(Math.max(0.5, 1 - loss).toFixed(4))] as [number, number];
      });
  const model = { ...base.modelData, ...scaleModel(base.modelData) } as TyresModelData;
  model.falloff_level = Math.min(0.95, base.modelData.falloff_level + (kind === 'wet' ? 0.06 : 0.04));
  model.falloff_slope = kind === 'wet' ? 1.5 : 1.8;
  const camberData = design
    ? { ...base.camberData, camberGain: base.camberData.camberGain * design.camberGainScale }
    : base.camberData;
  // The design's heat ratios on whichever heat values a part gives (the compound's, or its rear's own): the tread-to-bulk
  // and bulk-to-liner conductances where they are stated, else `surfaceToCore`, which sets them
  const heat = (t: Partial<TyresThermalPatchData>): Partial<TyresThermalPatchData> => {
    if (!design) return {};
    const out: Partial<TyresThermalPatchData> = {};
    if (t.slipHeatShare !== undefined) out.slipHeatShare = Math.min(0.85, t.slipHeatShare * design.slipHeatScale);
    if (t.hysteresis !== undefined) out.hysteresis = t.hysteresis * design.hysteresisScale;
    if (t.surfaceHysteresis !== undefined) out.surfaceHysteresis = t.surfaceHysteresis * design.hysteresisScale;
    if (t.surfaceToCore !== undefined) out.surfaceToCore = t.surfaceToCore * design.surfaceToCoreScale;
    if (t.surfaceToSubsurfaceTransfer !== undefined) out.surfaceToSubsurfaceTransfer = t.surfaceToSubsurfaceTransfer * design.surfaceToCoreScale;
    if (t.subsurfaceToCoreTransfer !== undefined) out.subsurfaceToCoreTransfer = t.subsurfaceToCoreTransfer * design.surfaceToCoreScale;
    if (t.surfaceCooling) out.surfaceCooling = t.surfaceCooling.map((g) => g * design.surfaceCoolingScale) as TyresThermalPatchData['surfaceCooling'];
    if (t.coreCooling) out.coreCooling = [t.coreCooling[0] * design.coreCoolingScale, t.coreCooling[1] * design.coreCoolingScale];
    return out;
  };
  const thermalData: TyresThermalPatchData = {
    ...th,
    thermalPerformanceCurve,
    optimalTempC: [th.optimalTempC[0] + traits.tempShiftC, th.optimalTempC[1] + traits.tempShiftC],
    ...heat(th),
  };
  const rearThermal = base.rearOverride?.thermalData;
  return {
    ...base,
    name,
    shortName: kind === 'wet' ? 'W' : 'I',
    tyre_compound,
    wetTraits: traits,
    modelData: model,
    camberData,
    thermalData,
    pressureData: rainPressure(base.pressureData, traits.tempShiftC),
    rearOverride: base.rearOverride
      ? {
          ...base.rearOverride,
          modelData: scaleModel(base.rearOverride.modelData),
          camberData:
            design && base.rearOverride.camberData?.camberGain !== undefined
              ? { ...base.rearOverride.camberData, camberGain: base.rearOverride.camberData.camberGain * design.camberGainScale }
              : base.rearOverride.camberData,
          pressureData: base.rearOverride.pressureData && unblanketed ? { ...base.rearOverride.pressureData, setPsi: undefined } : base.rearOverride.pressureData,
          ...(rearThermal ? { thermalData: { ...rearThermal, ...heat(rearThermal) } } : {}),
        }
      : undefined,
  };
}

/**
 * A rain tyre's pressures on its slick's: blanketed, the cooler blankets of its window; raced without blankets, the
 * garage's same temperature, warmed to its cooler window where a level warms them, its cold pressure its own (the
 * slick's set pressure is the slick's). A tyre set in the garage's air with no blankets at all (`coldRefC` under a
 * blanket's warmth, no `blanketC`) keeps that air's temperature too
 */
function rainPressure(p: TyresPressureData, tempShiftC: number): TyresPressureData {
  if (racesOnBlankets(p)) return { ...p, coldRefC: p.coldRefC + 0.55 * tempShiftC };
  if (p.blanketC === undefined) return { ...p, setPsi: undefined };
  return { ...p, setPsi: undefined, blanketC: p.blanketC + 0.55 * tempShiftC };
}

// ===========================================================================
// f12026-car values
// ===========================================================================

// The f12026-car runs on 2026 open-wheel reference specification data,
// tagged [ref_<file>]: the mod's tables in our units. Where our model differs from the source's, the value is mapped and
// tagged [derived] or [est].

/** Driveline efficiency: the source power curve is torque at the wheels, so the crank torque is the curve / this */
const F12026_DRIVELINE_EFFICIENCY = 0.93;

/** ICE torque at the wheels before the turbo (rpm → Nm) [ref_power.lut] */
const REF_WHEEL_TORQUE: [number, number][] = [
  [0, 46.681],
  [870, 46.681],
  [1740, 82.725],
  [2610, 106.647],
  [3480, 117.457],
  [4350, 133.481],
  [5220, 145.937],
  [6090, 152.378],
  [6960, 156.473],
  [7830, 161.383],
  [8700, 166.622],
  [9570, 170.113],
  [10440, 168.304],
  [11310, 158.036],
  [12180, 143.065],
  [13050, 125.964],
];

/**
 * Turbo boost on the curve: MAX_BOOST 1.12 (torque × 2.12), reached at REFERENCE_RPM 3700 with GAMMA 1.5 [ref_engine.ini].
 * One large turbo and no MGU-H, so only the exhaust spins it: a race-size rotor (≈ 2e-4 kg·m² at ≈ 12 000 rad/s, ≈ 15 kJ)
 * on ≈ 50–70 kW of turbine surplus at 10 000 rpm full load spools in ≈ 0.25 s, slower as the exhaust thins with rpm;
 * with the throttle shut it runs down over ≈ 1.5 s against the compressor's recirculation work [est]. The MGU-K fills
 * the torque the lag costs (VehiclePhysics.solveDrivetrain). The gauge reads 2.5 bar at full boost, as before [display]
 */
const F12026_TURBO: TurboData = {
  maxBoost: 1.12,
  referenceRpm: 3700,
  gamma: 1.5,
  spoolUpS: 0.25,
  spoolRefRpm: 10_000,
  spoolDownS: 1.5,
  displayMaxBoostBar: 2.5,
};
const refBoost = (rpm: number) => turboSteadyBoost(F12026_TURBO, rpm);

/**
 * ICE crank power (kW): ≈389 kW at 9570 rpm, ≈361 kW of it at the wheels [derived]. The 0 rpm row is left out: as
 * power it would be 0 kW, and a stalled engine could never pick up again; below 870 rpm the curve holds its first
 * value instead (the source reads the row as torque, which keeps it turning too).
 */
const ICE_POWER_CURVE: LutPoints = REF_WHEEL_TORQUE.filter(([rpm]) => rpm > 0).map(([rpm, nm]) => [
  rpm,
  ((nm * (1 + refBoost(rpm))) / F12026_DRIVELINE_EFFICIENCY) * rpm * (Math.PI / 30) / 1000,
]);

/** ICE: 1.6 L V6 turbo, no MGU-H [ref_engine.ini] */
const F12026_ENGINE: EngineData = {
  powerCurve: ICE_POWER_CURVE,
  // COAST_REF 120 Nm at 11 000 rpm, linear [ref_engine.ini]
  coastCurve: [
    [0, 0],
    [11000, 120],
    [13050, 142.4],
  ],
  // Linear pedal [ref_throttle.lut]
  throttleResponseCurve: [
    [0, 0],
    [1, 1],
  ],
  // Drive-by-wire barrels at the trumpets: actuator ≈ 20 ms and a small plenum, so ≈ 30 ms opening; with the crank
  // revolution that is 90 % of a torque step in ≈ 85 ms at 9000 rpm. Closing 20 ms: the overrun fuel cut takes the torque
  // off before the plenum empties [est]
  torqueResponseS: { rise: 0.03, fall: 0.02 },
  wetPedalMap: true,
  turbo: F12026_TURBO,
  // MINIMUM / INERTIA [ref_engine.ini]
  idleRpm: 3700,
  inertia: 0.0729,
  // LIMITER_HZ 25: half a 40 ms cycle cut [derived]
  limiterCutS: 0.02,
};

/** MGU-K harvest torque at the crank: up to `maxCrankNm`, then the `maxW` hyperbola */
function mgukCrankTorqueLut(maxW: number, maxCrankNm: number): LutPoints {
  const pts: [number, number][] = [[0, maxCrankNm]];
  const kneeRpm = (maxW / maxCrankNm) * (60 / (2 * Math.PI));
  pts.push([kneeRpm, maxCrankNm]);
  for (let rpm = 2500; rpm <= 15000; rpm += 1250) {
    if (rpm <= kneeRpm) continue;
    pts.push([rpm, maxW / (rpm * ((2 * Math.PI) / 60))]);
  }
  return pts;
}

/** 2026 MGU-K: 350 kW [spec]; the mod's torque curve gives ≈346.5 kW above 7000 rpm */
const ERS_MAX_DEPLOY_W = 350_000;

const F12026_ERS: ERSData = {
  // 495 Nm at the crank to 6000 rpm, then ≈346.5 kW [ref_kers_torque.lut]
  torqueLut: [
    [0, 0],
    [1000, 495],
    [6000, 495],
    [7000, 472.68],
    [8000, 413.6],
    [9000, 367.64],
    [10000, 330.88],
    [11500, 287.72],
    [12500, 264.7],
    [13500, 245.1],
    [15000, 220.59],
  ],
  // Harvest as strong as the deploy: 350 kW on the same 495 Nm [spec]
  coastLut: mgukCrankTorqueLut(ERS_MAX_DEPLOY_W, 495),
  ERS_MAX_DEPLOY: ERS_MAX_DEPLOY_W,
  maxHarvestW: 350_000,
  ERS_MAX_CHARGE: 4_000_000,
  // MAX_KJ_PER_LAP 9000 [ref_ers.ini]; 8.5 MJ harvest a lap [spec]
  deployPerLapJ: 9_000_000,
  harvestPerLapJ: 8_500_000,
  deployEfficiency: 0.95,
  harvestEfficiency: 0.92,
  liftThrottle: 0.15,
  topGearLiftHarvestW: 90_000,
  // Every delivery map scales 1st–3rd down [ref_ers*_gear.lut]
  deployVsGear: [
    [0, 0],
    [1, 0.333],
    [2, 0.666],
    [3, 0.9],
    [4, 1],
    [8, 1],
  ],
};

/** The mod's delivery maps (deploy vs road speed, a share of the 350 kW) [ref_ctrl_ers_N.ini, ers N_speed.lut] */
const REF_DEPLOY_BALANCED: LutPoints = [
  [0, 0],
  [75, 0],
  [170, 0.285],
  [275, 0.25],
  [285, 0],
];
const REF_DEPLOY_LOW_SPEED: LutPoints = [
  [0, 0],
  [75, 0],
  [170, 0.285],
  [260, 0.25],
  [270, 0],
];
// The 2026 override: full power to 300 km/h, then tapering (≈250 kW at 320, 150 kW from 340)
const REF_DEPLOY_OVERRIDE: LutPoints = [
  [0, 0],
  [50, 1],
  [300, 1],
  [320, 0.7143],
  [340, 0.4286],
];

const F12026_PERFORMANCE_MODES: Record<PerformanceModeName, PerformanceModeData> = {
  // Override (the push button / boost) [ref_ctrl_ers_5.ini]
  PSH: {
    performance_mode_name: 'PSH',
    deployFraction: 1,
    deployVsSpeed: REF_DEPLOY_OVERRIDE,
    socFloor: 0,
    brakeHarvestScale: 1,
    liftHarvestScale: 1,
    topGearClipHarvestW: 0,
    partThrottleHarvestW: 0,
    coastTorqueScale: 1,
    ebbOffset: 0,
  },
  // Balanced, the mod's default delivery [ref_ctrl_ers_2.ini, ers.ini DEFAULT_CONTROLLER=2]
  RAC: {
    performance_mode_name: 'RAC',
    deployFraction: 1,
    deployVsSpeed: REF_DEPLOY_BALANCED,
    socFloor: 0.2,
    brakeHarvestScale: 1,
    liftHarvestScale: 1,
    topGearClipHarvestW: 0,
    partThrottleHarvestW: 0,
    coastTorqueScale: 1,
    ebbOffset: 1,
  },
  // Low speed [ref_ctrl_ers_1.ini]
  BAL: {
    performance_mode_name: 'BAL',
    deployFraction: 1,
    deployVsSpeed: REF_DEPLOY_LOW_SPEED,
    socFloor: 0.4,
    brakeHarvestScale: 1,
    liftHarvestScale: 1,
    topGearClipHarvestW: 60_000,
    partThrottleHarvestW: 20_000,
    coastTorqueScale: 1,
    ebbOffset: 0,
  },
  LIC: {
    performance_mode_name: 'LIC',
    deployFraction: 1,
    deployVsSpeed: REF_DEPLOY_LOW_SPEED,
    socFloor: 0.2,
    brakeHarvestScale: 1,
    liftHarvestScale: 0.3,
    topGearClipHarvestW: 0,
    partThrottleHarvestW: 0,
    coastTorqueScale: 0.35,
    ebbOffset: 0,
  },
  // No deploy [ref_ctrl_ers_0.ini]
  CHR: {
    performance_mode_name: 'CHR',
    deployFraction: 0,
    deployVsSpeed: REF_DEPLOY_BALANCED,
    socFloor: 0,
    brakeHarvestScale: 1,
    liftHarvestScale: 1,
    topGearClipHarvestW: 120_000,
    partThrottleHarvestW: 80_000,
    coastTorqueScale: 1.15,
    ebbOffset: 0,
  },
};

/** 8-speed seamless, overall ratios (FINAL 1): ≈109 km/h in 1st to ≈375 km/h in 8th at 13 050 rpm [ref_drivetrain.ini] */
const F12026_GEARBOX: GearBoxData = {
  ratios: [16.4, 11.86, 10.15, 8.63, 7.26, 6.25, 5.46, 4.76],
  reverse: 16.4,
  finalDrive: 1,
  // CHANGE_UP_TIME 5 ms / CHANGE_DN_TIME 16 ms [ref_drivetrain.ini]: one torque dip in between [derived]
  shiftTimeS: 0.01,
  shiftTorqueFraction: 0.85,
  // The control unit manages the up-shift: the drive is away for 20 ms and the engine meets the new gear at the wheels'
  // speed [est]
  upshiftCutS: 0.02,
  efficiency: F12026_DRIVELINE_EFFICIENCY,
  gears: {
    // LIMITER [ref_engine.ini], AUTO_SHIFTER UP / DOWN [ref_drivetrain.ini]
    redline_rpm: 13050,
    upshift_rpm: 11700,
    downshift_rpm: 9360,
  },
};

const F12026_CLUTCH: ClutchData = {
  // The mod's 631 Nm carries only the ICE; ours also carries the crank-mounted MGU-K (388 + 495 Nm) [est]
  maxTorqueNm: 900,
  // Auto-clutch MIN_RPM / MAX_RPM [ref_drivetrain.ini]
  biteRpm: 2800,
  lockRpm: 4000,
  antiStall: true,
};

/**
 * Electronic diff as the mod's script runs it: locking = preload + setting × input torque, setting (n − 1) / 11 of
 * full lock. Defaults Entry 3/12 on the brakes, Mid 5/12 at the apex, Exit 5/12 on power / >250 km/h [ref_script.lua, setup.ini]
 */
const F12026_DIFFERENTIAL: DifferentialData = {
  type: 'LSD_Ramp',
  settings: {
    power: 4 / 11,
    coast: 4 / 11,
    preload: 15,
    friction_faces: 1,
    power_ramp_deg: 45,
    coast_ramp_deg: 45,
  },
  // Titanium tube ≈ 40 / 30 mm × 0.45 m between the CV joints (G 44 GPa): GJ/L ≈ 17 kNm/rad, ≈ 13 kNm/rad with the two
  // joints in series, ≈ 11° of twist at the ≈ 2.5 kNm a rear tyre takes at low speed; shuffle 5.8 Hz in 1st, 20 Hz in 8th.
  // Damping: 10 % of critical for a wheel on its own shaft (√(k/I_w) ≈ 13 Hz; CV-joint and bearing friction) [est]
  halfshaft: { stiffnessNmPerRad: 13_000, dampingNmsPerRad: 33 },
  coastBraking: 2 / 11,
  threePhase: true,
  diffEntryLevel: 3,
  diffMidLevel: 5,
  diffExitLevel: 5,
  hiSpdSwitchKmh: 250,
};

/** MAX_TORQUE / FRONT_SHARE / ADJUST_STEP; migration +2 % from half pedal (BRAKE_MIGRATION, BMIG_RAMP) [ref_brakes.ini, setup.ini] */
const F12026_BRAKES: BrakesData = {
  maxTorqueNm: 5200,
  front_bias: 0.55,
  ebbStep: 0.005,
  migration: { amount: 0.02, rampStart: 0.5 },
};

const damper = (slow_bump: number, fast_bump: number, slow_rebound: number, fast_rebound: number): DamperSettingsUnits => ({
  slow_bump,
  fast_bump,
  slow_rebound,
  fast_rebound,
});
const NO_DAMPER = damper(0, 0, 0, 0);

/**
 * Double wishbones with heave springs [spec]. Packers (free travel + rate + progression) are fits
 * to the progressive bump-rubber tables: 50 kN/m stiffening from 15 mm in on corners, ≈105 kN/m on heave
 * elements [derived].
 */
const F12026_SUSPENSIONS: SuspensionsData = {
  front: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'pull_rod',
    staticCamber: -3.6,
    camberGainKinematic: -18,
    springs: { wheel_rate: 160_000, helper_rate: 0, helper_range: 0 },
    // Stiffer packer: the extra downforce held off the plank at 320 km/h [est]
    heave: { rate: 250_000, gap: 0, packerGap: 0.005, packerRate: 300_000 },
    bumpStop: { range: 0.031, rate: 50_000, progression: 11_000_000 },
    droopTravel: 0.03,
    rollCentreHeight: 0.045,
    arb: 120_000,
    camberComplianceDegPerKN: 0.025,
    // Inner pickup heights (each wishbone and the rack moved as a whole) set so the solved geometry gives the RC and
    // camber gain above; the side view (≈ 22 % anti-dive) and the uprights are as before [derived]
    hardpoints: [
      [0.7198, 0.1286, 0.0],
      [0.7198, 0.1256, -0.375],
      [0.7500, -0.0520, 0.05],
      [0.7500, -0.0476, -0.40],
      [0.1749, 0.1925, -0.0356],
      [0.1350, -0.0225, -0.0083],
      [0.7198, 0.1317, 0.08],
      [0.1749, 0.1925, 0.06],
    ],
  },
  rear: {
    type: 'SuspensionType_DoubleWishbone',
    actuation: 'pull_rod',
    staticCamber: -1.4,
    camberGainKinematic: -14,
    springs: { wheel_rate: 140_000, helper_rate: 0, helper_range: 0 },
    heave: { rate: 120_000, gap: 0, packerGap: 0.05, packerRate: 150_000 },
    bumpStop: { range: 0.053, rate: 50_000, progression: 11_000_000 },
    droopTravel: 0.04,
    rollCentreHeight: 0.08,
    arb: 45_000,
    camberComplianceDegPerKN: 0.025,
    latToeComplianceDegPerKN: 0.015,
    longToeComplianceDegPerKN: 0.01,
    // As the front: inner pickup heights for the RC and camber gain above, side view and uprights as before [derived]
    hardpoints: [
      [0.6847, 0.1729, 0.42],
      [0.6847, 0.1850, -0.05],
      [0.6887, 0.0227, 0.45],
      [0.6887, 0.0286, -0.05],
      [0.2483, 0.1925, 0.0],
      [0.2299, 0.0175, 0.0],
      [0.6847, 0.1851, -0.125],
      [0.2483, 0.1925, -0.125],
    ],
  },
  // Corner and heave dampers, 0.05 m/s knees
  dampers_controller: {
    front: {
      base: damper(5000, 2500, 6000, 3000),
      heave: damper(2000, 1000, 2200, 1100),
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.05,
    },
    rear: {
      base: damper(7000, 4500, 9000, 6500),
      heave: damper(2500, 1500, 3500, 2500),
      roll: NO_DAMPER,
      pitch: NO_DAMPER,
      fastThresholdMs: 0.05,
    },
  },
};

/**
 * The mod's "Current Concept" aero map [ref_aero.ini MAP_1]: CL·A 5.185 m², CD·A 1.216 m² × the ride-height tables
 * (rows rear, columns front; the clearance of the ride pickups 0.243 / 0.219 m below the CG [ref_car.ini RIDE]),
 * balance ≈45 % front, plus the wing angle offsets and the 2026 straight-line mode (flaps on both wings).
 * With the CG ≈0.27 m up (GRAPHICS_OFFSET) the pickups sit ≈27 / 51 mm off the ground at rest [derived].
 */
const F12026_AERO: AeroData = {
  front_lift: 0,
  rear_lift: 0,
  drag: 0,
  // No dragCentreY: the map's drag stays through the CG. Its balance table is a front/rear axle split, the way tunnel
  // and CFD balances are quoted, and an axle split already holds the drag's pitching moment (the drag acts ≈ 0.45 m up,
  // 0.18 m above the CG, which unloads the front by ≈ 1.1 points of the downforce at any speed); the source map applies
  // its drag at the reference point, and this table (with its −1.5 pt) is tuned that way. Raising the drag here would
  // count that moment twice
  wings: [
    {
      // Offset vs the 30° reference angle, set at 25° [ref_aero.ini WING_0, CL_FW_AOA.lut / CD_FW_AOA.lut]
      name: 'FRONT_WING',
      area: 1,
      positionZ: 2.543,
      angleDeg: 25,
      heightRef: 'front',
      lutAOA_CL: [
        [10, -0.354],
        [20, -0.177],
        [30, 0],
      ],
      lutAOA_CD: [
        [10, -0.078],
        [20, -0.039],
        [30, 0],
      ],
      lutGH_CL_mult: [[0, 1]],
      lutGH_CD_mult: [[0, 1]],
    },
    {
      // Offset vs the 20° reference angle, set at 15° [ref_aero.ini WING_1, CL_RW_AOA.lut / CD_RW_AOA.lut]
      name: 'REAR_WING',
      area: 1,
      positionZ: -1.739,
      angleDeg: 15,
      heightRef: 'rear',
      lutAOA_CL: [
        [0, -0.456],
        [10, -0.228],
        [20, 0],
      ],
      lutAOA_CD: [
        [0, -0.21],
        [10, -0.105],
        [20, 0],
      ],
      lutGH_CL_mult: [[0, 1]],
      lutGH_CD_mult: [[0, 1]],
    },
  ],
  rhMap: {
    // ×1.10 on the reference map: in-corner CL·A 4.5–5.05 m², a 2026 car's level [est]
    clA: 5.70,
    cdA: 1.216,
    frontPickupY: -0.243,
    rearPickupY: -0.219,
    rearRh: [-0.05, 0, 0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.07],
    frontRh: [-0.05, 0, 0.005, 0.01, 0.015, 0.02, 0.025, 0.03],
    // [ref_MAP_CL_RH.2Dlut]
    cl: [
      [0.923, 0.923, 0.894, 0.867, 0.84, 0.812, 0.784, 0.757],
      [0.923, 0.923, 0.894, 0.867, 0.84, 0.812, 0.784, 0.757],
      [0.963, 0.963, 0.935, 0.908, 0.88, 0.853, 0.825, 0.797],
      [0.989, 0.989, 0.961, 0.934, 0.906, 0.878, 0.851, 0.823],
      [1, 1, 0.971, 0.945, 0.917, 0.889, 0.862, 0.834],
      [0.996, 0.996, 0.967, 0.941, 0.913, 0.885, 0.858, 0.83],
      [0.977, 0.977, 0.948, 0.922, 0.894, 0.866, 0.839, 0.811],
      [0.943, 0.943, 0.915, 0.888, 0.86, 0.832, 0.805, 0.777],
      [0.894, 0.894, 0.866, 0.839, 0.811, 0.784, 0.756, 0.728],
    ],
    // [ref_MAP_CD_RH.2Dlut]
    cd: [
      [0.923, 0.923, 0.934, 0.945, 0.956, 0.967, 0.978, 0.989],
      [0.923, 0.923, 0.934, 0.945, 0.956, 0.967, 0.978, 0.989],
      [0.932, 0.932, 0.941, 0.951, 0.96, 0.97, 0.979, 0.989],
      [0.942, 0.942, 0.949, 0.957, 0.965, 0.973, 0.981, 0.989],
      [0.952, 0.952, 0.958, 0.965, 0.971, 0.977, 0.984, 0.99],
      [0.963, 0.963, 0.968, 0.973, 0.977, 0.982, 0.987, 0.992],
      [0.975, 0.975, 0.978, 0.981, 0.984, 0.987, 0.991, 0.994],
      [0.987, 0.987, 0.989, 0.99, 0.992, 0.993, 0.995, 0.997],
      [1, 1, 1, 1, 1, 1, 1, 1],
    ],
    // [ref_MAP_BALANCE_RH.2Dlut] − 1.5 pt everywhere: ≈ 44.5 % front at 250 km/h, just behind the 45.5 % weight, so a
    // quick turn-in at the limit at speed no longer spins the car (step steer to 100 % of the limit at 250 km/h) [est]
    balance: [
      [0.45, 0.45, 0.435, 0.42, 0.405, 0.39, 0.375, 0.36],
      [0.45, 0.45, 0.435, 0.42, 0.405, 0.39, 0.375, 0.36],
      [0.456, 0.456, 0.441, 0.426, 0.412, 0.397, 0.382, 0.367],
      [0.465, 0.465, 0.45, 0.436, 0.421, 0.406, 0.392, 0.377],
      [0.477, 0.477, 0.463, 0.448, 0.434, 0.419, 0.405, 0.39],
      [0.492, 0.492, 0.478, 0.463, 0.449, 0.435, 0.42, 0.406],
      [0.51, 0.51, 0.496, 0.482, 0.468, 0.453, 0.439, 0.425],
      [0.531, 0.531, 0.517, 0.503, 0.489, 0.475, 0.461, 0.447],
      [0.555, 0.555, 0.541, 0.527, 0.514, 0.5, 0.486, 0.472],
    ],
    // [ref_MAP_ROLL_* / MAP_YAW_*.lut]
    rollCl: [
      [-3, 0.94],
      [0, 1],
      [3, 0.94],
    ],
    rollCd: [
      [-3, 0.972],
      [0, 1],
      [3, 0.972],
    ],
    rollBalance: [
      [-3, 0.002],
      [0, 0],
      [3, 0.002],
    ],
    yawCl: [
      [-30, 0.69],
      [-25, 0.93],
      [-5, 0.996],
      [0, 1],
      [5, 0.996],
      [25, 0.93],
      [30, 0.69],
    ],
    yawCd: [
      [-30, 1.11],
      [-25, 1.08],
      [-5, 1.005],
      [0, 1],
      [5, 1.005],
      [25, 1.08],
      [30, 1.11],
    ],
    yawBalance: [
      [-30, 0.025],
      [-25, 0.02],
      [-5, 0.001],
      [0, 0],
      [5, 0.001],
      [25, 0.02],
      [30, 0.025],
    ],
    // FRONT_FORCE_DELAY / REAR_FORCE_DELAY / DRAG_FORCE_DELAY [ref_aero.ini MAP_1]
    frontDelayS: 0.045,
    rearDelayS: 0.03,
    dragDelayS: 0.03,
    // Straight-line mode: both wings' flaps fully open [ref_aero.ini WING_9 / WING_10, CL_DRS / CD_DRS / CL_DRS2 / CD_DRS2.lut]
    activeAero: { dClAFront: -0.25, dClARear: -0.35, dCdA: -0.28 },
  },
  front_target_height: 0.027,
  rear_target_height: 0.051,
  // The plank at the front pickup's level
  floorOffsetY: -0.243,
  // The skid collider: 0.21 m below the CG, 1.6 m ahead to 1.4 m behind it, 28 mm above the front pickup
  // [ref_colliders.ini COLLIDER_0]
  plank: { y: -0.215, frontZ: 1.6, rearZ: -1.4 },
  drsTransitionS: 0.25,
  drsCloseThrottle: 0.5,
  airDensity: 1.225,
  // Open-wheel engine cover + rear-wing endplates give rear-biased side CoP (weathercock yaw stability) [est]
  sideForceSlopeArea: 2.5,
  sideForcePosZ: -0.52,
};

/** 2026 Pirelli: front 280 / rear 375 mm on 0.3625 m [ref_tyres.ini] */
const F1_FRONT: TyreGeometry = { width: 0.28, radius: 0.3625, rimRadius: 0.2413, verticalRateScale: 1 };
const F1_REAR: TyreGeometry = { width: 0.375, radius: 0.3625, rimRadius: 0.2413, verticalRateScale: 1 };

/** Vertical rate vs pressure: RATE at PRESSURE_STATIC + PRESSURE_SPRING_GAIN per psi [ref_tyres.ini] */
const rateCurve = (rate: number, staticPsi: number, perPsi: number): LutPoints =>
  [staticPsi, 20, 25, 28, 32].map((p) => [p, rate + perPsi * (p - staticPsi)]);

interface RefAxleCurves {
  dy: LutPoints;
  dx: LutPoints;
  dyRef: number;
  dxRef: number;
}

/**
 * One reference compound: the front's values, the rear's own load sensitivity, peak slip angle, relaxation length, camber
 * and pressures in `rearOverride` [ref_tyres.ini FRONT_n / REAR_n]. Grip is the load curves DY_CURVE / DX_CURVE
 * (μ vs Fz per tyre); the temperature curve is the compound's PERFORMANCE_CURVE (peak 1)
 */
function f1Compound(
  tyre_compound: PhysicsTyreCompound,
  name: string,
  shortName: 'S' | 'M' | 'H',
  front: RefAxleCurves,
  rear: RefAxleCurves,
  thermalCurve: LutPoints,
  window: [number, number]
): TyresCompoundData {
  return {
    name,
    shortName,
    tyre_compound,
    front: F1_FRONT,
    rear: F1_REAR,
    modelData: {
      Dy0: front.dyRef,
      Dx0: front.dxRef,
      dyCurve: front.dy,
      dxCurve: front.dx,
      lsExpY: 0.72,
      lsExpX: 0.756,
      Fz0: 3460,
      // A brush tyre on the tyre data's own shape: the peak slip angle (FRICTION_LIMIT_ANGLE), its growth with load,
      // 6.9 % per Fz0 (FLEX_GAIN), and with a softer tyre (PRESSURE_FLEX_GAIN), the combined-slip exponent
      // (COMBINED_FACTOR), the longitudinal stiffness (CX_MULT) and the grip lost to sliding speed (SPEED_SENSITIVITY)
      // [ref_tyres.ini]
      curve: 'brush',
      friction_limit_angle: 6.137,
      peakSlipLoadGain: 0.069,
      peakSlipPressureGain: 0.1,
      combinedExponent: 2.2,
      longStiffnessMult: 1.15,
      speedSensitivity: 0.001795,
      // Unused by a brush tyre (the magic-formula family's stiffness law)
      pKy2: 3.2,
      // The slip the driver aids are scaled to; the drive force peaks at tan(6.137°) / 1.15 of theoretical slip, 10.3 %
      // [derived]. The source's ABS / TC limits are 0.10 [ref_electronics.ini]
      slip_ratio_limit: 0.1,
      new_combined: false,
      fx_shift_SA: 0,
      fx_scale_SA: 0,
      fy_shift_SR: 0,
      fy_scale_SR: 0,
      // FALLOFF_LEVEL / FALLOFF_SPEED [ref_tyres.ini]: 97.9 % of the grip at 1.5 × the peak slip angle, 96.3 % at 2 ×
      use_slip_falloff: true,
      falloff_level: 0.85,
      falloff_slope: 3,
      relaxationLengthX: 0.1025,
      relaxationLengthY: 0.1025,
      rollingResistance: 0.012,
      // Speed term in the proportion of a radial tyre's, f = 0.0136 + 0.40e-7·V² (V km/h; Wong, Theory of Ground
      // Vehicles): 3.8e-5 of the static value per (m/s)², so +26 % at 300 km/h [derived]
      rollingResistanceSpeedSq: 4.6e-7,
      verticalDamping: 396.40625,
      brakeDxMod: 0.05,
    },
    thermalData: {
      thermalPerformanceCurve: thermalCurve,
      optimalTempC: window,
      // The mod's thermal model is not this one: these are ours [est]. The carcass heats by most of the tyre's rolling
      // loss (0.012 of the load): on a race stint all four settle near 100 °C, in the compounds' windows, with the
      // pressures within a psi of their optimum (scripts/verify/verify-tyre-thermal.ts)
      surfaceHeatCapacity: 1500,
      coreHeatCapacity: 9500,
      slipHeatShare: 0.35,
      hysteresis: 0.0107,
      surfaceToCore: 40,
      surfaceCooling: [5, 0.6],
      // Through the sidewalls; the rest of the carcass's heat leaves through the gas and the rim [est]
      coreCooling: [3, 0.08],
      thermalVerticalK: -0.0012,
      thermalVerticalRefC: 100,
      // GRAIN_GAIN / GRAIN_GAMMA, BLISTER_GAIN / BLISTER_GAMMA [ref_tyres.ini]; the graining wears off as the tread slides
      tread: { grainGain: 0.125, grainGamma: 0.5, blisterGain: 0.125, blisterGamma: 0.5, wearOffWithSlip: true },
    },
    pressureData: {
      optimalPsi: 25,
      pressureSpringCurve: rateCurve(213_175, 16, 11_550),
      pressureGripSensitivity: 1.6,
      // 0.25 % of grip per psi off the ideal (PRESSURE_D_GAIN) [ref_tyres.ini]
      pressureGripLossPerPsi: 0.0025,
      // BLANKETS_TEMP 80 °C
      coldRefC: 80,
    },
    camberData: {
      camberGain: 0.136,
      contact_camber_c1: 1,
      contact_camber_c2: 45,
      dcamber0: 1.042,
      dcamber1: -6.861,
      dcamber0_x: 0,
      dcamber1_x: -6,
    },
    rearOverride: {
      modelData: {
        Dy0: rear.dyRef,
        Dx0: rear.dxRef,
        dyCurve: rear.dy,
        dxCurve: rear.dx,
        lsExpY: 0.75,
        lsExpX: 0.7875,
        Fz0: 3460,
        friction_limit_angle: 5.411,
        // The rear's own load gain and sliding-speed loss [ref_tyres.ini REAR]
        peakSlipLoadGain: 0.07,
        speedSensitivity: 0.001665,
        pKy2: 5.2,
        relaxationLengthX: 0.1044,
        relaxationLengthY: 0.1044,
        verticalDamping: 480.925,
      },
      camberData: { camberGain: 0.159, dcamber0: 1.211, dcamber1: -11.584 },
      // Set 24.0 on the blankets: the rear discs average about 100 °C on a stint (the fronts about 460 °C), so the rear
      // rims stay cool and hold the gas near its blanket temperature [est]
      pressureData: { optimalPsi: 24, setPsi: 24, pressureSpringCurve: rateCurve(274_490, 15, 12_250) },
    },
  };
}

// C3 / C2 / C1 as soft / medium / hard (the mod's default is C3, INDEX 2) [ref_tyres.ini FRONT_2..4 / REAR_2..4]. Above 4 kN
// the lateral μ falls 0.57× as steeply as the file's curve (a 2026 reference tyre's slope): at aero loads the grip held
// too little of the extra downforce [est]
const C3_FRONT: RefAxleCurves = {
  dyRef: 1.9012,
  dxRef: 1.8816,
  dy: [[0, 2.295], [1000, 2.18], [2000, 2.065], [3000, 1.949], [4000, 1.833], [5000, 1.7692], [6000, 1.7082], [7000, 1.65], [8000, 1.5964], [9000, 1.548], [10000, 1.5052], [11000, 1.4688], [12000, 1.438], [13000, 1.4106], [14000, 1.3867], [150000, 1.3633]],
  dx: [[0, 2.205], [1000, 2.109], [2000, 2.009], [3000, 1.903], [4000, 1.793], [5000, 1.686], [6000, 1.583], [7000, 1.487], [8000, 1.398], [9000, 1.32], [10000, 1.254], [11000, 1.202], [12000, 1.161], [13000, 1.129], [14000, 1.102], [150000, 1.078]],
};
const C3_REAR: RefAxleCurves = {
  dyRef: 1.9698,
  dxRef: 1.9502,
  dy: [[0, 2.352], [1000, 2.24], [2000, 2.127], [3000, 2.013], [4000, 1.901], [5000, 1.8394], [6000, 1.7802], [7000, 1.7249], [8000, 1.6741], [9000, 1.628], [10000, 1.5881], [11000, 1.5544], [12000, 1.5265], [13000, 1.502], [14000, 1.4803], [150000, 1.4598]],
  dx: [[0, 2.254], [1000, 2.17], [2000, 2.078], [3000, 1.972], [4000, 1.862], [5000, 1.756], [6000, 1.657], [7000, 1.566], [8000, 1.484], [9000, 1.413], [10000, 1.352], [11000, 1.304], [12000, 1.266], [13000, 1.235], [14000, 1.209], [150000, 1.186]],
};
const C2_FRONT: RefAxleCurves = {
  dyRef: 1.8818,
  dxRef: 1.8624,
  dy: [[0, 2.271], [1000, 2.158], [2000, 2.044], [3000, 1.929], [4000, 1.815], [5000, 1.7517], [6000, 1.6907], [7000, 1.6337], [8000, 1.5807], [9000, 1.5323], [10000, 1.4901], [11000, 1.4542], [12000, 1.4234], [13000, 1.3966], [14000, 1.3727], [150000, 1.3499]],
  dx: [[0, 2.183], [1000, 2.087], [2000, 1.988], [3000, 1.883], [4000, 1.775], [5000, 1.669], [6000, 1.567], [7000, 1.471], [8000, 1.384], [9000, 1.307], [10000, 1.242], [11000, 1.19], [12000, 1.149], [13000, 1.117], [14000, 1.091], [150000, 1.067]],
};
const C2_REAR: RefAxleCurves = {
  dyRef: 1.9497,
  dxRef: 1.9303,
  dy: [[0, 2.328], [1000, 2.217], [2000, 2.105], [3000, 1.993], [4000, 1.882], [5000, 1.8204], [6000, 1.7623], [7000, 1.7076], [8000, 1.6574], [9000, 1.6118], [10000, 1.5725], [11000, 1.5389], [12000, 1.5109], [13000, 1.487], [14000, 1.4653], [150000, 1.4448]],
  dx: [[0, 2.231], [1000, 2.148], [2000, 2.056], [3000, 1.952], [4000, 1.843], [5000, 1.738], [6000, 1.64], [7000, 1.55], [8000, 1.469], [9000, 1.398], [10000, 1.339], [11000, 1.291], [12000, 1.253], [13000, 1.222], [14000, 1.197], [150000, 1.174]],
};
const C1_FRONT: RefAxleCurves = {
  dyRef: 1.8624,
  dxRef: 1.8432,
  dy: [[0, 2.248], [1000, 2.135], [2000, 2.023], [3000, 1.909], [4000, 1.796], [5000, 1.7333], [6000, 1.6735], [7000, 1.6165], [8000, 1.564], [9000, 1.5167], [10000, 1.4745], [11000, 1.4392], [12000, 1.409], [13000, 1.3822], [14000, 1.3582], [150000, 1.336]],
  dx: [[0, 2.16], [1000, 2.066], [2000, 1.968], [3000, 1.864], [4000, 1.757], [5000, 1.652], [6000, 1.551], [7000, 1.456], [8000, 1.37], [9000, 1.293], [10000, 1.229], [11000, 1.178], [12000, 1.137], [13000, 1.106], [14000, 1.079], [150000, 1.056]],
};
const C1_REAR: RefAxleCurves = {
  dyRef: 1.9296,
  dxRef: 1.9104,
  dy: [[0, 2.304], [1000, 2.194], [2000, 2.083], [3000, 1.972], [4000, 1.862], [5000, 1.8016], [6000, 1.744], [7000, 1.6899], [8000, 1.6397], [9000, 1.5947], [10000, 1.5559], [11000, 1.5229], [12000, 1.4949], [13000, 1.471], [14000, 1.4499], [150000, 1.4299]],
  dx: [[0, 2.208], [1000, 2.126], [2000, 2.035], [3000, 1.932], [4000, 1.824], [5000, 1.72], [6000, 1.623], [7000, 1.534], [8000, 1.454], [9000, 1.384], [10000, 1.325], [11000, 1.278], [12000, 1.24], [13000, 1.21], [14000, 1.184], [150000, 1.162]],
};

// PERFORMANCE_CURVE per compound (°C → grip), peaks 105 / 110 / 115 °C; windows within 0.3 % of the peak [ref_FR_Temp_Comp_3..5.lut]
const C3_TEMP: LutPoints = [[0, 0.905], [55, 0.9506], [75, 0.9783], [85, 0.9897], [95, 0.9973], [100, 0.9993], [105, 1], [110, 0.9993], [115, 0.9973], [125, 0.9897], [135, 0.9783], [155, 0.9506]];
const C2_TEMP: LutPoints = [[0, 0.9067], [60, 0.9571], [80, 0.9817], [90, 0.9914], [100, 0.9978], [105, 0.9994], [110, 1], [115, 0.9994], [120, 0.9978], [130, 0.9914], [140, 0.9817], [160, 0.9571]];
const C1_TEMP: LutPoints = [[0, 0.9098], [65, 0.9645], [85, 0.9854], [95, 0.9932], [105, 0.9983], [110, 0.9996], [115, 1], [120, 0.9996], [125, 0.9983], [135, 0.9932], [145, 0.9854], [165, 0.9645]];

const F1_MEDIUM = f1Compound('PhysicsTyreCompound_F1_Medium', 'Medium', 'M', C2_FRONT, C2_REAR, C2_TEMP, [100, 120]);
const F12026_TYRES = {
  PhysicsTyreCompound_F1_Soft: f1Compound('PhysicsTyreCompound_F1_Soft', 'Soft', 'S', C3_FRONT, C3_REAR, C3_TEMP, [95, 115]),
  PhysicsTyreCompound_F1_Medium: F1_MEDIUM,
  PhysicsTyreCompound_F1_Hard: f1Compound('PhysicsTyreCompound_F1_Hard', 'Hard', 'H', C1_FRONT, C1_REAR, C1_TEMP, [105, 125]),
  // Rain tyres on the medium's carcass [est], with the 2026 Pirelli pack's temperature curves and wear ratio
  PhysicsTyreCompound_F1_Intermediate: deriveRainCompound(F1_MEDIUM, 'intermediate', 'PhysicsTyreCompound_F1_Intermediate', 'Intermediate', true),
  PhysicsTyreCompound_F1_Wet: deriveRainCompound(F1_MEDIUM, 'wet', 'PhysicsTyreCompound_F1_Wet', 'Full Wet', true),
} satisfies Partial<Record<PhysicsTyreCompound, TyresCompoundData>>;

const F12026_MASS = 769;
/** Inertia of a box of the mod's INERTIA dimensions (width 1.19, height 0.523, length 4.005 m) [ref_car.ini] */
const f1Box = (a: number, b: number) => (F12026_MASS / 12) * (a * a + b * b);

export const F12026_CAR_CONFIG = {
  screenName: 'f12026-car',
  chassis: {
    // TOTALMASS (with driver, no fuel) [ref_car.ini], CG_LOCATION / WHEELBASE / TRACK [ref_suspensions.ini]
    totalMassKg: F12026_MASS,
    frontWeightFraction: 0.455,
    wheelbase: 3.382,
    trackWidthFront: 1.56,
    trackWidthRear: 1.461,
    // GRAPHICS_OFFSET puts the ground 0.27 m under the CG [ref_car.ini, derived]
    cgHeight: 0.27,
    // Equivalent box for the mass as it sits (tub, power unit, wheels), not the outside size: yaw ≈ 884 kg·m² [ref_car.ini INERTIA]
    inertia: { pitch: f1Box(0.63, 3.608), roll: f1Box(0.88, 0.63), yaw: f1Box(0.88, 3.608) },
    // HUB_MASS, ANGULAR_INERTIA [ref_suspensions.ini, tyres.ini]
    unsprungMassFront: 29,
    unsprungMassRear: 33,
    wheelInertiaFront: 1.802,
    wheelInertiaRear: 2.063,
    // STEER_LOCK 250° / STEER_RATIO 12.6 [ref_car.ini]
    maxRoadWheelDeg: 250 / 12.6,
    // A kN of lateral force puts ≈ 45 Nm on the kingpin (12 mm caster + ≈ 33 mm pneumatic trail). The all-spherical-joint
    // chain gives way to it: the rack held by the power steering (≈ 1.3 kNm/deg at the kingpin: valve torsion bar
    // times the assist) in series with a carbon / titanium tie-rod (≈ 5 kNm/deg) is ≈ 0.04 °/kN, the upright and
    // wishbones ≈ 0.01 more: 0.05 °/kN, a fifth of the bushed GT3's [est]
    steerComplianceDegPerKN: 0.05,
    // The rules allow only hydraulic assist, neither electronically controlled nor electrically powered: an engine-driven
    // pump, the same boost at any speed. Teams size it to keep the fast corners' weight with the driver: the valve opens
    // at ≈ 26 Nm at the rim (above the ≈ 24 Nm of a 2.5 g corner at 200 km/h) and reaches a light 0.45 ratio 6 Nm
    // later, so the slow hairpins and parking get the help [est]
    powerSteering: { steeringRatio: 12.6, deadbandNm: 26, rampNm: 6, maxRatio: 0.45 },
    // Torsional stiffness between the axle structures: a carbon tub, engine and gearbox as stressed members [est]
    chassisTorsion: { torsionalStiffnessNmPerDeg: 50_000, torsionalDampingNmsPerDeg: 300, frontRollInertiaShare: 0.42 },
  },
  engine: F12026_ENGINE,
  ers: F12026_ERS,
  performanceModes: F12026_PERFORMANCE_MODES,
  gearbox: F12026_GEARBOX,
  clutch: F12026_CLUTCH,
  differential: F12026_DIFFERENTIAL,
  brakes: F12026_BRAKES,
  suspensions: F12026_SUSPENSIONS,
  aero: F12026_AERO,
  tyreCompounds: F12026_TYRES,
  compoundSlots: {
    soft: 'PhysicsTyreCompound_F1_Soft',
    medium: 'PhysicsTyreCompound_F1_Medium',
    hard: 'PhysicsTyreCompound_F1_Hard',
    intermediate: 'PhysicsTyreCompound_F1_Intermediate',
    wet: 'PhysicsTyreCompound_F1_Wet',
  },
} satisfies CarPhysicsConfig;
