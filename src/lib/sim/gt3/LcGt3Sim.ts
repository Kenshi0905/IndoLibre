/**
 * The LC-GT3 in the simulator: the f12026-car adapter (`F12026CarSim`) driving `LC_GT3_CONFIG`. No ERS, DRS or push
 * mode. Its electronics are the GT3 platform's (twelve ABS maps, three traction dials), as the AMG's are.
 */
import type { BuiltTrackData } from '@/lib/track-data';
import type * as THREE from 'three';
import { type CarSimProfile, F12026CarSim } from '../f12026-car/F12026CarSim';
import { LC_GT3_CONFIG, LC_GT3_ELECTRONICS as E } from './LcGt3Config';
import type { CarSoundSource } from '../CarAudio';
import { AMG_GT3_POP_TUNING, AMG_GT3_SIM_PROFILE } from './AmgGt3Sim';
import type { SpeedProfileCarModel } from '../speed-profile';

/** Its own synthesized flat-plane V8 bank (`public/cars/lc-gt3/audio/`) */
export const LC_GT3_SOUND: CarSoundSource = {
  id: 'lc-gt3',
  assetDir: '/cars/lc-gt3/audio/',
  limiterRpm: LC_GT3_CONFIG.gearbox.gears.redline_rpm,
  popTuning: AMG_GT3_POP_TUNING,
};

const C = LC_GT3_CONFIG;
const tyreRadius = (axle: 'front' | 'rear') => C.tyreCompounds[C.compoundSlots.soft][axle].radius;

/**
 * The LC-GT3's planning model for its lap-time line, braking zones and HUD target speed. It shares the GT3 platform's
 * tyres and aero maps and the balance of performance's power and weight with the AMG, so it plans on the AMG's grip and
 * aero figures (`AMG_GT3_PROFILE_CAR`), with its own weight split and brake force
 */
export const LC_GT3_PROFILE_CAR: SpeedProfileCarModel = {
  ...AMG_GT3_SIM_PROFILE.speedProfile!,
  massKg: C.chassis.totalMassKg,
  rearWeightFraction: 1 - C.chassis.frontWeightFraction,
  maxBrakeForceN:
    2 *
    C.brakes.maxTorqueNm *
    (C.brakes.front_bias / tyreRadius('front') + (1 - C.brakes.front_bias) / tyreRadius('rear')),
  // The regulated power at the driveshafts: 354 kW
  maxDrivePowerW: 354_000,
};

export const LC_GT3_SIM_PROFILE: CarSimProfile = {
  ...AMG_GT3_SIM_PROFILE,
  id: 'lc-gt3',
  config: LC_GT3_CONFIG,
  tcMinSpeedMs: E.tcMinSpeedKmh / 3.6,
  electronics: E,
  speedProfile: LC_GT3_PROFILE_CAR,
  // A little less fuel than the larger V8 at the same power: ≈ 0.047 l/s flat out
  fuelFlowKgS: 0.0345,
};

/** An LC-GT3; `bodyPlan`, the plan of another GT3 body it wears (`CarDefinition.bodyPlan`) */
export function createLcGt3Sim(
  track: BuiltTrackData,
  root?: THREE.Object3D | null,
  bodyPlan?: readonly (readonly [number, number])[]
): F12026CarSim {
  return new F12026CarSim(track, root, bodyPlan ? { ...LC_GT3_SIM_PROFILE, bodyPlan } : LC_GT3_SIM_PROFILE);
}
