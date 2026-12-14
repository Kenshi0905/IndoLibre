"use client";

import React from "react";
import type { CarTelemetry } from "@/types/f1";
import type { WeatherHudState } from "@/components/hud/WeatherBadge";
import { Icon } from "@/components/ui/icons/Icon";
import type { IconName } from "@/components/ui/icons/registry";
import { formatDeltaFit, formatLapClock, formatLapTime, sessionWord } from "../hud-format";
import { dayClock, formatClock, sessionBestLapMs } from "../third-party-data";
import { predictedLap } from "../gt-sim-data";
import { useDisplayLap, useSessionClock } from "./third-party-parts";
import { DEEP, LBL, LBL_TYPE, PLATE, Rule, SLANT_RIGHT, TAG, VAL, type GtSimWords } from "./GtSimParts";

import { raceClockText } from "@/components/hud/race-clock";
import { useTranslations } from "use-intl/react";
/**
 * The ACC-Like layout's timing (top left) and its session bar (top centre), laid out as a GT3 sim's race screen:
 * position over the field, the running lap with its live delta box, best, last and predicted laps and the lap count
 * on one plate; the session, the lap of the race (or the time left) and the time of day on one bar.
 */

export const TIMING_W = 340;
export const SESSION_H = 30;

/* ------------------------------------------------------------------------------------------------------------------ */
/* Timing plate                                                                                                        */
/* ------------------------------------------------------------------------------------------------------------------ */

const CELL = "relative flex min-w-0 flex-col gap-[6px] px-3 py-2";

export const TimingPlate: React.FC<{ t: CarTelemetry; deltaS: number | null; lapInvalid: boolean; w: GtSimWords }> = ({ t, deltaS, lapInvalid, w }) => {
  const race = t.race;
  const lap = useDisplayLap(t);
  const known = deltaS !== null && Number.isFinite(deltaS) && !t.outLap;
  const predicted = predictedLap(t, deltaS);
  const sessionBest = sessionBestLapMs(t);
  const bestIsSession = t.bestLapTimeMs !== null && sessionBest !== null && t.bestLapTimeMs <= sessionBest + 0.5;
  // A lap race counts down the laps left (the one under way among them), anything else the laps done
  const lapsLeft = race?.totalLaps ? Math.max(0, race.totalLaps - lap + 1) : null;
  const lapsDone = Math.max(0, lap - 1);
  // A timed race counts down its time until the time is up (then its laps, as a race over laps)
  const clock = raceClockText(race);
  const tc = useTranslations("hud.raceClock");
  return (
    <section aria-label={w.timing} className={`w-[340px] text-lc-chalk ${PLATE}`}>
      {/* Head: position over the field, and the laps */}
      <div className={`flex h-[38px] items-stretch ${DEEP}`}>
        {race ? (
          <div
            role="img"
            aria-label={w.positionOf(race.position, race.fieldSize)}
            className={`flex items-baseline gap-1 bg-lc-chalk pr-4 pl-3 text-lc-void ${SLANT_RIGHT}`}
          >
            <b className="lc-disp self-center text-[24px] leading-none">P{race.position}</b>
            <span className="lc-mono self-center text-[13px] leading-none font-bold opacity-60">/{race.fieldSize}</span>
          </div>
        ) : null}
        <div className="flex flex-1 items-center justify-between gap-2 px-3">
          <span className={LBL}>{clock !== null ? tc("timeLeft") : lapsLeft !== null ? w.lapsLeft : w.laps}</span>
          <span className={`${VAL} text-[17px]`}>{clock ?? lapsLeft ?? lapsDone}</span>
        </div>
      </div>
      {/* The running lap and its delta box */}
      <div className="flex items-center justify-between gap-3 px-3 pt-2.5 pb-2">
        <span className={`${VAL} text-[34px] tracking-[-0.02em] ${lapInvalid ? "text-lc-loss" : ""}`}>{formatLapClock(t)}</span>
        <span className="flex flex-col items-end gap-1">
          {lapInvalid ? (
            <span className={`${TAG} bg-lc-loss text-lc-chalk`}>
              <Icon name="trackLimits" size="xs" className="size-3" />
              {/* Its own span: the out-lap tag reuses this one, and a bare text node beside the icon is one a browser's
                  page translation swaps, which React then fails to remove (#336) */}
              <span>{w.invalid}</span>
            </span>
          ) : t.outLap ? (
            <span className={`${TAG} bg-lc-titanium text-lc-fog`}>{w.outLap}</span>
          ) : null}
          <span
            className={`${VAL} min-w-[84px] px-2 py-1 text-center text-[17px] ${
              !known ? "bg-lc-titanium text-lc-slate" : deltaS <= 0 ? "bg-lc-gain text-lc-void" : "bg-lc-loss text-lc-chalk"
            }`}
          >
            {known ? formatDeltaFit(deltaS) : "--.---"}
          </span>
        </span>
      </div>
      {/* Best, last and predicted */}
      <div className={`grid grid-cols-3 border-t border-white/7`}>
        <div className={CELL}>
          <span className={LBL}>{w.best}</span>
          <b className={`${VAL} text-[15px] ${t.bestLapTimeMs ? (bestIsSession ? "text-lc-best" : "text-lc-gain") : "text-lc-slate"}`}>
            {formatLapTime(t.bestLapTimeMs)}
          </b>
        </div>
        <div className={CELL}>
          <Rule />
          <span className={LBL}>{w.last}</span>
          <b className={`${VAL} inline-flex items-center gap-1 text-[15px] ${t.lastLapValid === false && t.lastLapTimeMs ? "text-lc-loss" : t.lastLapTimeMs ? "" : "text-lc-slate"}`}>
            {formatLapTime(t.lastLapTimeMs)}
          </b>
        </div>
        <div className={CELL}>
          <Rule />
          <span className={LBL}>{w.pred}</span>
          <b className={`${VAL} text-[15px] ${predicted === null || !known ? "text-lc-slate" : lapInvalid ? "text-lc-dim" : deltaS <= 0 ? "text-lc-gain" : "text-lc-loss"}`}>
            {formatLapTime(predicted)}
          </b>
        </div>
      </div>
    </section>
  );
};

/* ------------------------------------------------------------------------------------------------------------------ */
/* Session bar                                                                                                         */
/* ------------------------------------------------------------------------------------------------------------------ */

/** The sky's icon for the time of day */
function skyIcon(h: number): IconName {
  const hour = ((h % 24) + 24) % 24;
  if (hour < 5.5 || hour >= 20.5) return "night";
  if (hour < 7.5) return "dawn";
  if (hour < 17) return "day";
  if (hour < 19) return "goldenHour";
  return "dusk";
}

const BAR_CELL = "relative flex h-full items-center gap-2 px-3.5";

export const SessionBar: React.FC<{ t: CarTelemetry; weather: WeatherHudState | null | undefined; w: GtSimWords }> = ({ t, weather, w }) => {
  const race = t.race;
  const lap = useDisplayLap(t);
  const sessionS = useSessionClock();
  const q = t.qualifying;
  return (
    <div role="group" aria-label={w.session} className={`flex h-[30px] items-stretch text-lc-chalk ${PLATE}`}>
      <span className={`${BAR_CELL} ${DEEP}`}>
        <span className={`${LBL_TYPE} text-lc-fog`}>{race ? w.race : sessionWord(t)}</span>
      </span>
      <span className={BAR_CELL}>
        <Rule />
        {race ? (
          <b className={`${VAL} text-[15px]`}>{raceClockText(race) ?? (race.totalLaps ? w.lapOf(lap, race.totalLaps) : w.lap(lap))}</b>
        ) : q ? (
          <>
            <Icon name="time" size="xs" className="size-3.5 text-lc-slate" />
            <b className={`${VAL} text-[15px] ${q.remainingS < 60 ? "text-lc-caution" : ""}`}>{formatClock(q.remainingS)}</b>
            <span className={LBL}>{w.timeLeft}</span>
          </>
        ) : (
          <b className={`${VAL} text-[15px]`}>{w.lap(lap)}</b>
        )}
      </span>
      {!race && !q ? (
        <span className={BAR_CELL}>
          <Rule />
          <Icon name="time" size="xs" className="size-3.5 text-lc-slate" />
          <b className={`${VAL} text-[15px]`}>{formatClock(sessionS)}</b>
        </span>
      ) : null}
      {weather ? (
        <span className={BAR_CELL}>
          <Rule />
          <Icon name={skyIcon(weather.clockH)} size="xs" className="size-3.5 text-lc-slate" />
          <b className={`${VAL} text-[15px]`}>{dayClock(weather.clockH)}</b>
        </span>
      ) : null}
    </div>
  );
};
