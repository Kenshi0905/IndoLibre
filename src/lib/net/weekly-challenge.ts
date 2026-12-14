/**
 * The weekly challenge: one circuit and car for everyone, with the assists and realism fixed, a dry track at full
 * grip, one tyre per car and the lowest fuel load, from Monday 00:00 UTC to the next. It has its own online board (the lap also counts on the open one). The
 * scheduled race at half past every hour is on the week's circuit and car (race-rotation.ts; the race on the hour is the
 * hourly long race), except in a week whose circuit is for time trials only: its `race` says where.
 *
 * Everything here follows from the clock alone, so the game and the server (cloudflare/api) agree on the week
 * without asking each other. No three.js, no DOM: the Worker imports this file.
 */
import { text as t } from "@/lib/text";
import type { AssistPreset, TireCompound, VehicleModelId } from "@/types/f1";
import { lapPhysicsVersion, type LapConditions } from "@/lib/sim/lap-types";
import type { SimRealism } from "@/lib/sim/sim-realism";
import type { TimeOfDayId } from "@/lib/sim/weather";

export interface ChallengeRules {
  trackId: string;
  vehicle: VehicleModelId;
  /**
   * The car the week is shown and driven in, when its vehicle has more than one (an id of car-registry.ts, which the
   * Worker cannot import, so a string). A lap in any car of the vehicle counts: they drive the same.
   */
  car?: string;
  assists: AssistPreset;
  realism: SimRealism;
  /** The week's own scheduled race (half past every hour, race-rotation.ts): its circuit and car (the schedule sets its laps) */
  race: { trackId: string; vehicle: VehicleModelId; car?: string; laps: number };
}

export interface WeeklyChallenge extends ChallengeRules {
  /** ISO week, "2026-W46": the id of its board */
  id: string;
  startsMs: number;
  endsMs: number;
  /**
   * From week 2026-W50 on (`WEEKLY_FIXED_SETUP_FROM_MS`): everyone drives the car's own setup, aero package and tyre
   * pressures, starting on its own electronics (which the driver may change from the car), at the week's time of day
   * (`timeOfDay`, or the circuit's own), and only a lap that says it did (`LapConditions.fixedSetup`) goes on the
   * week's board
   */
  fixedSetup?: true;
  /** A fixed-setup week's time of day on a circuit without a time of its own (`weekTimeOfDayAt`); absent before */
  timeOfDay?: TimeOfDayId;
}

/**
 * The first week driven on the fixed setup: Monday 7 December 2026 00:00 UTC (2026-W50). The weeks before keep their
 * rules (the player's own setup), so a board already running is never changed under its drivers.
 */
export const WEEKLY_FIXED_SETUP_FROM_MS = Date.UTC(2026, 11, 7);

/**
 * The first week driven at midday (14:00), the game's default since December 2026: Monday 7 December 2026 00:00 UTC
 * (2026-W50), the first fixed-setup week, so no week's board ever holds laps from two times of day. A fixed-setup week
 * before it would be driven at golden hour, the default when the fixed setup was written. Only builds with the fixed
 * setup put a lap on a fixed-setup week's board (`LapConditions.fixedSetup`), so this date must ship with or before the
 * first of them: moved later, the weeks up to it are golden hour.
 */
export const WEEKLY_MIDDAY_FROM_MS = Date.UTC(2026, 11, 7);

/**
 * The time of day a fixed-setup week starting at `startsMs` is driven at on a circuit without a time of its own (a
 * night race keeps its own). Written out by date rather than read from the settings' default, so changing that never
 * moves a running week's sky
 */
export function weekTimeOfDayAt(startsMs: number): TimeOfDayId {
  return startsMs >= WEEKLY_MIDDAY_FROM_MS ? "midday" : "golden_hour";
}

/**
 * A permanent always-active time trial (e.g. the Middle Gear Lap Board: Suzuki Liana 1.6 at Dunsfold Aerodrome with
 * fixed baseline setup). Never expires and never awards rotating weekly Hall of Fame medals.
 */
export interface PermanentChallenge {
  /** Stable board id, e.g. "middle-gear" (never an ISO week id) */
  id: string;
  permanent: true;
  /** When true, locks chassis & tyre setup to factory baseline (with lowest fuel) */
  fixedSetup?: boolean;
  trackId: string;
  vehicle: VehicleModelId;
  car?: string;
  assists: AssistPreset;
  realism: SimRealism;
}

export type TimeTrialEvent = WeeklyChallenge | PermanentChallenge;

export const isPermanentChallenge = (c: TimeTrialEvent): c is PermanentChallenge =>
  "permanent" in c && c.permanent === true;

/** Permanent Top Gear tribute trial: Suzuki Liana 1.6 around Dunsfold Aerodrome, fixed setup */
export const MIDDLE_GEAR_CHALLENGE_ID = "middle-gear";
export const MIDDLE_GEAR_CHALLENGE: PermanentChallenge = {
  id: MIDDLE_GEAR_CHALLENGE_ID,
  permanent: true,
  fixedSetup: true,
  trackId: "dunsfold",
  vehicle: "liana",
  assists: "semi_pro",
  realism: "standard",
};

/** Every permanent time trial running alongside the rotating weekly challenge */
export const PERMANENT_CHALLENGES: readonly PermanentChallenge[] = [MIDDLE_GEAR_CHALLENGE];

export function permanentChallengeById(id: string): PermanentChallenge | null {
  return PERMANENT_CHALLENGES.find((c) => c.id === id) ?? null;
}

export function isPermanentChallengeId(id: string): boolean {
  return PERMANENT_CHALLENGES.some((c) => c.id === id);
}

/**
 * The circuits, with the 2026 prototype's ideal lap there (s, from the game's speed planner). Only the project's own
 * circuit and circuits used with their author's permission: none converted from a Sketchfab model
 * (`quality: "sketchfab"` in public/tracks/index.json), and no hill climb (a week's races need a lap). Daytona, Sebring,
 * Jeddah, Road America and Las Vegas: the LC26's plan lap there (`planLapS`, scripts/ai/check-lines.ts on the hosted
 * track files, 10 Dec 2026).
 */
const LAP_S = {
  rwanda_official_short: 91,
  rwanda_official: 105,
  spielberg: 69,
  spielberg_south: 45,
  chang: 76,
  okayama: 73,
  okayama_piper: 43,
  monaco: 76,
  le_mans_82: 198,
  istanbul_park: 95,
  vir: 85,
  oschersleben: 69,
  sachsenring: 64,
  grobnik: 64,
  norisring: 42,
  barbagallo: 43,
  watkins_glen: 85,
  watkins_glen_short: 55,
  daytona: 84,
  sebring: 93,
  jeddah: 97,
  road_america: 96,
  las_vegas: 104,
} as const;
type Circuit = keyof typeof LAP_S;
/** Dunsfold is for time trials only: that week's races are here, in the 2026 prototype */
const HOME: Circuit = "rwanda_official";
/**
 * The cars, with their lap time as a multiple of the prototype's. The Audi R8 Hypercar's, the JS P4's, the LC25's and the
 * Copa Montana's: the median of their laps over the LC26's plan lap on six circuits each (the plan's lap, or the own
 * driver's where the car races on it; check-lines.ts on the hosted track files, 10 Dec 2026)
 */
const PACE = {
  lc26: 1,
  lc25: 0.96,
  "lc-lmdh": 1.15,
  "audi-r8-hit": 1.17,
  "amg-gt3": 1.2,
  "mtr-496r": 1.22,
  "nissan-r33-jgtc": 1.3,
  "nissan-r32-jtcc": 1.4,
  "ligier-jsp4": 1.41,
  "copa-montana": 1.56,
  liana: 1.9,
} as const satisfies Partial<Record<VehicleModelId, number>>;
type Car = keyof typeof PACE;
/** A race lasts about this long (s); drivers are taken to lap a little off the ideal */
const RACE_TARGET_S = 600;
const DRIVER_PACE = 1.06;
const raceLaps = (lapS: number, pace: number): number => Math.max(3, Math.round(RACE_TARGET_S / (lapS * pace * DRIVER_PACE)));
/**
 * The ideal lap (s) of a week's race pair: the prototype's lap on the circuit times the car's pace. Null for a circuit or
 * car the weeks never race. The scheduled races (race-rotation.ts) set their own laps from it.
 */
export function challengeRaceLapS(trackId: string, vehicle: VehicleModelId): number | null {
  const lap = (LAP_S as Record<string, number>)[trackId];
  const pace = (PACE as Partial<Record<VehicleModelId, number>>)[vehicle];
  return lap === undefined || pace === undefined ? null : lap * pace;
}

/** Every fourth week is for no assists and the full simulation; the others have some assists so anyone can set a time */
const weekRules = (week: number): Pick<ChallengeRules, "assists" | "realism"> =>
  week % 4 === 3 ? { assists: "pro", realism: "full" } : { assists: "semi_pro", realism: "standard" };

/**
 * The weeks, in order, then round again from 2027-W01 (`REPEAT_FROM`): the first entry is the week of 9 November 2026,
 * the last the week of 27 December 2027. Written out by hand, a circuit with a car that belongs there, and where a real
 * race weekend at a circuit falls in one of these weeks, that week is on it in the nearest car. The dates hold for 2027:
 * write the next list before this one goes round again (Monday 3 January 2028).
 *
 * The weeks up to 18 January 2027 (2027-W03) stay as first written, so no running or announced board changes under its
 * drivers (scripts/verify/verify-weekly-challenge.ts holds them to a frozen copy). From 25 January 2027 (2027-W04) the
 * weeks follow the 2027 calendars as published by 10 December 2026: IMSA's (the Rolex 24 at Daytona, the 12 Hours of
 * Sebring, the Six Hours of the Glen, Road America and VIR), F1's (Monaco, Austria, Türkiye, Las Vegas), the WEC's
 * (Le Mans), DTM's (the Red Bull Ring, Oschersleben, the Norisring, the Sachsenring), SUPER GT's (Okayama), GT World
 * Challenge Asia's (Chang), Formula E's (Jeddah) and NASCAR's (the Glen's short course). Where two fall in one week, the
 * week takes one: F1's Saudi round (19-21 Mar) shares Sebring's week, so Jeddah's is Formula E's in April; Okayama's
 * Japan Cup and Wanneroo's Supercars (both 6-8 Aug) share Road America's.
 *
 * Dunsfold is not raced on, so in its week (the first, 2026-W46) the races are at RISE Motordrome's Grand Prix layout in
 * the prototype. From 2027 the weeks have no Dunsfold week: only the permanent Middle Gear trial is driven there.
 */
const WEEKS: readonly (readonly [circuit: Circuit | "dunsfold", vehicle: Car, car?: string])[] = [
  ["dunsfold", "liana"], // 9 Nov 2026
  ["le_mans_82", "lc-lmdh"], // 16 Nov
  ["spielberg", "amg-gt3"], // 23 Nov
  ["chang", "mtr-496r"], // 30 Nov
  ["monaco", "liana"], // 7 Dec
  ["rwanda_official", "amg-gt3", "bmw-m4-gt3"], // 14 Dec
  ["okayama", "nissan-r32-jtcc"], // 21 Dec
  ["grobnik", "lc26"], // 28 Dec
  ["oschersleben", "nissan-r33-jgtc"], // 4 Jan 2027
  ["rwanda_official_short", "lc26"], // 11 Jan
  ["vir", "lc-lmdh"], // 18 Jan
  ["daytona", "lc-lmdh"], // 25 Jan: the Rolex 24 at Daytona, 28-31 Jan
  ["okayama_piper", "liana"], // 1 Feb
  ["istanbul_park", "amg-gt3"], // 8 Feb
  ["barbagallo", "nissan-r32-jtcc"], // 15 Feb
  ["spielberg", "lc-lmdh"], // 22 Feb
  ["chang", "lc26"], // 1 Mar
  ["norisring", "nissan-r33-jgtc"], // 8 Mar
  ["sebring", "audi-r8-hit"], // 15 Mar: the 12 Hours of Sebring, 17-20 Mar
  ["rwanda_official", "mtr-496r"], // 22 Mar
  ["okayama", "nissan-r33-jgtc"], // 29 Mar: the GT season opens here on 3-4 Apr
  ["istanbul_park", "lc-lmdh"], // 5 Apr
  ["jeddah", "lc26"], // 12 Apr: Formula E's Jeddah round, 16-17 Apr
  ["spielberg", "amg-gt3"], // 19 Apr: GT3 race weekend, 23-25 Apr
  ["chang", "amg-gt3", "bmw-m4-gt3"], // 26 Apr: GT3 race weekend, 1-2 May
  ["oschersleben", "amg-gt3"], // 3 May: GT3 race weekend, 7-9 May
  ["sachsenring", "lc26"], // 10 May
  ["vir", "mtr-496r"], // 17 May
  ["barbagallo", "liana"], // 24 May
  ["monaco", "lc26"], // 31 May: the grand prix, 4-6 Jun
  ["le_mans_82", "lc-lmdh"], // 7 Jun: the 24 hours, 12-13 Jun
  ["sachsenring", "nissan-r32-jtcc"], // 14 Jun
  ["watkins_glen", "lc-lmdh"], // 21 Jun: the Six Hours of the Glen, 24-27 Jun
  ["norisring", "amg-gt3"], // 28 Jun: GT3 race weekend, 2-4 Jul
  ["spielberg", "lc26"], // 5 Jul: the grand prix, 9-11 Jul
  ["okayama_piper", "nissan-r32-jtcc"], // 12 Jul
  ["chang", "nissan-r33-jgtc"], // 19 Jul
  ["rwanda_official", "lc-lmdh"], // 26 Jul
  ["road_america", "ligier-jsp4"], // 2 Aug: the sports car endurance race, 5-8 Aug
  ["grobnik", "mtr-496r"], // 9 Aug
  ["vir", "amg-gt3"], // 16 Aug: GT race weekend, 20-22 Aug
  ["spielberg_south", "nissan-r32-jtcc"], // 23 Aug
  ["oschersleben", "mtr-496r"], // 30 Aug
  ["rwanda_official_short", "amg-gt3"], // 6 Sep
  ["watkins_glen_short", "copa-montana"], // 13 Sep: NASCAR's Cup race on the short course, 17-19 Sep, in the stock car
  ["sachsenring", "amg-gt3"], // 20 Sep: GT3 race weekend, 24-26 Sep
  ["istanbul_park", "lc26"], // 27 Sep: the grand prix, 1-3 Oct
  ["le_mans_82", "mtr-496r"], // 4 Oct
  ["jeddah", "lc25"], // 11 Oct
  ["okayama", "amg-gt3", "bmw-m4-gt3"], // 18 Oct
  ["sachsenring", "mtr-496r"], // 25 Oct
  ["daytona", "amg-gt3", "bmw-m4-gt3"], // 1 Nov
  ["spielberg_south", "liana"], // 8 Nov
  ["las_vegas", "lc25"], // 15 Nov: the grand prix, 18-20 Nov
  ["grobnik", "nissan-r33-jgtc"], // 22 Nov
  ["watkins_glen", "lc26"], // 29 Nov
  ["vir", "lc26"], // 6 Dec
  ["rwanda_official_short", "nissan-r32-jtcc"], // 13 Dec
  ["le_mans_82", "amg-gt3"], // 20 Dec
  ["barbagallo", "lc26"], // 27 Dec
];
export const CHALLENGE_ROTATION: readonly ChallengeRules[] = WEEKS.map(([trackId, vehicle, car], week) => {
  const body = car === undefined ? {} : { car };
  const [raceTrack, raceCar, raceBody]: readonly [Circuit, Car, { car?: string }] = trackId === "dunsfold" ? [HOME, "lc26", {}] : [trackId, vehicle, body];
  return { trackId, vehicle, ...body, ...weekRules(week), race: { trackId: raceTrack, vehicle: raceCar, ...raceBody, laps: raceLaps(LAP_S[raceTrack], PACE[raceCar]) } };
});

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
/** 1 January 1970 was a Thursday: the Monday of that week is three days before the epoch */
const FIRST_MONDAY_MS = -3 * DAY_MS;

/** Weeks since the Monday before the epoch */
const weekIndex = (nowMs: number): number => Math.floor((nowMs - FIRST_MONDAY_MS) / WEEK_MS);
/** The week the rotation's first entry ran: Monday 9 November 2026 */
const ROTATION_FIRST_WEEK = weekIndex(Date.UTC(2026, 10, 9));
/**
 * Once the list has run out it goes round again from its entry for 2027-W01 (Monday 4 January 2027): the 52 weeks from
 * there are a year, so their race weekends fall within a day or two of the real ones again, and the weeks of 2026
 * (Dunsfold's among them) never come back. A multiple of four weeks, so every fourth week stays the one without assists
 */
const REPEAT_FROM = 8;

/** The list's entry for week `index` (weeks since the Monday before the epoch) */
function entryAt(index: number): number {
  const n = CHALLENGE_ROTATION.length;
  const i = index - ROTATION_FIRST_WEEK;
  return i < n ? ((i % n) + n) % n : REPEAT_FROM + ((i - REPEAT_FROM) % (n - REPEAT_FROM));
}

/** ISO 8601 week of the week starting on `mondayMs`, "2026-W46" (a week belongs to the year of its Thursday) */
export function isoWeekId(mondayMs: number): string {
  const thursday = new Date(mondayMs + 3 * DAY_MS);
  const year = thursday.getUTCFullYear();
  const week = 1 + Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / WEEK_MS);
  return `${year}-W${String(week).padStart(2, "0")}`;
}

/** The challenge running at `nowMs` */
export function challengeAt(nowMs: number): WeeklyChallenge {
  const index = weekIndex(nowMs);
  const startsMs = FIRST_MONDAY_MS + index * WEEK_MS;
  const rules = CHALLENGE_ROTATION[entryAt(index)];
  const fixed = startsMs >= WEEKLY_FIXED_SETUP_FROM_MS ? { fixedSetup: true as const, timeOfDay: weekTimeOfDayAt(startsMs) } : {};
  return { ...rules, id: isoWeekId(startsMs), startsMs, endsMs: startsMs + WEEK_MS, ...fixed };
}

/** The challenge for an ISO week id (`YYYY-Www`), or null if malformed */
export function challengeById(id: string): WeeklyChallenge | null {
  const m = /^(\d{4})-W(\d{2})$/.exec(id);
  if (!m) return null;
  const year = Number(m[1]);
  const week = Number(m[2]);
  if (week < 1 || week > 53) return null;
  // ISO week 1 always contains January 4; step back to its Monday, then advance (week - 1) weeks
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4Dow = (jan4.getUTCDay() + 6) % 7;
  const week1MondayMs = jan4.getTime() - jan4Dow * 86_400_000;
  const c = challengeAt(week1MondayMs + (week - 1) * WEEK_MS);
  return c.id === id ? c : null;
}

/** Both active time trials right now: this week's rotating challenge, plus every permanent trial */
export function activeChallenges(nowMs: number): readonly TimeTrialEvent[] {
  return [challengeAt(nowMs), ...PERMANENT_CHALLENGES];
}

/** Any time trial by id: a permanent trial or a weekly ISO id */
export function timeTrialEventById(id: string): TimeTrialEvent | null {
  return permanentChallengeById(id) ?? challengeById(id);
}

/**
 * Every challenge that has run up to `nowMs`, this week's first: from the week of 9 November 2026, the first one, so
 * none is made up for a week before the challenge existed. At most `max` of them.
 */
export function challengesSoFar(nowMs: number, max = 104): WeeklyChallenge[] {
  const weeks: WeeklyChallenge[] = [];
  for (let index = weekIndex(nowMs); index >= ROTATION_FIRST_WEEK && weeks.length < max; index--) {
    weeks.push(challengeAt(FIRST_MONDAY_MS + index * WEEK_MS));
  }
  return weeks;
}

/** The words for a challenge's tyres, in the conditions line */
const CHALLENGE_TYRE_LABEL = {
  superSoft: "game.challenge.tyresSuperSoft",
  soft: "game.challenge.tyresSoft",
  street: "game.challenge.tyresStreet",
  vintageSlicks: "game.challenge.tyresVintageSlicks",
  slicks: "game.challenge.tyresSlicks",
} as const;

/**
 * The one tyre a car runs in the challenge: the softest dry compound it has. Every car's softest dry slot is its
 * "soft" (the Liana's street tyre fills every slot, so "soft" is that tyre), but the F1 2007's, whose data has a super
 * soft. Listed here, not read from the car
 * configs, because the Worker imports this file.
 */
const CHALLENGE_TYRES: Readonly<Record<VehicleModelId, { compound: TireCompound; tyres: keyof typeof CHALLENGE_TYRE_LABEL }>> = {
  lc26: { compound: "soft", tyres: "soft" },
  lc25: { compound: "soft", tyres: "soft" },
  "f12026-car": { compound: "soft", tyres: "soft" },
  "amg-gt3": { compound: "soft", tyres: "soft" },
  "lc-gt3": { compound: "soft", tyres: "soft" },
  // Its one dry compound fills the soft, medium and hard slots
  "bmw-m6-gt3": { compound: "soft", tyres: "slicks" },
  // Its one dry compound fills the soft, medium and hard slots
  "mx5-gt4": { compound: "soft", tyres: "slicks" },
  // Its soft slick, the softest of the three dry compounds it carries
  "aston-vantage-gte": { compound: "soft", tyres: "soft" },
  "porsche-911-rsr": { compound: "soft", tyres: "slicks" },
  // Its one dry compound fills the soft, medium and hard slots
  "ferrari-488-gte": { compound: "soft", tyres: "slicks" },
  "nissan-gtr-gt1": { compound: "soft", tyres: "slicks" },
  "mtr-496r": { compound: "soft", tyres: "soft" },
  // Its one dry compound fills the soft, medium and hard slots
  "zonda-c12r": { compound: "soft", tyres: "slicks" },
  // Its one dry compound fills the soft, medium and hard slots
  "ligier-jsp4": { compound: "soft", tyres: "slicks" },
  // Its Qualy compound fills the soft slot
  "audi-r8-hit": { compound: "soft", tyres: "soft" },
  // Its one dry compound fills the soft, medium and hard slots
  "oreca-07": { compound: "soft", tyres: "slicks" },
  // Its one dry compound fills the soft, medium and hard slots
  "vanwall-680": { compound: "soft", tyres: "slicks" },
  "lc-lmdh": { compound: "soft", tyres: "soft" },
  liana: { compound: "soft", tyres: "street" },
  "nissan-r33-jgtc": { compound: "soft", tyres: "soft" },
  "nissan-r32-jtcc": { compound: "soft", tyres: "soft" },
  // Its one dry compound fills the soft, medium and hard slots
  "bmw-m1-procar": { compound: "soft", tyres: "vintageSlicks" },
  "vw-scirocco-gtx": { compound: "soft", tyres: "street" },
  // Their one dry compound fills the soft, medium and hard slots
  "chaparral-2d": { compound: "soft", tyres: "slicks" },
  "chaparral-2d-67": { compound: "soft", tyres: "slicks" },
  // The slicks, the mod's default set (the Group 4 tyres are its hard)
  "porsche-934-rsr": { compound: "soft", tyres: "slicks" },
  // Its one dry compound fills the soft, medium and hard slots
  "copa-montana": { compound: "soft", tyres: "slicks" },
  // The data's own default, its softest: the super soft
  "f1-2007": { compound: "supersoft", tyres: "superSoft" },
  // Its one slick fills the soft, medium and hard slots
  cat04: { compound: "soft", tyres: "slicks" },
  // Its one slick fills every slot; a preview kart runs no challenge (`OFF_BOARD_VEHICLES`), this only completes the map
  ka100: { compound: "soft", tyres: "slicks" },
};

/** The compound every lap of a challenge in this car is driven on */
export function challengeCompound(vehicle: VehicleModelId): TireCompound {
  return CHALLENGE_TYRES[vehicle].compound;
}

/** The challenge's rules in a few words: "Dry track · Soft tyres · Low fuel" */
export function challengeConditionsLabel(vehicle: VehicleModelId): string {
  return t("game.challenge.conditions", { tyres: t(CHALLENGE_TYRE_LABEL[CHALLENGE_TYRES[vehicle].tyres]) });
}

/** Why a lap is not a lap of a challenge: the first rule it breaks */
export type ChallengeMiss =
  | "ended"
  | "circuit"
  | "car"
  | "conditions"
  | "physics"
  | "surface"
  | "compound"
  | "assists"
  | "realism"
  | "fixedSetup"
  /** An older server's catch-all answer */
  | "rules";

/**
 * The board's words for each miss (the Worker answers a lap's `eventError` with them, in English; the game shows its
 * own words for each, `challengeMissOf`). The fixed-setup one is only ever read by a game from before the fixed
 * setup: a game that knows it puts no other lap on the week's board.
 */
export const CHALLENGE_MISS_TEXT: Readonly<Record<ChallengeMiss, string>> = {
  ended: "That weekly challenge has ended",
  circuit: "This lap was driven on another circuit than the challenge's",
  car: "This lap was driven in another car than the challenge's",
  conditions: "This lap does not say what it was driven with",
  physics: "This lap is from another version of the physics or the circuit than the challenge's",
  surface: "This lap was not driven on a dry track",
  compound: "This lap was not driven on the challenge's tyre",
  assists: "This lap was not driven with the challenge's assists",
  realism: "This lap was not driven at the challenge's realism",
  fixedSetup: "This week's challenge is driven on the fixed setup: update the game to put laps on its board",
  rules: "This lap was not driven to this week's challenge rules",
};
/** What boards before the reasons answered (cloudflare/api as deployed until W50) */
const OLD_MISS_TEXTS: readonly string[] = ["This lap was not driven to this week's challenge rules", "This lap was not driven to this challenge's rules"];

/** The miss a board's `eventError` names; null for an answer it never gives */
export function challengeMissOf(eventError: string): ChallengeMiss | null {
  for (const [miss, text] of Object.entries(CHALLENGE_MISS_TEXT) as [ChallengeMiss, string][]) if (text === eventError) return miss;
  return OLD_MISS_TEXTS.includes(eventError) ? "rules" : null;
}

/** The challenge rules a lap is checked against: a weekly or a permanent trial */
type ChallengeCheck = Pick<ChallengeRules, "trackId" | "vehicle" | "assists" | "realism"> & { fixedSetup?: boolean; permanent?: true };

/** Null when a lap driven on this circuit and car under these conditions is a lap of the challenge, else the first rule it breaks */
export function challengeMiss(lap: { trackId: string; vehicle: string; conditions?: LapConditions }, c: ChallengeCheck): ChallengeMiss | null {
  if (lap.trackId !== c.trackId) return "circuit";
  if (lap.vehicle !== c.vehicle) return "car";
  const k = lap.conditions;
  if (k === undefined) return "conditions";
  if (k.physicsVersion !== lapPhysicsVersion(c.vehicle, c.trackId)) return "physics";
  if (k.surface !== "dry") return "surface";
  if (k.compound !== challengeCompound(c.vehicle)) return "compound";
  if (k.assists !== c.assists) return "assists";
  if (k.realism !== c.realism) return "realism";
  // A fixed-setup week takes only laps that ran it. The Middle Gear board's rules stay as they began: its fixed
  // chassis and tyre setup is the game's to put on, and its laps are not asked to say so
  if (c.fixedSetup === true && c.permanent !== true && k.fixedSetup !== true) return "fixedSetup";
  return null;
}

/** True when a lap driven on this circuit and car under these conditions is a lap of the challenge */
export function fitsChallenge(lap: { trackId: string; vehicle: string; conditions?: LapConditions }, c: ChallengeCheck): boolean {
  return challengeMiss(lap, c) === null;
}

/** Null when `lap` may go on the board of challenge `eventId` at `nowMs`, else why not (`CHALLENGE_MISS_TEXT`) */
export function challengeProblem(lap: { trackId: string; vehicle: string; conditions?: LapConditions }, eventId: string, nowMs: number): string | null {
  const permanent = permanentChallengeById(eventId);
  const now = permanent ?? challengeAt(nowMs);
  if (!permanent && eventId !== now.id) return CHALLENGE_MISS_TEXT.ended;
  const miss = challengeMiss(lap, now);
  return miss === null ? null : CHALLENGE_MISS_TEXT[miss];
}

/** "3 d 4 h", "5 h 12 min", "8 min": time left until `endsMs` */
export function timeLeftLabel(endsMs: number, nowMs: number): string {
  const minutes = Math.max(0, Math.floor((endsMs - nowMs) / 60_000));
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  const m = minutes % 60;
  if (d > 0) return t("game.challenge.timeLeftDays", { days: d, hours: h });
  if (h > 0) return t("game.challenge.timeLeftHours", { hours: h, minutes: m });
  return t("game.challenge.timeLeftMinutes", { minutes: m });
}
