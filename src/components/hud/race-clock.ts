/**
 * A timed race's clock for the HUDs (#316): the time left ("38:12") from the grid until the time is up, in the place a
 * race over laps shows its lap of the race. Once the time is up the race has its lap count (`totalLaps`, the lap under
 * way the last one), the HUDs show that as in any race, and the final-lap notice comes up (final-lap.ts).
 *
 * Pure, no three.js or DOM.
 */
import type { RaceStatus } from "@/types/f1";
import { raceClockLabel } from "@/lib/sim/race-length";

/** "38:12" while a timed race's time runs (and on its grid); null in a race over laps and once the time is up */
export function raceClockText(race: Pick<RaceStatus, "timeLeftS" | "totalLaps"> | null | undefined): string | null {
  if (!race || race.timeLeftS === undefined || race.totalLaps !== undefined) return null;
  return raceClockLabel(race.timeLeftS);
}
