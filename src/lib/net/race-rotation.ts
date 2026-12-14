/**
 * Which circuit and car each scheduled race is on. The server decides (cloudflare/api/race.ts and the Worker's
 * /api/races/waiting) and tells the game: the game never works a race's pair out from its own clock, so an old build,
 * the App Store app or a clock a minute off still shows and loads the race the server will run. Only the Worker and
 * the checks import this file (scripts/verify/verify-race-schedule.ts holds every other file to that).
 *
 * Every hour's first race (at :00) is the hourly long race (#413): a timed race of 30 to 45 minutes on a pair of
 * LONG_RACE_PAIRS, its pair and its time worked out from its slot alone (`longRaceOf`). The race at half past (:30) is
 * the weekly challenge's race pair (weekly-challenge.ts `race`), unless its car has no passed AI plan check on its
 * circuit (WEEKLY_PAIRS_WITHOUT_PLAN): then that week it is dealt from the list like the others. The other races take
 * the pairs of RACE_PAIRS in a shuffled order, a new order every challenge week (Monday 00:00 UTC; every UTC day before
 * RACE_PAIRS_FROM_MS, `raceListAt`), with no circuit (venue) and no car twice in a row, around the long and weekly races
 * too. A week's order depends on that week alone (its first race is a long one), so the server works out any race
 * without looking back further.
 *
 * No three.js, no DOM: the Worker imports this file.
 */
import { DEFAULT_RACE_SLOT_S, raceSlot } from "./race-schedule";
import { timedRaceLapEstimate } from "../sim/race-length";
import { challengeAt, challengeRaceLapS, WEEKLY_FIXED_SETUP_FROM_MS } from "./weekly-challenge";
import type { VehicleModelId } from "@/types/f1";

/** A circuit and car the races may be on, with the car's ideal lap there (s) */
export interface RacePair {
  trackId: string;
  vehicle: VehicleModelId;
  /** The car shown and driven, when its vehicle has more than one (an id of car-registry.ts) */
  car?: string;
  /**
   * The car's ideal lap here: its AI plan's lap from the circuit's plan check (track_data.json `aiPlans`), or with
   * `ownDriver` its own driver's lap
   */
  lapS: number;
  /**
   * The AI drives this car here on its own driver: the car has no passed plan check on the circuit (withdrawn after the
   * race-length audit of 26 Nov 2026, or never made), and its own driver's flying lap there was clean, with no barrier
   * hit (scripts/ai/check-lines.ts --own on the hosted track files, 7 Dec 2026; the MX-5 GT4's, Copa Montana's, JS P4's and
   * CAT04's 8 Dec, the Audi R8 Hypercar's 9 Dec)
   */
  ownDriver?: true;
}

/** One scheduled race: its slot, its pair and its distance */
export interface ScheduledRace {
  /** Slots since the epoch: the race's number */
  index: number;
  /** When its lights start (epoch ms) */
  startsMs: number;
  trackId: string;
  vehicle: VehicleModelId;
  car?: string;
  laps: number;
  /** The car's ideal lap there (s): what the laps were worked out from */
  lapS: number;
  /** The weekly challenge's race (the race at half past the hour, in a week whose pair has a passed plan check) */
  weekly: boolean;
  /** The id of the challenge week the race is in ("2026-W49"): its assists and realism are the race's */
  week: string;
  /**
   * The hourly long race's time (min, race-length.ts): a timed race, `laps` an estimate of it for a build from before
   * timed races (the race server takes no such build into it). Absent: a race over `laps`
   */
  raceMinutes?: number;
  /**
   * Every car races the car's own setup (`fixedSetupSlot`): its chassis setup, tyre pressures and aero package, put on
   * before the grid, each driver's garage setup back after the race. Absent: each car on its driver's setup (and in a
   * pair stored before the rule)
   */
  fixedSetup?: true;
}

/**
 * A race lasts about this long at a good pace (s), so a slower driver still finishes well before the next race's
 * entries close. A good pace is the ideal lap times DRIVER_PACE
 */
export const RACE_TARGET_S = 8 * 60;
export const DRIVER_PACE = 1.06;
/** A slow driver's pace (times the ideal lap), whom the time a race takes is planned around */
export const SLOW_PACE = 1.3;
/** No race is shorter than this many laps */
export const MIN_RACE_LAPS = 2;

/** The laps a race on a car's ideal lap of `lapS` is run over */
export const raceLapsFor = (lapS: number): number => Math.max(MIN_RACE_LAPS, Math.round(RACE_TARGET_S / (lapS * DRIVER_PACE)));

/** A race's grid seats at least this many cars (`raceSeatsOn`, grid-slots.ts); a fuller race opens another split */
export const RACE_MIN_SEATS = 12;

/**
 * The pairs, chosen by hand so every circuit that races and every car is on the list (14 Dec 2026: 38 circuits, 27 cars,
 * 80 pairs), at most three pairs a circuit, favouring modern racecars (GT3, GTE, GT1, GT4, Hypercar, Prototypes, F1 and
 * Stock Car) over historical, older touring and road cars (each still represented). From RACE_PAIRS_FROM_MS a week deals
 * 336 races from it (48 a day between the long and the weekly races) in week-long decks, so every pair runs three times
 * a week or more: checked for every week of the challenge's rotation. The day-long decks before it held 66 at most (a
 * 67th left a pair two runs short in a week, and the shuffle being a fresh one each day, seven weeks of 2027 left one at
 * two runs even so; these 80 on day-long decks would leave 40). Only pairs where:
 * - the race fits: at least three laps at a good pace in RACE_TARGET_S (no Le Mans, no slow car on VIR's Grand Course);
 * - the AI races the car there cleanly, for the race against the AI a lone entrant gets: on its plan where the car has a
 *   passed plan check (track_data.json `aiPlans`, or `aiPlansByLine.gt3` for the cars that track plans their own way, as
 *   `planCheckFor` reads them), else on its own driver (`ownDriver`), whose flying lap there hit no barrier;
 * - the grid seats RACE_MIN_SEATS or more before it runs into a corner (`raceSeatsOn`: Chang and VIR Patriot backwards
 *   seat 12, SPEEDVEGAS 15). Left out: the hill climbs, the kart track, Okayama's drift layout, Dunsfold, VIR Patriot,
 *   the Red Bull Ring's inner loop and Le Mans.
 * Lap times: the plan check's AI lap (hosted track files, 25 Nov 2026; Barbagallo's Liana on its new line, 1 Dec; the
 * Chaparral 2D's at Riverside's NASCAR course, 9 Dec; the LC25's at Jeddah, 10 Dec), or the own driver's
 * (scripts/ai/check-lines.ts --own on the hosted track files, 7 Dec 2026; the MX-5 GT4's, Copa Montana's, JS P4's and
 * CAT04's, 8 Dec; the Audi R8 Hypercar's at Sebring, 9 Dec; the LMDh's and the AMG's at Daytona and the Copa Montana's at
 * the Glen's short course, for NASCAR's week there, 10 Dec; the six GTE, GT1, LMP2 and Hypercar cars', the F1 2007's at
 * Las Vegas and the Copa Montana's on Daytona's oval, 10 Dec; the modern-racecar rebalance pairs, 11 Dec, all 0 barrier
 * hits and 0 off-track frames, for the list from RACE_PAIRS_FROM_MS).
 */
export const RACE_PAIRS: readonly RacePair[] = [
  // GT3: AMG, BMW M4 and BMW M6
  { trackId: "spielberg", vehicle: "amg-gt3", lapS: 89.4 },
  { trackId: "daytona", vehicle: "amg-gt3", car: "bmw-m4-gt3", lapS: 105.4, ownDriver: true },
  { trackId: "oschersleben", vehicle: "amg-gt3", lapS: 86.9 },
  { trackId: "bridgehampton", vehicle: "amg-gt3", car: "bmw-m4-gt3", lapS: 82.6 },
  { trackId: "vir", vehicle: "amg-gt3", lapS: 104.6 },
  { trackId: "okayama", vehicle: "amg-gt3", car: "bmw-m4-gt3", lapS: 89.4 },
  { trackId: "chang", vehicle: "amg-gt3", car: "bmw-m4-gt3", lapS: 95.8 },
  { trackId: "vir_grand_east", vehicle: "amg-gt3", lapS: 152.1 },
  { trackId: "sachsenring", vehicle: "amg-gt3", lapS: 79.8 },
  { trackId: "riverside", vehicle: "amg-gt3", car: "bmw-m4-gt3", lapS: 96.5 },
  { trackId: "rwanda_official_short", vehicle: "amg-gt3", car: "bmw-m4-gt3", lapS: 110.4 },
  { trackId: "norisring", vehicle: "amg-gt3", lapS: 52.0 },
  { trackId: "sachsenring", vehicle: "bmw-m6-gt3", lapS: 86.3, ownDriver: true },
  { trackId: "vir_grand_west", vehicle: "bmw-m6-gt3", lapS: 161.3, ownDriver: true },
  { trackId: "spielberg", vehicle: "bmw-m6-gt3", lapS: 92.9, ownDriver: true },
  { trackId: "bridgehampton", vehicle: "bmw-m6-gt3", lapS: 87.5, ownDriver: true },
  // GT4: Mazda MX-5 GT4
  { trackId: "chang", vehicle: "mx5-gt4", lapS: 111.9, ownDriver: true },
  { trackId: "okayama_piper", vehicle: "mx5-gt4", lapS: 57.5, ownDriver: true },
  { trackId: "watkins_glen_short", vehicle: "mx5-gt4", lapS: 82.9, ownDriver: true },
  // GTE and GT1: 911 RSR, 488 GTE, Vantage GTE and GT-R GT1
  { trackId: "watkins_glen", vehicle: "porsche-911-rsr", lapS: 117.4, ownDriver: true },
  { trackId: "road_america", vehicle: "porsche-911-rsr", lapS: 133.4, ownDriver: true },
  { trackId: "sebring", vehicle: "porsche-911-rsr", lapS: 123.6, ownDriver: true },
  { trackId: "istanbul_park", vehicle: "ferrari-488-gte", lapS: 119.0, ownDriver: true },
  { trackId: "grobnik", vehicle: "ferrari-488-gte", lapS: 87.6, ownDriver: true },
  { trackId: "okayama", vehicle: "ferrari-488-gte", lapS: 90.1, ownDriver: true },
  { trackId: "oschersleben", vehicle: "aston-vantage-gte", lapS: 92.4, ownDriver: true },
  { trackId: "willow_springs", vehicle: "aston-vantage-gte", lapS: 79.8, ownDriver: true },
  { trackId: "bridgehampton", vehicle: "aston-vantage-gte", lapS: 85.5, ownDriver: true },
  { trackId: "sachsenring", vehicle: "nissan-gtr-gt1", lapS: 91.9, ownDriver: true },
  { trackId: "barbagallo", vehicle: "nissan-gtr-gt1", lapS: 59.5, ownDriver: true },
  { trackId: "willow_springs", vehicle: "nissan-gtr-gt1", lapS: 78.1, ownDriver: true },
  { trackId: "riverside", vehicle: "nissan-gtr-gt1", lapS: 100.6, ownDriver: true },
  // Hypercars (LMDh, R8 Hypercar, Vanwall) and prototypes (MTR 496R, JS P4, Oreca 07)
  { trackId: "istanbul_park", vehicle: "lc-lmdh", lapS: 106.2, ownDriver: true },
  { trackId: "road_america_moto", vehicle: "lc-lmdh", lapS: 120.3, ownDriver: true },
  { trackId: "daytona", vehicle: "lc-lmdh", lapS: 94.4, ownDriver: true },
  { trackId: "sebring", vehicle: "audi-r8-hit", lapS: 111.4, ownDriver: true },
  { trackId: "road_america", vehicle: "audi-r8-hit", lapS: 109.2, ownDriver: true },
  { trackId: "valencia", vehicle: "mtr-496r", lapS: 122.4, ownDriver: true },
  { trackId: "vir_patriot_reverse", vehicle: "mtr-496r", lapS: 40.1 },
  { trackId: "jeddah", vehicle: "mtr-496r", lapS: 119.6, ownDriver: true },
  { trackId: "road_america", vehicle: "ligier-jsp4", lapS: 135.8, ownDriver: true },
  { trackId: "barbagallo", vehicle: "ligier-jsp4", lapS: 57.3, ownDriver: true },
  { trackId: "daytona", vehicle: "oreca-07", lapS: 98.1, ownDriver: true },
  { trackId: "spielberg", vehicle: "oreca-07", lapS: 85.2, ownDriver: true },
  { trackId: "watkins_glen", vehicle: "oreca-07", lapS: 100.8, ownDriver: true },
  { trackId: "sebring", vehicle: "vanwall-680", lapS: 114.6, ownDriver: true },
  { trackId: "rwanda_official", vehicle: "vanwall-680", lapS: 127.3, ownDriver: true },
  // Single-seaters: the 2026 prototype, the 2025 car and the 2007 grid
  { trackId: "grobnik", vehicle: "lc26", lapS: 64.9 },
  { trackId: "riverside", vehicle: "lc26", lapS: 77.7 },
  { trackId: "rwanda_official_short", vehicle: "lc26", lapS: 93.3 },
  { trackId: "willow_springs", vehicle: "lc26", lapS: 57.5 },
  { trackId: "monaco", vehicle: "lc26", lapS: 78.4 },
  { trackId: "qiddiya", vehicle: "lc26", lapS: 145.4, ownDriver: true },
  { trackId: "rwanda_official", vehicle: "lc26", lapS: 107.9 },
  { trackId: "las_vegas", vehicle: "lc25", lapS: 98.2, ownDriver: true },
  { trackId: "valencia", vehicle: "lc25", lapS: 98.1, ownDriver: true },
  { trackId: "oschersleben", vehicle: "lc25", lapS: 66.3, ownDriver: true },
  { trackId: "jeddah", vehicle: "lc25", lapS: 94.2 },
  { trackId: "jeddah", vehicle: "f1-2007", lapS: 106.1, ownDriver: true },
  { trackId: "monaco", vehicle: "f1-2007", lapS: 83.1, ownDriver: true },
  { trackId: "istanbul_park", vehicle: "f1-2007", lapS: 100.4, ownDriver: true },
  { trackId: "las_vegas", vehicle: "f1-2007", lapS: 108.5, ownDriver: true },
  { trackId: "chang", vehicle: "f1-2007", lapS: 82.4, ownDriver: true },
  // The Formula Student CAT04 on a short, tight layout, as its author recommends
  { trackId: "sachsenring_short", vehicle: "cat04", lapS: 52.5, ownDriver: true },
  // Track hypercar (Zonda C12R) and Stock Car (Copa Montana)
  { trackId: "speedvegas", vehicle: "zonda-c12r", lapS: 46.9, ownDriver: true },
  { trackId: "las_vegas", vehicle: "zonda-c12r", lapS: 121.0, ownDriver: true },
  { trackId: "monaco", vehicle: "zonda-c12r", lapS: 91.9, ownDriver: true },
  { trackId: "watkins_glen_short", vehicle: "copa-montana", lapS: 88.4, ownDriver: true },
  { trackId: "barbagallo", vehicle: "copa-montana", lapS: 63.9, ownDriver: true },
  { trackId: "daytona_oval", vehicle: "copa-montana", lapS: 61.7, ownDriver: true },
  // Road and cup cars (kept at one slot each so every car stays in rotation)
  { trackId: "riverside_short", vehicle: "vw-scirocco-gtx", lapS: 103.9 },
  { trackId: "vir_south", vehicle: "liana", lapS: 97.7, ownDriver: true },
  // Historical and older touring / GT racers (kept to one or two slots each)
  { trackId: "okayama", vehicle: "nissan-r33-jgtc", lapS: 95.7 },
  { trackId: "grobnik", vehicle: "nissan-r33-jgtc", lapS: 89.9, ownDriver: true },
  { trackId: "vir_north", vehicle: "nissan-r32-jtcc", lapS: 96.1, ownDriver: true },
  { trackId: "okayama_piper", vehicle: "nissan-r32-jtcc", lapS: 59.6 },
  { trackId: "norisring", vehicle: "bmw-m1-procar", lapS: 58.6, ownDriver: true },
  { trackId: "watkins_glen", vehicle: "porsche-934-rsr", lapS: 139.1, ownDriver: true },
  { trackId: "riverside_nascar", vehicle: "chaparral-2d", lapS: 91.7 },
  { trackId: "spielberg_south", vehicle: "chaparral-2d-67", lapS: 60.6, ownDriver: true },
];

/**
 * The venue a circuit is at: layouts of one venue (Okayama and its Piper course, the Glen's two) count as one circuit
 * for "not twice in a row". Every id's first word is its venue's, and no two venues share one (checked)
 */
export const venueOf = (trackId: string): string => trackId.split("_")[0];

/** True when two pairs may not follow each other: the same venue or the same car (vehicle) */
export const pairsClash = (a: Pick<RacePair, "trackId" | "vehicle">, b: Pick<RacePair, "trackId" | "vehicle">): boolean =>
  venueOf(a.trackId) === venueOf(b.trackId) || a.vehicle === b.vehicle;

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/**
 * The weeks' race pairs (`trackId|vehicle`, weekly-challenge.ts `race`) whose car has no passed AI plan check on the
 * circuit, as `planCheckFor` reads the hosted track files (1 Dec 2026; the LMDh's checks at Le Mans 82, the Red Bull
 * Ring and Watkins Glen passed 9 Dec), and is not on the list on its own driver there
 * (an `ownDriver` pair, whose own driver was seen to drive it cleanly): a lone entrant's race against the AI would be
 * against cars nobody has seen drive there. In those weeks the race at half past
 * is dealt from RACE_PAIRS like the others, and is not the weekly race. verify-race-schedule.ts checks this list against
 * the track files (LC_TRACK_FILES); a pair whose check passes later comes off it.
 */
export const WEEKLY_PAIRS_WITHOUT_PLAN: ReadonlySet<string> = new Set([
  "barbagallo|nissan-r32-jtcc",
  "chang|mtr-496r",
  "chang|nissan-r33-jgtc",
  "grobnik|mtr-496r",
  "le_mans_82|mtr-496r",
  "monaco|liana",
  "norisring|nissan-r33-jgtc",
  "oschersleben|mtr-496r",
  "oschersleben|nissan-r33-jgtc",
  "rwanda_official|lc-lmdh",
  "rwanda_official|mtr-496r",
  "sachsenring|mtr-496r",
  "sachsenring|nissan-r32-jtcc",
  "spielberg_south|liana",
  "spielberg_south|nissan-r32-jtcc",
  "vir|lc-lmdh",
  "vir|mtr-496r",
]);

/** The key of a pair in WEEKLY_PAIRS_WITHOUT_PLAN */
export const planKeyOf = (p: Pick<RacePair, "trackId" | "vehicle">): string => `${p.trackId}|${p.vehicle}`;

/**
 * The Monday the races go to RACE_PAIRS as it stands, dealt in week-long decks: 14 December 2026 00:00 UTC (2026-W51).
 * The races before it are dealt as they were, from RACE_PAIRS_BEFORE_2026_W51 in day-long decks, because a change to
 * the list (a pair in or out, even its order) reshuffles every race the list deals: the races players already see on
 * the Races card, and any they planned for, would change under them mid-day. verify-race-schedule.ts holds the races
 * before it to a frozen copy. A deploy after this Monday starts the week's new deal at the deploy instead: move it to
 * the Monday after the deploy then
 */
export const RACE_PAIRS_FROM_MS = Date.UTC(2026, 11, 14);
/**
 * The list the races were dealt from before RACE_PAIRS_FROM_MS, a day-long deck at a time (66 pairs, frozen so the
 * races before Monday 14 Dec 2026 stay identical to what players already see on the Races card)
 */
export const RACE_PAIRS_BEFORE_2026_W51: readonly RacePair[] = [
  { trackId: "spielberg", vehicle: "amg-gt3", lapS: 89.4 },
  { trackId: "daytona", vehicle: "amg-gt3", car: "bmw-m4-gt3", lapS: 105.4, ownDriver: true },
  { trackId: "oschersleben", vehicle: "amg-gt3", lapS: 86.9 },
  { trackId: "bridgehampton", vehicle: "amg-gt3", car: "bmw-m4-gt3", lapS: 82.6 },
  { trackId: "vir", vehicle: "amg-gt3", lapS: 104.6 },
  { trackId: "okayama", vehicle: "amg-gt3", car: "bmw-m4-gt3", lapS: 89.4 },
  { trackId: "chang", vehicle: "amg-gt3", car: "bmw-m4-gt3", lapS: 95.8 },
  { trackId: "vir_grand_east", vehicle: "amg-gt3", lapS: 152.1 },
  { trackId: "sachsenring", vehicle: "bmw-m6-gt3", lapS: 86.3, ownDriver: true },
  { trackId: "vir_grand_west", vehicle: "bmw-m6-gt3", lapS: 161.3, ownDriver: true },
  { trackId: "chang", vehicle: "mx5-gt4", lapS: 111.9, ownDriver: true },
  { trackId: "istanbul_park", vehicle: "lc-lmdh", lapS: 106.2, ownDriver: true },
  { trackId: "road_america_moto", vehicle: "lc-lmdh", lapS: 120.3, ownDriver: true },
  { trackId: "daytona", vehicle: "lc-lmdh", lapS: 94.4, ownDriver: true },
  { trackId: "sebring", vehicle: "audi-r8-hit", lapS: 111.4, ownDriver: true },
  { trackId: "valencia", vehicle: "mtr-496r", lapS: 122.4, ownDriver: true },
  { trackId: "vir_patriot_reverse", vehicle: "mtr-496r", lapS: 40.1 },
  { trackId: "jeddah", vehicle: "mtr-496r", lapS: 119.6, ownDriver: true },
  { trackId: "road_america", vehicle: "ligier-jsp4", lapS: 135.8, ownDriver: true },
  { trackId: "grobnik", vehicle: "lc26", lapS: 64.9 },
  { trackId: "riverside", vehicle: "lc26", lapS: 77.7 },
  { trackId: "rwanda_official_short", vehicle: "lc26", lapS: 93.3 },
  { trackId: "willow_springs", vehicle: "lc26", lapS: 57.5 },
  { trackId: "monaco", vehicle: "lc26", lapS: 78.4 },
  { trackId: "qiddiya", vehicle: "lc26", lapS: 145.4, ownDriver: true },
  { trackId: "rwanda_official", vehicle: "lc26", lapS: 107.9 },
  { trackId: "las_vegas", vehicle: "lc25", lapS: 98.2, ownDriver: true },
  { trackId: "valencia", vehicle: "lc25", lapS: 98.1, ownDriver: true },
  { trackId: "oschersleben", vehicle: "lc25", lapS: 66.3, ownDriver: true },
  { trackId: "jeddah", vehicle: "f1-2007", lapS: 106.1, ownDriver: true },
  { trackId: "monaco", vehicle: "f1-2007", lapS: 83.1, ownDriver: true },
  { trackId: "istanbul_park", vehicle: "f1-2007", lapS: 100.4, ownDriver: true },
  { trackId: "sachsenring_short", vehicle: "cat04", lapS: 52.5, ownDriver: true },
  { trackId: "norisring", vehicle: "vw-scirocco-gtx", lapS: 70.6 },
  { trackId: "spielberg_south", vehicle: "vw-scirocco-gtx", lapS: 66.7 },
  { trackId: "riverside_short", vehicle: "vw-scirocco-gtx", lapS: 103.9 },
  { trackId: "sachsenring_short", vehicle: "vw-scirocco-gtx", lapS: 48.3, ownDriver: true },
  { trackId: "barbagallo", vehicle: "liana", lapS: 82.3 },
  { trackId: "okayama_piper", vehicle: "liana", lapS: 75.9 },
  { trackId: "speedvegas", vehicle: "liana", lapS: 73.5, ownDriver: true },
  { trackId: "vir_south", vehicle: "liana", lapS: 97.7, ownDriver: true },
  { trackId: "speedvegas", vehicle: "zonda-c12r", lapS: 46.9, ownDriver: true },
  { trackId: "las_vegas", vehicle: "zonda-c12r", lapS: 121.0, ownDriver: true },
  { trackId: "monaco", vehicle: "zonda-c12r", lapS: 91.9, ownDriver: true },
  { trackId: "watkins_glen_short", vehicle: "copa-montana", lapS: 88.4, ownDriver: true },
  { trackId: "barbagallo", vehicle: "copa-montana", lapS: 63.9, ownDriver: true },
  { trackId: "okayama", vehicle: "nissan-r33-jgtc", lapS: 95.7 },
  { trackId: "riverside", vehicle: "nissan-r33-jgtc", lapS: 100.8, ownDriver: true },
  { trackId: "willow_springs", vehicle: "nissan-r33-jgtc", lapS: 78.2, ownDriver: true },
  { trackId: "grobnik", vehicle: "nissan-r33-jgtc", lapS: 89.9, ownDriver: true },
  { trackId: "vir_north", vehicle: "nissan-r32-jtcc", lapS: 96.1, ownDriver: true },
  { trackId: "watkins_glen_short", vehicle: "nissan-r32-jtcc", lapS: 85.3, ownDriver: true },
  { trackId: "okayama_piper", vehicle: "nissan-r32-jtcc", lapS: 59.6 },
  { trackId: "rwanda_official_short", vehicle: "nissan-r32-jtcc", lapS: 126.6 },
  { trackId: "vir_south", vehicle: "bmw-m1-procar", lapS: 72.4, ownDriver: true },
  { trackId: "okayama", vehicle: "bmw-m1-procar", lapS: 104.1 },
  { trackId: "norisring", vehicle: "bmw-m1-procar", lapS: 58.6, ownDriver: true },
  { trackId: "spielberg", vehicle: "porsche-934-rsr", lapS: 108.4, ownDriver: true },
  { trackId: "watkins_glen", vehicle: "porsche-934-rsr", lapS: 139.1, ownDriver: true },
  { trackId: "sebring", vehicle: "porsche-934-rsr", lapS: 156.7, ownDriver: true },
  { trackId: "riverside_nascar", vehicle: "chaparral-2d", lapS: 91.7 },
  { trackId: "bridgehampton", vehicle: "chaparral-2d", lapS: 109.6, ownDriver: true },
  { trackId: "sachsenring", vehicle: "chaparral-2d", lapS: 105.4, ownDriver: true },
  { trackId: "road_america", vehicle: "chaparral-2d-67", lapS: 153.8, ownDriver: true },
  { trackId: "watkins_glen_short", vehicle: "chaparral-2d-67", lapS: 89.4, ownDriver: true },
  { trackId: "spielberg_south", vehicle: "chaparral-2d-67", lapS: 60.6, ownDriver: true },
];

/** A list of the races' pairs and how long its decks deal: a UTC day, or a challenge week (Monday to Monday) */
export interface RaceList {
  readonly pairs: readonly RacePair[];
  readonly deal: "day" | "week";
}
const LIST_BEFORE_2026_W51: RaceList = { pairs: RACE_PAIRS_BEFORE_2026_W51, deal: "day" };
const LIST_FROM_2026_W51: RaceList = { pairs: RACE_PAIRS, deal: "week" };

/** The list the race starting at `startsMs` is dealt from, and its deal (RACE_PAIRS_FROM_MS) */
export function raceListAt(startsMs: number): RaceList {
  return startsMs >= RACE_PAIRS_FROM_MS ? LIST_FROM_2026_W51 : LIST_BEFORE_2026_W51;
}

/** The long races' times (min): one per hour, drawn from its slot (`longRaceOf`) */
export const LONG_RACE_MINUTES = [30, 35, 40, 45] as const;

/** The laps a long race of `minutes` takes at a good pace (DRIVER_PACE on its ideal lap of `lapS`): its estimate */
export const longRaceLapsFor = (minutes: number, lapS: number): number => timedRaceLapEstimate(minutes, lapS * DRIVER_PACE);

/**
 * The pairs the hourly long race (#413) is run on from RACE_PAIRS_FROM_MS, a pair of RACE_PAIRS each (the same AI
 * checks): GT3s, the LMDh (a Hypercar), the MTR (a prototype), single-seaters, and one JGTC pair (Okayama), on real
 * circuits with a pit lane (no hill climb, no kart track, no drift layout). The long race has free pit stops, as a
 * private room's race has, and none required (drive-session.ts; the 15-minute races have none): each driver starts on
 * the tyre they pick (it runs on their own setups) and stops for fresh ones when they like. A lone entrant races the
 * AI instead, an AI race with the same free stops (session-race-setup.ts `weeklyRaceTerms`). Each pair here was run as
 * that race: 45 minutes, five AI cars on the default tyres, free stops (scripts/ai/lib/stand-in-race.ts): every car
 * finished, on the lap after the time, and none out or a lap down. Each was also run 45 minutes with no stop on the
 * car's hardest dry tyre, which says whether a driver can save the stop. The nine from before the stops (8 Dec 2026):
 * the most worn tyre of the field at most 0.76 of the way to its grip cliff at 45 minutes, no car out or a lap down.
 * Daytona in the LMDh and Riverside in the LC26 (10 Dec 2026): hardest tyre 0.80 and 0.89 of the way to its cliff; with
 * free stops every AI car stopped once, on two seeds each. Riverside and Grobnik in the R33 stay in the frozen pre-W51
 * pool (`LONG_RACE_PAIRS_BEFORE_2026_W51`) and drop off from RACE_PAIRS_FROM_MS so the hourly long race favours modern
 * GT3, Hypercar, prototype and single-seater cars (10 of 11 pairs) over older cars. A softer tyre may not last (the
 * LC26's and the LMDh's softs reach the cliff past half distance), so the Races card says a harder one can save the
 * stop. Left out: VIR North in the R32 (with free stops a car stayed out on its softs and fell a lap down; with none
 * the hardest tyre is past its cliff), Daytona in the AMG (with free stops four of five AI cars ran their tyres past
 * the cliff and retired; it raced clean only with a stop required), the Porsche 934 (a classic, not a long-race car;
 * with free stops it races clean on its softs at Spielberg, the Glen and Sebring, but on its hardest tyre the AI spun
 * 36 to 129 times in 45 minutes), and AI races with cars out or laps down, or off the road all race (Monaco,
 * Oschersleben, Istanbul in the F1 2007, Sebring and Road America in the LMDh, VIR and Watkins Glen in the AMG; Okayama
 * and Spielberg in the AMG once the AI pits)
 */
export const LONG_RACE_PAIRS: readonly RacePair[] = [
  { trackId: "chang", vehicle: "amg-gt3", car: "bmw-m4-gt3", lapS: 95.8 },
  { trackId: "daytona", vehicle: "lc-lmdh", lapS: 94.4, ownDriver: true },
  { trackId: "vir_grand_east", vehicle: "amg-gt3", lapS: 152.1 },
  { trackId: "sachsenring", vehicle: "bmw-m6-gt3", lapS: 86.3, ownDriver: true },
  { trackId: "vir_grand_west", vehicle: "bmw-m6-gt3", lapS: 161.3, ownDriver: true },
  { trackId: "istanbul_park", vehicle: "lc-lmdh", lapS: 106.2, ownDriver: true },
  { trackId: "valencia", vehicle: "mtr-496r", lapS: 122.4, ownDriver: true },
  { trackId: "okayama", vehicle: "nissan-r33-jgtc", lapS: 95.7 },
  { trackId: "rwanda_official", vehicle: "lc26", lapS: 107.9 },
  { trackId: "valencia", vehicle: "lc25", lapS: 98.1, ownDriver: true },
  { trackId: "riverside", vehicle: "lc26", lapS: 77.7 },
];

/** The long-race pool used before RACE_PAIRS_FROM_MS (frozen so pre-W51 races stay unchanged) */
export const LONG_RACE_PAIRS_BEFORE_2026_W51: readonly RacePair[] = [
  ...LONG_RACE_PAIRS,
  { trackId: "riverside", vehicle: "nissan-r33-jgtc", lapS: 100.8, ownDriver: true },
  { trackId: "grobnik", vehicle: "nissan-r33-jgtc", lapS: 89.9, ownDriver: true },
];

/** The long-race pool in force at `startsMs` (RACE_PAIRS_FROM_MS) */
export function longRacePoolAt(startsMs: number): readonly RacePair[] {
  return startsMs >= RACE_PAIRS_FROM_MS ? LONG_RACE_PAIRS : LONG_RACE_PAIRS_BEFORE_2026_W51;
}

/** The hour's first race: the previous slot started in an earlier hour (at :00 with 15-minute slots). The long race */
export const isLongRaceSlot = (index: number, slotS: number): boolean =>
  Math.floor((index * slotS * 1000) / HOUR_MS) !== Math.floor(((index - 1) * slotS * 1000) / HOUR_MS);

/**
 * The weekly race's slot: the first race from half past the hour on (at :30 with 15-minute slots), unless that is the
 * hour's first race too (slots of half an hour or more: the long race comes first)
 */
export const isWeeklySlot = (index: number, slotS: number): boolean =>
  !isLongRaceSlot(index, slotS) &&
  Math.floor((index * slotS * 1000 - HOUR_MS / 2) / HOUR_MS) !== Math.floor(((index - 1) * slotS * 1000 - HOUR_MS / 2) / HOUR_MS);

/**
 * The races run on the car's own setup: the weekly race's slot (at :30, one race in four with 15-minute slots), from the
 * week the weekly challenge itself went to the fixed setup (2026-W50, `WEEKLY_FIXED_SETUP_FROM_MS`). In a week whose
 * pair races, that is the weekly race: the same car and circuit as the week's time trial, on the same setup. In a week
 * without one it is the list's pair dealt for the slot, so the rule stays "half past every hour" either way. The long
 * race at :00 runs each driver's own setup. The rule goes by the slot alone, so every split of a race and the server's
 * look ahead agree
 */
export const fixedSetupSlot = (index: number, slotS: number): boolean =>
  index * slotS * 1000 >= WEEKLY_FIXED_SETUP_FROM_MS && isWeeklySlot(index, slotS);

/** The weekly challenge's race pair at `startsMs`, with its lap estimate */
export function weeklyPair(startsMs: number): RacePair {
  const week = challengeAt(startsMs);
  const { trackId, vehicle, car } = week.race;
  // Every circuit and car a week races has a lap estimate (checked); the old ten-minute laps' share stands in otherwise
  const lapS = challengeRaceLapS(trackId, vehicle) ?? 600 / week.race.laps / DRIVER_PACE;
  return { trackId, vehicle, ...(car !== undefined ? { car } : {}), lapS };
}

/** The week's pair races at half past every hour in the week of `startsMs`: its car has a passed plan check there */
export function weeklyRaceRuns(startsMs: number): boolean {
  const { trackId, vehicle } = challengeAt(startsMs).race;
  return !WEEKLY_PAIRS_WITHOUT_PLAN.has(planKeyOf({ trackId, vehicle }));
}

/** A seeded random number generator (mulberry32): the same seed, the same numbers, on the server and in the checks */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** The pairs in the order of deck `deck` of the deal seeded `seed` (a Fisher-Yates shuffle) */
function deckOf(pairs: readonly RacePair[], seed: number, deck: number): RacePair[] {
  const next = rng(seed ^ Math.imul(deck + 1, 0x85ebca6b));
  const out = [...pairs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** The long races' deck `deck`: the pool shuffled (a Fisher-Yates shuffle on the deck's own seed) */
function longDeckRaw(pool: readonly RacePair[], deck: number): RacePair[] {
  const next = rng(Math.imul(deck + 1, 0x27d4eb2f) ^ 0x165667b1);
  const out = [...pool];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** The long races' deck `deck`, never opening on the pair the deck before ended on (so no pair runs two hours running) */
function longDeck(pool: readonly RacePair[], deck: number): RacePair[] {
  const out = longDeckRaw(pool, deck);
  // (a swap of the first two never moves the last pair of a deck of three or more: the deck before's last is its raw one)
  if (out.length >= 3) {
    const before = longDeckRaw(pool, deck - 1);
    if (out[0] === before[before.length - 1]) [out[0], out[1]] = [out[1], out[0]];
  }
  return out;
}

/** The long races' pair of hour `hour` (since the epoch) as the decks deal it, every pair once a deck */
function longDealt(hour: number, pool: readonly RacePair[]): RacePair {
  const deck = Math.floor(hour / pool.length);
  return longDeck(pool, deck)[hour - deck * pool.length];
}

/**
 * The long race of slot `index` (an hour's first, `isLongRaceSlot`): its pair, the hours taking the long-race pool in
 * shuffled decks one after another (every pair once a deck, none two hours running), and its time, drawn from
 * LONG_RACE_MINUTES for the hour. The week's own pair races at half past the hour: an hour dealt it takes the next
 * pair of its deck that is neither that nor the hour before's or after's. Worked out from the slot alone, so every
 * split and the look ahead agree
 */
export function longRaceOf(index: number, slotS: number = DEFAULT_RACE_SLOT_S, pool?: readonly RacePair[]): { pair: RacePair; minutes: number } {
  const startsMs = index * slotS * 1000;
  const activePool = pool ?? longRacePoolAt(startsMs);
  const hour = Math.floor(startsMs / HOUR_MS);
  const week = weeklyPair(startsMs);
  const isWeek = (p: RacePair) => p.trackId === week.trackId && p.vehicle === week.vehicle;
  let pair = longDealt(hour, activePool);
  if (isWeek(pair) && activePool.length >= 4) {
    const deck = Math.floor(hour / activePool.length);
    const cards = longDeck(activePool, deck);
    const at = hour - deck * activePool.length;
    const before = longDealt(hour - 1, activePool);
    const after = longDealt(hour + 1, activePool);
    for (let k = 1; k < cards.length; k++) {
      const c = cards[(at + k) % cards.length];
      if (!isWeek(c) && c !== before && c !== after) {
        pair = c;
        break;
      }
    }
  }
  const minutes = LONG_RACE_MINUTES[Math.floor(rng(Math.imul(hour, 0x9e3779b1) ^ 0x7f4a7c15)() * LONG_RACE_MINUTES.length)];
  return { pair, minutes };
}

/** The pair of a race fixed by its slot (a long race, or in a week with one the weekly race); null for a dealt one */
function fixedPairOf(index: number, slotS: number, weekly: boolean): RacePair | null {
  if (isLongRaceSlot(index, slotS)) return longRaceOf(index, slotS).pair;
  return weekly && isWeeklySlot(index, slotS) ? weeklyPair(index * slotS * 1000) : null;
}

/** The pairs of a deal's races, by slot index; the last few deals are kept, per list of pairs */
const dealCaches = new WeakMap<readonly RacePair[], Map<string, Map<number, RacePair>>>();
const DEAL_CACHE_SIZE = 6;
/** A dealt pair is not dealt again within this many races, where another fits */
const RECENT_RACES = 6;
/** In week-long deals, the same car is avoided within this many consecutive slots when another pair fits */
const RECENT_VEHICLES = 4;
/** Mixed into a week-long deal's seed, so a week's decks are not the decks of the day it starts on */
const WEEK_DEAL_SEED = 0x632be5ab;

/**
 * The pairs of every race of one deal, in order: a UTC day's (`deal` "day") or a challenge week's, Monday to Monday
 * (`deal` "week"), the deal that `startsMs` is in. Its first race is a long race (the slot before it started in an
 * earlier hour), so nothing here depends on another deal but for the first race of the next one, which is a long race
 * too. The long races and the weekly races are fixed by their slots (`fixedPairOf`). The other races deal from shuffled
 * decks of the pairs: each takes the first pair left in the deck that clashes with neither the race before nor, before
 * a long or a weekly race, the race after; a deck that runs out of such pairs is topped up with the next.
 *
 * A day's deal leaves out the week's own pair, which runs every hour. A week's deal, in a week whose race runs, leaves
 * out every pair of its car or circuit too: every dealt race is next to a weekly race (with 15-minute slots), so none of
 * them would fit, and a deck that dealt them in its turn would only pile them up in the hand
 */
function dealPairs(startsMs: number, slotS: number, pairs: readonly RacePair[], deal: "day" | "week"): Map<number, RacePair> {
  const fromMs = deal === "week" ? challengeAt(startsMs).startsMs : Math.floor(startsMs / DAY_MS) * DAY_MS;
  const day = Math.floor(fromMs / DAY_MS);
  let cache = dealCaches.get(pairs);
  if (!cache) dealCaches.set(pairs, (cache = new Map()));
  const key = `${deal}:${slotS}:${day}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const seed = deal === "week" ? Math.imul(day, 0x9e3779b1) ^ WEEK_DEAL_SEED : Math.imul(day, 0x9e3779b1);
  const slotMs = slotS * 1000;
  const first = Math.ceil(fromMs / slotMs);
  const end = Math.ceil((fromMs + (deal === "week" ? 7 : 1) * DAY_MS) / slotMs);
  const out = new Map<number, RacePair>();
  // A deal is in one challenge week
  const weekly = weeklyRaceRuns(fromMs);
  const week = weeklyPair(fromMs);
  const dealt = pairs.filter((p) =>
    deal === "week" && weekly ? !pairsClash(p, week) : !(p.trackId === week.trackId && p.vehicle === week.vehicle),
  );
  let deck = 0;
  let hand: RacePair[] = [];
  let prev: RacePair | null = null;
  const recent: RacePair[] = [];
  const recentVehicles: VehicleModelId[] = [];
  const pushVehicle = (v: VehicleModelId) => {
    recentVehicles.push(v);
    if (recentVehicles.length > RECENT_VEHICLES) recentVehicles.shift();
  };
  const tiers =
    deal === "week"
      ? ([[true, true, true], [true, true, false], [true, false, false], [false, false, false]] as const)
      : ([[true, true, false], [true, false, false], [false, false, false]] as const);
  for (let index = first; index < end; index++) {
    const fixed = fixedPairOf(index, slotS, weekly);
    if (fixed || dealt.length === 0) {
      // (nothing to deal: the week's own pair stands in)
      prev = fixed ?? weeklyPair(index * slotMs);
      pushVehicle(prev.vehicle);
      out.set(index, prev);
      continue;
    }
    // The race after, where it is fixed: a long race (the next deal's first among them) or a weekly race. (The next
    // deal's week may differ, but its first race is always a long one)
    const after = fixedPairOf(index + 1, slotS, weekly && index + 1 < end);
    // A pair dealt in the last few races is taken again only when nothing else fits (a fresh deck's first pairs may
    // be the last deck's last); in week-long deals, the same car on another circuit is also spaced out where possible
    const fits = (p: RacePair, ahead: boolean, fresh: boolean, freshVehicle: boolean) =>
      (prev === null || !pairsClash(p, prev)) &&
      (!ahead || after === null || !pairsClash(p, after)) &&
      (!fresh || !recent.includes(p)) &&
      (!freshVehicle || !recentVehicles.includes(p.vehicle));
    let pick = -1;
    for (const [ahead, fresh, freshVehicle] of tiers) {
      pick = hand.findIndex((p) => fits(p, ahead, fresh, freshVehicle));
      // Topped up with the next deck when no pair left in this one fits; the race after is left out only when no pair
      // fits both (never, with these pairs: checked)
      if (pick < 0 && hand.length < dealt.length * 2) {
        hand = [...hand, ...deckOf(dealt, seed, deck++)];
        pick = hand.findIndex((p) => fits(p, ahead, fresh, freshVehicle));
      }
      if (pick >= 0) break;
    }
    if (pick < 0) pick = 0;
    prev = hand[pick];
    hand.splice(pick, 1);
    recent.push(prev);
    if (recent.length > RECENT_RACES) recent.shift();
    pushVehicle(prev.vehicle);
    out.set(index, prev);
  }
  cache.set(key, out);
  if (cache.size > DEAL_CACHE_SIZE) cache.delete(cache.keys().next().value as string);
  return out;
}

/**
 * The race of slot `index` (slots of `slotS` seconds): its circuit, car, laps and week. `pairs`: a list to deal from
 * instead of the one in force then (`raceListAt`), in that time's deal (for the checks)
 */
export function scheduledRace(index: number, slotS: number = DEFAULT_RACE_SLOT_S, pairs?: readonly RacePair[]): ScheduledRace {
  const slot = raceSlot(index, slotS);
  const list = raceListAt(slot.startsMs);
  const long = isLongRaceSlot(index, slotS) ? longRaceOf(index, slotS) : null;
  const pair = long?.pair ?? dealPairs(slot.startsMs, slotS, pairs ?? list.pairs, list.deal).get(index) ?? weeklyPair(slot.startsMs);
  const week = challengeAt(slot.startsMs).id;
  return {
    index,
    startsMs: slot.startsMs,
    trackId: pair.trackId,
    vehicle: pair.vehicle,
    ...(pair.car !== undefined ? { car: pair.car } : {}),
    // A long race: its time, and the laps it takes at a good pace (for a build from before timed races)
    laps: long ? longRaceLapsFor(long.minutes, pair.lapS) : raceLapsFor(pair.lapS),
    ...(long ? { raceMinutes: long.minutes } : {}),
    lapS: pair.lapS,
    weekly: isWeeklySlot(index, slotS) && weeklyRaceRuns(slot.startsMs),
    week,
    ...(fixedSetupSlot(index, slotS) ? { fixedSetup: true as const } : {}),
  };
}

/** The races of `count` slots from slot `index` on */
export function racesFrom(index: number, count: number, slotS: number = DEFAULT_RACE_SLOT_S): ScheduledRace[] {
  return Array.from({ length: count }, (_, i) => scheduledRace(index + i, slotS));
}
