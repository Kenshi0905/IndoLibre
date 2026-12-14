/**
 * The Porsche 911 RSR in the simulator: the f12026-car adapter (`F12026CarSim`) driving `PORSCHE_911_RSR_CONFIG`. No
 * ERS, DRS or push mode. Traction control as the data has it, one slip target a level (see
 * `PORSCHE_911_RSR_ELECTRONICS`); no ABS in pro, as the car has none: its TC on the level nearest the data's default,
 * ABS only in the assisted presets.
 */
import type { BuiltTrackData } from '@/lib/track-data';
import type * as THREE from 'three';
import { type CarSimProfile, F12026CarSim } from '../f12026-car/F12026CarSim';
import { PORSCHE_911_RSR_CONFIG, PORSCHE_911_RSR_ELECTRONICS as E } from './Porsche911RsrConfig';
import type { CarSoundSource } from '../CarAudio';
import type { SpeedProfileCarModel } from '../speed-profile';

/** Its own engine, gearbox and tyre sounds, ported from the Assetto Corsa car's sound bank */
export const PORSCHE_911_RSR_SOUND: CarSoundSource = {
  id: 'porsche-911-rsr',
  assetDir: '/cars/porsche-911-rsr/audio/',
  limiterRpm: PORSCHE_911_RSR_CONFIG.gearbox.gears.redline_rpm,
};

const C = PORSCHE_911_RSR_CONFIG;
const tyreRadius = (axle: 'front' | 'rear') => C.tyreCompounds[C.compoundSlots.soft][axle].radius;

/**
 * The RSR's planning model for its lap-time line, braking zones, braking urgency and HUD target speed. Its aero at ρ
 * 1.06, as the other GT cars' plans are: CL·A 2.93 m² (downforce 1.553 v², 53 % of it on the rear axle) and CD·A 1.0 m²
 * (drag 0.53 v²), as the car measures from 120 to 280 km/h; brake force and power at the wheels from the car's data.
 * Its grip per g of weight and downforce, warm on the flat at sea level on its balance of performance (measure-ggv;
 * gt-bop.ts): 1.47 at 54 km/h falling to 1.32 at 270, as the mod's tyres lose μ with load. A μ of 1.47 eased by that
 * load sensitivity (the load factor n to the power -0.2) follows it to within ≈1.5 %, under it. On the brakes the
 * braking μ, 1.45 on the same easing, is set so a stop from 200 km/h plans ≈92 m against the 89 m the car takes as the
 * AI brakes, its ABS and brake torque setting it rather than the tyres (scripts/verify/verify-porsche-911-rsr.ts).
 */
export const PORSCHE_911_RSR_PROFILE_CAR: SpeedProfileCarModel = {
  massKg: C.chassis.totalMassKg,
  downforceCoef: 1.553,
  dragCoef: 0.53,
  rearDownforceShare: 0.53,
  rearWeightFraction: 1 - C.chassis.frontWeightFraction,
  muLat: 1.47,
  muLong: 1.45,
  muLoadExp: 0.2,
  maxBrakeForceN:
    2 *
    C.brakes.maxTorqueNm *
    (C.brakes.front_bias / tyreRadius('front') + (1 - C.brakes.front_bias) / tyreRadius('rear')),
  // Peak crank power through the driveline: ≈ 343 kW at the wheels
  maxDrivePowerW: Math.max(...C.engine.powerCurve.map(([, kw]) => kw)) * 1000 * C.gearbox.efficiency,
  // Sixth reaches the 9000 rpm limiter at ≈ 80.5 m/s; power and drag stop it at ≈ 78.8 m/s (284 km/h) on the flat
  vMaxMs: 79,
};

export const PORSCHE_911_RSR_SIM_PROFILE: CarSimProfile = {
  id: 'porsche-911-rsr',
  config: PORSCHE_911_RSR_CONFIG,
  hasErs: false,
  hasDrs: false,
  turbo: false,
  // [spec setup.ini]: pressures 15–40 psi; front camber −3.9…−1.0°, rear −3.4…0°
  coldPsiRange: [15, 40],
  frontCamberRange: [-3.9, -1],
  rearCamberRange: [-3.4, 0],
  // 240° of rim lock each way on an 11.5:1 rack [spec car.ini STEER_LOCK, STEER_RATIO]
  steerRatio: 11.5,
  tcMinSpeedMs: E.tcMinSpeedKmh / 3.6,
  electronics: E,
  // The splitter 0–5° (4° by default) and the rear wing 0–20° (7° by default), in 1° steps [spec setup.ini WING_1,
  // WING_2]: the low-downforce trim takes 2° and 4° off, the high one adds 1° and 5° (the wing's lift peaks by 12°)
  aeroPackagesDeg: { low_downforce: [-2, -4], balanced: [0, 0], high_downforce: [1, 5] },
  // Its grip on the flat per g of weight and downforce, warm, from 54 to 126 km/h: 1.43-1.47 (measure-ggv, on its
  // balance of performance)
  padLateralMu: 1.46,
  // The autopilot plans on 85 % of this and corners on 1.1 × that. Its g-g-v table brakes at 1.43 g from 90 km/h to
  // 2.10 g from 306 km/h at sea level; this follows it within 15 %, under it, its aero part at ρ 1.06. At 54 km/h the
  // table's 1.07 g is the player's stand-in ABS on a car without one, held by the rear wheels on the data's 64 % front
  // bias; the AI's own stop from there averages 1.5 g, which this lowG stays under
  braking: { lowG: 1.35, aeroG: 0.62, refMs: 80 },
  // The M6's: the same steer ramp reads this car's understeer at 1.21-1.29°/g at 120 and 200 km/h against the M6's
  // 1.50-1.67 (scripts/lib/handling-tests.ts)
  understeerRadPerMs2: 0.0007,
  speedProfile: PORSCHE_911_RSR_PROFILE_CAR,
  racingLine: 'gt3',
  // Fuel flow with the engine's speed: 0.00355 l/s per 1000 rpm flat out, ≈ 0.032 l/s at 9000 rpm [spec car.ini FUEL
  // CONSUMPTION]
  fuelLPerS1000Rpm: 0.00355,
  // Levels index the electronics tables from the most intrusive (12). Pro starts on the car's own traction control: TC 3
  // (9.6 %) is the level nearest the data's 10 %; no ABS: the car has none. TC + ABS takes ABS 3 and Full ABS 6
  // (abs-levels.ts)
  assistDials: {
    pro: { tcLevel: 3, tc2Level: 6, absLevel: 0 },
    semi_pro: { tcLevel: 3, tc2Level: 6, absLevel: 3 },
    assisted: { tcLevel: 8, tc2Level: 9, absLevel: 6 },
  },
  // The autopilot's tables are the driver's: the AI drives on the presets' own levels
  autopilotTc: { semi_pro: 3, assisted: 8 },
  autopilotAbs: { semi_pro: 3, assisted: 6 },
  // Planted GT keyboard steer-in, as the GT3s' [est]
  keyboardSteer: { lowSpeedRate: 1.18, highSpeedRate: 0.78, returnRate: 1.0 },
};

/** A Porsche 911 RSR; `bodyPlan`, the plan of another body it wears (`CarDefinition.bodyPlan`) */
export function createPorsche911RsrSim(
  track: BuiltTrackData,
  root?: THREE.Object3D | null,
  bodyPlan?: readonly (readonly [number, number])[]
): F12026CarSim {
  return new F12026CarSim(track, root, bodyPlan ? { ...PORSCHE_911_RSR_SIM_PROFILE, bodyPlan } : PORSCHE_911_RSR_SIM_PROFILE);
}
