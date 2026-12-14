/**
 * The Pagani Zonda C12R in the simulator: the f12026-car adapter (`F12026CarSim`) driving `ZONDA_C12R_CONFIG`. No ERS,
 * DRS or push mode. The data has no ABS and no traction control, so pro drives without either; semi-pro adds a light
 * TC and ABS (as the 496R's semi-pro adds the ABS its car doesn't have), and the AI, which brakes on the semi-pro aids,
 * doesn't lock the rears its brakes work on alone; assisted tightens both.
 */
import type { BuiltTrackData } from '@/lib/track-data';
import type * as THREE from 'three';
import { type CarSimProfile, F12026CarSim } from '../f12026-car/F12026CarSim';
import { ZONDA_C12R_CONFIG, ZONDA_C12R_ELECTRONICS as E } from './ZondaC12rConfig';
import type { CarSoundSource } from '../CarAudio';
import type { SpeedProfileCarModel } from '../speed-profile';

/** Its own engine, gearbox and tyre sounds, ported from the Assetto Corsa car's sound bank */
export const ZONDA_C12R_SOUND: CarSoundSource = {
  id: 'zonda-c12r',
  assetDir: '/cars/zonda-c12r/audio/',
  limiterRpm: ZONDA_C12R_CONFIG.gearbox.gears.redline_rpm,
  // The bank's own wind, scaled: its event curves put it 3 dB under the engine at 300 km/h in the cockpit (7 dB at
  // 200). At 0.2 it is 17 dB under at 300 and 21 dB at 200, quieter than the open cockpits' (the F1 2007's 10 dB at
  // 0.3, the LC25 bank's 13 dB), as a closed car's should be
  windGain: 0.2,
};

const C = ZONDA_C12R_CONFIG;
const tyreRadius = (axle: 'front' | 'rear') => C.tyreCompounds[C.compoundSlots.soft][axle].radius;

/**
 * The C12R's planning model for its lap-time line, braking zones, braking urgency and HUD target speed. Its aero at ρ
 * 1.06, as the other closed-wheel cars' plans are: CL·A 4.2 m² (downforce 2.23 v², 55 % of it on the rear axle) and
 * CD·A 0.87 m² (drag 0.46 v²), as the car measures on the flat; brake force and power at the wheels from the car's
 * data. Its grip per g of weight and downforce, warm on the flat at sea level (measure-ggv): 1.46 at 54 km/h, 1.34 at
 * 126, falling to 1.17 at 198 and 0.97 at 306 km/h, as the mod's tyres lose μ with load (LS_EXPY 0.6) and its preloaded
 * diff holds the rears together. A μ of 1.49 eased by the load factor n to the power -0.5 stays at 91-101 % of it. On
 * the brakes the mod's tyres grip harder with load
 * (LS_EXPX 1.2, DX_REF 4.0) until the rear brakes' torque runs out above ≈ 200 km/h: a braking μ of 1.4 on the same
 * easing never plans a stop shorter than the car makes on its ABS from 100 or 200 km/h
 * (scripts/verify/verify-zonda-c12r.ts).
 */
export const ZONDA_C12R_PROFILE_CAR: SpeedProfileCarModel = {
  massKg: C.chassis.totalMassKg,
  downforceCoef: 2.23,
  dragCoef: 0.46,
  rearDownforceShare: 0.55,
  rearWeightFraction: 1 - C.chassis.frontWeightFraction,
  muLat: 1.49,
  muLong: 1.4,
  muLoadExp: 0.5,
  maxBrakeForceN:
    2 *
    C.brakes.maxTorqueNm *
    (C.brakes.front_bias / tyreRadius('front') + (1 - C.brakes.front_bias) / tyreRadius('rear')),
  // Peak crank power (the curve is kW) through the driveline: ≈ 448 kW at the wheels
  maxDrivePowerW: Math.max(...C.engine.powerCurve.map(([, kw]) => kw)) * 1000 * C.gearbox.efficiency,
  // Sixth reaches 100 m/s at the 8000 rpm limiter; power and drag stop it short of that
  vMaxMs: 100,
};

export const ZONDA_C12R_SIM_PROFILE: CarSimProfile = {
  id: 'zonda-c12r',
  config: ZONDA_C12R_CONFIG,
  hasErs: false,
  hasDrs: false,
  turbo: false,
  // Double-wishbone silhouette racer: slick cold pressures around the 19 psi static, race camber around the −1° default
  coldPsiRange: [15, 30],
  frontCamberRange: [-4, -0.5],
  rearCamberRange: [-3, 0],
  // 270° of rim lock each way on a 15:1 rack [spec car.ini STEER_LOCK, STEER_RATIO]
  steerRatio: 15,
  tcMinSpeedMs: E.tcMinSpeedKmh / 3.6,
  electronics: E,
  // No wing to trim [spec setup.ini, empty]
  aeroPackagesDeg: { low_downforce: [0, 0], balanced: [0, 0], high_downforce: [0, 0] },
  // Its grip on the flat per g of weight and downforce, warm, from 54 to 126 km/h: 1.34-1.46 (measure-ggv)
  padLateralMu: 1.4,
  // The autopilot plans on 85 % of this and corners on 1.1 × that. It brakes at 1.43 g from 54 km/h to 2.69 g from
  // 306 km/h at sea level (measure-ggv); this meets both ends and stays under it between, its aero part at ρ 1.06
  braking: { lowG: 1.38, aeroG: 1.31, refMs: 85 },
  // The steer the autopilot puts in ahead of its yaw loop: the 496R's [est]. The steer ramp reads about the 496R's
  // understeer on this car (0.67 °/g against 0.62 at 200 km/h), and on its figure the autopilot keeps inside its kerb
  // room round Rwanda; on twice it, the classic cars', it ran 0.47 m past it for 0.2 s a lap
  // (scripts/verify/verify-zonda-c12r.ts)
  understeerRadPerMs2: 0.0035,
  speedProfile: ZONDA_C12R_PROFILE_CAR,
  // The GT3's line: closed-wheel grip and downforce, as the other prototypes
  racingLine: 'gt3',
  // Fuel flow with the engine's speed: 0.0025 l/s per 1000 rpm flat out, 0.02 l/s at 8000 rpm [spec car.ini FUEL
  // CONSUMPTION]
  fuelLPerS1000Rpm: 0.0025,
  // Levels index the electronics tables from the most intrusive (12). Pro: no aids, as the data has none. TC + ABS takes
  // TC 3 and ABS 3, Full ABS a tighter TC and ABS 6 (abs-levels.ts)
  assistDials: {
    pro: { tcLevel: 0, tc2Level: 6, absLevel: 0 },
    semi_pro: { tcLevel: 3, tc2Level: 6, absLevel: 3 },
    assisted: { tcLevel: 5, tc2Level: 9, absLevel: 6 },
  },
  // The autopilot's tables are the driver's (ZONDA_C12R_ELECTRONICS): the AI drives on the presets' own levels
  autopilotTc: { semi_pro: 3, assisted: 5 },
  autopilotAbs: { semi_pro: 3, assisted: 6 },
  // Planted GT3 keyboard steer-in, as the M6's [est]
  keyboardSteer: { lowSpeedRate: 1.18, highSpeedRate: 0.78, returnRate: 1.0 },
};

export function createZondaC12rSim(track: BuiltTrackData, root?: THREE.Object3D | null): F12026CarSim {
  return new F12026CarSim(track, root, ZONDA_C12R_SIM_PROFILE);
}
