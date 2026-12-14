import type { CarTelemetry, LiveTunerState } from "@/types/f1";
import { carHasDrs } from "@/lib/sim/overtaking-rules";

const TYRE_COLD = [47, 140, 255] as const;
const TYRE_OK = [46, 224, 107] as const;
const TYRE_HOT = [255, 49, 49] as const;

/** How long a temporary live-tuner confirmation screen stays over the main wheel page (ms) */
export const WHEEL_POPUP_DURATION_MS = 1400;

export type WheelAeroState = "open" | "armed" | "queued" | "idle";

export interface WheelAeroBanner {
  label: string;
  state: WheelAeroState;
}

export type WheelPopupAccent = "chalk" | "info" | "warn" | "ok";

export interface WheelSettingPopup {
  title: string;
  value: string;
  detail?: string;
  accent: WheelPopupAccent;
  expiresAtMs: number;
}

export interface WheelPresetNotice {
  name: string;
  seq: number;
}

const ENGINE_MAP_NAMES: Readonly<Record<number, string>> = {
  1: "QUALI",
  2: "RACE",
  3: "SMOOTH",
  4: "LEAN",
  5: "WET",
};

const ERS_MODE_NAMES: Readonly<Record<string, string>> = {
  PSH: "ATTACK",
  RAC: "RACE",
  BAL: "BALANCED",
  LIC: "LOW",
  CHR: "CHARGE",
};

/**
 * Tyre box colour relative to the compound's optimal tread temperature window (`tireOptimalTempC`).
 * Falls back to F1 slick defaults (75 / 95 / 115 °C) when no window is supplied.
 */
export function tyreTempColour(tempC: number, optimalWindowC?: readonly [number, number]): string {
  const hasWindow =
    optimalWindowC !== undefined &&
    Number.isFinite(optimalWindowC[0]) &&
    Number.isFinite(optimalWindowC[1]) &&
    optimalWindowC[1] > optimalWindowC[0];
  const coldC = hasWindow ? optimalWindowC[0] - 15 : 75;
  const okC = hasWindow ? (optimalWindowC[0] + optimalWindowC[1]) * 0.5 : 95;
  const hotC = hasWindow ? optimalWindowC[1] + 15 : 115;

  if (tempC <= coldC) return `rgb(${TYRE_COLD[0]},${TYRE_COLD[1]},${TYRE_COLD[2]})`;
  if (tempC >= hotC) return `rgb(${TYRE_HOT[0]},${TYRE_HOT[1]},${TYRE_HOT[2]})`;

  let a: readonly [number, number, number];
  let b: readonly [number, number, number];
  let k: number;
  if (tempC <= okC) {
    a = TYRE_COLD;
    b = TYRE_OK;
    k = (tempC - coldC) / Math.max(1e-3, okC - coldC);
  } else {
    a = TYRE_OK;
    b = TYRE_HOT;
    k = (tempC - okC) / Math.max(1e-3, hotC - okC);
  }
  const r = Math.round(a[0] + (b[0] - a[0]) * k);
  const g = Math.round(a[1] + (b[1] - a[1]) * k);
  const bl = Math.round(a[2] + (b[2] - a[2]) * k);
  return `rgb(${r},${g},${bl})`;
}

/**
 * DRS / Straight-Mode pill state for the steering-wheel LCD, or `null` for cars without active aero flaps.
 */
export function steeringAeroBanner(
  t: Pick<CarTelemetry, "activeAeroMode" | "overtakingRules" | "f12026">
): WheelAeroBanner | null {
  if (!carHasDrs(t)) return null;
  const straight2026 = t.overtakingRules === "straight-mode-2026";
  const open = t.f12026 ? t.f12026.CHANGED_DRS_OPEN : t.activeAeroMode === "X_MODE";
  const armed = !open && Boolean(t.f12026?.drsAvailable);
  const queued = !open && !armed && Boolean(t.f12026?.drsQueued);
  const label = straight2026 ? (open ? "X-MODE" : "S-MODE") : "DRS";
  const state: WheelAeroState = open ? "open" : armed ? "armed" : queued ? "queued" : "idle";
  return { label, state };
}

interface TunerSnapshot {
  brakeBiasPct: number;
  brakeMigrationPct: number;
  diffEntry: number;
  diffMid: number;
  diffExit: number;
  ersMode: string;
  engineMap: number;
  tcLevel: number;
  tc2Level: number;
  tcSlipAngleLevel: number;
  absLevel: number;
  driveMode?: number;
  motorDeployKw: number | null;
  regenKw: number | null;
}

function snapshotOf(s: LiveTunerState): TunerSnapshot {
  return {
    brakeBiasPct: s.brakeBiasPct,
    brakeMigrationPct: s.brakeMigrationPct,
    diffEntry: s.diffEntry,
    diffMid: s.diffMid,
    diffExit: s.diffExit,
    ersMode: s.ersMode,
    engineMap: s.engineMap,
    tcLevel: s.tcLevel,
    tc2Level: s.tc2Level,
    tcSlipAngleLevel: s.tcSlipAngleLevel,
    absLevel: s.absLevel,
    driveMode: s.driveMode,
    motorDeployKw: s.motorDeployKw,
    regenKw: s.regenKw,
  };
}

function diffPopup(prev: TunerSnapshot, next: LiveTunerState, nowMs: number): WheelSettingPopup | null {
  const expiresAtMs = nowMs + WHEEL_POPUP_DURATION_MS;
  if (Math.abs(next.brakeBiasPct - prev.brakeBiasPct) >= 0.05) {
    return { title: "BRAKE BIAS", value: `${next.brakeBiasPct.toFixed(1)}%`, detail: "FRONT", accent: "warn", expiresAtMs };
  }
  if (Math.abs(next.brakeMigrationPct - prev.brakeMigrationPct) >= 0.05) {
    return { title: "BMIG", value: `${next.brakeMigrationPct.toFixed(1)}%`, detail: "MIGRATION", accent: "warn", expiresAtMs };
  }
  if (next.diffEntry !== prev.diffEntry) {
    return { title: "DIFF ENTRY", value: String(next.diffEntry), detail: "COAST LOCK", accent: "chalk", expiresAtMs };
  }
  if (next.diffMid !== prev.diffMid) {
    return { title: "DIFF MID", value: String(next.diffMid), detail: "APEX LOCK", accent: "chalk", expiresAtMs };
  }
  if (next.diffExit !== prev.diffExit) {
    return { title: "DIFF EXIT", value: String(next.diffExit), detail: "POWER / HISPD", accent: "chalk", expiresAtMs };
  }
  if (next.ersMode !== prev.ersMode) {
    const code = next.ersMode.toUpperCase();
    return { title: "ERS MODE", value: code, detail: ERS_MODE_NAMES[code], accent: "info", expiresAtMs };
  }
  if (next.engineMap !== prev.engineMap) {
    return {
      title: "ENGINE MAP",
      value: String(next.engineMap),
      detail: ENGINE_MAP_NAMES[next.engineMap],
      accent: "ok",
      expiresAtMs,
    };
  }
  if (next.driveMode !== prev.driveMode && next.driveMode !== undefined && next.driveModes?.[next.driveMode]) {
    return { title: "DRIVE MODE", value: next.driveModes[next.driveMode].toUpperCase(), accent: "info", expiresAtMs };
  }
  if (next.tcLevel !== prev.tcLevel) {
    return { title: "TC1", value: next.tcLevel === 0 ? "OFF" : String(next.tcLevel), detail: "SLIP", accent: "chalk", expiresAtMs };
  }
  if (next.tc2Level !== prev.tc2Level) {
    return { title: "TC2", value: String(next.tc2Level), detail: "CUT", accent: "chalk", expiresAtMs };
  }
  if (next.tcSlipAngleLevel !== prev.tcSlipAngleLevel) {
    return {
      title: "TC SLIP",
      value: next.tcSlipAngleLevel === 0 ? "OFF" : String(next.tcSlipAngleLevel),
      accent: "chalk",
      expiresAtMs,
    };
  }
  if (next.absLevel !== prev.absLevel) {
    return { title: "ABS", value: next.absLevel === 0 ? "OFF" : String(next.absLevel), accent: "chalk", expiresAtMs };
  }
  if (next.motorDeployKw !== prev.motorDeployKw && next.motorDeployKw !== null) {
    return { title: "DEPLOY", value: `${Math.round(next.motorDeployKw)} kW`, accent: "info", expiresAtMs };
  }
  if (next.regenKw !== prev.regenKw && next.regenKw !== null) {
    return { title: "REGEN", value: `${Math.round(next.regenKw)} kW`, accent: "ok", expiresAtMs };
  }
  return null;
}

/**
 * Tracks live-tuner dial adjustments and MPS preset switches to show temporary confirmation pages on the wheel LCD.
 * Resets silently on run/car changes so session starts never flash stale values.
 */
export class WheelPopupTracker {
  private lastRunId: number | undefined = undefined;
  private lastTuner: TunerSnapshot | null = null;
  private lastPresetSeq = -1;
  private active: WheelSettingPopup | null = null;

  reset(): void {
    this.lastRunId = undefined;
    this.lastTuner = null;
    this.active = null;
  }

  observe(
    t: Pick<CarTelemetry, "runId" | "liveTuner">,
    nowMs: number,
    presetNotice?: WheelPresetNotice | null
  ): WheelSettingPopup | null {
    const runChanged = this.lastRunId !== undefined && t.runId !== undefined && t.runId !== this.lastRunId;
    if (runChanged) {
      this.lastTuner = null;
      this.active = null;
    }
    this.lastRunId = t.runId;

    if (presetNotice && presetNotice.seq !== this.lastPresetSeq) {
      this.lastPresetSeq = presetNotice.seq;
      if (t.liveTuner) this.lastTuner = snapshotOf(t.liveTuner);
      this.active = {
        title: "MPS PRESET",
        value: presetNotice.name.toUpperCase(),
        accent: "info",
        expiresAtMs: nowMs + WHEEL_POPUP_DURATION_MS,
      };
    } else if (t.liveTuner) {
      if (this.lastTuner) {
        const next = diffPopup(this.lastTuner, t.liveTuner, nowMs);
        if (next) this.active = next;
      }
      this.lastTuner = snapshotOf(t.liveTuner);
    }

    if (this.active && nowMs >= this.active.expiresAtMs) {
      this.active = null;
    }
    return this.active;
  }
}
