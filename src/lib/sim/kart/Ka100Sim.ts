/**
 * The KA100 Senior sprint kart in the simulator: the f12026-car adapter (`F12026CarSim`) driving `KA100_KART_CONFIG`.
 * No ERS, DRS, push mode or wings, no ABS and no traction control: pro and semi-pro leave the TC off, semi-pro adds a
 * light ABS for the AI (which brakes on the semi-pro aids) and assisted adds both, so a keyboard or pad driver can stop
 * a kart whose locked axle swaps ends.
 *
 * Its steering ratio, tyre pressures and fuel use come from ohyeah2389's kart mod
 * (https://github.com/ohyeah2389/Modular-Kart, commit 70189a03), licensed under Creative Commons
 * Attribution-NonCommercial-ShareAlike 4.0 (https://creativecommons.org/licenses/by-nc-sa/4.0/); this file is under the
 * same licence. Changes: those values mapped onto this sim's profile, the rest this sim's own measurements of the kart.
 */
import type { BuiltTrackData } from '@/lib/track-data';
import type * as THREE from 'three';
import { type CarSimProfile, F12026CarSim } from '../f12026-car/F12026CarSim';
import { KA100_KART_CONFIG, KA100_KART_ELECTRONICS as E } from './Ka100Config';
import type { CarSoundSource } from '../CarAudio';
import type { SpeedProfileCarModel } from '../speed-profile';

const C = KA100_KART_CONFIG;
const TYRE = C.tyreCompounds.PhysicsTyreCompound_Kart_Slick;
const AIR = 0.5 * C.aero.airDensity;

/**
 * A stand-in until the kart has its own sound: Alpadev's Sodi RT10 kart bank (`scripts/audio/car_configs.json`), a
 * two-stroke single recorded from 1 700 to 11 000 rpm and played on up to the KA100's 16 000. Hosted (on
 * librecorsa.org); while it loads the kart is silent, not on the bundled V6's loops
 */
export const KA100_KART_SOUND: CarSoundSource = {
  id: 'ka100',
  assetDir: '/cars/ka100/audio/',
  limiterRpm: C.gearbox.gears.redline_rpm,
  noFallback: true,
};

/**
 * The kart's planning model for its lap-time line, braking zones, braking urgency and HUD target speed. The speed
 * profile's traction limit reads the driven axle, the rear. The body lifts a little (CL·A −0.16) and drags CD·A
 * 0.41 m². Grip as this sim measures it: ≈ 1.1 g on four wheels, its inside rear dragging, and 1.55 to 1.6 g on three
 * from 30 to 95 km/h (`scripts/ai/measure-ggv.ts`), so the plan corners on 1.4, a driver's margin under it; a full pedal
 * stops it from 80 km/h in 33 m (0.75 g on average), so the plan brakes on 0.7
 */
export const KA100_KART_PROFILE_CAR: SpeedProfileCarModel = {
  massKg: C.chassis.totalMassKg,
  downforceCoef: AIR * (C.aero.front_lift + C.aero.rear_lift),
  dragCoef: AIR * C.aero.drag,
  rearDownforceShare: C.aero.rear_lift / (C.aero.front_lift + C.aero.rear_lift),
  // The whole kart's: the body's CG with the hubs at their axles
  rearWeightFraction:
    1 - (C.chassis.frontWeightFraction * (C.chassis.totalMassKg - 2 * C.chassis.unsprungMassFront - 2 * C.chassis.unsprungMassRear) + 2 * C.chassis.unsprungMassFront) / C.chassis.totalMassKg,
  muLat: 1.4,
  muLong: 0.7,
  // Two rear discs, no front brakes
  maxBrakeForceN: (2 * C.brakes.maxTorqueNm * (1 - C.brakes.front_bias)) / TYRE.rear.radius,
  // Peak crank power (the curve is kW) through the driveline
  maxDrivePowerW: Math.max(...C.engine.powerCurve.map(([, kw]) => kw)) * 1000 * C.gearbox.efficiency,
  // The 16 000 rpm limiter in its one gear: 99 km/h
  vMaxMs: 27.5,
};

export const KA100_KART_SIM_PROFILE: CarSimProfile = {
  id: 'ka100',
  config: KA100_KART_CONFIG,
  hasErs: false,
  hasDrs: false,
  turbo: false,
  // [spec setup.ini PRESSURE_*: 0–30 psi], from 8: an empty tyre is no setting
  coldPsiRange: [8, 30],
  // Eccentric kingpin pills on the front spindles (−2…+1°, default 0°); solid rear axle has fixed 0° camber
  frontCamberRange: [-2, 1],
  rearCamberRange: [0, 0],
  tcMinSpeedMs: E.tcMinSpeedKmh / 3.6,
  electronics: E,
  // No wings to trim
  aeroPackagesDeg: { low_downforce: [0, 0], balanced: [0, 0], high_downforce: [0, 0] },
  // The grip the keyboard and pad assist steers for: the kart's on three wheels (≈ 1.6 g). At 1.1 its yaw guard pulled
  // the steering back as soon as the inside rear lifted, and a held key cycled the kart on and off three wheels
  padLateralMu: 1.55,
  // 70° of rim lock each way on a 2.41:1 steering [spec car.ini STEER_LOCK, STEER_RATIO]
  steerRatio: 2.41,
  // 0.75 g on the brakes on average from 80 km/h; drag and the little lift about cancel
  braking: { lowG: 0.75, aeroG: 0, refMs: 25 },
  speedProfile: KA100_KART_PROFILE_CAR,
  // The road cars' line where a circuit has one for it, else the GT3's
  racingLine: 'road',
  // Its own driver keeps to the asphalt until a field of karts has raced on the kerbs
  aiOwnKerbShare: 0,
  // Fuel flow with the engine's speed: 0.0022 l/s per 1000 rpm flat out [spec car.ini FUEL CONSUMPTION, marked a guess]
  fuelLPerS1000Rpm: 0.0022,
  // Levels index the electronics tables from the most intrusive (12). No ABS on any preset: a KA100 has none, and in
  // the wet ours stopped longer with it than locked (abs-levels report). The autopilot keeps its own below
  assistDials: {
    pro: { tcLevel: 0, tc2Level: 6, absLevel: 0 },
    semi_pro: { tcLevel: 0, tc2Level: 6, absLevel: 0 },
    assisted: { tcLevel: 6, tc2Level: 9, absLevel: 0 },
  },
  autopilotTc: { semi_pro: 0, assisted: 9 },
  autopilotAbs: { semi_pro: 6, assisted: 9 },
};

export function createKa100KartSim(track: BuiltTrackData, root?: THREE.Object3D | null): F12026CarSim {
  return new F12026CarSim(track, root, KA100_KART_SIM_PROFILE);
}
