/**
 * What the first released career (before the Formula and Sports Car ladders) knew: its disciplines and series. A
 * cached tab or another device still on that build reads and writes only careers in these, with that build's own
 * rules (its skill table for these series is the same as this one's: an existing series' skill never changes).
 *
 * Frozen: it describes a build players have, so it never gains or loses an id. The verify suite
 * (verify-career-save-keys.ts) checks it against the frozen copy of that build's ladder.
 */
import type { CareerDisciplineId } from "./ladder";

export const RELEASED_DISCIPLINES: readonly CareerDisciplineId[] = ["road", "historic"];

export const RELEASED_SERIES_IDS: readonly string[] = [
  "clubCup_americas",
  "clubCup_europe",
  "clubCup_asiaPacific",
  "coupeCup_americas",
  "coupeCup_europe",
  "coupeCup_asiaPacific",
  "touringCup_americas",
  "touringCup_europe",
  "touringCup_asiaPacific",
  "classicGt",
  "protoCup",
  "gt3_americas",
  "gt3_europe",
  "gt3_asiaPacific",
  "endurance",
  "grandPrix",
  "procar",
  "group4",
  "canAm",
];

const RELEASED = new Set(RELEASED_SERIES_IDS);

/** A series the released build knows (a season in it can have been raced or changed on that build) */
export const isReleasedSeries = (id: string): boolean => RELEASED.has(id);
