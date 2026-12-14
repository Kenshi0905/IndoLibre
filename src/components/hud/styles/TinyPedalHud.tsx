"use client";

/*
 * TinyPedal: a HUD layout derived from TinyPedal by s-victor and contributors
 * (https://github.com/TinyPedal/TinyPedal), Copyright (C) 2022-2026 TinyPedal developers.
 * This file is derived from GPL-3.0-or-later work and stays under the GNU General Public License v3
 * (GPL-3.0-or-later); section 13 of the GPL v3 lets it be combined with LibreCorsa's AGPL-3.0 code,
 * and the combined game is under the AGPL-3.0. The full notice and licence text are in THIRD_PARTY_NOTICES.md.
 *
 * Modified 6 December 2026 for LibreCorsa: rewritten from Python/PySide to React/TypeScript reading
 * LibreCorsa's own telemetry, keeping TinyPedal's signature flat #222222/#2A2A2A/#333333 monospace bar
 * aesthetic, #777777 caption strips, inverted light-grey player row, and modular widgets:
 * - kept: session bar (mode, clock, laps, position, track-limit strikes), relative timing table (position,
 *   class bar, driver code, lap-diff colours, nearest-gap highlight, last lap, pit status), practice timing
 *   grid (S/B/L/C/E/I), 3-sector comparison bar, deltabest bar + numeric delta, gear + 3-digit speed +
 *   RPM progress bar + battery bar + pit-limiter tag, live trailing telemetry graph (throttle, brake, clutch,
 *   FFB, wheel lock & wheel slip), dual-column raw/filtered vertical pedal bars with 100 % peak caps,
 *   rotating steering wheel, onboard electronics strip (TC, ABS, BB, MAP, ERS, DRS), 2-row colour-coded
 *   fuel calculator + fuel level bar, 4-corner I/M/O thermal tyre grid + wear + brake temps, track map,
 *   weather strip, and concentric proximity radar with vertical side-overlap warning bands;
 * - mapped: vehicle classes to team colours, car names to 3-letter codes / online names, fuel in kg,
 *   virtual energy to ERS battery where available, and LibreCorsa's Geist Mono font in place of Consolas;
 * - dropped: TinyPedal's icon files (CC BY-SA 4.0), brand logos, separate desktop tray / config window,
 *   pace notes, elevation/suspension graphs, and shared-memory API adapters.
 */

import React, { useEffect, useId, useMemo, useRef, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import type { CarTelemetry, TireCompound } from "@/types/f1";
import { useUnits } from "@/lib/settings/ui-prefs";
import { temperatureIn } from "@/lib/settings/units";
import {
  aidsActive,
  formatDelta,
  formatDeltaFit,
  formatLapClock,
  formatLapTime,
  formatSectorTime,
  formatSpeed,
  formatTemp,
  HUD_BEST,
  HUD_GAIN,
  HUD_LOSS,
  lapMark,
  NO_TIME,
  sectorDone,
  sessionWord,
  speedUnit,
} from "../hud-format";
import { aeroReadout, carHasDrs } from "../aero-label";
import { useHudModeRef } from "../hud-mode";
import { pedalLayers } from "../PedalBars";
import { usePitGap } from "../pit-clock";
import { cornerData } from "../TyreBrakeWidget";
import type { WeatherHudState } from "../WeatherBadge";
import {
  dayClock,
  driverLabel,
  evaluateRadar,
  formatClock,
  HEADLIGHT_WORD,
  headlightState,
  idealLapMs,
  predictedLapMs,
  RADAR_CAR_L,
  RADAR_CAR_W,
  RADAR_VIEW_RANGE_M,
  relativeCars,
  sessionBestLapMs,
  SURFACE_WORD,
  trackSurfaceState,
} from "../third-party-data";
import {
  anchor,
  deltaColor,
  formatOnce,
  gearLabel,
  InvalidTag,
  mapHeading,
  mapPoint,
  type HudDesignProps,
  type HudMap,
  type HudStyleOptions,
} from "./hud-style-parts";
import { useDisplayLap, useFuelPerLap, useLapHistory, useSessionClock, useStartFuel } from "./third-party-parts";
import {
  tinyPedalBrakeColor,
  tinyPedalCompoundTag,
  tinyPedalDeltaBar,
  tinyPedalFuelSummary,
  tinyPedalGearRpm,
  tinyPedalTyreColor,
  tinyPedalWheelTelemetry,
} from "./tinypedal-data";
import {
  BrakePressureBlock,
  DamageWidgetTP,
  ElectricMotorBar,
  FlagBar,
  FrictionCircleWidget,
  NavigationStrip,
  PitEstimateBar,
  RpmLedBar,
  StandingsTable,
  SteeringMeterBar,
  SuspensionBlock,
  TyrePressureBlock,
  WheelTelemetryBlock,
} from "./TinyPedalWidgets";
import { DEFAULT_TINYPEDAL_HUD, TINYPEDAL_RADAR_PX } from "@/lib/settings/tinypedal-hud";
import palette from "./tinypedal.module.css";

import { raceClockText } from "@/components/hud/race-clock";
/** Clearances exported for F1TelemetryHud and HudHarness */
export const TINYPEDAL_STYLE: HudStyleOptions = {
  bottomClearance: 164,
  ownTrace: true,
  ownsBottomLeft: true,
  ownDamage: true,
  mfdFolded: true,
  topClearance: 56,
  topClearanceInLights: 0,
  topClearanceWithoutDelta: 0,
  topClearanceFor: (hud) => {
    const tp = hud?.tinyPedal ?? DEFAULT_TINYPEDAL_HUD;
    const hasDelta = hud?.deltaBar !== false && tp.show.deltabest;
    return hasDelta ? 56 : 0;
  },
  ownDeltaBar: true,
  ownRadar: true,
};

const EDGE = "clamp(12px,2cqw,22px)";
const TOUCH_TOP = 68;

/** A short window (landscape tablet or compact laptop): relative & lap history trim a couple of rows */
const SHORT_QUERY = "(max-height: 620px)";
function subscribeShort(onChange: () => void) {
  const mq = window.matchMedia(SHORT_QUERY);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}
function useShortScreen(): boolean {
  return useSyncExternalStore(subscribeShort, () => window.matchMedia(SHORT_QUERY).matches, () => false);
}

/** TinyPedal words resolved once per language */
function useTinyPedalWords() {
  const tx = useTranslations("hudStyles.tinyPedal");
  return useMemo(
    () => ({
      session: tx("session"),
      race: tx("race"),
      relative: tx("relative"),
      timing: tx("timing"),
      sectors: tx("sectors"),
      out: tx("out"),
      finished: tx("finished"),
      pit: tx("pit"),
      liveDelta: tx("liveDelta"),
      estimated: tx("estimated"),
      gearCluster: tx("gearCluster"),
      limiter: tx("limiter"),
      trailing: tx("trailing"),
      pedals: tx("pedals"),
      onboard: tx("onboard"),
      aidOff: tx("aidOff"),
      fuel: tx("fuel"),
      fuelCap: tx("fuelCap"),
      usedCap: tx("usedCap"),
      refuelCap: tx("refuelCap"),
      endCap: tx("endCap"),
      lapsCap: tx("lapsCap"),
      minsCap: tx("minsCap"),
      tyres: tx("tyres"),
      tyreWearCap: tx("tyreWearCap"),
      brakeCap: tx("brakeCap"),
      weather: tx("weather"),
      rain: tx("rain"),
      lights: tx("lights"),
      trackMap: tx("trackMap"),
      radar: tx("radar"),
      lapShort: formatOnce((lap: number) => tx("lapShort", { lap: String(lap) })),
      lapShortOfTotal: formatOnce((lap: number, total: number) => tx("lapShortOfTotal", { lap: String(lap), total: String(total) })),
      historyLap: formatOnce((lap: number) => tx("historyLap", { lap: String(lap) })),
    }),
    [tx],
  );
}

/* ---------------------------------------------------------------- Session bar (top-left header) */

const SessionBar: React.FC<{ t: CarTelemetry }> = ({ t }) => {
  const w = useTinyPedalWords();
  const clock = useSessionClock();
  const lap = useDisplayLap(t);
  const race = t.race;
  const strikes = t.trackLimits?.warnings ?? 0;
  const limit = t.trackLimits?.strikesPerPenalty ?? 0;
  return (
    <div aria-label={w.session} className="flex items-stretch gap-0.5 text-[12px] leading-none font-bold">
      <span className="flex h-6 items-center bg-(--tpd-bg) px-2 text-(--tpd-ink) uppercase">
        {race ? w.race : sessionWord(t)}
      </span>
      <span className="flex h-6 items-center bg-(--tpd-session-time) px-2 text-(--tpd-ink)">
        {/* (a timed race: the time left) */}
        {raceClockText(race) ?? formatClock(clock)}
      </span>
      <span className="flex h-6 items-center bg-(--tpd-session-laps) px-2 text-(--tpd-ink)">
        {race?.totalLaps ? w.lapShortOfTotal(race.lap, race.totalLaps) : w.lapShort(lap)}
      </span>
      {race ? (
        <span className="flex h-6 items-center bg-(--tpd-bg-dark) px-2 text-(--tpd-ink)">
          P{race.position}/{race.standings.length}
        </span>
      ) : null}
      {strikes > 0 ? (
        <span
          className="flex h-6 items-center px-1.5 text-(--tpd-ink-on)"
          style={{ backgroundColor: limit > 0 && strikes >= limit - 1 ? "var(--tpd-fuel-low)" : "var(--tpd-tc-active)" }}
        >
          T {strikes}{limit > 0 ? `/${limit}` : ""}
        </span>
      ) : null}
    </div>
  );
};

/* ---------------------------------------------------------------- Relative table (race, top-left) */

const RelativeTable: React.FC<{ t: CarTelemetry; lengthM: number }> = ({ t, lengthM }) => {
  const w = useTinyPedalWords();
  const short = useShortScreen();
  const pitGap = usePitGap();
  const race = t.race!;
  const sessionBest = sessionBestLapMs(t);
  const rows = relativeCars(t, lengthM, short ? 2 : 3);
  if (!rows.length) return null;

  return (
    <section aria-label={w.relative} className="flex flex-col gap-px text-[12px] leading-none font-bold">
      {rows.map(({ entry: e, gapS, lapsAhead }) => {
        const pos = race.standings.indexOf(e) + 1;
        const isMe = e.isPlayer;
        const nearest = !isMe && Math.abs(gapS) > 0 && Math.abs(gapS) <= 1.5;
        const pit = pitGap(e);
        // Lap difference ink: #FF44CC laps ahead, #00CCFF laps behind, #FFFFFF same lap
        const lapDiffColor = isMe
          ? "var(--tpd-player-ink)"
          : lapsAhead >= 1
            ? "var(--tpd-laps-ahead)"
            : lapsAhead <= -1
              ? "var(--tpd-laps-behind)"
              : "var(--tpd-ink)";
        const fastestLast =
          e.lastLapMs && sessionBest !== null && e.lastLapMs <= sessionBest
            ? isMe
              ? "#880088"
              : HUD_BEST
            : isMe
              ? "var(--tpd-player-ink)"
              : "var(--tpd-ink-dim)";

        const statusBadge = e.retired
          ? { text: w.out, bg: "var(--tpd-bg-muted)", fg: "var(--tpd-ink)" }
          : e.finished
            ? { text: w.finished, bg: "#ffffff", fg: "#000000" }
            : pit
              ? { text: pit, bg: "var(--tpd-pit-bg)", fg: "#000000" }
              : null;

        return (
          <div
            key={`${e.driverCode}-${pos}`}
            className="grid h-5.5 grid-cols-[24px_3px_68px_56px_auto] lg:grid-cols-[24px_3px_76px_56px_74px_auto] items-stretch gap-x-px"
          >
            {/* Position */}
            <span
              className="flex items-center justify-center"
              style={{
                backgroundColor: isMe ? "var(--tpd-player-pos)" : "var(--tpd-bg-dark)",
                color: isMe ? "var(--tpd-player-ink)" : "var(--tpd-ink)",
              }}
            >
              {pos}
            </span>
            {/* Class / team colour bar */}
            <span style={{ backgroundColor: e.teamColorHex }} />
            {/* Driver name / code */}
            <span
              className="flex items-center truncate px-1.5"
              style={{
                backgroundColor: isMe ? "var(--tpd-player-bg)" : "var(--tpd-bg)",
                color: lapDiffColor,
              }}
            >
              {driverLabel(e)}
            </span>
            {/* Relative time gap (nearest opponent within 1.5 s highlights magenta like TinyPedal) */}
            <span
              className="flex items-center justify-end px-1.5"
              style={{
                backgroundColor: isMe
                  ? "var(--tpd-player-bg)"
                  : nearest
                    ? "var(--tpd-nearest-bg)"
                    : "var(--tpd-bg)",
                color: isMe ? "var(--tpd-player-ink)" : nearest ? "#ffffff" : lapDiffColor,
              }}
            >
              {isMe ? "0.0" : `${gapS > 0 ? "+" : "-"}${Math.min(99.9, Math.abs(gapS)).toFixed(1)}`}
            </span>
            {/* Last lap time (desktop) */}
            <span
              className="hidden items-center justify-end px-1.5 lg:flex"
              style={{
                backgroundColor: isMe ? "var(--tpd-player-alt)" : "var(--tpd-bg-alt)",
                color: fastestLast,
              }}
            >
              {formatLapTime(e.lastLapMs)}
            </span>
            {/* Optional pit / finish / out badge */}
            <span className="flex items-stretch">
              {statusBadge ? (
                <span
                  className="flex items-center px-1.5 text-[10px] uppercase"
                  style={{ backgroundColor: statusBadge.bg, color: statusBadge.fg }}
                >
                  {statusBadge.text}
                </span>
              ) : null}
            </span>
          </div>
        );
      })}
    </section>
  );
};

/* ---------------------------------------------------------------- Practice Timing & Sectors (top-left) */

const TimingRow: React.FC<{
  prefix: string;
  value: string;
  color: string;
  bg?: string;
  extra?: React.ReactNode;
}> = ({ prefix, value, color, bg = "var(--tpd-bg)", extra }) => (
  <div
    className="flex h-5.5 items-center justify-between gap-2 px-2 text-[12px] leading-none font-bold"
    style={{ backgroundColor: bg, color }}
  >
    <span className="opacity-85">{prefix}</span>
    <span className="flex items-center gap-1.5">
      {value}
      {extra}
    </span>
  </div>
);

const PracticeTiming: React.FC<{ t: CarTelemetry; deltaS: number | null; lapInvalid: boolean }> = ({ t, deltaS, lapInvalid }) => {
  const w = useTinyPedalWords();
  const short = useShortScreen();
  const laps = useLapHistory(4);
  const best = t.bestLapTimeMs;
  const sessionBest = sessionBestLapMs(t);
  const predicted = predictedLapMs(best, deltaS);
  const ideal = idealLapMs(t);

  return (
    <div className="flex w-[244px] flex-col gap-0.5">
      {/* TinyPedal timing.py prefixed rows: S / B (inverted white!) / L / C / E / I */}
      <section aria-label={w.timing} className="flex flex-col gap-px">
        <TimingRow prefix="S" value={formatLapTime(sessionBest)} color="var(--tpd-timing-session)" />
        <TimingRow prefix="B" value={formatLapTime(best)} color="#000000" bg="#ffffff" />
        <TimingRow
          prefix="L"
          value={formatLapTime(t.lastLapTimeMs)}
          color={t.lastLapValid === false ? "var(--tpd-timing-invalid)" : "var(--tpd-ink)"}
        />
        <TimingRow
          prefix="C"
          value={formatLapClock(t)}
          color={lapInvalid ? HUD_LOSS : "var(--tpd-timing-current)"}
          extra={lapInvalid ? <InvalidTag /> : null}
        />
        <TimingRow prefix="E" value={formatLapTime(predicted)} color="var(--tpd-timing-est)" />
        {ideal !== null ? <TimingRow prefix="I" value={formatLapTime(ideal)} color="var(--tpd-timing-pb)" /> : null}
      </section>

      {/* TinyPedal sectors.py 3-sector bar */}
      <section aria-label={w.sectors} className="grid grid-cols-3 gap-0.5 text-[11px] leading-none font-bold">
        {[0, 1, 2].map((i) => {
          const done = sectorDone(t, i);
          const ms = t.sectorTimesMs[i];
          const bestSec = t.bestSectorTimesMs[i];
          const mark = done ? lapMark(ms, bestSec) : null;
          const bg =
            mark === "best"
              ? "var(--tpd-session-time)"
              : mark === "pb"
                ? "var(--tpd-sector-gain-bg)"
                : mark === "slower"
                  ? "var(--tpd-sector-loss-bg)"
                  : "var(--tpd-bg)";
          const fg = done || i + 1 === t.currentSector ? "var(--tpd-ink)" : "var(--tpd-ink-dim)";
          return (
            <div
              key={i}
              className="flex h-5.5 items-center justify-between px-1.5"
              style={{ backgroundColor: bg, color: fg }}
            >
              <span className="text-[10px] opacity-80">S{i + 1}</span>
              <span>{done ? formatSectorTime(ms) : NO_TIME}</span>
            </div>
          );
        })}
      </section>

      {/* Compact lap history */}
      {laps.length > 0 ? (
        <div className="flex flex-col gap-px text-[11px] leading-none font-bold">
          {laps.slice(0, short ? 1 : 3).map((l) => {
            const d = best ? (l.ms - best) / 1000 : null;
            const isBest = best !== null && l.ms <= best;
            return (
              <div
                key={`${l.lap}-${l.ms}`}
                className={`grid h-5 grid-cols-[44px_1fr_70px] items-center bg-(--tpd-bg-alt) px-1.5 ${
                  l.valid ? "" : "text-(--tpd-ink-dim) line-through"
                }`}
              >
                <span className="text-(--tpd-ink-dim)">{w.historyLap(l.lap)}</span>
                <span
                  className="text-right"
                  style={{
                    color: !l.valid || isBest || d === null ? "var(--tpd-ink-dim)" : d > 0 ? HUD_LOSS : HUD_GAIN,
                  }}
                >
                  {isBest || d === null ? "---" : formatDelta(d).replace(/(\.\d\d)\d$/, "$1")}
                </span>
                <span className="text-right" style={{ color: l.valid && isBest ? HUD_BEST : "var(--tpd-ink)" }}>
                  {formatLapTime(l.ms)}
                </span>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
};

/* ---------------------------------------------------------------- Deltabest (top-center) */

const TinyPedalDeltaBar: React.FC<{ t: CarTelemetry; deltaS: number | null; lapInvalid: boolean }> = ({ t, deltaS, lapInvalid }) => {
  const w = useTinyPedalWords();
  const bar = tinyPedalDeltaBar(deltaS);
  const predicted = predictedLapMs(t.bestLapTimeMs, deltaS);
  const tone = lapInvalid ? HUD_LOSS : deltaColor(deltaS);

  return (
    <section aria-label={w.liveDelta} className="flex w-[264px] flex-col items-center gap-0.5 font-bold">
      {/* 12 px flat delta bar on ±2.0 s scale */}
      <div className="relative h-3 w-full bg-(--tpd-bg)" aria-hidden>
        {bar.has && bar.widthPct > 0.2 ? (
          <span
            className="absolute inset-y-0"
            style={{
              left: `${bar.leftPct}%`,
              width: `${bar.widthPct}%`,
              backgroundColor: bar.gain ? HUD_GAIN : HUD_LOSS,
            }}
          />
        ) : null}
        <span className="absolute inset-y-0 left-1/2 w-[1.5px] -translate-x-1/2 bg-white/75" />
      </div>
      {/* Numeric delta box + predicted lap */}
      <div className="flex items-stretch gap-0.5 text-[15px] leading-none">
        <div
          className="flex h-7 min-w-[92px] items-center justify-center bg-(--tpd-bg) px-2.5"
          style={{ color: tone }}
        >
          {bar.has ? formatDeltaFit(deltaS!) : NO_TIME}
        </div>
        {lapInvalid ? (
          <div className="flex h-7 items-center bg-(--tpd-bg) px-1.5">
            <InvalidTag />
          </div>
        ) : predicted !== null ? (
          <div className="flex h-7 items-center gap-1.5 bg-(--tpd-bg-alt) px-2 text-[12px] text-(--tpd-timing-est)">
            <span className="text-[10px] text-(--tpd-ink-dim) uppercase">{w.estimated}</span>
            <span>{formatLapTime(predicted)}</span>
          </div>
        ) : null}
      </div>
    </section>
  );
};

/* ---------------------------------------------------------------- Track Map & Weather (top-right) */

const LOCAL_RADIUS_M = 340;

const TinyPedalMap: React.FC<{ map: HudMap; t: CarTelemetry; local: boolean }> = ({ map, t, local }) => {
  const w = useTinyPedalWords();
  const [cx, cy] = mapPoint(map, t.trackProgress);
  const [sx, sy] = mapPoint(map, 0);
  const pad = 64;
  const lapS = (t.bestLapTimeMs ?? t.lastLapTimeMs ?? 95_000) / 1000;
  const me = t.race?.standings.find((s) => s.isPlayer);
  const clipId = `tpd-map-${useId().replace(/:/g, "")}`;
  const L = map.lengthM || 1;
  const fullW = map.w + pad * 2;
  const r = LOCAL_RADIUS_M * map.unitsPerM;
  const k = local ? (2 * r) / fullW : 1;
  const sw = local ? Math.max(20 * k, 12 * map.unitsPerM) : 20;
  const viewBox = local ? `${cx - r} ${cy - r} ${2 * r} ${2 * r}` : `${-pad} ${-pad} ${fullW} ${map.h + pad * 2}`;
  const rot = local ? -90 - (mapHeading(map, t.trackProgress) * 180) / Math.PI : 0;

  const leader = t.race?.standings.find((s) => !s.retired);
  const rivals =
    t.race && me
      ? t.race.standings
          .filter((e) => !e.isPlayer && !e.retired)
          .map((e) => {
            const lapsUp =
              e.raceDistM !== undefined && me.raceDistM !== undefined && L > 0
                ? Math.round((e.raceDistM - me.raceDistM) / L)
                : 0;
            const color =
              e === leader
                ? "var(--tpd-car-leader)"
                : e.inPit
                  ? "#888888"
                  : lapsUp >= 1
                    ? "var(--tpd-laps-ahead)"
                    : lapsUp <= -1
                      ? "var(--tpd-laps-behind)"
                      : "#ffffff";
            return {
              key: e.driverCode,
              color,
              p: e.trackS !== undefined ? e.trackS / L : t.trackProgress + (me.gapToLeaderS - e.gapToLeaderS) / lapS,
            };
          })
      : (t.peers ?? []).map((p) => ({ key: p.peerId, color: "#ffffff", p: p.trackDistanceM / L }));

  return (
    <div className="bg-[rgb(34_34_34/0.62)] p-1.5">
      <svg viewBox={viewBox} className="block h-[134px] w-full" role="img" aria-label={w.trackMap}>
        {local ? (
          <defs>
            <clipPath id={clipId}>
              <circle cx={cx} cy={cy} r={r * 0.98} />
            </clipPath>
          </defs>
        ) : null}
        <g clipPath={local ? `url(#${clipId})` : undefined}>
          <g transform={local ? `rotate(${rot.toFixed(2)} ${cx} ${cy})` : undefined}>
            <path d={map.path} fill="none" stroke="#000000" strokeOpacity={0.7} strokeWidth={sw + 14 * k} strokeLinejoin="round" />
            <path d={map.path} fill="none" stroke="#ffffff" strokeOpacity={0.94} strokeWidth={sw} strokeLinejoin="round" />
            {/* TinyPedal red start/finish line */}
            <rect x={sx - 7 * k} y={sy - 26 * k} width={14 * k} height={52 * k} fill="var(--tpd-car-player)" />
            {rivals.map((rv) => {
              const [x, y] = mapPoint(map, rv.p);
              return (
                <circle
                  key={rv.key}
                  cx={x}
                  cy={y}
                  r={22 * k}
                  fill={rv.color}
                  stroke="#000000"
                  strokeOpacity={0.75}
                  strokeWidth={6 * k}
                />
              );
            })}
          </g>
        </g>
        {local ? <circle cx={cx} cy={cy} r={r * 0.98} fill="none" stroke="#888888" strokeOpacity={0.45} strokeWidth={4 * k} /> : null}
        {/* TinyPedal red player marker with crisp white outline */}
        <circle cx={cx} cy={cy} r={28 * k} fill="var(--tpd-car-player)" stroke="#ffffff" strokeWidth={8 * k} />
      </svg>
    </div>
  );
};

const TinyPedalWeather: React.FC<{ weather: WeatherHudState }> = ({ weather }) => {
  const units = useUnits();
  const w = useTinyPedalWords();
  const surface = SURFACE_WORD[trackSurfaceState(weather.waterMm)];
  const rainPct = Math.round(Math.max(0, Math.min(1, weather.rain)) * 100);
  const lights = headlightState(weather);
  return (
    <section aria-label={w.weather} className="flex flex-col gap-0.5 text-[11px] leading-none font-bold">
      <div className="flex items-stretch gap-0.5">
        <span className="flex h-5.5 flex-1 items-center justify-center bg-(--tpd-bg) px-1.5 text-(--tpd-ink)">
          {formatTemp(weather.trackC, units)}/{formatTemp(weather.airC, units)}
        </span>
        <span
          className="flex h-5.5 items-center justify-center bg-(--tpd-bg) px-1.5"
          style={{ color: rainPct > 0 ? "var(--tpd-laps-behind)" : "var(--tpd-ink-dim)" }}
        >
          {w.rain} {rainPct}%
        </span>
      </div>
      <div className="flex items-stretch gap-0.5">
        <span
          className="flex h-5.5 flex-1 items-center justify-center bg-(--tpd-bg-alt) px-1.5 uppercase"
          style={{ color: weather.waterMm >= 0.03 ? "var(--tpd-laps-behind)" : "var(--tpd-ink-soft)" }}
        >
          {surface}
        </span>
        {weather.timeMoving ? (
          <span className="flex h-5.5 items-center justify-center bg-(--tpd-bg-alt) px-1.5 text-(--tpd-ink-soft)">
            {dayClock(weather.clockH)}
          </span>
        ) : null}
        {lights ? (
          <span
            className="flex h-5.5 items-center justify-center bg-(--tpd-bg-alt) px-1.5 uppercase"
            style={{ color: lights === "flash" ? "var(--tpd-laps-behind)" : lights === "off" ? "var(--tpd-ink-dim)" : "var(--tpd-ink)" }}
          >
            {w.lights} {HEADLIGHT_WORD[lights]}
          </span>
        ) : null}
      </div>
    </section>
  );
};

/* ---------------------------------------------------------------- Proximity Radar (center, radar.py) */

const TinyPedalRadar: React.FC<{ t: CarTelemetry; sizePx: number }> = ({ t, sizePx }) => {
  const w = useTinyPedalWords();
  const { blips, leftCar, rightCar, opacity } = evaluateRadar(t.radar ?? []);
  const gradL = `tpd-rad-l-${useId().replace(/:/g, "")}`;
  const gradR = `tpd-rad-r-${useId().replace(/:/g, "")}`;
  if (opacity <= 0.01) return null;
  const range = RADAR_VIEW_RANGE_M;

  return (
    <div
      className="pointer-events-none absolute top-[53%] left-1/2 -translate-x-1/2 -translate-y-1/2 transition-opacity duration-150 ease-out"
      style={{ width: sizePx, height: sizePx, opacity }}
    >
      <svg
        viewBox={`${-range} ${-range} ${range * 2} ${range * 2}`}
        className="size-full overflow-hidden rounded-full bg-[rgb(34_34_34/0.52)]"
        role="img"
        aria-label={w.radar}
      >
        <defs>
          <linearGradient id={gradL} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor={leftCar?.overlapLevel === 2 ? "var(--tpd-radar-crit)" : "var(--tpd-radar-near)"} stopOpacity={0} />
            <stop offset="100%" stopColor={leftCar?.overlapLevel === 2 ? "var(--tpd-radar-crit)" : "var(--tpd-radar-near)"} stopOpacity={0.78} />
          </linearGradient>
          <linearGradient id={gradR} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor={rightCar?.overlapLevel === 2 ? "var(--tpd-radar-crit)" : "var(--tpd-radar-near)"} stopOpacity={0.78} />
            <stop offset="100%" stopColor={rightCar?.overlapLevel === 2 ? "var(--tpd-radar-crit)" : "var(--tpd-radar-near)"} stopOpacity={0} />
          </linearGradient>
        </defs>

        {/* TinyPedal dashed distance circles + crosshair + 45° angle marks */}
        <circle r={6} fill="none" stroke="var(--tpd-radar-grid)" strokeOpacity={0.45} strokeWidth={0.32} strokeDasharray="1.4 1.4" />
        <circle r={12} fill="none" stroke="var(--tpd-radar-grid)" strokeOpacity={0.35} strokeWidth={0.32} strokeDasharray="1.8 1.8" />
        <circle r={19} fill="none" stroke="var(--tpd-radar-grid)" strokeOpacity={0.28} strokeWidth={0.32} strokeDasharray="2.2 2.2" />
        <line x1={0} y1={-range} x2={0} y2={range} stroke="var(--tpd-radar-grid)" strokeOpacity={0.28} strokeWidth={0.25} />
        <line x1={-range} y1={0} x2={range} y2={0} stroke="var(--tpd-radar-grid)" strokeOpacity={0.28} strokeWidth={0.25} />
        <line x1={-15} y1={-15} x2={15} y2={15} stroke="var(--tpd-radar-grid)" strokeOpacity={0.18} strokeWidth={0.22} />
        <line x1={-15} y1={15} x2={15} y2={-15} stroke="var(--tpd-radar-grid)" strokeOpacity={0.18} strokeWidth={0.22} />

        {/* TinyPedal rectangular gradient overlap bars on left/right */}
        {leftCar ? (
          <rect
            x={Math.max(-range, leftCar.blip.x - 5.2)}
            y={-range}
            width={5.2}
            height={range * 2}
            fill={`url(#${gradL})`}
            opacity={Math.max(0.5, leftCar.opacity)}
          />
        ) : null}
        {rightCar ? (
          <rect
            x={Math.min(range - 5.2, rightCar.blip.x)}
            y={-range}
            width={5.2}
            height={range * 2}
            fill={`url(#${gradR})`}
            opacity={Math.max(0.5, rightCar.opacity)}
          />
        ) : null}

        {/* Rival vehicles */}
        {blips.map(({ blip: b, opacity: carOp, overlapLevel }, i) => (
          <rect
            key={i}
            x={-RADAR_CAR_W / 2}
            y={-RADAR_CAR_L / 2}
            width={RADAR_CAR_W}
            height={RADAR_CAR_L}
            rx={0.45}
            fill={overlapLevel === 2 ? "var(--tpd-radar-crit)" : overlapLevel === 1 ? "var(--tpd-radar-near)" : "#ffffff"}
            fillOpacity={Math.max(0.35, carOp)}
            stroke="#000000"
            strokeOpacity={0.7}
            strokeWidth={0.32}
            transform={`translate(${b.x.toFixed(2)} ${(-b.z).toFixed(2)}) rotate(${((b.yaw * 180) / Math.PI).toFixed(1)})`}
          />
        ))}

        {/* Player vehicle (#FF4422) */}
        <rect
          x={-RADAR_CAR_W / 2}
          y={-RADAR_CAR_L / 2}
          width={RADAR_CAR_W}
          height={RADAR_CAR_L}
          rx={0.45}
          fill="var(--tpd-car-player)"
          stroke="#000000"
          strokeOpacity={0.8}
          strokeWidth={0.36}
        />
      </svg>
    </div>
  );
};

/* ---------------------------------------------------------------- Trailing Telemetry Canvas (trailing.py) */

interface TrailPoint {
  ts: number;
  throttle: number;
  brake: number;
  clutch: number;
  ffb: number;
  lock: number;
  slip: number;
}

const TRAIL_W = 220;
const TRAIL_H = 68;
const TRAIL_WINDOW_MS = 5000;
const TRAIL_CAP = 512;

const TrailingGraph: React.FC<{ t: CarTelemetry }> = ({ t }) => {
  const w = useTinyPedalWords();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ringRef = useRef<{ buf: (TrailPoint | undefined)[]; head: number; count: number }>({
    buf: new Array(TRAIL_CAP),
    head: 0,
    count: 0,
  });
  const hudModeRef = useHudModeRef();
  const p = pedalLayers(t);
  const { wheelLock, wheelSlip } = tinyPedalWheelTelemetry(t);
  const latestRef = useRef<Omit<TrailPoint, "ts">>({
    throttle: p.throttleOut,
    brake: p.brakeOut,
    clutch: p.clutch,
    ffb: p.ffb,
    lock: wheelLock,
    slip: wheelSlip,
  });
  latestRef.current = {
    throttle: p.throttleOut,
    brake: p.brakeOut,
    clutch: p.clutch,
    ffb: p.ffb,
    lock: wheelLock,
    slip: wheelSlip,
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(TRAIL_W * dpr);
    canvas.height = Math.round(TRAIL_H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const pad = 3;
    const innerH = TRAIL_H - pad * 2;
    const yOf = (v: number) => TRAIL_H - pad - Math.max(0, Math.min(1, v)) * innerH;

    let rafId = 0;
    const draw = () => {
      rafId = window.requestAnimationFrame(draw);
      if (hudModeRef.current === "hidden") return;

      const now = performance.now();
      const cutoff = now - TRAIL_WINDOW_MS;
      const ring = ringRef.current;
      const cur = latestRef.current;
      const prev = ring.count > 0 ? ring.buf[(ring.head - 1 + TRAIL_CAP) % TRAIL_CAP] : undefined;
      const changed =
        !prev ||
        prev.throttle !== cur.throttle ||
        prev.brake !== cur.brake ||
        prev.clutch !== cur.clutch ||
        prev.ffb !== cur.ffb ||
        prev.lock !== cur.lock ||
        prev.slip !== cur.slip;
      if (!prev || now - prev.ts >= 32 || (changed && now - prev.ts >= 16)) {
        ring.buf[ring.head] = { ts: now, ...cur };
        ring.head = (ring.head + 1) % TRAIL_CAP;
        ring.count = Math.min(TRAIL_CAP, ring.count + 1);
      }

      // Extract ordered points within window
      const pts: TrailPoint[] = [];
      for (let i = 0; i < ring.count; i++) {
        const idx = (ring.head - ring.count + i + TRAIL_CAP) % TRAIL_CAP;
        const pt = ring.buf[idx];
        if (pt && pt.ts >= cutoff - 250) pts.push(pt);
      }

      ctx.clearRect(0, 0, TRAIL_W, TRAIL_H);

      // TinyPedal 25 / 50 / 75 % dashed reference lines (#666666)
      ctx.save();
      ctx.strokeStyle = "rgba(102, 102, 102, 0.55)";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      for (const level of [0.25, 0.5, 0.75]) {
        const y = Math.round(yOf(level)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(TRAIL_W, y);
        ctx.stroke();
      }
      ctx.restore();

      if (pts.length === 0) return;

      // Anchor the first sample at the left edge so the trace reads cleanly from frame 1
      if (pts[0].ts > cutoff) pts.unshift({ ...pts[0], ts: cutoff });
      // Extend latest sample cleanly to right edge (newest at right, scrolling left)
      const last = pts[pts.length - 1];
      if (now - last.ts > 16) pts.push({ ...last, ts: now });

      const xOf = (ts: number) => ((ts - cutoff) / TRAIL_WINDOW_MS) * TRAIL_W;

      const plot = (getY: (pt: TrailPoint) => number, color: string, lineWidth: number) => {
        ctx.beginPath();
        for (let i = 0; i < pts.length; i++) {
          const x = xOf(pts[i].ts);
          const y = yOf(getY(pts[i]));
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.lineJoin = "round";
        ctx.stroke();
      };

      // Thresholded segments for TinyPedal's wheel lock (#FFFF00) & wheel slip (#FF00FF)
      const plotActive = (
        activeOf: (pt: TrailPoint) => boolean,
        getY: (pt: TrailPoint) => number,
        color: string,
        lineWidth: number,
      ) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.lineCap = "round";
        let open = false;
        for (let i = 0; i < pts.length; i++) {
          const on = activeOf(pts[i]);
          const x = xOf(pts[i].ts);
          const y = yOf(getY(pts[i]));
          if (on) {
            if (!open) {
              ctx.beginPath();
              ctx.moveTo(x, y);
              open = true;
            } else {
              ctx.lineTo(x, y);
            }
          } else if (open) {
            ctx.stroke();
            open = false;
          }
        }
        if (open) ctx.stroke();
      };

      // Draw order matching TinyPedal's trailing.py (back to front)
      plot((pt) => pt.ffb, "#888888", 1.2);
      plot((pt) => pt.clutch, "#00c2f2", 1.4);
      plot((pt) => pt.throttle, "#77ff00", 1.8);
      plot((pt) => pt.brake, "#ff2200", 1.8);
      plotActive((pt) => pt.slip > 0.05, (pt) => pt.throttle, "#ff00ff", 3.0);
      plotActive((pt) => pt.lock > 0.05, (pt) => pt.brake, "#ffff00", 3.0);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(rafId);
  }, [hudModeRef]);

  return (
    <div className="bg-(--tpd-bg-trace)" style={{ width: TRAIL_W, height: TRAIL_H }}>
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={w.trailing}
        style={{ width: TRAIL_W, height: TRAIL_H }}
        className="block"
      />
    </div>
  );
};

/* ---------------------------------------------------------------- Dual-Column Vertical Pedals (pedal.py) */

/**
 * TinyPedal's signature split raw/filtered vertical pedal bar with a 4 px top peak cap
 * that illuminates at 100 % demand (or full bar amber on FFB clip).
 */
const TinyPedalBar: React.FC<{
  raw: number;
  filtered: number;
  color: string;
  clipColor?: string;
  clipped?: boolean;
}> = ({ raw, filtered, color, clipColor, clipped = false }) => {
  const maxed = raw >= 0.995;
  const barColor = clipped && clipColor ? clipColor : color;
  return (
    <div className="flex h-[68px] w-[15px] flex-col gap-[2px] bg-(--tpd-bg)">
      {/* 4 px peak / max indicator cap at top */}
      <span
        className="h-[4px] w-full shrink-0"
        style={{ backgroundColor: clipped && clipColor ? clipColor : maxed ? color : "transparent" }}
      />
      {/* Split raw (5 px left) + filtered (10 px right) columns */}
      <div className="relative flex flex-1 overflow-hidden">
        <span className="relative w-[5px] bg-black/25">
          <span
            className="absolute inset-x-0 bottom-0 h-full origin-bottom"
            style={{ transform: `scaleY(${Math.max(0, Math.min(1, raw))})`, backgroundColor: barColor, opacity: 0.65 }}
          />
        </span>
        <span className="relative flex-1">
          <span
            className="absolute inset-x-0 bottom-0 h-full origin-bottom"
            style={{ transform: `scaleY(${Math.max(0, Math.min(1, filtered))})`, backgroundColor: barColor }}
          />
        </span>
      </div>
    </div>
  );
};

/* ---------------------------------------------------------------- Steering Wheel (steering_wheel.py) */

const TinyPedalWheel: React.FC<{ steering: number }> = ({ steering }) => (
  <div className="flex size-[68px] shrink-0 items-center justify-center rounded-full bg-[rgb(17_17_17/0.72)]">
    <svg viewBox="-28 -28 56 56" className="size-[58px]" aria-hidden>
      <g transform={`rotate(${(Math.max(-1, Math.min(1, steering)) * 270).toFixed(1)})`}>
        <circle r={22} fill="none" stroke="#dddddd" strokeWidth={4.5} />
        <path d="M-20 2 L-7 4 M20 2 L7 4 M0 8 L0 20" stroke="#aaaaaa" strokeWidth={4} strokeLinecap="round" />
        <circle r={7} fill="#222222" stroke="#dddddd" strokeWidth={2.5} />
        {/* TinyPedal #DD2200 top centre band */}
        <rect x={-2.5} y={-25.5} width={5} height={7} fill="var(--tpd-steer-mark)" />
      </g>
    </svg>
  </div>
);

/* ---------------------------------------------------------------- Gear + Speed + RPM + Battery (gear.py) */

const GearCluster: React.FC<{ t: CarTelemetry; revRange: [number, number] }> = ({ t, revRange }) => {
  const units = useUnits();
  const w = useTinyPedalWords();
  const { frac, zone } = tinyPedalGearRpm(t.rpm, revRange);
  const limiterOn = Boolean(t.pit?.limiterOn);
  const hasErs = t.f12026?.hasErs ?? t.liveTuner?.hasErs ?? false;
  const speedStr = String(Math.min(999, Math.max(0, Math.round(Number(formatSpeed(t.speedKmh, units)) || 0)))).padStart(3, "0");

  // TinyPedal gear.py box flash: #222222 normal -> #FF2200 safe -> #00FFFF redline -> #FF00FF over-rev
  const boxBg =
    zone === "overrev"
      ? "var(--tpd-rpm-overrev)"
      : zone === "redline"
        ? "var(--tpd-rpm-redline)"
        : zone === "safe"
          ? "var(--tpd-rpm-safe)"
          : "var(--tpd-bg)";
  const boxInk = zone === "redline" ? "#000000" : "#ffffff";

  const battPct = Math.max(0, Math.min(100, t.ersBatteryPercent));
  const battColor =
    battPct <= 10
      ? "var(--tpd-batt-low)"
      : battPct >= 95
        ? "var(--tpd-batt-high)"
        : t.mgukPowerKw < -5
          ? "var(--tpd-batt-regen)"
          : "var(--tpd-batt-deploy)";

  const rpmFillColor =
    zone === "overrev"
      ? "var(--tpd-rpm-overrev)"
      : zone === "redline"
        ? "var(--tpd-rpm-redline)"
        : zone === "safe"
          ? "var(--tpd-rpm-safe)"
          : "var(--tpd-rpm-bar)";

  return (
    <section aria-label={w.gearCluster} className="flex items-stretch gap-0.5">
      <div className="flex w-[144px] flex-col">
        {/* Main Gear + 03d Speed face */}
        <div
          className="flex h-[52px] items-center justify-between px-2.5"
          style={{ backgroundColor: boxBg, color: boxInk }}
        >
          <span className="text-[40px] leading-none font-bold">{gearLabel(t.gear)}</span>
          <div className="flex flex-col items-end leading-none">
            <span className="text-[24px] font-bold tracking-tight">{speedStr}</span>
            <span className="mt-0.5 text-[9px] font-bold opacity-75">
              {Math.round(t.rpm).toLocaleString("en-US")} · {speedUnit(units)}
            </span>
          </div>
        </div>
        {/* Thin 4 px Battery bar (ERS cars) */}
        {hasErs ? (
          <div className="relative h-[4px] w-full bg-[rgb(34_34_34/0.75)]">
            <span
              className="absolute inset-y-0 left-0 origin-left"
              style={{ width: `${battPct}%`, backgroundColor: battColor }}
            />
          </div>
        ) : null}
        {/* Full-width RPM progress bar */}
        <div className={`relative w-full bg-(--tpd-bg-deep) ${hasErs ? "h-[12px]" : "h-[16px]"}`}>
          <span
            className="absolute inset-y-0 left-0"
            style={{ width: `${(frac * 100).toFixed(1)}%`, backgroundColor: rpmFillColor }}
          />
        </div>
      </div>

      {/* TinyPedal pit speed limiter block (#FF2200 bg, #111111 text) */}
      {limiterOn ? (
        <div className="flex items-center justify-center bg-(--tpd-limiter-bg) px-1.5 text-[11px] leading-none font-bold tracking-wider text-(--tpd-limiter-fg) uppercase [writing-mode:vertical-rl]">
          {w.limiter}
        </div>
      ) : null}
    </section>
  );
};

/* ---------------------------------------------------------------- Onboard Settings Strip (onboard_setting.py + drs.py) */

const CaptionedCell: React.FC<{
  caption: string;
  value: React.ReactNode;
  bg?: string;
  fg?: string;
}> = ({ caption, value, bg = "var(--tpd-bg)", fg = "var(--tpd-ink)" }) => (
  <div className="flex min-w-[44px] flex-col text-center leading-none font-bold">
    <span className="bg-(--tpd-caption-bg) px-1.5 py-[2px] text-[9px] text-(--tpd-caption-fg) uppercase">
      {caption}
    </span>
    <span className="flex h-5 items-center justify-center px-1.5 text-[11px]" style={{ backgroundColor: bg, color: fg }}>
      {value}
    </span>
  </div>
);

const OnboardStrip: React.FC<{ t: CarTelemetry }> = ({ t }) => {
  const w = useTinyPedalWords();
  const tuner = t.liveTuner;
  const aids = aidsActive(t);
  const hasErs = t.f12026?.hasErs ?? tuner?.hasErs ?? false;
  const aero = aeroReadout(t);
  const hasAero = carHasDrs(t);

  if (!tuner && !hasErs && !hasAero) return null;

  return (
    <section aria-label={w.onboard} className="flex flex-wrap items-stretch justify-center gap-0.5">
      {tuner ? (
        <>
          <CaptionedCell
            caption="TC"
            value={tuner.tcLevel > 0 ? tuner.tcLevel : w.aidOff}
            bg={aids.tc ? "var(--tpd-tc-active)" : "var(--tpd-bg)"}
            fg={aids.tc ? "#000000" : "var(--tpd-ink)"}
          />
          <CaptionedCell
            caption="ABS"
            value={tuner.absLevel > 0 ? tuner.absLevel : w.aidOff}
            bg={aids.abs ? "var(--tpd-abs-active)" : "var(--tpd-bg)"}
            fg={aids.abs ? "#000000" : "var(--tpd-ink)"}
          />
          <CaptionedCell
            caption="BB"
            value={`${tuner.brakeBiasPct.toFixed(1)}%`}
          />
          {tuner.brakeMigrationPct > 0.05 ? (
            <CaptionedCell caption="BM" value={`${tuner.brakeMigrationPct.toFixed(1)}F`} />
          ) : null}
          <CaptionedCell caption="MAP" value={tuner.engineMap} />
        </>
      ) : null}
      {hasErs ? (
        <CaptionedCell
          caption="ERS"
          value={`${Math.round(t.ersBatteryPercent)}%`}
          bg={t.ersBatteryPercent <= 10 ? "var(--tpd-batt-low)" : "var(--tpd-ers-bg)"}
          fg="#ffffff"
        />
      ) : null}
      {hasAero ? (
        <CaptionedCell
          caption="AERO"
          value={aero.label}
          bg={aero.open ? "var(--tpd-drs-open)" : aero.armed ? "var(--tpd-drs-armed)" : "var(--tpd-bg)"}
          fg={aero.open || aero.armed ? "#000000" : "var(--tpd-ink-dim)"}
        />
      ) : null}
    </section>
  );
};

/* ---------------------------------------------------------------- Fuel Calculator Matrix (fuel.py, bottom-left) */

const FuelWidget: React.FC<{ t: CarTelemetry }> = ({ t }) => {
  const w = useTinyPedalWords();
  const perLap = useFuelPerLap();
  const startFuel = useStartFuel();
  if (!(t.fuelKg > 0)) return null;

  const f = tinyPedalFuelSummary(t, perLap, startFuel);
  const fmt = (v: number | null, dec = 1) => (v === null ? "-.-" : v.toFixed(dec));
  const fmtSigned = (v: number | null) =>
    v === null ? "-.-" : `${v >= 0 ? "+" : ""}${v.toFixed(1)}`;
  const showRefuel = f.refuelKg !== null;

  return (
    <section aria-label={w.fuel} className="flex w-[198px] flex-col leading-none font-bold">
      {/* Upper caption row (#777777) */}
      <div className="grid grid-cols-3 bg-(--tpd-caption-bg) text-center text-[9px] text-(--tpd-caption-fg) lowercase">
        <span className="py-[2px]">{w.fuelCap}</span>
        <span className="py-[2px]">{w.usedCap}</span>
        <span className="py-[2px]">{showRefuel ? w.refuelCap : w.endCap}</span>
      </div>
      {/* Upper values: green remaining (red low), inverted WHITE used/lap, muted refuel/end */}
      <div className="grid grid-cols-3 text-center text-[12px]">
        <span
          className="flex h-5.5 items-center justify-center"
          style={{ backgroundColor: f.lowFuel ? "var(--tpd-fuel-low)" : "var(--tpd-fuel-ok)", color: "#ffffff" }}
        >
          {f.remainingKg.toFixed(1)}
        </span>
        <span className="flex h-5.5 items-center justify-center bg-(--tpd-fuel-used-bg) text-(--tpd-ink-on-soft)">
          {fmt(f.perLapKg, 2)}
        </span>
        <span
          className="flex h-5.5 items-center justify-center"
          style={{
            backgroundColor:
              showRefuel && (f.refuelKg ?? 0) > 0.1
                ? "var(--tpd-fuel-low)"
                : showRefuel
                  ? "var(--tpd-fuel-ok)"
                  : "var(--tpd-bg-muted)",
            color: "#ffffff",
          }}
        >
          {showRefuel ? fmt(f.refuelKg, 1) : fmtSigned(f.endMarginKg)}
        </span>
      </div>
      {/* Fuel level bar (6 px white fill on #222222 with #FF4400 starting mark) */}
      <div className="relative h-[6px] w-full bg-(--tpd-bg)">
        <span className="absolute inset-y-0 left-0 bg-white" style={{ width: `${(f.levelFrac * 100).toFixed(1)}%` }} />
        <span
          className="absolute inset-y-0 w-[2px] bg-(--tpd-fuel-start-mark)"
          style={{ left: `calc(${(f.startFrac * 100).toFixed(1)}% - 2px)` }}
        />
      </div>
      {/* Lower values: laps | mins | end */}
      <div className="grid grid-cols-3 text-center text-[12px]">
        <span className="flex h-5.5 items-center justify-center bg-(--tpd-bg-dark) text-(--tpd-ink-soft)">
          {fmt(f.lapsLeft, 1)}
        </span>
        <span className="flex h-5.5 items-center justify-center bg-(--tpd-bg-dark) text-(--tpd-ink-soft)">
          {fmt(f.minutesLeft, 1)}
        </span>
        <span className="flex h-5.5 items-center justify-center bg-(--tpd-bg-muted) text-(--tpd-ink-soft)">
          {fmtSigned(f.endMarginKg)}
        </span>
      </div>
      {/* Lower caption row (#777777) */}
      <div className="grid grid-cols-3 bg-(--tpd-caption-bg) text-center text-[9px] text-(--tpd-caption-fg) lowercase">
        <span className="py-[2px]">{w.lapsCap}</span>
        <span className="py-[2px]">{w.minsCap}</span>
        <span className="py-[2px]">{w.endCap}</span>
      </div>
    </section>
  );
};

/* ---------------------------------------------------------------- Tyre I/M/O + Wear + Brakes (bottom-left) */

const TyreBrakeBlock: React.FC<{
  t: CarTelemetry;
  compound?: TireCompound;
  showTemp: boolean;
  showWear: boolean;
  showBrake: boolean;
}> = ({ t, compound, showTemp, showWear, showBrake }) => {
  const units = useUnits();
  const w = useTinyPedalWords();
  const corners = [0, 1, 2, 3].map((i) => cornerData(t, i));
  const comp = tinyPedalCompoundTag(compound);
  const win = t.tireOptimalTempC;
  if (!showTemp && !showWear && !showBrake) return null;

  const fmtDeg = (c: number) => String(Math.round(temperatureIn(c, units.temperature)));

  const renderTyreRow = (leftIdx: number, rightIdx: number) => {
    const L = corners[leftIdx];
    const R = corners[rightIdx];
    return (
      <div className="grid grid-cols-2 gap-1">
        {/* Left tyre: O M I | compound (compound sits on inboard edge, matching tyre_temperature.py) */}
        <div className="flex items-stretch gap-px">
          {L.bands.map((temp, k) => {
            const st = tinyPedalTyreColor(temp, win);
            return (
              <span
                key={k}
                className="flex h-5 flex-1 items-center justify-center text-[10px]"
                style={{ backgroundColor: st.bg, color: st.fg }}
              >
                {fmtDeg(temp)}
              </span>
            );
          })}
          <span
            className="flex h-5 w-4 items-center justify-center bg-(--tpd-bg) text-[10px]"
            style={{ color: comp.color }}
          >
            {comp.symbol}
          </span>
        </div>
        {/* Right tyre: compound | I M O */}
        <div className="flex items-stretch gap-px">
          <span
            className="flex h-5 w-4 items-center justify-center bg-(--tpd-bg) text-[10px]"
            style={{ color: comp.color }}
          >
            {comp.symbol}
          </span>
          {R.bands.map((temp, k) => {
            const st = tinyPedalTyreColor(temp, win);
            return (
              <span
                key={k}
                className="flex h-5 flex-1 items-center justify-center text-[10px]"
                style={{ backgroundColor: st.bg, color: st.fg }}
              >
                {fmtDeg(temp)}
              </span>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <section aria-label={w.tyres} className="flex w-[198px] flex-col gap-0.5 leading-none font-bold">
      {/* 2x2 I/M/O thermal matrix */}
      {showTemp ? (
        <div className="flex flex-col gap-px">
          {renderTyreRow(0, 1)}
          {renderTyreRow(2, 3)}
        </div>
      ) : null}

      {/* Tyre wear remaining % (FL FR RL RR) */}
      {showWear ? (
        <div className="flex flex-col">
          <span className="bg-(--tpd-caption-bg) px-1.5 py-[2px] text-center text-[9px] text-(--tpd-caption-fg) lowercase">
            {w.tyreWearCap}
          </span>
          <div className="grid grid-cols-4 gap-px text-center text-[11px]">
            {corners.map((c, i) => (
              <span
                key={i}
                className="flex h-5 items-center justify-center bg-(--tpd-bg)"
                style={{ color: c.life <= 30 ? "var(--tpd-wear-low)" : "var(--tpd-wear-ok)" }}
              >
                {Math.round(c.life)}%
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {/* Brake disc temperatures (FL FR RL RR) */}
      {showBrake ? (
        <div className="flex flex-col">
          <span className="bg-(--tpd-caption-bg) px-1.5 py-[2px] text-center text-[9px] text-(--tpd-caption-fg) lowercase">
            {w.brakeCap}
          </span>
          <div className="grid grid-cols-4 gap-px text-center text-[10px]">
            {corners.map((c, i) => {
              const st = tinyPedalBrakeColor(c.brake);
              return (
                <span
                  key={i}
                  className="flex h-4.5 items-center justify-center"
                  style={{ backgroundColor: st.bg, color: st.fg }}
                >
                  {fmtDeg(c.brake)}
                </span>
              );
            })}
          </div>
        </div>
      ) : null}
    </section>
  );
};

/* ---------------------------------------------------------------- The Layout */

/**
 * TinyPedal: modular flat-bar monospace telemetry layout.
 * - Top-left: session strip + relative (race) or S/B/L/C/E timing + sectors (practice)
 * - Top-centre: deltabest bar + numeric delta + estimated lap
 * - Top-right: crisp dark-outlined track map + weather bar
 * - Centre: concentric dashed proximity radar with gradient side-overlap warning bands
 * - Bottom-left: 2-row colour-coded fuel calculator + 4-corner I/M/O tyre temps, wear & brakes
 * - Bottom-centre: gear/speed/battery/RPM bar + live trailing graph + dual-column pedals + wheel + onboard strip
 * - Bottom-right: MFD (and optional engineering channels)
 */
export const TinyPedalHud: React.FC<HudDesignProps> = ({
  t,
  deltaS,
  map,
  compound,
  revRange,
  scale,
  mfd,
  channels,
  touch,
  topInset,
  lapInvalid,
  towerGaps = "interval",
  mapMode,
  leftExtra,
  rightExtra,
  weather,
  showDeltaBar,
  showRadar,
  hudSettings,
}) => {
  const cfg = hudSettings?.tinyPedal ?? DEFAULT_TINYPEDAL_HUD;
  const s = cfg.show;
  const p = pedalLayers(t);
  const w = useTinyPedalWords();
  const short = useShortScreen();
  const perLap = useFuelPerLap();
  const startFuel = useStartFuel();
  const fuelSummary = tinyPedalFuelSummary(t, perLap, startFuel);
  const damage = t.race?.damage ?? t.practiceDamage;

  const hasBottomLeftMain =
    (s.fuel && t.fuelKg > 0) ||
    (s.pitEstimate && Boolean(t.pit)) ||
    s.tyreTemp ||
    s.tyreWear ||
    s.brakeTemp ||
    s.tyrePressure ||
    s.brakePressure ||
    s.wheelTelemetry ||
    s.suspension;

  const hasBottomCentre =
    s.rpmLed || s.gear || s.trailing || s.pedal || s.steeringWheel || s.steeringMeter || s.onboard || s.electricMotor;

  return (
    <div className={`pointer-events-none absolute inset-0 select-none ${palette.palette}`}>
      {/* Top-left: Session bar + Relative / Standings (race) or Timing + Sectors (practice) */}
      <div
        className="absolute flex flex-col items-start gap-1"
        style={{
          top: touch ? TOUCH_TOP : EDGE,
          left: EDGE,
          ...anchor(scale, "top left"),
        }}
      >
        {s.session ? <SessionBar t={t} /> : null}
        {t.race ? (
          <>
            {cfg.list === "standings" || cfg.list === "both" ? (
              <StandingsTable
                t={t}
                lengthM={map.lengthM}
                gaps={towerGaps}
                maxRows={cfg.list === "both" ? (short ? 4 : 5) : short ? 6 : 9}
              />
            ) : null}
            {cfg.list === "relative" || cfg.list === "both" ? (
              <RelativeTable t={t} lengthM={map.lengthM} />
            ) : null}
          </>
        ) : s.timing ? (
          <PracticeTiming t={t} deltaS={deltaS} lapInvalid={lapInvalid} />
        ) : null}
        {leftExtra ? <div className="mt-1 w-[244px]">{leftExtra}</div> : null}
      </div>

      {/* Top-centre: Deltabest bar + Flag bar */}
      {(showDeltaBar && s.deltabest) || s.flag ? (
        <div
          className="absolute left-1/2 hidden -translate-x-1/2 flex-col items-center gap-1 md:flex"
          style={{ top: topInset ?? EDGE, ...anchor(scale, "top center") }}
        >
          {showDeltaBar && s.deltabest ? <TinyPedalDeltaBar t={t} deltaS={deltaS} lapInvalid={lapInvalid} /> : null}
          {s.flag ? <FlagBar t={t} lowFuel={fuelSummary.lowFuel} /> : null}
        </div>
      ) : null}

      {/* Top-right: Track map + Corner navigation + Weather strip + Car damage */}
      <div
        className="absolute hidden w-[196px] flex-col items-end gap-1 md:flex"
        style={{ top: EDGE, right: EDGE, ...anchor(scale, "top right") }}
      >
        {s.trackMap ? (
          <div className="w-full">
            <TinyPedalMap map={map} t={t} local={mapMode === "local"} />
          </div>
        ) : null}
        {s.navigation ? (
          <div className="w-full">
            <NavigationStrip t={t} />
          </div>
        ) : null}
        {s.weather && weather ? (
          <div className="w-full">
            <TinyPedalWeather weather={weather} />
          </div>
        ) : null}
        {s.damage && damage ? <DamageWidgetTP damage={damage} /> : null}
        {rightExtra ? <div className="w-full">{rightExtra}</div> : null}
      </div>

      {/* Centre: TinyPedal proximity radar */}
      {showRadar && s.radar ? <TinyPedalRadar t={t} sizePx={TINYPEDAL_RADAR_PX[cfg.radarSize]} /> : null}

      {/* Bottom-left: Fuel, Pit estimate, Tyre thermal/wear/pressure/brake, Wheel load/slip, Suspension & Friction circle */}
      {!touch && (hasBottomLeftMain || s.frictionCircle) ? (
        <div
          className="absolute hidden items-end gap-1.5 lg:flex"
          style={{ bottom: EDGE, left: EDGE, ...anchor(scale, "bottom left") }}
        >
          {hasBottomLeftMain ? (
            <div className="flex flex-col items-start gap-1">
              {s.fuel ? <FuelWidget t={t} /> : null}
              {s.pitEstimate ? <PitEstimateBar t={t} /> : null}
              <TyreBrakeBlock
                t={t}
                compound={compound}
                showTemp={s.tyreTemp}
                showWear={s.tyreWear}
                showBrake={s.brakeTemp}
              />
              {s.tyrePressure ? <TyrePressureBlock t={t} /> : null}
              {s.brakePressure ? <BrakePressureBlock t={t} /> : null}
              {s.wheelTelemetry ? <WheelTelemetryBlock t={t} /> : null}
              {s.suspension ? <SuspensionBlock t={t} /> : null}
            </div>
          ) : null}
          {s.frictionCircle ? <FrictionCircleWidget t={t} /> : null}
        </div>
      ) : null}

      {/* Bottom-right: Engineering channels + MFD */}
      {mfd || channels ? (
        <div
          className="absolute hidden flex-col items-end gap-1.5 lg:flex"
          style={{ bottom: EDGE, right: EDGE, ...anchor(scale, "bottom right") }}
        >
          {channels}
          {mfd}
        </div>
      ) : null}

      {/* Bottom-centre: RPM LEDs + Gear + Trailing + Dual-column Pedals + Wheel + Steering meter + Onboard + Motor */}
      {hasBottomCentre ? (
        <div
          data-hud-avoid
          className="absolute left-1/2 flex -translate-x-1/2 flex-col items-center gap-1"
          style={{ bottom: touch ? 170 : EDGE, ...anchor(scale, "bottom center") }}
        >
          {s.rpmLed ? <RpmLedBar t={t} revRange={revRange} /> : null}
          {s.gear || s.trailing || s.pedal || s.steeringWheel ? (
            <div className="flex items-end gap-[3px]">
              {s.gear ? <GearCluster t={t} revRange={revRange} /> : null}
              {s.trailing && !touch ? (
                <div className="hidden sm:block">
                  <TrailingGraph t={t} />
                </div>
              ) : null}
              {s.pedal ? (
                <section aria-label={w.pedals} className="flex items-end gap-[2px]">
                  <TinyPedalBar
                    raw={p.ffb}
                    filtered={p.ffb}
                    color="var(--tpd-ffb)"
                    clipColor="var(--tpd-ffb-clip)"
                    clipped={p.ffbClip}
                  />
                  <TinyPedalBar raw={p.clutch} filtered={p.clutch} color="var(--tpd-clutch)" />
                  <TinyPedalBar raw={p.brake} filtered={p.brakeOut} color="var(--tpd-brake)" />
                  <TinyPedalBar raw={p.throttle} filtered={p.throttleOut} color="var(--tpd-throttle)" />
                </section>
              ) : null}
              {s.steeringWheel && !touch ? (
                <div className="hidden md:block">
                  <TinyPedalWheel steering={t.steering} />
                </div>
              ) : null}
            </div>
          ) : null}
          {s.steeringMeter ? <SteeringMeterBar t={t} /> : null}
          {s.onboard ? <OnboardStrip t={t} /> : null}
          {s.electricMotor ? <ElectricMotorBar t={t} /> : null}
        </div>
      ) : null}
    </div>
  );
};
