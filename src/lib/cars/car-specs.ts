import { carById, type CarId } from "@/lib/cars/car-registry";
import { carPhysics } from "@/lib/cars/f1-mod-physics";
import { vehicleModelSpec } from "@/lib/cars/vehicle-models";
import type { CarSimProfile } from "@/lib/sim/f12026-car/F12026CarSim";
import { LC26_CAR_CONFIG } from "@/lib/sim/f12026-car/Lc26Config";
import { LC25_SIM_PROFILE } from "@/lib/sim/f12025-car/Lc25Sim";

export type Drivetrain = "fwd" | "rwd" | "awd";

/**
 * What the game knows of a car as a machine, for the showroom and the cards: every figure is read from the physics the
 * car drives on (its vehicle model, or a mod car's own profile), never typed in. A figure the model does not have is null.
 */
export interface CarSpecs {
  /** Peak engine power at the crank, combustion engine only (kW), and the engine speed it comes at */
  powerKw: number | null;
  powerRpm: number | null;
  /** Peak engine torque (Nm), from the same curve, and the engine speed it comes at */
  torqueNm: number | null;
  torqueRpm: number | null;
  massKg: number | null;
  /** Share of the weight on the front axle (%) */
  frontPct: number | null;
  drivetrain: Drivetrain;
  limiterRpm: number | null;
  /** Turbocharged; false is naturally aspirated */
  turbo: boolean;
  /** A hybrid motor deploys on top of the engine */
  hybrid: boolean;
  /**
   * The power is the regulated limit on engine and motor together (an LMDh's driveshaft cap), lower than the engine's own
   * peak; false: the power is the engine's alone (a hybrid adds its motor on top)
   */
  powerCapped: boolean;
}

/** Models whose profile is not on their vehicle model entry */
const OWN_SIM_PROFILES: Partial<Record<string, CarSimProfile>> = { lc25: LC25_SIM_PROFILE };

/** Power to horsepower (mechanical, 745.7 W) */
export const kwToHp = (kw: number): number => kw / 0.7457;
/** Power to metric horsepower (PS, ch, CV: 735.5 W), as European and East Asian car magazines quote it */
export const kwToPs = (kw: number): number => kw / 0.73549875;

export function carSpecs(id: CarId): CarSpecs {
  const car = carById(id);
  const model = vehicleModelSpec(carPhysics(id));
  const profile: CarSimProfile | undefined = car.simProfile ?? model.simProfile ?? OWN_SIM_PROFILES[model.id];
  const rig = model.rigConfig;
  const chassis = profile?.config.chassis ?? rig.chassis;
  // The LC26 runs a simulation of its own, on the same engine data as its rigid-body config
  const engine = model.id === "lc26" ? LC26_CAR_CONFIG.engine : profile?.config.engine;
  let powerKw: number | null = null;
  let powerRpm: number | null = null;
  let torqueNm: number | null = null;
  let torqueRpm: number | null = null;
  // The power curve is the steady state with any boost made (F12026CarConfig TurboData): its peak is the engine's
  for (const [rpm, kw] of engine?.powerCurve ?? []) {
    if (!(rpm > 500) || !(kw > 0)) continue;
    if (powerKw === null || kw > powerKw) {
      powerKw = kw;
      powerRpm = rpm;
    }
    const nm = (kw * 1000) / ((rpm * Math.PI) / 30);
    if (torqueNm === null || nm > torqueNm) {
      torqueNm = nm;
      torqueRpm = rpm;
    }
  }
  // A regulated output limit (engine and motor together) caps what reaches the wheels
  let powerCapped = false;
  const cap = engine?.outputPowerCap;
  if (cap && powerKw !== null) {
    const speedMax = cap.vsSpeedKmh?.length ? Math.max(...cap.vsSpeedKmh.map(([, k]) => k)) : 1;
    let capKw = 0;
    let capRpm = 0;
    for (const [rpm, kw] of cap.curve) {
      if (kw * speedMax > capKw) {
        capKw = kw * speedMax;
        capRpm = rpm;
      }
    }
    if (capKw > 0 && capKw < powerKw) {
      powerKw = capKw;
      powerRpm = capRpm;
      powerCapped = true;
    }
  }
  const drivenAxle = profile?.config.drivenAxle ?? rig.drivenAxle;
  const awd = profile?.config.awd ?? rig.awd;
  return {
    powerKw,
    powerRpm,
    torqueNm,
    torqueRpm,
    massKg: chassis.totalMassKg > 0 ? chassis.totalMassKg : null,
    frontPct: chassis.frontWeightFraction > 0 ? chassis.frontWeightFraction * 100 : null,
    drivetrain: awd ? "awd" : drivenAxle === "front" ? "fwd" : "rwd",
    limiterRpm: model.limiterRpm > 0 ? model.limiterRpm : null,
    // The LC26's curve is its turbo engine's, boost included (lc26-data.ts boostCurve)
    turbo: model.id === "lc26" || (profile ? profile.turbo || Boolean(engine?.turbo) : false),
    hybrid: model.id === "lc26" || (profile?.hasErs ?? false),
    powerCapped,
  };
}
