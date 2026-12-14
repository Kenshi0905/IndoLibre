"use client";

/*
 * Additional modular widgets for the TinyPedal HUD layout (TinyPedalHud.tsx):
 * Standings, RPM LED bar, Flag bar, Steering Angle Meter, Electric Motor / Battery detail,
 * Friction Circle & G-Force, Tyre Pressure, Brake Pressure, Wheel Load & Slip,
 * Suspension / Ride Height / Rake, Car Damage diagram, Pit Stop Estimate, and Corner Navigation.
 *
 * Derived from TinyPedal (https://github.com/TinyPedal/TinyPedal, GPL-3.0-or-later),
 * Copyright (C) 2022-2026 TinyPedal developers. See THIRD_PARTY_NOTICES.md.
 */

import React, { useEffect, useMemo, useRef } from "react";
import { useTranslations } from "use-intl/react";
import type { CarTelemetry, PlayerDamageStatus } from "@/types/f1";
import { useUnits } from "@/lib/settings/ui-prefs";
import {
  formatGap,
  formatLapTime,
  formatPressureDeltaPsi,
  formatPressurePsi,
  HUD_BEST,
  pressureUnit,
} from "../hud-format";
import { pedalLayers } from "../PedalBars";
import { usePitGap } from "../pit-clock";
import { cornerData } from "../TyreBrakeWidget";
import { driverLabel, leaderboardWindow, sessionBestLapMs } from "../third-party-data";
import { revLights } from "./third-party-parts";
import {
  tinyPedalActiveFlags,
  tinyPedalCompoundTag,
  tinyPedalDamageColor,
  tinyPedalGearRpm,
  tinyPedalPressureColor,
  tinyPedalRakeMm,
  tinyPedalWheelLoadShare,
  type TinyPedalFlagKind,
} from "./tinypedal-data";

function useExtraWords() {
  const tx = useTranslations("hudStyles.tinyPedal");
  return useMemo(
    () => ({
      standings: tx("standings"),
      out: tx("out"),
      finished: tx("finished"),
      rpmLeds: tx("rpmLeds"),
      flags: tx("flags"),
      flagWords: {
        speeding: tx("flagSpeeding"),
        limiter: tx("limiter"),
        doubleYellow: tx("flagDoubleYellow"),
        yellow: tx("flagYellow"),
        vsc: tx("flagVsc"),
        blue: tx("flagBlue"),
        pitBox: tx("flagPitBox"),
        pitLane: tx("flagPitLane"),
        lowFuel: tx("flagLowFuel"),
        finished: tx("flagFinished"),
      } satisfies Record<TinyPedalFlagKind, string>,
      steeringMeter: tx("steeringMeter"),
      electricMotor: tx("electricMotor"),
      frictionCircle: tx("frictionCircle"),
      pressureCap: tx("pressureCap"),
      brakePressCap: tx("brakePressCap"),
      wheelLoadCap: tx("wheelLoadCap"),
      suspensionCap: tx("suspensionCap"),
      rakeCap: tx("rakeCap"),
      damage: tx("damage"),
      damageCap: tx("damageCap"),
      pitEstimate: tx("pitEstimate"),
      pitBoxCap: tx("pitBoxCap"),
      pitStopCap: tx("pitStopCap"),
      pitNextCap: tx("pitNextCap"),
      pitCall: tx("pitCall"),
      pitReady: tx("pitReady"),
      straight: tx("straight"),
      navigation: tx("navigation"),
    }),
    [tx],
  );
}

/* ---------------------------------------------------------------- Standings table (standings.py) */

export const StandingsTable: React.FC<{
  t: CarTelemetry;
  lengthM: number;
  gaps: "interval" | "leader";
  maxRows: number;
}> = ({ t, lengthM, gaps, maxRows }) => {
  const w = useExtraWords();
  const pitGap = usePitGap();
  const race = t.race;
  if (!race) return null;

  const sessionBest = sessionBestLapMs(t);
  const me = race.standings.find((e) => e.isPlayer);
  const rows = leaderboardWindow(race.standings, maxRows);

  return (
    <section aria-label={w.standings} className="flex flex-col gap-px text-[12px] leading-none font-bold">
      {rows.map((e) => {
        const pos = race.standings.indexOf(e) + 1;
        const isMe = e.isPlayer;
        const pit = pitGap(e);
        const lapsUp =
          !isMe && me && e.raceDistM !== undefined && me.raceDistM !== undefined && lengthM > 0
            ? Math.round((e.raceDistM - me.raceDistM) / lengthM)
            : 0;
        const ink = isMe
          ? "var(--tpd-player-ink)"
          : lapsUp >= 1
            ? "var(--tpd-laps-ahead)"
            : lapsUp <= -1
              ? "var(--tpd-laps-behind)"
              : "var(--tpd-ink)";
        const gapVal = gaps === "leader" ? (pos === 1 ? null : e.gapToLeaderS) : (e.intervalS ?? null);
        const fastestBest = e.bestLapMs && sessionBest !== null && e.bestLapMs <= sessionBest;
        const statusBadge = e.retired
          ? { text: w.out, bg: "var(--tpd-bg-muted)", fg: "#ffffff" }
          : e.finished
            ? { text: w.finished, bg: "#ffffff", fg: "#000000" }
            : pit
              ? { text: pit, bg: "var(--tpd-pit-bg)", fg: "#000000" }
              : null;

        return (
          <div
            key={`st-${e.driverCode}-${pos}`}
            className="grid h-5.5 grid-cols-[24px_3px_68px_56px_auto] lg:grid-cols-[24px_3px_76px_56px_74px_auto] items-stretch gap-x-px"
          >
            <span
              className="flex items-center justify-center"
              style={{
                backgroundColor: isMe ? "var(--tpd-player-pos)" : "var(--tpd-bg-dark)",
                color: isMe ? "var(--tpd-player-ink)" : "var(--tpd-ink)",
              }}
            >
              {pos}
            </span>
            <span style={{ backgroundColor: e.teamColorHex }} />
            <span
              className="flex items-center truncate px-1.5"
              style={{
                backgroundColor: isMe ? "var(--tpd-player-bg)" : "var(--tpd-bg)",
                color: ink,
              }}
            >
              {driverLabel(e)}
            </span>
            <span
              className="flex items-center justify-end px-1.5"
              style={{
                backgroundColor: isMe ? "var(--tpd-player-bg)" : "var(--tpd-bg)",
                color: isMe ? "var(--tpd-player-ink)" : "var(--tpd-ink-soft)",
              }}
            >
              {pos === 1 ? "LDR" : gapVal === null ? "---" : formatGap(gapVal)}
            </span>
            <span
              className="hidden items-center justify-end px-1.5 lg:flex"
              style={{
                backgroundColor: isMe ? "var(--tpd-player-alt)" : "var(--tpd-bg-alt)",
                color: fastestBest ? (isMe ? "#880088" : HUD_BEST) : isMe ? "var(--tpd-player-ink)" : "var(--tpd-ink-dim)",
              }}
            >
              {formatLapTime(e.bestLapMs)}
            </span>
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

/* ---------------------------------------------------------------- RPM LED Bar (rpm_led.py) */

const RPM_LEDS = 10;

export const RpmLedBar: React.FC<{ t: CarTelemetry; revRange: [number, number] }> = ({ t, revRange }) => {
  const w = useExtraWords();
  const rev = revLights(t.rpm, revRange, RPM_LEDS);
  const { zone } = tinyPedalGearRpm(t.rpm, revRange);
  const limiterOn = Boolean(t.pit?.limiterOn);

  const ledColor = (i: number) => {
    if (limiterOn) return "#00ff00";
    if (zone === "overrev") return "#ff00ff";
    if (rev.atShift || zone === "redline") return "#00ffff";
    if (i < 4) return "#00ff00";
    if (i < 7) return "#ffff00";
    return "#ff0000";
  };

  return (
    <div
      role="img"
      aria-label={w.rpmLeds}
      className="flex items-center gap-[3px] bg-[rgb(17_17_17/0.72)] px-1.5 py-1"
    >
      {Array.from({ length: RPM_LEDS }, (_, i) => {
        const on = limiterOn || rev.on(i);
        const col = ledColor(i);
        return (
          <span
            key={i}
            className="h-[10px] w-[20px] rounded-[2px] border border-[#888888]/55"
            style={
              on
                ? { backgroundColor: col, boxShadow: `0 0 6px ${col}` }
                : { backgroundColor: "#111111" }
            }
          />
        );
      })}
    </div>
  );
};

/* ---------------------------------------------------------------- Flag Bar (flag.py) */

export const FlagBar: React.FC<{ t: CarTelemetry; lowFuel: boolean }> = ({ t, lowFuel }) => {
  const w = useExtraWords();
  const flags = tinyPedalActiveFlags(t, lowFuel);
  if (!flags.length) return null;

  return (
    <div role="status" aria-label={w.flags} className="flex flex-wrap items-center justify-center gap-0.5 text-[12px] leading-none font-bold">
      {flags.slice(0, 3).map((f) => (
        <span
          key={f.kind}
          className="flex h-6 items-center px-2.5 uppercase"
          style={{ backgroundColor: f.bg, color: f.fg }}
        >
          {w.flagWords[f.kind]}
          {f.kind === "limiter" ? ` ${Math.round(t.speedKmh)}` : null}
          {f.kind === "pitBox" && t.pit && t.pit.serviceLeftS > 0 ? ` ${t.pit.serviceLeftS.toFixed(1)}s` : null}
        </span>
      ))}
    </div>
  );
};

/* ---------------------------------------------------------------- Steering Angle & Meter (steering_meter.py) */

export const SteeringMeterBar: React.FC<{ t: CarTelemetry }> = ({ t }) => {
  const w = useExtraWords();
  const steer = Math.max(-1, Math.min(1, t.steering));
  const deg = steer * (t.steerLockDeg ?? 18);
  const absPct = Math.abs(steer) * 50;
  const leftPct = steer < 0 ? 50 - absPct : 50;

  return (
    <section aria-label={w.steeringMeter} className="flex items-stretch gap-0.5 text-[11px] leading-none font-bold">
      <div className="relative h-4 w-[180px] bg-(--tpd-bg)">
        <span
          className="absolute inset-y-0 bg-white"
          style={{ left: `${leftPct.toFixed(1)}%`, width: `${absPct.toFixed(1)}%` }}
        />
        <span className="absolute inset-y-0 left-1/2 w-[1.5px] -translate-x-1/2 bg-(--tpd-steer-mark)" />
        <span className="absolute inset-y-0 left-1/4 w-px bg-white/20" />
        <span className="absolute inset-y-0 left-3/4 w-px bg-white/20" />
      </div>
      <span className="flex h-4 min-w-[54px] items-center justify-end bg-(--tpd-bg) px-1.5 text-(--tpd-ink)">
        {deg >= 0 ? "+" : ""}
        {deg.toFixed(1)}°
      </span>
    </section>
  );
};

/* ---------------------------------------------------------------- Electric Motor & Battery (electric_motor.py) */

export const ElectricMotorBar: React.FC<{ t: CarTelemetry }> = ({ t }) => {
  const w = useExtraWords();
  const hasErs = t.f12026?.hasErs ?? t.liveTuner?.hasErs ?? false;
  if (!hasErs) return null;

  const pct = Math.max(0, Math.min(100, t.ersBatteryPercent));
  const mguKw = Math.round(t.mgukPowerKw);
  const totKw = Math.round(t.totalPowerKw);
  const mguColor = mguKw < -2 ? "var(--tpd-batt-regen)" : mguKw > 2 ? "var(--tpd-batt-deploy)" : "var(--tpd-ink-dim)";
  const mode = t.overtakeInUse ? "OVT" : t.ersBoostActive || t.manualOverrideActive ? "BST" : (t.liveTuner?.ersMode ?? "BAL");

  return (
    <section aria-label={w.electricMotor} className="flex items-stretch gap-0.5 text-[11px] leading-none font-bold">
      <span
        className="flex h-5 items-center px-2 text-white"
        style={{ backgroundColor: pct <= 10 ? "var(--tpd-batt-low)" : "var(--tpd-ers-bg)" }}
      >
        {pct.toFixed(0)}%
      </span>
      <span className="flex h-5 min-w-[66px] items-center justify-end bg-(--tpd-bg) px-1.5" style={{ color: mguColor }}>
        {mguKw > 0 ? "+" : ""}
        {mguKw} kW
      </span>
      <span className="flex h-5 min-w-[62px] items-center justify-end bg-(--tpd-bg-alt) px-1.5 text-(--tpd-ink-soft)">
        {totKw} kW
      </span>
      <span
        className="flex h-5 items-center px-1.5 uppercase"
        style={{
          backgroundColor: t.overtakeInUse || t.ersBoostActive ? "var(--tpd-drs-armed)" : "var(--tpd-bg-dark)",
          color: t.overtakeInUse || t.ersBoostActive ? "#000000" : "var(--tpd-ink)",
        }}
      >
        {mode}
      </span>
    </section>
  );
};

/* ---------------------------------------------------------------- Friction Circle & G-Force (friction_circle.py + force.py) */

const MAX_G = 3.5;

export const FrictionCircleWidget: React.FC<{ t: CarTelemetry }> = ({ t }) => {
  const w = useExtraWords();
  const peakRef = useRef({ runId: t.runId ?? 0, maxG: 0 });
  const lat = Number.isFinite(t.lateralG) ? t.lateralG : 0;
  const lng = Number.isFinite(t.longitudinalG) ? t.longitudinalG : 0;
  const mag = Math.hypot(lat, lng);

  useEffect(() => {
    const runId = t.runId ?? 0;
    if (peakRef.current.runId !== runId) {
      peakRef.current = { runId, maxG: mag };
    } else if (mag > peakRef.current.maxG) {
      peakRef.current.maxG = mag;
    }
  }, [t.runId, mag]);

  const peakG = Math.max(mag, peakRef.current.runId === (t.runId ?? 0) ? peakRef.current.maxG : 0);
  const clampR = (g: number) => Math.max(-1, Math.min(1, g / MAX_G));
  const dotX = clampR(lat) * 40;
  // Positive longitudinal G (acceleration) plots downward on classic G-G circle; braking upward
  const dotY = clampR(lng) * 40;
  const peakR = Math.min(42, (peakG / MAX_G) * 40);

  return (
    <section aria-label={w.frictionCircle} className="flex w-[98px] flex-col items-center gap-0.5 leading-none font-bold">
      <div className="flex size-[96px] items-center justify-center rounded-full bg-(--tpd-bg)">
        <svg viewBox="-46 -46 92 92" className="size-[92px]" aria-hidden>
          {/* 1G / 2G / 3G reference rings */}
          {[1, 2, 3].map((g) => (
            <circle
              key={g}
              r={(g / MAX_G) * 40}
              fill="none"
              stroke="#666666"
              strokeOpacity={0.55}
              strokeWidth={0.75}
              strokeDasharray={g === 2 ? "2 2" : undefined}
            />
          ))}
          <line x1={-42} y1={0} x2={42} y2={0} stroke="#666666" strokeOpacity={0.5} strokeWidth={0.75} />
          <line x1={0} y1={-42} x2={0} y2={42} stroke="#666666" strokeOpacity={0.5} strokeWidth={0.75} />
          {/* Peak G ring */}
          {peakR > 2 ? (
            <circle r={peakR} fill="none" stroke="#ffaa00" strokeOpacity={0.45} strokeWidth={1} />
          ) : null}
          {/* Live vector line & dot */}
          <line x1={0} y1={0} x2={dotX} y2={dotY} stroke="#ffffff" strokeOpacity={0.55} strokeWidth={1.2} />
          <circle cx={dotX} cy={dotY} r={4.2} fill="var(--tpd-car-player)" stroke="#ffffff" strokeWidth={1.1} />
        </svg>
      </div>
      <div className="grid w-full grid-cols-2 gap-px text-center text-[10px]">
        <span className="bg-(--tpd-caption-bg) py-[2px] text-[8px] text-(--tpd-caption-fg)">LAT</span>
        <span className="bg-(--tpd-caption-bg) py-[2px] text-[8px] text-(--tpd-caption-fg)">LNG</span>
        <span className="bg-(--tpd-bg) py-1 text-(--tpd-ink)">{Math.abs(lat).toFixed(1)}G</span>
        <span className="bg-(--tpd-bg) py-1 text-(--tpd-ink)">{lng >= 0 ? "+" : ""}{lng.toFixed(1)}G</span>
      </div>
    </section>
  );
};

/* ---------------------------------------------------------------- Tyre Pressure (tyre_pressure.py) */

export const TyrePressureBlock: React.FC<{ t: CarTelemetry }> = ({ t }) => {
  const units = useUnits();
  const w = useExtraWords();
  const corners = [0, 1, 2, 3].map((i) => cornerData(t, i));
  if (corners.every((c) => c.psi === null)) return null;

  return (
    <div className="flex w-[198px] flex-col leading-none font-bold">
      <span className="bg-(--tpd-caption-bg) px-1.5 py-[2px] text-center text-[9px] text-(--tpd-caption-fg) lowercase">
        {w.pressureCap} ({pressureUnit(units)})
      </span>
      <div className="grid grid-cols-4 gap-px text-center text-[10px]">
        {corners.map((c, i) => (
          <div key={i} className="flex flex-col bg-(--tpd-bg) py-0.5">
            <span style={{ color: tinyPedalPressureColor(c.psiDelta) }}>
              {c.psi !== null ? formatPressurePsi(c.psi, units) : "--"}
            </span>
            <span className="mt-0.5 text-[9px] text-(--tpd-ink-dim)">
              {c.psiDelta !== null ? formatPressureDeltaPsi(c.psiDelta, units) : "--"}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
};

/* ---------------------------------------------------------------- Brake Pressure (brake_pressure.py) */

export const BrakePressureBlock: React.FC<{ t: CarTelemetry }> = ({ t }) => {
  const w = useExtraWords();
  const p = pedalLayers(t);
  return (
    <div className="flex w-[198px] flex-col leading-none font-bold">
      <span className="bg-(--tpd-caption-bg) px-1.5 py-[2px] text-center text-[9px] text-(--tpd-caption-fg) lowercase">
        {w.brakePressCap}
      </span>
      <div className="grid grid-cols-4 gap-px text-center text-[10px]">
        {[0, 1, 2, 3].map((i) => {
          const cut = p.absPerWheel[i] ?? 0;
          const eff = Math.max(0, Math.min(1, p.brake * (1 - cut)));
          const absOn = cut > 0.04 && p.brake > 0.05;
          return (
            <div key={i} className="relative flex h-5 items-center justify-center overflow-hidden bg-(--tpd-bg)">
              <span
                className="absolute inset-x-0 bottom-0 h-full origin-bottom"
                style={{
                  transform: `scaleY(${eff})`,
                  backgroundColor: absOn ? "var(--tpd-abs-active)" : "var(--tpd-brake)",
                  opacity: 0.78,
                }}
              />
              <span className="relative z-10 text-white">{Math.round(eff * 100)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
};

/* ---------------------------------------------------------------- Wheel Load & Slip (tyre_load.py + slip_ratio.py) */

export const WheelTelemetryBlock: React.FC<{ t: CarTelemetry }> = ({ t }) => {
  const w = useExtraWords();
  const loads = tinyPedalWheelLoadShare(t.wheelLoadsN);
  const slips = t.wheelSlipRatios ?? [0, 0, 0, 0];
  const angles = t.wheelSlipAnglesDeg ?? [0, 0, 0, 0];

  return (
    <div className="flex w-[198px] flex-col leading-none font-bold">
      <span className="bg-(--tpd-caption-bg) px-1.5 py-[2px] text-center text-[9px] text-(--tpd-caption-fg) lowercase">
        {w.wheelLoadCap}
      </span>
      <div className="grid grid-cols-4 gap-px text-center text-[10px]">
        {[0, 1, 2, 3].map((i) => {
          const loadPct = loads[i];
          const slipPct = Math.round(Math.abs(slips[i] ?? 0) * 100);
          const slipDeg = Math.abs(angles[i] ?? 0);
          const slipCol = slipPct >= 15 ? "var(--tpd-wheel-slip)" : slipDeg >= 8 ? "var(--tpd-tc-active)" : "var(--tpd-ink-dim)";
          return (
            <div key={i} className="relative flex flex-col items-center bg-(--tpd-bg) py-0.5">
              <span className="text-(--tpd-ink)">{Math.round(loadPct)}%</span>
              <span className="mt-0.5 text-[9px]" style={{ color: slipCol }}>
                {slipDeg.toFixed(0)}°
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
};

/* ---------------------------------------------------------------- Suspension / Ride Height / Rake (ride_height.py + rake_angle.py) */

export const SuspensionBlock: React.FC<{ t: CarTelemetry }> = ({ t }) => {
  const w = useExtraWords();
  const rh = t.wheelRideHeightsMm ?? [0, 0, 0, 0];
  const rake = tinyPedalRakeMm(rh);

  return (
    <div className="flex w-[198px] flex-col leading-none font-bold">
      <div className="flex items-center justify-between bg-(--tpd-caption-bg) px-1.5 py-[2px] text-[9px] text-(--tpd-caption-fg) lowercase">
        <span>{w.suspensionCap}</span>
        <span>
          {w.rakeCap} {rake >= 0 ? "+" : ""}
          {rake.toFixed(0)}mm
        </span>
      </div>
      <div className="grid grid-cols-4 gap-px text-center text-[10px]">
        {rh.map((mm, i) => {
          const bottoming = mm < 6;
          return (
            <span
              key={i}
              className="flex h-5 items-center justify-center bg-(--tpd-bg)"
              style={{ color: bottoming ? "var(--tpd-fuel-low)" : "var(--tpd-ink-soft)" }}
            >
              {Math.max(0, Math.round(mm))}
            </span>
          );
        })}
      </div>
    </div>
  );
};

/* ---------------------------------------------------------------- Car Damage Diagram (damage.py) */

export const DamageWidgetTP: React.FC<{ damage: PlayerDamageStatus }> = ({ damage }) => {
  const w = useExtraWords();
  // Auto-hide at 0 % damage so clean driving stays clutter-free
  if (damage.overall < 0.01 && !damage.punctured.some(Boolean)) return null;

  // PlayerDamageStatus.suspension order is [FR, FL, RR, RL]
  const fl = tinyPedalDamageColor(damage.suspension[1], damage.punctured[1]);
  const fr = tinyPedalDamageColor(damage.suspension[0], damage.punctured[0]);
  const rl = tinyPedalDamageColor(damage.suspension[3], damage.punctured[3]);
  const rr = tinyPedalDamageColor(damage.suspension[2], damage.punctured[2]);

  return (
    <section aria-label={w.damage} className="flex w-[86px] flex-col leading-none font-bold">
      <span className="bg-(--tpd-caption-bg) px-1.5 py-[2px] text-center text-[9px] text-(--tpd-caption-fg) lowercase">
        {w.damageCap} {Math.round(damage.overall * 100)}%
      </span>
      <div className="flex items-center justify-center bg-(--tpd-bg) py-1.5">
        <svg viewBox="0 0 60 80" className="h-[68px] w-[52px]" aria-hidden>
          {/* Front wing / nose */}
          <rect x={14} y={4} width={32} height={9} fill={tinyPedalDamageColor(damage.front)} />
          {/* Left / right sidepods */}
          <rect x={14} y={16} width={9} height={46} fill={tinyPedalDamageColor(damage.left)} />
          <rect x={37} y={16} width={9} height={46} fill={tinyPedalDamageColor(damage.right)} />
          {/* Centre tub */}
          <rect x={25} y={16} width={10} height={46} fill="#555555" />
          {/* Rear wing / diffuser */}
          <rect x={14} y={65} width={32} height={9} fill={tinyPedalDamageColor(damage.rear)} />
          {/* 4 wheels (suspension + puncture) */}
          <rect x={4} y={15} width={7} height={16} fill={fl} />
          <rect x={49} y={15} width={7} height={16} fill={fr} />
          <rect x={4} y={47} width={7} height={16} fill={rl} />
          <rect x={49} y={47} width={7} height={16} fill={rr} />
        </svg>
      </div>
    </section>
  );
};

/* ---------------------------------------------------------------- Pit Stop Estimate (pit_stop_estimate.py) */

export const PitEstimateBar: React.FC<{ t: CarTelemetry }> = ({ t }) => {
  const w = useExtraWords();
  const pit = t.pit;
  if (!pit) return null;

  const estStop = pit.tyreS + (pit.strategy.repairDamage ? pit.repairS : 0);
  const comp = tinyPedalCompoundTag(pit.strategy.nextCompound);
  const boxActive = pit.strategy.boxRequested || pit.phase !== "track";
  const boxLabel =
    pit.phase === "servicing" || pit.phase === "box"
      ? `${pit.serviceLeftS.toFixed(1)}s`
      : pit.phase === "lane" && pit.toBoxM !== null
        ? `${Math.max(0, Math.round(pit.toBoxM))}m`
        : pit.strategy.boxRequested
          ? w.pitCall
          : w.pitReady;

  return (
    <section aria-label={w.pitEstimate} className="flex w-[198px] flex-col leading-none font-bold">
      <div className="grid grid-cols-3 bg-(--tpd-caption-bg) text-center text-[9px] text-(--tpd-caption-fg) lowercase">
        <span className="py-[2px]">{w.pitBoxCap}</span>
        <span className="py-[2px]">{w.pitStopCap}</span>
        <span className="py-[2px]">{w.pitNextCap}</span>
      </div>
      <div className="grid grid-cols-3 gap-px text-center text-[11px]">
        <span
          className="flex h-5 items-center justify-center uppercase"
          style={{
            backgroundColor: boxActive ? "var(--tpd-fuel-ok)" : "var(--tpd-bg)",
            color: boxActive ? "#ffffff" : "var(--tpd-ink-dim)",
          }}
        >
          {boxLabel}
        </span>
        <span className="flex h-5 items-center justify-center bg-(--tpd-bg) text-(--tpd-ink)">
          {estStop.toFixed(1)}s
        </span>
        <span className="flex h-5 items-center justify-center bg-(--tpd-bg-alt)" style={{ color: comp.color }}>
          {comp.symbol}
        </span>
      </div>
    </section>
  );
};

/* ---------------------------------------------------------------- Navigation Strip (navigation.py) */

export const NavigationStrip: React.FC<{ t: CarTelemetry }> = ({ t }) => {
  const w = useExtraWords();
  const label = t.currentTurnNumber > 0
    ? `T${t.currentTurnNumber}${t.currentTurnName ? ` · ${t.currentTurnName}` : ""}`
    : w.straight;
  const slope = Number.isFinite(t.slopePercent) ? t.slopePercent : 0;

  return (
    <section aria-label={w.navigation} className="flex items-stretch gap-0.5 text-[11px] leading-none font-bold">
      <span className="flex h-5.5 items-center bg-(--tpd-bg-dark) px-1.5 text-(--tpd-ink)">S{t.currentSector}</span>
      <span className="flex h-5.5 min-w-0 flex-1 items-center truncate bg-(--tpd-bg) px-1.5 text-(--tpd-ink-soft)">
        {label}
      </span>
      <span className="flex h-5.5 items-center bg-(--tpd-bg-alt) px-1.5 text-(--tpd-ink-dim)">
        {slope >= 0 ? "+" : ""}
        {slope.toFixed(1)}%
      </span>
    </section>
  );
};
