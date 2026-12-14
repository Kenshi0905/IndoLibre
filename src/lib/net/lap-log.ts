/**
 * Every other car's lap times in a multiplayer race, from the progress each one sends with its states (wire.ts
 * `PeerRaceProgress`): its race distance and its last lap. Kept for the results file (results-export.ts).
 *
 * A lap is booked when the car's lap count goes up, with the last lap time it reports once that value changes. The
 * driver's game sets both in the same frame, so that is nearly always the same packet. If the value doesn't change
 * within `SAME_TIME_WAIT_S`, the new lap took exactly as long as the one before, and is booked with it.
 */

/** One completed lap: its number from 1, and its time (ms); null when the lap's packets never arrived */
export interface LoggedLap {
  lap: number;
  ms: number | null;
  /** Valid for the lap boards: known for the player's own laps only */
  valid?: boolean;
}

/** How long a lap waits for a new last-lap time before it takes the old one (race s) */
export const SAME_TIME_WAIT_S = 1.5;

interface CarLog {
  laps: LoggedLap[];
  /** Laps completed as last heard */
  count: number;
  /** The last lap time in the packet before */
  lastMs: number | null;
  /** The lap waiting for its time */
  pending: { lap: number; sinceS: number; prevMs: number | null } | null;
}

export class LapLog {
  private readonly cars = new Map<string, CarLog>();

  /**
   * One car's progress as it arrives: laps completed (from its race distance; once it has the flag, no more than its
   * laps at the flag, so the cool-down lap is not booked), its last lap time, the race time
   */
  note(peer: string, lapsDone: number, lastMs: number | null | undefined, raceTimeS: number): void {
    const laps = Math.max(0, Math.floor(lapsDone));
    const last = typeof lastMs === 'number' && Number.isFinite(lastMs) ? Math.round(lastMs) : null;
    let car = this.cars.get(peer);
    if (!car) {
      car = { laps: [], count: laps, lastMs: last, pending: null };
      this.cars.set(peer, car);
      // First heard part way round: the laps before are lost, kept as gaps
      for (let n = 1; n <= laps; n++) car.laps.push({ lap: n, ms: null });
      return;
    }
    if (laps > car.count) {
      // A lap still waiting gets the time last heard
      if (car.pending) this.book(car, car.pending.lap, car.lastMs);
      // Laps passed with no packet: their times are lost
      for (let n = car.count + 1; n < laps; n++) this.book(car, n, null);
      car.pending = { lap: laps, sinceS: raceTimeS, prevMs: car.lastMs };
      car.count = laps;
    }
    const pending = car.pending;
    if (pending && (last !== pending.prevMs || raceTimeS - pending.sinceS >= SAME_TIME_WAIT_S)) {
      this.book(car, pending.lap, last);
      car.pending = null;
    }
    car.lastMs = last;
  }

  private book(car: CarLog, lap: number, ms: number | null): void {
    if (car.laps.some((l) => l.lap === lap)) return;
    car.laps.push({ lap, ms });
    car.laps.sort((a, b) => a.lap - b.lap);
  }

  /** One car's laps so far, first lap first (a lap waiting for its time is left out) */
  laps(peer: string): LoggedLap[] {
    return [...(this.cars.get(peer)?.laps ?? [])];
  }

  peers(): string[] {
    return [...this.cars.keys()];
  }
}
