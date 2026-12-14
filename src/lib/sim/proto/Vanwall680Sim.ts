/**
 * The Vanwall Vandervell 680 in the simulator: the f12026-car adapter (`F12026CarSim`) driving `VANWALL_680_CONFIG`. A
 * naturally aspirated engine, no hybrid, DRS or push mode. Traction control from the data and no ABS: pro drives on its
 * TC alone.
 */
import type { BuiltTrackData } from '@/lib/track-data';
import type * as THREE from 'three';
import { type CarSimProfile, F12026CarSim } from '../f12026-car/F12026CarSim';
import { VANWALL_680_CONFIG, VANWALL_680_ELECTRONICS as E } from './Vanwall680Config';
import type { CarSoundSource } from '../CarAudio';
import type { SpeedProfileCarModel } from '../speed-profile';

/** Its own engine, gearbox and tyre sounds, ported from the car's own sound bank */
export const VANWALL_680_SOUND: CarSoundSource = {
  id: 'vanwall-680',
  assetDir: '/cars/vanwall-680/audio/',
  limiterRpm: VANWALL_680_CONFIG.gearbox.gears.redline_rpm,
  // Its traction control's sound only where the car's TC works, from 20 km/h [spec electronics.ini MIN_SPEED_KMH]
  tcSoundMinKmh: E.tcMinSpeedKmh,
};

const C = VANWALL_680_CONFIG;
const tyreRadius = (axle: 'front' | 'rear') => C.tyreCompounds[C.compoundSlots.soft][axle].radius;

/**
 * The 680's planning model for its lap-time line, braking zones, braking urgency and HUD target speed. Its aero at ρ
 * 1.06, as the other closed-wheel cars' plans are: CL·A 3.0 m² (downforce 1.59 v², 48 % of it on the rear axle) and
 * CD·A 0.89 m² (drag 0.47 v²). The car's own downforce falls with speed as it sinks onto the diffuser's table: CL·A 3.47
 * m² at 60 km/h, 3.39 at 160, 2.70 at 250 and 2.22 at 300, the front's share 50 → 55 %; 3.0 is what it makes at 200-220
 * km/h, where its fast corners are. Brake force and power at the wheels from the car's data. Its grip, eased by load,
 * is fitted to the measured g-g-v table: at sea level it corners on 92-101 % of the car's grip, and never plans a stop
 * shorter than the AI's own (22.2 m from 100 km/h, 79.1 m from 200).
 */
export const VANWALL_680_PROFILE_CAR: SpeedProfileCarModel = {
  massKg: C.chassis.totalMassKg,
  downforceCoef: 1.59,
  dragCoef: 0.47,
  rearDownforceShare: 0.48,
  rearWeightFraction: 1 - C.chassis.frontWeightFraction,
  muLat: 1.55,
  muLong: 1.65,
  muLoadExp: 0.35,
  maxBrakeForceN:
    2 *
    C.brakes.maxTorqueNm *
    (C.brakes.front_bias / tyreRadius('front') + (1 - C.brakes.front_bias) / tyreRadius('rear')),
  // Peak crank power (the curve is kW) through the driveline: ≈ 475 kW at the wheels
  maxDrivePowerW: Math.max(...C.engine.powerCurve.filter(([rpm]) => rpm <= C.gearbox.gears.redline_rpm).map(([, kw]) => kw)) * 1000 * C.gearbox.efficiency,
  // Sixth reaches 98 m/s at the 8850 rpm limiter; power and drag stop it near 93 m/s (335 km/h at sea level)
  vMaxMs: 95,
};

export const VANWALL_680_SIM_PROFILE: CarSimProfile = {
  id: 'vanwall-680',
  config: VANWALL_680_CONFIG,
  hasErs: false,
  hasDrs: false,
  turbo: false,
  // [spec setup.ini]: pressures 15–40 psi, camber −4…−1.2° front, −3.5…+0.5° rear
  coldPsiRange: [15, 40],
  frontCamberRange: [-4, -1.2],
  rearCamberRange: [-3.5, 0.5],
  // −0.08° (toe-out) front [derived suspensions.ini TOE_OUT]: the tie rod 0.2 mm longer on a 142 mm steering arm ahead
  // of the front hub's kingpin axis; the rear has none
  staticToeDeg: { front: -0.08, rear: 0 },
  tcMinSpeedMs: E.tcMinSpeedKmh / 3.6,
  electronics: E,
  // The splitter goes 0–6° and the rear wing 1–10° in 1° clicks (both set 4) [spec setup.ini WING_1, WING_2]
  aeroPackagesDeg: { low_downforce: [-2, -3], balanced: [0, 0], high_downforce: [2, 4] },
  // Its grip on the flat per g of weight and downforce, warm, from 54 to 126 km/h: 1.48-1.52 (measure-ggv)
  padLateralMu: 1.5,
  // 180° of rim lock on a 13:1 rack [spec car.ini STEER_RATIO]
  steerRatio: 13,
  // The autopilot brakes on 85 % of this and corners on 1.1 × that. Its ABS stop holds less than its tyres corner on at
  // low speed (1.23 g at 54 km/h against 1.58 g), so 85 % of it is 98 % of that stop there; from 90 km/h up 1.1 × 0.85
  // × it is 83-98 % of the measured corner (1.42 of 1.71 g at 90 km/h, 1.78 of 1.99 at 162, 2.35 of 2.39 at 234)
  braking: { lowG: 1.35, aeroG: 1.27, refMs: 68 },
  // The steer the autopilot puts in ahead of its yaw loop: the R8 Hypercar's [est]
  understeerRadPerMs2: 0.003,
  speedProfile: VANWALL_680_PROFILE_CAR,
  // The closed-wheel line
  racingLine: 'gt3',
  // Fuel flow with the engine's speed: 0.0011 l/s per 1000 rpm flat out, ≈ 0.009 l/s at 8000 rpm [spec car.ini FUEL
  // CONSUMPTION]
  fuelLPerS1000Rpm: 0.0011,
  // Levels index the electronics tables from the most intrusive (12). Pro starts on the car's own traction control: TC 3
  // (9.1 %) is the level nearest the data's 10 % (tc-levels.ts); no ABS: the car has none. TC + ABS takes ABS 3 and
  // Full ABS 6 (abs-levels.ts)
  assistDials: {
    pro: { tcLevel: 3, tc2Level: 6, absLevel: 0 },
    semi_pro: { tcLevel: 4, tc2Level: 6, absLevel: 3 },
    assisted: { tcLevel: 6, tc2Level: 9, absLevel: 6 },
  },
  // The autopilot's TC indexes the data's switch positions: 7 is its default 10 %, 11 its 6 %
  autopilotTc: { semi_pro: 7, assisted: 11 },
  autopilotAbs: { semi_pro: 3, assisted: 6 },
  // Light and short-locked, as the JS P4's [est]
  keyboardSteer: { lowSpeedRate: 1.35, highSpeedRate: 0.85, returnRate: 1 },
};

export function createVanwall680Sim(track: BuiltTrackData, root?: THREE.Object3D | null): F12026CarSim {
  return new F12026CarSim(track, root, VANWALL_680_SIM_PROFILE);
}
