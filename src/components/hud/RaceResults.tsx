"use client";

import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import { t as tr } from "@/i18n/runtime";
import { useFocusNav } from "@/components/menu/useFocusNav";
import { useHudModeRef } from "./hud-mode";
import { Button, CountingNumber, cx, DURATION_MS, PositionChange, Tooltip, usePresence, Well } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { AiTag, PenaltyBadge, PlayerTag, PositionBadge } from "@/components/ui/badges";
import { Icon, Trend } from "@/components/ui/icons";
import { PromptBar } from "@/components/ui/prompts";
import type { RaceResultEntry, RaceStatus } from "@/types/f1";
import { dnfReasonLabel, formatLapTime, playerFinishState } from "./hud-format";
import { placesGained, type RaceRecord } from "@/lib/sim/race-history";
import { countdownLabel, nextRaceSlot } from "@/lib/net/race-schedule";
import { ReportDriverDialog, type ReportProps } from "./ReportDriverDialog";
import { ResultsExportDialog, type ResultsExporter } from "./ResultsExportDialog";
import { SupportCard, type SupportCardOffer } from "@/components/support/SupportCard";
import { TRACKS } from "@/lib/track-registry";

/** Race time at the flag: m:ss.mmm, or h:mm:ss.mmm past one hour */
const formatRaceTime = (totalS: number): string => formatLapTime(Math.round(totalS * 1000));

/** Time / gap column: winner's total time, "+12.345", "+1 lap" / "+n laps", Running or DNF */
function timeOrGap(r: RaceResultEntry, resultsFinal: boolean): string {
  if (r.dq) return tr("hud.raceResults.dsq");
  if (r.dnf) return tr("hud.raceResults.dnf");
  if (r.finishTimeS === null) return resultsFinal ? tr("hud.raceResults.dnf") : tr("hud.raceResults.running");
  if (r.position === 1) return formatRaceTime(r.finishTimeS);
  if (r.lapsDown > 0) return tr("hud.raceResults.lapsDown", { count: r.lapsDown });
  if (r.gapS !== null) return `+${r.gapS.toFixed(3)}`;
  return formatRaceTime(r.finishTimeS);
}

/** Colour of the time / gap value: a retirement is a loss, a car still running is information, the rest is plain */
function timeTone(r: RaceResultEntry, resultsFinal: boolean): string {
  if (r.dnf || (r.finishTimeS === null && resultsFinal)) return "text-lc-loss";
  if (r.finishTimeS === null) return "text-lc-info";
  if (r.lapsDown > 0) return "text-lc-fog";
  return "text-lc-chalk";
}

/** Whole seconds when whole, else one decimal (the kit's penalty badge prints the number as given) */
const penaltySeconds = (s: number) => (s % 1 === 0 ? s : Math.round(s * 10) / 10);

const TH = "lc-lbl px-2 pb-2 text-start font-semibold whitespace-nowrap";

/** A press this soon after the card opens is the one that skipped the podium shot, not a choice on the card */
const EARLY_PRESS_MS = 400;

/** Phones either way up (the `phone:` variant's query), where the support card scrolls with the table */
const PHONE_QUERY = "(max-width: 40rem), (max-height: 32rem)";
const subscribePhone = (cb: () => void) => {
  const mq = window.matchMedia(PHONE_QUERY);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
};
const isPhone = () => window.matchMedia(PHONE_QUERY).matches;

/**
 * Final classification of a race (AI or multiplayer). Renders nothing until `race.results` is set.
 * The backdrop only dims the screen; clicks outside the card still reach the sim.
 */
interface RaceResultsProps {
  race: RaceStatus;
  trackName: string;
  onClose?: () => void;
  onRestart?: () => void;
  onWatchReplay?: () => void;
  onBackToLobby?: () => void;
  /** What going back leads to: Continue, the room's lobby, or (after a scheduled race) the races */
  backLabel?: string;
  /** The player's track-limits strikes this race */
  trackLimitStrikes?: number;
  /** The player's last races, newest first (this one included once saved) */
  history?: readonly RaceRecord[];
  /** An open race: the next one to join */
  nextRace?: NextRaceProps;
  /** An online race: report another driver (ReportDriverDialog) */
  report?: ReportProps;
  /** An online race: export its results for a league (ResultsExportDialog) */
  exportResults?: ResultsExporter;
  /** The support card (support-card.ts), above the buttons: a race finished at the flag, every car classified */
  support?: SupportCardOffer | null;
}

/**
 * The race whose card last played its reveal. The HUD unmounts the card under the pause menu, so coming back to it
 * from there shows it as it was, not a second reveal. A race is told by its circuit, length and field (each driver with
 * their grid slot), which a provisional table reordering into the final one does not change, and by the player's own
 * run (fixed once they take the flag or retire), so the same race run again plays its reveal again
 */
let revealedRace = "";
const raceKey = (race: RaceStatus, trackName: string) => {
  const me = race.results?.find((r) => r.isPlayer);
  const run = me ? `${me.finishTimeS ?? ""}:${me.bestLapMs ?? ""}:${me.lapsCompleted}` : "";
  const field = (race.results ?? [])
    .map((r) => `${r.driverCode}:${r.gridPosition ?? ""}`)
    .sort()
    .join(",");
  return `${trackName}|${race.totalLaps ?? ""}|${run}|${field}`;
};

function sameRaceResults(a: RaceResultsProps, b: RaceResultsProps): boolean {
  if (
    a.trackName !== b.trackName ||
    a.backLabel !== b.backLabel ||
    a.trackLimitStrikes !== b.trackLimitStrikes ||
    a.history !== b.history ||
    a.nextRace !== b.nextRace ||
    a.report !== b.report ||
    a.exportResults !== b.exportResults ||
    a.support !== b.support ||
    a.onClose !== b.onClose ||
    a.onRestart !== b.onRestart ||
    a.onWatchReplay !== b.onWatchReplay ||
    a.onBackToLobby !== b.onBackToLobby ||
    a.race.resultsFinal !== b.race.resultsFinal ||
    a.race.totalLaps !== b.race.totalLaps ||
    a.race.multiplayer !== b.race.multiplayer
  ) {
    return false;
  }
  const ra = a.race.results;
  const rb = b.race.results;
  if (ra === rb) return true;
  if (!ra || !rb || ra.length !== rb.length) return false;
  for (let i = 0; i < ra.length; i++) {
    const x = ra[i];
    const y = rb[i];
    if (
      x.position !== y.position ||
      x.driverCode !== y.driverCode ||
      x.finishTimeS !== y.finishTimeS ||
      x.gapS !== y.gapS ||
      x.lapsDown !== y.lapsDown ||
      x.lapsCompleted !== y.lapsCompleted ||
      x.dnf !== y.dnf ||
      x.dq !== y.dq ||
      x.dnfReason !== y.dnfReason ||
      x.bestLapMs !== y.bestLapMs ||
      x.penaltyS !== y.penaltyS ||
      x.gridPosition !== y.gridPosition
    ) {
      return false;
    }
  }
  return true;
}

const RaceResultsView: React.FC<RaceResultsProps> = ({ race, trackName, onClose, onRestart, onWatchReplay, onBackToLobby, backLabel, trackLimitStrikes = 0, history, nextRace, report, exportResults, support }) => {
  const [reporting, setReporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const reportDrivers = useMemo(() => (race.results ?? []).filter((r) => !r.isPlayer).map((r) => ({ code: r.driverCode, name: r.name })), [race.results]);
  const tx = useTranslations("hud.raceResults");
  const results = race.results;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const phone = useSyncExternalStore(subscribePhone, isPhone, () => false);
  const hasActions = Boolean(nextRace || onBackToLobby || onWatchReplay || onRestart);
  const showClose = !hasActions && Boolean(onClose);
  // A controller reaches the card's buttons (and closes with B only when Close is shown; otherwise Esc opens Pause)
  // F1TelemetryHud mounts the card only while the HUD is live; the mode check also keeps Esc from acting from under
  // another screen (the pause menu) if it is ever shown there
  const hudModeRef = useHudModeRef();
  useFocusNav(rootRef, { enabled: Boolean(results), onBack: showClose ? onClose : undefined, keyboardBack: false });

  useEffect(() => {
    if (!results || !showClose || !onClose) return;
    // Capture: ahead of the shell's own Esc (pause) on the same press. After it, React can commit the pause between the
    // two listeners and unmount the card first, so Esc only paused and the card came back on resume
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || hudModeRef.current === "hidden") return;
      onClose();
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [results, showClose, onClose, hudModeRef]);

  // The key that skipped the podium shot, still held or pressed twice, must not press the button the card opens on (its
  // main action, Restart race): a key's Enter or Space here, a pad's A (a click with no pointer behind it) below
  const open = Boolean(results);
  const openedMs = useRef(0);
  useEffect(() => {
    if (!open) return;
    openedMs.current = performance.now();
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === "Enter" || e.key === " ") && (e.repeat || performance.now() - openedMs.current < EARLY_PRESS_MS)) e.preventDefault();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);
  const swallowEarlyPress = (e: React.MouseEvent) => {
    if (e.detail === 0 && performance.now() - openedMs.current < EARLY_PRESS_MS) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  // The reveal, once: the card rises, the rows come in one after another (the player's own place counting from the
  // grid meanwhile), all within `scene`. Any key or press lands it at once; the buttons take input from the first frame.
  // After it the rows are plain, so a provisional table that reorders does not play it again, nor a return from Pause
  const key = raceKey(race, trackName);
  const [seen] = useState(() => revealedRace === key);
  const { state: presence } = usePresence(open, { appear: !seen });
  const [revealed, setRevealed] = useState(seen);
  useEffect(() => {
    if (!open || revealed) return;
    const land = () => setRevealed(true);
    const t = window.setTimeout(land, DURATION_MS.scene);
    window.addEventListener("keydown", land, true);
    window.addEventListener("pointerdown", land, true);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("keydown", land, true);
      window.removeEventListener("pointerdown", land, true);
    };
  }, [open, revealed]);
  // Kept up with the table once the reveal has played: a penalty or the official classification arriving while the card
  // is open changes the run, and a return from Pause after it must still find the card seen
  useEffect(() => {
    if (revealed) revealedRace = key;
  }, [revealed, key]);

  // Tab stays inside the card while it is open
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const root = rootRef.current;
      if (e.key !== "Tab" || !root) return;
      const items = Array.from(root.querySelectorAll<HTMLElement>("button:not([disabled]), a[href]"));
      if (!items.length) return;
      const i = items.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : i === items.length - 1 ? 0 : i + 1;
      e.preventDefault();
      items[next].focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (!results) return null;

  const final = race.resultsFinal === true;
  const ordered = [...results].sort((a, b) => a.position - b.position);
  const fastestMs = ordered.reduce<number | null>(
    (best, r) => (r.bestLapMs !== null && (best === null || r.bestLapMs < best) ? r.bestLapMs : best),
    null,
  );
  const isFastest = (r: RaceResultEntry) => r.bestLapMs !== null && r.bestLapMs === fastestMs;
  const me = ordered.find((r) => r.isPlayer);
  // Out of the race (retired, disqualified): the heading says so, never only the circuit as for a finish
  const finish = playerFinishState(race);
  const meDnfReason = finish.out ? dnfReasonLabel(finish.dnfReason, finish.dq) : null;
  const showGrid = ordered.some((r) => r.gridPosition !== undefined);
  // One main action: joining the next open race, else continuing / returning, else restarting, else replay or fallback close.
  // The card opens with the cursor on it so only one button wears the primary volt fill.
  const primary = nextRace ? "next" : onBackToLobby ? "back" : onRestart ? "restart" : onWatchReplay ? "replay" : "close";
  const startHere = (which: typeof primary) => (primary === which ? "" : undefined);

  return (
    <div className="lc-ui-zoom pointer-events-none fixed inset-0 z-(--z-lc-results) flex items-center justify-center pt-[max(1rem,env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-right))] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))]">
      {/* The dim fades up on its own surface; the card's glass never sits in a box that fades */}
      <div aria-hidden data-state={presence} className="lc-motion-fade absolute inset-0 bg-lc-void/55" />
      <div
        ref={rootRef}
        role="dialog"
        aria-modal="true"
        aria-label={tx("dialog")}
        onClickCapture={swallowEarlyPress}
        data-state={presence}
        className="lc-glass lc-motion-dialog pointer-events-auto relative flex max-h-full w-full max-w-[760px] flex-col gap-4 overflow-hidden rounded-lc-sheet p-5 text-lc-chalk shadow-lc-sheet sm:px-6 short:gap-3 short:p-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <Tooltip content={trackName} describe={false}>
            <h2 className="lc-h2 min-w-0 truncate">
              {finish.out ? (
                <>
                  <span className="text-lc-loss">{finish.dq ? tx("headerDisqualified") : tx("headerRetired")}</span>
                  <span className="text-lc-slate"> · </span>
                </>
              ) : null}
              {trackName}
            </h2>
          </Tooltip>
          <span className="flex flex-wrap items-center gap-1.5">
            {finish.out ? (
              <Badge tone="bad" icon={finish.dq ? "trackLimits" : "damage"}>
                {finish.dq
                  ? meDnfReason
                    ? tx("dsqBadge", { reason: meDnfReason })
                    : tx("dsq")
                  : meDnfReason
                    ? tx("dnfBadge", { reason: meDnfReason })
                    : tx("dnf")}
              </Badge>
            ) : null}
            {race.totalLaps ? (
              <Badge variant="outline">
                {tx("laps", { count: race.totalLaps })}
              </Badge>
            ) : null}
            {trackLimitStrikes > 0 ? (
              <Badge tone="warn" icon="trackLimits">
                {tx("trackLimits", { count: trackLimitStrikes })}
              </Badge>
            ) : null}
            {final ? (
              <Badge variant="outline" icon="check">
                {tx("final")}
              </Badge>
            ) : (
              <Badge tone="warn">
                {finish.out ? tx("raceInProgress") : tx("provisional")}
              </Badge>
            )}
          </span>
        </div>

        {me ? <PlayerSummary me={me} fieldSize={ordered.length} fastest={isFastest(me)} counting={!revealed} /> : null}

        <div className="-mx-1 flex min-h-0 flex-col gap-5 overflow-y-auto px-1 short:gap-3">
          <table className="w-full border-collapse" aria-label={tx("table")}>
            <thead>
              {/* Under 640 px only Pos, Driver and Time fit: +/- and the best lap are in the player's own summary above */}
              <tr className="border-b border-lc-line">
                <th scope="col" className={`${TH} w-14`}>
                  {tx("colPos")}
                </th>
                {showGrid ? (
                  <th scope="col" className={`${TH} w-12 max-sm:hidden`}>
                    <Tooltip content={tx("colGainedTitle")} describe={false}>
                      <span aria-hidden>+/-</span>
                    </Tooltip>
                    <span className="sr-only">{tx("colGained")}</span>
                  </th>
                ) : null}
                <th scope="col" className={`${TH} w-full`}>
                  {tx("colDriver")}
                </th>
                <th scope="col" className={`${TH} text-end max-sm:hidden`}>
                  {tx("colLaps")}
                </th>
                <th scope="col" className={`${TH} text-end`}>
                  {tx("colTime")}
                </th>
                <th scope="col" className={`${TH} text-end max-sm:hidden`}>
                  {tx("colBest")}
                </th>
              </tr>
            </thead>
            {/* The rows come in one after another as the card opens (.lc-stagger, as the kit's Stagger), then stay plain */}
            <tbody className={revealed ? undefined : "lc-stagger"}>
              {ordered.map((r, i) => {
                const fastest = isFastest(r);
                return (
                  <tr
                    key={`${r.position}-${r.driverCode}-${i}`}
                    aria-current={r.isPlayer ? "true" : undefined}
                    className={`h-11 border-b border-white/5 last:border-b-0 short:h-9 ${
                      r.isPlayer ? "bg-lc-volt/8 shadow-[inset_2px_0_0_var(--color-lc-volt)]" : ""
                    }`}
                  >
                    <td className="px-2">
                      <PositionBadge position={r.position} player={r.isPlayer} size="sm" className="min-w-10" />
                    </td>
                    {showGrid ? (
                      <td className="px-2 max-sm:hidden">
                        <PlacesGained gained={r.dnf ? null : placesGained(r.gridPosition, r.position)} />
                      </td>
                    ) : null}
                    <td className="max-w-0 px-2">
                      <span className="flex min-w-0 items-center gap-2.5">
                        {/* The team's colour: data, the one place it shows */}
                        <span aria-hidden className="h-4 w-1 shrink-0 rounded-full" style={{ backgroundColor: r.teamColorHex }} />
                        {r.name !== r.driverCode ? (
                          <span className="lc-mono w-8 shrink-0 text-lc-caption font-bold tracking-[0.08em] text-lc-slate">{r.driverCode.slice(0, 3)}</span>
                        ) : null}
                        <Tooltip content={r.name} describe={false}>
                          <span dir="auto" className={cx("truncate text-lc-ui font-semibold", r.isPlayer ? "text-lc-chalk" : "text-lc-fog")}>
                            {r.name}
                          </span>
                        </Tooltip>
                        {r.isPlayer ? <PlayerTag size="sm" /> : null}
                        {r.ai ? <AiTag size="sm" /> : null}
                      </span>
                    </td>
                    <td className="lc-data px-2 text-end text-lc-ui-sm text-lc-fog max-sm:hidden">{r.lapsCompleted}</td>
                    <td className="px-2 text-end whitespace-nowrap">
                      {(() => {
                        const rowReason = r.dq || r.dnf ? dnfReasonLabel(r.dnfReason, r.dq) : null;
                        return (
                          <span className="inline-flex flex-col items-end">
                            <span className="inline-flex items-center justify-end gap-2">
                              {r.dq ? <PenaltyBadge penalty={{ kind: "disqualified" }} size="sm" /> : null}
                              {r.penaltyS && !r.dq ? (
                                <Tooltip content={tx("penaltyTitle", { seconds: r.penaltyS.toFixed(1) })}>
                                  <span>
                                    <PenaltyBadge penalty={{ kind: "time", seconds: penaltySeconds(r.penaltyS) }} size="sm" />
                                  </span>
                                </Tooltip>
                              ) : null}
                              <span className={`lc-data text-lc-ui-sm ${timeTone(r, final)}`}><bdi>{timeOrGap(r, final)}</bdi></span>
                            </span>
                            {rowReason ? <span className="text-lc-micro leading-tight text-lc-fog">{rowReason}</span> : null}
                          </span>
                        );
                      })()}
                    </td>
                    <td className="px-2 text-end whitespace-nowrap max-sm:hidden">
                      <BestLap ms={r.bestLapMs} fastest={fastest} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {history && history.length > 0 ? <LastRaces history={history} /> : null}
          {/* On a phone the table keeps the little room there is, and the card comes after it */}
          {support && phone ? <SupportCard offer={support} /> : null}
        </div>

        {/* Elsewhere out of the scrolling list, so a long field doesn't push it out of sight */}
        {support && !phone ? <SupportCard offer={support} /> : null}

        <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2.5 border-t border-lc-line pt-3.5 short:pt-2.5">
          <PromptBar
            rule={false}
            className="me-auto max-sm:hidden"
            prompts={
              showClose
                ? [
                    { action: "select", label: tx("promptSelect") },
                    { action: "back", label: tx("promptClose") },
                  ]
                : [{ action: "select", label: tx("promptSelect") }]
            }
          />
          <div className="flex flex-wrap justify-end gap-2">
            {exportResults && results && results.length > 0 ? (
              <Button variant="ghost" icon={<Icon name="download" />} onClick={() => setExporting(true)}>
                {tx("export.open")}
              </Button>
            ) : null}
            {report && reportDrivers.length > 0 ? (
              <Button variant="ghost" icon={<Icon name="report" />} onClick={() => setReporting(true)}>
                {tx("report.open")}
              </Button>
            ) : null}
            {onRestart ? (
              <Button
                variant={primary === "restart" ? "primary" : "secondary"}
                icon={<Icon name="restart" />}
                onClick={onRestart}
                data-nav-default={startHere("restart")}
              >
                {tx("restart")}
              </Button>
            ) : null}
            {onWatchReplay ? (
              <Button
                variant={primary === "replay" ? "primary" : "secondary"}
                icon={<Icon name="replay" />}
                onClick={onWatchReplay}
                data-nav-default={startHere("replay")}
              >
                {tx("watchReplay")}
              </Button>
            ) : null}
            {onBackToLobby ? (
              <Button variant={primary === "back" ? "primary" : "secondary"} onClick={onBackToLobby} data-nav-default={startHere("back")}>
                {backLabel ?? tx("backToLobby")}
              </Button>
            ) : null}
            {nextRace ? <JoinNextRace {...nextRace} primary={primary === "next"} /> : null}
            {showClose && onClose ? (
              <Button variant="primary" onClick={onClose} data-nav-default={startHere("close")}>
                {tx("close")}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
      {report ? <ReportDriverDialog open={reporting} onClose={() => setReporting(false)} drivers={reportDrivers} report={report} /> : null}
      {exportResults ? <ResultsExportDialog open={exporting} onClose={() => setExporting(false)} exporter={exportResults} /> : null}
    </div>
  );
};

export const RaceResults = React.memo(RaceResultsView, sameRaceResults);

/** A best lap: the race's fastest in the best colour with the lap-time mark beside it, so colour is not alone */
const BestLap: React.FC<{ ms: number | null; fastest: boolean; large?: boolean }> = ({ ms, fastest, large = false }) => {
  const tx = useTranslations("hud.raceResults");
  return (
    <span
      className={cx(
        "lc-data inline-flex items-center gap-1.5",
        // ui-allow: text-arbitrary the summary's display figure; the roles stop at 18 px (h3) below a heading
        large ? "text-[22px] leading-tight" : "text-lc-ui-sm",
        fastest ? "text-lc-best" : "text-lc-chalk",
      )}
    >
      {fastest && !large ? <Icon name="lapTimes" size="xs" label={tx("fastestLapIcon")} /> : null}
      {formatLapTime(ms)}
    </span>
  );
};

/**
 * Places gained or lost from the grid: in the table the kit's PositionChange (a green arrow up, a red one down, a level
 * bar), a dash when it is not known; large in the player's summary, in the same marks
 */
const PlacesGained: React.FC<{ gained: number | null; large?: boolean }> = ({ gained, large = false }) => {
  const tx = useTranslations("hud.raceResults");
  if (!large) {
    return gained === null ? (
      <span className="lc-data inline-flex min-w-8 justify-center text-lc-caption text-lc-slate" role="img" aria-label={tx("notKnown")}>
        -
      </span>
    ) : (
      <PositionChange change={gained} />
    );
  }
  // ui-allow: text-arbitrary the summary's display figure; the roles stop at 18 px (h3) below a heading
  const size = "text-[22px] leading-tight";
  if (gained === null || gained === 0)
    return (
      <span className={`lc-data ${size} text-lc-slate`} role="img" aria-label={gained === 0 ? tx("noChange") : tx("notKnown")}>
        {gained === 0 ? "=" : "-"}
      </span>
    );
  const n = Math.abs(gained);
  const words = gained > 0 ? tx("placesGained", { count: n }) : tx("placesLost", { count: n });
  return (
    <span className={`lc-data inline-flex items-center gap-1 whitespace-nowrap ${size} ${gained > 0 ? "text-lc-gain" : "text-lc-loss"}`}>
      <Trend direction={gained > 0 ? "up" : "down"} size="0.75em" />
      <span aria-hidden>{n}</span>
      <span className="sr-only">{words}</span>
    </span>
  );
};

/**
 * The player's own race at a glance: the place, the places gained from the grid, the best lap. As the card opens
 * (`counting`) the place counts down from the grid slot to the finish, once
 */
const PlayerSummary: React.FC<{ me: RaceResultEntry; fieldSize: number; fastest: boolean; counting: boolean }> = ({ me, fieldSize, fastest, counting }) => {
  const tx = useTranslations("hud.raceResults");
  const gained = me.dnf ? null : placesGained(me.gridPosition, me.position);
  const reason = me.dq || me.dnf ? dnfReasonLabel(me.dnfReason, me.dq) : null;
  const finishDetail = me.dq
    ? reason
      ? tx("disqualifiedReason", { reason })
      : tx("disqualified")
    : me.dnf
      ? reason
        ? tx("retiredReason", { reason })
        : tx("retired")
      : tx("ofField", { count: fieldSize });
  // Each value says what it is in the words under it, with no label above
  const cell = "flex min-w-0 flex-col gap-0.5 px-4 py-2.5 short:px-3 short:py-1.5";
  const after = "lc-hint truncate";
  // From the grid slot to the finish, when the player moved (a place held shows at once)
  const countFrom = counting && !me.dnf && me.gridPosition !== undefined && me.gridPosition !== me.position ? me.gridPosition : undefined;
  return (
    <div className="grid grid-cols-3 gap-2.5 short:hidden" aria-label={tx("yourRace")}>
      <Well className={cell}>
        {/* ui-allow: text-arbitrary the summary's display figure; the roles stop at 18 px (h3) below a heading */}
        <span className={`lc-data text-[22px] leading-tight ${me.dnf ? "text-lc-loss" : "text-lc-volt"}`}>
          {me.dq ? (
            tx("dsq")
          ) : me.dnf ? (
            tx("dnf")
          ) : (
            // Remounted without a start once the reveal lands, so a press shows the finish at once
            <CountingNumber
              key={countFrom === undefined ? "still" : "count"}
              value={me.position}
              from={countFrom}
              duration="scene"
              format={(n) => tx("position", { position: Math.round(n) })}
            />
          )}
        </span>
        <Tooltip content={finishDetail} describe={false}>
          <span className={after}>{finishDetail}</span>
        </Tooltip>
      </Well>
      <Well className={cell}>
        <span className="leading-tight">
          <PlacesGained gained={gained} large />
        </span>
        <span className={after}>
          {me.gridPosition === undefined ? tx("gridUnknown") : tx("started", { position: me.gridPosition })}
        </span>
      </Well>
      <Well className={cell}>
        <span className="leading-tight">
          <BestLap ms={me.bestLapMs} fastest={fastest} large />
        </span>
        <span className={after}>{fastest ? tx("fastestLap") : tx("bestLap")}</span>
      </Well>
    </div>
  );
};

const circuitName = (id: string) => TRACKS.find((t) => t.id === id)?.name ?? id;
const shortDate = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });

/** The player's last few races, kept in this browser */
const LastRaces: React.FC<{ history: readonly RaceRecord[] }> = ({ history }) => {
  const tx = useTranslations("hud.raceResults.lastRaces");
  return (
    <section className="flex flex-col gap-2" aria-labelledby="lc-last-races">
      <h2 id="lc-last-races" className="lc-h3 px-2">
        {tx("title")}
      </h2>
      <table className="w-full border-collapse">
        <thead className="sr-only">
          <tr>
            <th scope="col">{tx("date")}</th>
            <th scope="col">{tx("circuit")}</th>
            <th scope="col">{tx("finish")}</th>
            <th scope="col">{tx("gained")}</th>
            <th scope="col">{tx("best")}</th>
          </tr>
        </thead>
        <tbody>
          {history.slice(0, 5).map((r) => (
            <tr key={r.id} className="h-9 border-b border-white/5 last:border-b-0 short:h-8">
              <td className="lc-data w-20 px-2 text-lc-caption whitespace-nowrap text-lc-slate">{shortDate(r.atMs)}</td>
              <td className="max-w-0 px-2">
                <Tooltip content={circuitName(r.trackId)} describe={false}>
                  <span className="block truncate text-lc-ui-sm font-semibold text-lc-fog">{circuitName(r.trackId)}</span>
                </Tooltip>
              </td>
              <td className="lc-data w-16 px-2 text-lc-ui-sm whitespace-nowrap">
                <span className={r.finish === null ? "text-lc-loss" : "text-lc-chalk"}>{r.finish === null ? tx("dnf") : tx("position", { position: r.finish })}</span>
                <span className="text-lc-slate">/{r.fieldSize}</span>
              </td>
              <td className="w-12 px-2">
                <PlacesGained gained={placesGained(r.grid, r.finish)} />
              </td>
              <td className="lc-data w-24 px-2 text-end text-lc-ui-sm text-lc-fog">{formatLapTime(r.bestLapMs)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
};

export interface NextRaceProps {
  /** Seconds between scheduled races */
  slotS: number;
  onJoin: () => void;
}

/** "Join the next race", with the time until its lights counting down */
const JoinNextRace: React.FC<NextRaceProps & { primary: boolean }> = ({ slotS, onJoin, primary }) => {
  const tx = useTranslations("hud.raceResults");
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  // Worked out every tick: past the join cut-off it rolls on to the race after
  const startsMs = nextRaceSlot(now, slotS).startsMs;
  return (
    <Button variant={primary ? "primary" : "secondary"} onClick={onJoin} data-nav-default={primary ? "" : undefined}>
      {tx.rich("joinNext", {
        countdown: countdownLabel(startsMs, now),
        time: (chunks) => <span className="lc-mono not-italic tabular-nums opacity-80">{chunks}</span>,
      })}
    </Button>
  );
};
