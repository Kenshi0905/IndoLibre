/**
 * The ETSEIB Motorsport CAT04 in the simulator: the f12026-car adapter (`F12026CarSim`) driving `CAT04_CONFIG`. No
 * ERS, DRS or push mode. The data has no ABS and no traction control, so pro drives without either; semi-pro adds a
 * light TC and ABS, and assisted tightens both. Its gearbox is a motorcycle's, neutral between first and second (the
 * driver's paddles by hand; the auto box and the AI go between first and second directly).
 */
import type { BuiltTrackData } from '@/lib/track-data';
import type * as THREE from 'three';
import { type CarSimProfile, F12026CarSim } from '../f12026-car/F12026CarSim';
import { CAT04_CONFIG, CAT04_ELECTRONICS as E } from './Cat04Config';
import type { CarSoundSource } from '../CarAudio';
import type { SpeedProfileCarModel } from '../speed-profile';

/** Its own engine, gearbox and tyre sounds, ported from the mod's sound bank */
export const CAT04_SOUND: CarSoundSource = {
  id: 'cat04',
  assetDir: '/cars/cat04/audio/',
  limiterRpm: CAT04_CONFIG.gearbox.gears.redline_rpm,
  windGain: 0.3,
};

const C = CAT04_CONFIG;
const tyreRadius = (axle: 'front' | 'rear') => C.tyreCompounds[C.compoundSlots.soft][axle].radius;
/** Air density the plans are written at */
const PLAN_AIR = 1.06;

/**
 * The CAT04's planning model for its lap-time line, braking zones, braking urgency and HUD target speed. Its aero at ρ
 * 1.06, as the other cars' plans are: the body lifts (CL·A −0.18 m²) and drags CD·A 0.717 m². Brake force and power
 * at the wheels from the car's data. Its grip per g of weight, warm on the flat at sea level (measure-ggv): 1.27 to
 * 1.35 g from 43 to 108 km/h, the front axle taking half the load transfer on 43 % of the weight (its springs, bars and
 * roll centres), so a μ of 1.27 corners on 96-100 % of it. On its ABS it stops at 1.34 g on average from 100 km/h and
 * 1.15 g from 60 to 30, but in first the engine's inertia holds the rears up (0.9 g from 50 km/h to a stop): a braking
 * μ of 1.1 with the drag never plans a stop shorter than it makes from 60 or 100 km/h
 */
export const CAT04_PROFILE_CAR: SpeedProfileCarModel = {
  massKg: C.chassis.totalMassKg,
  downforceCoef: (PLAN_AIR / 2) * (C.aero.front_lift + C.aero.rear_lift),
  dragCoef: (PLAN_AIR / 2) * C.aero.drag,
  rearDownforceShare: C.aero.rear_lift / (C.aero.front_lift + C.aero.rear_lift),
  rearWeightFraction: 1 - C.chassis.frontWeightFraction,
  muLat: 1.27,
  muLong: 1.1,
  muLoadExp: 0.5,
  maxBrakeForceN:
    2 *
    C.brakes.maxTorqueNm *
    (C.brakes.front_bias / tyreRadius('front') + (1 - C.brakes.front_bias) / tyreRadius('rear')),
  // Peak crank power (the curve is kW) through the driveline: ≈ 52 kW at the wheels
  maxDrivePowerW: Math.max(...C.engine.powerCurve.map(([, kw]) => kw)) * 1000 * C.gearbox.efficiency,
  // Sixth reaches 30 m/s (108 km/h) at the 12 000 rpm limiter on the 12/51 sprockets
  vMaxMs: 30.2,
};

export const CAT04_SIM_PROFILE: CarSimProfile = {
  id: 'cat04',
  config: CAT04_CONFIG,
  hasErs: false,
  hasDrs: false,
  turbo: false,
  // [spec setup.ini PRESSURE_*: 1–25 psi], camber [spec CAMBER_*: front −0.8 to 1.6°, rear −2.3 to 0.3°]
  coldPsiRange: [1, 25],
  frontCamberRange: [-0.8, 1.6],
  rearCamberRange: [-2.3, 0.3],
  // 100° of rim lock each way on a 5.04:1 rack [spec car.ini STEER_LOCK, STEER_RATIO]
  steerRatio: 5.04,
  tcMinSpeedMs: E.tcMinSpeedKmh / 3.6,
  electronics: E,
  // No wings to trim
  aeroPackagesDeg: { low_downforce: [0, 0], balanced: [0, 0], high_downforce: [0, 0] },
  // Its grip on the flat per g of weight, warm, from 43 to 108 km/h: 1.27-1.35 (measure-ggv)
  padLateralMu: 1.3,
  // The autopilot plans on 85 % of this and corners on 1.1 × that. It brakes at 0.72 g in first at 22 km/h (the
  // engine's inertia) and 1.4-1.6 g from 54 km/h up (measure-ggv): the speed term is its gears', not downforce
  braking: { lowG: 0.8, aeroG: 0.8, refMs: 24 },
  // The steer the autopilot puts in ahead of its yaw loop, as the Zonda's [est]
  understeerRadPerMs2: 0.0035,
  speedProfile: CAT04_PROFILE_CAR,
  // The road cars' line where a circuit has one for it, else the GT3's: no downforce, a light car
  racingLine: 'road',
  // Fuel flow with the engine's speed: 0.0008 l/s per 1000 rpm [spec car.ini FUEL CONSUMPTION]
  fuelLPerS1000Rpm: 0.0008,
  // Levels index the electronics tables from the most intrusive (12). Pro: no aids, as the data has none. TC + ABS takes
  // TC 3 and ABS 3, Full ABS a tighter TC and ABS 6 (abs-levels.ts)
  assistDials: {
    pro: { tcLevel: 0, tc2Level: 6, absLevel: 0 },
    semi_pro: { tcLevel: 3, tc2Level: 6, absLevel: 3 },
    assisted: { tcLevel: 5, tc2Level: 9, absLevel: 6 },
  },
  // The autopilot's tables are the driver's (CAT04_ELECTRONICS): the AI drives on the presets' own levels
  autopilotTc: { semi_pro: 3, assisted: 5 },
  autopilotAbs: { semi_pro: 3, assisted: 6 },
};

export function createCat04Sim(track: BuiltTrackData, root?: THREE.Object3D | null): F12026CarSim {
  return new F12026CarSim(track, root, CAT04_SIM_PROFILE);
}
