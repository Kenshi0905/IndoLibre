/**
 * Multiplayer car-to-car contact gating & safety guards.
 *
 * Collisions are ON by default across multiplayer (both races and lobby practice/qualifying), with targeted
 * ghosting only when physical contact would be unfair or unstable:
 *  - Explicit Ghost-mode lobby (`collisions: 'off'`)
 *  - Spawn / reset / teleport protection (held until the timer expires AND the car is clear of other cars)
 *  - Pitlane driving (local or remote car on `pitlane` surface)
 *  - Paused / in-menu / AFK stationary cars
 *  - Heavy lag / packet loss / desync (`stale`, `desync`, or `!contactReady`)
 *  - Race grid hold, post-finish cooldown, the opening lap (`ghost_lap1`, and open-race `protected`, then `ContactGuard`)
 *
 * No three.js and no DOM: imported by `drive-session.ts`, `race-session.ts`, `multiplayer-sync.ts`, and headless tests.
 */
import type { CollisionMode } from "@/lib/net/wire";

/** Local spawn / reset / teleport protection duration (ms) */
export const MP_SPAWN_GHOST_MS = 3000;
/**
 * The opening lap's ghost (`ghost_lap1`, and an open race's `protected`) ends at the line, or this far into a lap
 * longer than it (m): a whole ghosted lap of Le Mans would be half of its two-lap race
 */
export const OPENING_LAP_GHOST_MAX_M = 6000;

/** The collision rules that ghost the opening lap: a room's `ghost_lap1` and an open race's `protected` */
export const ghostsOpeningLap = (mode: CollisionMode): boolean => mode === "ghost_lap1" || mode === "protected";

/**
 * A car at race distance `distM` (negative on the grid, 0 at the line) on a lap of `lapLengthM` is still in the
 * opening lap's ghost: short of the line that starts its second lap, or of OPENING_LAP_GHOST_MAX_M on a longer lap.
 * Every client works it out from the distances the cars send (wire.ts `race.dist`), so all of them agree
 */
export const inOpeningLapGhost = (distM: number, lapLengthM: number): boolean => distM < Math.min(lapLengthM, OPENING_LAP_GHOST_MAX_M);

/** The end of the opening lap's ghost is counted down from this many seconds before a car reaches it */
export const OPENING_LAP_GHOST_COUNT_S = 3;
/** The slowest a car is taken to go for that count (m/s): one stopped short of the end is not told "3" for good from afar */
const OPENING_LAP_GHOST_COUNT_MIN_MS = 5;

/**
 * The count to the end of a car's opening-lap ghost: 3, 2 or 1 (whole seconds left at `speedMs` to the distance
 * `inOpeningLapGhost` ends at), or null when it is further off or already past it
 */
export function openingLapGhostCountdown(distM: number, speedMs: number, lapLengthM: number): number | null {
  const leftM = Math.min(lapLengthM, OPENING_LAP_GHOST_MAX_M) - distM;
  if (!(leftM > 0)) return null;
  const leftS = leftM / Math.max(OPENING_LAP_GHOST_COUNT_MIN_MS, Number.isFinite(speedMs) ? speedMs : 0);
  return leftS <= OPENING_LAP_GHOST_COUNT_S ? Math.max(1, Math.ceil(leftS)) : null;
}

/** Stationary with no driver input for this long -> AFK ghost (s) */
export const MP_AFK_GHOST_S = 8.0;
/** Speed below which a car with no inputs counts toward AFK ghosting (m/s, ~5.4 km/h) */
export const MP_AFK_SPEED_MS = 1.5;
/** Minimum center-to-center distance required to end spawn-overlap hold (m) */
export const MP_CLEAR_SEPARATION_M = 6.0;
/** Packet loss (%) above which a remote peer is treated as desynced and ghosted */
export const MP_HEAVY_LOSS_PCT = 25;
/** Arrival jitter (ms) above which a remote peer is treated as heavily lagging and ghosted */
export const MP_HEAVY_JITTER_MS = 150;

export type LocalGhostReason = "spawn" | "pitlane" | "paused" | "afk" | null;

export interface LocalSafetyInput {
  nowMs: number;
  dtS: number;
  paused: boolean;
  inMenu: boolean;
  inPitlane: boolean;
  speedMs: number;
  hasInput: boolean;
  /** True while held stationary on the starting grid before lights out */
  gridHeld: boolean;
  /** Distance (m) to the nearest same-track remote human car (Infinity if none) */
  nearestPeerDistM: number;
}

export interface LocalSafetyState {
  ghost: boolean;
  reason: LocalGhostReason;
}

/**
 * Tracks whether the local player's car should be ghosted for safety (spawn protection, pitlane, paused/in-menu,
 * or AFK). When `ghost` is true, the local car takes no remote car contact AND sets `hz: true` on its outbound
 * packets so remote peers pass cleanly through it too.
 */
export class LocalContactSafety {
  private spawnUntilMs = -Infinity;
  private spawnOverlapHold = false;
  private afkS = 0;

  /** Arms spawn protection (e.g. on initial spawn, track reset, teleport, or car swap) */
  armSpawnProtection(nowMs: number, durationMs = MP_SPAWN_GHOST_MS): void {
    const until = nowMs + Math.max(0, durationMs);
    if (until > this.spawnUntilMs) this.spawnUntilMs = until;
    this.spawnOverlapHold = true;
    this.afkS = 0;
  }

  /** Clears spawn protection immediately (e.g. when lining up on a spaced starting grid) */
  clearSpawnProtection(): void {
    this.spawnUntilMs = -Infinity;
    this.spawnOverlapHold = false;
  }

  update(input: LocalSafetyInput): LocalSafetyState {
    const dtS = Number.isFinite(input.dtS) && input.dtS > 0 ? input.dtS : 0;

    // Update AFK timer only when actively driving and not held on the grid
    if (input.paused || input.inMenu || input.gridHeld) {
      this.afkS = 0;
    } else if (!input.hasInput && input.speedMs < MP_AFK_SPEED_MS) {
      this.afkS += dtS;
    } else {
      this.afkS = 0;
    }

    // Release spawn-overlap latch only after the timer expires AND no remote car is overlapping
    const inSpawnWindow = input.nowMs < this.spawnUntilMs;
    if (!inSpawnWindow && this.spawnOverlapHold && input.nearestPeerDistM > MP_CLEAR_SEPARATION_M) {
      this.spawnOverlapHold = false;
    }

    if (input.paused || input.inMenu) return { ghost: true, reason: "paused" };
    if (input.inPitlane) return { ghost: true, reason: "pitlane" };
    if (inSpawnWindow || this.spawnOverlapHold) return { ghost: true, reason: "spawn" };
    if (this.afkS >= MP_AFK_GHOST_S) return { ghost: true, reason: "afk" };
    return { ghost: false, reason: null };
  }
}

export interface PeerContactSnapshot {
  isAiPeer: boolean;
  contactReady?: boolean;
  stale?: boolean;
  desync?: boolean;
  hazard?: boolean;
  ghost?: boolean;
  inPitlane?: boolean;
}

export interface RaceContactSnapshot {
  sameRace: boolean;
  phase: "countdown" | "lights" | "racing";
  collisionsActiveWithPeer: boolean;
  finished: boolean;
  guardBlocked: boolean;
  guardRammed: boolean;
}

export interface PeerContactVerdict {
  /** True when `resolvePlayerVsRemoteCar` should resolve physical collision this frame */
  solid: boolean;
  /** True when the remote car should be rendered translucent (passing through) */
  passThrough: boolean;
  reason:
    | "ai"
    | "ghost_mode"
    | "other_race"
    | "grid"
    | "finished"
    | "launch_or_lap1"
    | "local_safety"
    | "remote_safety"
    | "contact_guard"
    | null;
}

/**
 * Evaluates physical contact and visual pass-through state between the local player and one remote multiplayer car.
 * Works uniformly for BOTH active multiplayer races (`race !== null`) AND multiplayer lobby practice/qualifying
 * (`race === null`).
 */
export function evaluatePeerContact(args: {
  collisionMode: CollisionMode;
  localSafetyGhost: boolean;
  peer: PeerContactSnapshot;
  race: RaceContactSnapshot | null;
}): PeerContactVerdict {
  const { collisionMode, localSafetyGhost, peer, race } = args;
  if (peer.isAiPeer) return { solid: false, passThrough: false, reason: "ai" };

  // Explicit ghost-mode lobby (private room Ghost toggle ON)
  if (collisionMode === "off") return { solid: false, passThrough: true, reason: "ghost_mode" };

  if (race) {
    if (!race.sameRace) return { solid: false, passThrough: true, reason: "other_race" };
    if (race.phase !== "racing") return { solid: false, passThrough: false, reason: "grid" };
    if (race.finished) return { solid: false, passThrough: true, reason: "finished" };
    if (!race.collisionsActiveWithPeer) return { solid: false, passThrough: true, reason: "launch_or_lap1" };
  }

  if (localSafetyGhost) return { solid: false, passThrough: true, reason: "local_safety" };

  if (peer.ghost || peer.stale || peer.desync || peer.hazard || peer.inPitlane || peer.contactReady === false) {
    return { solid: false, passThrough: true, reason: "remote_safety" };
  }

  if (race?.guardBlocked) {
    return { solid: false, passThrough: Boolean(peer.hazard || race.guardRammed), reason: "contact_guard" };
  }

  return { solid: true, passThrough: false, reason: null };
}
