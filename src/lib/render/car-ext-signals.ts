/**
 * Pure signal evaluator and smooth lag/blink helpers shared by all car extension runtime modules
 * (`car-ext-lights.ts`, `car-ext-materials.ts`, `car-ext-animations.ts`, `car-ext-displays.ts`).
 */
import type { CarTelemetry } from "@/types/f1";
import type { CarExtFxFrameContext, ExtExtraSwitchDef, ExtSignalSource } from "./car-ext-fx-types";

export interface SignalEvalOptions {
  inputThreshold?: number;
  inputMax?: number;
  invert?: boolean;
  requireHeadlights?: boolean;
}

const EXTRA_SLOT_MAP: Partial<Record<ExtSignalSource, ExtExtraSwitchDef["slot"]>> = {
  extra_a: "a",
  extra_b: "b",
  extra_c: "c",
  extra_d: "d",
  extra_e: "e",
  extra_f: "f",
  extra_g: "g",
  extra_h: "h",
};

/** The extra switch a signal reads, if any: `extra_a` .. `extra_h`, and `open_door` (switch A) */
export function extraSlotOfSource(source: ExtSignalSource | undefined): ExtExtraSwitchDef["slot"] | null {
  if (!source) return null;
  return source === "open_door" ? "a" : (EXTRA_SLOT_MAP[source] ?? null);
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function remap(value: number, lo: number, hi: number): number {
  if (!Number.isFinite(value)) return 0;
  if (hi <= lo) return value >= lo ? 1 : 0;
  return clamp01((value - lo) / (hi - lo));
}

/**
 * Evaluates a declarative extension signal source to a normalized `[0..1]` activation level from live
 * `CarTelemetry` and per-frame lighting/environment `CarExtFxFrameContext`.
 */
export function evaluateExtSignal(
  source: ExtSignalSource,
  t: CarTelemetry,
  ctx: CarExtFxFrameContext,
  opts?: SignalEvalOptions,
): number {
  if (opts?.requireHeadlights && !ctx.headlightsOn) return 0;

  let raw = 0;
  const extraSlot = EXTRA_SLOT_MAP[source];
  if (extraSlot) {
    raw = ctx.extraSwitches[extraSlot] ? 1 : 0;
  } else {
    switch (source) {
      case "always":
        raw = 1;
        break;
      case "headlights":
      case "low_beam":
      case "parking":
      case "license_plate":
      case "dash":
      case "interior":
        raw = ctx.headlightsOn ? 1 : 0;
        break;
      case "high_beam":
        raw = ctx.headlightsOn && ctx.highBeamOn ? 1 : 0;
        break;
      case "fog_front":
      case "fog_rear":
        raw = ctx.headlightsOn && ctx.rainIntensity > 0.25 ? 1 : 0;
        break;
      case "rain_light":
        raw = ctx.rainIntensity > 0.2 || Boolean(t.pit?.limiterOn) ? 1 : 0;
        break;
      case "brake":
        raw = t.brake > 0.05 ? 1 : 0;
        break;
      case "reverse":
        raw = t.gear < 0 ? 1 : 0;
        break;
      case "turn_left":
        raw = ctx.turnLeft || ctx.hazard ? 1 : 0;
        break;
      case "turn_right":
        raw = ctx.turnRight || ctx.hazard ? 1 : 0;
        break;
      case "hazard":
        raw = ctx.hazard ? 1 : 0;
        break;
      case "open_door":
        raw = ctx.extraSwitches.a ? 1 : 0;
        break;
      case "pit_limiter":
        raw = t.pit?.limiterOn || t.pitLane?.inLimitZone ? 1 : 0;
        break;
      case "abs":
        raw = t.f12026?.absActive || (t.brake > 0.4 && Math.max(...t.tireSlipRatio) > 0.22) ? 1 : 0;
        break;
      case "tc":
        raw = t.f12026?.tcActive || (t.throttle > 0.4 && Math.max(...t.tireSlipRatio) > 0.22) ? 1 : 0;
        break;
      case "drs":
        raw = t.activeAeroMode === "X_MODE" ? 1 : 0;
        break;
      case "ers":
      case "kers":
        raw = t.manualOverrideActive || t.ersBoostActive || t.mgukPowerKw > 20 ? 1 : 0;
        break;
      case "rpm":
        raw = remap(t.rpm, opts?.inputThreshold ?? 4000, opts?.inputMax ?? (opts?.inputThreshold ?? 8000));
        break;
      case "speed":
        raw = remap(t.speedKmh, opts?.inputThreshold ?? 80, opts?.inputMax ?? (opts?.inputThreshold ?? 200));
        break;
      case "throttle":
        raw = remap(t.throttle, opts?.inputThreshold ?? 0.05, opts?.inputMax ?? 1);
        break;
      case "steer":
        raw = remap(Math.abs(t.steering), opts?.inputThreshold ?? 0.1, opts?.inputMax ?? 1);
        break;
      case "turbo":
        raw = remap(t.turboBoostBar, opts?.inputThreshold ?? 0.1, opts?.inputMax ?? 2.0);
        break;
      case "fuel_low":
        raw = t.fuelKg <= (opts?.inputThreshold ?? 5) ? 1 : 0;
        break;
      case "water_temp": {
        const estWaterC = 82 + clamp01(t.rpm / 12000) * 18 + clamp01(t.throttle) * 6;
        raw = remap(estWaterC, opts?.inputThreshold ?? 90, opts?.inputMax ?? 110);
        break;
      }
      case "oil_temp": {
        const estOilC = 90 + clamp01(t.rpm / 12000) * 24 + clamp01(t.throttle) * 8;
        raw = remap(estOilC, opts?.inputThreshold ?? 100, opts?.inputMax ?? 125);
        break;
      }
      case "engine_stalled":
        raw = t.engineStalled ? 1 : 0;
        break;
    }
  }

  return opts?.invert ? 1 - raw : raw;
}

/** Smooth first-order approach with independent rise/fall lag time constants (s) */
export function stepLagValue(
  current: number,
  target: number,
  dtS: number,
  lagUpS = 0,
  lagDownS = 0,
): number {
  const tau = target >= current ? lagUpS : lagDownS;
  if (!(tau > 1e-4) || !(dtS > 0)) return target;
  const alpha = 1 - Math.exp(-dtS / tau);
  return current + (target - current) * alpha;
}

/** Periodic blink gate (0 or 1) with configurable frequency (Hz), duty cycle, and phase offset (s) */
export function evalBlinkGate(nowS: number, blinkHz = 0, duty = 0.5, offsetS = 0): number {
  if (!(blinkHz > 0)) return 1;
  const phase = (((nowS + offsetS) * blinkHz) % 1 + 1) % 1;
  return phase < duty ? 1 : 0;
}

/** Matches Three.js `PropertyBinding.sanitizeNodeName` so GLTFLoader-rewritten names stay lookup-compatible */
export function sanitizeExtNodeName(name: string): string {
  return name.replace(/\s+/g, "_").replace(/[.:[\]/\\]/g, "");
}

/**
 * Returns lowercased lookup keys for a node name (raw, sanitized, and without GLTFLoader's duplicate `_N` suffix)
 * so runtime modules match nodes regardless of GLTFLoader sanitization or deduplication.
 */
export function extNodeNameKeys(name: string): string[] {
  const keys: string[] = [];
  const push = (k: string) => {
    const low = k.toLowerCase();
    if (low && !keys.includes(low)) keys.push(low);
  };
  push(name);
  const san = sanitizeExtNodeName(name);
  push(san);
  const dedup = san.replace(/_\d+$/, "");
  if (dedup && dedup !== san) push(dedup);
  return keys;
}

