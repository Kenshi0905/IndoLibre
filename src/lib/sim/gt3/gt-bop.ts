/**
 * Balance of performance for the GT cars ported from mod data, as a series publishes it: one table, a line per car,
 * laid over the car's data rather than written into it. The data stays as the mod has it (`<CAR>_DATA_CONFIG`, which
 * each car's suite checks against the mod's files) and the car that races is the data with its line applied
 * (`withGtBop`). A car with no line here is its data unchanged.
 *
 * The target is the pace of the class's two quickest, the Mercedes-AMG GT3 and the 488 GTE, as a driver finds it: the
 * owner's own laps of Daytona's road course on the default setup (11 Dec 2026: AMG 1:44.096, 488 1:44.108; the
 * Vantage 2.4 %, the GT-R 2.5 % and the 911 RSR 2.9 % behind). The autopilot's gaps are larger and differ car to car,
 * so it only sizes each line: the change in its lap a line brings, against the driver's gap.
 *
 * One table for every circuit. These cars out-power the AMG for their weight and carry as much downforce or more;
 * what they lack is their mods' tyres' grip (on the pad they corner 14-22 % under the AMG at 54 km/h). A line of
 * weight or power, sized at one circuit, misses at the next (4 % more power took 0.2 % off the Vantage's Daytona lap
 * and 0.7 % off its Spielberg one), where more grip takes the same share off at Daytona, RISE and Spielberg
 * (4 %: 0.9-1.2 %). So each line is a grip line, the spec tyre a series puts every car on, and weight, power and aero
 * stay the data's.
 */
import type { CarPhysicsConfig, TyresCompoundData, TyresModelData, WingData } from '../f12026-car/F12026CarConfig';
import type { LutPoints } from '../lut';
import type { VehicleModelId } from '@/types/f1';

export interface GtBop {
  /**
   * The weight against the data's (kg): + ballast added, − ballast taken out. It sits at the CG, as this model carries
   * the fuel, so the weight split and the CG height hold, and as a mass at the CG it adds no inertia
   */
  weightKg: number;
  /**
   * The engine's torque × this at every rpm: the restrictor (under 1) or the boost (over 1) the balance sets. The curve's
   * shape holds, and with it where the car shifts
   */
  powerScale: number;
  /** The rear wing: its angle (deg) in place of the data's, its lift and drag × a gain (a Gurney flap, a larger element) */
  rearWing?: { angleDeg?: number; clGain?: number; cdGain?: number };
  /** Each element that reads the front ride height (the splitter): its lift × this, so the aero balance holds with the wing */
  frontClGain?: number;
  /**
   * Every compound's grip (its μ at every load, sideways and along) × this: what a series gets by putting every car on
   * one spec tyre, where these cars run their four mods' own. The shape, load sensitivity, heat and wear hold, and
   * with them the wet compounds' grip against the dry. The wheel's full force (`ffbReferenceNm`) goes up with it: the
   * rack's torque grows with the tyres' grip, and the wheel plays a lap on the share of its range the data's tyres had
   */
  gripScale?: number;
}

/** The balance by car [bop]: each line's reason beside it */
export const GT_BOP: Partial<Record<VehicleModelId, GtBop>> = {
  // 2.9 % behind the AMG at Daytona: 13 % more grip took 2.9 % off its autopilot lap of Spielberg and 3.5 % at RISE
  // (at Daytona it spun into turn 1 without it). Still 7 % under the AMG's at 54 km/h on the pad
  'porsche-911-rsr': { weightKg: 0, powerScale: 1, gripScale: 1.13 },
  // 2.4 % behind: 12 % more grip took 2.4 % off its autopilot lap of Daytona, 2.9 % at RISE and 2.3 % at Spielberg
  'aston-vantage-gte': { weightKg: 0, powerScale: 1, gripScale: 1.12 },
  // 2.5 % behind (2.3 % on the optimal laps): 9 % more grip took 2.4 % off its autopilot lap of Daytona and 2.2 % at
  // Spielberg. Its rack and its rear-heavy downforce stay the data's
  'nissan-gtr-gt1': { weightKg: 0, powerScale: 1, gripScale: 1.09 },
};

const scaleLut = (lut: LutPoints, k: number): LutPoints => (k === 1 ? lut : lut.map(([x, v]) => [x, v * k]));

function balancedWing(w: WingData, bop: GtBop): WingData {
  const rear = bop.rearWing;
  if (w.name === 'REAR_WING' && rear) {
    return {
      ...w,
      angleDeg: rear.angleDeg ?? w.angleDeg,
      lutAOA_CL: scaleLut(w.lutAOA_CL, rear.clGain ?? 1),
      lutAOA_CD: scaleLut(w.lutAOA_CD, rear.cdGain ?? 1),
    };
  }
  if (w.heightRef === 'front' && bop.frontClGain !== undefined) return { ...w, lutAOA_CL: scaleLut(w.lutAOA_CL, bop.frontClGain) };
  return w;
}

/** Each μ a tyre's data gives, × k: at FZ0, its load tables where it has them, the rear's own where it differs */
function balancedGrip<M extends Partial<TyresModelData>>(m: M, k: number): M {
  const out = { ...m };
  if (m.Dy0 !== undefined) out.Dy0 = m.Dy0 * k;
  if (m.Dx0 !== undefined) out.Dx0 = m.Dx0 * k;
  if (m.dyCurve) out.dyCurve = scaleLut(m.dyCurve, k);
  if (m.dxCurve) out.dxCurve = scaleLut(m.dxCurve, k);
  return out;
}

function balancedTyre(t: TyresCompoundData | undefined, k: number): TyresCompoundData | undefined {
  if (!t || k === 1) return t;
  const rear = t.rearOverride?.modelData;
  return {
    ...t,
    modelData: balancedGrip(t.modelData, k),
    rearOverride: rear ? { ...t.rearOverride, modelData: balancedGrip(rear, k) } : t.rearOverride,
  };
}

/** The car that races: its data with its balance applied; the data itself where it has none */
export function withGtBop<C extends CarPhysicsConfig>(data: C, bop: GtBop | undefined): C {
  if (!bop) return data;
  return {
    ...data,
    chassis: {
      ...data.chassis,
      totalMassKg: data.chassis.totalMassKg + bop.weightKg,
      ...(bop.gripScale !== undefined ? { ffbReferenceNm: (data.chassis.ffbReferenceNm ?? 600) * bop.gripScale } : {}),
    },
    engine: { ...data.engine, powerCurve: scaleLut(data.engine.powerCurve, bop.powerScale) },
    aero: bop.rearWing || bop.frontClGain !== undefined ? { ...data.aero, wings: data.aero.wings.map((w) => balancedWing(w, bop)) } : data.aero,
    tyreCompounds:
      bop.gripScale === undefined
        ? data.tyreCompounds
        : Object.fromEntries(Object.entries(data.tyreCompounds).map(([k, t]) => [k, balancedTyre(t, bop.gripScale!)])),
  };
}
