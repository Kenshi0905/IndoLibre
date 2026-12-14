/**
 * The Chevrolet Copa Montana in the simulator: the f12026-car adapter (`F12026CarSim`) driving `COPA_MONTANA_CONFIG`.
 * No ERS, DRS or push mode. The data has no ABS and no traction control, so pro drives without either; semi-pro adds a
 * light TC and ABS, as the Zonda's, and assisted tightens both.
 */
import type { BuiltTrackData } from '@/lib/track-data';
import type * as THREE from 'three';
import { type CarSimProfile, F12026CarSim } from '../f12026-car/F12026CarSim';
import { COPA_MONTANA_CONFIG, COPA_MONTANA_ELECTRONICS as E } from './CopaMontanaConfig';
import type { CarSoundSource } from '../CarAudio';
import type { SpeedProfileCarModel } from '../speed-profile';

/** Its own engine, gearbox and tyre sounds, ported from the Assetto Corsa car's sound bank */
export const COPA_MONTANA_SOUND: CarSoundSource = {
  id: 'copa-montana',
  assetDir: '/cars/copa-montana/audio/',
  limiterRpm: COPA_MONTANA_CONFIG.gearbox.gears.redline_rpm,
};

const C = COPA_MONTANA_CONFIG;
const tyreRadius = (axle: 'front' | 'rear') => C.tyreCompounds[C.compoundSlots.soft][axle].radius;

/**
 * The Copa Montana's planning model for its lap-time line, braking zones, braking urgency and HUD target speed. Its
 * aero at ρ 1.06, as the closed-wheel cars' plans are: CL·A 1.62 m² (downforce 0.86 v², about 55 % of it on the rear
 * axle) and CD·A 1.19 m² (drag 0.63 v²), as the car measures on the flat; brake force and power at the wheels from the
 * car's data. Its grip per g of weight and downforce on the flat at sea level (measure-ggv), on slicks that start at
 * 30 °C with no blankets and warm as they work: 1.06 at 54 km/h, 1.07 at 126 and 1.05 at 234 km/h. A μ of 1.03 eased
 * by the load factor n to the power -0.09 stays at 93-98 % of it up to the car's top speed. On the brakes 79 % of the
 * torque is on the fronts, so they lock while the rears still have grip to give: a μ of 0.96 on the same easing never
 * plans a stop shorter than the car makes on its ABS from 100 or 200 km/h (scripts/verify/verify-copa-montana.ts).
 */
export const COPA_MONTANA_PROFILE_CAR: SpeedProfileCarModel = {
  massKg: C.chassis.totalMassKg,
  downforceCoef: 0.86,
  dragCoef: 0.63,
  rearDownforceShare: 0.55,
  rearWeightFraction: 1 - C.chassis.frontWeightFraction,
  muLat: 1.03,
  muLong: 0.96,
  muLoadExp: 0.09,
  maxBrakeForceN:
    2 *
    C.brakes.maxTorqueNm *
    (C.brakes.front_bias / tyreRadius('front') + (1 - C.brakes.front_bias) / tyreRadius('rear')),
  // Peak crank power (the curve is kW) through the driveline: ≈ 239 kW at the wheels
  maxDrivePowerW: Math.max(...C.engine.powerCurve.map(([, kw]) => kw)) * 1000 * C.gearbox.efficiency,
  // Fifth reaches ≈ 71 m/s at the 6000 rpm limiter; power and drag stop it at ≈ 67 m/s
  vMaxMs: 72,
};

export const COPA_MONTANA_SIM_PROFILE: CarSimProfile = {
  id: 'copa-montana',
  config: COPA_MONTANA_CONFIG,
  hasErs: false,
  hasDrs: false,
  turbo: false,
  // [spec setup.ini]: pressures 16–30 psi; front camber −3…+0.5°, rear −3.1…+0.4°
  coldPsiRange: [16, 30],
  frontCamberRange: [-3, 0.5],
  rearCamberRange: [-3.1, 0.4],
  // 230° of rim lock each way on a 14.4:1 rack [spec car.ini STEER_LOCK, STEER_RATIO]
  steerRatio: 14.4,
  tcMinSpeedMs: E.tcMinSpeedKmh / 3.6,
  electronics: E,
  // Only the rear wing moves, 0–9° (6° by default) [spec setup.ini WING_2]
  aeroPackagesDeg: { low_downforce: [0, -4], balanced: [0, 0], high_downforce: [0, 3] },
  // Its grip on the flat per g of weight and downforce from 54 to 126 km/h: 1.05-1.07 (measure-ggv)
  padLateralMu: 1.06,
  // The autopilot plans on 85 % of this and corners on 1.1 × that. It brakes at 0.99 g from 54 km/h to 1.28 g from
  // 234 km/h at sea level (measure-ggv), the fronts at their grip and the rears at their torque; this meets both ends
  // and stays under it between, its aero part at ρ 1.06
  braking: { lowG: 0.97, aeroG: 0.31, refMs: 70 },
  // The steer the autopilot puts in ahead of its yaw loop: from the steer ramp's understeer, 1.38 °/g at 110 km/h [est]
  understeerRadPerMs2: 0.0025,
  speedProfile: COPA_MONTANA_PROFILE_CAR,
  // The GT3's line: closed-wheel grip on a little downforce
  racingLine: 'gt3',
  // Fuel flow with the engine's speed: 0.0056 l/s per 1000 rpm flat out, ≈ 0.034 l/s at 6000 rpm [spec car.ini FUEL
  // CONSUMPTION]
  fuelLPerS1000Rpm: 0.0056,
  // Levels index the electronics tables from the most intrusive (12). Pro: no aids, as the data has none. TC + ABS takes
  // TC 3 and ABS 3, Full ABS a tighter TC and ABS 6 (abs-levels.ts)
  assistDials: {
    pro: { tcLevel: 0, tc2Level: 6, absLevel: 0 },
    semi_pro: { tcLevel: 3, tc2Level: 6, absLevel: 3 },
    assisted: { tcLevel: 5, tc2Level: 9, absLevel: 6 },
  },
  // The autopilot's tables are the driver's (COPA_MONTANA_ELECTRONICS): the AI drives on the presets' own levels
  autopilotTc: { semi_pro: 3, assisted: 5 },
  autopilotAbs: { semi_pro: 3, assisted: 6 },
  // Planted GT3 keyboard steer-in, as the M6's [est]
  keyboardSteer: { lowSpeedRate: 1.18, highSpeedRate: 0.78, returnRate: 1.0 },
};

export function createCopaMontanaSim(track: BuiltTrackData, root?: THREE.Object3D | null): F12026CarSim {
  return new F12026CarSim(track, root, COPA_MONTANA_SIM_PROFILE);
}
