/**
 * The ways out for a car that cannot move (immobile-car.ts names why; the HUD's RecoveryPrompt.tsx offers them): a
 * tow to the pits, and retiring from the race (`RetireConfirm`). No free way back onto the road: a tow puts the car in its pit
 * box, costs `TOW_S` plus the crew's repair time, and never gains distance.
 *
 * Pure state machines, fed once a frame by drive-session.ts, which moves the car and repairs it on their word.
 */

/** A recovery control is held this long before it acts: never a tap by accident (s) */
export const TOW_HOLD_S = 1;
/** What the tow itself takes, before the crew's repairs (s) */
export const TOW_S = 20;
/**
 * Where the race's own distance count takes the move to the box as a move forward (an AI race's: the box lies under
 * half a lap ahead), the tow takes as long again as driving there would at this speed (m/s): slower than any car laps,
 * so a tow is never a shortcut
 */
export const TOW_PACE_MS = 30;

/**
 * A control that acts only once held for `holdS`, from a press made while it was on offer: a key already down when
 * the offer came up counts from its next press, and one hold acts once
 */
export class HoldToConfirm {
  private heldS = 0;
  private armed = false;
  private fired = false;

  constructor(readonly holdS: number = TOW_HOLD_S) {}

  reset(): void {
    this.heldS = 0;
    this.armed = this.fired = false;
  }

  /** How far the hold has got (0..1) */
  get progress(): number {
    return this.fired ? 1 : Math.min(1, this.heldS / this.holdS);
  }

  /** True on the frame the hold completes */
  update(dtS: number, offered: boolean, held: boolean): boolean {
    if (!offered) {
      this.reset();
      return false;
    }
    if (!held) {
      this.armed = true;
      this.fired = false;
      this.heldS = 0;
      return false;
    }
    if (!this.armed || this.fired) return false;
    this.heldS += Number.isFinite(dtS) && dtS > 0 ? dtS : 0;
    if (this.heldS < this.holdS) return false;
    this.fired = true;
    return true;
  }
}

/** After the first ask to retire, the second must come within this (s) */
export const RETIRE_CONFIRM_S = 6;

export interface RetireStep {
  /** Confirmed this frame: the car is retired */
  retire: boolean;
  /** How far the hold has got (0..1) */
  hold: number;
  /** Asked once: the next ask retires the car */
  confirm: boolean;
}

/**
 * Retiring from the race, behind a confirm: asked once (its control held for `TOW_HOLD_S`, or the prompt's button),
 * the prompt asks back; asked again within `RETIRE_CONFIRM_S`, from a new press, the car is retired. There is no way
 * back from it
 */
export class RetireConfirm {
  private readonly hold = new HoldToConfirm(TOW_HOLD_S);
  private confirmLeftS = 0;

  reset(): void {
    this.hold.reset();
    this.confirmLeftS = 0;
  }

  update(f: { dtS: number; offered: boolean; held: boolean; asked?: boolean }): RetireStep {
    if (!f.offered) {
      this.reset();
      return { retire: false, hold: 0, confirm: false };
    }
    const dt = Number.isFinite(f.dtS) && f.dtS > 0 ? f.dtS : 0;
    const asked = this.hold.update(dt, true, f.held) || f.asked === true;
    if (asked && this.confirmLeftS > 0) {
      this.reset();
      return { retire: true, hold: 1, confirm: false };
    }
    if (asked) this.confirmLeftS = RETIRE_CONFIRM_S;
    else this.confirmLeftS = Math.max(0, this.confirmLeftS - dt);
    return { retire: false, hold: this.hold.progress, confirm: this.confirmLeftS > 0 };
  }
}

export interface TowPlan {
  /** What the tow takes, repairs included (s) */
  timeS: number;
  /** How far back round the lap the box lies from the car (m, 0..lap): the distance an online race's count loses */
  backM: number;
  /** The move forward the race's own count would see (m), which `timeS` pays for; 0 when the count loses distance */
  aheadM: number;
}

/**
 * What a tow from lap position `sM` to the box at `boxS` costs. `countsForward`: the race counts the car's distance
 * from its lap position alone, so a box under half a lap ahead reads as driven there (an AI race's field, which the
 * page cannot rewind); an online race's count is put back by `backM` instead, and practice counts nothing
 */
export function towPlan(p: { sM: number; boxS: number; lapLengthM: number; repairS: number; countsForward: boolean }): TowPlan {
  const L = p.lapLengthM;
  const backM = L > 0 ? (((p.sM - p.boxS) % L) + L) % L : 0;
  const aheadM = p.countsForward && backM > L / 2 ? L - backM : 0;
  const repair = Number.isFinite(p.repairS) && p.repairS > 0 ? p.repairS : 0;
  return { timeS: Math.round((TOW_S + repair + aheadM / TOW_PACE_MS) * 10) / 10, backM, aheadM };
}

export interface TowFrame {
  dtS: number;
  /** The tow is on offer: the car cannot move, or has stood off the road (immobile-car.ts `ImmobileState.actions`) */
  offered: boolean;
  /** The tow's control is held on the player's device */
  held: boolean;
  /** Asked for with the prompt's own button (a click or a tap is deliberate: no hold) */
  asked?: boolean;
  /** What a tow begun now would take (s, `towPlan`) */
  timeS: number;
}

export interface TowStep {
  /** The tow began this frame: the car goes to its pit box now (or waits where it is, on a circuit with no pit lane) */
  started: boolean;
  /** The tow's time is up this frame: the car is repaired and released */
  done: boolean;
  /** How far the hold has got (0..1) */
  hold: number;
  /** Under tow: the seconds left, of how many */
  towing: { leftS: number; totalS: number } | null;
}

/** The tow: held to ask for it, then its time in the box, then the release */
export class TowToPit {
  private readonly hold = new HoldToConfirm(TOW_HOLD_S);
  private leftS = 0;
  private totalS = 0;
  private under = false;

  /** The car is under tow: held still until its time is up */
  get towing(): boolean {
    return this.under;
  }

  /** The run ended under the tow (a restart, the race left): nothing is owed */
  cancel(): void {
    this.under = false;
    this.leftS = this.totalS = 0;
    this.hold.reset();
  }

  update(f: TowFrame): TowStep {
    const dt = Number.isFinite(f.dtS) && f.dtS > 0 ? f.dtS : 0;
    if (this.under) {
      this.hold.reset();
      this.leftS = Math.max(0, this.leftS - dt);
      if (this.leftS > 0) return { started: false, done: false, hold: 0, towing: { leftS: this.leftS, totalS: this.totalS } };
      this.under = false;
      return { started: false, done: true, hold: 0, towing: null };
    }
    const confirmed = this.hold.update(dt, f.offered, f.held);
    if (f.offered && (confirmed || f.asked === true)) {
      this.under = true;
      this.totalS = Math.max(0, Number.isFinite(f.timeS) ? f.timeS : TOW_S);
      this.leftS = this.totalS;
      this.hold.reset();
      return { started: true, done: false, hold: 1, towing: { leftS: this.leftS, totalS: this.totalS } };
    }
    return { started: false, done: false, hold: this.hold.progress, towing: null };
  }
}
