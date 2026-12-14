/**
 * A career round as it stands mid-race, for the pause menu's career panel (hud/CareerPausePanel.tsx): the season's
 * three bonus objectives with this race's numbers so far and the season's as they would be were the race to end in
 * this order, the championship the same way against the promotion places, and the stops the race requires.
 * Pure: no React, no DOM.
 */
import type { ObjectiveKind, ObjectiveProgress, CareerRacePlan, CareerRun, RoundResult, RoundLine } from "./career-state";
import { objectiveProgress, promotionPlaces, seasonStandings } from "./career-state";
import { pointsFor, seriesById } from "./ladder";

/** The race now, from the race status and the round's tally */
export interface LiveRoundInput {
  /** The running order now (race codes; the player's row marked), first to last */
  order: readonly { code: string; isPlayer: boolean; out?: boolean }[];
  /** The player's grid place; null before the grid is known */
  grid: number | null;
  /** The player's place now */
  position: number;
  laps: number;
  lapsDone: number;
  lapsLed: number;
  /** The player has the race's fastest lap now */
  fastestLap: boolean;
  /** Time penalties on the player so far (s) */
  penaltyS: number;
  stopsRequired: number;
  stopsMade: number;
  /** Clean laps among `lapsDone`, and incidents so far (round-tally.ts `live`) */
  cleanLaps: number;
  incidents: number;
}

export interface LiveObjective {
  kind: ObjectiveKind;
  target: number;
  /**
   * This race's number for it (a place, laps led, a share of laps, 1 / 0 for a clean race so far or the fastest lap);
   * null when it has none yet (no grid)
   */
  race: number | null;
  /** The season's, with this race in as it stands */
  season: ObjectiveProgress;
}

export interface CareerLivePanel {
  seriesId: string;
  roundIndex: number;
  rounds: number;
  objectives: LiveObjective[];
  /** Promotion places, and the player's place in the championship were the race to end in this order */
  promotion: { places: number; standing: number; points: number };
  /** Stops the race requires, and those made; null for a race without */
  stops: { required: number; made: number } | null;
  /**
   * Scoring version 2 seasons: the clean laps among the laps completed and the incidents so far, the multiplier's
   * clean-driving part as it stands; null on version 1 (it scores by penalties, the clean racer objective)
   */
  driving: { cleanLaps: number; lapsDone: number; incidents: number } | null;
}

/** The career panel's numbers for the round under way (`plan`), from the race as it stands */
export function liveRoundPanel(run: CareerRun, plan: CareerRacePlan, live: LiveRoundInput): CareerLivePanel | null {
  const season = run.season;
  const series = season ? seriesById(season.seriesId) : undefined;
  if (!season || !series || season.rounds[plan.roundIndex] !== null) return null;
  const byCode = new Map(plan.drivers.map((d) => [d.code, d.id]));
  const lines: RoundLine[] = [];
  live.order.forEach((r, i) => {
    const who = r.isPlayer ? "me" : byCode.get(r.code);
    if (who) lines.push({ who, position: i + 1, points: r.out ? 0 : pointsFor(i + 1), ...(r.out ? { dnf: true } : {}) });
  });
  const grid = live.grid ?? season.race.gridSize;
  // The round as if it ended now: the place it stands in, its laps run to the end, its laps led and penalties so far
  const round: RoundResult = {
    trackId: plan.trackId,
    laps: live.laps,
    position: live.position,
    grid,
    points: lines.find((l) => l.who === "me")?.points ?? 0,
    lapsCompleted: live.laps,
    lapsLed: live.lapsLed,
    fastestLap: live.fastestLap,
    penaltyS: live.penaltyS,
    dnf: false,
    score: 0,
    mult: 0,
    lines,
  };
  const rounds = season.rounds.slice();
  rounds[plan.roundIndex] = round;
  const projected = { ...season, rounds };
  const raceValue = (kind: ObjectiveKind): number | null => {
    switch (kind) {
      case "poleThreat":
      case "qualifyPro":
        return live.grid;
      case "podiumThreat":
      case "consistent":
        return live.position;
      case "cleanRacer":
        return live.penaltyS > 0 ? 0 : 1;
      case "leadTheCharge":
        return live.lapsLed;
      case "putInTheWork":
        return live.laps > 0 ? Math.round((100 * live.lapsDone) / live.laps) : 0;
      case "fastestLap":
        return live.fastestLap ? 1 : 0;
    }
  };
  const standings = seasonStandings(projected);
  const standing = standings.findIndex((r) => r.who === "me") + 1;
  return {
    seriesId: season.seriesId,
    roundIndex: plan.roundIndex,
    rounds: season.rounds.length,
    objectives: season.objectives.map((o) => ({ kind: o.kind, target: o.target, race: raceValue(o.kind), season: objectiveProgress(o, projected) })),
    promotion: { places: promotionPlaces(series, season.race.gridSize), standing, points: standings[standing - 1]?.points ?? 0 },
    stops: live.stopsRequired > 0 ? { required: live.stopsRequired, made: Math.min(live.stopsMade, live.stopsRequired) } : null,
    driving: season.scoring === 2 ? { cleanLaps: live.cleanLaps, lapsDone: live.lapsDone, incidents: live.incidents } : null,
  };
}
