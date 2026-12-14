/**
 * The Ferrari 488 GTE Evo in the simulator: the f12026-car adapter (`F12026CarSim`) driving `FERRARI_488_GTE_CONFIG`.
 * No ERS, DRS or push mode. The car has traction control and no ABS (see `FERRARI_488_GTE_ELECTRONICS`): pro drives on
 * the data's TC alone; semi-pro adds a light ABS (as the JS P4's semi-pro does), so the AI, which brakes on the semi-pro
 * aids, doesn't lock its fronts; assisted tightens both.
 */
import type { BuiltTrackData } from '@/lib/track-data';
import type * as THREE from 'three';
import { type CarSimProfile, F12026CarSim } from '../f12026-car/F12026CarSim';
import { FERRARI_488_GTE_CONFIG, FERRARI_488_GTE_ELECTRONICS as E } from './Ferrari488GteConfig';
import type { CarSoundSource } from '../CarAudio';
import type { SpeedProfileCarModel } from '../speed-profile';

/** Its own engine, turbo, gearbox and tyre sounds, ported from the mod's sound bank */
export const FERRARI_488_GTE_SOUND: CarSoundSource = {
  id: 'ferrari-488-gte',
  assetDir: '/cars/ferrari-488-gte/audio/',
  limiterRpm: FERRARI_488_GTE_CONFIG.gearbox.gears.redline_rpm,
  // Its traction control's sound only where the real car's TC works, from 50 km/h [spec electronics.ini MIN_SPEED_KMH]
  tcSoundMinKmh: E.tcMinSpeedKmh,
};

const C = FERRARI_488_GTE_CONFIG;
const tyreRadius = (axle: 'front' | 'rear') => C.tyreCompounds[C.compoundSlots.soft][axle].radius;

/**
 * The 488's planning model for its lap-time line, braking zones, braking urgency and HUD target speed. Its aero at ρ
 * 1.06, as the other closed-wheel cars' plans are: CL·A 3.63 m² (downforce 1.93 v², 63 % of it on the rear axle) and
 * CD·A 1.1 m² (drag 0.58 v²), the mean of what the car makes held at 120-270 km/h (3.59-3.66 and 1.10-1.11 m²); brake
 * force and power at the wheels from the car's data. Its grip, eased by load, is fitted to the measured g-g-v table: at
 * sea level it corners on 95-97 % of the car's grip, and brakes on 93-105 % of it from 90 km/h up.
 */
export const FERRARI_488_GTE_PROFILE_CAR: SpeedProfileCarModel = {
  massKg: C.chassis.totalMassKg,
  downforceCoef: 1.93,
  dragCoef: 0.58,
  rearDownforceShare: 0.63,
  rearWeightFraction: 1 - C.chassis.frontWeightFraction,
  muLat: 1.31,
  muLong: 1.38,
  muLoadExp: 0.4,
  maxBrakeForceN:
    2 *
    C.brakes.maxTorqueNm *
    (C.brakes.front_bias / tyreRadius('front') + (1 - C.brakes.front_bias) / tyreRadius('rear')),
  // Peak crank power (the curve is kW, with the boost) through the driveline: ≈ 378 kW at the wheels
  maxDrivePowerW: Math.max(...C.engine.powerCurve.map(([, kw]) => kw)) * 1000 * C.gearbox.efficiency,
  // Sixth reaches 80.5 m/s at the 6810 rpm limiter (290 km/h on the 11:35 final drive), just under where power and
  // drag would stop it
  vMaxMs: 80.5,
};

export const FERRARI_488_GTE_SIM_PROFILE: CarSimProfile = {
  id: 'ferrari-488-gte',
  config: FERRARI_488_GTE_CONFIG,
  hasErs: false,
  hasDrs: false,
  // The turbos: the telemetry's boost pressure
  turbo: true,
  // [spec setup.ini]: pressures 15–40 psi; front camber −5…+1°, rear −5…0°
  coldPsiRange: [15, 40],
  frontCamberRange: [-5, 1],
  rearCamberRange: [-5, 0],
  // 240° of rim lock each way on an 11.9:1 rack [spec car.ini STEER_LOCK, STEER_RATIO]
  steerRatio: 11.9,
  tcMinSpeedMs: E.tcMinSpeedKmh / 3.6,
  electronics: E,
  // The rear wing 1–12 in whole steps (8 by default) and the front element at 1 or 5 (5 by default) [spec setup.ini
  // WING_1, WING_2]: low downforce takes both down, high downforce the wing up
  aeroPackagesDeg: { low_downforce: [-4, -4], balanced: [0, 0], high_downforce: [0, 4] },
  // Its grip on the flat per g of weight and downforce, warm, from 54 to 126 km/h: 1.28-1.35 (measure-ggv)
  padLateralMu: 1.32,
  // The autopilot brakes on 85 % of this and corners on 1.1 × that. Sized for the corners, as the R8 Hypercar's: 1.1 ×
  // 0.85 × it is 97-98 % of the measured 1.40 g at 54 km/h, 1.62 g at 162 and 1.92 g at 234 (the brakes' own 1.07 /
  // 1.83 / 1.89 g, the 1.07 the light ABS of the AI's aids on its rear-biased brakes)
  braking: { lowG: 1.42, aeroG: 0.8, refMs: 77 },
  // The M6's [est]
  understeerRadPerMs2: 0.0007,
  speedProfile: FERRARI_488_GTE_PROFILE_CAR,
  racingLine: 'gt3',
  // Fuel flow with the engine's speed: 0.0035 l/s per 1000 rpm flat out, ≈ 0.024 l/s at 6810 rpm [spec car.ini FUEL
  // CONSUMPTION]
  fuelLPerS1000Rpm: 0.0035,
  // Levels index the electronics tables from the most intrusive (12). Pro starts on the car's own traction control, the
  // level nearest the data's 11 %; no ABS: the car has none. TC + ABS takes ABS 3 and Full ABS 6 (abs-levels.ts)
  assistDials: {
    pro: { tcLevel: 3, tc2Level: 6, absLevel: 0 },
    semi_pro: { tcLevel: 3, tc2Level: 6, absLevel: 3 },
    assisted: { tcLevel: 5, tc2Level: 9, absLevel: 6 },
  },
  // The autopilot's tables are the driver's: the AI drives on the presets' own levels
  autopilotTc: { semi_pro: 3, assisted: 5 },
  autopilotAbs: { semi_pro: 3, assisted: 6 },
  // Planted keyboard steer-in, as the GT3s' [est]
  keyboardSteer: { lowSpeedRate: 1.18, highSpeedRate: 0.78, returnRate: 1.0 },
};

/** A Ferrari 488 GTE Evo; `bodyPlan`, the plan of another body it wears (`CarDefinition.bodyPlan`) */
export function createFerrari488GteSim(
  track: BuiltTrackData,
  root?: THREE.Object3D | null,
  bodyPlan?: readonly (readonly [number, number])[]
): F12026CarSim {
  return new F12026CarSim(track, root, bodyPlan ? { ...FERRARI_488_GTE_SIM_PROFILE, bodyPlan } : FERRARI_488_GTE_SIM_PROFILE);
}
