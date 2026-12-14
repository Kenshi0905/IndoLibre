"use client";

/**
 * GT-Like, top left: the position and lap plate, and the running order under it (everyone in a small field; past
 * `ORDER_ROWS`, the top three and a window round the player). Each row: its place, the driver, online the connection,
 * the gap to the player with a bar for its size (log scale) and an arrow for whether it shrank or grew since the same
 * point a lap ago. Hard Blade plates.
 */
import React, { useEffect, useRef, useState } from "react";
import type { CarTelemetry, RaceStandingEntry } from "@/types/f1";
import { Icon } from "@/components/ui/icons/Icon";
import { Trend } from "@/components/ui/icons/Trend";
import { getActivePointToPoint } from "@/lib/track-data";
import type { PeerNetStats } from "@/lib/sim/multiplayer-sync";
import { formatGap, formatLapTime, sessionWord } from "../hud-format";
import { driverLabel } from "../third-party-data";
import { useDisplayLap } from "../styles/third-party-parts";
import { fastestLap, onFinalLap } from "../styles/game-style-parts";
import { DEEP, LBL, LBL_TYPE, PLATE } from "../styles/BladeParts";
import { GapTrendTracker, gapBarFraction, type GapTrend } from "./gap-trend";
import { NET_STEPS, netStatsFor, netSteps } from "./net-meter";
import type { GtWords } from "./words";

import { raceClockText } from "@/components/hud/race-clock";
import { useTranslations } from "use-intl/react";
/** The longest list shown whole; past it the top three, a break and a window round the player */
const ORDER_ROWS = 8;
const TOP = 3;

const MONO = "lc-mono leading-none font-semibold whitespace-nowrap";

/**
 * Briefly lights the position when the player gains a place. The next change of place (or the race's end) puts the
 * light out with its timer, so a place lost straight back is never left lit
 */
function usePositionGain(pos: number | undefined): boolean {
  const prev = useRef<number | undefined>(pos);
  const [flash, setFlash] = useState(false);
  useEffect(() => {
    if (pos !== undefined && prev.current !== undefined && pos < prev.current) {
      setFlash(true);
      const id = window.setTimeout(() => setFlash(false), 600);
      prev.current = pos;
      return () => {
        window.clearTimeout(id);
        setFlash(false);
      };
    }
    prev.current = pos;
  }, [pos]);
  return flash;
}

export const GtPositionPlate: React.FC<{ t: CarTelemetry; w: GtWords; lapInvalid: boolean }> = ({ t, w, lapInvalid }) => {
  const race = t.race;
  const lap = useDisplayLap(t);
  const final = onFinalLap(t);
  const gained = usePositionGain(race?.phase === "racing" ? race.position : undefined);
  // A timed race: its time left in place of the lap of the race, until the time is up
  const tc = useTranslations("hud.raceClock");
  const clock = raceClockText(race);

  if (!race) {
    const kind = getActivePointToPoint() ? "run" : "lap";
    return (
      <section aria-label={w.lapTimer} className={`flex h-11 w-full items-center gap-3 px-4 text-lc-chalk ${PLATE}`}>
        <span className={`${MONO} min-w-0 truncate text-[17px] font-bold uppercase`}>{t.outLap ? w.outLap : w.sessionLap(sessionWord(t), kind, lap)}</span>
        {lapInvalid ? <Icon name="trackLimits" size="xs" label={w.invalidLap} className="size-4 text-lc-loss" /> : null}
      </section>
    );
  }

  return (
    <section aria-label={w.positionOf(race.position, race.fieldSize)} className={`relative flex h-[58px] w-full items-stretch text-lc-chalk ${PLATE}`}>
      {/* The place: a volt tile, chalk for a moment after a place is gained */}
      <span
        className={`flex w-[74px] shrink-0 items-center justify-center [clip-path:polygon(0_0,100%_0,calc(100%-12px)_100%,0_100%)] ${
          gained ? "bg-lc-chalk" : "bg-lc-volt"
        } text-lc-void`}
      >
        <b className="lc-disp text-[40px] leading-none tracking-[-0.02em]">{race.position}</b>
      </span>
      <span className={`${MONO} flex items-center pr-3 pl-2 text-[17px] text-lc-fog`}>/{race.fieldSize}</span>
      <i aria-hidden className="my-3 w-px -skew-x-12 bg-white/14" />
      <span className="flex min-w-0 flex-1 flex-col justify-center gap-[7px] px-4">
        <span className={final ? `${LBL_TYPE} text-lc-loss` : LBL}>{final ? w.finalLap : clock !== null ? tc("timeLeft") : w.lap}</span>
        <span className={`${MONO} text-[20px]`}>
          {clock ?? lap}
          {race.totalLaps ? <span className="text-lc-slate">/{race.totalLaps}</span> : null}
        </span>
      </span>
      {final ? <i aria-hidden className="absolute inset-x-0 bottom-0 h-[3px] bg-lc-loss" /> : null}
    </section>
  );
};

/** Five steps of a driver's connection: lit up to its reading, dim while it is measured */
const NetMeter: React.FC<{ stats: PeerNetStats | undefined; w: GtWords }> = ({ stats, w }) => {
  const steps = netSteps(stats);
  const color = steps >= 4 ? "bg-lc-gain" : steps >= 3 ? "bg-lc-caution" : "bg-lc-loss";
  return (
    <span role="img" aria-label={steps === 0 ? w.measuring : w.connection(steps)} className="flex h-3 shrink-0 items-end gap-px">
      {STEP_INDEX.map((i) => (
        <i key={i} className={`block w-[3px] ${i < steps ? color : "bg-white/14"}`} style={{ height: STEP_H[i] }} />
      ))}
    </span>
  );
};
const STEP_INDEX = Array.from({ length: NET_STEPS }, (_, i) => i);
const STEP_H = STEP_INDEX.map((i) => `${4 + i * 2}px`);

/** Whether a gap's change is good news for the player: closing on a car ahead, or a car behind dropping back */
function trendTone(trend: GapTrend, ahead: boolean): string {
  if (trend === "steady") return "text-lc-slate";
  return (trend === "closing") === ahead ? "text-lc-gain" : "text-lc-loss";
}

const GapCell: React.FC<{ gapS: number; trend: GapTrend; w: GtWords }> = ({ gapS, trend, w }) => {
  const ahead = gapS < 0;
  const frac = gapBarFraction(gapS);
  return (
    <>
      <span className={`${MONO} w-[52px] shrink-0 text-right text-[12px] ${ahead ? "text-lc-chalk" : "text-lc-fog"}`}>
        {ahead ? "−" : "+"}
        {formatGap(Math.abs(gapS), true)}
      </span>
      {/* The bar: tenths read near, tens of seconds still fit */}
      <span aria-hidden className="relative h-[5px] w-9 shrink-0 bg-white/8">
        <i className={`absolute inset-y-0 left-0 w-full origin-left ${ahead ? "bg-lc-info" : "bg-lc-fog/70"}`} style={{ transform: `scaleX(${frac.toFixed(3)})` }} />
      </span>
      <span className={`flex w-2.5 shrink-0 justify-center ${trend ? trendTone(trend, ahead) : ""}`}>
        {trend === "closing" || trend === "opening" ? (
          <Trend direction={trend === "closing" ? "down" : "up"} size={8} label={w.trend[trend]} />
        ) : trend === "steady" ? (
          <i role="img" aria-label={w.trend.steady} className="block h-px w-2 bg-current" />
        ) : null}
      </span>
    </>
  );
};

/**
 * The rows drawn, as indices into the standings (−1: the break), written into `out`: everyone up to `ORDER_ROWS`; past
 * that the top three, a break, and the window round the player
 */
function orderWindow(count: number, me: number, out: number[]): number[] {
  out.length = 0;
  if (count <= ORDER_ROWS) {
    for (let i = 0; i < count; i++) out.push(i);
    return out;
  }
  if (me < ORDER_ROWS - 1) {
    for (let i = 0; i < ORDER_ROWS; i++) out.push(i);
    return out;
  }
  const span = ORDER_ROWS - TOP;
  const start = Math.min(Math.max(TOP, me - 2), count - span);
  for (let i = 0; i < TOP; i++) out.push(i);
  out.push(-1);
  for (let i = start; i < start + span; i++) out.push(i);
  return out;
}

export const GtRunningOrder: React.FC<{ t: CarTelemetry; lapLengthM: number; netStats?: readonly PeerNetStats[]; w: GtWords }> = ({
  t,
  lapLengthM,
  netStats,
  w,
}) => {
  const race = t.race;
  const tracker = useRef<GapTrendTracker | null>(null);
  tracker.current ??= new GapTrendTracker();
  const buf = useRef<{ rows: number[]; codes: string[]; gaps: number[] }>({ rows: [], codes: [], gaps: [] });
  if (!race) return null;
  const standings = race.standings;
  const meIdx = standings.findIndex((e) => e.isPlayer);
  const me = meIdx >= 0 ? standings[meIdx] : undefined;
  const racing = race.phase === "racing";

  // The lap trend: each car's gap to the player sampled round the player's lap
  if (racing && me && me.raceDistM !== undefined && lapLengthM > 0) {
    const { codes, gaps } = buf.current;
    codes.length = 0;
    gaps.length = 0;
    for (const e of standings) {
      if (e.isPlayer) continue;
      codes.push(e.driverCode);
      gaps.push(e.gapToLeaderS - me.gapToLeaderS);
    }
    tracker.current.sample(t.runId ?? 0, me.raceDistM / lapLengthM, codes, gaps);
  }

  const rows = orderWindow(standings.length, Math.max(0, meIdx), buf.current.rows);
  const fastest = racing ? fastestLap(t) : null;
  const online = Boolean(race.multiplayer && netStats && netStats.length > 0);

  const row = (e: RaceStandingEntry, pos: number) => {
    const gapS = me && !e.isPlayer ? e.gapToLeaderS - me.gapToLeaderS : 0;
    const trend = racing && !e.isPlayer && !e.retired ? tracker.current!.trend(e.driverCode, gapS) : null;
    return (
      <div
        key={e.driverCode}
        className={`flex h-6 items-center gap-2 pr-2.5 ${e.isPlayer ? "bg-lc-volt text-lc-void" : "text-lc-chalk"} ${e.retired ? "opacity-45" : ""}`}
      >
        <span className={`${MONO} flex h-full w-7 shrink-0 items-center justify-center text-[12px] ${e.isPlayer ? "bg-lc-void/14" : `${DEEP} text-lc-fog`}`}>
          {pos}
        </span>
        <i aria-hidden className="h-3.5 w-[3px] shrink-0" style={{ backgroundColor: e.isPlayer ? "var(--color-lc-void)" : e.teamColorHex }} />
        <span className={`${MONO} min-w-0 flex-1 truncate text-[12px] font-bold tracking-[0.04em] uppercase`}>{driverLabel(e)}</span>
        {online && !e.isPlayer && !e.ai ? <NetMeter stats={netStatsFor(netStats, e)} w={w} /> : null}
        {e.retired ? (
          <span className={`${LBL_TYPE} text-lc-slate`}>{w.out}</span>
        ) : e.finished ? (
          <Icon name="chequered" size="xs" className="size-3.5" />
        ) : e.isPlayer ? (
          racing && pos > 1 ? (
            <span title={w.gapToLeader} className={`${MONO} text-[12px]`}>
              +{formatGap(e.gapToLeaderS, true)}
            </span>
          ) : racing ? (
            <span className={`${LBL_TYPE} text-lc-void/70`}>{w.leader}</span>
          ) : null
        ) : racing ? (
          <GapCell gapS={gapS} trend={trend} w={w} />
        ) : null}
      </div>
    );
  };

  return (
    <div className="flex w-full flex-col gap-1">
      <section aria-label={w.runningOrder} className={`flex w-full flex-col py-1 ${PLATE}`}>
        {rows.map((i, k) =>
          i < 0 ? <i key={`break-${k}`} aria-hidden className="mx-2.5 my-1 block h-px bg-white/16" /> : row(standings[i], i + 1),
        )}
      </section>
      {fastest ? (
        <div title={w.fastestLap} className={`flex h-6 w-full items-center gap-2 pr-2.5 text-lc-chalk ${PLATE}`}>
          <span className={`${MONO} flex h-full w-7 shrink-0 items-center justify-center bg-lc-best text-[10px] font-extrabold text-lc-void`}>{w.fastestLapShort}</span>
          <span className={`${MONO} min-w-0 flex-1 truncate text-[12px] font-bold uppercase`}>{driverLabel(fastest.entry)}</span>
          <span className={`${MONO} text-[12px] text-lc-best-ink`}>{formatLapTime(fastest.ms)}</span>
        </div>
      ) : null}
    </div>
  );
};
