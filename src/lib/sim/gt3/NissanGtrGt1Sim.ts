/**
 * The Nissan GT-R NISMO GT1 in the simulator: the f12026-car adapter (`F12026CarSim`) driving `NISSAN_GTR_GT1_CONFIG`.
 * No ERS, DRS, turbo or push mode. Traction control as the data has it and no ABS (see `NISSAN_GTR_GT1_ELECTRONICS`):
 * its TC and no ABS in pro, the class's ABS added in semi-pro, a tighter TC and ABS in assisted.
 */
import type { BuiltTrackData } from '@/lib/track-data';
import type * as THREE from 'three';
import { type CarSimProfile, F12026CarSim } from '../f12026-car/F12026CarSim';
import { NISSAN_GTR_GT1_CONFIG, NISSAN_GTR_GT1_ELECTRONICS as E } from './NissanGtrGt1Config';
import type { CarSoundSource } from '../CarAudio';
import type { SpeedProfileCarModel } from '../speed-profile';

/** Its own engine, gearbox and tyre sounds, ported from the mod's sound bank */
export const NISSAN_GTR_GT1_SOUND: CarSoundSource = {
  id: 'nissan-gtr-gt1',
  assetDir: '/cars/nissan-gtr-gt1/audio/',
  limiterRpm: NISSAN_GTR_GT1_CONFIG.gearbox.gears.redline_rpm,
};

const C = NISSAN_GTR_GT1_CONFIG;
const tyreRadius = (axle: 'front' | 'rear') => C.tyreCompounds[C.compoundSlots.soft][axle].radius;

/**
 * The GT-R's planning model for its lap-time line, braking zones, braking urgency and HUD target speed. Its aero at ρ
 * 1.06, as the GT3s' plans are: CL·A 2.09 m² (downforce 1.108 v², 65.5 % of it on the rear axle; 65-66 % read off the
 * running car at 120-260 km/h) and CD·A 0.535 m² (drag 0.284 v²); brake force and power at the wheels from the car's
 * data. Its grip per g of weight and downforce, on the flat at sea level on the tyres it leaves the pits on and its
 * balance of performance (measure-ggv; mid-window, as the other ports' with no blankets in their data; gt-bop.ts): 1.34
 * at 54 km/h falling to 1.15 at 270 km/h, as the mod's tyres lose μ with load. A μ of 1.35 eased by that load
 * sensitivity (the load factor n to the power -0.41) follows it to within ≈2.5 %, under it. On the brakes its 65 % front
 * bias locks the rears first, so the braking μ, 1.26 on the same easing, plans a stop from 200 km/h 6 % longer than the
 * 106 m the car takes, the margin its stops from lower speeds need, where that bias holds it to less
 * (scripts/verify/verify-nissan-gtr-gt1.ts)
 */
export const NISSAN_GTR_GT1_PROFILE_CAR: SpeedProfileCarModel = {
  massKg: C.chassis.totalMassKg,
  downforceCoef: 1.108,
  dragCoef: 0.284,
  rearDownforceShare: 0.655,
  rearWeightFraction: 1 - C.chassis.frontWeightFraction,
  muLat: 1.35,
  muLong: 1.26,
  muLoadExp: 0.41,
  maxBrakeForceN:
    2 *
    C.brakes.maxTorqueNm *
    (C.brakes.front_bias / tyreRadius('front') + (1 - C.brakes.front_bias) / tyreRadius('rear')),
  // Peak crank power (the curve is kW) through the driveline: ≈ 393 kW at the wheels
  maxDrivePowerW: Math.max(...C.engine.powerCurve.map(([, kw]) => kw)) * 1000 * C.gearbox.efficiency,
  // Sixth reaches the 7250 rpm limiter at ≈ 76 m/s, short of where power and drag would stop it
  vMaxMs: 76,
};

export const NISSAN_GTR_GT1_SIM_PROFILE: CarSimProfile = {
  id: 'nissan-gtr-gt1',
  config: NISSAN_GTR_GT1_CONFIG,
  hasErs: false,
  hasDrs: false,
  turbo: false,
  // [spec setup.ini]: pressures 15–48 psi; front camber −4…−2.5°, rear −4.5…−2.5°. The rear's static −1.4° [spec
  // suspensions.ini] is outside the data's own range, so the range reaches up to it and the car leaves the garage on
  // the data's camber [est]
  coldPsiRange: [15, 48],
  frontCamberRange: [-4, -2.5],
  rearCamberRange: [-4.5, -1.4],
  // 320° of rim lock each way on a 22.5:1 rack [spec car.ini STEER_LOCK, STEER_RATIO]
  steerRatio: 22.5,
  tcMinSpeedMs: E.tcMinSpeedKmh / 3.6,
  electronics: E,
  // No wing to trim [spec setup.ini]
  aeroPackagesDeg: { low_downforce: [0, 0], balanced: [0, 0], high_downforce: [0, 0] },
  // Its grip on the flat per g of weight and downforce, from 54 to 126 km/h: 1.30-1.34 (measure-ggv, on the tyres it
  // leaves the pits on and its balance of performance)
  padLateralMu: 1.32,
  // The autopilot plans on 85 % of this and corners on 1.1 × that. It brakes at 1.33 g from 90 km/h to 1.82 g from
  // 270 km/h at sea level (measure-ggv); this follows it within ≈6 %, under it, its aero part at ρ 1.06 and full from
  // 205 km/h, where the car's braking levels off. From 54 km/h, where its bias holds it to 1.12 g, the 85 % plan stays
  // under it
  braking: { lowG: 1.17, aeroG: 0.515, refMs: 57 },
  // The M6's: the same steer ramp reads this car's understeer at 1.57-1.71°/g from 162 to 259 km/h against the M6's
  // 1.61-1.71 (scripts/lib/handling-tests.ts)
  understeerRadPerMs2: 0.0007,
  speedProfile: NISSAN_GTR_GT1_PROFILE_CAR,
  racingLine: 'gt3',
  // Fuel flow with the engine's speed: 0.0038 l/s per 1000 rpm flat out, ≈ 0.028 l/s at 7250 rpm [spec car.ini FUEL
  // CONSUMPTION]
  fuelLPerS1000Rpm: 0.0038,
  // Levels index the electronics tables from the most intrusive (12). Pro: its TC and no ABS, as the car has none. The
  // data's 17 % sits between TC 1 (18 %, its loosest switch position) and TC 2 (13.1 %), and starts on TC 2, the dry
  // race level nearest it: TC 1 on the one scale lets a slide be (the slide term fades in by TC 3), and flat out at 70
  // km/h, 70 % of its grip, it steps the rear out 21° where TC 2 holds it to 7° (tc-levels.ts; verify-nissan-gtr-gt1).
  // TC + ABS keeps that TC and adds ABS 3, a GT's dry race level on the one scale (abs-levels.ts); Full ABS a tighter
  // TC and ABS 6
  assistDials: {
    pro: { tcLevel: 2, tc2Level: 6, absLevel: 0 },
    semi_pro: { tcLevel: 2, tc2Level: 6, absLevel: 3 },
    assisted: { tcLevel: 5, tc2Level: 9, absLevel: 6 },
  },
  // The autopilot's tables are the driver's: the AI drives on the presets' own levels
  autopilotTc: { semi_pro: 2, assisted: 5 },
  autopilotAbs: { semi_pro: 3, assisted: 6 },
  // Planted keyboard steer-in, as the GT3s' [est]
  keyboardSteer: { lowSpeedRate: 1.18, highSpeedRate: 0.78, returnRate: 1.0 },
};

/** A Nissan GT-R NISMO GT1; `bodyPlan`, the plan of another body it wears (`CarDefinition.bodyPlan`) */
export function createNissanGtrGt1Sim(
  track: BuiltTrackData,
  root?: THREE.Object3D | null,
  bodyPlan?: readonly (readonly [number, number])[]
): F12026CarSim {
  return new F12026CarSim(track, root, bodyPlan ? { ...NISSAN_GTR_GT1_SIM_PROFILE, bodyPlan } : NISSAN_GTR_GT1_SIM_PROFILE);
}
