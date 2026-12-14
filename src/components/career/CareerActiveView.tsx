"use client";

import React, { useMemo, useState } from "react";
import { useFormatter, useTranslations } from "use-intl/react";
import { seriesById } from "@/lib/career/ladder";
import { MAX_ATTEMPTS, type CareerRun, type SeasonRecord } from "@/lib/career/career-state";
import { focusOnHover } from "@/components/menu/useFocusNav";
import { Card, CountingNumber, EmptyState, ScreenTransition, Stagger, cx } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/icons";
import { CURSOR_TILE, IDLE_TILE, MOTION } from "@/components/ui/styles";
import { PlaceMark, SeriesCarThumb, StatTile, carTitle, driverDisplay, seriesName } from "./career-ui";
import { SeasonArchiveDialog } from "./CareerModals";
import { CareerLadderView } from "./CareerLadderView";
import { CareerSeasonTab } from "./CareerSeasonTab";
import { careerLedger, recordOutcome } from "./career-view";

export type CareerTab = "season" | "ladder" | "history";

/** One career's page: its Season, Ladder and History tabs */
export const CareerActiveView: React.FC<
  Omit<React.ComponentProps<typeof CareerSeasonTab>, "onOpenLadder" | "onOpenHistory"> & {
    tab: CareerTab;
    onGoToTab: (tab: CareerTab) => void;
  }
> = ({ tab, onGoToTab, ...season }) => {
  // A tab change slides the new tab in from its side; the race just run giving way to the next race fades
  return (
    <ScreenTransition
      id={tab === "season" && season.raceDone ? "season:done" : tab}
      direction="lateral"
      index={CAREER_TABS.indexOf(tab)}
      className="flex min-w-0 flex-1 flex-col"
      layerClassName="flex min-w-0 flex-1 flex-col"
    >
      <CareerTabContent tab={tab} onGoToTab={onGoToTab} {...season} />
    </ScreenTransition>
  );
};

const CAREER_TABS: readonly CareerTab[] = ["season", "ladder", "history"];

const CareerTabContent: React.FC<React.ComponentProps<typeof CareerActiveView>> = ({ tab, onGoToTab, ...season }) => {
  const { run, content, playerName, playerCode, onChooseSeries } = season;
  if (tab === "ladder") {
    return (
      <CareerLadderView
        run={run}
        content={content}
        playerName={playerName}
        playerCode={playerCode}
        onChooseSeries={(seriesId) => {
          onChooseSeries(seriesId);
          onGoToTab("season");
        }}
      />
    );
  }
  if (tab === "history") {
    return <CareerHistoryTab run={run} playerName={playerName} playerCode={playerCode} />;
  }
  return <CareerSeasonTab {...season} onOpenLadder={() => onGoToTab("ladder")} onOpenHistory={() => onGoToTab("history")} />;
};

// ---- History

const OUTCOME_TONE = { promoted: "good", complete: "best", retry: "warn", over: "bad" } as const;
const OUTCOME_ICON = { promoted: "success", complete: "challenge", retry: "restart", over: "error" } as const;

/**
 * Every season the career has run: the score ledger (each season's score, its parts, and the career score after it),
 * who was promoted alongside; a season opens its page (its races, objectives, standings)
 */
const CareerHistoryTab: React.FC<{
  run: CareerRun;
  playerName: string;
  playerCode: string;
}> = ({ run, playerName, playerCode }) => {
  const tx = useTranslations("menu.career");
  const format = useFormatter();
  const [inspecting, setInspecting] = useState<{ record: SeasonRecord; seasonNumber: number } | null>(null);
  const ledger = useMemo(() => careerLedger(run.history), [run.history]);
  const num = (n: number) => format.number(n);

  const totalWins = run.history.reduce((a, h) => a + h.wins, 0);
  const totalPodiums = run.history.reduce((a, h) => a + h.podiums, 0);
  const totalPromotions = run.history.filter((h) => h.promoted).length;
  const totalRaces = run.history.reduce((a, h) => a + h.rounds, 0);

  return (
    <div className="flex min-w-0 flex-col gap-5 short:gap-3">
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
        <StatTile label={tx("careerScore")} value={<CountingNumber value={run.score} />} />
        <StatTile label={tx("statSeasons")} value={run.history.length} />
        <StatTile label={tx("historyStatRaces")} value={totalRaces} />
        <StatTile label={tx("statPromotions")} value={totalPromotions} />
        <StatTile label={tx("statWins")} value={totalWins} />
        <StatTile label={tx("statPodiums")} value={totalPodiums} />
      </div>

      <Card title={tx("historyLedgerTitle")} bodyClassName="flex flex-col gap-2">
        {ledger.length === 0 ? (
          <EmptyState icon={<Icon name="challenge" />}>{tx("historyEmpty")}</EmptyState>
        ) : (
          <Stagger className="flex flex-col gap-2">
            {[...ledger].reverse().map(({ season: seasonNum, record, running }, revIdx) => {
              const series = seriesById(record.seriesId);
              const title = series ? seriesName(series, tx) : record.seriesId;
              const outcome = recordOutcome(record);
              const alongside = record.promoted ? (record.archive?.alongside ?? []) : [];
              return (
                <button
                  key={`${record.seriesId}-${record.endedAt}-${seasonNum}`}
                  type="button"
                  aria-label={tx("historyRowAria", { series: title, season: seasonNum, place: record.position })}
                  data-own-ring=""
                  data-nav-default={revIdx === 0 ? "" : undefined}
                  onPointerEnter={focusOnHover}
                  onClick={() => setInspecting({ record, seasonNumber: seasonNum })}
                  className={cx(
                    "group flex w-full cursor-pointer flex-col gap-2 rounded-lc-row border-[1.5px] px-4 py-3 text-start",
                    MOTION,
                    IDLE_TILE,
                    CURSOR_TILE,
                  )}
                >
                  <span className="flex w-full flex-wrap items-center justify-between gap-3">
                    <span className="flex min-w-0 items-center gap-3">
                      <PlaceMark position={record.position} size="md" />
                      <span className="relative block aspect-video w-20 shrink-0 overflow-hidden rounded-lc-nub border border-lc-line bg-lc-well p-1 phone:hidden">
                        <SeriesCarThumb carId={record.car} />
                      </span>
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="lc-row-label truncate">{title}</span>
                          <Badge tone={OUTCOME_TONE[outcome]} size="sm" icon={OUTCOME_ICON[outcome]}>
                            {tx(`seasonOutcome.${outcome}`)}
                          </Badge>
                        </span>
                        <span className="lc-hint">
                          {tx("seasonNumber", { season: seasonNum })} ·{" "}
                          {record.attempt > 1 ? `${tx("attemptBadge", { attempt: record.attempt, max: MAX_ATTEMPTS })} · ` : null}
                          {carTitle(record.car)} · {tx("historyWinsPodiums", { wins: record.wins, podiums: record.podiums })}
                        </span>
                      </span>
                    </span>
                    <span className="flex items-center gap-4">
                      <span className="flex flex-col items-end">
                        {/* ui-allow: text-arbitrary a season's score is a figure; the text roles stop at 14 px */}
                        <span className="lc-data text-[16px] text-lc-chalk">
                          <bdi>+{num(record.score)}</bdi>
                        </span>
                        <span className="lc-hint">{tx("historyRunning", { score: num(running) })}</span>
                      </span>
                      <Icon name="next" size="sm" className="text-lc-slate group-hover:text-lc-chalk group-focus:text-lc-chalk rtl:-scale-x-100" />
                    </span>
                  </span>
                  {alongside.length ? (
                    <span className="flex w-full flex-wrap items-center gap-1.5">
                      <span className="lc-hint">{tx("historyAlongside")}</span>
                      {alongside.map((id) => {
                        const d = driverDisplay(run.rivals, id, playerName, playerCode);
                        return (
                          <span key={id} className="inline-flex items-center gap-1 rounded-lc-nub border border-lc-line bg-lc-well px-1.5 py-0.5 text-lc-caption text-lc-fog">
                            <span aria-hidden className="h-3 w-0.5 rounded-full bg-lc-slate" style={d.color ? { backgroundColor: d.color } : undefined} />
                            {d.name}
                          </span>
                        );
                      })}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </Stagger>
        )}
      </Card>

      <SeasonArchiveDialog view={inspecting} run={run} playerName={playerName} playerCode={playerCode} onClose={() => setInspecting(null)} />
    </div>
  );
};
