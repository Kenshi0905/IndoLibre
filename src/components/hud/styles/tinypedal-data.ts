/**
 * Pure telemetry calculations for the TinyPedal HUD layout (TinyPedalHud.tsx):
 * thermal heatmap grading, gear RPM shift zones, delta bar geometry, fuel stint calculations,
 * wheel lock/slip channels for the trailing graph, and compound symbols.
 *
 * Derived from TinyPedal (https://github.com/TinyPedal/TinyPedal, GPL-3.0-or-later),
 * Copyright (C) 2022-2026 TinyPedal developers. Kept pure so scripts/verify/verify-third-party-hud.ts
 * can check every helper headlessly.
 */
import type { CarTelemetry, TireCompound } from "@/types/f1";
import { fuelLapsLeft, referenceLapS } from "../third-party-data";

export type TinyPedalGearZone = "normal" | "safe" | "redline" | "overrev";

/**
 * TinyPedal's 9-stop thermal gradient (default_heatmap.py):
 * cold blue -> cyan -> green (optimal) -> yellow-green -> yellow -> orange -> red (overheated).
 */
const THERMAL_STOPS = [
  { t: -1.0, bg: "#4444ff", fg: "#ffffff" },
  { t: -0.75, bg: "#4488ff", fg: "#000000" },
  { t: -0.5, bg: "#44ffff", fg: "#000000" },
  { t: -0.25, bg: "#44ff88", fg: "#000000" },
  { t: 0.0, bg: "#44ff44", fg: "#000000" },
  { t: 0.25, bg: "#88ff44", fg: "#000000" },
  { t: 0.5, bg: "#ffff44", fg: "#000000" },
  { t: 0.75, bg: "#ff8844", fg: "#000000" },
  { t: 1.0, bg: "#ff4444", fg: "#000000" },
] as const;

export interface HeatmapStyle {
  bg: string;
  fg: string;
}

/** Pick the TinyPedal thermal grade for a normalised temperature in [-1, 1] (0 = optimal centre) */
function selectThermalStop(norm: number): HeatmapStyle {
  if (!Number.isFinite(norm)) return { bg: "#222222", fg: "#aaaaaa" };
  let chosen: HeatmapStyle = THERMAL_STOPS[0];
  for (const stop of THERMAL_STOPS) {
    if (norm >= stop.t) chosen = stop;
    else break;
  }
  return chosen;
}

/**
 * Tyre surface temperature colour on TinyPedal's 9-stop thermal scale, centred on the active compound's
 * optimal window (default 75..100 °C).
 */
export function tinyPedalTyreColor(tempC: number, windowC?: readonly [number, number]): HeatmapStyle {
  if (!Number.isFinite(tempC) || tempC < -100) return { bg: "#222222", fg: "#aaaaaa" };
  const lo = windowC?.[0] ?? 75;
  const hi = windowC?.[1] ?? 100;
  const mid = (lo + hi) * 0.5;
  const halfSpan = Math.max(18, (hi - lo) * 1.6);
  const norm = Math.max(-1, Math.min(1, (tempC - mid) / halfSpan));
  return selectThermalStop(norm);
}

/**
 * Brake disc temperature colour on TinyPedal's brake heatmap (default_heatmap.py `BRAKE_400`:
 * <100 °C deep blue -> 400 °C green -> 600 °C yellow -> >=800 °C red).
 */
export function tinyPedalBrakeColor(tempC: number): HeatmapStyle {
  if (!Number.isFinite(tempC) || tempC < -100) return { bg: "#222222", fg: "#aaaaaa" };
  const norm = Math.max(-1, Math.min(1, (tempC - 400) / 380));
  return selectThermalStop(norm);
}

/**
 * Gear widget RPM state: fill fraction [0..1] for the horizontal RPM progress bar and
 * TinyPedal's shift-warning background zone (gear.py: safe -> redline -> over-rev).
 */
export function tinyPedalGearRpm(
  rpm: number,
  revRange: readonly [number, number],
): { frac: number; zone: TinyPedalGearZone } {
  const [start, shift] = revRange;
  const hi = Math.max(1, shift);
  const lo = Math.max(0, Math.min(start, hi - 1));
  const frac = Math.max(0, Math.min(1, rpm / (hi * 1.04)));
  // Shift thresholds aligned with revRange so every car (F1, GT3, classic, kart) lights cleanly
  const span = Math.max(1, hi - lo);
  const progress = (rpm - lo) / span;
  const zone: TinyPedalGearZone =
    progress >= 1.015
      ? "overrev"
      : progress >= 0.94
        ? "redline"
        : progress >= 0.82
          ? "safe"
          : "normal";
  return { frac, zone };
}

/** TinyPedal deltabest bar geometry on its default ±2.0 s full-scale range */
export const TINYPEDAL_DELTA_RANGE_S = 2.0;

export function tinyPedalDeltaBar(deltaS: number | null, rangeS = TINYPEDAL_DELTA_RANGE_S): {
  has: boolean;
  gain: boolean;
  leftPct: number;
  widthPct: number;
} {
  if (deltaS === null || !Number.isFinite(deltaS)) {
    return { has: false, gain: true, leftPct: 50, widthPct: 0 };
  }
  const gain = deltaS <= 0;
  const clamped = Math.min(1, Math.abs(deltaS) / Math.max(0.1, rangeS));
  const widthPct = clamped * 50;
  const leftPct = gain ? 50 - widthPct : 50;
  return { has: true, gain, leftPct, widthPct };
}

export interface TinyPedalFuelSummary {
  remainingKg: number;
  perLapKg: number | null;
  lapsLeft: number | null;
  minutesLeft: number | null;
  /** Positive = spare fuel at chequered flag, negative = fuel still needed (race with totalLaps only) */
  endMarginKg: number | null;
  /** Fuel to add to reach the finish (0 when enough on board, null outside a fixed-lap race or before 1 lap measured) */
  refuelKg: number | null;
  /** Fraction [0..1] of starting fuel left for the FuelLevelBar */
  levelFrac: number;
  /** Starting-fuel marker position [0..1] */
  startFrac: number;
  /** True when fuel is critically low (<= 2.0 laps left, or < 1.5 kg on board) */
  lowFuel: boolean;
}

/** Fuel calculator figures for TinyPedal's 2-row fuel matrix and level bar */
export function tinyPedalFuelSummary(
  t: Pick<CarTelemetry, "fuelKg" | "bestLapTimeMs" | "lastLapTimeMs" | "race" | "trackProgress">,
  perLapKg: number | null,
  startFuelKg: number,
): TinyPedalFuelSummary {
  const remainingKg = Math.max(0, t.fuelKg);
  const lapsLeft = fuelLapsLeft(remainingKg, perLapKg);
  const lapS = referenceLapS(t);
  const minutesLeft = lapsLeft !== null ? (lapsLeft * lapS) / 60 : null;

  let endMarginKg: number | null = null;
  let refuelKg: number | null = null;
  const totalLaps = t.race?.totalLaps ?? 0;
  if (totalLaps > 0 && t.race && perLapKg !== null && perLapKg > 0.01) {
    const lapsToGo = Math.max(0, totalLaps - t.race.lap + (1 - Math.max(0, Math.min(1, t.trackProgress))));
    const neededKg = lapsToGo * perLapKg;
    endMarginKg = remainingKg - neededKg;
    refuelKg = Math.max(0, neededKg - remainingKg);
  }

  const tankRef = Math.max(remainingKg, startFuelKg, 1);
  const levelFrac = Math.max(0, Math.min(1, remainingKg / tankRef));
  const startFrac = Math.max(0, Math.min(1, startFuelKg / tankRef));
  const lowFuel =
    remainingKg > 0 &&
    ((lapsLeft !== null && lapsLeft <= 2.0) || (lapsLeft === null && startFuelKg > 5 && remainingKg < 1.5));

  return {
    remainingKg,
    perLapKg,
    lapsLeft,
    minutesLeft,
    endMarginKg,
    refuelKg,
    levelFrac,
    startFrac,
    lowFuel,
  };
}

/**
 * Normalised wheel lock [0..1] (braking longitudinal slip) and wheel slip [0..1] (driven spin)
 * for TinyPedal's Trailing widget yellow/magenta overlay traces.
 */
export function tinyPedalWheelTelemetry(
  t: Pick<CarTelemetry, "wheelSlipRatios" | "brake" | "throttle" | "speedKmh">,
): { wheelLock: number; wheelSlip: number } {
  if (t.speedKmh < 8) return { wheelLock: 0, wheelSlip: 0 };
  const slips = t.wheelSlipRatios ?? [0, 0, 0, 0];
  let worstLock = 0;
  let worstSpin = 0;
  for (const s of slips) {
    if (!Number.isFinite(s)) continue;
    if (s < 0) worstLock = Math.max(worstLock, -s);
    if (s > 0) worstSpin = Math.max(worstSpin, s);
  }
  // TinyPedal shows lock above ~10% slip under braking and spin above ~12% under throttle
  const wheelLock = t.brake > 0.05 ? Math.max(0, Math.min(1, (worstLock - 0.08) / 0.45)) : 0;
  const wheelSlip = t.throttle > 0.05 ? Math.max(0, Math.min(1, (worstSpin - 0.1) / 0.45)) : 0;
  return { wheelLock, wheelSlip };
}

/** Single-character compound badge and colour matching TinyPedal's default_compounds.py */
export function tinyPedalCompoundTag(compound: TireCompound | undefined): { symbol: string; color: string } {
  switch (compound) {
    case "supersoft":
      return { symbol: "S", color: "#ff44ff" };
    case "soft":
      return { symbol: "S", color: "#ff4444" };
    case "medium":
      return { symbol: "M", color: "#ffee44" };
    case "hard":
      return { symbol: "H", color: "#ffffff" };
    case "intermediate":
      return { symbol: "I", color: "#44ff44" };
    case "wet":
      return { symbol: "W", color: "#44aaff" };
    default:
      return { symbol: "M", color: "#cccccc" };
  }
}

/** TinyPedal damage.py colour scale: intact green -> yellow -> orange -> red -> magenta (detached/punctured) */
export function tinyPedalDamageColor(severity: number, punctured = false): string {
  if (punctured || severity >= 0.85) return "#ff00ff";
  if (severity >= 0.55) return "#ff2200";
  if (severity >= 0.25) return "#ff8800";
  if (severity >= 0.05) return "#ffff00";
  return "#44cc00";
}

/** TinyPedal tyre_pressure.py colour: cold cyan (#66CCFF), optimal white, hot orange (#FF6600) */
export function tinyPedalPressureColor(psiDelta: number | null): string {
  if (psiDelta === null || !Number.isFinite(psiDelta)) return "#aaaaaa";
  if (psiDelta < -0.5) return "#66ccff";
  if (psiDelta > 0.5) return "#ff6600";
  return "#ffffff";
}

/** Rake in millimetres (rear average ride height minus front average ride height) */
export function tinyPedalRakeMm(rideHeightsMm: readonly [number, number, number, number]): number {
  const front = (rideHeightsMm[0] + rideHeightsMm[1]) * 0.5;
  const rear = (rideHeightsMm[2] + rideHeightsMm[3]) * 0.5;
  return Number.isFinite(rear - front) ? rear - front : 0;
}

/** Per-wheel vertical load share (%) across FL, FR, RL, RR */
export function tinyPedalWheelLoadShare(wheelLoadsN: readonly [number, number, number, number]): [number, number, number, number] {
  const clean = wheelLoadsN.map((n) => (Number.isFinite(n) && n > 0 ? n : 0));
  const sum = clean[0] + clean[1] + clean[2] + clean[3];
  if (sum <= 1) return [25, 25, 25, 25];
  return [
    (clean[0] / sum) * 100,
    (clean[1] / sum) * 100,
    (clean[2] / sum) * 100,
    (clean[3] / sum) * 100,
  ];
}

export type TinyPedalFlagKind =
  | "speeding"
  | "limiter"
  | "doubleYellow"
  | "yellow"
  | "vsc"
  | "blue"
  | "pitBox"
  | "pitLane"
  | "lowFuel"
  | "finished";

export interface TinyPedalFlagItem {
  kind: TinyPedalFlagKind;
  bg: string;
  fg: string;
}

/** Active TinyPedal flag.py status blocks, ordered by urgency */
export function tinyPedalActiveFlags(
  t: Pick<CarTelemetry, "pit" | "race" | "speedKmh">,
  lowFuel: boolean,
): TinyPedalFlagItem[] {
  const out: TinyPedalFlagItem[] = [];
  const pit = t.pit;
  const race = t.race;
  const me = race?.standings.find((s) => s.isPlayer);

  if (pit?.overLimit) out.push({ kind: "speeding", bg: "#ffff00", fg: "#000000" });
  else if (pit?.limiterOn) out.push({ kind: "limiter", bg: "#ff2200", fg: "#000000" });

  if (pit?.phase === "box" || pit?.phase === "servicing") {
    out.push({ kind: "pitBox", bg: "#dddddd", fg: "#000000" });
  } else if (pit?.phase === "lane") {
    out.push({ kind: "pitLane", bg: "#22ee22", fg: "#000000" });
  }

  if (race?.doubleYellow) out.push({ kind: "doubleYellow", bg: "#ffff00", fg: "#000000" });
  else if (race?.yellow) out.push({ kind: "yellow", bg: "#ffff00", fg: "#000000" });
  else if (race?.vsc) out.push({ kind: "vsc", bg: "#ffff00", fg: "#000000" });

  if (race?.blueFlag) out.push({ kind: "blue", bg: "#00aaff", fg: "#000000" });
  if (lowFuel) out.push({ kind: "lowFuel", bg: "#ee7700", fg: "#000000" });
  if (me?.finished) out.push({ kind: "finished", bg: "#ffffff", fg: "#000000" });

  return out;
}

