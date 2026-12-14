"use client";

/**
 * GT-Like, top centre: the lap timer. Three sector segments across its top (each lit in its mark's colour once
 * driven, the running one filling against its best), the lap clock in the middle that never moves, the sector or lap
 * just completed on the left (its mark: the session's best, the player's best or slower), and the gap to the best on
 * the right (the live delta while driving, the completed split's gap as it flashes). A best sector or lap chimes.
 */
import React, { useEffect, useRef } from "react";
import type { CarTelemetry } from "@/types/f1";
import { Icon } from "@/components/ui/icons/Icon";
import { playHudCue } from "@/lib/audio/hud-cues";
import { LAP_MARK_COLOR, formatDeltaFit, formatLapClock, formatLapTime, lapClockMs, lapMark, sectorDone } from "../hud-format";
import { useTimingEvent, type TimingEvent } from "../styles/game-style-parts";
import { DEEP, LBL, LBL_TYPE, NONE, PLATE } from "../styles/BladeParts";
import type { GtWords } from "./words";

const SECTORS = [0, 1, 2] as const;

/** One chime per completed best: the event's id is new each time a line is crossed */
function useBestChime(event: TimingEvent | null, on: boolean): void {
  const last = useRef<number | null>(null);
  useEffect(() => {
    if (!event || event.id === last.current) return;
    last.current = event.id;
    if (!on || event.mark === "slower") return;
    const lap = event.sector === 0;
    playHudCue(event.mark === "best" ? (lap ? "lap_best" : "sector_best") : lap ? "lap_pb" : "sector_pb");
  }, [event, on]);
}

export const GtLapTimer: React.FC<{
  t: CarTelemetry;
  deltaS: number | null;
  showDelta: boolean;
  lapInvalid: boolean;
  chimes: boolean;
  w: GtWords;
}> = ({ t, deltaS, showDelta, lapInvalid, chimes, w }) => {
  const event = useTimingEvent(t);
  useBestChime(event, chimes);
  const solo = !t.race;
  const clock = lapClockMs(t);
  let doneMs = 0;
  for (const i of SECTORS) if (sectorDone(t, i)) doneMs += t.sectorTimesMs[i];
  const runningMs = Math.max(0, clock - doneMs);
  const eventColor = event ? LAP_MARK_COLOR[event.mark] : undefined;
  const gapMs = event ? event.gapMs : showDelta && deltaS !== null && Number.isFinite(deltaS) && !t.outLap ? deltaS * 1000 : null;

  return (
    <section role="timer" aria-label={w.lapTimer} className={`w-[452px] text-lc-chalk ${PLATE}`}>
      {/* The sectors: lit once driven, the running one filling against its best, the one just done flashing */}
      <div className="grid grid-cols-3 gap-0.5">
        {SECTORS.map((i) => {
          const done = sectorDone(t, i);
          const current = !t.outLap && i + 1 === t.currentSector;
          const best = t.bestSectorTimesMs[i];
          const mark = done ? lapMark(t.sectorTimesMs[i], best, solo) : null;
          const fill = current && best ? Math.min(1, runningMs / best) : 0;
          const flashing = event !== null && event.sector === i + 1;
          return (
            <i
              key={i}
              aria-hidden
              className={`relative block h-[6px] overflow-hidden ${mark ? "" : "bg-lc-titanium"} ${flashing ? "animate-pulse" : ""}`}
              style={mark ? { backgroundColor: LAP_MARK_COLOR[mark] } : undefined}
            >
              {current ? <u className="absolute inset-0 origin-left bg-lc-fog" style={{ transform: `scaleX(${fill.toFixed(3)})` }} /> : null}
            </i>
          );
        })}
      </div>
      <div className="grid h-[56px] grid-cols-[112px_1fr_120px] items-stretch">
        {/* Left: what was just completed, else the sector under way */}
        <span
          className={`flex items-center justify-center gap-1.5 ${event && event.mark !== "slower" ? "text-lc-void" : lapInvalid ? "bg-lc-loss text-lc-void" : DEEP}`}
          style={event && event.mark !== "slower" ? { backgroundColor: eventColor } : undefined}
        >
          {event ? (
            <span className="flex flex-col items-center gap-1">
              <span className={`${LBL_TYPE} ${event.mark === "slower" ? "text-lc-caution" : ""}`}>{event.sector ? w.sector(event.sector) : w.lapShort}</span>
              {event.mark !== "slower" ? <b className="lc-mono text-[15px] leading-none font-extrabold uppercase">{event.mark === "best" ? w.best : w.pb}</b> : null}
            </span>
          ) : lapInvalid ? (
            <Icon name="trackLimits" size="sm" label={w.invalidLap} />
          ) : (
            <span className={`${LBL_TYPE} ${t.outLap ? "text-lc-slate" : "text-lc-fog"}`}>{t.outLap ? w.outLap : w.sector(Math.max(1, t.currentSector))}</span>
          )}
        </span>
        {/* The clock: the split as it flashes, else the running lap */}
        <span className="flex items-center justify-center">
          <b className={`lc-mono text-[34px] leading-none font-semibold tracking-[-0.01em] ${!event && lapInvalid ? "text-lc-loss" : ""}`}>
            {event ? formatLapTime(event.ms) : formatLapClock(t)}
          </b>
        </span>
        {/* Right: the gap to the best */}
        <span className={`flex flex-col items-end justify-center gap-1.5 pr-4 ${DEEP}`}>
          <span className={LBL}>{w.toBest}</span>
          <b
            className={`lc-mono text-[17px] leading-none font-semibold whitespace-nowrap ${
              gapMs === null ? "text-lc-slate" : gapMs <= 0 ? "text-lc-gain" : "text-lc-loss"
            }`}
          >
            {gapMs === null ? NONE : formatDeltaFit(gapMs / 1000)}
          </b>
        </span>
      </div>
    </section>
  );
};
