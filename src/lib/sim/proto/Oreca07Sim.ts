/**
 * The Oreca 07 in the simulator: the f12026-car adapter (`F12026CarSim`) driving `ORECA_07_CONFIG`. No ERS, DRS or push
 * mode. The car has traction control and no ABS [spec electronics.ini]: pro drives on its TC alone; semi-pro adds a
 * light ABS (as the JS P4's semi-pro does), so the AI, which brakes on the semi-pro aids, doesn't lock its fronts;
 * assisted tightens both.
 */
import type { BuiltTrackData } from '@/lib/track-data';
import type * as THREE from 'three';
import { type CarSimProfile, F12026CarSim } from '../f12026-car/F12026CarSim';
import { ORECA_07_CONFIG, ORECA_07_ELECTRONICS as E } from './Oreca07Config';
import type { CarSoundSource } from '../CarAudio';
import type { SpeedProfileCarModel } from '../speed-profile';

/** Its own engine, gearbox and tyre sounds, ported from the car's own sound bank */
export const ORECA_07_SOUND: CarSoundSource = {
  id: 'oreca-07',
  assetDir: '/cars/oreca-07/audio/',
  limiterRpm: ORECA_07_CONFIG.gearbox.gears.redline_rpm,
  // Its traction control's sound only where the car's TC works, from 50 km/h [spec electronics.ini MIN_SPEED_KMH]
  tcSoundMinKmh: E.tcMinSpeedKmh,
};

const C = ORECA_07_CONFIG;
const tyreRadius = (axle: 'front' | 'rear') => C.tyreCompounds[C.compoundSlots.soft][axle].radius;

/**
 * The Oreca's planning model for its lap-time line, braking zones, braking urgency and HUD target speed. Its aero at ρ
 * 1.06, as the other closed-wheel cars' plans are: CL·A 3.62 m² (downforce 1.92 v², 63 % of it on the rear axle) and
 * CD·A 0.7 m² (drag 0.37 v²), the mean of what the car makes held at 120-300 km/h (3.51-3.73 and 0.69-0.72 m²); brake
 * force and power at the wheels from the car's data. Its grip, eased by load, is fitted to the measured g-g-v table.
 */
export const ORECA_07_PROFILE_CAR: SpeedProfileCarModel = {
  massKg: C.chassis.totalMassKg,
  downforceCoef: 1.92,
  dragCoef: 0.37,
  rearDownforceShare: 0.63,
  rearWeightFraction: 1 - C.chassis.frontWeightFraction,
  muLat: 1.55,
  muLong: 1.5,
  muLoadExp: 0.42,
  maxBrakeForceN:
    2 *
    C.brakes.maxTorqueNm *
    (C.brakes.front_bias / tyreRadius('front') + (1 - C.brakes.front_bias) / tyreRadius('rear')),
  // Peak crank power (the curve is kW) through the driveline: ≈ 384 kW at the wheels
  maxDrivePowerW: Math.max(...C.engine.powerCurve.map(([, kw]) => kw)) * 1000 * C.gearbox.efficiency,
  // Sixth reaches 91.5 m/s at the 9000 rpm limiter (329 km/h), short of where power and drag would stop it
  vMaxMs: 91.5,
};

export const ORECA_07_SIM_PROFILE: CarSimProfile = {
  id: 'oreca-07',
  config: ORECA_07_CONFIG,
  hasErs: false,
  hasDrs: false,
  turbo: false,
  // [spec setup.ini]: pressures 18–30 psi, camber −4…−1.2° front, −3.5…0.5° rear
  coldPsiRange: [18, 30],
  frontCamberRange: [-4, -1.2],
  rearCamberRange: [-3.5, 0.5],
  // None at the front, +0.2° (toe-in) at the rear [derived suspensions.ini TOE_OUT]: each rear tie rod 0.5 mm longer on a
  // 143 mm steering arm behind the hub's kingpin axis
  staticToeDeg: { front: 0, rear: 0.2 },
  tcMinSpeedMs: E.tcMinSpeedKmh / 3.6,
  electronics: E,
  // The rear wing goes 0–100 in steps of 20 (set 80) [spec setup.ini WING_2]; the front elements are fixed
  aeroPackagesDeg: { low_downforce: [0, -20], balanced: [0, 0], high_downforce: [0, 20] },
  // Its grip on the flat per g of weight and downforce, warm, from 54 to 126 km/h: 1.44-1.57 (measure-ggv; at 54 km/h
  // the tyres', as its lock holds the table to 1.41 g there)
  padLateralMu: 1.5,
  // 180° of rim lock on a 15:1 rack [spec car.ini STEER_RATIO]
  steerRatio: 15,
  // The autopilot brakes on 85 % of this and corners on 1.1 × that. Sized for the corners, as the JS P4's: 1.1 × 0.85 ×
  // it is 97 % of the measured 1.41 g at 54 km/h, 1.97 g at 162 and 2.35 g at 234 (the brakes' own 1.27 / 2.13 / 2.30 g)
  braking: { lowG: 1.39, aeroG: 1.05, refMs: 57 },
  // The steer the autopilot puts in ahead of its yaw loop: the JS P4's [est]
  understeerRadPerMs2: 0.0035,
  speedProfile: ORECA_07_PROFILE_CAR,
  // The closed-wheel line
  racingLine: 'gt3',
  // Fuel flow with the engine's speed: 0.002 l/s per 1000 rpm flat out, 0.017 l/s at 8500 rpm [spec car.ini FUEL
  // CONSUMPTION]
  fuelLPerS1000Rpm: 0.002,
  // Levels index the electronics tables from the most intrusive (12). Pro starts on the car's own traction control: the
  // data's default, 7 % wheelspin, is 0.65 × the slick's peak, a damp-track level (TC 7) on the scale every car shares,
  // so Pro takes the dry-race level nearest it, TC 4 (8.7 %, tc-levels.ts); no ABS: the car has none. TC + ABS adds
  // ABS 3, Full TC 5 and ABS 6 (abs-levels.ts)
  assistDials: {
    pro: { tcLevel: 4, tc2Level: 6, absLevel: 0 },
    semi_pro: { tcLevel: 4, tc2Level: 6, absLevel: 3 },
    assisted: { tcLevel: 5, tc2Level: 9, absLevel: 6 },
  },
  // The autopilot drives on the data's default, TC 7 (6.7 %, nearest its 7 %), and one level tighter on the assisted aids
  autopilotTc: { semi_pro: 7, assisted: 8 },
  autopilotAbs: { semi_pro: 3, assisted: 6 },
  // Light and short-locked, as the JS P4's [est]
  keyboardSteer: { lowSpeedRate: 1.35, highSpeedRate: 0.85, returnRate: 1 },
};

export function createOreca07Sim(track: BuiltTrackData, root?: THREE.Object3D | null): F12026CarSim {
  return new F12026CarSim(track, root, ORECA_07_SIM_PROFILE);
}
