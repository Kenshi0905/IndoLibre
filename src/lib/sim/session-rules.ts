/**
 * A drive's own rules over the player's settings, for that drive only (playtest 4 Dec 2026, #3b and owner decision D5).
 *
 * A scheduled race, the week's time trial or its race against the AI, and a career round drive on rules of their own:
 * assists, realism, weather and time of day. Those used to be written into the saved settings, with the player's own
 * kept aside and put back on the way to the title menu; anything the player changed in between was lost, and a tab
 * closed mid-drive could keep the race's rules. Now the player's own settings are the only ones saved, and the drive's
 * rules lie over them for as long as it runs (`withRulesOverlay`): nothing to put back, nothing written.
 *
 * While a race holds its rules the rows it fixes are greyed out and edits to them are refused (`holdRulesOverlay`), so
 * the saved settings stay exactly as they were. The driving aids (racing line, automatic gearbox and clutch, the pedal
 * helps) are not the race's: they stay the player's to switch, as in practice. The car's own dials (TC and ABS levels,
 * brake bias, engine map, differential: the live tuner) are no settings and stay the driver's, in practice, on the grid
 * and in the race. Where nothing holds the rules any more (the time trial left for
 * another car, a career round over), an edit of a field the drive set takes that field back for the player
 * (`overlayAfterOwnEdit`).
 *
 * Every scheduled online race, and the week's race against the AI, runs dry on the default track grip at midday (14:00),
 * or at night on a circuit raced under lights, for every player (`scheduledRaceOverlay`: D5 and the owner's word of
 * 4 Dec 2026).
 *
 * No React, no DOM: scripts/verify/verify-session-rules.ts checks it.
 */
import type { PlayerSettings } from "@/lib/settings/player-settings";
import type { AssistPreset } from "@/types/f1";
import type { SimRealism } from "./sim-realism";
import { weeklyTimeOfDay, type TimeTrialRules } from "./time-trial";
import { holdTimeTrialSettings, type TimeTrialLock } from "./time-trial-lock";
import type { SurfaceGripPresetId } from "./track-evolution";
import { DEFAULT_SESSION_CONDITIONS, type SessionConditions, type TimeOfDayId, type WeatherPresetId } from "./weather";

/**
 * What lies the rules over the player's own: a scheduled online race (while entered and racing), the week's race
 * against the AI, a time trial, a career round
 */
export type RulesOverlaySource = "online" | "weekly" | "trial" | "career";

export interface RulesOverlay {
  source: RulesOverlaySource;
  assistPreset?: AssistPreset;
  realism?: SimRealism;
  /** The conditions the drive fixes, over the player's own (a key present with `undefined` clears that one) */
  conditions?: Partial<SessionConditions>;
  /** The drive's time of day stands for itself, not for the circuit's own (`resolveTimeOfDay`) */
  timeOfDayChosen?: boolean;
}

/** The time of day a scheduled online race runs at on a circuit without one of its own (D5): midday, 14:00 */
export const SCHEDULED_RACE_TIME_OF_DAY: TimeOfDayId = "midday";

/**
 * The time of day a scheduled race runs at: its circuit's own where it has one (`circuitTimeOfDay`, track-registry.ts
 * `trackDefaultTimeOfDay`: a night race under lights), else midday (14:00). The rule a fixed-setup week of the time
 * trial follows (time-trial.ts `weeklyTimeOfDay`)
 */
export const scheduledRaceTimeOfDay = (circuitTimeOfDay: TimeOfDayId | undefined): TimeOfDayId =>
  weeklyTimeOfDay(circuitTimeOfDay, SCHEDULED_RACE_TIME_OF_DAY);

/** The track grip every scheduled race starts on: the game's default rubber (track-evolution.ts, 0.65) */
export const SCHEDULED_RACE_GRIP: SurfaceGripPresetId = "natural";

/**
 * A scheduled race's conditions at `timeOfDay` (`scheduledRaceTimeOfDay`): the clock stood still, a dry track on the
 * default grip with the rubber building up as usual (1x), and the same weather seed for everyone, so every player
 * drives the same sky and road whatever their own settings say
 */
export function scheduledRaceConditions(timeOfDay: TimeOfDayId): Partial<SessionConditions> {
  return {
    weather: "clear" satisfies WeatherPresetId,
    weatherNodes: undefined,
    timeOfDay,
    timeScale: 0,
    seed: DEFAULT_SESSION_CONDITIONS.seed,
    surfacePreset: SCHEDULED_RACE_GRIP,
    surfaceTimeScale: 1,
  };
}

/** The player's own settings with a drive's rules over them; `own` itself with none */
export function withRulesOverlay(own: PlayerSettings, overlay: RulesOverlay | null | undefined): PlayerSettings {
  if (!overlay) return own;
  return {
    ...own,
    ...(overlay.assistPreset !== undefined ? { assistPreset: overlay.assistPreset } : {}),
    ...(overlay.realism !== undefined ? { realism: overlay.realism } : {}),
    ...(overlay.timeOfDayChosen !== undefined ? { timeOfDayChosen: overlay.timeOfDayChosen } : {}),
    ...(overlay.conditions ? { conditions: { ...own.conditions, ...overlay.conditions } } : {}),
  };
}

/** The condition keys an overlay fixes */
const conditionKeys = (overlay: RulesOverlay): (keyof SessionConditions)[] =>
  overlay.conditions ? (Object.keys(overlay.conditions) as (keyof SessionConditions)[]) : [];

/**
 * `next` (an edit of the player's own settings) with every field `overlay` fixes kept as it was in `prev`: while a race
 * holds its rules, the player's own values under them never change, so the save stays as it was. `next` itself when the
 * edit left them alone
 */
export function holdRulesOverlay(prev: PlayerSettings, next: PlayerSettings, overlay: RulesOverlay | null | undefined): PlayerSettings {
  if (!overlay || prev === next) return next;
  return holdOverlaid(prev, next, overlay);
}

/** `holdRulesOverlay`'s part for the fields the overlay sets */
function holdOverlaid(prev: PlayerSettings, next: PlayerSettings, overlay: RulesOverlay): PlayerSettings {
  const keys = conditionKeys(overlay);
  const holdAssists = overlay.assistPreset !== undefined && next.assistPreset !== prev.assistPreset;
  const holdRealism = overlay.realism !== undefined && next.realism !== prev.realism;
  const holdChosen = overlay.timeOfDayChosen !== undefined && next.timeOfDayChosen !== prev.timeOfDayChosen;
  const movedKeys = keys.filter((k) => next.conditions[k] !== prev.conditions[k]);
  if (!holdAssists && !holdRealism && !holdChosen && movedKeys.length === 0) return next;
  let conditions = next.conditions;
  if (movedKeys.length > 0) {
    const held: Partial<Record<keyof SessionConditions, unknown>> = { ...next.conditions };
    for (const k of movedKeys) {
      if (k in prev.conditions) held[k] = prev.conditions[k];
      else delete held[k];
    }
    conditions = held as unknown as SessionConditions;
  }
  return {
    ...next,
    ...(holdAssists ? { assistPreset: prev.assistPreset } : {}),
    ...(holdRealism ? { realism: prev.realism } : {}),
    ...(holdChosen ? { timeOfDayChosen: prev.timeOfDayChosen } : {}),
    conditions,
  };
}

/**
 * An edit of the player's own settings (`prev` → `next`) with what the drive holds kept as it was: a time trial's dry
 * track, assists and realism (`trialLock`, time-trial-lock.ts), and the rules a race lays over them (`held`: its overlay
 * while the race holds it). What the simulator saves after every edit
 */
export function holdDriveRules(
  prev: PlayerSettings,
  next: PlayerSettings,
  trialLock: Pick<TimeTrialLock, "timeOfDay"> | null,
  held: RulesOverlay | null
): PlayerSettings {
  const trialHeld = trialLock ? holdTimeTrialSettings(prev, next, trialLock) : next;
  return held ? holdRulesOverlay(prev, trialHeld, held) : trialHeld;
}

/**
 * After the player edited their own settings (`before` → `after`) with nothing holding the overlay: the fields they
 * changed are theirs again, out of the overlay. null when nothing is left in it; `overlay` itself when the edit touched
 * none of its fields
 */
export function overlayAfterOwnEdit(overlay: RulesOverlay | null, before: PlayerSettings, after: PlayerSettings): RulesOverlay | null {
  if (!overlay || before === after) return overlay;
  const moved = new Set(conditionKeys(overlay).filter((k) => after.conditions[k] !== before.conditions[k]));
  // The time of day, its clock and whether it was picked go together: the player's pick of one takes them all
  const timeMoved = moved.has("timeOfDay") || moved.has("timeScale") || after.timeOfDayChosen !== before.timeOfDayChosen;
  if (timeMoved) moved.add("timeOfDay").add("timeScale");
  const dropAssists = overlay.assistPreset !== undefined && after.assistPreset !== before.assistPreset;
  const dropRealism = overlay.realism !== undefined && after.realism !== before.realism;
  const dropChosen = overlay.timeOfDayChosen !== undefined && timeMoved;
  const dropKeys = conditionKeys(overlay).filter((k) => moved.has(k));
  if (!dropAssists && !dropRealism && !dropChosen && dropKeys.length === 0) return overlay;
  const next: RulesOverlay = { source: overlay.source };
  if (overlay.assistPreset !== undefined && !dropAssists) next.assistPreset = overlay.assistPreset;
  if (overlay.realism !== undefined && !dropRealism) next.realism = overlay.realism;
  if (overlay.timeOfDayChosen !== undefined && !dropChosen) next.timeOfDayChosen = overlay.timeOfDayChosen;
  const kept = conditionKeys(overlay).filter((k) => !moved.has(k));
  if (kept.length > 0) next.conditions = Object.fromEntries(kept.map((k) => [k, overlay.conditions?.[k]])) as Partial<SessionConditions>;
  if (Object.keys(next).length === 1) return null;
  return next;
}

/** Two overlays lay the same rules (so a state update can keep the one it has) */
export function sameOverlay(a: RulesOverlay | null | undefined, b: RulesOverlay | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.source === b.source &&
    a.assistPreset === b.assistPreset &&
    a.realism === b.realism &&
    a.timeOfDayChosen === b.timeOfDayChosen &&
    JSON.stringify(a.conditions ?? null) === JSON.stringify(b.conditions ?? null) &&
    conditionKeys(a).join() === conditionKeys(b).join()
  );
}

/**
 * A scheduled race's rules (race-entry.ts `scheduledRaceRules`): the week's assists and realism, on a dry track with the
 * default grip at its time of day (midday, a night race's night)
 */
export function scheduledRaceOverlay(
  rules: { assists: AssistPreset; realism: SimRealism; timeOfDay?: TimeOfDayId },
  source: "online" | "weekly" = "online"
): RulesOverlay {
  return {
    source,
    assistPreset: rules.assists,
    realism: rules.realism,
    conditions: scheduledRaceConditions(rules.timeOfDay ?? SCHEDULED_RACE_TIME_OF_DAY),
    timeOfDayChosen: true,
  };
}

/**
 * A time trial's rules: its assists and realism and a dry track, and on a fixed-setup week its time of day with the
 * clock stood still (`trialRules`). The same settings `withTrialRules` (race-entry.ts) gives
 */
export function trialOverlay(trial: { assists: AssistPreset; realism: SimRealism }, trialRules?: Pick<TimeTrialRules, "timeOfDay"> | null): RulesOverlay {
  const time = trialRules?.timeOfDay;
  return {
    source: "trial",
    assistPreset: trial.assists,
    realism: trial.realism,
    conditions: { weather: "clear", weatherNodes: undefined, ...(time ? { timeOfDay: time, timeScale: 0 } : {}) },
  };
}

/** A career round's weather and time of day (its seed's), the clock stood still */
export function careerOverlay(c: { weather: WeatherPresetId; timeOfDay: TimeOfDayId }): RulesOverlay {
  return { source: "career", conditions: { weather: c.weather, timeOfDay: c.timeOfDay, weatherNodes: undefined, timeScale: 0 } };
}

/**
 * The overlay a scheduled race's entry calls for, from the one on now: the race's while entered (in practice or in the
 * race itself), kept through the race's own session once the entry ends (`inMpRace`: its results), and gone once the
 * player is in neither. An AI race or a career round run while entered drives on its own rules, not the race's
 */
export function scheduledEntryOverlay(
  prev: RulesOverlay | null,
  state: { entered: boolean; inMpRace: boolean; inAiRace: boolean },
  raceRules: () => RulesOverlay
): RulesOverlay | null {
  if (state.entered && !state.inAiRace) {
    const next = raceRules();
    return sameOverlay(prev, next) ? prev : next;
  }
  if (prev?.source !== "online") return prev;
  return state.inMpRace && !state.inAiRace ? prev : null;
}
