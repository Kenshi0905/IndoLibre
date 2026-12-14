"use client";

import { getActivePointToPoint } from "@/lib/track-data";
import React, { useMemo } from "react";
import { useTranslations } from "use-intl/react";
import type { CarTelemetry, RaceStatus, TireCompound } from "@/types/f1";
import {
  HUD_BEST,
  HUD_GAIN,
  HUD_GLASS,
  HUD_INFO,
  HUD_LBL,
  HUD_LOSS,
  HUD_SLATE,
  LAP_MARK_COLOR,
  deltaDigits,
  formatGap,
  formatLapClock,
  formatLapTime,
  formatSectorTime,
  lapMark,
  NO_TIME,
  sectorDone,
  type LapMark,
} from "./hud-format";
import { LibreCorsaMark } from "../ui/LibreCorsaLogo";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/icons/Icon";
import { CompoundGlyph } from "@/components/ui/badges/CompoundBadge";
import { DeltaBadge } from "@/components/ui/badges/DeltaBadge";
import { FlagIcon } from "@/components/ui/badges/FlagIcon";
import { PenaltyBadge } from "@/components/ui/badges/PenaltyBadge";
import { PositionBadge } from "@/components/ui/badges/PositionBadge";
import { InvalidTag, LapMarkGlyph } from "./styles/hud-style-parts";
import { usePitGap } from "./pit-clock";
import { SkinButton, skinCss, SkinPanel, useHudSkin } from "./styles/third-party-skin";
import { Button } from "@/components/ui/Button";
import { KeyCap } from "@/components/ui/prompts";
import { boardWords } from "@/lib/net/board-words";
import type { TrialUploadState } from "@/lib/net/challenge-upload";
import { useDisplayLap } from "./styles/third-party-parts";
import { challengePlaceLabel, type ChallengeTarget } from "@/lib/net/challenge-target";
import { finalLapState } from "@/lib/broadcast/final-lap";


import { raceClockText } from "@/components/hud/race-clock";
/** The tower's columns: position, livery bar, driver, gap, last lap against yours (the header and the rows share them) */
const TOWER_COLS = "grid grid-cols-[22px_4px_1fr_auto_40px] gap-2 pe-2.5 ps-2";

/**
 * The tower's column names, over `TowerRows`: the gap and last-lap values sit right-aligned under theirs, so the signed
 * last-lap column reads without a tooltip
 */
export const TowerHeader: React.FC<{ gaps?: "interval" | "leader" }> = ({ gaps = "interval" }) => {
  const tx = useTranslations("hud.timingPanels.tower");
  const L = useMemo(
    () => ({
      driver: tx("driver"),
      gap: tx("gap"),
      interval: tx("interval"),
      lastVsYouTitle: tx("lastVsYouTitle"),
      lastVsYou: tx.rich("lastVsYou", { br: () => <br /> }),
    }),
    [tx]
  );
  return (
    <div className={`${TOWER_COLS} items-end pt-2 pb-0.5 leading-[1.2] ${HUD_LBL}`}>
      <span />
      <span />
      <span>{L.driver}</span>
      <span className="text-end">{gaps === "leader" ? L.gap : L.interval}</span>
      {/* Set closer than the other labels, wrapping inside its 40 px (German's "vs. dich" goes to a third line) and held
          to the column's end, so a word wider than the column (French "Dernier") reaches a little into the gap before
          it, never past the card's edge, which cut the label off */}
      <span className="justify-self-end text-end tracking-[0.06em]" title={L.lastVsYouTitle}>
        {L.lastVsYou}
      </span>
    </div>
  );
};

/**
 * The tower's lines: position, livery bar, driver code with the tyre, fastest-lap and penalty badges, the gap (to the
 * car ahead or to the leader) and the last lap against the player's (yours against your best on your own line).
 * `TowerHeader` names the columns above them.
 */
export const TowerRows: React.FC<{
  race: RaceStatus;
  gaps?: "interval" | "leader";
  /** Kept for older callers: every tower now sets its rows in `lc-data` */
  mono?: boolean;
}> = ({ race, gaps = "interval" }) => {
  // The rows re-render every frame: their words are resolved once per language (the damage ones once per value)
  const tx = useTranslations("hud.timingPanels.tower");
  const tb = useTranslations("common.badges");
  const L = useMemo(() => {
    const damaged = new Map<number, { title: string; label: string }>();
    return {
      ai: tb("ai"),
      fastestLap: tx("fastestLap"),
      fastestLapShort: tx("fastestLapShort"),
      finished: tx("finished"),
      out: tx("out"),
      leader: tx("leader"),
      lead: tx("lead"),
      lastVsBestTitle: tx("lastVsBestTitle"),
      lastVsTheirsTitle: tx("lastVsTheirsTitle"),
      personalBest: tx("personalBest"),
      damaged: (percent: number) => {
        let d = damaged.get(percent);
        if (!d) {
          d = { title: tx("damagedTitle", { percent }), label: tx("damagedLabel", { percent }) };
          damaged.set(percent, d);
        }
        return d;
      },
    };
  }, [tx, tb]);
  const pitGap = usePitGap();
  const st = race.standings;
  const meIdx = st.findIndex((e) => e.isPlayer);
  const me = meIdx >= 0 ? st[meIdx] : undefined;
  const fastest = st.reduce<number | null>((m, e) => (e.bestLapMs && (m === null || e.bestLapMs < m) ? e.bestLapMs : m), null);
  // Interval: on the player's row and the one behind it the split gap (the time between the two cars at the same point,
  // as the Ahead / Behind box and the chasing chip read it), so the same gap never shows two values
  const splits = race.splits;
  const splitInterval = (i: number): number | null => {
    if (gaps !== "interval" || meIdx < 0) return null;
    if (i === meIdx && i > 0 && splits?.ahead?.driverCode === st[i - 1].driverCode) return splits.ahead.gapS;
    if (i === meIdx + 1 && splits?.behind?.driverCode === st[i].driverCode) return splits.behind.gapS;
    return null;
  };
  return (
    <ol className="m-0 list-none pt-0.5 pb-2">
      {st.map((e, i) => {
        const gap =
          i === 0 ? null : gaps === "leader" ? e.gapToLeaderS : (splitInterval(i) ?? e.intervalS ?? e.gapToLeaderS - st[i - 1].gapToLeaderS);
        // Their last lap against yours: − (loss) they were quicker, + (gain) you were
        const lastD = e.isPlayer
          ? e.lastLapMs && e.bestLapMs
            ? (e.lastLapMs - e.bestLapMs) / 1000
            : null
          : e.lastLapMs && me?.lastLapMs
            ? (e.lastLapMs - me.lastLapMs) / 1000
            : null;
        // A rival's gap that rounds to 0.00 is a tie: neutral, and shown without a sign
        const tie = lastD !== null && Math.abs(lastD) < 0.005;
        const lastColor = lastD === null || tie ? HUD_SLATE : lastD < 0 ? HUD_LOSS : HUD_GAIN;
        const purple = fastest !== null && e.bestLapMs === fastest;
        return (
          <li
            key={`${i}-${e.driverCode}`}
            title={e.name && e.name !== e.driverCode ? e.name : undefined}
            className={`lc-data ${TOWER_COLS} h-7.5 items-center text-[13px] ${
              e.isPlayer ? "bg-lc-volt text-lc-void" : "text-lc-chalk"
            }`}
          >
            <span className={`text-center ${e.isPlayer ? "" : "text-lc-slate"}`}>{i + 1}</span>
            <span className="h-4 rounded-full" style={{ backgroundColor: e.isPlayer ? "var(--color-lc-void)" : e.teamColorHex }} />
            <span className="flex min-w-0 items-center gap-1.5 tracking-[0.1em]">
              {/* The code is never cut short: a badge beside it gives way first */}
              <span className="shrink-0">{e.driverCode}</span>
              {e.ai ? (
                <Badge variant="outline" size="hud">
                  {L.ai}
                </Badge>
              ) : null}
              {e.compound ? <CompoundGlyph compound={e.compound} size={14} /> : null}
              {purple ? (
                <Badge tone="best" variant="solid" size="hud" title={L.fastestLap} aria-label={L.fastestLap}>
                  {L.fastestLapShort}
                </Badge>
              ) : null}
              {e.dq ? (
                <PenaltyBadge penalty={{ kind: "disqualified" }} size="hud" variant="solid" />
              ) : e.penaltyS ? (
                <PenaltyBadge penalty={{ kind: "time", seconds: Math.round(e.penaltyS) }} size="hud" variant="solid" bare />
              ) : null}
              {e.finished ? <FlagIcon flag="chequered" size={14} label={L.finished} /> : null}
              {!e.retired && e.damage !== undefined && e.damage >= 0.15 ? (
                <span
                  className={`inline-flex shrink-0 ${e.isPlayer ? "" : e.damage >= 0.6 ? "text-lc-loss" : "text-lc-caution"}`}
                  title={L.damaged(Math.round(e.damage * 100)).title}
                >
                  <Icon name="damage" size="xs" className="size-3" label={L.damaged(Math.round(e.damage * 100)).label} />
                </span>
              ) : null}
            </span>
            <span className={`text-[12px] ${e.retired ? (e.isPlayer ? "" : "text-lc-loss") : e.isPlayer ? "" : i === 0 ? "text-lc-fog" : "text-lc-slate"}`}>
              {e.retired ? L.out : (pitGap(e) ?? (gap === null ? (gaps === "leader" ? L.leader : L.lead) : `+${formatGap(gap)}`))}
            </span>
            <span
              className="text-end text-[10px]"
              style={{ color: e.isPlayer && lastD !== null ? "var(--color-lc-void)" : lastColor, opacity: lastD === null ? 0.5 : 1 }}
              title={e.isPlayer ? L.lastVsBestTitle : L.lastVsTheirsTitle}
            >
              {lastD === null
                ? ""
                : e.isPlayer && lastD <= 0.0005
                  ? L.personalBest
                  : tie
                    ? "0.00"
                    : `${lastD > 0 ? "+" : "−"}${Math.abs(lastD).toFixed(2)}`}
            </span>
          </li>
        );
      })}
    </ol>
  );
};

/** Race order (LibreCorsa telemetry timing tower): position, class/livery bar, driver code, gaps and last laps */
export const TimingTower: React.FC<{ race: RaceStatus; trackCode?: string; gaps?: "interval" | "leader" }> = ({ race, trackCode, gaps }) => {
  const tx = useTranslations("hud.timingPanels.tower");
  const region = useMemo(() => tx("region"), [tx]);
  // The player's own last lap (a lap down, the one after the leader's) says so in place of the count
  const final = finalLapState(race).player;
  const raceLap = Math.max(1, race.lap);
  // A timed race: its time left, until the time is up
  const clock = raceClockText(race);
  const lapText = useMemo(
    () =>
      final
        ? tx("finalLap")
        : (clock ??
          (race.totalLaps
            ? tx.rich("lapOf", { lap: raceLap, total: race.totalLaps, dim: (chunks) => <span className="opacity-40">{chunks}</span> })
            : tx("lap", { lap: raceLap }))),
    [tx, final, raceLap, race.totalLaps, clock]
  );
  return (
    <section aria-label={region} className={`w-[264px] overflow-hidden rounded-lc-tile ${HUD_GLASS}`}>
      {/* Pitboard header: mark, lap of laps, position and track code */}
      <div className="flex h-11 items-center gap-2.5 rounded-t-lc-tile rounded-b-lc-row bg-lc-chalk pe-3 ps-2 text-lc-void">
        <LibreCorsaMark className="h-7 w-7 shrink-0" />
        {final ? (
          <span className="lc-disp flex flex-1 items-center gap-1.5 text-[18px] leading-none">
            <FlagIcon flag="chequered" size={18} className="shrink-0" />
            {lapText}
          </span>
        ) : (
          <span className="lc-disp flex-1 text-[18px] leading-none">{lapText}</span>
        )}
        <span className="inline-flex items-center gap-1">
          <PositionBadge position={race.position} player size="sm" />
          <span className="lc-data text-[11px] text-lc-void/60">/{race.fieldSize}</span>
        </span>
        {trackCode ? <span className={`${HUD_LBL} text-lc-void/60`}>{trackCode}</span> : null}
      </div>
      <TowerHeader gaps={gaps} />
      <TowerRows race={race} gaps={gaps} />
    </section>
  );
};

interface LapPanelProps {
  telemetry: CarTelemetry;
  deltaS: number | null;
  /** The running lap was cut (`useLapInvalid`): its clock stays crimson until the next lap */
  lapInvalid: boolean;
}

/**
 * Sector state (`lapMark`): best, personal best or slower once done, info in progress, a faint line to come. A sector
 * without a time of this lap (the grid's out-lap starts in sector 3) is one to come, not a best
 */
function sectorCells(telemetry: CarTelemetry) {
  return [0, 1, 2].map((idx) => {
    const sec = (idx + 1) as 1 | 2 | 3;
    const done = sectorDone(telemetry, idx);
    const active = sec === telemetry.currentSector;
    const t = done ? telemetry.sectorTimesMs[idx] : null;
    const mark: LapMark | null = t !== null ? lapMark(t, telemetry.bestSectorTimesMs[idx], !telemetry.race) : null;
    const color = mark ? LAP_MARK_COLOR[mark] : active ? HUD_INFO : "var(--color-lc-line)";
    return { sec, t, color, done, active, mark };
  });
}

/** Current lap time, live delta bar & badge, 3-sector telemetry cells, and last / best lap comparison */
export const LapPanel: React.FC<LapPanelProps> = ({ telemetry, deltaS, lapInvalid }) => {
  // The panel re-renders every frame: its words are resolved once per language (the counter once per lap)
  const tx = useTranslations("hud.timingPanels.lap");
  const L = useMemo(
    () => ({
      region: tx("region"),
      outLap: tx("outLap"),
      sectors: [1, 2, 3].map((sector) => tx("sector", { sector })),
      last: tx("last"),
      best: tx("best"),
      noRefLap: tx("noRefLap"),
      lastLap: tx("lastLap"),
      bestLap: tx("bestLap"),
    }),
    [tx]
  );
  const sectors = sectorCells(telemetry);
  const lap = useDisplayLap(telemetry);
  // A point-to-point course counts runs, a circuit laps
  const lapKind = getActivePointToPoint() ? "run" : "lap";
  const lapCounter = useMemo(() => tx("counter", { kind: lapKind, lap }), [tx, lapKind, lap]);
  // On a solo out-lap no lap is timed yet; during a race the counter always matches the race lap
  const lapWord = telemetry.outLap && !telemetry.race ? L.outLap : lapCounter;
  // A cut lap is invalid: the clock shows it in the loss colour, with the word, until the next lap starts
  const timeColor = lapInvalid ? HUD_LOSS : "var(--color-lc-chalk)";

  // Normalized delta bar (-1.0s to +1.0s): ahead fills green to the left of centre, behind red to the right
  const deltaNorm = deltaS !== null ? Math.max(-1, Math.min(1, deltaS / 1.0)) : 0;

  return (
    <section aria-label={L.region} className={`w-[256px] rounded-lc-card p-3.5 ${HUD_GLASS}`}>
      {/* Header: lap counter and live delta pill */}
      <div className="flex items-center justify-between gap-2">
        <span className="lc-data inline-flex items-center gap-2 text-[13px] tracking-[0.1em] text-lc-chalk uppercase">
          {lapWord}
        </span>
        {deltaS !== null ? (
          <DeltaBadge seconds={deltaS} digits={deltaDigits(deltaS)} size="sm" variant="solid" />
        ) : (
          <span className={HUD_LBL}>{L.noRefLap}</span>
        )}
      </div>

      {/* Live delta gauge */}
      <div className="relative my-2.5 h-1.5 w-full overflow-hidden rounded-full bg-lc-titanium">
        {/* Each half scales from the centre (transform only, so the gauge never re-lays out) */}
        {deltaS !== null ? (
          <span
            className={`absolute inset-y-0 w-1/2 transition-transform duration-100 ease-linear ${
              deltaNorm <= 0 ? "right-1/2 origin-right bg-lc-gain" : "left-1/2 origin-left bg-lc-loss"
            }`}
            style={{ transform: `scaleX(${Math.abs(deltaNorm)})` }}
          />
        ) : null}
        <span className="absolute inset-y-0 left-1/2 w-px bg-lc-chalk/50" />
      </div>

      {/* Current lap clock */}
      <div className="flex items-center gap-2">
        <span className="lc-data text-[38px] leading-none tracking-[-0.01em]" style={{ color: timeColor }}>
          {formatLapClock(telemetry)}
        </span>
        {lapInvalid ? <InvalidTag /> : null}
      </div>

      {/* Sector cells */}
      <div className="mt-2.5 grid grid-cols-3 gap-1">
        {sectors.map((s) => (
          <div key={s.sec} className="rounded-lc-nub bg-white/5 px-2 py-1.5">
            <div className="h-1 rounded-full" style={{ backgroundColor: s.color }} />
            <div className={`${HUD_LBL} mt-1.25`} style={s.active ? { color: HUD_INFO } : undefined}>
              {L.sectors[s.sec - 1]}
            </div>
            <div className="lc-data flex items-center gap-1 text-[12px]" style={{ color: s.done ? "var(--color-lc-chalk)" : HUD_SLATE }}>
              {s.done ? formatSectorTime(s.t) : NO_TIME}
              {s.mark ? <LapMarkGlyph mark={s.mark} /> : null}
            </div>
          </div>
        ))}
      </div>

      {/* Last and best lap */}
      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-lc-line pt-2.5">
        <div>
          <div className={HUD_LBL}>{L.lastLap}</div>
          <div className="lc-data text-[15px] text-lc-chalk/90">{formatLapTime(telemetry.lastLapTimeMs)}</div>
        </div>
        <div className="text-end">
          <div className={HUD_LBL}>{L.bestLap}</div>
          <div className="lc-data text-[15px]" style={{ color: telemetry.bestLapTimeMs ? HUD_BEST : "var(--color-lc-chalk)" }}>
            {formatLapTime(telemetry.bestLapTimeMs)}
          </div>
        </div>
      </div>
    </section>
  );
};

/** The time trial's target while a weekly or permanent trial is driven: the player's best, P1, and the place */
export interface ChallengeTargetPanelProps {
  /** The board's numbers; null before a first read answered (the upload line and the restart still show) */
  target: ChallengeTarget | null;
  /** What became of the last trial lap's upload (challenge-upload.ts); null with nothing to say */
  upload?: TrialUploadState | null;
  /** Retry a failed upload, or post the lap automatic posting kept back */
  onPostAgain?: () => void;
  /** Restart from a flying start, and the key (or button) bound to it as its cap reads; null when unbound */
  onFlyingLap?: () => void;
  flyingLapKey?: string | null;
  /** A permanent trial (Middle Gear Lap Board) rather than the weekly challenge */
  permanent?: boolean;
}

export const ChallengeTargetPanel: React.FC<ChallengeTargetPanelProps> = ({ target, upload = null, onPostAgain, onFlyingLap, flyingLapKey = null, permanent = false }) => {
  const skin = useHudSkin();
  const tx = useTranslations("hud.timingPanels.challenge");
  const L = useMemo(
    () => ({
      region: tx("region"),
      regionTrial: tx("regionTrial"),
      yourBest: tx("yourBest"),
      weekFastest: tx("weekFastest"),
      boardFastest: tx("boardFastest"),
    }),
    [tx]
  );
  const trial = target?.permanent ?? permanent;
  const label = trial ? L.regionTrial : L.region;
  const fastestLabel = trial ? L.boardFastest : L.weekFastest;
  const again = upload && (upload.state === "failed" || upload.state === "autoOff") && onPostAgain ? onPostAgain : undefined;
  /** The upload line's words */
  const uploadLine = (u: TrialUploadState): string => {
    switch (u.state) {
      case "sending":
        return tx("uploadSending");
      case "uploaded":
        return u.place !== null && u.place >= 1 ? tx("uploadPlace", { place: String(u.place) }) : tx("uploaded");
      case "notEligible":
        return tx("notEligible", { reason: boardWords(u.reason) });
      case "notFaster":
        return tx("notFaster");
      case "autoOff":
        return tx("autoOff");
      case "failed":
        return u.reason ? tx("uploadFailed", { reason: boardWords(u.reason) }) : tx("uploadFailedPlain");
    }
  };
  // A pressed HUD button lets go of the focus at once: Space (boost) must never press it again
  const action = (text: string, run: () => void, title?: string, cap?: string | null) => {
    const press = (e: React.MouseEvent<HTMLButtonElement>) => {
      e.currentTarget.blur();
      run();
    };
    return skin ? (
      <SkinButton onClick={press} title={title} className="h-7 shrink-0 gap-1.5 px-2.5 text-[11px] font-bold uppercase">
        {text}
        {cap ? <span className="lc-mono text-[10px] opacity-80">{cap}</span> : null}
      </SkinButton>
    ) : (
      <Button size="sm" variant="secondary" onClick={press} title={title} className="shrink-0">
        {text}
        {cap ? <KeyCap>{cap}</KeyCap> : null}
      </Button>
    );
  };
  const content = (
    <>
      {target ? (
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className={skin ? `text-[9px] font-bold tracking-[0.08em] uppercase ${skinCss.inkDim}` : HUD_LBL}>{L.yourBest}</div>
            <div className={`lc-data text-[15px] ${skin ? skinCss.ink : "text-lc-chalk"}`}>{formatLapTime(target.bestMs)}</div>
          </div>
          <div className="text-end">
            <div className={skin ? `text-[9px] font-bold tracking-[0.08em] uppercase ${skinCss.inkDim}` : HUD_LBL}>{fastestLabel}</div>
            <div className="lc-data text-[15px]" style={{ color: HUD_BEST }}>
              {formatLapTime(target.leaderMs)}
            </div>
          </div>
        </div>
      ) : null}
      {target ? (
        <div className={`lc-data mt-2 border-t pt-2 text-[12px] ${skin ? `${skinCss.divider} ${skinCss.inkSoft}` : "border-lc-line text-lc-fog"}`}>
          {challengePlaceLabel(target)}
        </div>
      ) : null}
      {upload ? (
        // Polite: a screen reader hears the upload's outcome once it changes
        <div
          role="status"
          className={`mt-2 flex items-center justify-between gap-2 text-[12px] ${target ? `border-t pt-2 ${skin ? skinCss.divider : "border-lc-line"}` : ""} ${
            upload.state === "uploaded" ? (skin ? skinCss.ink : "text-lc-chalk") : upload.state === "notEligible" || upload.state === "failed" ? (skin ? skinCss.inkCaution : "text-lc-caution") : skin ? skinCss.inkSoft : "text-lc-fog"
          }`}
        >
          <span className="min-w-0">{uploadLine(upload)}</span>
          {again ? action(upload.state === "autoOff" ? tx("post") : tx("retry"), again) : null}
        </div>
      ) : null}
      {onFlyingLap ? (
        <div className="mt-2 flex justify-end">
          {action(tx("flyingLap"), onFlyingLap, flyingLapKey ? tx("flyingLapTitleKey", { key: flyingLapKey }) : tx("flyingLapTitle"), flyingLapKey)}
        </div>
      ) : null}
    </>
  );
  if (skin) {
    return (
      <SkinPanel cut="sm" className="pointer-events-auto w-[256px]" innerClassName="px-3.5 py-3">
        <section aria-label={label}>{content}</section>
      </SkinPanel>
    );
  }
  return (
    <section aria-label={label} className={`pointer-events-auto w-[256px] rounded-lc-card px-3.5 py-3 ${HUD_GLASS}`}>
      {content}
    </section>
  );
};
