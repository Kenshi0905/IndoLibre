/**
 * Long frames, for the watches that time or measure the player's driving: the jump start, a rolling start's speed, the
 * pit lane's speeding call and track limits.
 *
 * The page catches a late frame up in one step of up to a quarter second (drive-session.ts `MAX_FRAME_CATCH_UP_S`), so
 * one or two long frames could fill a whole timer on their own (0.4 s over the pit limit, 0.12 s off the track), and a
 * freeze takes the car away from its driver right before a braking zone or as the lights go out. Players were given
 * +5 s after a freeze before a corner and at the start (playtest, Dec 2026).
 *
 * The guard is fed every frame's raw time, before that clamp:
 *   - a frame longer than `LONG_FRAME_S` is not the driver's: the watches add neither its time nor its distance;
 *   - for `SPEED_GRACE_S` after it the speed watches (jump start, rolling start, pit speeding) stay held, the time a
 *     driver needs to see where the car is and take it back;
 *   - an excursion that begins within `TRACK_LIMITS_GRACE_S` of a freeze longer than `FREEZE_S` is no strike (a lap
 *     it shortened is still deleted, track-limits.ts).
 *
 * Only a real gap between frames starts any of it, and it cannot be strung together: the grace of one episode (the first
 * long frame and any that follow it) ends `EPISODE_MAX_S` after it began, and long frames in the `COOLDOWN_S` after an
 * episode hold nothing but themselves. A gap with the page hidden (another tab, a minimised window: the player's own
 * doing) holds its own frame and gives no grace.
 */

/** A frame longer than this is a long frame (s): six frames at 60 Hz, three at 30 Hz */
export const LONG_FRAME_S = 0.1;
/** The speed watches stay held this long after a long frame (s) */
export const SPEED_GRACE_S = 1;
/** A frame longer than this is a freeze (s): the page's catch-up limit, time the car never drove */
export const FREEZE_S = 0.25;
/** An excursion beginning this long after a freeze is no strike (s) */
export const TRACK_LIMITS_GRACE_S = 1.5;
/** One episode's grace ends this long after its first long frame, however many follow (s) */
export const EPISODE_MAX_S = 3;
/** After an episode, long frames give no grace for this long (s) */
export const COOLDOWN_S = 10;

/** What the watches read for one frame (kept per frame: online, a frame's judging runs in the next) */
export interface FrameGapState {
  /** This frame is a long one: no watch adds its time or distance */
  readonly long: boolean;
  /** The speed watches are held: a long frame, or the grace after one */
  readonly speedHeld: boolean;
  /** An excursion that begins now is no strike: the grace after a freeze */
  readonly freezeGrace: boolean;
}

export const NO_FRAME_GAP: FrameGapState = Object.freeze({ long: false, speedHeld: false, freezeGrace: false });

export class FrameGapGuard {
  /** The frames' raw time added up (s) */
  private nowS = 0;
  private long = false;
  private episodeStartS = -Infinity;
  private lastLongS = -Infinity;
  private lastFreezeS = -Infinity;

  reset(): void {
    this.nowS = 0;
    this.long = false;
    this.episodeStartS = this.lastLongS = this.lastFreezeS = -Infinity;
  }

  /**
   * One frame, with its raw time (s, not clamped) and whether the page was hidden at any time since the last frame.
   * Returns the frame's state (a new object only when something is held)
   */
  update(rawDtS: number, hidden = false): FrameGapState {
    const dt = Number.isFinite(rawDtS) && rawDtS > 0 ? rawDtS : 0;
    this.nowS += dt;
    this.long = dt > LONG_FRAME_S;
    if (this.long && !hidden) {
      const episodeOver = this.nowS > this.episodeStartS + EPISODE_MAX_S;
      // A new episode, unless the last one's cool-down still runs
      if (episodeOver && this.nowS >= this.episodeStartS + EPISODE_MAX_S + COOLDOWN_S) this.episodeStartS = this.nowS;
      if (this.nowS <= this.episodeStartS + EPISODE_MAX_S) {
        this.lastLongS = this.nowS;
        if (dt > FREEZE_S) this.lastFreezeS = this.nowS;
      }
    }
    const inEpisode = this.nowS <= this.episodeStartS + EPISODE_MAX_S;
    const speedHeld = this.long || (inEpisode && this.nowS - this.lastLongS < SPEED_GRACE_S);
    const freezeGrace = inEpisode && this.nowS - this.lastFreezeS < TRACK_LIMITS_GRACE_S;
    return this.long || speedHeld || freezeGrace ? { long: this.long, speedHeld, freezeGrace } : NO_FRAME_GAP;
  }
}
