/**
 * What the in-race HUD's shared layer draws from, apart from the numbers the hot writer keeps (hot-hud-writer.ts).
 *
 * `F1TelemetryHud` used to render on every telemetry commit, 20-30 times a second, because every panel read the whole
 * telemetry object. With the hot writer in front of the driving numbers, the shared layer renders only when something
 * it actually lays out moves: the race's phase, a lap or sector completing, a flag, a penalty, a pit stop, the car's
 * damage, the controls the touch pads offer, a notice coming or going. Everything that still moves on its own — the
 * split gaps, the MFD, the radar, the standings — asks for the live telemetry itself through `LiveSlot` (hot-hud.tsx),
 * so only that panel renders.
 *
 * `changed` compares values, never a key string: a commit that moved nothing allocates nothing.
 *
 * No React and no DOM: scripts/verify/verify-hud-hot-writer.ts drives it headlessly.
 */
import type { CarTelemetry, PlayerDamageStatus, RaceControlFeedMessage, RaceResultEntry } from "@/types/f1";
import { latestAeroEvent } from "./aero-label";
import { ersButtons } from "./ers-buttons";
import type { HudPreset } from "@/lib/settings/player-settings";

/** The layouts the hot writer draws; every other layout keeps the render it had before */
const HOT_PRESETS: ReadonlySet<HudPreset> = new Set<HudPreset>(["blade"]);

/**
 * Whether the hot writer drives the layout in front of the player: the Phone HUD on a phone-sized screen (and wherever
 * the touch pads are up), and Blade, the default layout, on every other screen.
 */
export function hotHudLayout(preset: HudPreset, phone: boolean): boolean {
  return phone || HOT_PRESETS.has(preset);
}

/** Thousandths, so a damage reading that has not moved compares equal through the float it came from */
const milli = (value: number | undefined): number => (value === undefined ? -1 : Math.round(value * 1000));

/** The punctured corners as one number */
function punctureBits(damage: PlayerDamageStatus | undefined): number {
  if (!damage) return -1;
  const p = damage.punctured;
  return (p[0] ? 1 : 0) | (p[1] ? 2 : 0) | (p[2] ? 4 : 0) | (p[3] ? 8 : 0);
}

/**
 * TouchControls only branches on |speed| < 5 (offer reverse) and |speed| > 15 (driven off): the band, as the HUD
 * already hands it to the pads
 */
function speedBand(speedKmh: number): number {
  const abs = Math.abs(speedKmh);
  return abs < 5 ? 0 : abs <= 15 ? 10 : 20;
}

/** A clock that is read in whole seconds moves the layer once a second, not thirty times */
const whole = (seconds: number | undefined): number => (seconds === undefined ? -1 : Math.ceil(seconds));

/**
 * Race control builds its feed again on every frame -- a new array of new messages, even when it says the same thing
 * (`raceControlFeed` in race-session.ts and ai-opponents.ts) -- so the list itself can never be compared. Its length
 * and the ids at each end say whether anything came or went, and cost nothing.
 */
function feedAt(feed: readonly RaceControlFeedMessage[] | undefined, from: "first" | "last"): number {
  if (feed === undefined || feed.length === 0) return -1;
  return (from === "first" ? feed[0] : feed[feed.length - 1]).id;
}

/**
 * The shared HUD layer's structural fields, kept from the last commit. `changed` is true on the first commit and on
 * every commit after it that moved one of them.
 */
export class HudShellStructWatch {
  private prev: unknown[] = [];
  private next: unknown[] = [];
  private primed = false;

  changed(t: CarTelemetry): boolean {
    const k = this.next;
    let n = 0;
    /* The run, the lap and the session */
    k[n++] = t.runId;
    k[n++] = t.lapCount;
    k[n++] = t.currentSector;
    k[n++] = t.lastLapTimeMs;
    k[n++] = t.lastLapValid;
    k[n++] = t.outLap === true;
    k[n++] = t.offTrack;
    k[n++] = t.lapInvalid;
    k[n++] = t.timeTrial === true;
    k[n++] = t.drivingInput;
    k[n++] = t.aiAutopilot;
    /* The car's controls, as the touch pads and the notices read them */
    const aeroEvent = latestAeroEvent(t);
    const ers = ersButtons(t);
    k[n++] = t.activeAeroMode;
    k[n++] = t.overtakingRules;
    k[n++] = ers.boostOn;
    k[n++] = ers.boostLocked;
    k[n++] = ers.overtake;
    k[n++] = aeroEvent === null ? "" : aeroEvent.kind;
    k[n++] = aeroEvent === null ? 0 : aeroEvent.atMs;
    k[n++] = speedBand(t.speedKmh);
    k[n++] = t.gear < 0 ? -1 : 1;
    const channels = t.f12026;
    k[n++] = channels !== undefined;
    k[n++] = channels?.carId;
    k[n++] = channels?.hasErs;
    k[n++] = channels?.hasDrs;
    k[n++] = channels?.drsAvailable;
    k[n++] = channels?.drsQueued;
    const tuner = t.liveTuner;
    k[n++] = tuner !== undefined;
    k[n++] = tuner?.driveMode;
    // The car hands back its drive modes in a new array on every commit, so the list is read, never compared
    const modes = tuner?.driveModes;
    k[n++] = modes?.length;
    k[n++] = modes?.[tuner?.driveMode ?? 0];
    k[n++] = tuner?.absAllowed !== false;
    /* Race control, the start and the pits */
    k[n++] = t.trackLimits !== undefined;
    k[n++] = t.trackLimits?.totalStrikes;
    k[n++] = t.trackLimits?.warnings;
    k[n++] = t.trackLimits?.strikesPerPenalty;
    k[n++] = t.trackLimits?.penaltyS;
    k[n++] = t.pit !== undefined;
    k[n++] = t.start !== undefined;
    k[n++] = t.startReactionMs;
    const notice = t.startNotice;
    k[n++] = notice !== undefined;
    k[n++] = whole(notice?.leftS);
    k[n++] = notice?.clock;
    k[n++] = notice?.grid;
    k[n++] = notice?.launch;
    k[n++] = notice?.penalties;
    const q = t.qualifying;
    k[n++] = q !== undefined;
    k[n++] = whole(q?.remainingS);
    k[n++] = q?.lastLap;
    k[n++] = q?.lapCounts;
    k[n++] = q?.bestMs;
    k[n++] = (t.radar?.length ?? 0) === 0;
    /* The car's damage: it moves on a hit, never by itself, so its readings go in whole */
    const damage = t.race?.damage ?? t.practiceDamage;
    k[n++] = damage !== undefined;
    k[n++] = t.practiceDamage !== undefined;
    k[n++] = milli(damage?.overall);
    k[n++] = damage?.terminal;
    k[n++] = milli(damage?.front);
    k[n++] = milli(damage?.rear);
    k[n++] = milli(damage?.left);
    k[n++] = milli(damage?.right);
    k[n++] = milli(damage?.suspension[0]);
    k[n++] = milli(damage?.suspension[1]);
    k[n++] = milli(damage?.suspension[2]);
    k[n++] = milli(damage?.suspension[3]);
    k[n++] = punctureBits(damage);
    k[n++] = damage?.steerPull;
    /* The race */
    const r = t.race;
    k[n++] = r !== undefined;
    k[n++] = r?.phase;
    k[n++] = r?.rollingFormation;
    k[n++] = Boolean(r?.multiplayer);
    k[n++] = r?.totalLaps;
    k[n++] = r?.lap;
    k[n++] = r?.position;
    k[n++] = r?.fieldSize;
    k[n++] = r?.standings.length;
    k[n++] = whole(r?.timeLeftS);
    k[n++] = Boolean(r?.yellow);
    k[n++] = Boolean(r?.doubleYellow);
    k[n++] = Boolean(r?.vsc);
    k[n++] = r?.vsc?.phase;
    // The VSC delta itself is a hot leaf; the layer only lays out again when it crosses into the red
    k[n++] = Boolean(r?.vsc && r.vsc.deltaS < -0.5);
    k[n++] = r?.blueFlag;
    k[n++] = Boolean(r?.blueFlagWarn);
    k[n++] = r?.lappedAhead;
    k[n++] = Boolean(r?.giveBack);
    // A room's race director's flag (race-flags.ts): the yellow chip stands down under it
    k[n++] = r?.raceFlag?.kind;
    k[n++] = Boolean(r?.raceFlag?.ending);
    const feed = r?.raceControl;
    k[n++] = feed?.length;
    k[n++] = feedAt(feed, "first");
    k[n++] = feedAt(feed, "last");
    k[n++] = r?.qualifying;
    k[n++] = Boolean(r?.countdownS);
    k[n++] = Boolean(r?.resultsFinal);
    // The classification is built again every commit too: its length and the last car home say when it moved
    const results = r?.results;
    k[n++] = results !== undefined;
    k[n++] = results?.length;
    k[n++] = results?.[(results.length ?? 1) - 1]?.finishTimeS;
    const me: RaceResultEntry | undefined = results?.find((row) => row.isPlayer);
    k[n++] = me !== undefined;
    k[n++] = me?.position;
    k[n++] = me?.finishTimeS;
    k[n++] = me?.dnf;
    k[n++] = Boolean(me?.dq);
    k[n++] = me?.dnfReason;
    k[n++] = me?.gridPosition;
    k[n++] = me?.bestLapMs;
    k[n++] = me?.penaltyS;

    const prev = this.prev;
    let moved = !this.primed || prev.length !== n;
    if (!moved) {
      for (let i = 0; i < n; i++) {
        if (!Object.is(prev[i], k[i])) {
          moved = true;
          break;
        }
      }
    }
    this.primed = true;
    k.length = n;
    this.next = prev;
    this.prev = k;
    return moved;
  }
}

/**
 * The telemetry the shared HUD layer renders from: the newest commit when one of its structural fields moved, the one
 * it is already holding otherwise. The same commit always gives the same answer, so React may read it as often as it
 * likes during a render.
 */
export function createHudStructGate(getSnapshot: () => CarTelemetry): () => CarTelemetry {
  const watch = new HudShellStructWatch();
  let seen: CarTelemetry | null = null;
  let held: CarTelemetry | null = null;
  return () => {
    const t = getSnapshot();
    if (t === seen && held !== null) return held;
    seen = t;
    // Always read the commit: the first one primes the watch, so the second never renders the layer by itself
    if (watch.changed(t) || held === null) held = t;
    return held;
  };
}
