"use client";

import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useFormatter, useTranslations } from "use-intl/react";
import {
  SEASON_LENGTHS,
  roundsFor,
  seriesById,
  seriesContent,
  type CareerContent,
  type CareerSeries,
  type SeasonLength,
} from "@/lib/career/ladder";
import {
  MAX_ATTEMPTS,
  MAX_MULLIGANS,
  driveBlockOf,
  seasonCalibration,
  mulliganBonus,
  nextRound,
  objectiveProgress,
  roundConditions,
  seasonStandings,
  type CareerRun,
  type DriveBlock,
  type RaceSettingsPatch,
  type SeasonSettings,
  type SeasonState,
} from "@/lib/career/career-state";
import { trackDefaultTimeOfDay } from "@/lib/track-registry";
import type { TimeOfDayId, WeatherPresetId } from "@/lib/sim/weather";
import type { CareerKeepRacing, CareerSummary } from "./career-screen-types";
import type { RetryOffer } from "./career-record";
import { useLatched } from "./use-latched";
import { focusOnHover } from "@/components/menu/useFocusNav";
import {
  Button,
  Card,
  EmptyState,
  MediaTile,
  Meter,
  Modal,
  OptionTile,
  OptionTileGroup,
  Segmented,
  SettingRow,
  ScreenTransition,
  Stepper,
  Tabs,
  Tooltip,
  Well,
  cx,
  exitDelay,
} from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { PositionBadge } from "@/components/ui/badges";
import { Icon, Trend, type IconName } from "@/components/ui/icons";
import { CURSOR_TILE, IDLE_TILE, MOTION } from "@/components/ui/styles";
import {
  CareerCircuitOutline,
  CareerPathStrip,
  MultiplierBadge,
  ObjectiveRow,
  RaceSettingsFields,
  SeriesCarThumb,
  StandingsTable,
  StatTile,
  aiLevelLabel,
  carTitle,
  hasCarName,
  damageLevelLabel,
  driverDisplay,
  raceLengthLabel,
  seriesName,
  trackLabel,
} from "./career-ui";
import {
  CircuitPickerModal,
  ObjectivesRevealModal,
  RaceSettingsModal,
  StartSeasonConfirmModal,
  SwitchSeriesModal,
} from "./CareerModals";
import { TestDayStrip } from "./TestDayStrip";
import { RoundDebrief } from "./RoundDebrief";
import { KeepRacingLinks } from "./KeepRacingLinks";
import {
  keepRacingTarget,
  playerSeasonStats,
  promotionStatus,
  raceBriefing,
  roundScoreView,
  seasonOfRound,
  seasonScoreSoFar,
  seasonUpTo,
} from "./career-view";

export type SeasonView = "next" | "schedule" | "standings" | "scoring";
export const SEASON_VIEWS: readonly SeasonView[] = ["next", "schedule", "standings", "scoring"];

type RaceSummary = Extract<CareerSummary, { kind: "race" }>;

const lapLengthM = (trackId: string) => trackLabel(trackId).lengthM;
const nightCircuit = (trackId: string) => trackDefaultTimeOfDay(trackId) === "night";
const camel = (id: string) => id.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const WEATHER_ICON: Record<WeatherPresetId, IconName> = {
  clear: "weatherClear",
  overcast: "weatherCloud",
  light_rain: "weatherDrizzle",
  heavy_rain: "weatherRain",
  drying: "weatherDrying",
  dynamic: "weatherStorm",
};

/** Weather and time of day as the game names them elsewhere (game.json) */
function useConditionLabels() {
  const tg = useTranslations("game");
  return {
    weather: (w: WeatherPresetId) => tg(`weather.${camel(w)}` as "weather.clear"),
    time: (t: TimeOfDayId) => tg(`timeOfDay.${camel(t)}` as "timeOfDay.noon"),
  };
}

/**
 * The Season tab: the race just run (Advance or Retry) while one waits; otherwise the season's four views (Next race,
 * Schedule, Standings, Scoring); between seasons the next series' choice; at a career's end its result. The career's
 * rules stay in src/lib/career/: every change goes through the handlers, which call them
 */
export const CareerSeasonTab: React.FC<{
  run: CareerRun;
  content: CareerContent;
  playerName: string;
  playerCode: string;
  view: SeasonView;
  onView: (view: SeasonView) => void;
  /** The race just run in this career, waiting for Advance */
  raceDone: RaceSummary | null;
  objectivesReveal?: boolean;
  onDismissObjectivesReveal?: () => void;
  onUpdateSeasonSettings: (patch: Partial<SeasonSettings>) => void;
  onUpdateRaceSettings: (patch: RaceSettingsPatch) => void;
  onStartSeason: () => void;
  onChooseSeries: (seriesId: string) => void;
  onRaceNext: () => void;
  onTestDay: () => void;
  onOpenLadder: () => void;
  onOpenHistory: () => void;
  onBackToHome: () => void;
  onAdvance: () => void;
  /** Race the round just run again on a mulligan, and what it costs (career-record.ts; absent or null: not offered) */
  onRetryRound?: () => void;
  retryOffer?: RetryOffer | null;
  /** A round or test day of this run the game just refused to start, and why (useCareerDrive.ts `driveRefused`) */
  driveRefused?: DriveBlock | null;
  onKeepRacing?: (target: CareerKeepRacing) => void;
}> = (props) => {
  const { run, content, view, onView, raceDone } = props;
  const tx = useTranslations("menu.career");
  const viewsRef = useRef<HTMLDivElement>(null);
  // A strip that scrolls (phone width, a long language) brings the view shown into sight, on opening and on a switch
  useLayoutEffect(() => {
    const show = () => {
      const strip = viewsRef.current?.querySelector<HTMLElement>("[role=tablist]");
      const tab = strip?.querySelector<HTMLElement>(`[data-tab-id="${view}"]`);
      if (!strip || !tab || strip.scrollWidth <= strip.clientWidth) return;
      const s = strip.getBoundingClientRect();
      const t = tab.getBoundingClientRect();
      if (t.left < s.left) strip.scrollLeft -= s.left - t.left + 24;
      else if (t.right > s.right) strip.scrollLeft += t.right - s.right + 24;
    };
    show();
    // Measured before the display font arrived, the widths are the fallback's
    let live = true;
    document.fonts?.ready.then(() => {
      if (live) show();
    });
    return () => {
      live = false;
    };
  }, [view, raceDone]);

  if (raceDone) {
    return <RaceDoneView {...props} summary={raceDone} />;
  }

  const season = run.season;
  const series = season ? seriesById(season.seriesId) : undefined;
  if (season && series) {
    return (
      <div className="flex min-w-0 flex-col gap-3 short:gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          {/* Phones: the four views on one row in a smaller type (past that the strip scrolls, the view shown kept in sight) */}
          <div ref={viewsRef} className="w-full sm:w-fit phone:[&_[role=tab]]:px-2.5 phone:[&_[role=tab]]:text-lc-caption">
            <Tabs
              aria-label={tx("seasonViewsLabel")}
              navZone="career-season-views"
              size="sm"
              tabs={SEASON_VIEWS.map((id) => ({ id, label: tx(`seasonView.${id}`) }))}
              value={view}
              onChange={onView}
            />
          </div>
          <CareerPathStrip run={run} currentSeries={series} content={content} onOpenLadder={props.onOpenLadder} className="min-w-[16rem] flex-1" />
        </div>
        {/* A view change slides in from its tab's side */}
        <ScreenTransition id={view} direction="lateral" index={SEASON_VIEWS.indexOf(view)} layerClassName="flex min-w-0 flex-col">
          {view === "next" ? (
            season.started ? (
              <RaceWeekView {...props} season={season} series={series} />
            ) : (
              <PreSeasonView {...props} season={season} series={series} />
            )
          ) : view === "schedule" ? (
            <ScheduleView {...props} season={season} series={series} />
          ) : view === "standings" ? (
            <StandingsView {...props} season={season} series={series} />
          ) : (
            <ScoringView {...props} season={season} series={series} />
          )}
        </ScreenTransition>
        <ObjectivesRevealModal
          open={Boolean(props.objectivesReveal && season.started && season.objectives.length > 0)}
          series={series}
          season={season}
          onContinue={() => props.onDismissObjectivesReveal?.()}
        />
      </div>
    );
  }

  if (run.choices.length > 0) return <ChooseNextSeriesView {...props} />;
  return <CareerEndView {...props} />;
};

type TabProps = React.ComponentProps<typeof CareerSeasonTab>;
type SeasonProps = TabProps & { season: SeasonState; series: CareerSeries };

// ---- Race done

const RaceDoneView: React.FC<TabProps & { summary: RaceSummary }> = ({
  run,
  summary,
  playerName,
  playerCode,
  onAdvance,
  onRetryRound,
  retryOffer,
}) => {
  const tx = useTranslations("menu.career");
  const format = useFormatter();
  const series = seriesById(summary.seriesId);
  const season = useMemo(() => seasonOfRound(run, summary.seriesId), [run, summary.seriesId]);
  // Retry (scoring version 2): offered while the round is the season's latest (career-record.ts `retryOfferOf`)
  const retry = retryOffer && retryOffer.runId === run.id && retryOffer.roundIndex === summary.roundIndex ? retryOffer : null;
  const canRetry = Boolean(onRetryRound && retry && retry.left > 0);
  const factor = (n: number) => format.number(n, { maximumFractionDigits: 4 });
  const step = summary.adaptive;

  // Adaptive AI's step after this race (career-record.ts: the field's skill before it and for the next round)
  const stepTag = step ? (
    <Tooltip content={tx("adaptiveStep", { dir: step.to > step.from ? "up" : step.to < step.from ? "down" : "same", from: step.from, to: step.to })}>
      <span className="inline-flex">
        <Badge tone="neutral" size="sm">
          <span className="inline-flex items-center gap-1">
            {tx("briefAdaptive", { skill: step.to })}
            <Trend direction={step.to > step.from ? "up" : step.to < step.from ? "down" : "level"} colored />
          </span>
        </Badge>
      </span>
    </Tooltip>
  ) : null;
  const retryCost = retry && retry.left > 0 ? tx("retryCost", { left: retry.left, factor: factor(retry.factorAfter), retries: retry.retries + 1 }) : undefined;
  const actions = (
    <>
      {onRetryRound && retry ? (
        <span className="flex flex-wrap items-center gap-1.5">
          {/* What a retry costs, over the button and its two tags (a pad's cursor on the button shows it too) */}
          <Tooltip content={retryCost}>
            <Button
              variant="secondary"
              size="md"
              icon={<Icon name="restart" />}
              disabled={!canRetry}
              disabledReason={canRetry ? undefined : tx("retryNone")}
              onClick={onRetryRound}
            >
              {tx("retryRound")}
            </Button>
          </Tooltip>
          {canRetry ? (
            <Tooltip content={retryCost} describe={false}>
              <span className="inline-flex flex-wrap items-center gap-1.5">
                <Badge tone="neutral" size="sm">
                  {tx("mulligansLeft", { left: retry.left, total: Math.max(retry.left, season?.settings.mulligans ?? 0) })}
                </Badge>
                <Badge tone="warn" size="sm">
                  <bdi>×{factor(retry.factorAfter)}</bdi>
                </Badge>
              </span>
            </Tooltip>
          ) : null}
        </span>
      ) : null}
      <Button variant="primary" size="lg" icon={<Icon name="next" className="rtl:-scale-x-100" />} onClick={onAdvance} data-nav-default="">
        {tx("advance")}
      </Button>
    </>
  );

  return (
    <section className="lc-glass rounded-lc-card p-4 phone:p-3.5 short:p-3">
      <RoundDebrief
        run={run}
        series={series}
        roundIndex={summary.roundIndex}
        rounds={summary.rounds}
        result={summary.result}
        before={summary.before}
        after={summary.after}
        promotion={summary.promotion}
        season={season}
        playerName={playerName}
        playerCode={playerCode}
        tags={stepTag}
        actions={actions}
      />
    </section>
  );
};

// ---- Pre-season

const PreSeasonView: React.FC<SeasonProps> = ({
  run,
  season,
  series,
  content,
  onUpdateSeasonSettings,
  onUpdateRaceSettings,
  onStartSeason,
  onChooseSeries,
  onTestDay,
  driveRefused,
}) => {
  const tx = useTranslations("menu.career");
  const format = useFormatter();
  const [confirmStart, setConfirmStart] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [switchOpen, setSwitchOpen] = useState(false);

  const avail = useMemo(() => seriesContent(series, content), [series, content]);
  const status = promotionStatus(season, series);
  const requiredStops = series.stops?.[season.race.raceLength] ?? 0;
  const seasonNum = run.history.length + 1;
  const neededRounds = roundsFor(season.settings.length, avail.calendar.length);
  const liveMulliganBonus = mulliganBonus(season.settings.mulligans);
  const canSwitchSeries = run.choices.filter((id) => id !== season.seriesId).length > 0;
  const missingCar = driveBlockOf(run, content)?.car ?? null;
  const cal = seasonCalibration(season);

  const lengthLabel = (len: SeasonLength) => {
    const label = len === "short" ? tx("lengthShort") : len === "medium" ? tx("lengthMedium") : len === "long" ? tx("lengthLong") : tx("lengthFull");
    return tx("lengthWithRounds", { label, rounds: roundsFor(len, avail.calendar.length) });
  };

  return (
    <div className="flex min-w-0 flex-col gap-3 short:gap-2">
      <section className="lc-glass relative flex flex-col gap-3 overflow-hidden rounded-lc-card p-4 phone:p-3.5 short:gap-2 short:p-3">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(240px,0.75fr)] short:gap-3">
          <div className="flex min-w-0 flex-col gap-3 short:gap-2">
            <div className="flex flex-col gap-1.5 short:gap-1">
              {/* ui-allow: text-arbitrary a display heading stepped down for a short screen or a long name */}
              <h2 className="lc-h2 m-0 text-lc-chalk short:text-[22px]">{seriesName(series, tx)}</h2>
              <div className="flex flex-wrap items-center gap-2">
                <span className="lc-body">{carTitle(season.settings.car)}</span>
                <Badge tone="warn" size="sm">
                  {tx("preseasonBadge")}
                </Badge>
                <Badge tone="neutral" size="sm">
                  {tx("seasonNumber", { season: seasonNum })}
                </Badge>
                {season.attempt > 1 ? (
                  <Badge tone="bad" size="sm">
                    {tx("attemptBadge", { attempt: season.attempt, max: MAX_ATTEMPTS })}
                  </Badge>
                ) : null}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 short:gap-2">
              <StatTile label={tx("statRounds")} value={season.settings.circuits.length} />
              <StatTile label={tx("statPromotion")} value={tx("topN", { place: status.cut })} />
              <StatTile label={tx("statPitStops")} value={tx("stopsCount", { count: requiredStops })} />
              <StatTile label={tx("statGrid")} value={tx("carsCount", { count: season.race.gridSize })} />
            </div>

            {missingCar ? (
              <CarMissingNote car={missingCar} seriesTitle={seriesName(series, tx)} canPick={avail.cars.length > 0} refused={Boolean(driveRefused)} />
            ) : null}

            <div className="mt-auto flex flex-wrap items-center gap-2.5">
              <Button
                variant="primary"
                size="lg"
                icon={<Icon name="race" />}
                onClick={() => setConfirmStart(true)}
                disabled={Boolean(missingCar)}
                data-nav-default=""
              >
                {tx("startSeason")}
              </Button>
              {canSwitchSeries ? (
                <Button variant="ghost" size="md" icon={<Icon name="browse" />} onClick={() => setSwitchOpen(true)}>
                  {tx("switchSeries")}
                </Button>
              ) : null}
            </div>
          </div>

          <div className="relative min-h-40 w-full overflow-hidden rounded-lc-tile border border-lc-line bg-lc-well max-lg:aspect-video short:hidden">
            <div className="absolute inset-3">
              <SeriesCarThumb carId={season.settings.car} />
            </div>
          </div>
        </div>

        {missingCar ? null : <TestDayStrip season={season} onTestDay={onTestDay} calibration={cal?.adaptive ? cal.state : undefined} />}
      </section>

      <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-2">
        <Card title={tx("seasonSettings")}>
          {avail.cars.length > 1 || (missingCar && avail.cars.length > 0) ? (
            <SettingRow label={tx("car")} stacked>
              <OptionTileGroup columns={2} aria-label={tx("car")} className="w-full">
                {avail.cars.map((carId) => (
                  <OptionTile
                    key={carId}
                    checked={season.settings.car === carId}
                    title={carTitle(carId)}
                    media={
                      <span className="relative block aspect-video w-full overflow-hidden rounded-lc-nub bg-lc-well p-2">
                        <SeriesCarThumb carId={carId} />
                      </span>
                    }
                    onSelect={() => onUpdateSeasonSettings({ car: carId })}
                  />
                ))}
              </OptionTileGroup>
            </SettingRow>
          ) : null}

          <SettingRow label={tx("seasonLength")} className="flex-wrap">
            <Segmented
              size="sm"
              options={SEASON_LENGTHS.map((id) => ({ id, label: lengthLabel(id) }))}
              value={season.settings.length}
              onChange={(length) => onUpdateSeasonSettings({ length })}
            />
          </SettingRow>

          <SettingRow label={tx("circuits")} stacked>
            <div className="flex w-full flex-wrap items-center gap-1.5">
              {season.settings.circuits.map((trackId, idx) => (
                <Badge key={trackId} tone="neutral" size="md">
                  {tx("roundTag", { round: idx + 1 })} · {trackLabel(trackId).name}
                </Badge>
              ))}
              <Button variant="secondary" size="sm" icon={<Icon name="circuit" />} onClick={() => setPickerOpen(true)}>
                {tx("pickCircuits")}
              </Button>
            </div>
          </SettingRow>

          <SettingRow label={tx("mulligans")}>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Badge tone={liveMulliganBonus > 0 ? "good" : "neutral"} size="sm">
                {liveMulliganBonus > 0 ? tx("mulliganBonusBadge", { bonus: format.number(liveMulliganBonus) }) : tx("mulliganBonusNone")}
              </Badge>
              <Stepper min={0} max={MAX_MULLIGANS} value={season.settings.mulligans} onChange={(mulligans) => onUpdateSeasonSettings({ mulligans })} />
            </div>
          </SettingRow>
        </Card>

        <Card title={tx("raceSettings")} action={<MultiplierBadge season={season} series={series} />}>
          <RaceSettingsFields series={series} season={season} started={false} onChange={onUpdateRaceSettings} />
        </Card>
      </div>

      <CircuitPickerModal
        open={pickerOpen}
        available={avail.calendar}
        initial={season.settings.circuits}
        needed={neededRounds}
        onApply={(circuits) => onUpdateSeasonSettings({ circuits })}
        onClose={() => setPickerOpen(false)}
      />
      <StartSeasonConfirmModal
        open={confirmStart}
        series={series}
        season={season}
        onCancel={() => setConfirmStart(false)}
        // Starting turns this pre-season into the race week, which takes the dialog with it: it leaves first
        onConfirm={() => {
          setConfirmStart(false);
          window.setTimeout(onStartSeason, exitDelay("fast"));
        }}
      />
      {/* Kept mounted, so it leaves when the switch is made (or no longer offered) */}
      <SwitchSeriesModal
        open={switchOpen && canSwitchSeries}
        choices={run.choices}
        currentSeriesId={season.seriesId}
        content={content}
        onSelect={onChooseSeries}
        onClose={() => setSwitchOpen(false)}
      />
    </div>
  );
};

/**
 * The season's car is not in this build: racing it is blocked (a save from a build with more cars). `refused`: a round
 * or test day was just asked for and not started, said out loud
 */
const CarMissingNote: React.FC<{ car: string; seriesTitle: string; canPick?: boolean; refused?: boolean }> = ({ car, seriesTitle, canPick, refused }) => {
  const tx = useTranslations("menu.career");
  return (
    <Well role={refused ? "alert" : "note"} className="flex items-start gap-2.5 border-lc-warn/50 px-3.5 py-3">
      <Icon name="warning" size="sm" className="mt-0.5 shrink-0 text-lc-warn" />
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-lc-ui font-semibold text-lc-chalk">{hasCarName(car) ? tx("carMissingTitle", { car: carTitle(car) }) : tx("carMissingTitleSeries", { series: seriesTitle })}</span>
        {refused ? <span className="text-lc-ui-sm font-medium text-lc-warn">{tx("carMissingRefused")}</span> : null}
        <span className="lc-hint">{canPick ? tx("carMissingPick") : tx("carMissingBody")}</span>
      </div>
    </Well>
  );
};

// ---- Race week

const RaceWeekView: React.FC<SeasonProps> = ({ run, season, series, content, onUpdateRaceSettings, onRaceNext, onTestDay, driveRefused }) => {
  const tx = useTranslations("menu.career");
  const format = useFormatter();
  const cond = useConditionLabels();
  const [settingsOpen, setSettingsOpen] = useState(false);

  const rows = useMemo(() => seasonStandings(season), [season]);
  const status = promotionStatus(season, series, rows);
  const brief = useMemo(() => raceBriefing(season, run, lapLengthM, nightCircuit), [season, run]);
  const cal = seasonCalibration(season);
  const adaptiveOn = Boolean(cal?.adaptive);
  const missingCar = driveBlockOf(run, content)?.car ?? null;
  const mulligansLeft = Math.max(0, season.settings.mulligans - season.mulligansUsed);
  const myRow = rows.find((r) => r.who === "me");
  const version = season.scoring === 2 ? 2 : 1;

  const warnQualifyingOff = useMemo(
    () =>
      season.race.qualifying === 0 &&
      season.objectives.some((o) => {
        if (o.kind !== "poleThreat" && o.kind !== "qualifyPro") return false;
        const p = objectiveProgress(o, season);
        return !p.done && !p.failed;
      }),
    [season],
  );

  if (!brief) return null;
  const track = trackLabel(brief.trackId);
  const km = format.number((brief.laps * track.lengthM) / 1000, { maximumFractionDigits: 0 });

  const statusBadge =
    status.state === "notStarted" ? (
      <Badge tone="info" size="sm">
        {tx("promotionBeforeStart")}
      </Badge>
    ) : status.state === "onPace" ? (
      <Badge tone="good" size="sm" icon="success">
        {tx("promotionOnPace")}
      </Badge>
    ) : (
      <Badge tone="warn" size="sm" icon="warning">
        {tx("promotionBehind")}
      </Badge>
    );
  // Before a round is raced there is no gap to the cut: the meter under it says how far the season is
  const gapNote =
    status.gap === null
      ? null
      : status.gap === 0
        ? tx("promotionTied", { place: status.cut })
        : status.state === "onPace"
          ? tx("promotionSafeMargin", { points: status.gap })
          : tx("promotionPointsNeeded", { points: status.gap, place: status.cut });

  const actions = missingCar ? (
    <CarMissingNote car={missingCar} seriesTitle={seriesName(series, tx)} refused={Boolean(driveRefused)} />
  ) : (
    <div className="flex flex-wrap items-center gap-3 short:gap-2">
      <Button variant="primary" size="lg" icon={<Icon name="race" />} onClick={onRaceNext} data-nav-default="">
        {tx("raceRound", { round: brief.roundIndex + 1 })}
      </Button>
      <Button variant="secondary" size="md" icon={<Icon name="options" />} onClick={() => setSettingsOpen(true)}>
        {tx("raceSettings")}
      </Button>
      <MultiplierBadge season={season} series={series} />
    </div>
  );

  // The briefing: six cells, three a row, on one well
  const briefCell = (label: string, value: React.ReactNode) => (
    <div className="flex min-w-0 flex-col gap-0.5 bg-lc-well px-3 py-2">
      <dt className="lc-hint truncate">{label}</dt>
      <dd className="m-0 min-w-0 text-lc-ui leading-snug text-lc-chalk">{value}</dd>
    </div>
  );

  return (
    <>
      <div className="grid min-w-0 grid-cols-1 items-start gap-3 lg:grid-cols-[minmax(0,1.55fr)_minmax(290px,0.9fr)] short:gap-2">
        <section className="lc-glass relative flex min-w-0 flex-col gap-3 overflow-hidden rounded-lc-card p-4 phone:p-3.5 short:gap-2 short:p-3">
          <div className="flex flex-col gap-1.5 short:gap-1">
            {/* ui-allow: text-arbitrary a display heading stepped down for a short screen or a long name */}
            <h2 className="lc-h2 m-0 text-lc-chalk short:text-[22px]">{track.name}</h2>
            <div className="flex flex-wrap items-center gap-2 short:gap-1.5">
              <Badge tone="info" size="sm">
                {tx("roundOf", { round: brief.roundIndex + 1, total: brief.rounds })}
              </Badge>
              {track.layout ? <span className="lc-body short:text-lc-ui-sm">{track.layout}</span> : null}
              <Badge tone="neutral" size="sm" icon={WEATHER_ICON[brief.weather]}>
                {cond.weather(brief.weather)}
              </Badge>
              <Badge tone="neutral" size="sm" icon={brief.timeOfDay === "night" ? "night" : "time"}>
                {cond.time(brief.timeOfDay)}
              </Badge>
              {season.settings.mulligans > 0 ? (
                <Badge tone={mulligansLeft > 0 ? "neutral" : "warn"} size="sm">
                  {tx("mulligansLeft", { left: mulligansLeft, total: season.settings.mulligans })}
                </Badge>
              ) : null}
            </div>
          </div>

          <div className="grid h-32 grid-cols-2 gap-2.5 sm:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] phone:h-28 short:hidden">
            <Well className="relative flex items-center justify-center overflow-hidden p-3">
              <CareerCircuitOutline trackId={brief.trackId} className="max-h-full max-w-full" strokeClassName="stroke-lc-chalk" label={track.name} />
              <span className="lc-mono absolute bottom-2 end-2.5 text-lc-micro font-bold text-lc-slate">
                <bdi>{tx("kmValue", { km: format.number(track.lengthM / 1000, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) })}</bdi>
              </span>
            </Well>
            <Well className="relative overflow-hidden p-2">
              <SeriesCarThumb carId={season.settings.car} />
            </Well>
          </div>

          <dl
            className="m-0 grid grid-cols-2 gap-px overflow-hidden rounded-lc-row border border-lc-line bg-lc-line/60 sm:grid-cols-3"
            aria-label={tx("briefingLabel")}
          >
            {briefCell(tx("briefStart"), tx("briefStandingStart"))}
            {briefCell(tx("briefRace"), tx("briefRaceValue", { laps: brief.laps, km, length: raceLengthLabel(brief.raceLength, tx) }))}
            {briefCell(tx("statQualifying"), brief.qualifying === 0 ? tx("briefQualifyingOff") : tx("qualifyingMinutes", { minutes: brief.qualifying }))}
            {briefCell(tx("statPitStops"), brief.stops > 0 ? tx("briefStops", { count: brief.stops, seconds: brief.missedStopS }) : tx("briefNoStops"))}
            {briefCell(
              tx("aiField"),
              adaptiveOn && version === 2 ? tx("briefAdaptive", { skill: brief.skill }) : tx("briefFixed", { level: aiLevelLabel(season.race.aiLevel, tx), skill: brief.skill }),
            )}
            {briefCell(tx("damage"), damageLevelLabel(brief.damage, tx))}
          </dl>

          {actions}

          {missingCar ? null : <TestDayStrip season={season} onTestDay={onTestDay} calibration={adaptiveOn && version === 2 && cal ? cal.state : undefined} />}
        </section>

        <div className="flex min-w-0 flex-col gap-3 short:gap-2">
          <Card title={tx("promotionTitle")} action={statusBadge} bodyClassName="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                {status.place !== null ? (
                  <PositionBadge position={status.place} player size="lg" />
                ) : (
                  <Badge tone="neutral" size="lg" className="lc-mono">
                    {tx("unranked")}
                  </Badge>
                )}
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="lc-row-label">{tx("promotionTarget", { place: status.cut })}</span>
                  {gapNote ? <span className="lc-hint">{gapNote}</span> : null}
                </div>
              </div>
              <div className="text-end">
                {/* ui-allow: text-arbitrary a figure sized as a stat value; the text roles stop at 14 px */}
                <span className="lc-data block text-[20px] text-lc-chalk">{format.number(myRow?.points ?? 0)}</span>
                <span className="lc-hint">{tx("colPoints")}</span>
              </div>
            </div>
            <Meter
              stacked
              label={tx("promotionProgress", { raced: status.raced, total: status.rounds })}
              value={status.rounds > 0 ? status.raced / status.rounds : 0}
              detail=""
              tone={status.state === "notStarted" ? "info" : status.state === "onPace" ? "good" : "warn"}
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-lc-ui-sm text-lc-fog">{tx("attemptBadge", { attempt: season.attempt, max: MAX_ATTEMPTS })}</span>
              <AttemptPips attempt={season.attempt} />
            </div>
          </Card>

          <Card title={tx("objectivesTitle")} bodyClassName="flex flex-col gap-1.5">
            {season.objectives.map((o) => (
              <ObjectiveRow key={o.kind} objective={o} season={season} />
            ))}
          </Card>
        </div>
      </div>

      <RaceSettingsModal
        open={settingsOpen}
        series={series}
        season={season}
        warnQualifyingOff={warnQualifyingOff}
        onChange={onUpdateRaceSettings}
        onClose={() => setSettingsOpen(false)}
      />
    </>
  );
};

const AttemptPips: React.FC<{ attempt: number }> = ({ attempt }) => (
  <div className="flex items-center gap-1.5" aria-hidden>
    {Array.from({ length: MAX_ATTEMPTS }, (_, i) => (
      <span
        key={i}
        className={cx(
          "h-2.5 w-6 rounded-full border",
          i + 1 < attempt ? "border-lc-loss/60 bg-lc-loss" : i + 1 === attempt ? "border-lc-chalk bg-lc-chalk" : "border-lc-keyline bg-lc-titanium",
        )}
      />
    ))}
  </div>
);

// ---- A past round, opened from the Schedule or Scoring view

const RoundModal: React.FC<{
  run: CareerRun;
  season: SeasonState;
  series: CareerSeries;
  /** The round shown; null closes it (the last one stays drawn while it leaves) */
  roundIndex: number | null;
  playerName: string;
  playerCode: string;
  onClose: () => void;
}> = ({ run, season, series, roundIndex: asked, playerName, playerCode, onClose }) => {
  const tx = useTranslations("menu.career");
  const shown = useLatched(asked);
  const roundIndex = shown ?? 0;
  const result = shown === null ? undefined : season.rounds[shown];
  const before = useMemo(() => (roundIndex > 0 ? seasonStandings(seasonUpTo(season, roundIndex - 1)) : []), [season, roundIndex]);
  const after = useMemo(() => seasonStandings(seasonUpTo(season, roundIndex)), [season, roundIndex]);
  if (!result) return null;
  return (
    <Modal
      open={asked !== null}
      onClose={onClose}
      size="lg"
      title={trackLabel(result.trackId).name}
      footer={
        <div className="flex items-center justify-end">
          <Button variant="primary" size="md" onClick={onClose} data-nav-default="">
            {tx("close")}
          </Button>
        </div>
      }
    >
      <RoundDebrief
        run={run}
        series={series}
        roundIndex={roundIndex}
        rounds={season.rounds.length}
        result={result}
        before={before}
        after={after}
        promotion={promotionStatus(season, series).cut}
        season={season}
        playerName={playerName}
        playerCode={playerCode}
        hideTitle
      />
    </Modal>
  );
};

// ---- Schedule

const ScheduleView: React.FC<SeasonProps> = ({ run, season, series, playerName, playerCode }) => {
  const tx = useTranslations("menu.career");
  const cond = useConditionLabels();
  const [open, setOpen] = useState<number | null>(null);
  const next = season.started ? nextRound(season) : 0;

  return (
    <Card bodyClassName="flex flex-col gap-1.5">
      {season.settings.circuits.map((trackId, idx) => {
        const res = season.started ? season.rounds[idx] : null;
        const info = trackLabel(trackId);
        const isNext = idx === next;
        const c = roundConditions(run, season.seriesId, idx, nightCircuit(trackId));
        const winner = res?.lines.find((l) => l.position === 1);
        const winnerCode = winner ? driverDisplay(run.rivals, winner.who, playerName, playerCode).code : null;
        const head = (
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="lc-mono w-7 shrink-0 text-lc-caption font-bold text-lc-slate">{tx("roundTag", { round: idx + 1 })}</span>
            <CareerCircuitOutline trackId={trackId} className="h-6 w-10 shrink-0 phone:hidden" strokeClassName={isNext ? "stroke-lc-chalk" : "stroke-lc-slate"} />
            <div className="flex min-w-0 flex-col">
              <span className="truncate text-lc-ui font-semibold text-lc-chalk">{info.name}</span>
              <span className="lc-hint truncate">
                {res ? (winnerCode ? tx("scheduleWinner", { code: winnerCode }) : info.layout) : tx("scheduleConditions", { weather: cond.weather(c.weather), time: cond.time(c.timeOfDay) })}
              </span>
            </div>
          </div>
        );
        if (res) {
          return (
            <button
              key={`${trackId}-${idx}`}
              type="button"
              data-own-ring=""
              onPointerEnter={focusOnHover}
              onClick={() => setOpen(idx)}
              className={cx("group flex min-h-11 w-full cursor-pointer items-center justify-between gap-2.5 rounded-lc-row border-[1.5px] px-3 py-2 text-start", MOTION, IDLE_TILE, CURSOR_TILE)}
            >
              {head}
              <div className="flex shrink-0 items-center gap-2">
                {res.dnf ? (
                  <Badge tone="bad" size="sm">
                    {tx("scheduleDnf")}
                  </Badge>
                ) : (
                  <PositionBadge position={res.position} size="sm" />
                )}
                <span className="lc-data text-lc-ui-sm text-lc-fog">{tx("schedulePoints", { points: res.points })}</span>
                <Icon name="next" size="xs" className="text-lc-slate group-hover:text-lc-chalk group-focus:text-lc-chalk rtl:-scale-x-100" />
              </div>
            </button>
          );
        }
        return (
          <div
            key={`${trackId}-${idx}`}
            className={cx(
              "flex min-h-11 items-center justify-between gap-2.5 rounded-lc-row border px-3 py-2",
              isNext ? "border-lc-chalk/40 bg-lc-titanium/80" : "border-lc-line/70 bg-lc-well/70",
            )}
          >
            {head}
            {isNext ? (
              <Badge tone="info" size="sm">
                {tx("scheduleNext")}
              </Badge>
            ) : (
              <span className="lc-hint shrink-0">{tx("scheduleUpcoming")}</span>
            )}
          </div>
        );
      })}
      <RoundModal run={run} season={season} series={series} roundIndex={open} playerName={playerName} playerCode={playerCode} onClose={() => setOpen(null)} />
    </Card>
  );
};

// ---- Standings

const StandingsView: React.FC<SeasonProps> = ({ run, season, series, playerName, playerCode }) => {
  const tx = useTranslations("menu.career");
  const format = useFormatter();
  const rows = useMemo(() => seasonStandings(season), [season]);
  const status = promotionStatus(season, series, rows);
  const stats = useMemo(() => playerSeasonStats(season.rounds, season.race.gridSize), [season]);
  const dash = tx("unranked");
  const tenth = (n: number | null) => (n === null ? dash : format.number(n, { maximumFractionDigits: 1 }));

  return (
    <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
      <Card>
        <StandingsTable rows={rows} promotion={status.cut} rivals={run.rivals} playerName={playerName} playerCode={playerCode} showPodiums />
      </Card>
      <Card title={tx("yourSeasonTitle")} bodyClassName="grid grid-cols-2 gap-2.5">
        <StatTile label={tx("statAvgStart")} value={stats.avgStart === null ? dash : `P${tenth(stats.avgStart)}`} />
        <StatTile label={tx("statAvgFinish")} value={stats.avgFinish === null ? dash : `P${tenth(stats.avgFinish)}`} />
        <StatTile label={tx("statIncidents")} value={stats.incidents === null ? dash : format.number(stats.incidents)} sub={stats.incidents !== null && stats.incidentRounds < stats.raced ? tx("statCountedRounds", { count: stats.incidentRounds }) : undefined} />
        <StatTile label={tx("statLapsLed")} value={stats.raced ? format.number(stats.lapsLed) : dash} />
        <StatTile label={tx("statCleanLaps")} value={stats.cleanLaps === null ? dash : `${format.number(stats.cleanLaps.clean)}/${format.number(stats.cleanLaps.of)}`} />
        <StatTile label={tx("statDnfs")} value={stats.raced ? format.number(stats.dnfs) : dash} />
      </Card>
    </div>
  );
};

// ---- Scoring

const ScoringView: React.FC<SeasonProps> = ({ run, season, series, playerName, playerCode }) => {
  const tx = useTranslations("menu.career");
  const format = useFormatter();
  const [open, setOpen] = useState<number | null>(null);
  const parts = useMemo(() => seasonScoreSoFar(season, series), [season, series]);
  const raced = season.started ? season.rounds.filter(Boolean).length : 0;
  const mult = (n: number) => format.number(n, { maximumFractionDigits: 2 });
  const dash = tx("unranked");

  const partRows: { label: string; value: number }[] = [
    { label: tx("seasonScoreRaces"), value: parts.races },
    { label: tx("seasonScoreChampionship"), value: parts.championship },
    { label: tx("seasonScorePoints"), value: parts.points },
    { label: tx("seasonScoreObjectives"), value: parts.objectives },
    { label: tx("seasonScoreFirstClear"), value: parts.firstClear },
    { label: tx("seasonScoreMulligans"), value: parts.mulligans },
  ];

  return (
    <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
      <Card title={tx("scoringRoundsTitle")} bodyClassName="flex flex-col gap-1">
        {raced === 0 ? (
          <EmptyState icon={<Icon name="chequered" />}>{tx("scoringEmpty")}</EmptyState>
        ) : (
          <>
            <div className="grid grid-cols-[2.25rem_minmax(0,1fr)_4.5rem_4rem_4.5rem] items-center gap-2 px-3 pb-1 text-lc-slate phone:grid-cols-[2.25rem_minmax(0,1fr)_3.5rem_4.25rem]">
              <span className="lc-lbl whitespace-nowrap">{tx("seasonColRound")}</span>
              <span className="lc-lbl truncate">{tx("seasonColCircuit")}</span>
              {/* A long heading wraps onto a second line inside its column rather than running into the next one */}
              <span className="lc-lbl justify-self-end text-end leading-tight">{tx("seasonColGridFinish")}</span>
              <span className="lc-lbl justify-self-end text-end leading-tight phone:hidden">{tx("colCleanLaps")}</span>
              <span className="lc-lbl justify-self-end text-end leading-tight">{tx("seasonColScore")}</span>
            </div>
            {season.rounds.map((res, idx) => {
              if (!res) return null;
              const v = roundScoreView(res, { scoring: season.scoring, gridSize: season.race.gridSize, race: season.race, series });
              const b = v.breakdown;
              return (
                <button
                  key={idx}
                  type="button"
                  data-own-ring=""
                  onPointerEnter={focusOnHover}
                  onClick={() => setOpen(idx)}
                  className={cx("group grid min-h-11 w-full cursor-pointer grid-cols-[2.25rem_minmax(0,1fr)_4.5rem_4rem_4.5rem] items-center gap-2 rounded-lc-row border-[1.5px] px-3 py-2 text-start phone:grid-cols-[2.25rem_minmax(0,1fr)_3.5rem_4.25rem]", MOTION, IDLE_TILE, CURSOR_TILE)}
                >
                  <span className="lc-mono text-lc-caption font-bold text-lc-slate">{tx("roundTag", { round: idx + 1 })}</span>
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-lc-ui font-semibold text-lc-chalk">{trackLabel(res.trackId).name}</span>
                    <span className="lc-hint truncate">
                      <bdi>
                        ×{mult(b.mult)}
                        {v.partsKnown && b.multParts.length ? ` = ${b.multParts.map((p) => `${tx(`multPart.${p.id}`)} ${mult(p.value)}`).join(" + ")}` : ""}
                        {b.version === 2 && b.retries > 0 ? ` · ${tx("scoreRetries", { count: b.retries })}` : ""}
                      </bdi>
                    </span>
                  </span>
                  <span className="lc-data inline-flex items-center gap-1 justify-self-end text-lc-ui-sm text-lc-fog">
                    <bdi>P{res.grid}</bdi>
                    <Icon name="next" size="xs" className="text-lc-dim rtl:-scale-x-100" />
                    <bdi>{res.dnf ? tx("scheduleDnf") : `P${res.position}`}</bdi>
                  </span>
                  <span className="lc-data justify-self-end text-lc-ui-sm text-lc-fog phone:hidden">
                    <bdi>{typeof res.cleanLaps === "number" ? `${res.cleanLaps}/${res.laps}` : dash}</bdi>
                  </span>
                  <span className="lc-data justify-self-end text-lc-ui text-lc-chalk">{format.number(res.score)}</span>
                </button>
              );
            })}
          </>
        )}
      </Card>

      <Card title={tx("scoringSeasonTitle")} bodyClassName="flex flex-col">
        {partRows.map((r) => (
          <div key={r.label} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3 border-b border-lc-line/60 py-1.5">
            <span className={cx("text-lc-ui", r.value > 0 ? "text-lc-fog" : "text-lc-slate")}>{r.label}</span>
            <span className={cx("lc-data text-end text-lc-ui", r.value > 0 ? "text-lc-chalk" : "text-lc-slate")}>{format.number(r.value)}</span>
          </div>
        ))}
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3 py-1.5">
          <span className="text-lc-ui text-lc-fog">{tx("seasonScoreMult")}</span>
          <span className="lc-data text-end text-lc-ui text-lc-chalk">×{parts.mult}</span>
        </div>
        <div className="mt-1 grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3 border-t border-lc-line pt-2.5">
          <span className="lc-row-label">{tx("seasonScoreTotal")}</span>
          {/* ui-allow: text-arbitrary a figure sized as a stat value; the text roles stop at 14 px */}
          <span className="lc-data text-end text-[22px] leading-none text-lc-chalk">{format.number(parts.score)}</span>
        </div>
      </Card>

      <RoundModal run={run} season={season} series={series} roundIndex={open} playerName={playerName} playerCode={playerCode} onClose={() => setOpen(null)} />
    </div>
  );
};

// ---- Between seasons: the next series

const ChooseNextSeriesView: React.FC<TabProps> = ({ run, content, onChooseSeries, onKeepRacing }) => {
  const tx = useTranslations("menu.career");
  const choices = run.choices.map((id) => seriesById(id)).filter((s): s is CareerSeries => Boolean(s));
  const last = run.history[run.history.length - 1];
  const target = useMemo(() => keepRacingTarget(run, content, last), [run, content, last]);

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Card title={tx("chooseNextTitle")} bodyClassName="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {choices.map((series, idx) => {
          const sc = seriesContent(series, content);
          const available = sc.cars.length > 0 && sc.calendar.length > 0;
          return (
            <MediaTile
              key={series.id}
              navDefault={idx === 0}
              media={<SeriesCarThumb carId={sc.cars[0] ?? series.cars[0]} />}
              title={seriesName(series, tx)}
              meta={tx("seriesPreviewMeta", { rounds: sc.calendar.length, promote: series.promoteTop, grid: series.grid })}
              overlay={
                <Badge tone="info" variant="solid" size="sm">
                  {tx("tierHeading", { tier: series.tier + 1 })}
                </Badge>
              }
              badges={
                <Badge tone="good" size="sm" icon="race">
                  {tx("topN", { place: series.promoteTop })}
                </Badge>
              }
              onSelect={() => onChooseSeries(series.id)}
              disabled={!available}
            />
          );
        })}
      </Card>
      <KeepRacingLinks target={target} onKeepRacing={onKeepRacing} />
    </div>
  );
};

// ---- A career's end

const CareerEndView: React.FC<TabProps> = ({ run, content, onOpenHistory, onOpenLadder, onBackToHome, onKeepRacing }) => {
  const tx = useTranslations("menu.career");
  const format = useFormatter();
  const complete = run.status === "complete";
  const wins = run.history.reduce((a, h) => a + h.wins, 0);
  const podiums = run.history.reduce((a, h) => a + h.podiums, 0);
  const promotions = run.history.filter((h) => h.promoted).length;
  const target = useMemo(() => keepRacingTarget(run, content), [run, content]);

  return (
    <section className="lc-glass flex flex-col gap-4 rounded-lc-card p-5 phone:p-4 short:gap-3 short:p-3">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-col gap-1.5">
          <h2 className="lc-h2 m-0 text-lc-chalk">{complete ? tx("careerCompleteTitle") : tx("careerOverTitle")}</h2>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={complete ? "best" : "bad"} variant="solid" size="md" icon={complete ? "challenge" : "error"}>
              {complete ? tx("statusComplete") : tx("statusOver")}
            </Badge>
            <Badge tone="neutral" size="md">
              {tx(`discipline.${run.discipline}`)}
            </Badge>
          </div>
        </div>
        <Well className="flex flex-col items-end gap-0.5 px-5 py-3">
          <span className="lc-hint">{tx("careerScore")}</span>
          {/* ui-allow: text-arbitrary a figure sized as a stat value; the text roles stop at 14 px */}
          <span className="lc-data text-[28px] leading-none text-lc-chalk">{format.number(run.score)}</span>
        </Well>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <StatTile label={tx("statSeasons")} value={run.history.length} />
        <StatTile label={tx("statPromotions")} value={promotions} />
        <StatTile label={tx("statWins")} value={wins} />
        <StatTile label={tx("statPodiums")} value={podiums} />
      </div>

      <KeepRacingLinks target={target} onKeepRacing={onKeepRacing} />

      <div className="flex flex-wrap items-center gap-3">
        <Button variant="primary" size="md" icon={<Icon name="back" className="rtl:-scale-x-100" />} onClick={onBackToHome} data-nav-default="">
          {tx("backToCareers")}
        </Button>
        <Button variant="secondary" size="md" onClick={onOpenHistory}>
          {tx("tabHistory")}
        </Button>
        <Button variant="ghost" size="md" onClick={onOpenLadder}>
          {tx("tabLadder")}
        </Button>
      </div>
    </section>
  );
};
