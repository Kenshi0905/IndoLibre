"use client";

import React, { useEffect, useMemo } from "react";
import { useFormatter, useTranslations } from "use-intl/react";
import type { CareerSeries } from "@/lib/career/ladder";
import {
  objectiveProgress,
  type CareerRun,
  type RoundResult,
  type SeasonState,
  type StandingRow,
} from "@/lib/career/career-state";
import { Card, cx } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { CountedText, ObjectiveRow, StandingsTable, StatTile, aiLevelLabel, seriesName, trackLabel } from "./career-ui";
import { ScoreBreakdown } from "./ScoreBreakdown";
import { roundAiOf, roundScoreView, seasonUpTo } from "./career-view";

/**
 * One raced round, as the save keeps it: the result, the championship before and after it, the race score line by
 * line (its multiplier and score the stored ones), the objectives as the round left them. The race-done state of the
 * Next race card (with Advance and Retry in `actions`) and a past round opened from the Schedule or Scoring view
 */
/** Race-done pages whose totals have counted up, by career and round: once each while the game is open */
const COUNTED = new Set<string>();

export const RoundDebrief: React.FC<{
  run: CareerRun | undefined;
  series: CareerSeries | undefined;
  roundIndex: number;
  rounds: number;
  result: RoundResult;
  before: readonly StandingRow[];
  after: readonly StandingRow[];
  promotion: number;
  /** The season the round belongs to (`seasonOfRound`): its objectives, scoring version and settings */
  season: SeasonState | null;
  playerName: string;
  playerCode: string;
  /** Advance and Retry on the race-done card */
  actions?: React.ReactNode;
  /** More of the round's tags beside its own (the race-done card: adaptive AI's step) */
  tags?: React.ReactNode;
  /** A dialog's title already names the circuit */
  hideTitle?: boolean;
}> = ({ run, series, roundIndex, rounds, result, before, after, promotion, season, playerName, playerCode, actions, tags, hideTitle }) => {
  const tx = useTranslations("menu.career");
  const format = useFormatter();
  const track = trackLabel(result.trackId);
  const rivals = run?.rivals ?? [];

  const view = useMemo(
    () =>
      roundScoreView(result, {
        scoring: season?.scoring,
        gridSize: season?.race.gridSize ?? Math.max(result.lines.length, result.grid),
        race: season?.race ?? { raceLength: "medium", aiLevel: "medium", damage: "reduced", gridSize: result.lines.length, qualifying: 0 },
        series: series ?? { skill: 50 },
      }),
    [result, season, series],
  );
  const ai = roundAiOf(result, view);
  const aiDetail = ai ? ("skill" in ai ? tx("aiSkillDetail", { skill: ai.skill }) : aiLevelLabel(ai.level, tx)) : undefined;

  const curr = useMemo(() => (season ? seasonUpTo(season, roundIndex) : null), [season, roundIndex]);
  const prev = useMemo(() => (season && roundIndex > 0 ? seasonUpTo(season, roundIndex - 1) : null), [season, roundIndex]);
  const seasonRaceScore = curr ? curr.rounds.reduce((a, r) => a + (r?.score ?? 0), 0) : null;
  // The race-done page (Advance among its actions), not a past round opened later
  const raceDone = Boolean(actions);
  // Its season totals count up the first time it shows, not again on a return from another tab (nor in the copy a tab
  // change leaves behind for a moment). A new result for the round is a new page: the season's attempt (the series
  // again) and the mulligans spent (a Retry spends one) are in the key
  const countKey = `${run?.id ?? ""}:${series?.id ?? ""}:${season?.attempt ?? ""}:${season?.mulligansUsed ?? ""}:${roundIndex}`;
  const countUp = raceDone && !COUNTED.has(countKey);
  useEffect(() => {
    if (raceDone) COUNTED.add(countKey);
  }, [raceDone, countKey]);

  const myIdx = after.findIndex((r) => r.who === "me");
  const myPlace = myIdx >= 0 ? myIdx + 1 : after.length;
  const myRow = myIdx >= 0 ? after[myIdx] : undefined;
  const prevIdx = before.findIndex((r) => r.who === "me");
  const moved = roundIndex > 0 && prevIdx >= 0 ? prevIdx + 1 - myPlace : 0;
  const onPace = myPlace <= promotion;
  let cutNote = onPace ? tx("promotionOnPace") : tx("promotionBehind");
  if (myRow) {
    if (onPace) {
      const firstOut = after[promotion];
      if (firstOut) {
        const margin = myRow.points - firstOut.points;
        cutNote = margin > 0 ? tx("promotionSafeMargin", { points: margin }) : tx("promotionTied", { place: promotion });
      }
    } else {
      const cut = after[promotion - 1];
      if (cut) {
        const deficit = cut.points - myRow.points;
        cutNote = deficit > 0 ? tx("promotionPointsNeeded", { points: deficit, place: promotion }) : tx("promotionTied", { place: promotion });
      }
    }
  }

  const roundPoints = useMemo(() => new Map(result.lines.map((l) => [l.who, l.points])), [result.lines]);
  return (
    <div className="flex min-w-0 flex-col gap-3 short:gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-[1_1_22rem] flex-col gap-1.5">
          {/* ui-allow: text-arbitrary a display heading stepped down for a short screen or a long name */}
          {!hideTitle ? <h2 className="lc-h2 m-0 text-lc-chalk short:text-[22px]">{track.name}</h2> : null}
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="info" size="sm">
              {tx("roundOf", { round: roundIndex + 1, total: rounds })}
            </Badge>
            {series ? <span className="lc-hint">{seriesName(series, tx)}</span> : null}
            {track.layout ? <span className="lc-hint">{track.layout}</span> : null}
            {result.fastestLap ? (
              <Badge tone="best" size="sm" icon="lapTimes">
                {tx("raceSummaryFastestLap")}
              </Badge>
            ) : null}
            {result.lapsLed > 0 ? (
              <Badge tone="neutral" size="sm">
                {tx("raceSummaryLapsLed", { count: result.lapsLed })}
              </Badge>
            ) : null}
            {tags}
          </div>
        </div>
        {actions ? <div className="flex flex-wrap items-center justify-end gap-2.5">{actions}</div> : null}
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 short:gap-2">
        <StatTile
          label={tx("raceSummaryFinish")}
          value={result.dnf ? tx("raceSummaryDnf") : `P${result.position}`}
          sub={tx("raceSummaryStarted", { grid: result.grid })}
        />
        <StatTile
          label={tx("raceSummaryChampionship")}
          value={
            <span className="inline-flex items-baseline gap-1.5">
              <span>P{myPlace}</span>
              {moved !== 0 ? (
                <span className={cx("lc-mono text-lc-caption font-bold", moved > 0 ? "text-lc-gain" : "text-lc-loss")}>
                  {moved > 0 ? tx("placesGained", { count: moved }) : tx("placesLost", { count: -moved })}
                </span>
              ) : null}
            </span>
          }
          sub={cutNote}
        />
        <StatTile
          label={tx("raceSummaryPoints")}
          value={tx("schedulePoints", { points: result.points })}
          sub={
            myRow ? (
              // Just raced (the race-done page): the season's points count up from what they were before it, once
              raceDone ? (
                <CountedText text={(points) => tx("raceSummarySeasonPoints", { points })} value={myRow.points} from={countUp ? before.find((r) => r.who === "me")?.points : undefined} duration="scene" />
              ) : (
                tx("raceSummarySeasonPoints", { points: format.number(myRow.points) })
              )
            ) : undefined
          }
        />
        <StatTile
          label={tx("scoreTotal")}
          value={`+${format.number(result.score)}`}
          sub={
            seasonRaceScore === null ? undefined : raceDone ? (
              <CountedText text={(score) => tx("raceSummarySeasonTotal", { score })} value={seasonRaceScore} from={countUp ? seasonRaceScore - result.score : undefined} duration="scene" />
            ) : (
              tx("raceSummarySeasonTotal", { score: format.number(seasonRaceScore) })
            )
          }
        />
      </div>

      {/* The race-done page: the score, the standings and the objectives side by side; a dialog: two columns */}
      <div className={cx("grid grid-cols-1 items-start gap-3 lg:grid-cols-2 short:gap-2.5", actions ? "xl:grid-cols-3" : undefined)}>
        <Card title={tx("raceScoreTitle")}>
          <ScoreBreakdown breakdown={view.breakdown} partsKnown={view.partsKnown} aiDetail={aiDetail} />
        </Card>

        <div className={cx("flex min-w-0 flex-col gap-3 short:gap-2.5", actions ? "xl:contents" : undefined)}>
          <Card title={tx("standingsAfterTitle")}>
            <StandingsTable
              rows={after}
              before={roundIndex > 0 ? before : undefined}
              roundPoints={roundPoints}
              promotion={promotion}
              rivals={rivals}
              playerName={playerName}
              playerCode={playerCode}
              compact
              showWins={false}
            />
          </Card>
          {curr && curr.objectives.length ? (
            <Card title={tx("objectivesTitle")} bodyClassName="flex flex-col gap-1.5">
              {curr.objectives.map((o) => {
                const now = objectiveProgress(o, curr);
                const was = prev ? objectiveProgress(o, prev) : null;
                const delta = was && !was.done && now.done ? "done" : was && !was.failed && now.failed ? "failed" : null;
                return <ObjectiveRow key={o.kind} objective={o} season={curr} delta={delta} />;
              })}
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
};
