"use client";

/*
 * The Info tab's sheets: Relative, Standings, Tyres and Energy, and Radar where a layout asks for it. Read-only; left /
 * right switch them, up / down scroll the standings. Each one ends on a line that says what matters on it.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Trend } from "@/components/ui/icons";
import type { CarTelemetry, LiveTunerState } from "@/types/f1";
import { standingsWindow, STANDINGS_ROWS } from "@/lib/input/mfd-tabs";
import { CompoundGlyph } from "@/components/ui/badges/CompoundBadge";
import { useUnits } from "@/lib/settings/ui-prefs";
import { formatGap, formatLapTime, formatPressureDeltaPsi, formatPressurePsi, formatSectorTime, formatTemp, formatTempDelta, tyreHeatColor } from "../hud-format";
import { cornerData, psiDeltaColor, TyreGlyph } from "../TyreBrakeWidget";
import { carClassCode, fastestLap, TopDownCar } from "../styles/game-style-parts";
import { isOpenWheelCode } from "@/components/ui/badges/class-colors";
import { usePitGap } from "../pit-clock";
import type { FuelStrategy, LapRecord, RelativeRow } from "../mfd-data";
import type { MfdLook } from "./look";
import type { MfdText } from "./text";
import { dialText } from "./CarTab";
import { ProximityRadar } from "../ProximityRadar";

/** No value yet */
const NONE = "--";

/* ── Relative ─────────────────────────────────────────────────────────────── */

/**
 * How each car's gap moved over the last lap (s, − = closer), measured on the player's line: a car's road gap at one
 * crossing against the one before. A car a lap apart or one that swapped sides has none
 */
export function useGapTrends(
  rowsOrGetter: readonly RelativeRow[] | (() => readonly RelativeRow[]),
  lap: number,
  runId: number,
): ReadonlyMap<string, number> {
  const rowsRef = useRef(rowsOrGetter);
  rowsRef.current = rowsOrGetter;
  const gaps = useRef<Map<string, number>>(new Map());
  const [trends, setTrends] = useState<ReadonlyMap<string, number>>(() => new Map());
  useEffect(() => {
    gaps.current = new Map();
    setTrends(new Map());
  }, [runId]);
  useEffect(() => {
    const rows = typeof rowsRef.current === "function" ? rowsRef.current() : rowsRef.current;
    const now = new Map<string, number>();
    const next = new Map<string, number>();
    for (const r of rows) {
      if (r.isPlayer || r.lapDiff !== 0) continue;
      now.set(r.code, r.gapS);
      const before = gaps.current.get(r.code);
      if (before !== undefined && Math.sign(before) === Math.sign(r.gapS)) next.set(r.code, Math.abs(r.gapS) - Math.abs(before));
    }
    gaps.current = now;
    setTrends(next);
  }, [lap]);
  return trends;
}

/** Within this on the road (s), a car is in a fight with the player: its edge says which way */
const CLOSE_S = 1;

export const RelativeSheet: React.FC<{
  rows: readonly RelativeRow[];
  racing: boolean;
  inPit: ReadonlySet<string>;
  trends: ReadonlyMap<string, number>;
  look: MfdLook;
  text: MfdText;
}> = ({ rows, racing, inPit, trends, look, text }) => {
  if (rows.length <= 1) return <Empty text={text.rel.noCars} look={look} />;
  const signed = (v: number) => `${v < 0 ? "−" : "+"}${Math.abs(v).toFixed(2)}`;
  // Who the player is catching and who is catching the player: the nearest of each
  const ahead = rows.filter((r) => !r.isPlayer && r.gapS > 0);
  const behind = rows.filter((r) => !r.isPlayer && r.gapS < 0);
  const catching = [...ahead].reverse().find((r) => (trends.get(r.code) ?? 0) < -0.02);
  const caught = behind.find((r) => (trends.get(r.code) ?? 0) < -0.02);
  const near = { ahead: ahead[ahead.length - 1], behind: behind[0] };
  return (
    <div className="flex h-full flex-col gap-1.5">
      <div className={`flex h-3.5 items-end gap-2 px-2 whitespace-nowrap ${look.label} ${look.faint}`}>
        <span className="min-w-0 flex-1 truncate">{text.rel.onRoad}</span>
        <span className="min-w-14 shrink-0 text-end">{text.rel.gap}</span>
        <span className="min-w-12 shrink-0 text-end">{text.rel.perLap}</span>
      </div>
      <ol className="flex flex-col gap-0.75" aria-label={text.rel.label}>
        {rows.map((r) => {
          if (r.isPlayer) {
            return (
              <li key={r.key} className={`lc-data flex h-6 items-center gap-2 px-2 text-[12px] ${look.player}`}>
                <span className="w-5 text-end text-[11px]">{racing && r.position ? r.position : ""}</span>
                <span className="h-3.5 w-0.75 shrink-0 bg-current" />
                <span className="w-9 tracking-[0.06em]">{r.code}</span>
                {r.compound ? <CompoundGlyph compound={r.compound} size={14} /> : null}
              </li>
            );
          }
          const pit = inPit.has(r.code);
          const lapped = r.lapDiff !== 0;
          const quiet = pit || lapped;
          const trend = trends.get(r.code);
          // A car ahead coming back is good, one behind coming closer is not
          const good = trend !== undefined && (r.gapS > 0 ? trend < 0 : trend > 0);
          const edge = !quiet && Math.abs(r.gapS) < CLOSE_S ? (r.gapS > 0 ? "var(--color-lc-gain)" : "var(--color-lc-caution)") : "transparent";
          return (
            <li
              key={r.key}
              className={`lc-data flex h-6 items-center gap-2 px-2 text-[12px] ${look.row} ${quiet ? look.dim : look.ink}`}
              style={{ boxShadow: `inset 3px 0 0 ${edge}` }}
            >
              <span className={`w-5 text-end text-[11px] ${look.dim}`}>{racing && r.position ? r.position : ""}</span>
              <span className="h-3.5 w-0.75 shrink-0" style={{ backgroundColor: r.color, opacity: quiet ? 0.5 : 1 }} />
              <span className="w-9 tracking-[0.06em]">{r.code}</span>
              {r.compound ? <CompoundGlyph compound={r.compound} size={14} /> : <span className="w-3.5" />}
              <span className="flex min-w-0 flex-1 gap-1">
                {lapped ? (
                  <span className="lc-chip-text bg-lc-info/15 px-1 text-[9px] text-lc-info">
                    {r.lapDiff > 0 ? text.tx("rel.lapsUp", { count: r.lapDiff }) : text.tx("rel.lapsDown", { count: -r.lapDiff })}
                  </span>
                ) : null}
                {pit ? <span className="lc-chip-text bg-lc-caution px-1 text-[9px] text-lc-void">{text.rel.pit}</span> : null}
              </span>
              <span className="w-14 text-end">{signed(r.gapS)}</span>
              <span className={`w-12 text-end text-[11px] ${trend === undefined ? look.faint : good ? look.gain : look.caution}`}>
                {trend === undefined ? "" : signed(trend)}
              </span>
            </li>
          );
        })}
      </ol>
      <div className={`mt-auto flex min-h-8.5 shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-2.5 py-1 ${look.foot}`}>
        <span className={`lc-data min-w-0 grow basis-auto truncate text-[12px] ${catching ? look.gain : look.soft}`}>
          {catching
            ? text.tx("rel.catching", { code: catching.code, seconds: Math.abs(trends.get(catching.code) ?? 0).toFixed(2) })
            : near.ahead
              ? text.tx("rel.aheadGap", { code: near.ahead.code, gap: formatGap(near.ahead.gapS) })
              : text.rel.clear}
        </span>
        <span className={`lc-data min-w-0 truncate text-end text-[12px] ${caught ? look.caution : look.soft}`}>
          {caught
            ? text.tx("rel.caught", { code: caught.code, seconds: Math.abs(trends.get(caught.code) ?? 0).toFixed(2) })
            : near.behind
              ? text.tx("rel.behindGap", { code: near.behind.code, gap: formatGap(near.behind.gapS) })
              : ""}
        </span>
      </div>
    </div>
  );
};

/* ── Standings ────────────────────────────────────────────────────────────── */

/**
 * Where each car started (driver code → grid place): the qualifying order the race lined up in, else the order the
 * field stood in under the start lights. Unknown when the MFD only saw the race already running
 */
export function useGridOrder(t: CarTelemetry): ReadonlyMap<string, number> | null {
  const quali = t.race?.qualifying;
  const lights = t.race?.phase === "lights" ? t.race.standings : null;
  const runId = t.runId ?? 0;
  const [grid, setGrid] = useState<{ runId: number; order: ReadonlyMap<string, number> } | null>(null);
  const lightsKey = lights ? lights.map((s) => s.driverCode).join(",") : "";
  useEffect(() => {
    if (!lightsKey) return;
    setGrid({ runId, order: new Map(lightsKey.split(",").map((c, i) => [c, i + 1])) });
  }, [lightsKey, runId]);
  const qualiMap = useMemo(
    () => (quali && quali.length > 0 ? new Map(quali.map((q, i) => [q.code, i + 1])) : null),
    [quali],
  );
  if (qualiMap) return qualiMap;
  return grid && grid.runId === runId ? grid.order : null;
}

export const StandingsSheet: React.FC<{
  t: CarTelemetry;
  laps: readonly LapRecord[];
  scroll: number;
  grid: ReadonlyMap<string, number> | null;
  look: MfdLook;
  text: MfdText;
}> = ({ t, laps, scroll, grid, look, text }) => {
  const pitGap = usePitGap();
  const standings = t.race?.standings;
  if (!standings || standings.length === 0) return <LapsList laps={laps} look={look} text={text} />;
  const fl = fastestLap(t);
  const me = Math.max(0, standings.findIndex((s) => s.isPlayer));
  const win = standingsWindow(standings.length, me, scroll);
  const line = (i: number) => {
    const s = standings[i];
    const pos = i + 1;
    const start = grid?.get(s.driverCode);
    const gained = start !== undefined ? start - pos : null;
    const purple = fl !== null && s.bestLapMs === fl.ms;
    const gap = pitGap(s) ?? (pos === 1 ? text.stnd.lead : `+${formatGap(s.intervalS ?? s.gapToLeaderS)}`);
    return (
      <div key={`${s.driverCode}-${pos}`} className={`lc-data flex h-5.75 items-center gap-1.5 px-2 text-[11px] ${s.isPlayer ? look.player : `${look.row} ${look.ink}`}`}>
        <span className={`w-5 text-end ${s.isPlayer ? "" : look.dim}`}>{pos}</span>
        <span
          className={`inline-flex w-6 items-center gap-0.5 text-[10px] ${
            s.isPlayer ? "" : gained === null || gained === 0 ? look.faint : gained > 0 ? look.gain : look.loss
          }`}
        >
          {gained === null ? null : gained === 0 ? (
            "–"
          ) : (
            <>
              <Trend direction={gained > 0 ? "up" : "down"} />
              {Math.abs(gained)}
            </>
          )}
        </span>
        <span className="h-3 w-0.75 shrink-0" style={{ backgroundColor: s.isPlayer ? "currentColor" : s.teamColorHex }} />
        <span className="w-8.5 truncate tracking-[0.04em]">{s.driverCode}</span>
        {s.compound ? <CompoundGlyph compound={s.compound} size={13} /> : <span className="w-3.25" />}
        <span className={`w-11 truncate text-[10px] ${s.isPlayer ? "" : look.dim}`}>{s.pitStops ? text.tx("stnd.stops", { count: s.pitStops }) : ""}</span>
        <span className={`min-w-0 flex-1 text-end ${s.isPlayer ? "" : purple ? look.best : look.soft}`}>{formatLapTime(s.bestLapMs)}</span>
        <span className="w-12 text-end">{gap}</span>
      </div>
    );
  };
  return (
    <div className="flex h-full flex-col gap-1.5">
      <div className={`flex h-3.5 items-end gap-1.5 px-2 whitespace-nowrap ${look.label} ${look.faint}`}>
        {/* The driver's columns need no header (▲ ▼ places gained, the tyre, the stops) */}
        <span className="min-w-0 flex-1" />
        <span className="shrink-0">{text.stnd.best}</span>
        <span className="min-w-12 shrink-0 text-end">{text.stnd.interval}</span>
      </div>
      <div className="flex flex-col gap-0.5" aria-label={text.stnd.label}>
        {line(0)}
        {win.start > 1 ? <span aria-hidden className={`mx-2 h-px ${look.empty}`} /> : null}
        {Array.from({ length: Math.min(STANDINGS_ROWS, standings.length - win.start) }, (_, k) => line(win.start + k))}
      </div>
      <div className={`mt-auto flex min-h-8.5 shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-2.5 py-1 ${look.foot}`}>
        {fl ? (
          <>
            <span className="lc-chip-text bg-lc-best px-1.5 py-0.5 text-[9px] text-lc-chalk" title={text.stnd.fastestLap}>
              {text.stnd.fastest}
            </span>
            <span className={`lc-data min-w-0 truncate text-[12px] ${look.ink}`}>
              {fl.entry.driverCode} {formatLapTime(fl.ms)}
            </span>
          </>
        ) : null}
        <span className={`ms-auto shrink-0 ${look.label} ${look.dim}`}>
          {text.tx("stnd.range", { from: win.start + 1, to: Math.min(standings.length, win.start + STANDINGS_ROWS), total: standings.length })}
        </span>
      </div>
    </div>
  );
};

/** Practice: the driver's own laps, newest first, with the sectors */
const LapsList: React.FC<{ laps: readonly LapRecord[]; look: MfdLook; text: MfdText }> = ({ laps, look, text }) => {
  if (laps.length === 0) return <Empty text={text.stnd.noLaps} look={look} />;
  const valid = laps.filter((l) => l.valid);
  const best = valid.reduce<number | null>((m, l) => (m === null || l.timeMs < m ? l.timeMs : m), null);
  const bestS = [0, 1, 2].map((i) => valid.reduce<number | null>((m, l) => (l.sectorsMs[i] > 0 && (m === null || l.sectorsMs[i] < m) ? l.sectorsMs[i] : m), null));
  return (
    <div className="flex h-full flex-col gap-1.5">
      <div className="flex flex-col gap-0.5" aria-label={text.stnd.lapTimes}>
        {laps
          .slice(-9)
          .reverse()
          .map((l) => (
            <div
              key={l.lap}
              className={`lc-data flex h-5.75 items-center gap-2 px-2 text-[11px] ${look.row} ${l.valid ? look.ink : `${look.loss} line-through opacity-80`}`}
            >
              <span className={`w-5 text-end ${look.dim}`}>{l.lap}</span>
              <span className={`min-w-0 flex-1 ${l.valid && l.timeMs === best ? look.best : ""}`}>{formatLapTime(l.timeMs)}</span>
              {l.sectorsMs.map((ms, i) => (
                <span key={i} className={`w-12 text-end ${l.valid && ms > 0 && ms === bestS[i] ? look.best : look.dim}`}>
                  {ms > 0 ? formatSectorTime(ms) : NONE}
                </span>
              ))}
            </div>
          ))}
      </div>
      <div className={`mt-auto flex min-h-8.5 shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-2.5 py-1 ${look.foot}`}>
        <span className={`lc-data min-w-0 grow basis-auto truncate text-[12px] ${look.ink}`}>{best !== null ? text.tx("stnd.bestLap", { time: formatLapTime(best) }) : ""}</span>
        <span className={`shrink-0 ${look.label} ${look.dim}`}>{text.tx("stnd.lapsDone", { count: laps.length })}</span>
      </div>
    </div>
  );
};

/* ── Tyres ────────────────────────────────────────────────────────────────── */

export const TyresSheet: React.FC<{ t: CarTelemetry; fuel: FuelStrategy; look: MfdLook; text: MfdText }> = ({ t, fuel, look, text }) => {
  const units = useUnits();
  // The car's tyre window, else the one every tyre colour uses (hud-format.ts)
  const w: readonly [number, number] = t.tireOptimalTempC ?? [85, 105];
  const corners = [0, 1, 2, 3].map((i) => cornerData(t, i));
  const hot = corners
    .map((c, i) => ({ i, over: c.temp - w[1] }))
    .filter((c) => c.over > 0)
    .sort((a, b) => b.over - a.over)[0];
  const worst = Math.min(...corners.map((c) => c.life));
  const wear = fuel.avgWearPct;
  const atFlag = wear !== null && fuel.raceLapsLeft !== null ? Math.max(0, Math.round(worst - wear * fuel.raceLapsLeft)) : null;
  const card = (i: number) => {
    const c = corners[i];
    const right = i % 2 === 1;
    const flag = c.conditions.reduce<(typeof c.conditions)[number] | null>((a, k) => (!a || k.level > a.level ? k : a), null);
    return (
      <div className={`flex min-w-0 items-center gap-1.5 px-1.5 py-1 ${right ? "flex-row-reverse" : ""} ${look.box}`}>
        <TyreGlyph c={c} window={w} className="h-15 w-6.5" />
        <span className={`flex min-w-0 flex-1 flex-col gap-0.5 ${right ? "items-end" : "items-start"}`}>
          <span className="lc-data text-[20px] leading-none" style={{ color: tyreHeatColor(c.temp, w) }}>
            {formatTemp(c.temp, units)}
          </span>
          <span className={`lc-data text-[10px] leading-none whitespace-nowrap ${look.soft}`}>
            {c.psi !== null ? formatPressurePsi(c.psi, units) : NONE}
            {c.psiDelta !== null ? (
              <span className="ms-1" style={{ color: psiDeltaColor(c.psiDelta) }}>
                {formatPressureDeltaPsi(c.psiDelta, units)}
              </span>
            ) : null}
          </span>
          <span className={`lc-data text-[10px] leading-none ${look.dim}`}>{text.tx("tyre.tread", { pct: Math.round(c.life) })}</span>
          <span className={`lc-data text-[10px] leading-none ${look.dim}`}>{text.tx("tyre.brakes", { temp: formatTemp(c.brake, units) })}</span>
          {flag ? (
            <span className="lc-chip-text px-1 text-[8px] text-lc-void" style={{ backgroundColor: flag.color }} title={flag.title}>
              {flag.label}
            </span>
          ) : null}
        </span>
      </div>
    );
  };
  return (
    <div className="flex h-full flex-col gap-1.5" aria-label={text.tyre.label}>
      <div className={`flex h-3.5 items-end gap-2 px-1 ${look.label} ${look.faint}`}>
        <span className="min-w-0 flex-1 truncate">
          {text.tx("tyre.window", { low: formatTemp(w[0], units), high: formatTemp(w[1], units) })}
          {wear !== null ? ` · ${text.tx("tyre.wear", { pct: wear.toFixed(1) })}` : ""}
        </span>
        <span className="text-lc-cold">{text.tyre.cold}</span>
        <span className="text-lc-ideal">{text.tyre.in}</span>
        <span className="text-lc-hot">{text.tyre.hot}</span>
      </div>
      <div className="grid grid-cols-[1fr_44px_1fr] grid-rows-2 gap-1">
        {card(0)}
        <div className="row-span-2 flex items-center justify-center">
          {/* The drawing's own 100 × 144 space, cropped to the car; the tyres are the cards round it */}
          <svg viewBox="12 4 76 134" className="h-[132px] w-11" aria-hidden="true">
            <TopDownCar openWheel={isOpenWheelCode(carClassCode(t))} t={t} showWheels={false} />
          </svg>
        </div>
        {card(1)}
        {card(2)}
        {card(3)}
      </div>
      <div className={`mt-auto flex min-h-8.5 shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-2.5 py-1 ${look.foot}`}>
        <span className={`lc-data min-w-0 grow basis-auto truncate text-[12px] ${hot ? look.caution : look.gain}`}>
          {hot ? text.tx("tyre.hotCorner", { corner: text.tyre.corners[hot.i], over: formatTempDelta(hot.over, units) }) : text.tyre.allIn}
        </span>
        <span className={`lc-data shrink-0 text-[12px] ${look.soft}`}>
          {atFlag !== null ? text.tx("tyre.atFlag", { pct: atFlag }) : text.tx("tyre.treadLeft", { pct: Math.round(worst) })}
        </span>
      </div>
    </div>
  );
};

/* ── Energy ───────────────────────────────────────────────────────────────── */

/** A battery under this (%) counts as flat */
const FLAT_PCT = 5;
/** Under this the lap has nothing left worth showing (J) */
const ENERGY_NONE_J = 50_000;

export const EnergySheet: React.FC<{
  t: CarTelemetry;
  tuner: LiveTunerState;
  fuel: FuelStrategy;
  battery: boolean;
  /** Fuel is being burnt this run (else every car only carries its garage load) */
  fuelInUse: boolean;
  look: MfdLook;
  text: MfdText;
}> = ({ t, tuner, fuel, battery, fuelInUse, look, text }) => {
  const pct = t.ersBatteryPercent;
  const drain = fuel.avgErsPct;
  const left = fuel.raceLapsLeft;
  const atFlag = drain !== null && left !== null ? pct - drain * left : null;
  const lasts = atFlag === null || atFlag >= FLAT_PCT;
  const flatLap = drain !== null && drain > 0.05 && t.race ? t.race.lap + Math.floor(Math.max(0, pct - FLAT_PCT) / drain) : null;
  const modeId = tuner.hasErs ? "ers" : (tuner.driveModes?.length ?? 0) > 1 ? "drive" : tuner.motorDeployKw !== null ? "deploy" : null;
  const mj = (j: number) => `${(j / 1e6).toFixed(1)} MJ`;
  const box = `flex min-w-0 flex-col justify-center gap-1 px-2.5 py-1.5 ${look.box}`;
  const label = `truncate ${look.label} ${look.dim}`;
  const lapLeft = t.ersDeployLeftJ !== undefined || t.ersRechargeLeftJ !== undefined;
  const fuelShort = fuelInUse && fuel.saveKg !== null;
  return (
    <div className="flex h-full flex-col gap-1.5">
      {battery ? (
        <>
          {/* The battery in one line: its charge as a bar and a number */}
          <div className={`flex h-9 items-center gap-2.5 px-2.5 ${look.box}`}>
            <span className={`shrink-0 ${look.label} ${look.dim}`}>{text.energy.battery}</span>
            <span className={`block h-1.5 min-w-0 flex-1 ${look.empty}`}>
              <span className="block h-full origin-left bg-lc-info" style={{ transform: `scaleX(${Math.max(0, Math.min(1, pct / 100))})` }} />
            </span>
            <span className={`lc-data w-13 text-end text-[20px] leading-none ${look.info}`}>{Math.round(pct)}%</span>
          </div>
          {lapLeft ? (
            <div className={`grid gap-1 ${t.ersDeployLeftJ !== undefined && t.ersRechargeLeftJ !== undefined ? "grid-cols-2" : "grid-cols-1"}`}>
              {t.ersDeployLeftJ !== undefined ? (
                <div className={box}>
                  <span className={label}>{text.energy.deployLeft}</span>
                  <span className={`lc-data text-[15px] leading-none ${t.ersDeployLeftJ < ENERGY_NONE_J ? look.caution : look.info}`}>{mj(t.ersDeployLeftJ)}</span>
                </div>
              ) : null}
              {t.ersRechargeLeftJ !== undefined ? (
                <div className={box}>
                  <span className={label}>{text.energy.rechargeLeft}</span>
                  <span className="lc-data flex items-baseline gap-1 leading-none">
                    <span className={`text-[15px] ${t.ersRechargeLeftJ < ENERGY_NONE_J ? look.dim : look.gain}`}>{mj(t.ersRechargeLeftJ)}</span>
                    {t.ersRechargeLimitJ !== undefined ? (
                      <span className={`text-[10px] ${look.dim}`}>{text.tx("energy.ofLimit", { mj: (t.ersRechargeLimitJ / 1e6).toFixed(1) })}</span>
                    ) : null}
                  </span>
                </div>
              ) : null}
            </div>
          ) : null}
          <div className="grid grid-cols-2 gap-1">
            <div className={box}>
              <span className={label}>{text.energy.mode}</span>
              <span className={`lc-data truncate text-[14px] leading-none ${look.ink}`}>{modeId ? dialText(modeId, tuner, text, null) : NONE}</span>
              <span className={`lc-data truncate text-[10px] ${look.faint}`}>{text.energy.setOnCar}</span>
            </div>
            <div className={box}>
              <span className={label}>{text.energy.perLap}</span>
              <span className={`lc-data text-[14px] leading-none ${drain !== null && drain > 0 ? look.ink : look.gain}`}>
                {drain === null ? NONE : `${drain > 0 ? "−" : "+"}${Math.abs(drain).toFixed(1)}%`}
              </span>
              <span className={`lc-data truncate text-[10px] ${lasts ? look.faint : look.caution}`}>
                {drain === null
                  ? text.energy.afterLap
                  : atFlag !== null
                    ? lasts
                      ? text.tx("energy.atFlag", { pct: Math.round(atFlag) })
                      : text.tx("energy.flatAt", { lap: flatLap ?? NONE })
                    : drain > 0.05
                      ? text.tx("energy.lapsOfCharge", { laps: (pct / drain).toFixed(1) })
                      : ""}
              </span>
            </div>
          </div>
        </>
      ) : null}
      {fuelInUse ? (
        <div className="grid grid-cols-2 gap-1">
          <div className={box}>
            <span className={label}>{text.energy.fuel}</span>
            <span className={`lc-data text-[14px] leading-none ${look.ink}`}>{fuel.fuelKg.toFixed(1)} kg</span>
            <span className={`lc-data truncate text-[10px] ${look.faint}`}>{fuel.lapsOfFuel !== null ? text.tx("energy.lapsOfFuel", { laps: fuel.lapsOfFuel.toFixed(1) }) : ""}</span>
          </div>
          <div className={box}>
            <span className={label}>{text.energy.fuelPerLap}</span>
            <span className={`lc-data text-[14px] leading-none ${look.ink}`}>{fuel.avgFuelKg !== null ? fuel.avgFuelKg.toFixed(2) : NONE}</span>
            <span className={`lc-data truncate text-[10px] ${look.faint}`}>{fuel.targetKg !== null ? text.tx("energy.target", { kg: fuel.targetKg.toFixed(2) }) : ""}</span>
          </div>
        </div>
      ) : null}
      {/* What matters: fuel to save first, then whether the battery lasts */}
      <div className={`mt-auto flex min-h-8.5 shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-2.5 py-1 ${look.foot}`}>
        {fuelShort ? (
          <span className={`lc-data min-w-0 grow basis-auto truncate text-[12px] ${look.caution}`}>{text.tx("energy.lift", { kg: (fuel.saveKg ?? 0).toFixed(2) })}</span>
        ) : battery && !lasts ? (
          <>
            <span className={`lc-data min-w-0 grow basis-auto truncate text-[12px] ${look.caution}`}>{text.tx("energy.runsFlat", { lap: flatLap ?? NONE })}</span>
            <span className={`lc-data shrink-0 text-[12px] ${look.soft}`}>{text.energy.lowerMode}</span>
          </>
        ) : battery && atFlag !== null ? (
          <span className={`lc-data min-w-0 grow basis-auto truncate text-[12px] ${look.gain}`}>{text.energy.lasts}</span>
        ) : fuelInUse && fuel.marginKg !== null ? (
          <span className={`lc-data min-w-0 grow basis-auto truncate text-[12px] ${look.gain}`}>{text.energy.fuelOk}</span>
        ) : (
          <span className={`lc-data min-w-0 grow basis-auto truncate text-[12px] ${look.soft}`}>
            {drain !== null && drain > 0.05 ? text.tx("energy.lapsOfCharge", { laps: (pct / drain).toFixed(1) }) : `${text.energy.perLap} · ${text.energy.afterLap}`}
          </span>
        )}
      </div>
    </div>
  );
};

const Empty: React.FC<{ text: string; look: MfdLook }> = ({ text, look }) => (
  <p className={`flex h-full items-center justify-center text-[12px] ${look.dim}`}>{text}</p>
);

/* ── Radar ────────────────────────────────────────────────────────────────── */

/** The proximity radar, for a layout that draws none on the screen (GT-Like's blind-spot arcs stand in for it there) */
/**
 * The Radar sheet's reach, middle to edge (m): about two car lengths ahead and behind and two lanes each side, so a car
 * alongside fills a good part of the sheet (the on-screen radar sees 25 m in a smaller circle)
 */
const SHEET_RANGE_M = 10;

export const RadarSheet: React.FC<{ t: CarTelemetry }> = ({ t }) => (
  <div className="flex h-full items-center justify-center">
    <ProximityRadar blips={t.radar} size={248} rangeM={SHEET_RANGE_M} forceVisible />
  </div>
);
