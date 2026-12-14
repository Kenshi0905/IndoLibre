"use client";

import React, { useEffect, useId, useMemo, useState } from "react";
import { useFormatter, useTranslations } from "use-intl/react";
import {
  RACE_LENGTHS,
  seriesAvailable,
  seriesById,
  seriesContent,
  type CareerContent,
  type CareerSeries,
} from "@/lib/career/ladder";
import {
  MAX_ATTEMPTS,
  mulliganBonus,
  nextRound,
  promotionPlaces,
  seasonStandings,
  type CareerRun,
  type RaceSettingsPatch,
  type SeasonRecord,
  type SeasonScoreParts,
  type SeasonState,
} from "@/lib/career/career-state";
import type { CareerKeepRacing, CareerSummary } from "./career-screen-types";
import { keepRacingTarget } from "./career-view";
import { KeepRacingLinks } from "./KeepRacingLinks";
import { useLatched } from "./use-latched";
import { focusOnHover } from "@/components/menu/useFocusNav";
import { AchievementTile, Button, Card, CountingNumber, MedalBadge, MediaTile, Modal, Overlay, Tooltip, Well, cx } from "@/components/ui";
import type { IconName } from "@/components/ui/icons";
import { Badge } from "@/components/ui/Badge";
import { PositionBadge } from "@/components/ui/badges";
import { Icon } from "@/components/ui/icons";
import { CHOSEN_TILE, CURSOR_TILE, IDLE_TILE, MOTION } from "@/components/ui/styles";
import {
  CareerCircuitOutline,
  MultiplierBadge,
  RaceSettingsFields,
  SeriesCarThumb,
  StandingsTable,
  StatTile,
  carTitle,
  driverDisplay,
  format_or,
  raceLengthLabel,
  seriesName,
  trackLabel,
} from "./career-ui";

// ---- Season Summary Modal (live season end & archived History season drill-down)

type SeasonOutcomeKind = "promoted" | "complete" | "retry" | "over";

/** Each season objective's icon, as an achievement */
const OBJECTIVE_ICON: Partial<Record<string, IconName>> = {
  poleThreat: "grid",
  qualifyPro: "lapTimes",
  podiumThreat: "podium",
  consistent: "racingLine",
  cleanRacer: "trackLimits",
  leadTheCharge: "chequered",
  putInTheWork: "drive",
  fastestLap: "lapTimes",
};

const SeasonDebriefModal: React.FC<{
  /** Shown; false keeps it drawn through its exit */
  open?: boolean;
  record: SeasonRecord;
  outcome: SeasonOutcomeKind;
  parts: SeasonScoreParts | null;
  alongside: readonly string[];
  run: CareerRun | undefined;
  playerName: string;
  playerCode: string;
  seasonNumber?: number;
  isArchive?: boolean;
  /** Where a promotion led (the series' names): the choices it opened, or the series raced next */
  promotedTo?: readonly CareerSeries[];
  content?: CareerContent;
  onKeepRacing?: (target: CareerKeepRacing) => void;
  onContinue: () => void;
}> = ({
  open = true,
  record,
  outcome,
  parts,
  alongside,
  run,
  playerName,
  playerCode,
  seasonNumber,
  isArchive,
  promotedTo,
  content,
  onKeepRacing,
  onContinue,
}) => {
  const tx = useTranslations("menu.career");
  const format = useFormatter();
  const series = seriesById(record.seriesId);
  const archive = record.archive;
  const rivals = run?.rivals ?? [];

  const outcomeTone =
    outcome === "complete" ? "best" : outcome === "promoted" ? "good" : outcome === "retry" ? "warn" : "bad";
  const outcomeIcon =
    outcome === "complete"
      ? "challenge"
      : outcome === "promoted"
        ? "success"
        : outcome === "retry"
          ? "restart"
          : "error";

  const seriesLabel = series ? seriesName(series, tx) : record.seriesId;
  const disciplineLabel = series ? tx(`discipline.${series.discipline}`) : run ? tx(`discipline.${run.discipline}`) : "";

  const heroLine = (() => {
    if (outcome === "complete") {
      return tx("seasonHeroComplete", {
        place: record.position,
        series: seriesLabel,
        discipline: disciplineLabel,
      });
    }
    if (outcome === "promoted") {
      return promotedTo?.length
        ? tx("seasonHeroPromotedTo", {
            place: record.position,
            series: seriesLabel,
            next: format_or(promotedTo.map((s) => seriesName(s, tx)), tx),
          })
        : tx("seasonHeroPromotedPlain", { place: record.position, series: seriesLabel });
    }
    if (outcome === "over") {
      return tx("seasonHeroOver", {
        place: record.position,
        series: seriesLabel,
        max: MAX_ATTEMPTS,
      });
    }
    if (isArchive) {
      return tx("seasonHeroMissed", {
        place: record.position,
        series: seriesLabel,
      });
    }
    return tx("seasonHeroRetry", {
      place: record.position,
      series: seriesLabel,
      attempt: Math.min(MAX_ATTEMPTS, record.attempt + 1),
      max: MAX_ATTEMPTS,
    });
  })();

  const scoreLines: { label: string; value: number }[] = parts
    ? [
        { label: tx("seasonScoreRaces"), value: parts.races },
        { label: tx("seasonScoreChampionship"), value: parts.championship },
        { label: tx("seasonScorePoints"), value: parts.points },
        { label: tx("seasonScoreObjectives"), value: parts.objectives },
        ...(parts.firstClear > 0 ? [{ label: tx("seasonScoreFirstClear"), value: parts.firstClear }] : []),
        { label: tx("seasonScoreMulligans"), value: parts.mulligans },
      ]
    : [];

  // Only show "Promoted alongside you" when the season actually resulted in a promotion
  const promotedDrivers =
    outcome === "promoted"
      ? alongside.map((id) => {
          const d = driverDisplay(rivals, id, playerName, playerCode);
          const rankIdx = archive?.standings.findIndex((s) => s.who === id) ?? -1;
          return { ...d, rank: rankIdx >= 0 ? rankIdx + 1 : null };
        })
      : [];

  const promoCut = series && archive ? promotionPlaces(series, archive.race.gridSize) : (series?.promoteTop ?? 3);

  const keepRacing =
    run && content && onKeepRacing ? keepRacingTarget(run, content, record) : null;

  return (
    <Modal
      open={open}
      onClose={onContinue}
      size="lg"
      title={isArchive ? seriesLabel : tx(`seasonOutcome.${outcome}`)}
      subtitle={
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={outcomeTone} icon={outcomeIcon} size="md">
            {isArchive ? tx(`seasonOutcome.${outcome}`) : seriesLabel}
          </Badge>
          {seasonNumber !== undefined ? (
            <Badge tone="neutral" size="sm">
              {tx("seasonNumber", { season: seasonNumber })}
            </Badge>
          ) : null}
          <span className="lc-hint">{carTitle(record.car)}</span>
        </div>
      }
      footer={
        <div className="flex flex-wrap items-center justify-between gap-3">
          {keepRacing ? (
            <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <span className="lc-hint">{tx("keepRacingTitle")}</span>
              <KeepRacingLinks target={keepRacing} onKeepRacing={onKeepRacing} bare />
            </span>
          ) : (
            <span />
          )}
          <Button variant="primary" size="md" onClick={onContinue} data-nav-default="">
            {isArchive ? tx("close") : tx("continue")}
          </Button>
        </div>
      }
    >
      {/* Hero payoff band */}
      <Well className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-4">
          <div className="relative aspect-video w-32 shrink-0 overflow-hidden rounded-lc-nub border border-lc-line bg-lc-carbon p-1.5 sm:w-40">
            <SeriesCarThumb carId={record.car} />
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            {/* A podium season earns its medal: it springs in once as the season ends (still, opened from the history) */}
            <div className="flex min-w-0 items-center gap-3">
              {record.position >= 1 && record.position <= 3 && outcome !== "over" ? (
                <MedalBadge place={record.position as 1 | 2 | 3} size="md" fresh={!isArchive} />
              ) : null}
              <p className="lc-body m-0 min-w-0 text-lc-chalk">{heroLine}</p>
            </div>
            {promotedDrivers.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="lc-hint me-1">{tx("promotedAlongsideTitle")}</span>
                {promotedDrivers.map((d) => (
                  <Tooltip key={d.who} content={d.number !== null ? `#${d.number} ${d.code}` : d.code}>
                    <span className="inline-flex items-center gap-1.5 rounded-lc-row border border-lc-line bg-lc-carbon px-2 py-0.5 text-lc-caption font-semibold text-lc-fog">
                      <span
                        aria-hidden
                        className="h-3 w-1 shrink-0 rounded-full bg-lc-slate"
                        style={d.color ? { backgroundColor: d.color } : undefined}
                      />
                      {d.rank !== null ? <span className="lc-mono text-lc-micro text-lc-slate">P{d.rank}</span> : null}
                      {d.name}
                    </span>
                  </Tooltip>
                ))}
              </div>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-start gap-0.5 sm:items-end">
          <span className="lc-hint">{tx("seasonScoreTotal")}</span>
          {/* ui-allow: text-arbitrary a figure sized as a stat value; the text roles stop at 14 px */}
          <span className="lc-data text-[26px] leading-none text-lc-chalk">
            {/* The season's total counts up once as it ends (the dialog's own pace: Continue never waits on it) */}
            {isArchive ? format.number(record.score) : <CountingNumber value={record.score} from={0} duration="scene" />}
          </span>
        </div>
      </Well>

      {/* Compact KPI row */}
      <div className="grid grid-cols-3 gap-2.5 lg:grid-cols-6">
        <StatTile label={tx("colPos")} value={`P${record.position}`} />
        <StatTile label={tx("colPoints")} value={format.number(record.points)} />
        <StatTile label={tx("statWins")} value={record.wins} />
        <StatTile label={tx("statPodiums")} value={record.podiums} />
        <StatTile label={tx("statObjectives")} value={`${record.objectivesDone}/${record.objectivesTotal}`} />
        <StatTile label={tx("mulligans")} value={record.mulligansUsed} />
      </div>

      {/* Season races log (when archived) */}
      {archive && archive.rounds.length > 0 ? (
        <Card title={tx("seasonRacesTitle")}>
          <div className="flex flex-col gap-1">
            <div className="grid grid-cols-[3.5rem_minmax(0,1fr)_5.5rem_3rem_4.25rem] items-center gap-2 px-2.5 pb-1 text-lc-slate phone:grid-cols-[2.25rem_minmax(0,1fr)_4.75rem_3.75rem]">
              <span className="lc-lbl">{tx("seasonColRound")}</span>
              <span className="lc-lbl">{tx("seasonColCircuit")}</span>
              <span className="lc-lbl text-center whitespace-nowrap">{tx("seasonColGridFinish")}</span>
              <span className="lc-lbl text-end phone:hidden">{tx("colPoints")}</span>
              <span className="lc-lbl text-end">{tx("seasonColScore")}</span>
            </div>
            {archive.circuits.map((trackId, idx) => {
              const r = archive.rounds[idx];
              const info = trackLabel(trackId);
              return (
                <div
                  key={`${trackId}-${idx}`}
                  className={cx(
                    "grid grid-cols-[3.5rem_minmax(0,1fr)_5.5rem_3rem_4.25rem] items-center gap-2 rounded-lc-row px-2.5 py-1.5 phone:grid-cols-[2.25rem_minmax(0,1fr)_4.75rem_3.75rem]",
                    idx % 2 === 0 ? "bg-lc-well/80" : "bg-transparent",
                  )}
                >
                  <span className="lc-mono text-lc-caption font-bold text-lc-slate">
                    {tx("roundTag", { round: idx + 1 })}
                  </span>
                  <span className="min-w-0 truncate text-lc-ui-sm font-semibold text-lc-chalk">{info.name}</span>
                  <div className="flex items-center justify-center gap-1">
                    {r ? (
                      <>
                        <span className="lc-mono text-lc-caption text-lc-slate">P{r.grid}</span>
                        <Icon name="next" size="xs" className="text-lc-dim" />
                        {r.dnf ? (
                          <Badge tone="bad" size="sm">
                            {tx("scheduleDnf")}
                          </Badge>
                        ) : (
                          <PositionBadge position={r.position} size="sm" />
                        )}
                      </>
                    ) : (
                      <span className="lc-mono text-lc-caption text-lc-slate">{tx("unranked")}</span>
                    )}
                  </div>
                  <span className="lc-data text-end text-lc-ui-sm text-lc-fog phone:hidden">
                    {r ? <bdi>+{r.points}</bdi> : tx("unranked")}
                  </span>
                  <span className="lc-data text-end text-lc-ui-sm text-lc-chalk">
                    {r ? format.number(r.score) : tx("unranked")}
                  </span>
                </div>
              );
            })}
          </div>
        </Card>
      ) : null}

      {/* Final standings | objectives + score breakdown */}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        {archive && archive.standings.length > 0 ? (
          <Card title={tx("seasonFinalStandingsTitle")}>
            <StandingsTable
              rows={archive.standings}
              promotion={promoCut}
              rivals={rivals}
              playerName={playerName}
              playerCode={playerCode}
              compact
              showWins
            />
          </Card>
        ) : null}

        <div className="flex min-w-0 flex-col gap-4">
          <Card title={tx("seasonObjectivesTitle")}>
            {archive && archive.objectives.length > 0 ? (
              // The season's objectives as achievements: one met wears its medal, one missed stays a silhouette (the
              // words say which, for a screen reader too)
              <div className="grid grid-cols-1 gap-2">
                {archive.objectives.map((obj) => (
                  <AchievementTile
                    key={obj.kind}
                    icon={OBJECTIVE_ICON[obj.kind] ?? "challenge"}
                    title={tx(`objective.${obj.kind}`, { target: obj.target })}
                    unlocked={obj.done}
                    detail={tx("objectiveDone")}
                    description={
                      obj.done ? undefined : (
                        <span className="inline-flex items-center gap-1 font-medium text-lc-loss">
                          <Icon name="error" size="xs" />
                          {tx("objectiveFailed")}
                        </span>
                      )
                    }
                    className="p-2.5"
                  />
                ))}
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                <span className="lc-row-label">
                  <bdi>
                    {record.objectivesDone} / {record.objectivesTotal}
                  </bdi>
                </span>
                <p className="lc-hint m-0">{tx("seasonArchiveUnavailable")}</p>
              </div>
            )}
          </Card>

          {parts ? (
            <Card title={tx("seasonScoreTitle")}>
              <div className="flex flex-col gap-1">
                {scoreLines.map((line) => (
                  <div key={line.label} className="flex items-center justify-between gap-2 py-0.5 text-lc-ui-sm">
                    <span className="text-lc-fog">{line.label}</span>
                    <span className="lc-data text-lc-chalk">{format.number(line.value)}</span>
                  </div>
                ))}
                <div className="flex items-center justify-between gap-2 border-t border-lc-line pt-1.5 text-lc-ui-sm">
                  <span className="text-lc-slate">{tx("seasonScoreMult")}</span>
                  <span className="lc-data text-lc-fog">
                    <bdi>× {parts.mult}</bdi>
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 pt-1">
                  <span className="lc-row-label">{tx("seasonScoreTotal")}</span>
                  {/* ui-allow: text-arbitrary a figure sized as a stat value; the text roles stop at 14 px */}
                  <span className="lc-data text-[20px] text-lc-chalk">{format.number(parts.score)}</span>
                </div>
              </div>
            </Card>
          ) : null}
        </div>
      </div>
    </Modal>
  );
};

export const SeasonSummaryModal: React.FC<{
  open?: boolean;
  summary: Extract<CareerSummary, { kind: "season" }>;
  run: CareerRun | undefined;
  content?: CareerContent;
  playerName: string;
  playerCode: string;
  onContinue: () => void;
  onKeepRacing?: (target: CareerKeepRacing) => void;
}> = ({ open, summary, run, content, playerName, playerCode, onContinue, onKeepRacing }) => (
  <SeasonDebriefModal
    open={open}
    record={summary.end.record}
    outcome={summary.end.outcome}
    parts={summary.end.parts}
    alongside={summary.end.alongside}
    run={run}
    playerName={playerName}
    playerCode={playerCode}
    promotedTo={(run?.choices ?? []).map((id) => seriesById(id)).filter((x): x is CareerSeries => Boolean(x))}
    content={content}
    onKeepRacing={onKeepRacing}
    onContinue={onContinue}
  />
);

export const SeasonArchiveModal: React.FC<{
  open?: boolean;
  record: SeasonRecord;
  seasonNumber: number;
  run: CareerRun;
  playerName: string;
  playerCode: string;
  onClose: () => void;
}> = ({ open, record, seasonNumber, run, playerName, playerCode, onClose }) => {
  const series = seriesById(record.seriesId);
  // The series raced next (the season after this one), or the one under way
  const nextId = run.history[seasonNumber]?.seriesId ?? (seasonNumber === run.history.length ? run.season?.seriesId : undefined);
  const next = record.promoted && nextId ? seriesById(nextId) : undefined;
  const outcome: SeasonOutcomeKind = record.promoted
    ? series?.final
      ? "complete"
      : "promoted"
    : record.attempt >= MAX_ATTEMPTS
      ? "over"
      : "retry";

  return (
    <SeasonDebriefModal
      open={open}
      record={record}
      outcome={outcome}
      parts={record.archive?.parts ?? null}
      alongside={record.archive?.alongside ?? []}
      run={run}
      playerName={playerName}
      playerCode={playerCode}
      seasonNumber={seasonNumber}
      isArchive
      promotedTo={next ? [next] : undefined}
      onContinue={onClose}
    />
  );
};

/** A season opened from a list: `view` null closes it, and the last season stays drawn while it leaves */
export const SeasonArchiveDialog: React.FC<{
  view: { record: SeasonRecord; seasonNumber: number; run?: CareerRun } | null;
  run: CareerRun;
  playerName: string;
  playerCode: string;
  onClose: () => void;
}> = ({ view, run, playerName, playerCode, onClose }) => {
  const shown = useLatched(view);
  if (!shown) return null;
  return (
    <SeasonArchiveModal
      open={view !== null}
      record={shown.record}
      seasonNumber={shown.seasonNumber}
      run={shown.run ?? run}
      playerName={playerName}
      playerCode={playerCode}
      onClose={onClose}
    />
  );
};

// ---- Start Season Confirmation Modal (lists everything that locks)

export const StartSeasonConfirmModal: React.FC<{
  open: boolean;
  series: CareerSeries;
  season: SeasonState;
  onConfirm: () => void;
  onCancel: () => void;
}> = ({ open, series, season, onConfirm, onCancel }) => {
  const tx = useTranslations("menu.career");
  const format = useFormatter();
  const promo = promotionPlaces(series, season.race.gridSize);
  const bonus = mulliganBonus(season.settings.mulligans);

  return (
    <Modal
      open={open}
      onClose={onCancel}
      size="md"
      title={tx("startSeasonTitle")}
      subtitle={<span className="lc-hint">{seriesName(series, tx)}</span>}
      footer={
        <div className="flex items-center justify-end gap-2.5">
          <Button variant="ghost" size="md" onClick={onCancel}>
            {tx("close")}
          </Button>
          <Button variant="primary" size="md" icon={<Icon name="race" />} onClick={onConfirm} data-nav-default="">
            {tx("startSeasonConfirm")}
          </Button>
        </div>
      }
    >
      <p className="lc-body m-0">{tx("startSeasonLocksTitle")}</p>

      <div className="flex items-center gap-3">
        <div className="relative aspect-video w-24 shrink-0 overflow-hidden rounded-lc-nub border border-lc-line bg-lc-well p-1">
          <SeriesCarThumb carId={season.settings.car} />
        </div>
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="lc-hint">{tx("car")}</span>
          <span className="lc-row-label truncate">{carTitle(season.settings.car)}</span>
        </div>
      </div>

      <dl className="m-0 flex flex-col divide-y divide-lc-line border-y border-lc-line">
        <div className="flex flex-col gap-0.5 py-2.5">
          <div className="flex items-baseline justify-between gap-4">
            <dt className="lc-field-label">{tx("statRounds")}</dt>
            {/* ui-allow: text-arbitrary a figure sized as a stat value; the text roles stop at 14 px */}
            <dd className="lc-data m-0 text-[15px] text-lc-chalk">
              {tx("roundsCount", { count: season.settings.circuits.length })}
            </dd>
          </div>
          <dd className="lc-hint m-0">
            {season.settings.circuits.map((id) => trackLabel(id).name).join(", ")}
          </dd>
        </div>
        <div className="flex items-baseline justify-between gap-4 py-2.5">
          <dt className="lc-field-label">{tx("statPromotion")}</dt>
          {/* ui-allow: text-arbitrary a figure sized as a stat value; the text roles stop at 14 px */}
          <dd className="lc-data m-0 text-[15px] text-lc-chalk">
            {tx("topN", { place: promo })} · <span className="lc-hint font-normal">{tx("carsCount", { count: season.race.gridSize })}</span>
          </dd>
        </div>
        <div className="flex items-baseline justify-between gap-4 py-2.5">
          <dt className="lc-field-label">{tx("mulligans")}</dt>
          {/* ui-allow: text-arbitrary a figure sized as a stat value; the text roles stop at 14 px */}
          <dd className="lc-data m-0 text-[15px] text-lc-chalk">
            {season.settings.mulligans} ·{" "}
            <span className="lc-hint font-normal">
              {bonus > 0 ? tx("mulliganBonusBadge", { bonus: format.number(bonus) }) : tx("mulliganBonusNone")}
            </span>
          </dd>
        </div>
      </dl>

      <p className="lc-hint m-0">{tx("startSeasonNote")}</p>
    </Modal>
  );
};

// ---- Season Objectives Reveal Modal (shown immediately after starting a season)

export const ObjectivesRevealModal: React.FC<{
  open: boolean;
  series: CareerSeries;
  season: SeasonState;
  onContinue: () => void;
}> = ({ open, series, season, onContinue }) => {
  const tx = useTranslations("menu.career");
  const format = useFormatter();
  const promo = promotionPlaces(series, season.race.gridSize);

  return (
    <Modal
      open={open}
      onClose={onContinue}
      size="md"
      title={tx("objectivesRevealTitle")}
      subtitle={
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="info" size="sm">
            {seriesName(series, tx)}
          </Badge>
          <span className="lc-hint">{carTitle(season.settings.car)}</span>
          <span className="lc-hint">{tx("roundsCount", { count: season.settings.circuits.length })}</span>
        </div>
      }
      footer={
        <div className="flex items-center justify-end">
          <Button variant="primary" size="md" icon={<Icon name="race" />} onClick={onContinue} data-nav-default="">
            {tx("objectivesRevealContinue")}
          </Button>
        </div>
      }
    >
      <p className="lc-body m-0">{tx("objectivesRevealDesc")}</p>

      <ul className="m-0 flex list-none flex-col divide-y divide-lc-line border-y border-lc-line p-0">
        <li className="flex items-center justify-between gap-3 py-3">
          <div className="flex items-center gap-2.5">
            <Icon name="race" size="md" className="text-lc-gain" />
            <div className="flex flex-col gap-0.5">
              <span className="lc-hint">{tx("statPromotion")}</span>
              <span className="lc-row-label">{tx("promotionTarget", { place: promo })}</span>
            </div>
          </div>
        </li>
        {season.objectives.map((obj) => (
          <li key={obj.kind} className="flex items-center justify-between gap-3 py-3">
            <span className="text-lc-ui font-medium text-lc-chalk">
              {tx(`objective.${obj.kind}`, { target: obj.target })}
            </span>
            <span className="lc-data shrink-0 text-lc-ui-sm text-lc-info">
              {tx("objectivesRevealBonus", { points: format.number(2000) })}
            </span>
          </li>
        ))}
      </ul>
    </Modal>
  );
};

// ---- Pre-season Switch Series Modal

export const SwitchSeriesModal: React.FC<{
  open: boolean;
  choices: readonly string[];
  currentSeriesId: string;
  content: CareerContent;
  onSelect: (seriesId: string) => void;
  onClose: () => void;
}> = ({ open, choices, currentSeriesId, content, onSelect, onClose }) => {
  const tx = useTranslations("menu.career");
  const seriesList = choices.map((id) => seriesById(id)).filter((s): s is CareerSeries => Boolean(s));

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={tx("switchSeriesTitle")}
      subtitle={<span className="lc-body">{tx("switchSeriesDesc")}</span>}
      footer={
        <div className="flex justify-end">
          <Button variant="ghost" size="md" onClick={onClose}>
            {tx("close")}
          </Button>
        </div>
      }
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {seriesList.map((series) => {
          const sc = seriesContent(series, content);
          const carId = sc.cars[0] ?? series.cars[0];
          const isCurrent = series.id === currentSeriesId;
          const available = seriesAvailable(series, content);
          const leadTrackId = sc.calendar[0] ?? series.calendar[0];
          return (
            <MediaTile
              key={series.id}
              chosen={isCurrent}
              disabled={!available && !isCurrent}
              navDefault={!isCurrent && available}
              media={
                <span className="relative block size-full">
                  <SeriesCarThumb carId={carId} />
                  {leadTrackId ? (
                    <span
                      aria-hidden
                      className="pointer-events-none absolute end-2 bottom-2 flex items-center justify-center rounded-lc-nub border border-white/10 bg-lc-void/75 px-2 py-1"
                    >
                      <CareerCircuitOutline trackId={leadTrackId} className="h-9 w-14" strokeClassName="stroke-lc-chalk/85" />
                    </span>
                  ) : null}
                </span>
              }
              title={seriesName(series, tx)}
              meta={tx("seriesPreviewMeta", {
                rounds: sc.calendar.length,
                promote: series.promoteTop,
                grid: series.grid,
              })}
              overlay={
                isCurrent ? (
                  <Badge tone="info" variant="solid" size="sm">
                    {tx("ladderCurrent")}
                  </Badge>
                ) : !available ? (
                  <Badge tone="neutral" variant="solid" size="sm" icon="time">
                    {tx("notInThisVersion")}
                  </Badge>
                ) : (
                  <Badge tone="neutral" variant="solid" size="sm">
                    {tx("ladderOpen")}
                  </Badge>
                )
              }
              onSelect={() => {
                if (!available) return;
                if (!isCurrent) onSelect(series.id);
                onClose();
              }}
            />
          );
        })}
      </div>
    </Modal>
  );
};

// ---- Unfinished Round Dialog (ConfirmDialog-style choice)

/**
 * The round left unfinished: retire from it, or spend a mulligan on it. On the kit's Overlay (scrim, focus trap, the
 * enter and exit motion); nothing dismisses it but its two buttons, so a stray Esc, B or press on the scrim neither
 * retires nor spends a mulligan. `open` keeps it drawn through its exit when the caller leaves it mounted.
 */
export const UnfinishedRoundDialog: React.FC<{
  open?: boolean;
  mulligansLeft: number;
  onResolve: (useMulligan: boolean) => void;
}> = ({ open = true, mulligansLeft, onResolve }) => {
  const tx = useTranslations("menu.career");
  const titleId = useId();
  const bodyId = useId();
  const canMulligan = mulligansLeft > 0;

  return (
    <Overlay
      open={open}
      // Require an explicit choice
      onDismiss={() => {}}
      dismissOnBackdrop={false}
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      className="lc-glass flex w-full max-w-[32rem] [backdrop-filter:none] flex-col gap-4 rounded-lc-sheet p-6 text-lc-chalk shadow-lc-sheet phone:p-5"
    >
      <div className="flex items-start gap-3">
        <span aria-hidden className={cx("mt-px inline-flex shrink-0 [&_svg]:size-6", canMulligan ? "text-lc-caution" : "text-lc-crimson")}>
          <Icon name="warning" />
        </span>
        <div className="flex min-w-0 flex-col gap-2">
          {/* ui-allow: text-arbitrary a dialog's question at the size of the kit's ConfirmDialog title */}
          <h2 id={titleId} className="lc-h3 text-[20px]">
            {tx("unfinishedTitle")}
          </h2>
          <p id={bodyId} className="lc-body m-0">
            {canMulligan ? tx("unfinishedBodyWithMulligans") : tx("unfinishedBodyNoMulligans")}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
        <Button variant="danger" size="md" onClick={() => onResolve(false)} data-nav-default={canMulligan ? undefined : ""}>
          {tx("retireRound")}
        </Button>
        {canMulligan ? (
          <Button variant="primary" size="md" onClick={() => onResolve(true)} data-nav-default="">
            {tx("useMulligan", { count: mulligansLeft })}
          </Button>
        ) : null}
      </div>
    </Overlay>
  );
};

// ---- Pre-season Circuit Picker Modal

export const CircuitPickerModal: React.FC<{
  open: boolean;
  available: readonly string[];
  initial: readonly string[];
  needed: number;
  onApply: (circuits: string[]) => void;
  onClose: () => void;
}> = ({ open, available, initial, needed, onApply, onClose }) => {
  const tx = useTranslations("menu.career");
  const [selected, setSelected] = useState<string[]>([...initial]);

  useEffect(() => {
    if (open) setSelected([...initial]);
  }, [open, initial]);

  const toggle = (id: string) => {
    setSelected((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= needed) return prev;
      return [...prev, id];
    });
  };

  const exact = selected.length === needed;

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={tx("circuitPickerTitle")}
      subtitle={
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="lc-body">{tx("circuitPickerSubtitle", { needed })}</span>
            <Badge tone={exact ? "good" : "warn"} size="sm">
              {tx("circuitPickerCount", { selected: selected.length, needed })}
            </Badge>
          </div>
          {exact ? <span className="lc-hint">{tx("circuitPickerFullHint")}</span> : null}
        </div>
      }
      footer={
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Button variant="ghost" size="sm" icon={<Icon name="reset" />} onClick={() => setSelected(available.slice(0, needed))}>
            {tx("circuitPickerReset")}
          </Button>
          <Button
            variant="primary"
            size="md"
            disabledReason={exact ? undefined : tx("circuitPickerNeedExact", { needed })}
            onClick={() => {
              onApply(selected);
              onClose();
            }}
            data-nav-default=""
          >
            {tx("circuitPickerApply")}
          </Button>
        </div>
      }
    >
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {available.map((trackId) => {
          const idx = selected.indexOf(trackId);
          const chosen = idx >= 0;
          const info = trackLabel(trackId);
          const full = !chosen && selected.length >= needed;
          return (
            <button
              key={trackId}
              type="button"
              aria-pressed={chosen}
              aria-disabled={full || undefined}
              data-own-ring=""
              onPointerEnter={focusOnHover}
              onClick={() => {
                if (!full) toggle(trackId);
              }}
              className={cx(
                "group relative flex min-h-26 flex-col gap-2 rounded-lc-tile border-[1.5px] p-3 text-start",
                full ? "cursor-not-allowed opacity-45" : "cursor-pointer",
                MOTION,
                chosen ? CHOSEN_TILE : IDLE_TILE,
                CURSOR_TILE,
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-lc-ui leading-snug font-semibold text-lc-chalk">{info.name}</span>
                  <span className="lc-hint">{info.layout || info.country}</span>
                </div>
                {chosen ? (
                  <Badge tone="good" variant="solid" size="sm">
                    {tx("roundTag", { round: idx + 1 })}
                  </Badge>
                ) : null}
              </div>
              <div className="mt-auto flex items-center justify-between gap-2">
                <span className="lc-mono text-lc-caption text-lc-slate"><bdi>{(info.lengthM / 1000).toFixed(2)} km</bdi></span>
                <CareerCircuitOutline trackId={trackId} className="h-9 w-16 shrink-0" strokeClassName={chosen ? "stroke-lc-chalk" : "stroke-lc-slate"} />
              </div>
            </button>
          );
        })}
      </div>
    </Modal>
  );
};

// ---- Mid-season Race Settings Modal

export const RaceSettingsModal: React.FC<{
  open: boolean;
  series: CareerSeries;
  season: SeasonState;
  warnQualifyingOff?: boolean;
  onChange: (patch: RaceSettingsPatch) => void;
  onClose: () => void;
}> = ({ open, series, season, warnQualifyingOff, onChange, onClose }) => {
  const tx = useTranslations("menu.career");
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      title={tx("raceSettingsModalTitle")}
      headerAction={<MultiplierBadge season={season} series={series} />}
      footer={
        <div className="flex justify-end">
          <Button variant="primary" size="md" onClick={onClose} data-nav-default="">
            {tx("continue")}
          </Button>
        </div>
      }
    >
      <RaceSettingsFields
        series={series}
        season={season}
        started
        warnQualifyingOff={warnQualifyingOff}
        onChange={onChange}
      />
    </Modal>
  );
};

// ---- Series Detail Content (shared by Ladder docked side drawer and mobile Modal)

export const SeriesDetailContent: React.FC<{
  series: CareerSeries;
  content: CareerContent;
  run: CareerRun;
  compact?: boolean;
  onOpenRecord?: (record: SeasonRecord, seasonNumber: number) => void;
}> = ({ series, content, run, compact, onOpenRecord }) => {
  const tx = useTranslations("menu.career");
  const format = useFormatter();

  const resolved = useMemo(() => seriesContent(series, content), [series, content]);

  const isCurrent = run.season?.seriesId === series.id;
  const liveSeason = isCurrent ? run.season : null;

  // Find the player's latest (preferring promoted) completed record for this series
  const historyMatch = useMemo(() => {
    let best: { record: SeasonRecord; seasonNumber: number } | null = null;
    run.history.forEach((rec, idx) => {
      if (rec.seriesId !== series.id) return;
      if (!best || (rec.promoted && !best.record.promoted) || rec.endedAt >= best.record.endedAt) {
        best = { record: rec, seasonNumber: idx + 1 };
      }
    });
    return best as { record: SeasonRecord; seasonNumber: number } | null;
  }, [run.history, series.id]);

  const liveStats = useMemo(() => {
    if (!liveSeason) return null;
    const total = liveSeason.settings.circuits.length;
    const raced = liveSeason.rounds.filter((r) => r !== null).length;
    const nextIdx = nextRound(liveSeason);
    const mulligansLeft = Math.max(0, liveSeason.settings.mulligans - liveSeason.mulligansUsed);
    if (!liveSeason.started) {
      return {
        started: false as const,
        total,
        raced: 0,
        nextIdx: null,
        mulligansLeft,
        mulligansTotal: liveSeason.settings.mulligans,
        attempt: liveSeason.attempt,
        promo: promotionPlaces(series, liveSeason.race.gridSize),
      };
    }
    const standings = seasonStandings(liveSeason);
    const myIdx = standings.findIndex((r) => r.who === "me");
    const myPlace = myIdx >= 0 ? myIdx + 1 : liveSeason.race.gridSize;
    const promo = promotionPlaces(series, liveSeason.race.gridSize);
    return {
      started: true as const,
      anyRaced: raced > 0,
      myPlace,
      onPace: myPlace <= promo,
      total,
      raced,
      nextIdx,
      mulligansLeft,
      mulligansTotal: liveSeason.settings.mulligans,
      attempt: liveSeason.attempt,
      promo,
    };
  }, [liveSeason, series]);

  const pitRules = RACE_LENGTHS.filter((l) => (series.stops?.[l] ?? 0) > 0).map((l) => ({
    length: raceLengthLabel(l, tx),
    stops: series.stops![l]!,
  }));

  const nextNames = series.next
    .map((id) => seriesById(id))
    .filter((s): s is CareerSeries => Boolean(s))
    .map((s) => seriesName(s, tx));

  const unavailable = !seriesAvailable(series, content);

  return (
    <div className="flex min-w-0 flex-col gap-3.5">
      {unavailable ? (
        <Well role="note" className="flex items-start gap-2.5 px-3.5 py-3">
          <Icon name="time" size="sm" className="mt-0.5 shrink-0 text-lc-slate" />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-lc-ui font-semibold text-lc-chalk">{tx("notInThisVersion")}</span>
            <span className="lc-hint">{tx("seriesUnavailableBody")}</span>
          </span>
        </Well>
      ) : null}
      {/* Live season status when inspecting current series */}
      {liveSeason && liveStats ? (
        <Card
          title={tx("ladderLiveSeason")}
          action={
            liveStats.started ? (
              liveStats.anyRaced ? (
                <Badge tone={liveStats.onPace ? "good" : "warn"} size="sm" icon={liveStats.onPace ? "success" : "warning"}>
                  {liveStats.onPace ? tx("promotionOnPace") : tx("promotionAtRisk")}
                </Badge>
              ) : (
                <Badge tone="info" size="sm">
                  {tx("promotionBeforeStart")}
                </Badge>
              )
            ) : (
              <Badge tone="warn" size="sm">
                {tx("preseasonBadge")}
              </Badge>
            )
          }
          bodyClassName="flex flex-col gap-2.5"
        >
          <div className="grid grid-cols-2 gap-2">
            <StatTile
              label={tx("ladderCurrentPlace")}
              value={liveStats.started && liveStats.anyRaced ? `P${liveStats.myPlace}` : tx("unranked")}
              sub={tx("topN", { place: liveStats.promo })}
            />
            <StatTile
              label={tx("ladderRound")}
              value={liveStats.started ? `${liveStats.raced}/${liveStats.total}` : tx("preseasonBadge")}
              sub={tx("attemptBadge", { attempt: liveStats.attempt, max: MAX_ATTEMPTS })}
            />
          </div>

          <Well className="flex items-center justify-between gap-2 px-3 py-2">
            <span className="lc-hint">{tx("ladderMulligans")}</span>
            <div className="flex items-center gap-1.5">
              <span className="lc-mono text-lc-caption font-bold text-lc-chalk">
                {liveStats.mulligansLeft}/{liveStats.mulligansTotal}
              </span>
              {liveStats.mulligansTotal > 0 ? (
                <div className="flex items-center gap-1" aria-hidden>
                  {Array.from({ length: liveStats.mulligansTotal }, (_, i) => (
                    <span
                      key={i}
                      className={cx(
                        "size-2 rounded-full",
                        i < liveStats.mulligansLeft ? "bg-lc-chalk" : "bg-lc-line",
                      )}
                    />
                  ))}
                </div>
              ) : null}
            </div>
          </Well>
        </Card>
      ) : null}

      {/* Completed record when inspecting a done series */}
      {!liveSeason && historyMatch ? (
        <Card
          title={tx("ladderYourRecord")}
          action={
            <Badge
              tone={historyMatch.record.promoted ? "good" : "bad"}
              size="sm"
              icon={historyMatch.record.promoted ? "success" : "error"}
            >
              {historyMatch.record.promoted ? tx("historyPromoted") : tx("historyMissed")}
            </Badge>
          }
          bodyClassName="flex flex-col gap-2.5"
        >
          <div className="grid grid-cols-2 gap-2">
            <StatTile
              label={tx("colPos")}
              value={`P${historyMatch.record.position}`}
              sub={tx("historyPoints", { points: format.number(historyMatch.record.points) })}
            />
            <StatTile
              label={tx("statScore")}
              value={format.number(historyMatch.record.score)}
              sub={tx("historyWinsPodiums", {
                wins: historyMatch.record.wins,
                podiums: historyMatch.record.podiums,
              })}
            />
          </div>
          <Well className="flex items-center gap-2.5 px-3 py-2">
            <div className="relative aspect-video w-16 shrink-0 overflow-hidden rounded-lc-nub bg-lc-carbon">
              <SeriesCarThumb carId={historyMatch.record.car} />
            </div>
            <div className="flex min-w-0 flex-col">
              <span className="truncate text-lc-ui-sm font-semibold text-lc-chalk">{carTitle(historyMatch.record.car)}</span>
              <span className="lc-hint">
                {tx("seasonNumber", { season: historyMatch.seasonNumber })} · {tx("historyObjectives", { done: historyMatch.record.objectivesDone, total: historyMatch.record.objectivesTotal })}
              </span>
            </div>
          </Well>
          {onOpenRecord ? (
            <Button
              variant="secondary"
              size="sm"
              icon={<Icon name="next" />}
              onClick={() => onOpenRecord(historyMatch.record, historyMatch.seasonNumber)}
            >
              {tx("ladderViewSummary")}
            </Button>
          ) : null}
        </Card>
      ) : null}

      {/* Series specs */}
      <div className={cx("grid grid-cols-2 gap-2", compact ? undefined : "sm:grid-cols-4")}>
        <StatTile label={tx("statGrid")} value={tx("carsCount", { count: series.grid })} />
        <StatTile label={tx("statPromotion")} value={tx("topN", { place: series.promoteTop })} />
        <StatTile label={tx("statDistance")} value={tx("kmValue", { km: series.raceKm })} />
        <StatTile label={tx("statRounds")} value={resolved.calendar.length} />
      </div>

      <Card title={tx("seriesDetailCars")}>
        {resolved.cars.length === 0 ? <p className="lc-hint m-0">{tx("unavailableSeries")}</p> : null}
        <div className={cx("grid grid-cols-1 gap-2.5", !compact && resolved.cars.length > 1 ? "sm:grid-cols-2" : undefined)}>
          {resolved.cars.map((carId) => (
            <Well key={carId} className="flex items-center gap-3 p-2.5">
              <div className="relative aspect-video w-24 shrink-0 overflow-hidden rounded-lc-nub bg-lc-carbon">
                <SeriesCarThumb carId={carId} />
              </div>
              <span className="lc-row-label min-w-0 truncate text-lc-ui">{carTitle(carId)}</span>
            </Well>
          ))}
        </div>
      </Card>

      <div className={cx("grid grid-cols-1 gap-3.5", compact ? undefined : "sm:grid-cols-2")}>
        <Card title={tx("seriesDetailCalendar")}>
          <div className="flex flex-col gap-1.5">
            {resolved.calendar.map((trackId, idx) => {
              const info = trackLabel(trackId);
              return (
                <div key={trackId} className="flex items-center justify-between gap-2 py-0.5 text-lc-ui-sm">
                  <span className="min-w-0 truncate text-lc-chalk">
                    <span className="lc-mono me-2 text-lc-slate">{idx + 1}.</span>
                    {info.full}
                  </span>
                  <span className="lc-mono shrink-0 text-lc-caption text-lc-slate"><bdi>{(info.lengthM / 1000).toFixed(2)} km</bdi></span>
                </div>
              );
            })}
          </div>
        </Card>

        <div className="flex flex-col gap-3.5">
          <Card title={tx("seriesDetailPitRules")}>
            {pitRules.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {pitRules.map((p) => (
                  <Badge key={p.length} tone="warn" size="md" icon="pitLane">
                    {p.length}: {tx("stopsCount", { count: p.stops })}
                  </Badge>
                ))}
              </div>
            ) : (
              <p className="lc-body m-0">{tx("seriesDetailPitNone")}</p>
            )}
          </Card>

          <Card title={tx("seriesDetailNext")}>
            {series.final || nextNames.length === 0 ? (
              <p className="lc-body m-0">{tx("seriesDetailFinal")}</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {nextNames.map((n) => (
                  <Badge key={n} tone="info" size="md">
                    {n}
                  </Badge>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
};

// ---- Series Detail Modal (used on phones / narrow screens from Ladder)

export const SeriesDetailModal: React.FC<{
  series: CareerSeries | null;
  content: CareerContent;
  run: CareerRun;
  canChoose: boolean;
  isSwitch: boolean;
  onChoose: (seriesId: string) => void;
  onOpenRecord?: (record: SeasonRecord, seasonNumber: number) => void;
  onClose: () => void;
}> = ({ series: asked, content, run, canChoose, isSwitch, onChoose, onOpenRecord, onClose }) => {
  const tx = useTranslations("menu.career");
  // Drawn as it was while it leaves
  const series = useLatched(asked);

  if (!series) return null;

  return (
    <Modal
      open={asked !== null}
      onClose={onClose}
      size="lg"
      title={seriesName(series, tx)}
      subtitle={
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="neutral" size="sm">
            {tx(`discipline.${series.discipline}`)}
          </Badge>
          <Badge tone="info" size="sm">
            {tx("tierHeading", { tier: series.tier + 1 })}
          </Badge>
        </div>
      }
      footer={
        canChoose ? (
          <div className="flex items-center justify-end gap-3">
            <Button variant="ghost" size="md" onClick={onClose}>
              {tx("close")}
            </Button>
            <Button
              variant="primary"
              size="md"
              icon={<Icon name="race" />}
              onClick={() => {
                onChoose(series.id);
                onClose();
              }}
              data-nav-default=""
            >
              {isSwitch ? tx("ladderSwitchSeries") : tx("raceThisSeries")}
            </Button>
          </div>
        ) : undefined
      }
    >
      <SeriesDetailContent
        series={series}
        content={content}
        run={run}
        onOpenRecord={onOpenRecord}
      />
    </Modal>
  );
};
