"use client";

/**
 * GT-Like, top right: the session strip (the session's clock, the time of day, the weather), the circuit with its pit
 * lane, the other cars as dots and the player as an arrow, and the last laps under it. Hard Blade plates.
 */
import React, { useMemo } from "react";
import type { CarTelemetry } from "@/types/f1";
import { Icon } from "@/components/ui/icons/Icon";
import type { IconName } from "@/components/ui/icons/registry";
import type { WeatherHudState } from "@/components/hud/WeatherBadge";
import { getTrackData } from "@/lib/track-data";
import { useUnits } from "@/lib/settings/ui-prefs";
import { formatLapTime, formatTemp } from "../hud-format";
import { formatClock, sessionBestLapMs } from "../third-party-data";
import { useLapHistory, useSessionClock } from "../styles/third-party-parts";
import { mapHeading, mapPoint, type HudMap } from "../styles/hud-style-parts";
import { DEEP, LBL, LBL_TYPE, PLATE } from "../styles/BladeParts";
import type { GtWords } from "./words";

const MONO = "lc-mono leading-none font-semibold whitespace-nowrap";

/* ------------------------------------------------------------------------------------------------------------------ */
/* Session strip                                                                                                       */
/* ------------------------------------------------------------------------------------------------------------------ */

function dayIcon(clockH: number): IconName {
  const h = ((clockH % 24) + 24) % 24;
  if (h < 5.5 || h >= 20.75) return "night";
  if (h < 7) return "dawn";
  if (h < 17.25) return "day";
  if (h < 19.25) return "goldenHour";
  return "dusk";
}

function weatherIcon(w: WeatherHudState): IconName {
  if (w.rain > 0.6) return "weatherStorm";
  if (w.rain > 0.25) return "weatherRain";
  if (w.rain > 0.02) return "weatherDrizzle";
  if (w.waterMm > 0.03) return "weatherDrying";
  return "weatherClear";
}

const clockText = (h: number): string => {
  const m = Math.floor((((h % 24) + 24) % 24) * 60);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

export const GtSessionStrip: React.FC<{ t: CarTelemetry; weather: WeatherHudState | null | undefined; w: GtWords }> = ({ t, weather, w }) => {
  const units = useUnits();
  const sessionS = useSessionClock();
  // Qualifying counts down its clock; any other session counts up from its start
  const clockS = t.qualifying ? t.qualifying.remainingS : sessionS;
  return (
    <section aria-label={w.session} className={`grid w-full grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2 px-3 py-2 text-lc-chalk ${PLATE}`}>
      <span className="flex items-center gap-1.5" title={w.session}>
        <Icon name="time" size="xs" className="size-3.5 text-lc-slate" />
        <b className={`${MONO} text-[13px] ${t.qualifying && t.qualifying.remainingS < 60 ? "text-lc-caution" : ""}`}>{formatClock(clockS)}</b>
      </span>
      {weather ? (
        <span className="flex items-center justify-end gap-1.5" title={w.timeOfDay}>
          <Icon name={dayIcon(weather.clockH)} size="xs" className="size-3.5 text-lc-fog" />
          <b className={`${MONO} text-[13px]`}>{clockText(weather.clockH)}</b>
        </span>
      ) : (
        <span />
      )}
      {weather ? (
        <span className="col-span-2 flex items-center gap-3 border-t border-white/8 pt-2">
          <Icon name={weatherIcon(weather)} size="xs" label={weather.rain > 0.02 ? w.rain : undefined} className={`size-4 ${weather.rain > 0.02 ? "text-lc-info" : "text-lc-fog"}`} />
          <span className="flex items-baseline gap-1.5" title={w.air}>
            <span className={LBL}>{w.air}</span>
            <b className={`${MONO} text-[12px]`}>{formatTemp(weather.airC, units)}</b>
          </span>
          <span className="ml-auto flex items-baseline gap-1.5" title={w.track}>
            <span className={LBL}>{w.track}</span>
            <b className={`${MONO} text-[12px]`}>{formatTemp(weather.trackC, units)}</b>
          </span>
        </span>
      ) : null}
    </section>
  );
};

/* ------------------------------------------------------------------------------------------------------------------ */
/* Circuit                                                                                                             */
/* ------------------------------------------------------------------------------------------------------------------ */

const MAP_PAD = 60;
const MAP_W = 252;
const MAP_MAX_H = 200;
const LOCAL_PX = 200;
const LOCAL_RADIUS_M = 420;

/** The pit lane on the map (an open path), when the circuit drawn is the active one and has a lane */
function pitLanePath(map: HudMap): string | null {
  let lane;
  try {
    const track = getTrackData();
    if (Math.abs(track.totalLengthM - map.lengthM) > 1) return null;
    lane = track.pitLane;
  } catch {
    return null;
  }
  if (!lane || lane.px.length < 2) return null;
  const n = lane.px.length;
  const step = Math.max(1, Math.floor(n / 160));
  let d = "";
  for (let i = 0; i < n; i += step) {
    const x = (lane.px[i] - map.originX) * map.unitsPerM;
    const y = (lane.pz[i] - map.originZ) * map.unitsPerM;
    d += `${d ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
  }
  const x = (lane.px[n - 1] - map.originX) * map.unitsPerM;
  const y = (lane.pz[n - 1] - map.originZ) * map.unitsPerM;
  return `${d}L${x.toFixed(1)} ${y.toFixed(1)}`;
}

/** The player's arrow: a chevron pointing along +x, turned to the heading */
const ARROW = "M 9 0 L -6 -6.5 L -2.5 0 L -6 6.5 Z";

export const GtMap: React.FC<{ map: HudMap; t: CarTelemetry; local: boolean; w: GtWords }> = ({ map, t, local, w }) => {
  const frame = useMemo(() => {
    const vbW = map.w + MAP_PAD * 2;
    const vbH = map.h + MAP_PAD * 2;
    const aspect = vbH / vbW;
    const wPx = MAP_W * aspect > MAP_MAX_H ? MAP_MAX_H / aspect : MAP_W;
    return { vbW, vbH, wPx, hPx: wPx * aspect, start: mapPoint(map, 0), startA: mapHeading(map, 0) + Math.PI / 2, pit: pitLanePath(map) };
  }, [map]);

  const [px, py] = mapPoint(map, t.trackProgress);
  const heading = mapHeading(map, t.trackProgress);
  const r = LOCAL_RADIUS_M * map.unitsPerM;
  // Map units per screen pixel: the strokes and dots below are sized in pixels
  const u = local ? (2 * r) / LOCAL_PX : frame.vbW / frame.wPx;
  const rotDeg = local ? ((-Math.PI / 2 - heading) * 180) / Math.PI : 0;
  const L = map.lengthM || 1;
  const race = t.race;
  const sf = 8 * u;

  const dots: React.ReactNode[] = [];
  if (race) {
    // Last to first, so the cars at the front are drawn over the ones behind
    for (let i = race.standings.length - 1; i >= 0; i--) {
      const e = race.standings[i];
      if (e.isPlayer || e.retired || e.trackS === undefined) continue;
      const [x, y] = mapPoint(map, e.trackS / L);
      dots.push(<circle key={e.driverCode} cx={x} cy={y} r={4.2 * u} fill={e.teamColorHex} stroke="var(--color-lc-void)" strokeWidth={1.4 * u} />);
    }
  } else {
    for (const p of t.peers ?? []) {
      const [x, y] = mapPoint(map, p.trackDistanceM / L);
      dots.push(<circle key={p.peerId} cx={x} cy={y} r={4.2 * u} fill={p.teamColorHex} stroke="var(--color-lc-void)" strokeWidth={1.4 * u} />);
    }
  }

  return (
    <section aria-label={w.circuit} className={`flex w-full justify-center px-3 py-3 ${PLATE}`}>
      <svg
        role="img"
        aria-label={w.circuit}
        viewBox={local ? `${px - r} ${py - r} ${2 * r} ${2 * r}` : `${-MAP_PAD} ${-MAP_PAD} ${frame.vbW} ${frame.vbH}`}
        width={local ? LOCAL_PX : frame.wPx}
        height={local ? LOCAL_PX : frame.hPx}
        className="block overflow-hidden"
      >
        <g transform={local ? `rotate(${rotDeg.toFixed(2)} ${px} ${py})` : undefined}>
          <path d={map.path} fill="none" stroke="var(--color-lc-void)" strokeOpacity={0.8} strokeWidth={10 * u} strokeLinejoin="round" strokeLinecap="round" />
          {frame.pit ? (
            <path
              d={frame.pit}
              fill="none"
              stroke="var(--color-lc-fog)"
              strokeOpacity={0.75}
              strokeWidth={2 * u}
              strokeDasharray={`${4 * u} ${3 * u}`}
              strokeLinejoin="round"
            />
          ) : null}
          <path d={map.path} fill="none" stroke="var(--color-lc-chalk)" strokeWidth={3.6 * u} strokeLinejoin="round" strokeLinecap="round" />
          <line
            x1={frame.start[0] - Math.cos(frame.startA) * sf}
            y1={frame.start[1] - Math.sin(frame.startA) * sf}
            x2={frame.start[0] + Math.cos(frame.startA) * sf}
            y2={frame.start[1] + Math.sin(frame.startA) * sf}
            stroke="var(--color-lc-volt)"
            strokeWidth={2.4 * u}
          />
          {dots}
          {/* The player: an arrow along the road */}
          <path
            d={ARROW}
            transform={`translate(${px.toFixed(1)} ${py.toFixed(1)}) rotate(${((heading * 180) / Math.PI).toFixed(1)}) scale(${(1.25 * u).toFixed(3)})`}
            fill="var(--color-lc-volt)"
            stroke="var(--color-lc-void)"
            strokeWidth={1.2}
          />
        </g>
      </svg>
    </section>
  );
};

/* ------------------------------------------------------------------------------------------------------------------ */
/* Lap list                                                                                                            */
/* ------------------------------------------------------------------------------------------------------------------ */

const LAPS_SHOWN = 5;

export const GtLapList: React.FC<{ t: CarTelemetry; w: GtWords }> = ({ t, w }) => {
  const laps = useLapHistory(LAPS_SHOWN);
  const sessionBest = sessionBestLapMs(t);
  const myBest = t.bestLapTimeMs;
  if (!laps.length) return null;
  return (
    <section aria-label={w.lapTimes} className={`flex w-full flex-col ${PLATE}`}>
      {laps.map((l) => {
        const best = l.valid && sessionBest !== null && l.ms <= sessionBest + 0.5;
        const pb = l.valid && !best && myBest !== null && l.ms <= myBest + 0.5;
        return (
          <div key={l.lap} className="flex h-6 items-center gap-2.5 border-t border-white/6 pr-3 first:border-t-0">
            <span className={`${MONO} flex h-full w-8 shrink-0 items-center justify-center text-[11px] text-lc-fog ${DEEP}`} title={w.lapRow(l.lap)}>
              {l.lap}
            </span>
            <b className={`${MONO} flex-1 text-[13px] ${!l.valid ? "text-lc-loss line-through decoration-1" : best ? "text-lc-best-ink" : pb ? "text-lc-gain" : ""}`}>
              {formatLapTime(l.ms)}
            </b>
            {!l.valid ? (
              <Icon name="trackLimits" size="xs" label={w.invalidLap} className="size-3.5 text-lc-loss" />
            ) : best ? (
              <span className={`${LBL_TYPE} bg-lc-best px-1 py-0.5 text-lc-void`}>{w.best}</span>
            ) : pb ? (
              <span className={`${LBL_TYPE} text-lc-gain`}>{w.pb}</span>
            ) : null}
          </div>
        );
      })}
    </section>
  );
};
