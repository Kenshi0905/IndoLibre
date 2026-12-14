/**
 * How a multiplayer race's start reaches the player (issue #222). A scheduled race starts by the clock and a room's
 * when its qualifying runs out, and a player on a manual start (or under a rolling start's speed limit) caught by it
 * loses 5 or 10 s. So, as ACC runs it, 30 s before the lights everyone is put on their grid slot and held there
 * (race-schedule.ts START_GRID_MS); before that a clock counts down to the lights while the player drives around, and
 * on the grid the HUD gives the tip for the launch the start asks for. This decides which one message stands for the
 * start each frame, and when the pip as the grid forms plays. No three.js, no DOM.
 */
import type { RaceStartMode } from './race-start';

/**
 * What the start asks of the player: a manual launch (clutch and revs through the lights, a jump start costs time), a
 * rolling start (hold the formation speed until green, over it costs time), or an assisted launch (held on the grid
 * until lights out: nothing to get wrong)
 */
export type StartLaunch = 'manual' | 'rolling' | 'assisted';

/**
 * The launch a multiplayer start asks for, as the session decides it at the lights (drive-session's mpManualStart): a
 * rolling start is rolling; otherwise an automatic gearbox is always held, and the room's Launch setting wins over the
 * player's own (a scheduled race has none, so the player's own decides).
 */
export function startLaunch(start: {
  startType?: 'standing' | 'rolling';
  /** The room's Launch setting (none for a scheduled race) */
  manualStart?: boolean;
  /** The player's own Launch setting */
  ownLaunch: RaceStartMode;
  autoGearbox: boolean;
}): StartLaunch {
  if (start.startType === 'rolling') return 'rolling';
  if (start.autoGearbox) return 'assisted';
  return (start.manualStart ?? start.ownLaunch === 'manual') ? 'manual' : 'assisted';
}

/**
 * What the session tells the HUD of a race's start (CarTelemetry.startNotice): the seconds to its lights, whether the
 * player is waiting for its grid to form (a scheduled race entered) or already on it (an online race's grid phase, an
 * AI race's grid after qualifying), the launch the start asks for and whether getting it wrong costs time
 */
export interface StartNotice {
  leftS: number;
  /** Waiting for a race whose grid has not formed yet: the clock counts down to its lights */
  clock: boolean;
  /** On the grid, the countdown to the lights running */
  grid: boolean;
  launch: StartLaunch;
  penalties: boolean;
}

/** What the HUD shows of a start this frame */
export interface StartView {
  /** The clock pill, while the player waits for the grid to form */
  clock: boolean;
  /** On the grid before the lights: a manual start's clutch-and-revs tip, or a rolling start's speed tip */
  tip: 'manual' | 'rolling' | null;
  /** The assisted start's "hold the throttle" cue, before the lights of any start the session says no more about */
  throttle: boolean;
}

/**
 * Which start message the HUD shows, so there is only ever one: the clock until the grid forms, then on the grid the
 * tip for the launch the start asks for (the assisted start's throttle cue for an assisted one), until the lights,
 * where a manual start's checklist (`launchCue`, LaunchCue) or the assisted cue carries on. `lightsPhase`: the race
 * stands before its lights or under them; `launchCue`: the session has put up the manual start's checklist
 */
export function startView(notice: StartNotice | undefined, race: { lightsPhase: boolean; launchCue: boolean }): StartView {
  const beforeLaunch = race.lightsPhase && !race.launchCue;
  const tip = beforeLaunch && notice?.grid === true && notice.launch !== 'assisted' ? notice.launch : null;
  // The clock steps aside for another race's lights (an AI race driven while waiting for a scheduled one)
  const clock = notice?.clock === true && !notice.grid && notice.leftS > 0 && !race.lightsPhase;
  return { clock, tip, throttle: beforeLaunch && tip === null };
}

/**
 * The pip as the player is put on a race's grid: once per race (a host's restart is another), on the first frame of
 * its grid, also for a race joined with its grid already formed. A race seen again later never repeats it
 */
export class GridCallWatch {
  private lastId: string | null = null;

  /** One frame: the race whose grid the player stands on, or null. True on the frame the pip is due */
  update(raceId: string | null): boolean {
    if (raceId === null || raceId === this.lastId) return false;
    this.lastId = raceId;
    return true;
  }
}
