/**
 * The Ligier JS P4 in the simulator: the f12026-car adapter (`F12026CarSim`) driving `LIGIER_JSP4_CONFIG`. No ERS, DRS
 * or push mode. The real car has traction control and no ABS: pro drives on the data's TC alone; semi-pro adds a light
 * ABS (as the 496R's semi-pro does), so the AI, which brakes on the semi-pro aids, doesn't lock its fronts; assisted
 * tightens both.
 */
import type { BuiltTrackData } from '@/lib/track-data';
import type * as THREE from 'three';
import { type CarSimProfile, F12026CarSim } from '../f12026-car/F12026CarSim';
import { LIGIER_JSP4_CONFIG, LIGIER_JSP4_ELECTRONICS as E } from './LigierJsp4Config';
import type { CarSoundSource } from '../CarAudio';
import type { SpeedProfileCarModel } from '../speed-profile';

/** Its own engine, gearbox and tyre sounds, ported from the car's own sound bank */
export const LIGIER_JSP4_SOUND: CarSoundSource = {
  id: 'ligier-jsp4',
  assetDir: '/cars/ligier-jsp4/audio/',
  limiterRpm: LIGIER_JSP4_CONFIG.gearbox.gears.redline_rpm,
  // Its traction control's sound only where the real car's TC works, from 40 km/h [spec electronics.ini MIN_SPEED_KMH]
  tcSoundMinKmh: E.tcMinSpeedKmh,
};

const C = LIGIER_JSP4_CONFIG;
const tyreRadius = (axle: 'front' | 'rear') => C.tyreCompounds[C.compoundSlots.soft][axle].radius;

/**
 * The JS P4's planning model for its lap-time line, braking zones, braking urgency and HUD target speed. Its aero at ρ
 * 1.06, as the other closed-wheel cars' plans are: CL·A 2.8 m² (downforce 1.48 v², 65 % of it on the rear axle) and
 * CD·A 1.08 m² (drag 0.57 v²), as the car measures on the flat between 160 and 230 km/h (2.5 m² of CL·A to 130 km/h,
 * 3.2 at 234 as the splitter nears the ground, 2.9 at 250); brake force and power at the wheels from the car's data.
 * Its grip per g of weight and downforce, warm on the flat at sea level (measure-ggv): 1.28 at 54 km/h, 1.20 at 126,
 * 1.10 at 198 and 1.03 at 234, as its tyres lose μ with load. A μ of 1.3 eased by the load factor n to the power -0.44
 * corners on 92-101 % of what it holds at every speed: the plan's one CL·A can't follow the splitter's climb to 3.3 m²
 * at 234 km/h, where it is lowest. On the brakes it pulls 1.58 g per g at 54 km/h (its tyres' 7 % BRAKE_DX_MOD), and
 * its brakes' torque stops it at 1.87 g at most: a braking μ of 1.5 on the same easing never plans a stop shorter than
 * the car makes on its ABS from 100 or 200 km/h (scripts/verify/verify-ligier-jsp4.ts).
 */
export const LIGIER_JSP4_PROFILE_CAR: SpeedProfileCarModel = {
  massKg: C.chassis.totalMassKg,
  downforceCoef: 1.48,
  dragCoef: 0.57,
  rearDownforceShare: 0.65,
  rearWeightFraction: 1 - C.chassis.frontWeightFraction,
  muLat: 1.3,
  muLong: 1.5,
  muLoadExp: 0.44,
  maxBrakeForceN:
    2 *
    C.brakes.maxTorqueNm *
    (C.brakes.front_bias / tyreRadius('front') + (1 - C.brakes.front_bias) / tyreRadius('rear')),
  // Peak crank power (the curve is kW) through the driveline: ≈ 249 kW at the wheels
  maxDrivePowerW: Math.max(...C.engine.powerCurve.map(([, kw]) => kw)) * 1000 * C.gearbox.efficiency,
  // Sixth reaches 73 m/s at the 7000 rpm limiter; power and drag stop it at 70 m/s (252 km/h)
  vMaxMs: 76,
};

export const LIGIER_JSP4_SIM_PROFILE: CarSimProfile = {
  id: 'ligier-jsp4',
  config: LIGIER_JSP4_CONFIG,
  hasErs: false,
  hasDrs: false,
  turbo: false,
  // [spec setup.ini]: pressures 20–36 psi, camber −4…0° at both ends
  coldPsiRange: [20, 36],
  frontCamberRange: [-4, 0],
  rearCamberRange: [-4, 0],
  tcMinSpeedMs: E.tcMinSpeedKmh / 3.6,
  electronics: E,
  // The rear wing goes 0–60° in 10° clicks (set 30) [spec setup.ini WING_2]; the splitter is fixed
  aeroPackagesDeg: { low_downforce: [0, -10], balanced: [0, 0], high_downforce: [0, 10] },
  // Its grip on the flat per g of weight and downforce, warm, from 54 to 126 km/h: 1.20-1.28 (measure-ggv)
  padLateralMu: 1.25,
  // 180° of rim lock on a 15:1 rack [spec car.ini STEER_RATIO]
  steerRatio: 15,
  // The autopilot brakes on 85 % of this and corners on 1.1 × that. This car brakes harder than it corners (its tyres'
  // 7 % BRAKE_DX_MOD), so the envelope is sized for the corners: 1.1 × 0.85 × it is 95-99 % of the measured 1.33 g at
  // 54 km/h, 1.55 g at 162 and 1.94 g at 234 (the brakes' own 1.64 / 1.89 / 2.02 g)
  braking: { lowG: 1.34, aeroG: 0.735, refMs: 70 },
  // The steer the autopilot puts in ahead of its yaw loop: the 496R's [est]
  understeerRadPerMs2: 0.0035,
  speedProfile: LIGIER_JSP4_PROFILE_CAR,
  // The GT3's line: closed-wheel grip and downforce, as the other prototypes
  racingLine: 'gt3',
  // Fuel flow with the engine's speed: 0.0056 l/s per 1000 rpm flat out, ≈ 0.036 l/s at 6500 rpm [spec car.ini FUEL
  // CONSUMPTION]
  fuelLPerS1000Rpm: 0.0056,
  // Levels index the electronics tables from the most intrusive (12). Pro starts on the car's own traction control: TC 2
  // (16 %) is the level nearest the data's 15 %; no ABS: the car has none. TC + ABS takes ABS 3 and Full ABS 6
  // (abs-levels.ts)
  assistDials: {
    pro: { tcLevel: 2, tc2Level: 6, absLevel: 0 },
    semi_pro: { tcLevel: 3, tc2Level: 6, absLevel: 3 },
    assisted: { tcLevel: 5, tc2Level: 9, absLevel: 6 },
  },
  // The autopilot's TC indexes the data's switch positions: 6 is its default 15 %, 9 its 9 %
  autopilotTc: { semi_pro: 6, assisted: 9 },
  autopilotAbs: { semi_pro: 3, assisted: 6 },
  // Light and short-locked, as the 496R's [est]
  keyboardSteer: { lowSpeedRate: 1.35, highSpeedRate: 0.85, returnRate: 1 },
};

export function createLigierJsp4Sim(track: BuiltTrackData, root?: THREE.Object3D | null): F12026CarSim {
  return new F12026CarSim(track, root, LIGIER_JSP4_SIM_PROFILE);
}
