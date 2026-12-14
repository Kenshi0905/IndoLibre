/**
 * The career's ladders (iRacing's Career Mode, Project CARS 1's tiers): each discipline a run of series from club racing
 * to its top, some steps offered in three regions (Americas, Europe, Asia-Pacific) with their own calendars, and a
 * branch where two series lead on. A season in a series is won through by finishing inside its promotion places; the
 * series it leads to then open (`next`).
 *
 * Four ladders:
 * - Road: Club Cup (Suzuki Liana) or Coupé Cup (VW Scirocco GTX) → Touring Cup (Nissan R32) or Stock Cup (Chevrolet Copa
 *   Montana) → Classic GT (Nissan R33) or Prototype Cup (MTRacing 496R) → GT3 (BMW M4 / Mercedes-AMG / BMW M6) →
 *   Endurance Prototypes (LC-LMDH / Vanwall 680) → Grand Prix (2026 Prototype).
 * - Historic: Procar Series (BMW M1 Procar) → Group 4 Classic (Porsche 934 RSR) → Can-Am Legends (Chaparral 2D).
 * - Formula: Formula Student (ETSEIB CAT04) → Formula Classic (2007 F1) → Formula 25 (LC25) → Formula 26 (LC26).
 * - Sports Car: GT4 Cup (Mazda MX-5 GT4) or Prototype Sprint (Ligier JS P4) → GT Challenge (GT3 cars, by region) →
 *   GTE (Porsche 911 RSR / Ferrari 488 GTE / Aston Martin Vantage GTE), LMP2 (Oreca 07) or GT1 Legends (Pagani Zonda
 *   C12R / Nissan GT-R GT1) → Hypercar (LC-LMDH / Vanwall 680).
 *
 * The AI field drives the player's own car (ai-opponents.ts), so a series with two cars is raced in the one the player
 * picks, by the whole grid. Calendars use circuits with a pit lane only (pit/pit-lane.ts); a circuit or car this build
 * does not list is left out (`seriesAvailable`).
 *
 * A series may list cars this build does not have yet (`UpcomingCarId`): they are left out like a missing circuit, and
 * only `seriesContent`'s cars (the ones the build has) ever leave the career. A ladder starts at its lowest tier with an
 * available series (`startingSeries`), and a promotion whose next series are all unavailable walks on to theirs
 * (`promotionChoices`), so a missing car never dead-ends a career. Tier numbers of the newer ladders are not permanent: a
 * series may come in between two of them.
 *
 * Pure data and arithmetic, no React.
 */
import type { CarId } from "@/lib/cars/car-registry";
import type { DamageLevel } from "@/lib/sim/car-damage";

export type CareerDisciplineId = "road" | "historic" | "formula" | "sportsCar";
export type CareerRegion = "americas" | "europe" | "asiaPacific";
/** Series family: the name of a series in every region */
export type CareerSeriesFamily =
  | "clubCup"
  | "coupeCup"
  | "touringCup"
  | "classicGt"
  | "protoCup"
  | "gt3"
  | "endurance"
  | "grandPrix"
  | "procar"
  | "group4"
  | "canAm"
  | "stockCup"
  | "formulaStudent"
  | "formulaClassic"
  | "formula25"
  | "formula26"
  | "gt4Cup"
  | "protoSprint"
  | "gtChallenge"
  | "gte"
  | "lmp2"
  | "gt1Legends"
  | "hypercar";

/**
 * Cars a series is raced in that are not in every build yet (each on its own branch, or not ported): typed here so the
 * ladder can list them without widening `CarId` for the rest of the game. `seriesContent` keeps only the cars a build
 * has, and nothing outside the career ever receives one of these ids. None at the moment: every car the ladders list
 * is in the registry
 */
export type UpcomingCarId = never;
/**
 * The names of the cars still to come, for the screens of a build without them (a car this build has is named by its
 * own entry, which wins). Car names stay as they are in every language
 */
export const UPCOMING_CAR_NAMES: Readonly<Record<UpcomingCarId, string>> = {};

/**
 * Circuits a calendar lists before every build has them: left out of a build without them like a missing car
 * (`seriesContent`). None at the moment
 */
export const UPCOMING_CIRCUITS: readonly string[] = [];

/** The ladder's name for a car still to come; undefined for any other id */
export function upcomingCarName(carId: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(UPCOMING_CAR_NAMES, carId) ? UPCOMING_CAR_NAMES[carId as UpcomingCarId] : undefined;
}

/** A car a series lists: one this build may have (`CarId`) or one still to come */
export type CareerSeriesCarId = CarId | UpcomingCarId;

export type SeasonLength = "short" | "medium" | "long" | "full";
export type RaceLength = "short" | "medium" | "long" | "full";
export type AiLevel = "low" | "medium" | "high" | "expert";

export const SEASON_LENGTHS: readonly SeasonLength[] = ["short", "medium", "long", "full"];
export const RACE_LENGTHS: readonly RaceLength[] = ["short", "medium", "long", "full"];
export const AI_LEVELS: readonly AiLevel[] = ["low", "medium", "high", "expert"];

export interface CareerSeries {
  id: string;
  family: CareerSeriesFamily;
  discipline: CareerDisciplineId;
  /** Column on the ladder (0 = where a career starts) */
  tier: number;
  region?: CareerRegion;
  /** The cars it is raced in (the player picks one; the grid races the same), some perhaps not in this build */
  cars: readonly CareerSeriesCarId[];
  /** Its circuits, the best first: a shorter season races the first ones (or the player's own pick) */
  calendar: readonly string[];
  /** A race's full distance (km); shorter race lengths are a share of it */
  raceKm: number;
  /** Cars on the grid, the player's included, by default */
  grid: number;
  /** AI skill (0-100) of its field at the High level */
  skill: number;
  /** Promotion: finish the season in this place or better */
  promoteTop: number;
  /** Stops a race requires, by race length (absent: none) */
  stops?: Partial<Record<RaceLength, number>>;
  /** The series a promotion opens */
  next: readonly string[];
  /** The top of its ladder: promotion here completes the career */
  final?: boolean;
}

const AMERICAS_SHORT = ["vir_patriot", "watkins_glen_short", "riverside_short", "speedvegas", "vir_south", "bridgehampton", "vir_north"];
const EUROPE_SHORT = ["sachsenring_short", "spielberg_south", "oschersleben", "norisring", "grobnik", "sachsenring"];
const ASIA_SHORT = ["rwanda_official_short", "okayama_piper", "barbagallo", "okayama", "chang"];
/**
 * The Coupé Cup's calendars: the circuits where a whole grid of Sciroccos races without spins and wall hits piling up.
 * Headless races (`scripts/ai/race-ab.ts`: 7 AI cars and a stand-in, 3 laps, the drive plans the hosted circuits give
 * the car), 8 a circuit at the Medium level's skill (62), then 8 on other seeds at High's (70): on the circuits kept,
 * 0-1 spins and 0-2 wall hits in each 8 (most of them raced on the Scirocco's own driver). Left out with 3-17 spins or
 * 3-39 wall hits in 8: the club circuits Riverside short, Bridgehampton, Watkins Glen short, Spielberg South,
 * Oschersleben, Grobnik, RISE short, Okayama, Okayama Piper, and Norisring and Chang at High, Monaco (9 wall hits),
 * VIR Patriot (34 cars off the track)
 */
const COUPE_AMERICAS = ["willow_springs", "vir_south", "speedvegas", "riverside", "vir_north", "vir_patriot_reverse"];
const COUPE_EUROPE = ["sachsenring_short", "spielberg", "sachsenring", "istanbul_park"];
const COUPE_ASIA = ["barbagallo", "rwanda_official", "qiddiya"];

export const CAREER_SERIES: readonly CareerSeries[] = [
  // ---- Road: club racing in a road car, by region, a one-make series each: the Liana's, and the Golf-based Scirocco's
  ...(["americas", "europe", "asiaPacific"] as const).map<CareerSeries>((region) => ({
    id: `clubCup_${region}`,
    family: "clubCup",
    discipline: "road",
    tier: 0,
    region,
    cars: ["liana"],
    calendar: region === "americas" ? AMERICAS_SHORT : region === "europe" ? EUROPE_SHORT : ASIA_SHORT,
    raceKm: 40,
    grid: 8,
    skill: 78,
    promoteTop: 3,
    next: [`touringCup_${region}`, "stockCup"],
  })),
  ...(["americas", "europe", "asiaPacific"] as const).map<CareerSeries>((region) => ({
    id: `coupeCup_${region}`,
    family: "coupeCup",
    discipline: "road",
    tier: 0,
    region,
    cars: ["vw-scirocco-gtx"],
    calendar: region === "americas" ? COUPE_AMERICAS : region === "europe" ? COUPE_EUROPE : COUPE_ASIA,
    raceKm: 40,
    grid: 8,
    skill: 78,
    promoteTop: 3,
    next: [`touringCup_${region}`, "stockCup"],
  })),
  ...(["americas", "europe", "asiaPacific"] as const).map<CareerSeries>((region) => ({
    id: `touringCup_${region}`,
    family: "touringCup",
    discipline: "road",
    tier: 1,
    region,
    // A real touring car, a step up from the club's road cars
    cars: ["nissan-r32-jtcc"],
    calendar:
      region === "americas"
        ? ["vir_north", "watkins_glen_short", "riverside", "bridgehampton", "speedvegas", "vir_patriot_reverse", "vir_south"]
        : region === "europe"
          ? ["sachsenring", "spielberg_south", "oschersleben", "norisring", "grobnik", "sachsenring_short"]
          : ["okayama", "barbagallo", "rwanda_official_short", "chang", "okayama_piper"],
    raceKm: 60,
    grid: 8,
    skill: 80,
    promoteTop: 3,
    next: ["classicGt", "protoCup"],
  })),
  {
    // The other way up from club racing: a stock car on road courses, the Touring Cup's alternative
    id: "stockCup",
    family: "stockCup",
    discipline: "road",
    tier: 1,
    cars: ["copa-montana"],
    // Raced headless to the Coupé Cup's standard (9 Dec 2026); Bridgehampton left out (3 spins in 14). Daytona's oval
    // (still to be ported) is not raced yet
    calendar: ["riverside_nascar", "watkins_glen_short", "willow_springs", "sebring", "road_america", "vir", "riverside", "daytona_oval"],
    raceKm: 70,
    grid: 10,
    skill: 80,
    promoteTop: 4,
    stops: { long: 1, full: 1 },
    next: ["classicGt", "protoCup"],
  },
  {
    id: "classicGt",
    family: "classicGt",
    discipline: "road",
    tier: 2,
    cars: ["nissan-r33-jgtc"],
    calendar: ["okayama", "chang", "sachsenring", "riverside", "barbagallo", "watkins_glen", "norisring", "le_mans_82"],
    raceKm: 90,
    grid: 10,
    skill: 80,
    promoteTop: 4,
    stops: { long: 1, full: 1 },
    next: ["gt3_americas", "gt3_europe", "gt3_asiaPacific"],
  },
  {
    id: "protoCup",
    family: "protoCup",
    discipline: "road",
    tier: 2,
    cars: ["mtr-496r"],
    calendar: ["vir", "oschersleben", "spielberg_south", "okayama", "rwanda_official_short", "watkins_glen_short", "grobnik"],
    raceKm: 80,
    grid: 10,
    skill: 80,
    promoteTop: 4,
    stops: { long: 1, full: 1 },
    next: ["endurance", "gt3_americas", "gt3_europe", "gt3_asiaPacific"],
  },
  ...(["americas", "europe", "asiaPacific"] as const).map<CareerSeries>((region) => ({
    id: `gt3_${region}`,
    family: "gt3",
    discipline: "road",
    tier: 3,
    region,
    cars: ["bmw-m4-gt3", "amg-gt3", "bmw-m6-gt3", "lc-gt3"],
    calendar:
      region === "americas"
        ? ["vir", "watkins_glen", "riverside", "vir_grand_east", "bridgehampton", "vir_grand_west", "sebring", "road_america", "daytona"]
        : region === "europe"
          ? ["spielberg", "sachsenring", "istanbul_park", "norisring", "grobnik", "le_mans_82", "oschersleben", "valencia"]
          : ["chang", "okayama", "rwanda_official", "barbagallo", "qiddiya"],
    raceKm: 120,
    grid: 10,
    // Above the ladder's step of 4: at 82 the leader planned on 0.95-0.97 of the grip the AMG drives cleanly, 2-4 % off
    // real 2024 GT3 poles. At 88 its planned lap is 0.3-0.6 s quicker (Spielberg 89.0 → 88.4 s, pole 87.9), and in 45
    // headless races the field spun less (72 → 53) and touched less (170 → 99)
    skill: 88,
    promoteTop: 4,
    stops: { medium: 1, long: 1, full: 1 },
    next: ["endurance"],
  })),
  {
    id: "endurance",
    family: "endurance",
    discipline: "road",
    tier: 4,
    cars: ["lc-lmdh", "vanwall-680"],
    calendar: ["le_mans_82", "spielberg", "watkins_glen", "chang", "istanbul_park", "vir_grand_west", "rwanda_official", "qiddiya", "sebring", "road_america", "daytona"],
    raceKm: 240,
    grid: 10,
    // Not below the GT3 series it follows (88). 90 against 86 over 69 headless races (Spielberg, Chang, Istanbul): fewer
    // AI-v-AI contacts (94 → 68) and spins (5 → 3), the same AI-fault contacts with the player's stand-in on held-out
    // seeds (1 → 1)
    skill: 90,
    promoteTop: 4,
    stops: { short: 1, medium: 1, long: 2, full: 2 },
    next: ["grandPrix"],
  },
  {
    id: "grandPrix",
    family: "grandPrix",
    discipline: "road",
    tier: 5,
    cars: ["lc26"],
    calendar: ["rwanda_official", "spielberg", "istanbul_park", "monaco", "chang", "qiddiya", "watkins_glen", "sachsenring", "vir_grand_east", "okayama"],
    raceKm: 305,
    grid: 12,
    skill: 90,
    promoteTop: 3,
    stops: { medium: 1, long: 1, full: 1 },
    next: [],
    final: true,
  },
  // ---- Historic
  {
    id: "procar",
    family: "procar",
    discipline: "historic",
    tier: 0,
    cars: ["bmw-m1-procar"],
    calendar: ["norisring", "spielberg", "watkins_glen", "riverside", "oschersleben", "okayama", "le_mans_82", "road_america"],
    raceKm: 60,
    grid: 8,
    skill: 74,
    promoteTop: 3,
    next: ["group4"],
  },
  {
    id: "group4",
    family: "group4",
    discipline: "historic",
    tier: 1,
    cars: ["porsche-934-rsr"],
    calendar: ["le_mans_82", "watkins_glen", "riverside", "norisring", "spielberg", "sachsenring", "bridgehampton", "sebring", "road_america", "daytona"],
    raceKm: 100,
    grid: 10,
    skill: 80,
    promoteTop: 4,
    stops: { long: 1, full: 1 },
    next: ["canAm"],
  },
  {
    id: "canAm",
    family: "canAm",
    discipline: "historic",
    tier: 2,
    cars: ["chaparral-2d", "chaparral-2d-67"],
    calendar: ["riverside", "bridgehampton", "watkins_glen", "vir", "willow_springs", "riverside_short", "road_america", "sebring", "daytona"],
    raceKm: 150,
    grid: 10,
    skill: 86,
    promoteTop: 3,
    stops: { long: 1, full: 1 },
    next: [],
    final: true,
  },
  // ---- Formula: single-seaters, from a student car to the 2026 rules
  // The calendars of the Formula and Sports Car series come from headless AI races (9 Dec 2026, `race-ab.ts` as for the
  // Coupé Cup, 8 races at Medium and 8 at High). A circuit stays when its car races it within the Coupé Cup's standard
  // or already races it in a series released before (the LC26's Grand Prix circuits, the LC-LMDh's Endurance ones, the
  // AMG GT3's). The LC25 races in no released series and is over the standard on most circuits, so Formula 25 keeps its
  // four least bad (Monaco and Las Vegas a few wall hits over); Jeddah (50 wall hits a race), Qiddiya, Istanbul, Chang
  // and Spielberg are out. Jeddah, Valencia and Las Vegas are out for the LC26 too
  {
    id: "formulaStudent",
    family: "formulaStudent",
    discipline: "formula",
    tier: 0,
    cars: ["cat04"],
    calendar: ["sachsenring_short", "vir_patriot", "speedvegas", "okayama_piper", "spielberg_south", "barbagallo", "vir_south"],
    // A student endurance is 22 km; at that a short race was three or four laps of these circuits, under four minutes
    raceKm: 32,
    grid: 8,
    skill: 76,
    promoteTop: 3,
    next: ["formulaClassic"],
  },
  {
    id: "formulaClassic",
    family: "formulaClassic",
    discipline: "formula",
    tier: 1,
    cars: ["f1-2007"],
    calendar: ["istanbul_park", "spielberg", "valencia", "monaco", "okayama", "chang", "watkins_glen", "road_america"],
    raceKm: 200,
    grid: 10,
    skill: 84,
    promoteTop: 4,
    stops: { medium: 1, long: 1, full: 1 },
    next: ["formula25"],
  },
  {
    id: "formula25",
    family: "formula25",
    discipline: "formula",
    tier: 2,
    cars: ["lc25"],
    calendar: ["monaco", "rwanda_official", "valencia", "las_vegas"],
    raceKm: 260,
    grid: 12,
    skill: 88,
    promoteTop: 4,
    stops: { medium: 1, long: 1, full: 1 },
    next: ["formula26"],
  },
  {
    id: "formula26",
    family: "formula26",
    discipline: "formula",
    tier: 3,
    cars: ["lc26"],
    calendar: ["rwanda_official", "monaco", "qiddiya", "spielberg", "istanbul_park", "chang", "watkins_glen"],
    raceKm: 305,
    grid: 12,
    skill: 90,
    promoteTop: 3,
    stops: { medium: 1, long: 1, full: 1 },
    next: [],
    final: true,
  },
  // ---- Sports Car: GT4 or an entry prototype, GT3 by region, then GTE, LMP2 or GT1, to the hypercars
  // Daytona (the 24 Hours' road course, here and in the Road and Historic ladders) and the cars added on 10 Dec 2026
  // (the GTEs, the Oreca, the Vanwall, the GT-R GT1) are listed ahead of their headless AI races: a pair of theirs stays
  // only if it passes them, as above
  ...(
    [
      ["gt4Cup", "mx5-gt4", ["okayama", "oschersleben", "watkins_glen_short", "grobnik", "chang", "vir_north", "barbagallo"]],
      ["protoSprint", "ligier-jsp4", ["okayama", "grobnik", "vir_north", "barbagallo", "rwanda_official_short", "sachsenring"]],
    ] as const
  ).map<CareerSeries>(([id, car, calendar]) => ({
    id,
    family: id,
    discipline: "sportsCar",
    tier: 0,
    cars: [car],
    calendar,
    raceKm: 60,
    grid: 10,
    skill: 80,
    promoteTop: 4,
    next: ["gtChallenge_americas", "gtChallenge_europe", "gtChallenge_asiaPacific"],
  })),
  ...(["americas", "europe", "asiaPacific"] as const).map<CareerSeries>((region) => ({
    id: `gtChallenge_${region}`,
    family: "gtChallenge",
    discipline: "sportsCar",
    tier: 1,
    region,
    cars: ["amg-gt3", "bmw-m4-gt3", "bmw-m6-gt3", "lc-gt3"],
    calendar:
      region === "americas"
        ? ["sebring", "road_america", "watkins_glen", "vir_grand_west", "riverside", "vir", "daytona"]
        : region === "europe"
          ? ["spielberg", "istanbul_park", "le_mans_82", "sachsenring", "grobnik", "oschersleben", "valencia"]
          : ["chang", "okayama", "qiddiya", "rwanda_official", "barbagallo"],
    raceKm: 100,
    grid: 10,
    skill: 88,
    promoteTop: 4,
    stops: { long: 1, full: 1 },
    next: ["gte", "lmp2", "gt1Legends"],
  })),
  {
    // The GT cars of Le Mans and IMSA's GTLM before the GT3 rules took over
    id: "gte",
    family: "gte",
    discipline: "sportsCar",
    tier: 2,
    cars: ["porsche-911-rsr", "ferrari-488-gte", "aston-vantage-gte"],
    calendar: ["daytona", "sebring", "le_mans_82", "watkins_glen", "road_america", "vir", "spielberg", "istanbul_park", "chang", "okayama"],
    raceKm: 160,
    grid: 10,
    skill: 88,
    promoteTop: 4,
    stops: { medium: 1, long: 1, full: 1 },
    next: ["hypercar"],
  },
  {
    // The prototype a step under the hypercars (the Prototype Challenge in the MTRacing 496R before the Oreca came; the
    // 496R stays in the Road ladder's Prototype Cup)
    id: "lmp2",
    family: "lmp2",
    discipline: "sportsCar",
    tier: 2,
    cars: ["oreca-07"],
    calendar: ["daytona", "le_mans_82", "sebring", "spielberg", "watkins_glen", "road_america", "istanbul_park", "chang", "rwanda_official", "vir_grand_west"],
    raceKm: 150,
    grid: 10,
    skill: 88,
    promoteTop: 4,
    stops: { medium: 1, long: 1, full: 1 },
    next: ["hypercar"],
  },
  {
    id: "gt1Legends",
    family: "gt1Legends",
    discipline: "sportsCar",
    tier: 2,
    cars: ["zonda-c12r", "nissan-gtr-gt1"],
    calendar: ["sebring", "road_america", "spielberg", "istanbul_park", "okayama"],
    raceKm: 160,
    grid: 10,
    skill: 88,
    promoteTop: 4,
    stops: { medium: 1, long: 1, full: 1 },
    next: ["hypercar"],
  },
  {
    id: "hypercar",
    family: "hypercar",
    discipline: "sportsCar",
    tier: 3,
    cars: ["lc-lmdh", "vanwall-680"],
    // Daytona opens the season, as it opens IMSA's
    calendar: ["daytona", "le_mans_82", "sebring", "road_america", "watkins_glen", "spielberg", "istanbul_park", "qiddiya", "chang", "rwanda_official"],
    raceKm: 300,
    grid: 10,
    skill: 90,
    promoteTop: 4,
    stops: { short: 1, medium: 1, long: 2, full: 2 },
    next: [],
    final: true,
  },
];

export const CAREER_DISCIPLINES: readonly CareerDisciplineId[] = ["road", "historic", "formula", "sportsCar"];

export function seriesById(id: string): CareerSeries | undefined {
  return CAREER_SERIES.find((s) => s.id === id);
}

export function seriesOf(discipline: CareerDisciplineId): CareerSeries[] {
  return CAREER_SERIES.filter((s) => s.discipline === discipline);
}

/** What this build can race: the circuits it lists and the cars it has (only ids of cars it really has) */
export interface CareerContent {
  tracks: ReadonlySet<string>;
  cars: ReadonlySet<string>;
}

/** A series' calendar and cars this build has: the only car ids the career hands to the rest of the game */
export function seriesContent(series: CareerSeries, content: CareerContent): { calendar: string[]; cars: CarId[] } {
  return {
    calendar: series.calendar.filter((id) => content.tracks.has(id)),
    cars: series.cars.filter((id): id is CarId => content.cars.has(id)),
  };
}

/** A series can be raced: one of its cars and three of its circuits are in this build */
export function seriesAvailable(series: CareerSeries, content: CareerContent): boolean {
  const c = seriesContent(series, content);
  return c.cars.length > 0 && c.calendar.length >= 3;
}

/**
 * Where a career in a discipline starts: the available series of its lowest tier that has any (the first column when
 * the build has every car; a later one when the first column's cars are still to come). Empty: the discipline cannot
 * be raced in this build and is not offered
 */
export function startingSeries(discipline: CareerDisciplineId, content: CareerContent): CareerSeries[] {
  const open = seriesOf(discipline).filter((s) => seriesAvailable(s, content));
  const tier = Math.min(...open.map((s) => s.tier));
  return open.filter((s) => s.tier === tier);
}

/** The disciplines a career can be started in with this build */
export function careerDisciplines(content: CareerContent): CareerDisciplineId[] {
  return CAREER_DISCIPLINES.filter((d) => startingSeries(d, content).length > 0);
}

/**
 * The series a promotion out of `from` opens: its `next` this build can race. Only when none of them can be raced are
 * their own `next` offered instead, tier by tier (the lowest tier that has an available one), so a missing car never
 * ends a career early and a missing optional branch never lets one skip a tier. Empty: nothing to go on to, the career
 * completes as at the top of its ladder
 */
export function promotionChoices(from: CareerSeries, content: CareerContent): CareerSeries[] {
  const seen = new Set<string>([from.id]);
  const resolve = (ids: readonly string[]) =>
    [...new Set(ids)].filter((id) => !seen.has(id)).map(seriesById).filter((s): s is CareerSeries => Boolean(s));
  let level = resolve(from.next);
  for (let walked = false; level.length; walked = true) {
    for (const s of level) seen.add(s.id);
    const open = level.filter((s) => seriesAvailable(s, content));
    if (open.length) {
      if (!walked) return open;
      const tier = Math.min(...open.map((s) => s.tier));
      return open.filter((s) => s.tier === tier);
    }
    level = resolve(level.flatMap((s) => s.next));
  }
  return [];
}

/** Rounds in a season of this length out of a calendar of `circuits` */
export function roundsFor(length: SeasonLength, circuits: number): number {
  const share = { short: 0.4, medium: 0.6, long: 0.8, full: 1 }[length];
  return Math.max(Math.min(3, circuits), Math.min(circuits, Math.round(circuits * share)));
}

/** Laps of a race of this length on a circuit of `lapM` metres */
export function lapsFor(series: CareerSeries, length: RaceLength, lapM: number): number {
  const share = { short: 0.25, medium: 0.5, long: 0.75, full: 1 }[length];
  // Never under three laps: a start, a race and a last lap
  return Math.max(3, Math.min(60, Math.round((series.raceKm * 1000 * share) / Math.max(800, lapM))));
}

/** Stops a race requires: by the series and length, and never in a race too short to make one */
export function stopsFor(series: CareerSeries, length: RaceLength, laps: number): number {
  // A stop needs a race long enough to spread the field's over several laps: one from five laps, two from eight
  const n = series.stops?.[length] ?? 0;
  return Math.min(n, laps >= 8 ? 2 : laps >= 5 ? 1 : 0);
}

/** AI skill for the field: the series' own at High, less at Low and Medium, more at Expert */
export function aiSkillFor(series: CareerSeries, level: AiLevel): number {
  const offset = { low: -16, medium: -8, high: 0, expert: 7 }[level];
  return Math.max(20, Math.min(100, series.skill + offset));
}

/** Championship points by finishing place (the F1 scale) */
export const CAREER_POINTS = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1] as const;
export const pointsFor = (position: number): number => CAREER_POINTS[position - 1] ?? 0;

/** Default damage for a series' race settings */
export const DEFAULT_CAREER_DAMAGE: DamageLevel = "reduced";
