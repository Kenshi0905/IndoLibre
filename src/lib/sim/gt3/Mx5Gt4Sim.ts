/**
 * The Mazda MX-5 NE GT4 in the simulator: the f12026-car adapter (`F12026CarSim`) driving `MX5_GT4_CONFIG`. No ERS, DRS
 * or push mode. ABS and traction control as the data has them (see `MX5_GT4_ELECTRONICS`): the data's default positions
 * in pro and semi-pro, the tighter TC and ABS of a damp track in assisted.
 */
import type { BuiltTrackData } from '@/lib/track-data';
import type * as THREE from 'three';
import { type CarSimProfile, F12026CarSim } from '../f12026-car/F12026CarSim';
import { MX5_GT4_CONFIG, MX5_GT4_ELECTRONICS as E } from './Mx5Gt4Config';
import type { CarSoundSource } from '../CarAudio';
import type { SpeedProfileCarModel } from '../speed-profile';

/** Its own engine, turbo, gearbox and tyre sounds, ported from the mod's sound bank */
export const MX5_GT4_SOUND: CarSoundSource = {
  id: 'mx5-gt4',
  assetDir: '/cars/mx5-gt4/audio/',
  limiterRpm: MX5_GT4_CONFIG.gearbox.gears.redline_rpm,
};

const C = MX5_GT4_CONFIG;
const tyreRadius = (axle: 'front' | 'rear') => C.tyreCompounds[C.compoundSlots.soft][axle].radius;

/**
 * The MX-5's planning model for its lap-time line, braking zones, braking urgency and HUD target speed. Its aero at ρ
 * 1.06, as the GT3s' plans are: CL·A 1.21 m² (downforce 0.64 v², 55 % of it on the rear axle; 0.64-0.66 v² and 54-56 %
 * read off the running car at 160-235 km/h) and CD·A 0.87 m² (drag 0.46 v²); brake force and power at the wheels from
 * the car's data. Its grip per g of weight and downforce, warm on the flat at sea level (measure-ggv): 1.21 at 54 km/h
 * falling to 1.14 at 234 km/h. A μ of 1.2 eased by that load sensitivity (the load factor n to the power -0.25) follows
 * it to within ≈1 %, under it. Braking reads 1.45-1.49 per g from 90 to 234 km/h; the braking μ, 1.47 on the same
 * easing, plans 1.5-5 % under every one of them
 */
export const MX5_GT4_PROFILE_CAR: SpeedProfileCarModel = {
  massKg: C.chassis.totalMassKg,
  downforceCoef: 0.64,
  dragCoef: 0.46,
  rearDownforceShare: 0.55,
  rearWeightFraction: 1 - C.chassis.frontWeightFraction,
  muLat: 1.2,
  muLong: 1.47,
  muLoadExp: 0.25,
  maxBrakeForceN:
    2 *
    C.brakes.maxTorqueNm *
    (C.brakes.front_bias / tyreRadius('front') + (1 - C.brakes.front_bias) / tyreRadius('rear')),
  // Peak crank power (the curve is kW, with the boost) through the driveline: ≈ 233 kW at the wheels
  maxDrivePowerW: Math.max(...C.engine.powerCurve.map(([, kw]) => kw)) * 1000 * C.gearbox.efficiency,
  // Sixth reaches the 7500 rpm limiter at ≈ 72 m/s on the flat
  vMaxMs: 72,
};

export const MX5_GT4_SIM_PROFILE: CarSimProfile = {
  id: 'mx5-gt4',
  config: MX5_GT4_CONFIG,
  hasErs: false,
  hasDrs: false,
  // The turbo: the telemetry's boost pressure
  turbo: true,
  // [spec setup.ini]: pressures 15–40 psi; front camber −3.5…+0.5°, rear −4…+0.5°
  coldPsiRange: [15, 40],
  frontCamberRange: [-3.5, 0.5],
  rearCamberRange: [-4, 0.5],
  // 450° of rim lock each way on a 15.3:1 rack [spec car.ini STEER_LOCK, STEER_RATIO]
  steerRatio: 15.3,
  tcMinSpeedMs: E.tcMinSpeedKmh / 3.6,
  electronics: E,
  // Only the rear wing moves, 0–70° in 10° steps (40° by default) [spec setup.ini WING_2]
  aeroPackagesDeg: { low_downforce: [0, -20], balanced: [0, 0], high_downforce: [0, 20] },
  // Its grip on the flat per g of weight and downforce, warm, from 54 to 126 km/h: 1.18-1.21 (measure-ggv)
  padLateralMu: 1.2,
  // The autopilot plans on 85 % of this and corners on 1.1 × that. It brakes at 1.54 g from 90 km/h to 1.83 g from
  // 234 km/h at sea level (measure-ggv); this follows it within ≈2 %, under it, its aero part at ρ 1.06
  braking: { lowG: 1.485, aeroG: 0.365, refMs: 72 },
  // The M6's: the same steer ramp reads this car's understeer at 1.45-1.53°/g from 162 to 234 km/h against the M6's
  // 1.62-1.70 (scripts/lib/handling-tests.ts), and on it the autopilot holds its Valencia line within 1.3 m
  understeerRadPerMs2: 0.0007,
  speedProfile: MX5_GT4_PROFILE_CAR,
  racingLine: 'gt3',
  // Fuel flow with the engine's speed: 0.0027 l/s per 1000 rpm flat out, ≈ 0.02 l/s at 7500 rpm [spec car.ini FUEL
  // CONSUMPTION]
  fuelLPerS1000Rpm: 0.0027,
  // Levels index the electronics tables from the most intrusive (12). Pro and TC + ABS start on the levels nearest the
  // data's defaults: TC 2 (16.1 %, the data's 15 %) and ABS 2 (11.9 %, the data's 14 % sitting between ABS 2 and the
  // barely-there ABS 1); Full ABS on the tighter levels of a damp track (tc-levels.ts, abs-levels.ts)
  assistDials: {
    pro: { tcLevel: 2, tc2Level: 6, absLevel: 2 },
    semi_pro: { tcLevel: 2, tc2Level: 6, absLevel: 2 },
    assisted: { tcLevel: 5, tc2Level: 9, absLevel: 6 },
  },
  // The autopilot's tables are the driver's: the AI drives on the presets' own levels
  autopilotTc: { semi_pro: 2, assisted: 5 },
  autopilotAbs: { semi_pro: 2, assisted: 6 },
  // Planted keyboard steer-in, as the GT3s' [est]
  keyboardSteer: { lowSpeedRate: 1.18, highSpeedRate: 0.78, returnRate: 1.0 },
};

/** A Mazda MX-5 NE GT4; `bodyPlan`, the plan of another body it wears (`CarDefinition.bodyPlan`) */
export function createMx5Gt4Sim(
  track: BuiltTrackData,
  root?: THREE.Object3D | null,
  bodyPlan?: readonly (readonly [number, number])[]
): F12026CarSim {
  return new F12026CarSim(track, root, bodyPlan ? { ...MX5_GT4_SIM_PROFILE, bodyPlan } : MX5_GT4_SIM_PROFILE);
}
