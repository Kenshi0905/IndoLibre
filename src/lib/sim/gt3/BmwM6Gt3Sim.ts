/**
 * The BMW M6 GT3 in the simulator: the f12026-car adapter (`F12026CarSim`) driving `BMW_M6_GT3_CONFIG`. No ERS, DRS
 * or push mode. ABS and traction control as the data has them, one slip target a level (see `BMW_M6_GT3_ELECTRONICS`):
 * their default positions in semi-pro, the most intrusive TC and a tighter ABS in assisted, off in pro.
 */
import type { BuiltTrackData } from '@/lib/track-data';
import type * as THREE from 'three';
import { type CarSimProfile, F12026CarSim } from '../f12026-car/F12026CarSim';
import { BMW_M6_GT3_CONFIG, BMW_M6_GT3_ELECTRONICS as E } from './BmwM6Gt3Config';
import type { CarSoundSource } from '../CarAudio';
import type { SpeedProfileCarModel } from '../speed-profile';

/** Its own engine, gearbox and tyre sounds, ported from the Assetto Corsa car's sound bank */
export const BMW_M6_GT3_SOUND: CarSoundSource = {
  id: 'bmw-m6-gt3',
  assetDir: '/cars/bmw-m6-gt3/audio/',
  limiterRpm: BMW_M6_GT3_CONFIG.gearbox.gears.redline_rpm,
};

const C = BMW_M6_GT3_CONFIG;
const tyreRadius = (axle: 'front' | 'rear') => C.tyreCompounds[C.compoundSlots.soft][axle].radius;

/**
 * The M6's planning model for its lap-time line, braking zones, braking urgency and HUD target speed. Its aero at ρ
 * 1.06, as the other GT3's plan is: CL·A 3.17 m² (downforce 1.68 v², 57 % of it on the rear axle) and CD·A 1.26 m²
 * (drag 0.665 v²); brake force and power at the wheels from the car's data. Its grip per g of weight and downforce,
 * warm on the flat at sea level (measure-ggv): 1.32 at 54 km/h falling to 1.19 at 198 and 1.00 at 306 km/h, as the
 * mod's tyres lose μ with load. A μ of 1.34 eased by that load sensitivity (the load factor n to the power -0.41)
 * follows it to within ≈3 %, under it. On the brakes the front tyres carry the load and it falls further, so the
 * braking μ, 1.35 on the same easing, is set so a stop from 200 km/h plans ≈99 m against the 96 m the car takes with
 * its ABS (scripts/verify/verify-bmw-m6-gt3.ts).
 */
export const BMW_M6_GT3_PROFILE_CAR: SpeedProfileCarModel = {
  massKg: C.chassis.totalMassKg,
  downforceCoef: 1.68,
  dragCoef: 0.665,
  rearDownforceShare: 0.57,
  rearWeightFraction: 1 - C.chassis.frontWeightFraction,
  muLat: 1.34,
  muLong: 1.35,
  muLoadExp: 0.41,
  maxBrakeForceN:
    2 *
    C.brakes.maxTorqueNm *
    (C.brakes.front_bias / tyreRadius('front') + (1 - C.brakes.front_bias) / tyreRadius('rear')),
  // Peak crank power (the curve is kW, with the boost) through the driveline: ≈ 380 kW at the wheels
  maxDrivePowerW: Math.max(...C.engine.powerCurve.map(([, kw]) => kw)) * 1000 * C.gearbox.efficiency,
  // Sixth reaches ≈ 86 m/s at the 7000 rpm limiter; power and drag stop it short of that
  vMaxMs: 86,
};

export const BMW_M6_GT3_SIM_PROFILE: CarSimProfile = {
  id: 'bmw-m6-gt3',
  config: BMW_M6_GT3_CONFIG,
  hasErs: false,
  hasDrs: false,
  // The turbos: the telemetry's boost pressure
  turbo: true,
  // [spec setup.ini]: pressures 15–48 psi; front camber −5…+1°, rear −3…+1°
  coldPsiRange: [15, 48],
  frontCamberRange: [-5, 1],
  rearCamberRange: [-3, 1],
  // 283° of rim lock each way on a 15:1 rack [spec car.ini STEER_LOCK, STEER_RATIO]
  steerRatio: 15,
  tcMinSpeedMs: E.tcMinSpeedKmh / 3.6,
  electronics: E,
  // Only the rear wing moves, 0–10 (7 by default) [spec setup.ini WING_3]
  aeroPackagesDeg: { low_downforce: [0, -4], balanced: [0, 0], high_downforce: [0, 3] },
  // Its grip on the flat per g of weight and downforce, warm, from 54 to 126 km/h: 1.28-1.32 (measure-ggv)
  padLateralMu: 1.32,
  // The autopilot plans on 85 % of this and corners on 1.1 × that. It brakes at 1.54 g from 54 km/h to 1.97 g from
  // 306 km/h at sea level (measure-ggv); this follows it within ≈3 %, under it, its aero part at ρ 1.06
  braking: { lowG: 1.52, aeroG: 0.39, refMs: 85 },
  // The same steer ramp that reads the AMG's 0.0015 reads 0.46 of the AMG's understeer on this car at 160-260 km/h (the
  // front axle runs out of grip at the limit, but its linear range steers in more freely)
  understeerRadPerMs2: 0.0007,
  speedProfile: BMW_M6_GT3_PROFILE_CAR,
  racingLine: 'gt3',
  // Fuel flow with the engine's speed: 0.003 l/s per 1000 rpm flat out, ≈ 0.021 l/s at 7000 rpm [spec car.ini FUEL
  // CONSUMPTION]
  fuelLPerS1000Rpm: 0.003,
  // Levels index the electronics tables from the most intrusive (12): TC 3 (8.7 %) is the level nearest the data's
  // 10 %. Pro starts on that TC and on the car's ABS: the car races on both, as the AMG does. ABS 3 is a GT3's dry race
  // level on the one scale (abs-levels.ts); the data's 12 % (1.41 × the front tyre's peak) is ABS 1, and stops the same
  assistDials: {
    pro: { tcLevel: 3, tc2Level: 6, absLevel: 3 },
    semi_pro: { tcLevel: 3, tc2Level: 6, absLevel: 3 },
    assisted: { tcLevel: 8, tc2Level: 9, absLevel: 6 },
  },
  autopilotTc: { semi_pro: 6, assisted: 12 },
  autopilotAbs: { semi_pro: 7, assisted: 9 },
  // Planted GT3 keyboard steer-in, as the AMG's
  keyboardSteer: { lowSpeedRate: 1.18, highSpeedRate: 0.78, returnRate: 1.0 },
};

/** A BMW M6 GT3; `bodyPlan`, the plan of another GT3 body it wears (`CarDefinition.bodyPlan`) */
export function createBmwM6Gt3Sim(
  track: BuiltTrackData,
  root?: THREE.Object3D | null,
  bodyPlan?: readonly (readonly [number, number])[]
): F12026CarSim {
  return new F12026CarSim(track, root, bodyPlan ? { ...BMW_M6_GT3_SIM_PROFILE, bodyPlan } : BMW_M6_GT3_SIM_PROFILE);
}
