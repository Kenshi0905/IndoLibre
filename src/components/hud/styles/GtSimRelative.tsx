"use client";

import React, { useMemo, useRef } from "react";
import type { CarTelemetry } from "@/types/f1";
import type { GtSimList } from "@/lib/settings/gt-sim-hud";
import { CLASS_COLORS, type CarClassCode } from "@/components/ui/badges/class-colors";
import { formatLapTime } from "../hud-format";
import { formatClock } from "../third-party-data";
import { GapTrends, RelativeBoard, fillStandingsRows, gapTone, rowName, type RelativeRow } from "../gt-sim-data";
import { useDisplayLap, useSessionClock } from "./third-party-parts";
import { DEEP, LBL, LBL_TYPE, PLATE, TAG, VAL, classColor, type GtSimWords } from "./GtSimParts";

/**
 * The ACC-Like layout's list (left side), laid out as a GT3 sim's race screen: the cars just ahead and just behind on
 * the road with the player in the middle row, or the running order (the layout's List setting). Each row: the
 * position in the car class's colour, the car's code plate with its team colour, the driver, a pit-lane or laps up /
 * down marker, and the gap, coloured by whether it is closing or opening for the player. Under it the player's last
 * lap, laps and session time.
 */

export const RELATIVE_W = 340;
const ROWS_PER_SIDE = 3;

/** A gap as text, kept per tenth so the frames that show the same gap make no new string: signed on the road, plain in the order */
const signedTexts = new Map<number, string>();
const plainTexts = new Map<number, string>();
function gapText(gapS: number, signed: boolean): string {
  const key = Math.round(gapS * 10);
  const texts = signed ? signedTexts : plainTexts;
  let s = texts.get(key);
  if (s === undefined) {
    const v = Math.abs(key) / 10;
    const body = v >= 100 ? v.toFixed(0) : v.toFixed(1);
    s = signed && key !== 0 ? `${key > 0 ? "+" : "\u2212"}${body}` : body;
    if (texts.size > 4096) texts.clear();
    texts.set(key, s);
  }
  return s;
}

const TONE_TEXT = { gain: "text-lc-gain", loss: "text-lc-loss", neutral: "text-lc-chalk" } as const;

const Row: React.FC<{
  used: boolean;
  isPlayer: boolean;
  position: number;
  code: string;
  label: string;
  color: string;
  gap: string;
  tone: "gain" | "loss" | "neutral";
  lapsAhead: number;
  inPit: boolean;
  boxColor: string;
  w: GtSimWords;
}> = React.memo(({ used, isPlayer, position, code, label, color, gap, tone, lapsAhead, inPit, boxColor, w }) => {
  if (!used) return <div aria-hidden className="h-[25px] border-t border-white/5" />;
  return (
    <div className={`relative flex h-[25px] items-center gap-2 border-t border-white/5 pr-2.5 ${isPlayer ? "bg-white/10" : ""}`}>
      {isPlayer ? <i aria-hidden className="absolute inset-y-0 left-0 w-[3px] bg-lc-volt" /> : null}
      <b className="lc-mono ml-[5px] grid h-[19px] w-[26px] shrink-0 place-items-center text-[12px] leading-none font-extrabold text-lc-void" style={{ backgroundColor: boxColor }}>
        {position}
      </b>
      <span className="flex h-[19px] w-[42px] shrink-0 items-center bg-lc-titanium">
        <i aria-hidden className="h-full w-[3px] shrink-0" style={{ backgroundColor: color }} />
        <span className="lc-mono flex-1 text-center text-[11px] leading-none font-bold tracking-[0.04em]">{code}</span>
      </span>
      <span
        className={`lc-title min-w-0 flex-1 truncate text-[13px] leading-none ${
          isPlayer ? "text-lc-volt" : lapsAhead > 0 ? "text-lc-caution" : lapsAhead < 0 ? "text-lc-info" : "text-lc-chalk"
        }`}
      >
        {label}
      </span>
      {inPit ? <span className={`${TAG} bg-lc-chalk text-lc-void`}>{w.pit}</span> : null}
      {lapsAhead !== 0 ? (
        <span className={`${TAG} ${lapsAhead > 0 ? "text-lc-caution inset-ring inset-ring-lc-caution/70" : "text-lc-info inset-ring inset-ring-lc-info/70"}`}>
          {lapsAhead > 0 ? w.lapsUp(lapsAhead) : w.lapsDown(-lapsAhead)}
        </span>
      ) : null}
      <span className={`${VAL} w-[46px] shrink-0 text-right text-[13px] ${isPlayer ? "text-lc-slate" : TONE_TEXT[tone]}`}>{isPlayer ? "" : gap}</span>
    </div>
  );
});
Row.displayName = "GtSimRow";

export const RelativeList: React.FC<{
  t: CarTelemetry;
  lengthM: number;
  mode: GtSimList;
  gaps: "interval" | "leader";
  carClass: CarClassCode;
  w: GtSimWords;
}> = ({ t, lengthM, mode, gaps, carClass, w }) => {
  const board = useMemo(() => new RelativeBoard(ROWS_PER_SIDE), []);
  const trends = useMemo(() => new GapTrends(1000, 0.02), []);
  // A new run starts the trends again
  const runRef = useRef(t.runId ?? 0);
  if (runRef.current !== (t.runId ?? 0)) {
    runRef.current = t.runId ?? 0;
    trends.clear();
  }
  const lap = useDisplayLap(t);
  const sessionS = useSessionClock();
  const playerInPit = Boolean(t.pitLane);
  const relative = mode === "relative";
  if (relative) board.update(t, lengthM, playerInPit);
  else fillStandingsRows(board.rows, t.race, gaps, playerInPit);
  const now = typeof performance !== "undefined" ? performance.now() : 0;
  const boxColor = classColor(carClass);
  return (
    <section aria-label={relative ? w.relative : w.standings} className={`w-[340px] text-lc-chalk ${PLATE}`}>
      <div className={`flex h-[24px] items-center justify-between px-3 ${DEEP}`}>
        <span className={`${LBL_TYPE} text-lc-fog`}>{relative ? w.relative : w.standings}</span>
        <span className={`${TAG} text-lc-void`} style={{ backgroundColor: boxColor }}>
          {CLASS_COLORS[carClass].label}
        </span>
      </div>
      {board.rows.map((r: RelativeRow, i) => {
        const tone = relative && r.used && !r.isPlayer ? gapTone(r.gapS, trends.update(r.code, r.gapS, now, r.lapsAhead)) : "neutral";
        return (
          <Row
            key={i}
            used={r.used}
            isPlayer={r.isPlayer}
            position={r.position}
            code={r.code}
            // The code once: a name only where it is not the code again (relative and standings alike)
            label={rowName(r.code, r.name)}
            color={r.color}
            gap={gapText(r.gapS, relative)}
            tone={tone}
            lapsAhead={r.lapsAhead}
            inPit={r.inPit}
            boxColor={boxColor}
            w={w}
          />
        );
      })}
      <div className={`flex h-[26px] items-center gap-3 border-t border-white/7 px-3 ${DEEP}`}>
        <span className="flex items-baseline gap-1.5">
          <span className={LBL}>{w.last}</span>
          <b className={`${VAL} text-[12px] ${t.lastLapValid === false && t.lastLapTimeMs ? "text-lc-loss" : ""}`}>{formatLapTime(t.lastLapTimeMs)}</b>
        </span>
        <span className="flex items-baseline gap-1.5">
          <span className={LBL}>{w.laps}</span>
          <b className={`${VAL} text-[12px]`}>{Math.max(0, lap - 1)}</b>
        </span>
        <span className="ml-auto flex items-baseline gap-1.5">
          <span className={LBL}>{w.time}</span>
          <b className={`${VAL} text-[12px]`}>{formatClock(sessionS)}</b>
        </span>
      </div>
    </section>
  );
};
