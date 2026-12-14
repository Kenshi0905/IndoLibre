"use client";

import React, { useId, useMemo } from "react";
import { getActivePointToPoint } from "@/lib/track-data";
import type { CarTelemetry, RaceStandingEntry, TireCompound } from "@/types/f1";
import type { WeatherHudState } from "@/components/hud/WeatherBadge";
import { CompoundGlyph } from "@/components/ui/badges/CompoundBadge";
import { FlagIcon, type FlagKind } from "@/components/ui/badges/FlagIcon";
import { PenaltyBadge } from "@/components/ui/badges/PenaltyBadge";
import { AiTag } from "@/components/ui/badges/AiTag";
import { Icon } from "@/components/ui/icons/Icon";
import { Trend } from "@/components/ui/icons/Trend";
import { useUnits } from "@/lib/settings/ui-prefs";
import { HUD_VOLT, formatDeltaFit, formatGap, formatLapTime, formatTemp, raceState, sessionWord, playerFinishState, playerOutWord } from "../hud-format";
import { SURFACE_WORD, dayClock, driverLabel, leaderboardWindow, referenceLapS, trackSurfaceState } from "../third-party-data";
import { mapPoint, raceNeighbours, type HudMap } from "./hud-style-parts";
import { HotEl, HotSlot } from "../hot-hud";
import type { HotCtx, HotField } from "../hot-hud-writer";
import { useDisplayLap } from "./third-party-parts";
import { FINAL_LAP_TONE, onFinalLap } from "./game-style-parts";
import { DEEP, HARD, LBL, LBL_TYPE, PLATE, type Words } from "./BladeParts";

import { raceClockText } from "@/components/hud/race-clock";
/** The Blade layout's top left: the order window and, under it, the circuit as bare numbered dots */

/** The blank a lap that has not been set reads as */
const NO_LAP = formatLapTime(null);

/** Rows in the order window: the leader and four cars round the player */
const ORDER_ROWS = 5;
/** A gap that moved less than this over the trend window reads as steady (s), as the split gaps do */
const STEADY_S = 0.05;

/* ------------------------------------------------------------------------------------------------------------------ */
/* Top left: the order window                                                                                          */
/* ------------------------------------------------------------------------------------------------------------------ */

/** What the solid block in the order window's header says: the flag the player is under, from the race itself */
export type FlagState = { flag: FlagKind | null; word: string; fill: string; note?: string; noteRead?: (c: HotCtx) => string };

export function flagState(t: CarTelemetry, w: Words): FlagState | null {
  const race = t.race;
  if (!race || race.phase === "lights") return null;
  if (raceState(race).finished) {
    // Out of the race: never the chequered flag. Disqualified is the black flag; a retirement has none (the damage mark)
    const out = playerOutWord(race);
    if (out) return { flag: playerFinishState(race).dq ? "black" : null, word: out, fill: "bg-lc-loss" };
    return { flag: "chequered", word: w.flags.finish, fill: "bg-lc-chalk" };
  }
  if (race.vsc) {
    return {
      flag: "yellow",
      word: race.vsc.phase === "ending" ? w.flags.vscEnding : w.flags.vsc,
      fill: "bg-lc-amber",
      note: formatDeltaFit(race.vsc.deltaS, 1),
      noteRead: (c) => {
        const vsc = c.t.race?.vsc;
        return vsc ? formatDeltaFit(vsc.deltaS, 1) : "";
      },
    };
  }
  if (race.doubleYellow) return { flag: "doubleYellow", word: w.flags.doubleYellow, fill: "bg-lc-amber" };
  if (race.yellow) return { flag: "yellow", word: w.flags.yellow, fill: "bg-lc-amber" };
  if (race.blueFlag) return { flag: "blue", word: w.flags.blue, fill: "bg-lc-cyan" };
  // The player's own last lap (a lap down, the one after the leader's)
  if (onFinalLap(t)) return { flag: "chequered", word: w.flags.finalLap, fill: "bg-lc-chalk" };
  return { flag: "green", word: w.flags.green, fill: "bg-lc-green" };
}

const ROW_GRID = "grid grid-cols-[30px_5px_minmax(0,1fr)_22px_78px_94px] items-center";

const OrderHeader: React.FC<{ t: CarTelemetry; w: Words; lapInvalid: boolean }> = ({ t, w, lapInvalid }) => {
  const race = t.race;
  const flag = flagState(t, w);
  const displayLap = useDisplayLap(t);
  // A timed race: its time left instead, on the grid too
  const counter = race
    ? (raceClockText(race) ??
      (race.phase === "lights"
        ? race.totalLaps
          ? w.raceLaps(race.totalLaps)
          : null
        : w.lap(displayLap)))
    : t.outLap
      ? w.outLap
      : (getActivePointToPoint() ? w.run : w.lap)(displayLap);
  return (
    <div className={`flex h-9 items-stretch ${PLATE}`}>
      <div className="flex shrink-0 items-center border-r border-white/12 px-3.5">
        <span className="lc-disp text-[17px] leading-none tracking-[0.01em] whitespace-nowrap">{race ? w.race : sessionWord(t)}</span>
      </div>
      {/* The counter stays lit through the player's own last lap, whatever the flag slot says meanwhile */}
      <div
        className={`lc-mono flex min-w-0 flex-1 items-center gap-[7px] px-3.5 text-[16px] leading-none font-bold whitespace-nowrap uppercase ${
          onFinalLap(t) ? FINAL_LAP_TONE : ""
        }`}
      >
        {/* On the grid the race's length is one phrase, read in its language's direction ("5 لفات") */}
        {race?.phase === "lights" ? <span dir="auto">{counter}</span> : counter}
        {race && race.phase !== "lights" && race.totalLaps ? <span className="text-[12px] font-semibold text-lc-slate">/ {race.totalLaps}</span> : null}
      </div>
      {flag ? (
        <div
          role="status"
          className={`lc-mono flex shrink-0 items-center gap-2 pr-3.5 pl-2 text-[11px] leading-none font-extrabold tracking-[0.14em] whitespace-nowrap text-lc-void uppercase ${flag.fill}`}
        >
          {/* The drawn flag on a void chip, so its cloth shows on a block of its own colour */}
          <span className="grid size-5 place-items-center bg-lc-void text-lc-chalk">
            {flag.flag ? <FlagIcon flag={flag.flag} size={16} /> : <Icon name="damage" size="xs" className="size-3.5" />}
          </span>
          {flag.word}
          {flag.noteRead ? (
            <HotEl className="tracking-normal" fields={[{ to: "text", read: flag.noteRead }]} />
          ) : flag.note ? (
            <span className="tracking-normal">{flag.note}</span>
          ) : null}
        </div>
      ) : !race && lapInvalid ? (
        <div
          role="status"
          className="lc-mono flex shrink-0 items-center gap-1.5 bg-lc-loss px-3.5 text-[11px] leading-none font-extrabold tracking-[0.14em] whitespace-nowrap text-lc-void uppercase"
        >
          <Icon name="trackLimits" size="xs" className="size-3.5" />
          {w.invalid}
        </div>
      ) : null}
    </div>
  );
};

/** One row of the order window: what shapes it, and the two readings that move with the race */
interface OrderRowView {
  code: string;
  label: string;
  pos: number;
  isPlayer: boolean;
  retired: boolean;
  finished: boolean;
  ai: boolean;
  teamColorHex: string;
  penaltyS: number | undefined;
  tyre: TireCompound | undefined;
  trend: "up" | "down" | null;
  gapText: string;
  lastLapText: string;
}

interface OrderView {
  rows: OrderRowView[];
  /** The leader is pinned: a break under it when the window starts further down the order */
  gapUnderLeader: boolean;
}

const NO_ORDER: OrderView = { rows: [], gapUnderLeader: false };

/** The window is worked out once per commit, however many leaves read it */
let orderSeen: CarTelemetry | null = null;
let orderMode = "";
let orderCache: OrderView = NO_ORDER;

function orderView(t: CarTelemetry, gaps: "you" | "leader", compound: TireCompound, w: Words): OrderView {
  const mode = `${gaps}|${compound}`;
  if (t === orderSeen && mode === orderMode) return orderCache;
  orderSeen = t;
  orderMode = mode;
  const race = t.race;
  const me = race?.standings.find((e) => e.isPlayer);
  if (!race || !me) {
    orderCache = NO_ORDER;
    return orderCache;
  }
  const lights = race.phase === "lights";
  const near = raceNeighbours(t);
  const splits = race.splits;
  const window = leaderboardWindow(race.standings, ORDER_ROWS);
  const posOf = (e: RaceStandingEntry) => race.standings.indexOf(e) + 1;
  const rows: OrderRowView[] = [];
  for (const e of window) {
    const pos = posOf(e);
    // From the player: + a car ahead, − a car behind; the split gap for the two neighbours, so it agrees with theirs
    let gapText = "";
    let trend: "up" | "down" | null = null;
    if (e.retired) gapText = w.out;
    else if (lights || e.finished) gapText = "";
    else if (gaps === "leader") gapText = pos === 1 ? "" : `+${formatGap(e.gapToLeaderS, true)}`;
    else if (!e.isPlayer) {
      const ahead = near?.ahead?.code === e.driverCode;
      const behind = near?.behind?.code === e.driverCode;
      const g = ahead ? near.ahead!.gap : behind ? -near.behind!.gap : me.gapToLeaderS - e.gapToLeaderS;
      gapText = `${g >= 0 ? "+" : "\u2212"}${formatGap(g, true)}`;
      const change = ahead ? splits?.ahead?.changeS : behind ? splits?.behind?.changeS : undefined;
      // Ahead: the gap falling is good news; behind: the gap growing is
      if (change !== undefined && Math.abs(change) >= STEADY_S) trend = (ahead ? change < 0 : change > 0) ? "up" : "down";
    }
    rows.push({
      code: e.driverCode,
      label: driverLabel(e),
      pos,
      isPlayer: e.isPlayer,
      retired: Boolean(e.retired),
      finished: Boolean(e.finished),
      ai: Boolean(e.ai),
      teamColorHex: e.teamColorHex,
      penaltyS: e.penaltyS,
      tyre: e.compound ?? (e.isPlayer ? compound : undefined),
      trend,
      gapText,
      lastLapText: formatLapTime(e.lastLapMs),
    });
  }
  orderCache = { rows, gapUnderLeader: window.length > 1 && posOf(window[1]) > 2 };
  return orderCache;
}

/** What shapes the rows (who is in them, in what order, with what marks): the readings themselves are hot leaves */
function orderShape(t: CarTelemetry, gaps: "you" | "leader", compound: TireCompound, w: Words): readonly unknown[] {
  const view = orderView(t, gaps, compound, w);
  const keys: unknown[] = [view.gapUnderLeader, view.rows.length, t.race?.phase];
  for (const r of view.rows) {
    keys.push(r.code, r.pos, r.isPlayer, r.retired, r.finished, r.ai, r.teamColorHex, r.penaltyS, r.tyre, r.trend, r.label);
  }
  return keys;
}

const OrderRowList: React.FC<{ view: OrderView; w: Words; gaps: "you" | "leader"; compound: TireCompound; fieldSize: number }> = ({
  view,
  w,
  gaps,
  compound,
  fieldSize,
}) => {
  const gapField = (i: number): readonly HotField[] => [{ to: "text", read: (c) => orderView(c.t, gaps, compound, w).rows[i]?.gapText ?? "" }];
  const lastField = (i: number): readonly HotField[] => [{ to: "text", read: (c) => orderView(c.t, gaps, compound, w).rows[i]?.lastLapText ?? NO_LAP }];
  return (
    <>
      {view.rows.map((r, i) => (
        <React.Fragment key={r.code}>
          <div
            className={`${ROW_GRID} h-[30px] border-t border-white/5 ${r.isPlayer ? "bg-lc-volt text-lc-void" : PLATE} ${r.retired ? "opacity-55" : ""}`}
            aria-current={r.isPlayer ? "true" : undefined}
            aria-label={r.isPlayer ? w.positionOf(r.pos, fieldSize) : undefined}
          >
            <span
              className={`lc-mono grid h-[30px] place-items-center text-[14px] leading-none font-extrabold ${
                r.isPlayer ? "bg-lc-void text-lc-volt" : "bg-lc-chalk text-lc-void"
              }`}
            >
              {r.pos}
            </span>
            <span aria-hidden className="h-[30px]" style={r.isPlayer ? undefined : { backgroundColor: r.teamColorHex }} />
            <span className="flex min-w-0 items-center gap-1.5 pl-[11px]">
              <span className="truncate text-[15px] leading-none font-semibold tracking-[0.01em]">{r.label}</span>
              {r.ai ? <AiTag size="hud" className="shrink-0" /> : null}
              {r.penaltyS ? (
                <span className={`inline-flex shrink-0 ${HARD}`}>
                  <PenaltyBadge penalty={{ kind: "time", seconds: r.penaltyS }} size="hud" variant={r.isPlayer ? "solid" : "soft"} />
                </span>
              ) : null}
            </span>
            <span className="grid place-items-center">{r.tyre ? <CompoundGlyph compound={r.tyre} size={16} /> : null}</span>
            <span className="lc-mono inline-flex items-center justify-end gap-1 text-[14px] leading-none font-bold whitespace-nowrap uppercase">
              {r.finished && !r.retired ? <Icon name="chequered" size="xs" className="size-3.5" /> : null}
              {r.trend ? (
                <Trend
                  direction={r.trend}
                  size={9}
                  label={r.trend === "up" ? w.closing : w.dropping}
                  className={r.isPlayer ? "" : r.trend === "up" ? "text-lc-gain" : "text-lc-loss"}
                />
              ) : null}
              <HotEl fields={gapField(i)} />
            </span>
            <HotEl
              className={`lc-mono pr-3 text-right text-[14px] leading-none ${
                r.lastLapText === NO_LAP ? (r.isPlayer ? "text-lc-void/60" : "text-lc-slate") : r.isPlayer ? "" : "text-lc-fog"
              }`}
              fields={lastField(i)}
            />
          </div>
          {i === 0 && view.gapUnderLeader ? <div aria-hidden className={`h-[3px] ${DEEP}`} /> : null}
        </React.Fragment>
      ))}
    </>
  );
};

const OrderRows: React.FC<{ t: CarTelemetry; w: Words; compound: TireCompound; gaps: "you" | "leader" }> = ({ t, w, compound, gaps }) => {
  const race = t.race;
  if (!race || !race.standings.some((e) => e.isPlayer)) return null;

  return (
    <>
      <div className={`${ROW_GRID} h-[22px] ${DEEP}`}>
        <span />
        <span />
        <span className="lc-mono pl-[11px] text-[10px] leading-none font-bold tracking-[0.16em] text-lc-slate uppercase">{w.cols.driver}</span>
        <span />
        <span
          className="lc-mono text-right text-[10px] leading-none font-bold tracking-[0.16em] text-lc-slate uppercase"
          title={gaps === "you" ? w.gapToYou : w.gapToLeader}
        >
          {gaps === "you" ? w.cols.int : w.cols.gap}
        </span>
        <span className="lc-mono pr-3 text-right text-[10px] leading-none font-bold tracking-[0.16em] text-lc-slate uppercase">{w.cols.last}</span>
      </div>
      {/* The rows are drawn again when the order itself moves; the gaps and last laps in them are hot leaves */}
      <HotSlot keys={(c) => orderShape(c.t, gaps, compound, w)}>
        {(c) => <OrderRowList view={orderView(c.t, gaps, compound, w)} w={w} gaps={gaps} compound={compound} fieldSize={c.t.race?.fieldSize ?? 0} />}
      </HotSlot>
    </>
  );
};

const OrderFooter: React.FC<{ t: CarTelemetry; w: Words; weather: WeatherHudState | null | undefined }> = ({ t, w, weather }) => {
  const units = useUnits();
  const limits = t.trackLimits;
  if (!weather && !limits) return null;
  // The strike cycle towards the next penalty, or a points ladder's meter towards its next step
  const count = limits ? limits.warnings : 0;
  const of = limits ? Math.max(1, limits.strikesPerPenalty) : 0;
  return (
    <div className={`flex h-[26px] items-center gap-3 border-t border-white/12 px-3 ${DEEP}`}>
      {weather ? (
        // The strike count keeps its room: on a crowded day (clock, rain, a penalty) a reading that does not fit wraps
        // out of sight whole, last first
        <div className="flex h-[26px] min-w-0 flex-1 flex-wrap items-center gap-x-3 overflow-hidden *:h-[26px]">
          {weather.timeMoving ? <span className="lc-mono inline-flex items-center text-[12px] leading-none font-bold tracking-[0.04em]">{dayClock(weather.clockH)}</span> : null}
          <span className={`${LBL_TYPE} inline-flex items-center gap-1.5 ${weather.rain > 0.05 ? "text-lc-info" : "text-lc-slate"}`}>
            {weather.rain > 0.05 ? <Icon name={weather.rain > 0.5 ? "weatherStorm" : "weatherRain"} size="xs" label={w.rain} className="size-3" /> : null}
            {SURFACE_WORD[trackSurfaceState(weather.waterMm)]}
          </span>
          <span className={`${LBL} inline-flex items-center gap-1.5`}>
            {w.air}
            <b className="text-[12px] tracking-[0.04em] text-lc-chalk">{formatTemp(weather.airC, units)}</b>
          </span>
          <span className={`${LBL} inline-flex items-center gap-1.5`}>
            {w.track}
            <b className="text-[12px] tracking-[0.04em] text-lc-chalk">{formatTemp(weather.trackC, units)}</b>
          </span>
        </div>
      ) : null}
      {limits ? (
        <span className="ml-auto inline-flex shrink-0 items-center gap-1.5" aria-label={w.limitsSpoken(count, of)}>
          {limits.penaltyS > 0 ? <b className="lc-mono text-[12px] leading-none font-bold text-lc-loss">{w.penalty(limits.penaltyS)}</b> : null}
          <span className={`${LBL} inline-flex items-baseline gap-1.5`}>
            {w.limits}
            <b className={`text-[12px] tracking-[0.04em] ${count > 0 ? "text-lc-caution" : "text-lc-chalk"}`}>
              {count}/{of}
            </b>
          </span>
          {of <= 6 ? (
            <span aria-hidden className="ml-0.5 flex gap-[3px]">
              {Array.from({ length: of }, (_, i) => (
                <i key={i} className={`block size-2 ${i < count ? "bg-lc-caution" : "bg-lc-line"}`} />
              ))}
            </span>
          ) : null}
        </span>
      ) : null}
    </div>
  );
};

/** The order window: header (session, lap, flag state), the leader and the cars round the player, footer (weather, limits) */
export const BladeOrder: React.FC<{
  t: CarTelemetry;
  w: Words;
  compound: TireCompound;
  lapInvalid: boolean;
  gaps: "you" | "leader";
  weather: WeatherHudState | null | undefined;
}> = ({ t, w, compound, lapInvalid, gaps, weather }) => (
  <section aria-label={t.race ? w.order : w.session} className="w-full text-lc-chalk">
    <OrderHeader t={t} w={w} lapInvalid={lapInvalid} />
    {t.race ? <OrderRows t={t} w={w} compound={compound} gaps={gaps} /> : null}
    <OrderFooter t={t} w={w} weather={weather} />
  </section>
);

/* ------------------------------------------------------------------------------------------------------------------ */
/* The circuit, straight on the scene: numbered dots, no card                                                          */
/* ------------------------------------------------------------------------------------------------------------------ */

const MAP_PAD = 60;
const MAP_MAX_W = 300;
const MAP_MAX_H = 236;
const LOCAL_PX = 204;
/** Radius of the zoomed heading-up map (m) */
const LOCAL_RADIUS_M = 360;

/** A leaf with nothing to keep up to date: the same array every render, so nothing re-binds */
const EMPTY_FIELDS: readonly HotField[] = [];

/**
 * Which cars are on the drawn map and how each is drawn. Their places are not in it: each dot carries its own, written
 * into its group every commit, so the field moving round the lap lays nothing out again.
 */
function carDotShape(t: CarTelemetry, lengthM: number): readonly unknown[] {
  const cars = mapCars(t, lengthM);
  const shape: unknown[] = [cars.length];
  for (const car of cars) shape.push(car.key, car.color, car.n, car.dim);
  return shape;
}

const inkCache = new Map<string, boolean>();
/** Whether a team colour takes void ink (a light colour) or chalk */
function darkInkOn(color: string): boolean {
  let dark = inkCache.get(color);
  if (dark === undefined) {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(color);
    dark = !m || 0.2126 * parseInt(m[1], 16) + 0.7152 * parseInt(m[2], 16) + 0.0722 * parseInt(m[3], 16) > 120;
    inkCache.set(color, dark);
  }
  return dark;
}

/** Direction of travel on the map at a lap fraction (radians, SVG axes), over ±40 m */
function mapHeading(map: HudMap, progress: number): number {
  const look = 40 / Math.max(1, map.lengthM);
  const [ax, ay] = mapPoint(map, progress - look);
  const [bx, by] = mapPoint(map, progress + look);
  return Math.atan2(by - ay, bx - ax);
}

/** Where the player's car is on the map, and which way the road runs there: worked out once per commit */
interface MapNow {
  cx: number;
  cy: number;
  rot: number;
}
let mapSeen: CarTelemetry | null = null;
let mapSeenMap: HudMap | null = null;
let mapSeenLocal = false;
let mapNowCache: MapNow = { cx: 0, cy: 0, rot: 0 };

function mapNow(t: CarTelemetry, map: HudMap, local: boolean): MapNow {
  if (t === mapSeen && map === mapSeenMap && local === mapSeenLocal) return mapNowCache;
  mapSeen = t;
  mapSeenMap = map;
  mapSeenLocal = local;
  const [cx, cy] = mapPoint(map, t.trackProgress);
  mapNowCache = { cx, cy, rot: local ? -Math.PI / 2 - mapHeading(map, t.trackProgress) : 0 };
  return mapNowCache;
}

/** The other cars on the map, as lap fractions: the field's own order, worked out once per commit */
interface MapCar {
  key: string;
  color: string;
  p: number;
  n: number | null;
  dim: boolean;
}
let carsSeen: CarTelemetry | null = null;
let carsCache: MapCar[] = [];

function mapCars(t: CarTelemetry, lengthM: number): MapCar[] {
  if (t === carsSeen) return carsCache;
  carsSeen = t;
  const L = lengthM || 1;
  const race = t.race;
  const me = race?.standings.find((e) => e.isPlayer);
  const lapS = referenceLapS(t);
  const cars: MapCar[] = [];
  if (race && me) {
    // Last to first, so the cars at the front are drawn over the ones behind
    for (let i = race.standings.length - 1; i >= 0; i--) {
      const e = race.standings[i];
      if (e.isPlayer) continue;
      cars.push({
        key: e.driverCode,
        color: e.teamColorHex,
        p: e.trackS !== undefined ? e.trackS / L : t.trackProgress + (me.gapToLeaderS - e.gapToLeaderS) / lapS,
        n: i + 1,
        dim: Boolean(e.retired),
      });
    }
  } else {
    for (const p of t.peers ?? []) cars.push({ key: p.peerId, color: p.teamColorHex, p: p.trackDistanceM / L, n: null, dim: false });
  }
  carsCache = cars;
  return carsCache;
}

export const BladeMap: React.FC<{ map: HudMap; t: CarTelemetry; local: boolean; label: string; className?: string }> = ({ map, t, local, label, className = "" }) => {
  const clipId = `lc-blade-map-${useId().replace(/:/g, "")}`;
  // The whole lap's box on screen: as wide as the order window's text, no taller than the map's own shape needs
  const full = useMemo(() => {
    const vbW = map.w + MAP_PAD * 2;
    const vbH = map.h + MAP_PAD * 2;
    const aspect = vbH / vbW;
    const wPx = MAP_MAX_W * aspect > MAP_MAX_H ? MAP_MAX_H / aspect : MAP_MAX_W;
    const start = mapPoint(map, 0);
    const a = mapHeading(map, 0) + Math.PI / 2;
    return { vbW, vbH, wPx, hPx: wPx * aspect, start, nx: Math.cos(a), ny: Math.sin(a) };
  }, [map]);

  const r = LOCAL_RADIUS_M * map.unitsPerM;
  // Map units per screen pixel: sizes below are in pixels
  const u = local ? (2 * r) / LOCAL_PX : full.vbW / full.wPx;
  // Heading-up, the cars are turned about the player with the road; their numbers stay upright
  const place = (c: HotCtx, p: number): [number, number] => {
    const { cx, cy, rot } = mapNow(c.t, map, local);
    const [x, y] = mapPoint(map, p);
    if (!local) return [x, y];
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    return [cx + (x - cx) * cos - (y - cy) * sin, cy + (x - cx) * sin + (y - cy) * cos];
  };

  /** Where the car in place `i` of the drawing sits, as its group's transform */
  const dotAt = (c: HotCtx, i: number): string => {
    const car = mapCars(c.t, map.lengthM)[i];
    if (car === undefined) return "translate(0 0)";
    const [x, y] = place(c, car.p);
    return `translate(${x.toFixed(2)} ${y.toFixed(2)})`;
  };
  /** On the zoomed map a car outside the circle is not drawn at all */
  const dotSeen = (c: HotCtx, i: number): boolean => {
    const car = mapCars(c.t, map.lengthM)[i];
    if (car === undefined) return false;
    const [x, y] = place(c, car.p);
    const n = mapNow(c.t, map, local);
    return Math.hypot(x - n.cx, y - n.cy) <= r * 0.9;
  };
  const dotPlace = (i: number): HotField => ({ to: "attr:transform", read: (c) => dotAt(c, i) });
  const dotShown = (i: number): HotField => ({ to: "style:display", read: (c) => (dotSeen(c, i) ? null : "none") });

  const race = t.race;
  const me = race?.standings.find((e) => e.isPlayer);
  const myPos = race && me ? race.standings.indexOf(me) + 1 : null;
  const sfLen = 9 * u;
  const here = mapNow(t, map, local);

  return (
    // A box of its own round the drawing: the layout editor frames a group by its HTML children
    <div className={`shrink-0 ${className}`}>
    <HotEl
      as="svg"
      role="img"
      aria-label={label}
      viewBox={local ? `${here.cx - r} ${here.cy - r} ${2 * r} ${2 * r}` : `${-MAP_PAD} ${-MAP_PAD} ${full.vbW} ${full.vbH}`}
      width={local ? LOCAL_PX : full.wPx}
      height={local ? LOCAL_PX : full.hPx}
      className="block overflow-visible"
      fields={local ? [{ to: "attr:viewBox", read: (c) => { const n = mapNow(c.t, map, local); return `${n.cx - r} ${n.cy - r} ${2 * r} ${2 * r}`; } }] : EMPTY_FIELDS}
    >
      {local ? (
        <defs>
          <clipPath id={clipId}>
            <HotEl
              as="circle"
              cx={here.cx}
              cy={here.cy}
              r={r * 0.98}
              fields={[
                { to: "attr:cx", read: (c) => mapNow(c.t, map, local).cx },
                { to: "attr:cy", read: (c) => mapNow(c.t, map, local).cy },
              ]}
            />
          </clipPath>
        </defs>
      ) : null}
      <g clipPath={local ? `url(#${clipId})` : undefined}>
        <HotEl
          as="g"
          transform={local ? `rotate(${((here.rot * 180) / Math.PI).toFixed(2)} ${here.cx} ${here.cy})` : undefined}
          fields={
            local
              ? [
                  {
                    to: "attr:transform",
                    read: (c) => {
                      const n = mapNow(c.t, map, local);
                      return `rotate(${((n.rot * 180) / Math.PI).toFixed(2)} ${n.cx} ${n.cy})`;
                    },
                  },
                ]
              : EMPTY_FIELDS
          }
        >
          <path d={map.path} fill="none" stroke="var(--color-lc-void)" strokeOpacity={0.72} strokeWidth={11 * u} strokeLinejoin="round" strokeLinecap="round" />
          <path d={map.path} fill="none" stroke="var(--color-lc-chalk)" strokeWidth={4 * u} strokeLinejoin="round" strokeLinecap="round" />
          {/* The start line, across the road */}
          <line
            x1={full.start[0] - full.nx * sfLen}
            y1={full.start[1] - full.ny * sfLen}
            x2={full.start[0] + full.nx * sfLen}
            y2={full.start[1] + full.ny * sfLen}
            stroke="var(--color-lc-void)"
            strokeWidth={7 * u}
          />
          <line
            x1={full.start[0] - full.nx * sfLen}
            y1={full.start[1] - full.ny * sfLen}
            x2={full.start[0] + full.nx * sfLen}
            y2={full.start[1] + full.ny * sfLen}
            stroke="var(--color-lc-chalk)"
            strokeWidth={4 * u}
          />
        </HotEl>
      </g>
      {local ? (
        <HotEl
          as="circle"
          cx={here.cx}
          cy={here.cy}
          r={r * 0.98}
          fill="none"
          stroke="var(--color-lc-chalk)"
          strokeOpacity={0.16}
          strokeWidth={1.5 * u}
          fields={[
            { to: "attr:cx", read: (c) => mapNow(c.t, map, local).cx },
            { to: "attr:cy", read: (c) => mapNow(c.t, map, local).cy },
          ]}
        />
      ) : null}
      {/* The field's dots: each one is a group that carries its own place, so the cars running round the lap -- and
          swinging round the player on the zoomed map -- write a transform each and lay nothing out */}
      <HotSlot keys={(c) => carDotShape(c.t, map.lengthM)}>
        {(c) =>
          mapCars(c.t, map.lengthM).map((car, i) => (
            <HotEl
              as="g"
              key={car.key}
              opacity={car.dim ? 0.45 : 1}
              transform={dotAt(c, i)}
              style={local ? { display: dotSeen(c, i) ? undefined : "none" } : undefined}
              fields={local ? [dotPlace(i), dotShown(i)] : [dotPlace(i)]}
            >
              <circle r={(car.n === null ? 7 : 9.5) * u} fill={car.color} stroke="var(--color-lc-void)" strokeWidth={2 * u} />
              {car.n !== null ? (
                <text
                  dy="0.03em"
                  textAnchor="middle"
                  dominantBaseline="central"
                  className="lc-mono"
                  fontWeight={800}
                  fontSize={(car.n > 9 ? 9.5 : 10.5) * u}
                  fill={darkInkOn(car.color) ? "var(--color-lc-void)" : "var(--color-lc-chalk)"}
                >
                  {car.n}
                </text>
              ) : null}
            </HotEl>
          ))
        }
      </HotSlot>
      <HotEl
        as="circle"
        cx={here.cx}
        cy={here.cy}
        r={12 * u}
        fill={HUD_VOLT}
        stroke="var(--color-lc-void)"
        strokeWidth={2.5 * u}
        fields={[
          { to: "attr:cx", read: (c) => mapNow(c.t, map, local).cx },
          { to: "attr:cy", read: (c) => mapNow(c.t, map, local).cy },
        ]}
      />
      {myPos !== null ? (
        <HotEl
          as="text"
          x={here.cx}
          y={here.cy}
          dy="0.03em"
          textAnchor="middle"
          dominantBaseline="central"
          className="lc-mono"
          fontWeight={800}
          fontSize={(myPos > 9 ? 11.5 : 13) * u}
          fill="var(--color-lc-void)"
          fields={[
            { to: "attr:x", read: (c) => mapNow(c.t, map, local).cx },
            { to: "attr:y", read: (c) => mapNow(c.t, map, local).cy },
          ]}
        >
          {myPos}
        </HotEl>
      ) : null}
    </HotEl>
    </div>
  );
};
