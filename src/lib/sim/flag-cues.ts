/**
 * When a blue flag is heard: a chime and the spotter's "Blue flag" as the flag comes up for the player (a new car
 * lapping them, or the same one again after it cleared, at most once every `BLUE_FLAG_CUE_GAP_S`), and the chime
 * again when race control warns them. Works on the race status the HUD shows, offline and online alike.
 *
 * No three.js, no DOM, no audio: the caller plays what it returns.
 */

/** Shortest time between two "Blue flag" calls (s): a flag that drops and comes straight back is not called again */
export const BLUE_FLAG_CUE_GAP_S = 6;

export interface FlagCueOut {
  chime: boolean;
  voice: boolean;
}

export class FlagCues {
  private blue: string | null = null;
  private warned = false;
  private lastCallS = -Infinity;
  private readonly out: FlagCueOut = { chime: false, voice: false };

  reset(): void {
    this.blue = null;
    this.warned = false;
    this.lastCallS = -Infinity;
  }

  /**
   * One frame at time `nowS` (s), with the car the player is shown the blue flag for (null: none) and whether race
   * control has warned them under it. The object returned is reused
   */
  update(nowS: number, blueFlag: string | null | undefined, warned: boolean | undefined): FlagCueOut {
    const blue = blueFlag || null;
    const warnedNow = blue !== null && warned === true;
    this.out.chime = false;
    this.out.voice = false;
    if (blue !== null && blue !== this.blue) {
      if (nowS - this.lastCallS >= BLUE_FLAG_CUE_GAP_S) {
        this.out.chime = true;
        this.out.voice = true;
        this.lastCallS = nowS;
      }
    } else if (warnedNow && !this.warned) {
      this.out.chime = true;
    }
    this.blue = blue;
    this.warned = warnedNow;
    return this.out;
  }
}
