/**
 * The rare structural telemetry fields read outside the live HUD: the root simulator, the title menu and the race
 * history. The drive publishes a kept snapshot only when one of them changes, and it checks on every 30 Hz commit.
 *
 * It used to build a key string out of them and compare the strings, which meant ten number-to-string conversions and
 * a fresh string on every commit, all of it thrown away. The watch below compares the fields themselves against the
 * last commit's, so a commit that changed nothing (very nearly all of them) touches no memory at all.
 *
 * No React, no scene, nothing of the car's: scripts/verify/verify-hud-commit.ts checks it headlessly against the key
 * the drive used to build.
 */
import type { CarTelemetry, DnfReason, RaceResultEntry } from "@/types/f1";

/** The structural fields, kept from the last commit so a commit compares values instead of building a key */
export class TelemetryStructWatch {
  private primed = false;
  private runId: number | undefined = undefined;
  private phase: string | undefined = undefined;
  private multiplayer = false;
  private absAllowed = true;
  /** The player's row of the results: whether there is one, then its fields */
  private hasMe = false;
  private resultsFinal = false;
  private rows = 0;
  private position = 0;
  private finishTimeS: number | null = null;
  private dnf = false;
  private dq = false;
  private dnfReason: DnfReason | undefined = undefined;
  private gridPosition: number | undefined = undefined;
  private bestLapMs: number | null = null;
  private penaltyS: number | undefined = undefined;

  /**
   * True when any of the fields changed since the last call (always, the first time: the drive's first commit stood
   * against an empty key). The new values are kept either way.
   */
  changed(t: CarTelemetry): boolean {
    const r = t.race;
    const results = r?.results;
    // Results exist only once the player has finished, and the race builds the rows again whenever they change: the
    // player's row is looked up then, never on a commit of a race still running
    const me: RaceResultEntry | undefined = results?.find((row) => row.isPlayer);
    const hasMe = me !== undefined && results !== undefined;
    let moved =
      !this.primed ||
      this.runId !== t.runId ||
      this.phase !== r?.phase ||
      this.multiplayer !== Boolean(r?.multiplayer) ||
      this.absAllowed !== (t.liveTuner?.absAllowed !== false) ||
      this.hasMe !== hasMe;
    this.primed = true;
    this.runId = t.runId;
    this.phase = r?.phase;
    this.multiplayer = Boolean(r?.multiplayer);
    this.absAllowed = t.liveTuner?.absAllowed !== false;
    this.hasMe = hasMe;
    if (!hasMe || !me || !results) return moved;
    moved =
      moved ||
      this.resultsFinal !== Boolean(r?.resultsFinal) ||
      this.rows !== results.length ||
      this.position !== me.position ||
      this.finishTimeS !== me.finishTimeS ||
      this.dnf !== me.dnf ||
      this.dq !== Boolean(me.dq) ||
      this.dnfReason !== me.dnfReason ||
      this.gridPosition !== me.gridPosition ||
      this.bestLapMs !== me.bestLapMs ||
      this.penaltyS !== me.penaltyS;
    this.resultsFinal = Boolean(r?.resultsFinal);
    this.rows = results.length;
    this.position = me.position;
    this.finishTimeS = me.finishTimeS;
    this.dnf = me.dnf;
    this.dq = Boolean(me.dq);
    this.dnfReason = me.dnfReason;
    this.gridPosition = me.gridPosition;
    this.bestLapMs = me.bestLapMs;
    this.penaltyS = me.penaltyS;
    return moved;
  }

  /** Takes the fields without reporting a change: the session's own first telemetry, before anything is published */
  prime(t: CarTelemetry): void {
    this.changed(t);
  }
}
