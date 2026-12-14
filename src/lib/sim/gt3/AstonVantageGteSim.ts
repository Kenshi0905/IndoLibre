/**
 * The Aston Martin V8 Vantage GTE in the simulator: the f12026-car adapter (`F12026CarSim`) driving
 * `ASTON_VANTAGE_GTE_CONFIG`. No ERS, DRS or push mode. Traction control as the data has it and no ABS (see
 * `ASTON_VANTAGE_GTE_ELECTRONICS`): pro drives the car as it is, the assisted presets add the shared scale's ABS.
 */
import type { BuiltTrackData } from '@/lib/track-data';
import type * as THREE from 'three';
import { type CarSimProfile, F12026CarSim } from '../f12026-car/F12026CarSim';
import { ASTON_VANTAGE_GTE_CONFIG, ASTON_VANTAGE_GTE_ELECTRONICS as E } from './AstonVantageGteConfig';
import type { CarSoundSource } from '../CarAudio';
import type { SpeedProfileCarModel } from '../speed-profile';

/** Its own engine, gearbox and tyre sounds, ported from the mod's sound bank */
export const ASTON_VANTAGE_GTE_SOUND: CarSoundSource = {
  id: 'aston-vantage-gte',
  assetDir: '/cars/aston-vantage-gte/audio/',
  limiterRpm: ASTON_VANTAGE_GTE_CONFIG.gearbox.gears.redline_rpm,
  // Its traction control's sound only where the real car's TC works, from 40 km/h [spec electronics.ini MIN_SPEED_KMH]
  tcSoundMinKmh: E.tcMinSpeedKmh,
};

const C = ASTON_VANTAGE_GTE_CONFIG;
const tyreRadius = (axle: 'front' | 'rear') => C.tyreCompounds[C.compoundSlots.soft][axle].radius;

/**
 * The Vantage's planning model for its lap-time line, braking zones, braking urgency and HUD target speed. Its aero at ρ
 * 1.06, as the GT3s' plans are: CL·A 2.85 m² (downforce 1.51 v², 56 % of it on the rear axle) and CD·A 0.975 m² (drag
 * 0.517 v²), the mean of what the car makes held at 120-270 km/h (2.77-2.92 and 0.97-0.98 m²); brake force and power at
 * the wheels from the car's data. Its grip per g of weight and downforce, warm on the flat at sea level on its balance
 * of performance (measure-ggv; gt-bop.ts): 1.50 at 54 km/h falling to 1.39 at 198 km/h as the tyres lose μ with load.
 * A μ of 1.515 eased by that load (the load factor n to the power -0.33) corners on 94-100 % of the car's grip; on the
 * brakes 1.55 on the same easing plans 99-100 % of what it pulls on the AI's ABS, the ABS and the brakes' torque, not
 * the tyres, setting it.
 */
export const ASTON_VANTAGE_GTE_PROFILE_CAR: SpeedProfileCarModel = {
  massKg: C.chassis.totalMassKg,
  downforceCoef: 1.51,
  dragCoef: 0.517,
  rearDownforceShare: 0.56,
  rearWeightFraction: 1 - C.chassis.frontWeightFraction,
  muLat: 1.515,
  muLong: 1.55,
  muLoadExp: 0.33,
  maxBrakeForceN:
    2 *
    C.brakes.maxTorqueNm *
    (C.brakes.front_bias / tyreRadius('front') + (1 - C.brakes.front_bias) / tyreRadius('rear')),
  // Peak crank power through the driveline: ≈ 351 kW at the wheels
  maxDrivePowerW: Math.max(...C.engine.powerCurve.map(([, kw]) => kw)) * 1000 * C.gearbox.efficiency,
  // Sixth reaches ≈ 88 m/s at the 7900 rpm limiter; power and drag stop it short of that (≈ 84 m/s at sea level)
  vMaxMs: 88,
};

export const ASTON_VANTAGE_GTE_SIM_PROFILE: CarSimProfile = {
  id: 'aston-vantage-gte',
  config: ASTON_VANTAGE_GTE_CONFIG,
  hasErs: false,
  hasDrs: false,
  turbo: false,
  // [spec setup.ini]: pressures 15–45 psi; front camber −5…−0.5°, rear −4…−0.5°
  coldPsiRange: [15, 45],
  frontCamberRange: [-5, -0.5],
  rearCamberRange: [-4, -0.5],
  // 240° of rim lock each way on a 15.5:1 rack [spec car.ini STEER_LOCK, STEER_RATIO]
  steerRatio: 15.5,
  tcMinSpeedMs: E.tcMinSpeedKmh / 3.6,
  electronics: E,
  // The splitter 0–4° (2° by default) and the rear wing 0–10° (6°) in 1° clicks [spec setup.ini WING_1, WING_2]
  aeroPackagesDeg: { low_downforce: [-1, -3], balanced: [0, 0], high_downforce: [1, 3] },
  // Its grip on the flat per g of weight and downforce, warm, from 54 to 126 km/h: 1.45-1.50 (measure-ggv, on its
  // balance of performance)
  padLateralMu: 1.49,
  // The autopilot plans on 85 % of this and corners on 1.1 × that. It brakes at 1.67 g from 54 km/h to 2.10 g from
  // 306 km/h at sea level on the AI's ABS (measure-ggv); this follows it within ≈4 %, under it, its aero part at ρ 1.06
  braking: { lowG: 1.62, aeroG: 0.345, refMs: 71 },
  // The M6's [est]
  understeerRadPerMs2: 0.0007,
  speedProfile: ASTON_VANTAGE_GTE_PROFILE_CAR,
  racingLine: 'gt3',
  // Fuel flow with the engine's speed: 0.0038 l/s per 1000 rpm flat out, ≈ 0.03 l/s at 7900 rpm [spec car.ini FUEL
  // CONSUMPTION]
  fuelLPerS1000Rpm: 0.0038,
  // Levels index the electronics tables from the most intrusive (12). Pro starts on the car's own traction control: TC 3
  // (9.6 %) is the level nearest the data's default 11 % (TC 2 is 14.1 %); no ABS: the car has none. TC + ABS takes ABS
  // 3 and Full ABS 6 (abs-levels.ts)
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

/** An Aston Martin V8 Vantage GTE; `bodyPlan`, the plan of another body it wears (`CarDefinition.bodyPlan`) */
export function createAstonVantageGteSim(
  track: BuiltTrackData,
  root?: THREE.Object3D | null,
  bodyPlan?: readonly (readonly [number, number])[]
): F12026CarSim {
  return new F12026CarSim(track, root, bodyPlan ? { ...ASTON_VANTAGE_GTE_SIM_PROFILE, bodyPlan } : ASTON_VANTAGE_GTE_SIM_PROFILE);
}
