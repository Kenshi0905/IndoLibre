/**
 * How an AI race is set up: length, field, grid, racecraft, damage and the start. Saved with the player's settings and read when
 * a race is started (changes apply from the next start).
 */
import { text as t } from '@/lib/text';
import type { DamageLevel } from './car-damage';
import type { AiRace, RaceDriverLabel } from './ai-race';
import { RACE_START_MODES, type RaceStartMode } from './race-start';
import type { CarClassId } from '@/lib/cars/car-registry';
import { resolveRaceRules, type RaceStartChoice, type ResolvedRaceRules, type RulePresetId, type TrackLimitsChoice } from './race-rules';
import { QUALIFYING_MINUTES, type QualifyingMinutes } from './qualifying';
import { isRaceMinutes, RACE_MINUTE_OPTIONS } from './race-length';

/** How a race's length is set: a number of laps, or a time (race-length.ts) */
export type RaceLengthMode = 'laps' | 'time';

export type PlayerGridSlot = 'back' | 'middle' | 'front' | 'random';
export type AiGridOrder = 'pace' | 'qualifying' | 'reversed';
export type RaceStartKind = 'standing' | 'rolling';
/** How hard the field races: added to each driver's own temperament */
export type RaceAggression = 'clean' | 'normal' | 'hard';

export interface RaceSetup {
  laps: number;
  /** Over laps, or for a time (`minutes`): when the time is up, the leader finishes the lap it is on */
  length: RaceLengthMode;
  /** A timed race's time (min): one of RACE_MINUTE_OPTIONS (or a scheduled long race's own) */
  minutes: number;
  /** AI cars in the field */
  opponents: number;
  /** The player's grid slot */
  grid: PlayerGridSlot;
  /** How the AI cars line up */
  aiGrid: AiGridOrder;
  damage: DamageLevel;
  /** The start: by the rules preset (`auto`), or one outright */
  startMode: RaceStartChoice;
  /** A standing start's launch: the car pulls away by itself, or the player holds the clutch and the revs */
  launch: RaceStartMode;
  aggression: RaceAggression;
  /** Sporting rules: by the player's car class (`auto`), or a preset outright (race-rules.ts) */
  rulePreset: RulePresetId;
  /** Track limits judged by the preset's ladder, or off (course cuts are still penalised) */
  trackLimits: TrackLimitsChoice;
  /** Qualifying before the race (min, driven alone; it sets the grid): 0 = none, the grid slot and AI grid apply */
  qualifying: QualifyingMinutes;
  /** Pit stops every car has to make (pit/pit-stop.ts); 0: none required (worn tyres and damage still call stops) */
  pitStops: number;
  /**
   * Fuel use (race-fuel.ts): in the race every car starts with the fuel for the distance and a lap in reserve, and burns
   * it. Off: every car on its fixed load, burning none (practice and qualifying always are)
   */
  fuelUse: boolean;
}

export const DEFAULT_RACE_SETUP: RaceSetup = {
  laps: 5,
  length: 'laps',
  minutes: 15,
  opponents: 5,
  grid: 'back',
  aiGrid: 'qualifying',
  damage: 'reduced',
  startMode: 'auto',
  launch: 'assisted',
  aggression: 'normal',
  rulePreset: 'auto',
  trackLimits: 'auto',
  qualifying: 0,
  pitStops: 0,
  fuelUse: false,
};

export const RACE_LAP_OPTIONS = [3, 5, 10, 20] as const;
export { RACE_MINUTE_OPTIONS };

/** A setup's race time (min) when it is a timed race, else undefined (a race over its laps) */
export const raceMinutesOf = (setup: Pick<RaceSetup, 'length' | 'minutes'>): number | undefined =>
  setup.length === 'time' && isRaceMinutes(setup.minutes) ? setup.minutes : undefined;
/** Every AI car runs the full vehicle model: more cars cost frame time on slower machines */
export const RACE_OPPONENT_OPTIONS = [3, 5, 7, 9] as const;
export const MAX_RACE_OPPONENTS = 11;

export const PLAYER_GRID_LABELS: Record<PlayerGridSlot, string> = {
  get back() { return t('game.raceSetup.gridBack'); },
  get middle() { return t('game.raceSetup.gridMiddle'); },
  get front() { return t('game.raceSetup.gridPole'); },
  get random() { return t('game.raceSetup.gridRandom'); },
};
export const AI_GRID_LABELS: Record<AiGridOrder, string> = {
  get pace() { return t('game.raceSetup.aiGridPace'); },
  get qualifying() { return t('game.raceSetup.aiGridQualifying'); },
  get reversed() { return t('game.raceSetup.aiGridReversed'); },
};
export const RACE_START_LABELS: Record<RaceStartChoice, string> = {
  get auto() { return t('game.raceSetup.startAuto'); },
  get standing() { return t('game.raceSetup.startStanding'); },
  get rolling() { return t('game.raceSetup.startRolling'); },
};
/** ", standing start" for a summary line; nothing when the start follows the car's class */
export const raceStartSuffix = (choice: RaceStartChoice, sep: string): string =>
  choice === 'auto' ? '' : `${sep}${choice === 'standing' ? t('game.raceSetup.standingStart') : t('game.raceSetup.rollingStart')}`;
export const RACE_AGGRESSION_LABELS: Record<RaceAggression, string> = {
  get clean() { return t('game.raceSetup.aggressionClean'); },
  get normal() { return t('game.raceSetup.aggressionNormal'); },
  get hard() { return t('game.raceSetup.aggressionHard'); },
};
/**
 * Added to each driver's temperament (−1 waits for a clear gap and rarely defends … +1 late lunges, covers every
 * inside): clean racing gives more room and passes less, hard racing dives later and defends more
 */
export const RACE_AGGRESSION_OFFSET: Record<RaceAggression, number> = { clean: -0.5, normal: 0, hard: 0.4 };

const pick = <T extends string>(v: unknown, options: readonly T[], fallback: T): T =>
  typeof v === 'string' && (options as readonly string[]).includes(v) ? (v as T) : fallback;
const int = (v: unknown, lo: number, hi: number, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(hi, Math.max(lo, v))) : fallback;

/** A saved race setup, with anything missing or out of range back at its default */
export function parseRaceSetup(raw: unknown): RaceSetup {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_RACE_SETUP;
  return {
    laps: int(r.laps, 1, 50, d.laps),
    length: pick(r.length, ['laps', 'time'] as const, d.length),
    minutes: isRaceMinutes(r.minutes) ? r.minutes : d.minutes,
    opponents: int(r.opponents, 1, MAX_RACE_OPPONENTS, d.opponents),
    grid: pick(r.grid, ['back', 'middle', 'front', 'random'] as const, d.grid),
    aiGrid: pick(r.aiGrid, ['pace', 'qualifying', 'reversed'] as const, d.aiGrid),
    damage: pick(r.damage, ['off', 'reduced', 'full'] as const, d.damage),
    // Saved before the rules presets: a rolling start was a choice, a standing one the old default
    startMode: pick(r.startMode, ['auto', 'standing', 'rolling'] as const, r.start === 'rolling' ? 'rolling' : d.startMode),
    launch: pick(r.launch, RACE_START_MODES, d.launch),
    aggression: pick(r.aggression, ['clean', 'normal', 'hard'] as const, d.aggression),
    rulePreset: pick(r.rulePreset, ['auto', 'open_wheel', 'endurance_sprint'] as const, d.rulePreset),
    trackLimits: pick(r.trackLimits, ['auto', 'off'] as const, d.trackLimits),
    qualifying: (QUALIFYING_MINUTES as readonly unknown[]).includes(r.qualifying) ? (r.qualifying as QualifyingMinutes) : d.qualifying,
    pitStops: int(r.pitStops, 0, 3, d.pitStops),
    fuelUse: r.fuelUse === true,
  };
}

/**
 * The setup's rows a race on track takes up when the pause menu restarts it. Not the field size (changing it restarts
 * the race at once, drive-session.ts), the AI skill (it applies at once) or qualifying (only a race started from the
 * title menu runs one)
 */
export const NEXT_START_RACE_KEYS = [
  'laps',
  'length',
  'minutes',
  'grid',
  'aiGrid',
  'startMode',
  'launch',
  'aggression',
  'rulePreset',
  'trackLimits',
  'damage',
  'pitStops',
  'fuelUse',
] as const satisfies readonly (keyof RaceSetup)[];

export type NextStartRaceKey = (typeof NEXT_START_RACE_KEYS)[number];

/**
 * The rows of `current` that differ from the setup the race on track was started with (`applied`). A race's length
 * row it doesn't run to (the minutes of a lap race, the laps of a timed one) is kept for a later switch, not pending
 */
export function pendingRaceSetupKeys(applied: RaceSetup | null | undefined, current: RaceSetup | null | undefined): NextStartRaceKey[] {
  if (!applied || !current) return [];
  const sameLength = applied.length === current.length;
  return NEXT_START_RACE_KEYS.filter((k) => {
    if (applied[k] === current[k]) return false;
    if (sameLength && k === 'minutes' && current.length === 'laps') return false;
    if (sameLength && k === 'laps' && current.length === 'time') return false;
    return true;
  });
}

/** The start a race with this setup gets from the pause menu's Restart race (`startAiRace`'s own default) */
export const raceStartKindOf = (setup: Pick<RaceSetup, 'startMode'>): RaceStartKind => (setup.startMode === 'rolling' ? 'rolling' : 'standing');

/** The rules an AI race with this setup runs to, for the player's car class */
export const rulesForSetup = (classId: CarClassId, setup: RaceSetup): ResolvedRaceRules =>
  resolveRaceRules(classId, { rulePreset: setup.rulePreset, start: setup.startMode, trackLimits: setup.trackLimits });

/**
 * Starts an AI race with the race setup: laps, grid, damage, and the start (standing unless asked otherwise) with its
 * launch, the player under their own driver code and colour. `auto` starts standing for every class until the rolling
 * start is redone (race-rules.ts `ROLLING_CLASSES`)
 */
export function startAiRace(
  field: AiRace,
  setup: RaceSetup,
  driver: RaceDriverLabel | null,
  standing = setup.startMode !== 'rolling',
  autoGearbox = false,
): void {
  // Automatic gearbox forces auto-clutch on, so manual clutch starts are disabled when auto gearbox is active
  field.manualStart = standing && setup.launch === 'manual' && !autoGearbox;
  field.playerDriver = driver ? { code: driver.code, color: driver.color } : null;
  field.raceLaps = setup.laps;
  // A timed race: the field works its laps out from its pace at the start (race-length.ts); a stop needs ten minutes
  const minutes = raceMinutesOf(setup);
  field.raceMinutes = minutes;
  field.pitStopsRequired = Math.min(setup.pitStops ?? 0, minutes !== undefined ? Math.floor(minutes / 10) : Math.max(0, setup.laps - 2));
  field.fuelUse = setup.fuelUse === true;
  field.gridOrder = setup.aiGrid;
  field.playerGrid = setup.grid;
  field.damageLevel = setup.damage;
  field.aggressionAdd = RACE_AGGRESSION_OFFSET[setup.aggression];
  // A qualifying grid stands for the restarts of the race it was driven for; without qualifying the setup's grid applies
  if (!setup.qualifying) field.qualifying = undefined;
  field.startRace(standing);
}
