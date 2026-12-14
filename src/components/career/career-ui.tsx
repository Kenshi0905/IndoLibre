"use client";

import React from "react";
import { useFormatter, useTranslations } from "use-intl/react";
import circuitOutlinesJson from "@/lib/home/circuit-outlines.json";
import { anyCarById, type CarDefinition, type CarId } from "@/lib/cars/car-registry";
import { getTrackInfo } from "@/lib/track-registry";
import { DAMAGE_LEVELS, type DamageLevel } from "@/lib/sim/car-damage";
import { QUALIFYING_MINUTES, type QualifyingMinutes } from "@/lib/sim/qualifying";
import {
  AI_LEVELS,
  RACE_LENGTHS,
  upcomingCarName,
  aiSkillFor,
  type AiLevel,
  type CareerContent,
  type CareerSeries,
  type RaceLength,
} from "@/lib/career/ladder";
import type { CalibrationState } from "@/lib/career/adaptive-ai";
import {
  objectiveProgress,
  seasonCalibration,
  type BonusObjective,
  type CareerRun,
  type RaceSettingsPatch,
  type SeasonState,
  type StandingRow,
} from "@/lib/career/career-state";
import { rivalCode, type CareerRival } from "@/lib/career/rivals";
import { CarThumb } from "@/components/menu/CarBrowser";
import { focusOnHover } from "@/components/menu/useFocusNav";
import { CountingNumber, MedalBadge, Meter, Segmented, SettingRow, Stepper, Tooltip, Well, cx } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { PositionBadge, PlayerTag } from "@/components/ui/badges";
import { Icon, Trend } from "@/components/ui/icons";
import { CURSOR_TILE, IDLE_TILE, MOTION } from "@/components/ui/styles";
import { multiplierPreview, pathAhead } from "./career-view";

type CircuitOutlineEntry = { w: number; h: number; d: string };
const CIRCUIT_OUTLINES = circuitOutlinesJson as Record<string, CircuitOutlineEntry | undefined>;

export type CareerTx = ReturnType<typeof useTranslations<"menu.career">>;

/** Static circuit outline from circuit-outlines.json; renders nothing when a track has no outline. */
export const CareerCircuitOutline: React.FC<{
  trackId: string;
  strokeClassName?: string;
  className?: string;
  label?: string;
}> = ({ trackId, strokeClassName = "stroke-lc-chalk", className = "", label }) => {
  const entry = CIRCUIT_OUTLINES[trackId];
  if (!entry) return null;
  const pad = Math.max(entry.w, entry.h) * 0.08;
  const vb = `${-pad} ${-pad} ${entry.w + pad * 2} ${entry.h + pad * 2}`;
  const sw = Math.max(entry.w, entry.h) * 0.026;
  return (
    <svg
      viewBox={vb}
      fill="none"
      focusable="false"
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
      className={cx("select-none", className)}
    >
      <path
        d={entry.d}
        strokeWidth={sw * 1.9}
        strokeLinecap="round"
        strokeLinejoin="round"
        className="stroke-lc-void/70"
      />
      <path
        d={entry.d}
        strokeWidth={sw}
        strokeLinecap="round"
        strokeLinejoin="round"
        className={strokeClassName}
      />
    </svg>
  );
};

/** Car render thumbnail resolved safely from either active or full registry. */
/** The car of an id, only when this build has it (a series' car still to come, or one saved by a newer build, has none) */
const knownCar = (carId: string | undefined): CarDefinition | undefined => (carId ? anyCarById(carId as CarId) : undefined);

/** A car's picture; a car this build does not have shows a plain car icon instead of another car */
export const SeriesCarThumb: React.FC<{ carId: string | undefined; className?: string }> = ({ carId, className = "" }) => {
  const car = knownCar(carId);
  if (!car) {
    return (
      <span aria-hidden className={cx("flex size-full items-center justify-center text-lc-dim", className)}>
        <Icon name="car" size="lg" />
      </span>
    );
  }
  return <CarThumb car={car} className={cx("size-full object-contain", className)} />;
};

/** Whether a car has a name to show: one this build has, or one still to come the ladder names */
export function hasCarName(carId: string): boolean {
  return Boolean(knownCar(carId) ?? upcomingCarName(carId));
}

/** A car's name: this build's own (it wins), else the ladder's for a car still to come, else read from its id */
export function carTitle(carId: string): string {
  return knownCar(carId)?.title ?? upcomingCarName(carId) ?? readableId(carId);
}

/** A car no one names, read from its id ("some-car_2" reads "Some Car 2") */
function readableId(id: string): string {
  return id
    .split(/[-_]/)
    .filter(Boolean)
    .map((w) => (/\d/.test(w) || w.length <= 3 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
    .join(" ");
}

export function trackLabel(trackId: string): { name: string; layout: string; full: string; lengthM: number; country: string } {
  const info = getTrackInfo(trackId);
  const showLayout = Boolean(info.layout && info.layout.toLowerCase() !== info.name.toLowerCase());
  return {
    name: info.name,
    layout: showLayout ? info.layout : "",
    full: showLayout ? `${info.name} · ${info.layout}` : info.name,
    lengthM: info.lengthM,
    country: info.country,
  };
}

/** Localised series name with its region combined through `seriesWithRegion`. */
export function seriesName(series: CareerSeries, tx: CareerTx): string {
  const base = tx(`series.${series.family}`);
  if (!series.region) return base;
  return tx("seriesWithRegion", { series: base, region: tx(`region.${series.region}`) });
}

export function raceLengthLabel(l: RaceLength, tx: CareerTx): string {
  switch (l) {
    case "short":
      return tx("lengthShort");
    case "medium":
      return tx("lengthMedium");
    case "long":
      return tx("lengthLong");
    case "full":
      return tx("lengthFull");
  }
}

export function aiLevelLabel(lvl: AiLevel, tx: CareerTx): string {
  switch (lvl) {
    case "low":
      return tx("aiLevelLow");
    case "medium":
      return tx("aiLevelMedium");
    case "high":
      return tx("aiLevelHigh");
    case "expert":
      return tx("aiLevelExpert");
  }
}

export function damageLevelLabel(d: DamageLevel, tx: CareerTx): string {
  switch (d) {
    case "off":
      return tx("damageOff");
    case "reduced":
      return tx("damageReduced");
    case "full":
      return tx("damageFull");
  }
}

export interface DriverDisplay {
  who: string;
  isPlayer: boolean;
  name: string;
  code: string;
  color: string | null;
  number: number | null;
}

export function driverDisplay(
  rivals: readonly CareerRival[],
  who: string,
  playerName: string,
  playerCode: string,
): DriverDisplay {
  if (who === "me") {
    return {
      who,
      isPlayer: true,
      name: playerName,
      code: playerCode.toUpperCase(),
      color: null,
      number: null,
    };
  }
  const rival = rivals.find((r) => r.id === who);
  if (!rival) {
    return { who, isPlayer: false, name: who, code: who.slice(0, 3).toUpperCase(), color: null, number: null };
  }
  return {
    who,
    isPlayer: false,
    name: `${rival.first} ${rival.last}`,
    code: rivalCode(rival, playerCode),
    color: rival.color,
    number: rival.number,
  };
}

/**
 * A finishing place in a season or race list: the podium's three on their medal (gold, silver, bronze; the place is in
 * it and said aloud), every other place as the place badge
 */
export const PlaceMark: React.FC<{ position: number; size?: "sm" | "md"; className?: string }> = ({ position, size = "md", className }) =>
  position >= 1 && position <= 3 ? (
    <MedalBadge place={position as 1 | 2 | 3} size="sm" className={className} />
  ) : (
    <PositionBadge position={position} size={size} className={className} />
  );

/**
 * A sentence with a total in it ("Score 12,450"): the words are the language's, the number counts to a new value when
 * it changes (never on opening)
 */
export const CountedText: React.FC<{ text: (value: string) => string; value: number; from?: number; duration?: "slow" | "scene" }> = ({
  text,
  value,
  from,
  duration,
}) => {
  const mark = "\u2063";
  const [before = "", after = ""] = text(mark).split(mark);
  return (
    <>
      {before}
      <CountingNumber value={value} from={from} duration={duration} />
      {after}
    </>
  );
};

/** Small inset stat well used in heroes and summary grids. */
export const StatTile: React.FC<{
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  className?: string;
}> = ({ label, value, sub, className }) => (
  <Well className={cx("flex min-w-0 flex-col gap-1 px-3 py-2.5 short:gap-0.5 short:px-2.5 short:py-1.5", className)}>
    <span className="lc-hint truncate">{label}</span>
    {/* ui-allow: text-arbitrary a figure sized as a stat value; the text roles stop at 14 px */}
    <span className="lc-data truncate text-[18px] leading-tight text-lc-chalk phone:text-[15px] short:text-[15px]">
      {/* Isolated by its own first letter: "+8,096", "23×" and "P3" read left to right in Arabic too, a word in its own way */}
      <bdi>{value}</bdi>
    </span>
    {sub ? <span className="lc-hint truncate">{sub}</span> : null}
  </Well>
);

/** Adaptive AI's calibration: no clean lap yet, one or two, or enough (adaptive-ai.ts `calibrationState`) */
export const CalibrationBadge: React.FC<{ state: CalibrationState; size?: "sm" | "md" }> = ({ state, size = "sm" }) => {
  const tx = useTranslations("menu.career");
  const tone = state === "ready" ? "good" : state === "almost" ? "info" : "neutral";
  return (
    <Badge tone={tone} size={size} icon={state === "ready" ? "success" : "time"}>
      {tx(`calibration.${state}`)}
    </Badge>
  );
};

/** The AI field's choice: adaptive AI or one of the four fixed levels */
type AiChoice = "adaptive" | AiLevel;

/**
 * Race settings (the pre-season card and the race settings dialog between rounds). The AI field is one choice: Adaptive
 * beside the four fixed levels (a fixed level turns adaptive AI off: career-state.ts `updateRaceSettings`)
 */
export const RaceSettingsFields: React.FC<{
  series: CareerSeries;
  season: SeasonState;
  started: boolean;
  warnQualifyingOff?: boolean;
  onChange: (patch: RaceSettingsPatch) => void;
}> = ({ series, season, started, warnQualifyingOff, onChange }) => {
  const tx = useTranslations("menu.career");
  const race = season.race;
  const maxGrid = Math.min(12, series.grid);
  const stops = series.stops?.[race.raceLength] ?? 0;
  const adaptive = Boolean(race.adaptive);
  const preview = multiplierPreview(season, series);
  const cal = seasonCalibration(season);
  // The field's skill, as a number beside the label (adaptive AI's for now, else the fixed level's)
  const skill = !adaptive ? aiSkillFor(series, race.aiLevel) : preview.version === 1 ? null : (cal?.skill ?? null);
  const choices: AiChoice[] = ["adaptive", ...AI_LEVELS];

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <SettingRow label={tx("raceLength")} hint={stops > 0 ? tx("raceLengthStopsHint", { stops }) : undefined}>
        <Segmented
          size="sm"
          options={RACE_LENGTHS.map((id) => ({ id, label: raceLengthLabel(id, tx) }))}
          value={race.raceLength}
          onChange={(raceLength) => onChange({ raceLength })}
        />
      </SettingRow>
      {/* Five options: beside the label where they fit, else on a row of their own under it */}
      <SettingRow label={skill !== null ? `${tx("aiField")} · ${tx("aiSkillDetail", { skill })}` : tx("aiField")} className="flex-wrap">
        <Segmented<AiChoice>
          size="sm"
          aria-label={tx("aiField")}
          options={choices.map((id) => ({ id, label: id === "adaptive" ? tx("aiAdaptive") : aiLevelLabel(id, tx) }))}
          value={adaptive ? "adaptive" : race.aiLevel}
          onChange={(choice) => onChange(choice === "adaptive" ? { adaptive: true } : { aiLevel: choice })}
        />
      </SettingRow>
      <SettingRow label={tx("damage")}>
        <Segmented
          size="sm"
          // Short labels ("Off") still make a 44 px touch target
          className="pointer-coarse:[&>button]:min-w-11"
          options={DAMAGE_LEVELS.map((id) => ({ id, label: damageLevelLabel(id, tx) }))}
          value={race.damage}
          onChange={(damage) => onChange({ damage })}
        />
      </SettingRow>
      <SettingRow
        label={tx("gridSize")}
        disabled={started}
        disabledReason={started ? tx("gridSizeLocked") : undefined}
      >
        <Stepper
          min={4}
          max={maxGrid}
          value={race.gridSize}
          onChange={(gridSize) => onChange({ gridSize })}
        />
      </SettingRow>
      <SettingRow label={tx("qualifying")} hint={warnQualifyingOff ? tx("qualifyingOffObjectiveWarn") : undefined}>
        <Segmented
          size="sm"
          options={QUALIFYING_MINUTES.map((m) => ({
            id: String(m),
            label: m === 0 ? tx("qualifyingOff") : tx("qualifyingMinutes", { minutes: m }),
          }))}
          value={String(race.qualifying)}
          onChange={(v) => onChange({ qualifying: Number(v) as QualifyingMinutes })}
        />
      </SettingRow>
    </div>
  );
};

/** Renders a bonus objective row with semantic badge, on-pace state, round-flip highlight, and progress meter. */
export const ObjectiveRow: React.FC<{
  objective: BonusObjective;
  season: SeasonState;
  delta?: "done" | "failed" | null;
}> = ({ objective, season, delta }) => {
  const tx = useTranslations("menu.career");
  const prog = objectiveProgress(objective, season);
  const title = tx(`objective.${objective.kind}`, { target: objective.target });

  const statusBadge = prog.done ? (
    <Badge tone="good" variant="solid" size="sm" icon="success">
      {delta === "done" ? tx("objectiveJustDone") : tx("objectiveDone")}
    </Badge>
  ) : prog.failed ? (
    <Badge tone="bad" size="sm" icon="error">
      {delta === "failed" ? tx("objectiveJustFailed") : tx("objectiveFailed")}
    </Badge>
  ) : prog.onPace ? (
    <Badge tone="info" size="sm" icon="check">
      {tx("objectiveOnPace")}
    </Badge>
  ) : (
    <Badge tone="neutral" size="sm">
      {tx("objectiveOpen")}
    </Badge>
  );

  let detail = "";
  let ratio: number | null = null;
  if (prog.value !== null) {
    switch (objective.kind) {
      case "poleThreat":
      case "podiumThreat":
        detail = tx("objectiveValPlace", { value: prog.value });
        ratio = prog.done
          ? 1
          : Math.max(0.1, (season.race.gridSize - prog.value + 1) / Math.max(1, season.race.gridSize - objective.target + 1));
        break;
      case "qualifyPro":
      case "consistent":
        detail = tx("objectiveValAvg", { value: prog.value });
        ratio = prog.value <= objective.target ? 1 : Math.max(0.1, objective.target / prog.value);
        break;
      case "cleanRacer":
      case "leadTheCharge":
      case "fastestLap":
        detail = tx("objectiveValCount", { value: prog.value, target: objective.target });
        ratio = Math.min(1, prog.value / Math.max(1, objective.target));
        break;
      case "putInTheWork":
        detail = tx("objectiveValPct", { value: prog.value });
        ratio = Math.min(1, prog.value / Math.max(1, objective.target));
        break;
    }
  }

  return (
    <Well
      className={cx(
        "flex min-w-0 flex-col gap-1.5 px-3 py-2",
        delta === "done"
          ? "border-lc-gain/60 bg-lc-gain/8"
          : delta === "failed"
            ? "border-lc-loss/60 bg-lc-loss/8"
            : undefined,
      )}
    >
      {/* The badge keeps its words on one line and goes under a title it would squeeze below 10 rem */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <span className={cx("min-w-0 flex-[1_1_10rem] text-lc-ui-sm leading-snug font-medium", prog.done ? "text-lc-chalk" : "text-lc-fog")}>
          {title}
        </span>
        <span className="inline-flex shrink-0 whitespace-nowrap">{statusBadge}</span>
      </div>
      {ratio !== null ? (
        <Meter
          stacked
          label={detail}
          value={ratio}
          detail=""
          tone={prog.done ? "good" : prog.failed ? "bad" : prog.onPace ? "info" : "neutral"}
        />
      ) : null}
    </Well>
  );
};

/** Championship standings table with promotion cut line, player volt highlight, optional rank move, and optional round points. */
export const StandingsTable: React.FC<{
  rows: readonly StandingRow[];
  before?: readonly StandingRow[];
  roundPoints?: ReadonlyMap<string, number>;
  promotion: number;
  rivals: readonly CareerRival[];
  playerName: string;
  playerCode: string;
  compact?: boolean;
  showWins?: boolean;
  /** A podiums column beside the wins (with the wins only) */
  showPodiums?: boolean;
}> = ({ rows, before, roundPoints, promotion, rivals, playerName, playerCode, compact, showWins, showPodiums }) => {
  const tx = useTranslations("menu.career");
  const format = useFormatter();
  const unranked = rows.length > 0 && rows.every((r) => r.starts === 0);
  const beforePos = React.useMemo(() => {
    // Before the season's first round nobody has a place to move from
    if (!before || before.every((r) => r.starts === 0)) return null;
    return new Map(before.map((r, i) => [r.who, i + 1]));
  }, [before]);

  const hasMove = Boolean(beforePos);
  const hasRoundPts = Boolean(roundPoints && roundPoints.size > 0);
  const hasWins = showWins ?? !compact;

  const hasPodiums = Boolean(showPodiums) && hasWins;
  // The columns: place, move, driver, wins, podiums, round points, points (only those shown)
  const gridStyle = React.useMemo<React.CSSProperties>(() => {
    const cols = ["2.5rem"];
    if (hasMove) cols.push("2.75rem");
    cols.push("minmax(0,1fr)");
    if (hasWins) cols.push("3rem");
    if (hasPodiums) cols.push("3.5rem");
    if (hasRoundPts) cols.push("2.75rem");
    cols.push("3.25rem");
    return { gridTemplateColumns: cols.join(" ") };
  }, [hasMove, hasWins, hasPodiums, hasRoundPts]);

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="grid items-center gap-2 px-2.5 pb-1 text-lc-slate" style={gridStyle}>
        {/* The number columns are narrow: a longer heading ("Victoires") sits against the column's end and runs back
            over the driver column's free space, never into the next heading */}
        <span className="lc-lbl whitespace-nowrap">{tx("colPos")}</span>
        {hasMove ? <span className="lc-lbl justify-self-center whitespace-nowrap">{tx("colChange")}</span> : null}
        <span className="lc-lbl">{tx("colDriver")}</span>
        {hasWins ? <span className="lc-lbl justify-self-end whitespace-nowrap">{tx("colWins")}</span> : null}
        {hasPodiums ? <span className="lc-lbl justify-self-end whitespace-nowrap">{tx("colPodiums")}</span> : null}
        {hasRoundPts ? <span className="lc-lbl justify-self-end whitespace-nowrap">{tx("colRoundPoints")}</span> : null}
        <span className="lc-lbl justify-self-end whitespace-nowrap">{tx("colPoints")}</span>
      </div>

      {rows.map((row, idx) => {
        const pos = idx + 1;
        const driver = driverDisplay(rivals, row.who, playerName, playerCode);
        const prev = beforePos?.get(row.who);
        const delta = prev !== undefined ? prev - pos : 0;
        const roundPts = roundPoints?.get(row.who);
        const showCut = !unranked && pos === promotion && pos < rows.length;

        return (
          <React.Fragment key={row.who}>
            <div
              style={gridStyle}
              className={cx(
                "grid items-center gap-2 rounded-lc-row px-2.5",
                compact ? "min-h-9 py-1" : "min-h-10 py-1.5",
                driver.isPlayer
                  ? "bg-lc-volt text-lc-void"
                  : idx % 2 === 0
                    ? "bg-lc-well/80 text-lc-chalk"
                    : "bg-transparent text-lc-chalk",
              )}
            >
              <div>
                {unranked ? (
                  <span
                    className={cx(
                      "lc-mono inline-flex w-7 justify-center text-lc-caption font-bold",
                      driver.isPlayer ? "text-lc-void" : "text-lc-slate",
                    )}
                  >
                    {tx("unranked")}
                  </span>
                ) : (
                  <PositionBadge
                    position={pos}
                    player={driver.isPlayer}
                    size="sm"
                    variant={driver.isPlayer ? "solid" : undefined}
                    className={driver.isPlayer ? "bg-lc-void! text-lc-volt!" : undefined}
                  />
                )}
              </div>

              {hasMove ? (
                <div className="flex items-center justify-center gap-0.5">
                  {/* No move is the 0 alone: the level glyph beside it read as a dash ("— 0") */}
                  {delta !== 0 ? (
                    <Trend
                      direction={delta > 0 ? "up" : "down"}
                      colored={!driver.isPlayer}
                      label={delta > 0 ? tx("placesGainedAria", { count: delta }) : tx("placesLostAria", { count: Math.abs(delta) })}
                    />
                  ) : (
                    <span className="sr-only">{tx("placesSameAria")}</span>
                  )}
                  <span
                    aria-hidden={delta === 0 ? true : undefined}
                    className={cx(
                      "lc-mono text-lc-caption font-bold",
                      driver.isPlayer
                        ? "text-lc-void"
                        : delta > 0
                          ? "text-lc-gain"
                          : delta < 0
                            ? "text-lc-loss"
                            : "text-lc-slate",
                    )}
                  >
                    {delta > 0
                      ? tx("placesGained", { count: delta })
                      : delta < 0
                        ? tx("placesLost", { count: Math.abs(delta) })
                        : tx("placesSame")}
                  </span>
                </div>
              ) : null}

              <div className="flex min-w-0 items-center gap-1.5">
                <span
                  aria-hidden
                  className={cx("h-4 w-1 shrink-0 rounded-full", driver.isPlayer ? "bg-lc-void" : "bg-lc-slate")}
                  style={driver.color ? { backgroundColor: driver.color } : undefined}
                />
                {!compact ? (
                  <span
                    className={cx(
                      "lc-mono shrink-0 text-lc-caption font-bold tracking-[0.04em]",
                      driver.isPlayer ? "text-lc-void" : "text-lc-slate",
                    )}
                  >
                    {driver.code}
                  </span>
                ) : null}
                <span
                  className={cx(
                    "min-w-0 text-lc-ui leading-tight font-semibold",
                    compact ? "break-words phone:hidden" : "truncate",
                    driver.isPlayer ? "text-lc-void" : "text-lc-chalk",
                  )}
                >
                  {driver.name}
                </span>
                {compact ? (
                  // A phone's narrow compact table reads the three-letter code, as a timing tower does
                  <Tooltip content={driver.name} describe={false}>
                    <span
                      className={cx(
                        "lc-mono hidden text-lc-ui-sm font-bold tracking-[0.04em] phone:inline",
                        driver.isPlayer ? "text-lc-void" : "text-lc-chalk",
                      )}
                    >
                      {driver.code}
                    </span>
                  </Tooltip>
                ) : null}
                {driver.number !== null ? (
                  <span
                    className={cx(
                      "lc-mono shrink-0 text-lc-micro font-semibold phone:hidden",
                      driver.isPlayer ? "text-lc-void/80" : "text-lc-slate",
                    )}
                  >
                    #{driver.number}
                  </span>
                ) : null}
                {driver.isPlayer && !compact ? (
                  <PlayerTag size="sm" className="border-lc-void/30 bg-lc-void text-lc-volt phone:hidden" />
                ) : null}
              </div>

              {hasWins ? (
                <span className={cx("lc-data text-end text-lc-ui-sm", driver.isPlayer ? "text-lc-void" : "text-lc-fog")}>
                  {row.wins}
                </span>
              ) : null}

              {hasPodiums ? (
                <span className={cx("lc-data text-end text-lc-ui-sm", driver.isPlayer ? "text-lc-void" : "text-lc-fog")}>
                  {row.podiums}
                </span>
              ) : null}

              {hasRoundPts ? (
                <span
                  className={cx(
                    "lc-mono text-end text-lc-caption font-bold",
                    driver.isPlayer
                      ? "text-lc-void"
                      : roundPts && roundPts > 0
                        ? "text-lc-gain"
                        : "text-lc-slate",
                  )}
                >
                  {roundPts && roundPts > 0 ? <bdi>+{roundPts}</bdi> : tx("unranked")}
                </span>
              ) : null}

              <span className={cx("lc-data text-end text-lc-ui", driver.isPlayer ? "text-lc-void" : "text-lc-chalk")}>
                {format.number(row.points)}
              </span>
            </div>

            {showCut ? (
              <div className="my-1 flex items-center gap-2.5 px-1" role="separator" aria-label={tx("promotionCutLine", { place: promotion })}>
                <span aria-hidden className="h-px flex-1 border-t border-dashed border-lc-gain/70" />
                <span className="lc-chip-text inline-flex shrink-0 items-center gap-1 text-lc-gain">
                  <Icon name="shiftUp" size="xs" />
                  {tx("promotionCutLine", { place: promotion })}
                </span>
                <span aria-hidden className="h-px flex-1 border-t border-dashed border-lc-gain/70" />
              </div>
            ) : null}
          </React.Fragment>
        );
      })}
    </div>
  );
};

/**
 * The career's path on the Season tab: the series won through, the one raced now, what a promotion opens in this build
 * (the choices, by name), and the top of the ladder. A click opens the Ladder tab
 */
export const CareerPathStrip: React.FC<{
  run: CareerRun;
  currentSeries: CareerSeries;
  content: CareerContent;
  onOpenLadder: () => void;
  className?: string;
}> = ({ run, currentSeries, content, onOpenLadder, className }) => {
  const tx = useTranslations("menu.career");
  const path = React.useMemo(() => pathAhead(run, currentSeries, content), [run, currentSeries, content]);
  const names = (list: readonly CareerSeries[]) => list.map((s) => seriesName(s, tx));
  const arrow = <Icon name="next" size="xs" className="shrink-0 text-lc-dim rtl:-scale-x-100" />;

  return (
    <button
      type="button"
      aria-label={tx("careerPathLabel")}
      data-own-ring=""
      onPointerEnter={focusOnHover}
      onClick={onOpenLadder}
      className={cx(
        "group flex min-h-11 min-w-0 cursor-pointer items-center gap-3 rounded-lc-row border-[1.5px] px-3.5 py-2 text-start short:hidden",
        MOTION,
        IDLE_TILE,
        CURSOR_TILE,
        className,
      )}
    >
      <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
        {path.done.map((s) => (
          <React.Fragment key={s.id}>
            <span className="inline-flex items-center gap-1 text-lc-caption font-medium text-lc-fog">
              <Icon name="check" size="xs" className="text-lc-gain" />
              <span className="whitespace-nowrap">{seriesName(s, tx)}</span>
            </span>
            {arrow}
          </React.Fragment>
        ))}
        <span className="inline-flex items-center gap-1.5 rounded-lc-nub bg-lc-info/15 px-2 py-0.5 text-lc-caption font-semibold text-lc-chalk">
          <span aria-hidden className="size-1.5 rounded-full bg-lc-info" />
          <span className="whitespace-nowrap">{seriesName(currentSeries, tx)}</span>
        </span>
        {path.next.length ? (
          <>
            {arrow}
            <span className="text-lc-caption text-lc-fog">{format_or(names(path.next), tx)}</span>
          </>
        ) : (
          <span className="lc-mono ms-1 text-lc-micro font-semibold text-lc-slate">{tx("careerPathFinal")}</span>
        )}
        {path.top.length ? (
          <>
            {arrow}
            {path.between > 0 ? (
              <>
                <span className="lc-mono text-lc-micro font-semibold whitespace-nowrap text-lc-slate">{tx("careerPathBetween", { count: path.between })}</span>
                {arrow}
              </>
            ) : null}
            <span className="inline-flex items-center gap-1 text-lc-caption text-lc-slate">
              <Icon name="challenge" size="xs" />
              <span>{format_or(names(path.top), tx)}</span>
            </span>
          </>
        ) : null}
      </span>
    </button>
  );
};

/** Names joined as alternatives ("A or B", "A, B or C") in the language's own words */
export function format_or(names: readonly string[], tx: CareerTx): string {
  if (names.length <= 1) return names[0] ?? "";
  return tx("orList", { first: names.slice(0, -1).join(", "), last: names[names.length - 1] });
}

/** The multiplier a race would score at with the season's settings (version 2: plus what a clean race on full realism adds) */
export const MultiplierBadge: React.FC<{ season: SeasonState; series: CareerSeries }> = ({ season, series }) => {
  const tx = useTranslations("menu.career");
  const format = useFormatter();
  const p = multiplierPreview(season, series);
  const mult = format.number(p.base, { maximumFractionDigits: 1 });
  return (
    <Badge tone="info" size="md" icon="overtake">
      {p.upTo > 0 ? tx("multiplierBadgeUpTo", { mult, upTo: p.upTo }) : tx("multiplierBadge", { mult })}
    </Badge>
  );
};

/** Pick a representative car id for a career run (current season, first choice, or last season). */
export function coverCarForRun(run: CareerRun, fallbackSeries?: CareerSeries): CarId {
  if (run.season) return run.season.settings.car;
  if (run.history.length > 0) return run.history[run.history.length - 1].car;
  return fallbackSeries?.cars.find((id): id is CarId => Boolean(knownCar(id))) ?? "liana";
}
