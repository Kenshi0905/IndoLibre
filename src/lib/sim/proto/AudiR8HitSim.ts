/**
 * The Audi R8 Hypercar in the simulator: the f12026-car adapter (`F12026CarSim`) driving `AUDI_R8_HIT_CONFIG`. A turbo
 * engine with a hybrid motor on its gearbox, run by the data's own four deployment maps and push button
 * (`AUDI_R8_HIT_CONFIG.electricDrive`); no DRS or push mode. Traction control and ABS from the data: pro drives on both
 * at the data's defaults.
 */
import type { BuiltTrackData } from '@/lib/track-data';
import type * as THREE from 'three';
import { type CarSimProfile, F12026CarSim } from '../f12026-car/F12026CarSim';
import { AUDI_R8_HIT_CONFIG, AUDI_R8_HIT_ELECTRONICS as E } from './AudiR8HitConfig';
import type { CarSoundSource } from '../CarAudio';
import type { SpeedProfileCarModel } from '../speed-profile';

/** Its own engine, turbo, gearbox and tyre sounds, ported from the car's own sound bank */
export const AUDI_R8_HIT_SOUND: CarSoundSource = {
  id: 'audi-r8-hit',
  assetDir: '/cars/audi-r8-hit/audio/',
  limiterRpm: AUDI_R8_HIT_CONFIG.gearbox.gears.redline_rpm,
  // Its traction control's sound only where the car's TC works, from 40 km/h [spec electronics.ini MIN_SPEED_KMH]
  tcSoundMinKmh: E.tcMinSpeedKmh,
};

const C = AUDI_R8_HIT_CONFIG;
const tyreRadius = (axle: 'front' | 'rear') => C.tyreCompounds[C.compoundSlots.soft][axle].radius;

/**
 * The R8's planning model for its lap-time line, braking zones, braking urgency and HUD target speed. Its aero at ρ
 * 1.06, as the other closed-wheel cars' plans are: CL·A 3.85 m² (downforce 2.04 v², 60 % of it on the rear axle) and
 * CD·A 1.2 m² (drag 0.64 v²), the mean of what the car makes held at 120-300 km/h (3.72-3.96 and 1.14-1.28 m²); brake
 * force and power at the wheels from the car's data. Its grip, eased by load, is fitted to the measured g-g-v table: at
 * sea level it corners on 92-99 % of the car's grip from 90 km/h up, and brakes on 93-103 % of it.
 */
export const AUDI_R8_HIT_PROFILE_CAR: SpeedProfileCarModel = {
  massKg: C.chassis.totalMassKg,
  downforceCoef: 2.04,
  dragCoef: 0.64,
  rearDownforceShare: 0.6,
  rearWeightFraction: 1 - C.chassis.frontWeightFraction,
  muLat: 1.37,
  muLong: 1.5,
  muLoadExp: 0.2,
  maxBrakeForceN:
    2 *
    C.brakes.maxTorqueNm *
    (C.brakes.front_bias / tyreRadius('front') + (1 - C.brakes.front_bias) / tyreRadius('rear')),
  // Peak crank power (the curve is kW) through the driveline, ≈ 471 kW at the wheels, and the hybrid's Medium map: 70 %
  // of its ≈ 200 kW from 140 to 280 km/h
  maxDrivePowerW: Math.max(...C.engine.powerCurve.map(([, kw]) => kw)) * 1000 * C.gearbox.efficiency + 0.7 * C.ers.ERS_MAX_DEPLOY,
  // Seventh reaches 98 m/s at the 9500 rpm limiter; power and drag stop it at 87 m/s (312 km/h at sea level)
  vMaxMs: 92,
};

export const AUDI_R8_HIT_SIM_PROFILE: CarSimProfile = {
  id: 'audi-r8-hit',
  config: AUDI_R8_HIT_CONFIG,
  hasErs: true,
  hasDrs: false,
  turbo: true,
  // [spec setup.ini]: pressures 16–26 psi, camber −4…−1° front, −4…0° rear
  coldPsiRange: [16, 26],
  frontCamberRange: [-4, -1],
  rearCamberRange: [-4, 0],
  // −0.04° (toe-out) front, +0.06° (toe-in) rear [derived suspensions.ini TOE_OUT]: each tie rod that much longer, 0.06 mm
  // on a 96 mm steering arm ahead of the front hub's kingpin axis, 0.2 mm on a 186 mm one behind the rear's
  staticToeDeg: { front: -0.04, rear: 0.06 },
  tcMinSpeedMs: E.tcMinSpeedKmh / 3.6,
  electronics: E,
  // The rear element goes 20–50° in 2° clicks (set 42) [spec setup.ini WING_5]; the front elements are fixed
  aeroPackagesDeg: { low_downforce: [0, -10], balanced: [0, 0], high_downforce: [0, 8] },
  // Its grip on the flat per g of weight and downforce, warm, from 54 to 126 km/h: 1.37-1.41 (measure-ggv; at 54 km/h
  // the tyres', 1.44 g, as its lock holds the table to 1.30 g there)
  padLateralMu: 1.4,
  // 180° of rim lock on an 18:1 rack [spec car.ini STEER_RATIO]
  steerRatio: 18,
  // The autopilot brakes on 85 % of this and corners on 1.1 × that. Sized for the corners, as the JS P4's: 1.1 × 0.85 ×
  // it is 97 % of the measured 1.30 g at 54 km/h, 2.04 g at 162 and 2.57 g at 234 (the brakes' own 1.64 / 2.37 /
  // 2.71 g)
  braking: { lowG: 1.26, aeroG: 1.41, refMs: 58 },
  // The steer the autopilot puts in ahead of its yaw loop: the LMDh's [est]
  understeerRadPerMs2: 0.003,
  speedProfile: AUDI_R8_HIT_PROFILE_CAR,
  // The closed-wheel line
  racingLine: 'gt3',
  // The data's fuel flow at full throttle against rpm, kg/h → kg/s: 3.84 kg/h at idle, 82.9 at 6990 rpm, 107.3 at the
  // 9500 rpm limiter [spec engine.ini FUEL_CONSUMPTION MAX_FUEL_FLOW_LUT fuel_flow.lut]
  fuelFlowCurveKgS: [
    [0, 3.84 / 3600],
    [1200, 3.84 / 3600],
    [1530, 5.43 / 3600],
    [2040, 8.02 / 3600],
    [2540, 13.6 / 3600],
    [3040, 37.4 / 3600],
    [3460, 38.3 / 3600],
    [3970, 44.3 / 3600],
    [4470, 51 / 3600],
    [4980, 57.4 / 3600],
    [5480, 64.1 / 3600],
    [5980, 70.9 / 3600],
    [6490, 77.3 / 3600],
    [6990, 82.9 / 3600],
    [7500, 88.1 / 3600],
    [8000, 95.3 / 3600],
    [8550, 100.9 / 3600],
    [9010, 104.6 / 3600],
    [9500, 107.3 / 3600],
  ],
  // Levels index the electronics tables from the most intrusive (12). Pro starts on the car's own aids: TC 2 (15 %) is
  // the level nearest the data's 20 %, ABS 1 (15.0 %) its 15 % (tc-levels.ts, abs-levels.ts); semi-pro takes ABS 2
  assistDials: {
    pro: { tcLevel: 2, tc2Level: 6, absLevel: 1 },
    semi_pro: { tcLevel: 2, tc2Level: 6, absLevel: 2 },
    assisted: { tcLevel: 5, tc2Level: 9, absLevel: 6 },
  },
  // The autopilot's tables are the driver's: the AI drives on the presets' own levels
  autopilotTc: { semi_pro: 2, assisted: 5 },
  autopilotAbs: { semi_pro: 2, assisted: 6 },
  // Light and short-locked, as the JS P4's [est]
  keyboardSteer: { lowSpeedRate: 1.35, highSpeedRate: 0.85, returnRate: 1 },
  // The motor is on the gearbox [spec ers.ini KINETIC: the data's one motor]
  motorOnGearbox: true,
};

export function createAudiR8HitSim(track: BuiltTrackData, root?: THREE.Object3D | null): F12026CarSim {
  return new F12026CarSim(track, root, AUDI_R8_HIT_SIM_PROFILE);
}
