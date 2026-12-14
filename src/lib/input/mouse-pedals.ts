/**
 * Mouse pedals (#229): with mouse steering on, the pointer's height works the throttle and the brake, as in the PC sims
 * that drive with the mouse alone. The neutral line runs across the middle of the window: above it is throttle, below
 * it brake, each in proportion to how far the pointer is from the line, with a band around the line where neither is
 * pressed. Like mouse steering it reads where the pointer is on the page (no pointer lock), so the Esc key, the HUD's
 * buttons and the cursor all behave as before.
 *
 * The pointer stays where it was left: after a pause, a trip to another window or the setting switched on, the
 * pedals wait until it comes back to the neutral line, so a Resume button clicked near the top of the screen never
 * floors the throttle.
 */

export interface MousePedalTuning {
  /** How far from the neutral line a full pedal is, as a share of half the window's height (0.3..1) */
  travel: number;
  /** The band around the neutral line where neither pedal is pressed, as a share of the travel (0..0.3) */
  deadzone: number;
  /** Down is throttle and up is brake */
  invert: boolean;
}

export const MOUSE_PEDAL_TRAVEL_MIN = 0.3;
export const MOUSE_PEDAL_TRAVEL_MAX = 1;
export const MOUSE_PEDAL_DEADZONE_MAX = 0.3;

export interface MousePedalValues {
  throttle: number;
  brake: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * The pointer's height above the neutral line (the middle of the window), as a share of half the window's height:
 * +1 at the top edge, −1 at the bottom one. NaN while the pointer is off the page
 */
export function mouseOffsetOf(clientY: number, windowHeight: number): number {
  if (!Number.isFinite(clientY)) return Number.NaN;
  const half = Math.max(1, windowHeight) / 2;
  return (half - clientY) / half;
}

/**
 * The throttle and the brake (0..1) for the pointer `offset` from the neutral line (mouseOffsetOf: + = up). Inside the
 * dead zone both are 0; past it the pedal rises in proportion to the distance and is full at the travel's end. Only
 * one pedal is ever pressed.
 */
export function mousePedalsFromOffset(offset: number, tuning: MousePedalTuning): MousePedalValues {
  if (!Number.isFinite(offset)) return { throttle: 0, brake: 0 };
  const travel = clamp(Number.isFinite(tuning.travel) ? tuning.travel : MOUSE_PEDAL_TRAVEL_MAX, MOUSE_PEDAL_TRAVEL_MIN, MOUSE_PEDAL_TRAVEL_MAX);
  const deadzone = clamp(Number.isFinite(tuning.deadzone) ? tuning.deadzone : 0, 0, MOUSE_PEDAL_DEADZONE_MAX);
  const along = clamp(offset / travel, -1, 1) * (tuning.invert ? -1 : 1);
  const depth = Math.abs(along) <= deadzone ? 0 : Math.min(1, (Math.abs(along) - deadzone) / (1 - deadzone));
  return along > 0 ? { throttle: depth, brake: 0 } : { throttle: 0, brake: depth };
}

/**
 * The mouse pedals from frame to frame: what they press now, and whether they wait for the pointer to come back to the
 * neutral line. Released (both pedals up, waiting) whenever the car isn't being driven with them: the pause menu, the
 * seat panel, the free camera, another window, the setting off.
 */
export class MousePedals {
  throttle = 0;
  brake = 0;
  /** The pedals wait for the pointer to come back to the neutral line (after a release, and at first) */
  waiting = true;
  /** The pointer's offset last frame, to see it cross the neutral line between two frames (NaN: none yet) */
  private lastOffset = Number.NaN;

  /**
   * One frame. `offset`: the pointer's latest height (mouseOffsetOf; NaN while it is off the page, which lifts both
   * pedals until it is back). `live`: the car is being driven with the mouse pedals; false releases them.
   */
  update(offset: number, tuning: MousePedalTuning, live: boolean): MousePedalValues {
    if (!live) {
      this.release();
      return { throttle: 0, brake: 0 };
    }
    if (!Number.isFinite(offset)) {
      // Off the page the game can't see the mouse: nothing pressed, but no wait either, as the pointer coming back in
      // is the player moving it
      this.throttle = this.brake = 0;
      this.lastOffset = Number.NaN;
      return { throttle: 0, brake: 0 };
    }
    const pedals = mousePedalsFromOffset(offset, tuning);
    if (this.waiting) {
      // Back in the band, or swept across the line between two frames (a quick flick skips the band)
      const inBand = pedals.throttle === 0 && pedals.brake === 0;
      const crossed = Number.isFinite(this.lastOffset) && Math.sign(this.lastOffset) * Math.sign(offset) < 0;
      if (inBand || crossed) this.waiting = false;
    }
    this.lastOffset = offset;
    if (this.waiting) {
      this.throttle = this.brake = 0;
    } else {
      this.throttle = pedals.throttle;
      this.brake = pedals.brake;
    }
    return { throttle: this.throttle, brake: this.brake };
  }

  /** Both pedals up, and wait for the pointer to come back to the neutral line */
  release(): void {
    this.throttle = this.brake = 0;
    this.waiting = true;
    this.lastOffset = Number.NaN;
  }
}
