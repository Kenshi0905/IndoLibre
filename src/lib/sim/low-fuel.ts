/**
 * The low-fuel warning every HUD layout shows at the top centre: once as the fuel on board falls under
 * LOW_FUEL_LAPS laps of the car's measured use, and once more under CRITICAL_FUEL_LAPS.
 *
 * It needs a measured use per lap (the HUD's own estimate, the average of the last full laps: `useFuelPerLap`), so a
 * car that burns none (fuel use off, a time trial) or has not run a lap yet is never warned. In a race with a lap
 * count, fuel that still covers the laps to go is not low, whatever it reads: a sprint started on just enough is meant
 * to end near empty.
 *
 * Each threshold is called once per crossing, not while the fuel stays under it: the notice is up for
 * LOW_FUEL_NOTICE_MS, then gone until the fuel has been back over the threshold (a refuel, a restart).
 *
 * Pure, no three.js or DOM: the caller passes the clock.
 */

/** Under this many laps of fuel: "Low fuel" */
export const LOW_FUEL_LAPS = 1.5;
/** Under this many: "Fuel critical" */
export const CRITICAL_FUEL_LAPS = 0.5;
/** A notice stays up this long (ms) */
export const LOW_FUEL_NOTICE_MS = 6000;
/** Use per lap under this (kg) is no use at all: the car is not burning fuel */
const MIN_USE_KG = 0.01;
/** Laps of fuel beyond the laps to go that count as covering the race */
const FINISH_MARGIN_LAPS = 0.05;

export type LowFuelLevel = "low" | "critical";

/** Laps the fuel on board lasts at a measured use per lap; null without a measured use */
export function fuelLapsOnBoard(fuelKg: number, perLapKg: number | null): number | null {
  if (perLapKg === null || !(perLapKg > MIN_USE_KG) || !(fuelKg >= 0)) return null;
  return fuelKg / perLapKg;
}

/** Laps still to run in a race with a lap count, the rest of this one included; null outside one */
export function raceLapsToGo(race: { phase: string; lap: number; totalLaps?: number } | null | undefined, trackProgress: number): number | null {
  if (!race || race.phase !== "racing" || !race.totalLaps) return null;
  return Math.max(0, race.totalLaps - race.lap + (1 - Math.max(0, Math.min(1, trackProgress))));
}

/** How low the fuel is: null when it is not, when the use is not known, or when it covers the race's laps to go */
export function lowFuelLevel(lapsLeft: number | null, lapsToGo: number | null = null): LowFuelLevel | null {
  if (lapsLeft === null || lapsLeft >= LOW_FUEL_LAPS) return null;
  if (lapsToGo !== null && lapsLeft >= lapsToGo + FINISH_MARGIN_LAPS) return null;
  return lapsLeft < CRITICAL_FUEL_LAPS ? "critical" : "low";
}

export interface LowFuelFrame {
  /** The caller's clock (ms) */
  nowMs: number;
  fuelKg: number;
  /** Measured use per lap (kg); null until a lap has been measured, or on a car that burns none */
  perLapKg: number | null;
  /** Laps still to run in a race with a lap count (`raceLapsToGo`); null otherwise */
  lapsToGo?: number | null;
  /** The run: a new one arms both warnings again */
  runId?: number;
  /** False where there is no driver to warn (the lights, a replay, watching): nothing is called, nothing used up */
  active?: boolean;
}

export interface LowFuelNoticeState {
  level: LowFuelLevel;
  /** Laps of fuel left when it was called */
  lapsLeft: number;
}

const RANK: Record<LowFuelLevel, number> = { low: 1, critical: 2 };

export class LowFuelWatch {
  /** The lowest level already called on this stint: 0 none, 1 low, 2 critical */
  private called = 0;
  private runId: number | undefined;
  private notice: (LowFuelNoticeState & { atMs: number }) | null = null;

  reset(): void {
    this.called = 0;
    this.notice = null;
  }

  /** One reading: the notice to show now, or null */
  update(f: LowFuelFrame): LowFuelNoticeState | null {
    if (f.runId !== this.runId) {
      this.runId = f.runId;
      this.reset();
    }
    if (f.active === false) return null;
    const lapsLeft = fuelLapsOnBoard(f.fuelKg, f.perLapKg);
    const level = lowFuelLevel(lapsLeft, f.lapsToGo ?? null);
    const rank = level ? RANK[level] : 0;
    if (rank < this.called) {
      // Back over a threshold (a refuel; the use measured again after one): that warning can be called again
      this.called = rank;
      if (this.notice && RANK[this.notice.level] > rank) this.notice = null;
    } else if (level && lapsLeft !== null && rank > this.called) {
      this.called = rank;
      this.notice = { level, lapsLeft, atMs: f.nowMs };
    }
    if (!this.notice) return null;
    const age = f.nowMs - this.notice.atMs;
    if (age < 0 || age >= LOW_FUEL_NOTICE_MS) {
      this.notice = null;
      return null;
    }
    return { level: this.notice.level, lapsLeft: this.notice.lapsLeft };
  }
}
