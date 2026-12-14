/**
 * Runtime cockpit displays, odometers, dashboard warning indicators, analog instruments,
 * mirror overrides, and audio tweaks driven by declarative car extension configs (`CAR.extras.extFx`).
 *
 * Subsystems:
 *  1. Main & trip odometers (`extFx.odometers`) with continuous distance integration and crisp
 *     7-segment canvas readouts (emissive mesh material or floating quad under BODY/STEER).
 *  2. Dashboard warning indicators & analog instrument needles (`extFx.instruments`), including
 *     driveshaft-synced speedometer and damped impulse tachometer response.
 *  3. Scriptable cockpit displays (`extFx.displays`): navigator / Android Auto head units,
 *     motorsport race dashes, telemetry screens, digital clocks, rear-camera monitors, and
 *     declarative widget layouts, throttled to ~14 Hz on player cars only.
 *  4. Mirror override lookup (`extFx.mirrors`) and audio tweak accessors (`extFx.audio`).
 */
import * as THREE from "three";
import type { CarTelemetry, RadarBlip } from "@/types/f1";
import type {
  CarExtFx,
  CarExtFxFrameContext,
  ExtAudioConfig,
  ExtDashboardIndicatorEntry,
  ExtInstrumentsConfig,
  ExtMirrorConfigEntry,
  ExtOdometerEntry,
  ExtScriptableDisplayEntry,
  RGB3,
} from "./car-ext-fx-types";
import { evalBlinkGate, evaluateExtSignal, extNodeNameKeys } from "./car-ext-signals";
import { tyreTempColour } from "./steering-display-state";
import { backlit, cabinBacklight } from "./cabin-backlight";

const KM_TO_MILES = 0.621371;
const FUEL_KG_PER_L = 0.745;
const DEFAULT_WHEEL_RADIUS_M = 0.33;
const ODOMETER_REDRAW_INTERVAL_S = 1 / 10;
const DISPLAY_REDRAW_INTERVAL_S = 1 / 14;
const ODOMETER_LIFT_M = 0.0008;

/** Seven-segment glyph lookup: a=top, b=TR, c=BR, d=bottom, e=BL, f=TL, g=middle */
const SEVEN_SEG_MAP: Readonly<Record<string, string>> = {
  "0": "abcdef",
  "1": "bc",
  "2": "abdeg",
  "3": "abcdg",
  "4": "bcfg",
  "5": "acdfg",
  "6": "acdefg",
  "7": "abc",
  "8": "abcdefg",
  "9": "abcdfg",
  "-": "g",
  A: "abcefg",
  C: "adef",
  E: "adefg",
  F: "aefg",
  H: "bcefg",
  L: "def",
  N: "abcef",
  P: "abefg",
  R: "eg",
};

interface DisplayPalette {
  bg: string;
  panel: string;
  panelAlt: string;
  border: string;
  text: string;
  muted: string;
  accent: string;
  accent2: string;
  warn: string;
  danger: string;
  ok: string;
  mapBg: string;
  mapGrid: string;
  mapRoad: string;
}

type DisplayThemeKey = NonNullable<ExtScriptableDisplayEntry["theme"]>;

const DISPLAY_THEMES: Readonly<Record<DisplayThemeKey, DisplayPalette>> = {
  dark: {
    bg: "#0b0f16",
    panel: "#131a26",
    panelAlt: "#1a2333",
    border: "#273449",
    text: "#f1f5f9",
    muted: "#8b9bb0",
    accent: "#38bdf8",
    accent2: "#6366f1",
    warn: "#f59e0b",
    danger: "#ef4444",
    ok: "#22c55e",
    mapBg: "#0d1520",
    mapGrid: "#172436",
    mapRoad: "#293e59",
  },
  light: {
    bg: "#eef2f7",
    panel: "#ffffff",
    panelAlt: "#e2e8f0",
    border: "#cbd5e1",
    text: "#0f172a",
    muted: "#475569",
    accent: "#0284c7",
    accent2: "#4f46e5",
    warn: "#d97706",
    danger: "#dc2626",
    ok: "#16a34a",
    mapBg: "#dde6f0",
    mapGrid: "#c8d5e3",
    mapRoad: "#94a3b8",
  },
  modern: {
    bg: "#090c12",
    panel: "#121824",
    panelAlt: "#1a2436",
    border: "#28354d",
    text: "#f8fafc",
    muted: "#94a3b8",
    accent: "#2dd4bf",
    accent2: "#3b82f6",
    warn: "#fbbf24",
    danger: "#f43f5e",
    ok: "#34d399",
    mapBg: "#0a111c",
    mapGrid: "#162233",
    mapRoad: "#243b55",
  },
  racing: {
    bg: "#050608",
    panel: "#0f1218",
    panelAlt: "#171c26",
    border: "#2a3140",
    text: "#f8fafc",
    muted: "#8490a4",
    accent: "#ef4444",
    accent2: "#facc15",
    warn: "#f59e0b",
    danger: "#ff2a2a",
    ok: "#22ff66",
    mapBg: "#090b10",
    mapGrid: "#171c26",
    mapRoad: "#2c3445",
  },
  classic: {
    bg: "#100d09",
    panel: "#1c1610",
    panelAlt: "#261e15",
    border: "#443424",
    text: "#fde68a",
    muted: "#b48a5a",
    accent: "#f59e0b",
    accent2: "#fb923c",
    warn: "#facc15",
    danger: "#ef4444",
    ok: "#84cc16",
    mapBg: "#14100b",
    mapGrid: "#251d14",
    mapRoad: "#3f3021",
  },
};

function clamp(v: number, lo: number, hi: number): number {
  return v <= lo ? lo : v >= hi ? hi : v;
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function formatGear(gear: number): string {
  if (!Number.isFinite(gear)) return "N";
  if (gear < 0) return "R";
  if (gear === 0) return "N";
  return String(Math.round(gear));
}

function formatLapTime(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) return "--:--.---";
  const total = Math.floor(ms);
  const min = Math.floor(total / 60000);
  const sec = Math.floor(total / 1000) % 60;
  const milli = total % 1000;
  return `${min}:${sec < 10 ? "0" : ""}${sec}.${milli < 100 ? (milli < 10 ? "00" : "0") : ""}${milli}`;
}

function formatClock(nowS: number, includeSeconds = false): string {
  const safeS = Number.isFinite(nowS) ? Math.max(0, nowS) : 0;
  // Base simulated wall clock starting at 14:00 plus session elapsed time
  const totalSec = Math.floor(14 * 3600 + safeS) % 86400;
  const hh = Math.floor(totalSec / 3600);
  const mm = Math.floor((totalSec % 3600) / 60);
  const ss = totalSec % 60;
  const hStr = String(hh).padStart(2, "0");
  const mStr = String(mm).padStart(2, "0");
  return includeSeconds ? `${hStr}:${mStr}:${String(ss).padStart(2, "0")}` : `${hStr}:${mStr}`;
}

function estimateWaterTempC(t: CarTelemetry): number {
  const rpm = Number.isFinite(t.rpm) ? t.rpm : 0;
  const throttle = Number.isFinite(t.throttle) ? t.throttle : 0;
  return 82 + clamp01(rpm / 12000) * 18 + clamp01(throttle) * 6;
}

function estimateOilTempC(t: CarTelemetry): number {
  const rpm = Number.isFinite(t.rpm) ? t.rpm : 0;
  const throttle = Number.isFinite(t.throttle) ? t.throttle : 0;
  return 90 + clamp01(rpm / 12000) * 24 + clamp01(throttle) * 8;
}

function brakeTempColor(tempC: number): string {
  if (!Number.isFinite(tempC) || tempC < 250) return "#38bdf8";
  if (tempC < 450) return "#22c55e";
  if (tempC < 650) return "#f59e0b";
  return "#ef4444";
}

function rgb3ToCss(rgb: RGB3 | undefined, fallback: string): string {
  if (!rgb) return fallback;
  const peak = Math.max(1, rgb[0], rgb[1], rgb[2]);
  const r = Math.round(clamp01(rgb[0] / peak) * 255);
  const g = Math.round(clamp01(rgb[1] / peak) * 255);
  const b = Math.round(clamp01(rgb[2] / peak) * 255);
  return `rgb(${r},${g},${b})`;
}

/**
 * Formats an odometer mileage value for main (integer) or trip (tenths) display in km or miles.
 */
export function formatOdometerText(
  km: number,
  units: "km" | "mi" = "km",
  digits?: number,
  isTrip = false,
): string {
  const safeKm = Number.isFinite(km) && km > 0 ? km : 0;
  const value = units === "mi" ? safeKm * KM_TO_MILES : safeKm;
  if (isTrip) {
    const totalDigits = Math.max(3, Math.min(8, Math.round(digits ?? 5)));
    const intDigits = Math.max(1, totalDigits - 1);
    const maxVal = Math.pow(10, intDigits) - 0.1;
    const wrapped = value % (maxVal + 0.1);
    const fixed = wrapped.toFixed(1);
    const [whole, frac] = fixed.split(".");
    return `${whole.padStart(intDigits, "0")}.${frac}`;
  }
  const totalDigits = Math.max(4, Math.min(8, Math.round(digits ?? 6)));
  const intVal = Math.floor(value) % Math.pow(10, totalDigits);
  return String(intVal).padStart(totalDigits, "0");
}

/**
 * Derives wheel/driveshaft speedometer reading (km/h) from `telemetry.driveshaftRadS` when present,
 * capturing wheel-spin surges and axle lockup dips, falling back to `telemetry.speedKmh`.
 */
export function computeDriveshaftSpeedKmh(
  telemetry: CarTelemetry,
  wheelRadiusM = DEFAULT_WHEEL_RADIUS_M,
): number {
  if (telemetry.driveshaftRadS !== undefined && Number.isFinite(telemetry.driveshaftRadS)) {
    const r = Number.isFinite(wheelRadiusM) && wheelRadiusM > 0.1 ? wheelRadiusM : DEFAULT_WHEEL_RADIUS_M;
    return Math.abs(telemetry.driveshaftRadS) * r * 3.6;
  }
  return Math.max(0, Number.isFinite(telemetry.speedKmh) ? telemetry.speedKmh : 0);
}

/**
 * Computes calibrated analog needle rotation angle (radians) for a value in `[minValue..maxValue]`.
 */
export function computeNeedleAngleRad(
  value: number,
  minValue: number,
  maxValue: number,
  minAngleDeg: number,
  maxAngleDeg: number,
): number {
  const safeVal = Number.isFinite(value) ? value : minValue;
  const span = maxValue - minValue;
  const t = Math.abs(span) > 1e-6 ? clamp01((safeVal - minValue) / span) : 0;
  const deg = minAngleDeg + (maxAngleDeg - minAngleDeg) * t;
  return THREE.MathUtils.degToRad(deg);
}

export interface ImpulseTachoState {
  initialized: boolean;
  accumS: number;
  latchedRpm: number;
  needleRpm: number;
  needleVel: number;
}

/**
 * Steps a classic stepped/damped impulse tachometer needle response.
 * Samples ignition-pulse RPM on ~25 Hz windows and drives a lightly damped mechanical needle spring.
 */
export function stepImpulseTachoState(state: ImpulseTachoState, targetRpm: number, dtS: number): number {
  const safeTarget = Number.isFinite(targetRpm) ? Math.max(0, targetRpm) : 0;
  if (!state.initialized) {
    state.initialized = true;
    state.accumS = 0;
    state.latchedRpm = safeTarget;
    state.needleRpm = safeTarget;
    state.needleVel = 0;
    return state.needleRpm;
  }
  if (!(dtS > 0) || !Number.isFinite(dtS)) return state.needleRpm;

  const PULSE_WINDOW_S = 0.04; // 25 Hz impulse sample-and-hold
  state.accumS += dtS;
  if (state.accumS >= PULSE_WINDOW_S) {
    state.accumS %= PULSE_WINDOW_S;
    state.latchedRpm = safeTarget;
  }

  // Critically-to-lightly damped mechanical coil spring integrated in stable substeps
  const omegaN = 28;
  const zeta = 0.78;
  let remaining = Math.min(dtS, 0.25);
  while (remaining > 1e-5) {
    const h = Math.min(remaining, 0.012);
    const err = state.latchedRpm - state.needleRpm;
    const acc = omegaN * omegaN * err - 2 * zeta * omegaN * state.needleVel;
    state.needleVel += acc * h;
    state.needleRpm = Math.max(0, state.needleRpm + state.needleVel * h);
    remaining -= h;
  }
  return state.needleRpm;
}

/**
 * Resolves the matching mirror override entry for a given mirror index and optional GLB node name.
 * Matches by explicit `node` name first (exact, then case-insensitive), falling back to `index`.
 */
export function resolveMirrorOverride(
  overrides: readonly ExtMirrorConfigEntry[] | undefined,
  index: number,
  nodeName?: string,
): ExtMirrorConfigEntry | null {
  if (!overrides || overrides.length === 0) return null;
  if (nodeName) {
    for (const entry of overrides) {
      if (entry.node && entry.node === nodeName) return entry;
    }
    const lower = nodeName.toLowerCase();
    for (const entry of overrides) {
      if (entry.node && entry.node.toLowerCase() === lower) return entry;
    }
  }
  for (const entry of overrides) {
    if (entry.index === index) return entry;
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Scene-graph binding & material cloning helpers                             */
/* -------------------------------------------------------------------------- */

interface MeshMaterialBinding {
  mesh: THREE.Mesh;
  /** Material array index, or -1 if mesh.material is a single Material */
  slot: number;
  material: THREE.MeshStandardMaterial;
}

interface SavedMeshMaterial {
  mesh: THREE.Mesh;
  original: THREE.Material | THREE.Material[];
}

function findObjectByNameInsensitive(root: THREE.Object3D, name: string): THREE.Object3D | null {
  const exact = root.getObjectByName(name);
  if (exact) return exact;
  const wanted = new Set(extNodeNameKeys(name));
  let found: THREE.Object3D | null = null;
  root.traverse((obj) => {
    if (found) return;
    if (obj.name) {
      for (const k of extNodeNameKeys(obj.name)) {
        if (wanted.has(k)) {
          found = obj;
          return;
        }
      }
    }
    const rawName = (obj.userData as { rawName?: unknown } | undefined)?.rawName;
    if (typeof rawName === "string" && rawName) {
      for (const k of extNodeNameKeys(rawName)) {
        if (wanted.has(k)) {
          found = obj;
          return;
        }
      }
    }
  });
  return found;
}

function collectMeshesMatching(
  root: THREE.Object3D,
  nodeNames: readonly string[],
  materialNames: readonly string[],
): { mesh: THREE.Mesh; slot: number }[] {
  const results: { mesh: THREE.Mesh; slot: number }[] = [];
  const seen = new Set<string>();

  const nodeLower = new Set<string>();
  for (const n of nodeNames) for (const k of extNodeNameKeys(n)) nodeLower.add(k);
  const matLower = new Set(materialNames.map((m) => m.toLowerCase()));

  const add = (mesh: THREE.Mesh, slot: number) => {
    const key = `${mesh.uuid}:${slot}`;
    if (seen.has(key)) return;
    seen.add(key);
    results.push({ mesh, slot });
  };

  // Match explicitly named nodes (including child meshes under a named group)
  if (nodeLower.size > 0) {
    root.traverse((obj) => {
      let hit = false;
      if (obj.name) {
        for (const k of extNodeNameKeys(obj.name)) {
          if (nodeLower.has(k)) {
            hit = true;
            break;
          }
        }
      }
      if (!hit) {
        const rawName = (obj.userData as { rawName?: unknown } | undefined)?.rawName;
        if (typeof rawName === "string" && rawName) {
          for (const k of extNodeNameKeys(rawName)) {
            if (nodeLower.has(k)) {
              hit = true;
              break;
            }
          }
        }
      }
      if (!hit) return;
      obj.traverse((child) => {
        const m = child as THREE.Mesh;
        if (!m.isMesh) return;
        if (Array.isArray(m.material)) {
          for (let i = 0; i < m.material.length; i++) add(m, i);
        } else if (m.material) {
          add(m, -1);
        }
      });
    });
  }

  // Match by material name
  if (matLower.size > 0) {
    root.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (!m.isMesh) return;
      if (Array.isArray(m.material)) {
        for (let i = 0; i < m.material.length; i++) {
          const mat = m.material[i];
          if (mat?.name && matLower.has(mat.name.toLowerCase())) add(m, i);
        }
      } else if (m.material?.name && matLower.has(m.material.name.toLowerCase())) {
        add(m, -1);
      }
    });
  }

  return results;
}

/* -------------------------------------------------------------------------- */
/* Canvas 2D drawing utilities                                                */
/* -------------------------------------------------------------------------- */

function drawSevenSegmentGlyph(
  ctx: CanvasRenderingContext2D,
  ch: string,
  x: number,
  y: number,
  w: number,
  h: number,
  litColor: string,
  ghostColor: string | null,
): void {
  const segs = SEVEN_SEG_MAP[ch.toUpperCase()];
  if (segs === undefined) return;
  const th = Math.max(2, h * 0.13);
  const gap = th * 0.24;
  const mid = y + h * 0.5;
  const rects: Record<string, [number, number, number, number]> = {
    a: [x + th, y, w - 2 * th, th],
    b: [x + w - th, y + th + gap, th, h * 0.5 - th - 2 * gap],
    c: [x + w - th, mid + gap, th, h * 0.5 - th - 2 * gap],
    d: [x + th, y + h - th, w - 2 * th, th],
    e: [x, mid + gap, th, h * 0.5 - th - 2 * gap],
    f: [x, y + th + gap, th, h * 0.5 - th - 2 * gap],
    g: [x + th, mid - th * 0.5, w - 2 * th, th],
  };

  if (ghostColor) {
    ctx.fillStyle = ghostColor;
    for (const k of "abcdefg") ctx.fillRect(...rects[k]);
  }
  ctx.fillStyle = litColor;
  for (const k of segs) ctx.fillRect(...rects[k]);
}

function drawSevenSegmentString(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  w: number,
  h: number,
  litColor: string,
  ghostColor: string | null,
): void {
  if (!text) return;
  // Weight dots/colons narrower than full digits
  let units = 0;
  for (const ch of text) units += ch === "." || ch === ":" ? 0.36 : 1;
  const cellW = w / Math.max(1, units);
  let cursor = x;

  for (const ch of text) {
    if (ch === "." || ch === ":") {
      const cw = cellW * 0.36;
      const dot = Math.max(2, h * 0.13);
      ctx.fillStyle = litColor;
      if (ch === ":") {
        ctx.fillRect(cursor + (cw - dot) * 0.5, y + h * 0.28, dot, dot);
        ctx.fillRect(cursor + (cw - dot) * 0.5, y + h * 0.64, dot, dot);
      } else {
        ctx.fillRect(cursor + (cw - dot) * 0.5, y + h - dot, dot, dot);
      }
      cursor += cw;
    } else if (ch === " ") {
      cursor += cellW;
    } else if (SEVEN_SEG_MAP[ch.toUpperCase()] !== undefined) {
      drawSevenSegmentGlyph(
        ctx,
        ch,
        cursor + cellW * 0.1,
        y,
        cellW * 0.8,
        h,
        litColor,
        ghostColor,
      );
      cursor += cellW;
    } else {
      ctx.fillStyle = litColor;
      ctx.font = `bold ${Math.round(h * 0.82)}px "SF Mono", Consolas, monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(ch, cursor + cellW * 0.5, y + h * 0.54);
      cursor += cellW;
    }
  }
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function drawRadarBlips(
  ctx: CanvasRenderingContext2D,
  blips: readonly RadarBlip[] | undefined,
  cx: number,
  cy: number,
  scalePxPerM: number,
  maxRadiusPx: number,
  defaultColor: string,
): void {
  if (!blips || blips.length === 0) return;
  for (const blip of blips) {
    if (!Number.isFinite(blip.x) || !Number.isFinite(blip.z)) continue;
    const dx = blip.x * scalePxPerM;
    const dy = -blip.z * scalePxPerM;
    const distPx = Math.hypot(dx, dy);
    if (distPx > maxRadiusPx) continue;
    const bx = cx + dx;
    const by = cy + dy;
    const distM = Math.hypot(blip.x, blip.z);
    ctx.save();
    ctx.translate(bx, by);
    ctx.rotate(Number.isFinite(blip.yaw) ? blip.yaw : 0);
    ctx.fillStyle = distM < 5.5 ? "#ef4444" : distM < 11 ? "#f59e0b" : (blip.color || defaultColor);
    const bw = Math.max(5, scalePxPerM * 1.9);
    const bh = Math.max(9, scalePxPerM * 4.4);
    drawRoundedRect(ctx, -bw * 0.5, -bh * 0.5, bw, bh, 2);
    ctx.fill();
    ctx.restore();
  }
}

/* -------------------------------------------------------------------------- */
/* Scriptable display page renderers                                          */
/* -------------------------------------------------------------------------- */

function drawNavigatorDisplay(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  entry: ExtScriptableDisplayEntry,
  palette: DisplayPalette,
  t: CarTelemetry,
  frameCtx: CarExtFxFrameContext,
  tripKm: number,
): void {
  const isAndroidAuto = entry.kind === "android_auto";
  const dockW = isAndroidAuto ? Math.round(w * 0.1) : 0;
  const topH = Math.round(h * 0.14);
  const footH = Math.round(h * 0.13);

  // Background
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, w, h);

  // Android Auto left dock bar
  if (isAndroidAuto && dockW > 0) {
    ctx.fillStyle = palette.panel;
    ctx.fillRect(0, 0, dockW, h);
    ctx.fillStyle = palette.border;
    ctx.fillRect(dockW - 1, 0, 1, h);

    const icons = ["NAV", "MUS", "CAR", "SYS"];
    const step = h / (icons.length + 1);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let i = 0; i < icons.length; i++) {
      const iy = step * (i + 1);
      const active = i === 0;
      ctx.fillStyle = active ? palette.accent : palette.panelAlt;
      drawRoundedRect(ctx, dockW * 0.16, iy - dockW * 0.28, dockW * 0.68, dockW * 0.56, 6);
      ctx.fill();
      ctx.fillStyle = active ? "#081018" : palette.muted;
      ctx.font = `bold ${Math.max(8, Math.round(dockW * 0.22))}px Arial, Helvetica, sans-serif`;
      ctx.fillText(icons[i], dockW * 0.5, iy + 1);
    }
  }

  const contentX = dockW;
  const contentW = w - dockW;

  // Top navigation / status bar
  ctx.fillStyle = palette.panel;
  ctx.fillRect(contentX, 0, contentW, topH);
  ctx.fillStyle = palette.border;
  ctx.fillRect(contentX, topH - 1, contentW, 1);

  const turnNum = Number.isFinite(t.currentTurnNumber) && t.currentTurnNumber > 0 ? `T${t.currentTurnNumber}` : `S${t.currentSector || 1}`;
  const turnLabel = t.currentTurnName?.trim() ? `${turnNum} · ${t.currentTurnName}` : `${turnNum} · Track Ahead`;
  ctx.fillStyle = palette.accent;
  ctx.font = `bold ${Math.max(10, Math.round(topH * 0.48))}px Arial, Helvetica, sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(turnLabel, contentX + 10, topH * 0.52, contentW * 0.68);

  // Clock on top-right
  ctx.fillStyle = palette.text;
  ctx.font = `bold ${Math.max(10, Math.round(topH * 0.46))}px "SF Mono", Consolas, monospace`;
  ctx.textAlign = "right";
  ctx.fillText(formatClock(frameCtx.nowS), w - 10, topH * 0.52);

  // Main split: left map pane (62%), right telemetry/status card (38%)
  const bodyY = topH + 6;
  const bodyH = h - topH - footH - 12;
  const mapX = contentX + 6;
  const mapW = Math.round(contentW * 0.6) - 9;
  const sideX = mapX + mapW + 6;
  const sideW = w - sideX - 6;

  // GPS Map viewport
  ctx.save();
  drawRoundedRect(ctx, mapX, bodyY, mapW, bodyH, 8);
  ctx.fillStyle = palette.mapBg;
  ctx.fill();
  ctx.clip();

  // Subtle scrolling map grid
  const gridStep = Math.max(18, Math.round(Math.min(mapW, bodyH) * 0.16));
  const scrollOffset = ((Number.isFinite(t.trackDistanceM) ? t.trackDistanceM : 0) * 2.4) % gridStep;
  ctx.strokeStyle = palette.mapGrid;
  ctx.lineWidth = 1;
  for (let gx = mapX; gx <= mapX + mapW; gx += gridStep) {
    ctx.beginPath();
    ctx.moveTo(gx, bodyY);
    ctx.lineTo(gx, bodyY + bodyH);
    ctx.stroke();
  }
  for (let gy = bodyY - gridStep + scrollOffset; gy <= bodyY + bodyH + gridStep; gy += gridStep) {
    ctx.beginPath();
    ctx.moveTo(mapX, gy);
    ctx.lineTo(mapX + mapW, gy);
    ctx.stroke();
  }

  // Projected road ribbon curving slightly with heading error / steering
  const mapCx = mapX + mapW * 0.5;
  const carY = bodyY + bodyH * 0.68;
  const roadShift = clamp((Number.isFinite(t.lateralOffsetM) ? -t.lateralOffsetM : 0) * 2.5, -mapW * 0.25, mapW * 0.25);
  const curveShift = clamp(
    ((Number.isFinite(t.headingErrorRad) ? -t.headingErrorRad : 0) + (Number.isFinite(t.steering) ? t.steering * 0.45 : 0)) * mapW * 0.35,
    -mapW * 0.32,
    mapW * 0.32,
  );
  const roadW = Math.max(24, mapW * 0.2);

  ctx.strokeStyle = palette.mapRoad;
  ctx.lineWidth = roadW;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(mapCx + roadShift, bodyY + bodyH + 14);
  ctx.quadraticCurveTo(mapCx + roadShift, carY - bodyH * 0.18, mapCx + roadShift + curveShift, bodyY - 12);
  ctx.stroke();

  // Road centre route line
  ctx.strokeStyle = palette.accent;
  ctx.lineWidth = Math.max(3, roadW * 0.12);
  ctx.beginPath();
  ctx.moveTo(mapCx + roadShift, bodyY + bodyH + 14);
  ctx.quadraticCurveTo(mapCx + roadShift, carY - bodyH * 0.18, mapCx + roadShift + curveShift, bodyY - 12);
  ctx.stroke();

  // Radar car blips
  const radarScale = Math.min(mapW, bodyH) / 54;
  drawRadarBlips(ctx, t.radar, mapCx, carY, radarScale, Math.min(mapW, bodyH) * 0.48, palette.accent2);

  // Player heading chevron
  ctx.save();
  ctx.translate(mapCx, carY);
  const arrowR = Math.max(7, Math.min(mapW, bodyH) * 0.075);
  ctx.fillStyle = palette.accent;
  ctx.beginPath();
  ctx.moveTo(0, -arrowR * 1.25);
  ctx.lineTo(arrowR * 0.9, arrowR);
  ctx.lineTo(0, arrowR * 0.48);
  ctx.lineTo(-arrowR * 0.9, arrowR);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();

  // Speed limit / corner target speed sign badge (top-left inside map)
  const limitKmh =
    t.pit?.limiterOn || t.pitLane?.inLimitZone
      ? Math.round(t.pit?.limitKmh ?? 80)
      : Number.isFinite(t.targetCornerSpeedKmh) && t.targetCornerSpeedKmh > 20
        ? Math.min(250, Math.round(t.targetCornerSpeedKmh / 5) * 5)
        : 120;
  const badgeR = Math.max(13, Math.round(Math.min(mapW, bodyH) * 0.11));
  const badgeX = mapX + badgeR + 8;
  const badgeY = bodyY + badgeR + 8;
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.arc(badgeX, badgeY, badgeR, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#dc2626";
  ctx.lineWidth = Math.max(2.5, badgeR * 0.22);
  ctx.stroke();
  ctx.fillStyle = "#0f172a";
  ctx.font = `bold ${Math.max(9, Math.round(badgeR * 0.78))}px Arial, Helvetica, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(String(limitKmh), badgeX, badgeY + 1);

  ctx.restore();
  // Map border
  drawRoundedRect(ctx, mapX, bodyY, mapW, bodyH, 8);
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1;
  ctx.stroke();

  // Side info card
  drawRoundedRect(ctx, sideX, bodyY, sideW, bodyH, 8);
  ctx.fillStyle = palette.panel;
  ctx.fill();
  ctx.strokeStyle = palette.border;
  ctx.stroke();

  const speedKmh = Math.round(Math.max(0, Number.isFinite(t.speedKmh) ? t.speedKmh : 0));
  ctx.fillStyle = palette.text;
  ctx.font = `bold ${Math.max(20, Math.round(bodyH * 0.3))}px Arial, Helvetica, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(String(speedKmh), sideX + sideW * 0.5, bodyY + bodyH * 0.26);

  ctx.fillStyle = palette.muted;
  ctx.font = `bold ${Math.max(9, Math.round(bodyH * 0.09))}px Arial, Helvetica, sans-serif`;
  ctx.fillText("KM/H", sideX + sideW * 0.5, bodyY + bodyH * 0.45);

  // Gear pill
  const pillW = Math.min(sideW * 0.64, 58);
  const pillH = Math.max(18, bodyH * 0.19);
  drawRoundedRect(ctx, sideX + (sideW - pillW) * 0.5, bodyY + bodyH * 0.55, pillW, pillH, 5);
  ctx.fillStyle = palette.accent;
  ctx.fill();
  ctx.fillStyle = "#061018";
  ctx.font = `bold ${Math.max(11, Math.round(pillH * 0.68))}px Arial, Helvetica, sans-serif`;
  ctx.fillText(`G ${formatGear(t.gear)}`, sideX + sideW * 0.5, bodyY + bodyH * 0.55 + pillH * 0.52);

  // Track progress bar
  const progX = sideX + 8;
  const progW = sideW - 16;
  const progY = bodyY + bodyH * 0.84;
  const progH = Math.max(6, Math.round(bodyH * 0.06));
  ctx.fillStyle = palette.panelAlt;
  drawRoundedRect(ctx, progX, progY, progW, progH, 3);
  ctx.fill();
  const progress = clamp01(Number.isFinite(t.trackProgress) ? t.trackProgress : 0);
  if (progress > 0.01) {
    ctx.fillStyle = palette.ok;
    drawRoundedRect(ctx, progX, progY, Math.max(progH, progW * progress), progH, 3);
    ctx.fill();
  }
  ctx.fillStyle = palette.muted;
  ctx.font = `${Math.max(8, Math.round(bodyH * 0.075))}px "SF Mono", Consolas, monospace`;
  ctx.fillText(`LAP ${Math.max(1, t.lapCount || 1)} · ${Math.round(progress * 100)}%`, sideX + sideW * 0.5, progY - 7);

  // Bottom media / status bar
  const footY = h - footH;
  ctx.fillStyle = palette.panel;
  ctx.fillRect(contentX, footY, contentW, footH);
  ctx.fillStyle = palette.border;
  ctx.fillRect(contentX, footY, contentW, 1);

  const mediaTitle = entry.title?.trim() || (isAndroidAuto ? "Android Auto · Live Telemetry" : "Navigation · Active Route");
  ctx.fillStyle = palette.text;
  ctx.font = `bold ${Math.max(9, Math.round(footH * 0.44))}px Arial, Helvetica, sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(`♪ ${mediaTitle}`, contentX + 10, footY + footH * 0.52, contentW * 0.62);

  const fuelL = Math.max(0, Number.isFinite(t.fuelKg) ? t.fuelKg : 0) / FUEL_KG_PER_L;
  ctx.fillStyle = palette.muted;
  ctx.font = `${Math.max(8, Math.round(footH * 0.42))}px "SF Mono", Consolas, monospace`;
  ctx.textAlign = "right";
  ctx.fillText(`TRIP ${tripKm.toFixed(1)}km · ${fuelL.toFixed(0)}L`, w - 10, footY + footH * 0.52);
}

function drawRaceDashDisplay(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  palette: DisplayPalette,
  t: CarTelemetry,
  frameCtx: CarExtFxFrameContext,
  peakRpm: number,
): void {
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, w, h);

  // Top RPM bar (16 segments)
  const pad = Math.max(6, Math.round(w * 0.02));
  const ledCount = 16;
  const ledTop = pad;
  const ledH = Math.max(12, Math.round(h * 0.1));
  const ledGap = Math.max(2, Math.round(w * 0.008));
  const ledW = (w - pad * 2 - ledGap * (ledCount - 1)) / ledCount;
  const maxRpm = Math.max(7000, peakRpm);
  const rpm = Math.max(0, Number.isFinite(t.rpm) ? t.rpm : 0);
  const rpmFrac = clamp01((rpm - maxRpm * 0.45) / (maxRpm * 0.5));
  const litLeds = Math.round(rpmFrac * ledCount);
  const atShift = rpm >= maxRpm * 0.94;
  const flash = Math.floor(frameCtx.nowS * 10) % 2 === 0;

  for (let i = 0; i < ledCount; i++) {
    let color = palette.panelAlt;
    if (atShift) {
      color = flash ? "#38bdf8" : palette.panelAlt;
    } else if (i < litLeds) {
      if (i < 6) color = "#22c55e";
      else if (i < 11) color = "#facc15";
      else color = "#ef4444";
    }
    ctx.fillStyle = color;
    ctx.fillRect(pad + i * (ledW + ledGap), ledTop, ledW, ledH);
  }

  const bodyY = ledTop + ledH + pad;
  const bodyH = h - bodyY - pad;
  const colW = (w - pad * 4) / 3;

  // Left column: 2x2 Tyre temps + brake temp strips
  const leftX = pad;
  const tyreW = (colW - 6) * 0.5;
  const tyreH = (bodyH - 12) * 0.42;
  const labels = ["FL", "FR", "RL", "RR"];

  for (let i = 0; i < 4; i++) {
    const col = i & 1;
    const row = i >> 1;
    const tx = leftX + col * (tyreW + 6);
    const ty = bodyY + row * (tyreH + 12);
    const temp = Number.isFinite(t.tireTempsC?.[i]) ? t.tireTempsC[i] : 0;
    const brakeT = Number.isFinite(t.brakeTempsC?.[i]) ? t.brakeTempsC[i] : 0;

    drawRoundedRect(ctx, tx, ty, tyreW, tyreH, 5);
    ctx.fillStyle = tyreTempColour(temp, t.tireOptimalTempC);
    ctx.fill();

    ctx.fillStyle = "#080b10";
    ctx.font = `bold ${Math.max(8, Math.round(tyreH * 0.22))}px Arial, Helvetica, sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(labels[i], tx + 4, ty + 3);

    ctx.font = `bold ${Math.max(12, Math.round(tyreH * 0.44))}px Arial, Helvetica, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(`${Math.round(temp)}°`, tx + tyreW * 0.5, ty + tyreH * 0.58);

    // Brake temp thermal bar directly underneath tile
    const barY = ty + tyreH + 2;
    const barH = 6;
    ctx.fillStyle = palette.panelAlt;
    ctx.fillRect(tx, barY, tyreW, barH);
    ctx.fillStyle = brakeTempColor(brakeT);
    ctx.fillRect(tx, barY, tyreW * clamp01(brakeT / 900), barH);
  }

  // Centre column: Dominant Gear + Speed + Aero/Pit flags
  const midX = leftX + colW + pad;
  drawRoundedRect(ctx, midX, bodyY, colW, bodyH, 8);
  ctx.fillStyle = palette.panel;
  ctx.fill();
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = palette.text;
  ctx.font = `bold ${Math.max(36, Math.round(bodyH * 0.52))}px Arial, Helvetica, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(formatGear(t.gear), midX + colW * 0.5, bodyY + bodyH * 0.36);

  const speedKmh = Math.round(Math.max(0, Number.isFinite(t.speedKmh) ? t.speedKmh : 0));
  ctx.fillStyle = palette.accent2;
  ctx.font = `bold ${Math.max(14, Math.round(bodyH * 0.17))}px "SF Mono", Consolas, monospace`;
  ctx.fillText(`${speedKmh} KM/H`, midX + colW * 0.5, bodyY + bodyH * 0.72);

  // Status badge at bottom of centre column
  const pitOn = Boolean(t.pit?.limiterOn || t.pitLane?.inLimitZone);
  const drsOpen = t.activeAeroMode === "X_MODE";
  const badgeText = pitOn ? "PIT LIMIT" : drsOpen ? "DRS OPEN" : `${Math.round(rpm)} RPM`;
  const badgeBg = pitOn ? palette.warn : drsOpen ? palette.ok : palette.panelAlt;
  const badgeFg = pitOn || drsOpen ? "#080b10" : palette.muted;
  const bH = Math.max(16, Math.round(bodyH * 0.14));
  drawRoundedRect(ctx, midX + 8, bodyY + bodyH - bH - 6, colW - 16, bH, 4);
  ctx.fillStyle = badgeBg;
  ctx.fill();
  ctx.fillStyle = badgeFg;
  ctx.font = `bold ${Math.max(9, Math.round(bH * 0.62))}px Arial, Helvetica, sans-serif`;
  ctx.fillText(badgeText, midX + colW * 0.5, bodyY + bodyH - bH * 0.5 - 5);

  // Right column: Lap times, Fuel, ERS / Turbo bar
  const rightX = midX + colW + pad;
  drawRoundedRect(ctx, rightX, bodyY, colW, bodyH, 8);
  ctx.fillStyle = palette.panel;
  ctx.fill();
  ctx.strokeStyle = palette.border;
  ctx.stroke();

  const rowH = bodyH / 5;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const labelFont = `bold ${Math.max(8, Math.round(rowH * 0.32))}px Arial, Helvetica, sans-serif`;
  const valFont = `bold ${Math.max(10, Math.round(rowH * 0.44))}px "SF Mono", Consolas, monospace`;

  const rows: [string, string, string][] = [
    ["CUR", formatLapTime(t.currentLapTimeMs), palette.text],
    ["BEST", formatLapTime(t.bestLapTimeMs), palette.ok],
    ["LAST", formatLapTime(t.lastLapTimeMs), palette.muted],
    ["FUEL", `${(Math.max(0, Number.isFinite(t.fuelKg) ? t.fuelKg : 0) / FUEL_KG_PER_L).toFixed(1)} L`, palette.warn],
  ];

  for (let i = 0; i < rows.length; i++) {
    const ry = bodyY + rowH * (i + 0.52);
    ctx.fillStyle = palette.muted;
    ctx.font = labelFont;
    ctx.textAlign = "left";
    ctx.fillText(rows[i][0], rightX + 8, ry);
    ctx.fillStyle = rows[i][2];
    ctx.font = valFont;
    ctx.textAlign = "right";
    ctx.fillText(rows[i][1], rightX + colW - 8, ry);
  }

  // ERS / Turbo bar on row 5
  const barTop = bodyY + rowH * 4.18;
  const barH = Math.max(10, Math.round(rowH * 0.48));
  const useTurbo = !(t.ersBatteryPercent > 0.1) && (t.turboBoostBar > 0.01);
  const frac = useTurbo
    ? clamp01((t.turboBoostBar || 0) / 2.5)
    : clamp01((t.ersBatteryPercent || 0) / 100);
  const barLabel = useTurbo ? `BST ${(t.turboBoostBar || 0).toFixed(1)}b` : `ERS ${Math.round(t.ersBatteryPercent || 0)}%`;
  ctx.fillStyle = palette.panelAlt;
  drawRoundedRect(ctx, rightX + 8, barTop, colW - 16, barH, 3);
  ctx.fill();
  ctx.fillStyle = useTurbo ? palette.accent : "#38bdf8";
  if (frac > 0.01) {
    drawRoundedRect(ctx, rightX + 8, barTop, Math.max(6, (colW - 16) * frac), barH, 3);
    ctx.fill();
  }
  ctx.fillStyle = palette.text;
  ctx.font = `bold ${Math.max(8, Math.round(barH * 0.72))}px Arial, Helvetica, sans-serif`;
  ctx.textAlign = "center";
  ctx.fillText(barLabel, rightX + colW * 0.5, barTop + barH * 0.54);
}

function drawClockDisplay(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  palette: DisplayPalette,
  frameCtx: CarExtFxFrameContext,
  mainKm: number,
  tripKm: number,
): void {
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, w, h);

  // Subtle framed bezel
  const pad = Math.max(6, Math.round(Math.min(w, h) * 0.06));
  drawRoundedRect(ctx, pad, pad, w - pad * 2, h - pad * 2, 10);
  ctx.fillStyle = palette.panel;
  ctx.fill();
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Crisp 7-segment digital clock
  const timeStr = formatClock(frameCtx.nowS, false);
  const segW = (w - pad * 2) * 0.76;
  const segH = (h - pad * 2) * 0.44;
  drawSevenSegmentString(
    ctx,
    timeStr,
    (w - segW) * 0.5,
    pad + (h - pad * 2) * 0.14,
    segW,
    segH,
    palette.accent,
    "rgba(255,255,255,0.06)",
  );

  // Bottom strip: Ambient temp + Trip / Odo
  const ambientC = Math.round(18 + clamp(frameCtx.sunElevationDeg / 90, -0.3, 1) * 10 - clamp01(frameCtx.rainIntensity) * 5);
  const footY = pad + (h - pad * 2) * 0.8;
  ctx.fillStyle = palette.text;
  ctx.font = `bold ${Math.max(11, Math.round(h * 0.13))}px "SF Mono", Consolas, monospace`;
  ctx.textBaseline = "middle";

  ctx.textAlign = "left";
  ctx.fillText(`${ambientC}°C`, pad + 14, footY);

  ctx.fillStyle = palette.muted;
  ctx.textAlign = "right";
  ctx.fillText(`TRIP ${tripKm.toFixed(1)} · ${Math.floor(mainKm)} km`, w - pad - 14, footY);
}

function drawMirrorCameraDisplay(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  palette: DisplayPalette,
  t: CarTelemetry,
): void {
  ctx.fillStyle = palette.mapBg;
  ctx.fillRect(0, 0, w, h);

  // Perspective guide lines
  ctx.strokeStyle = t.gear < 0 ? palette.warn : palette.accent;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(w * 0.16, h * 0.94);
  ctx.lineTo(w * 0.36, h * 0.36);
  ctx.moveTo(w * 0.84, h * 0.94);
  ctx.lineTo(w * 0.64, h * 0.36);
  ctx.stroke();

  // Horizontal distance markers
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1;
  for (const frac of [0.5, 0.72]) {
    ctx.beginPath();
    ctx.moveTo(w * (0.36 - (frac - 0.36) * 0.32), h * frac);
    ctx.lineTo(w * (0.64 + (frac - 0.36) * 0.32), h * frac);
    ctx.stroke();
  }

  // Rear radar blips (inverted Z so cars behind appear above bottom edge)
  const rearBlips = t.radar?.map((b) => ({ ...b, z: -b.z }));
  drawRadarBlips(ctx, rearBlips, w * 0.5, h * 0.85, Math.min(w, h) / 40, h * 0.8, palette.accent2);

  // Top badge
  ctx.fillStyle = palette.panel;
  ctx.fillRect(0, 0, w, Math.max(20, Math.round(h * 0.14)));
  ctx.fillStyle = palette.text;
  ctx.font = `bold ${Math.max(10, Math.round(h * 0.08))}px Arial, Helvetica, sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(t.gear < 0 ? "REVERSE CAM" : "REAR MONITOR", 10, Math.max(10, h * 0.07));
  ctx.textAlign = "right";
  ctx.fillText(`${Math.round(Math.max(0, t.speedKmh || 0))} KM/H`, w - 10, Math.max(10, h * 0.07));
}

function drawCustomDisplay(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  entry: ExtScriptableDisplayEntry,
  palette: DisplayPalette,
  t: CarTelemetry,
  frameCtx: CarExtFxFrameContext,
  mainKm: number,
  tripKm: number,
  peakRpm: number,
): void {
  const widgets = entry.widgets;
  if (!widgets || widgets.length === 0) {
    drawRaceDashDisplay(ctx, w, h, palette, t, frameCtx, peakRpm);
    return;
  }

  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, w, h);

  if (entry.title) {
    ctx.fillStyle = palette.muted;
    ctx.font = `bold ${Math.max(10, Math.round(h * 0.055))}px Arial, Helvetica, sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(entry.title, 8, 5);
  }

  const refW = entry.resolution[0] > 0 ? entry.resolution[0] : w;
  const refH = entry.resolution[1] > 0 ? entry.resolution[1] : h;

  for (const widget of widgets) {
    const normalized =
      widget.x >= 0 && widget.y >= 0 && widget.w > 0 && widget.h > 0 &&
      widget.x <= 1.001 && widget.y <= 1.001 && widget.w <= 1.001 && widget.h <= 1.001;
    const wx = normalized ? widget.x * w : (widget.x / refW) * w;
    const wy = normalized ? widget.y * h : (widget.y / refH) * h;
    const ww = Math.max(16, normalized ? widget.w * w : (widget.w / refW) * w);
    const wh = Math.max(16, normalized ? widget.h * h : (widget.h / refH) * h);
    const fg = widget.color || palette.text;

    ctx.save();
    drawRoundedRect(ctx, wx, wy, ww, wh, 5);
    ctx.fillStyle = palette.panel;
    ctx.fill();
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.clip();

    const labelH = widget.label ? Math.max(10, Math.round(wh * 0.22)) : 0;
    if (widget.label) {
      ctx.fillStyle = palette.muted;
      ctx.font = `bold ${Math.max(8, Math.round(labelH * 0.72))}px Arial, Helvetica, sans-serif`;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(widget.label, wx + 6, wy + 4);
    }

    const innerY = wy + labelH;
    const innerH = Math.max(10, wh - labelH);
    const cx = wx + ww * 0.5;
    const cy = innerY + innerH * 0.52;

    switch (widget.type) {
      case "speed": {
        ctx.fillStyle = fg;
        ctx.font = `bold ${Math.max(12, Math.round(innerH * 0.6))}px "SF Mono", Consolas, monospace`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(Math.round(Math.max(0, t.speedKmh || 0))), cx, cy);
        break;
      }
      case "rpm": {
        const frac = clamp01((t.rpm || 0) / Math.max(7000, peakRpm));
        ctx.fillStyle = palette.panelAlt;
        ctx.fillRect(wx + 6, innerY + innerH * 0.58, ww - 12, Math.max(6, innerH * 0.28));
        ctx.fillStyle = frac > 0.88 ? palette.danger : widget.color || palette.accent;
        ctx.fillRect(wx + 6, innerY + innerH * 0.58, (ww - 12) * frac, Math.max(6, innerH * 0.28));
        ctx.fillStyle = fg;
        ctx.font = `bold ${Math.max(10, Math.round(innerH * 0.38))}px "SF Mono", Consolas, monospace`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(`${Math.round(Math.max(0, t.rpm || 0))}`, cx, innerY + innerH * 0.3);
        break;
      }
      case "gear": {
        ctx.fillStyle = fg;
        ctx.font = `bold ${Math.max(16, Math.round(innerH * 0.75))}px Arial, Helvetica, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(formatGear(t.gear), cx, cy);
        break;
      }
      case "time": {
        ctx.fillStyle = fg;
        ctx.font = `bold ${Math.max(10, Math.round(innerH * 0.48))}px "SF Mono", Consolas, monospace`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(formatClock(frameCtx.nowS), cx, cy);
        break;
      }
      case "lap": {
        ctx.fillStyle = fg;
        ctx.font = `bold ${Math.max(9, Math.round(innerH * 0.38))}px "SF Mono", Consolas, monospace`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(formatLapTime(t.currentLapTimeMs), cx, cy);
        break;
      }
      case "fuel": {
        const fuelL = Math.max(0, t.fuelKg || 0) / FUEL_KG_PER_L;
        ctx.fillStyle = fuelL < 8 ? palette.danger : fg;
        ctx.font = `bold ${Math.max(10, Math.round(innerH * 0.48))}px "SF Mono", Consolas, monospace`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(`${fuelL.toFixed(1)}L`, cx, cy);
        break;
      }
      case "tyres": {
        const tw = (ww - 12) * 0.5;
        const th = (innerH - 10) * 0.5;
        for (let i = 0; i < 4; i++) {
          const tx = wx + 4 + (i & 1) * (tw + 4);
          const ty = innerY + 3 + (i >> 1) * (th + 4);
          const temp = Number.isFinite(t.tireTempsC?.[i]) ? t.tireTempsC[i] : 0;
          ctx.fillStyle = tyreTempColour(temp, t.tireOptimalTempC);
          ctx.fillRect(tx, ty, tw, th);
          ctx.fillStyle = "#080b10";
          ctx.font = `bold ${Math.max(8, Math.round(th * 0.52))}px Arial, Helvetica, sans-serif`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(`${Math.round(temp)}`, tx + tw * 0.5, ty + th * 0.52);
        }
        break;
      }
      case "temps": {
        const wC = Math.round(estimateWaterTempC(t));
        const oC = Math.round(estimateOilTempC(t));
        ctx.fillStyle = fg;
        ctx.font = `bold ${Math.max(9, Math.round(innerH * 0.36))}px "SF Mono", Consolas, monospace`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(`W ${wC}°  O ${oC}°`, cx, cy);
        break;
      }
      case "map":
      case "radar": {
        ctx.fillStyle = palette.mapBg;
        ctx.fillRect(wx, innerY, ww, innerH);
        const rad = Math.min(ww, innerH) * 0.42;
        ctx.strokeStyle = palette.mapGrid;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(cx, cy, rad, 0, Math.PI * 2);
        ctx.stroke();
        drawRadarBlips(ctx, t.radar, cx, cy, rad / 25, rad, palette.accent);
        ctx.fillStyle = palette.accent;
        ctx.beginPath();
        ctx.arc(cx, cy, 3, 0, Math.PI * 2);
        ctx.fill();
        break;
      }
      case "text": {
        ctx.fillStyle = fg;
        ctx.font = `bold ${Math.max(10, Math.round(innerH * 0.42))}px Arial, Helvetica, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(widget.label || `${tripKm.toFixed(1)} / ${Math.floor(mainKm)} km`, cx, cy);
        break;
      }
    }

    ctx.restore();
  }
}

/* -------------------------------------------------------------------------- */
/* Internal runtime record types                                              */
/* -------------------------------------------------------------------------- */

interface LiveOdometer {
  entry: ExtOdometerEntry;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
  colorCss: string;
  shownText: string | null;
  lastDrawS: number;
}

interface LiveIndicator {
  entry: ExtDashboardIndicatorEntry;
  bindings: MeshMaterialBinding[];
  baseColor: THREE.Color;
  intensity: number;
}

interface LiveNeedle {
  kind: NonNullable<ExtInstrumentsConfig["needles"]>[number]["kind"];
  node: THREE.Object3D;
  restQuat: THREE.Quaternion;
  axis: THREE.Vector3;
  minValue: number;
  maxValue: number;
  minAngleDeg: number;
  maxAngleDeg: number;
  tachoState: ImpulseTachoState;
}

interface LiveDisplay {
  entry: ExtScriptableDisplayEntry;
  palette: DisplayPalette;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
  lastDrawS: number;
}

/* -------------------------------------------------------------------------- */
/* CarExtDisplays controller                                                  */
/* -------------------------------------------------------------------------- */

export class CarExtDisplays {
  readonly found: boolean;

  private readonly opponent: boolean;
  private readonly hasOdometerConfig: boolean;
  private readonly odometers: LiveOdometer[] = [];
  private readonly indicators: LiveIndicator[] = [];
  private readonly needles: LiveNeedle[] = [];
  private readonly displays: LiveDisplay[] = [];
  /** Lets the screens' glow go from the cabin's backlight (cabin-backlight.ts) */
  private readonly unlit: (() => void)[] = [];
  private readonly mirrorOverrides: readonly ExtMirrorConfigEntry[];
  private readonly audioTweaks: ExtAudioConfig | null;

  private readonly useDriveshaftSpeedo: boolean;
  private readonly useImpulseTacho: boolean;

  private mainKm = 0;
  private tripKm = 0;
  private wheelRadiusM = DEFAULT_WHEEL_RADIUS_M;
  private peakRpmSeen = 8500;

  // Disposal tracking
  private readonly savedMaterials = new Map<string, SavedMeshMaterial>();
  private readonly clonedMaterials: THREE.Material[] = [];
  private readonly ownedTextures: THREE.CanvasTexture[] = [];
  private readonly createdMeshes: THREE.Mesh[] = [];
  private readonly deltaQuat = new THREE.Quaternion();
  private disposed = false;

  constructor(root: THREE.Object3D, extFx: CarExtFx, opts?: { opponent?: boolean }) {
    this.opponent = Boolean(opts?.opponent);
    this.mirrorOverrides = extFx.mirrors ? extFx.mirrors.map((m) => ({ ...m })) : [];
    this.audioTweaks = extFx.audio ? { ...extFx.audio } : null;
    this.useDriveshaftSpeedo = Boolean(extFx.instruments?.useDriveshaftSpeedo);
    this.useImpulseTacho = Boolean(extFx.instruments?.useImpulseTacho);

    const odoList = extFx.odometers ?? [];
    this.hasOdometerConfig = odoList.length > 0;
    for (const odo of odoList) {
      if (odo.kind === "main" && odo.initialKm !== undefined && Number.isFinite(odo.initialKm) && this.mainKm === 0) {
        this.mainKm = Math.max(0, odo.initialKm);
      } else if (odo.kind === "trip" && odo.initialKm !== undefined && Number.isFinite(odo.initialKm) && this.tripKm === 0) {
        this.tripKm = Math.max(0, odo.initialKm);
      }
    }

    if (!this.opponent) {
      this.initInstruments(root, extFx.instruments);
      if (typeof document !== "undefined") {
        this.initOdometers(root, odoList);
        this.initDisplays(root, extFx.displays ?? []);
      }
    }

    this.found =
      this.hasOdometerConfig ||
      this.odometers.length > 0 ||
      this.indicators.length > 0 ||
      this.needles.length > 0 ||
      this.displays.length > 0 ||
      this.mirrorOverrides.length > 0 ||
      this.audioTweaks !== null;
  }

  getMirrorOverrides(): readonly ExtMirrorConfigEntry[] {
    return this.mirrorOverrides;
  }

  getAudioTweaks(): ExtAudioConfig | null {
    return this.audioTweaks;
  }

  getOdometerKm(): { mainKm: number; tripKm: number } {
    return { mainKm: this.mainKm, tripKm: this.tripKm };
  }

  resetTripOdometer(): void {
    this.tripKm = 0;
    for (const odo of this.odometers) {
      if (odo.entry.kind === "trip") odo.shownText = null;
    }
  }

  update(telemetry: CarTelemetry, ctx: CarExtFxFrameContext): void {
    if (this.disposed) return;

    const dtS = Number.isFinite(ctx.dtS) && ctx.dtS > 0 ? ctx.dtS : 0;

    // 1. Distance integration for main & trip odometers (works in headless & browser)
    if (dtS > 0 && Number.isFinite(telemetry.speedMs)) {
      const deltaKm = (Math.abs(telemetry.speedMs) * dtS) / 1000;
      this.mainKm += deltaKm;
      this.tripKm += deltaKm;
    }

    if (this.opponent || ctx.opponent) return;

    // Track peak RPM smoothly for adaptive shift bar scaling on race dashes
    if (Number.isFinite(telemetry.rpm) && telemetry.rpm > this.peakRpmSeen) {
      this.peakRpmSeen = Math.min(22000, telemetry.rpm);
    }

    // Calibrate effective tyre rolling radius gently during clean, low-slip rolling
    if (
      this.useDriveshaftSpeedo &&
      telemetry.driveshaftRadS !== undefined &&
      Number.isFinite(telemetry.driveshaftRadS) &&
      Math.abs(telemetry.driveshaftRadS) > 12 &&
      Number.isFinite(telemetry.speedMs) &&
      Math.abs(telemetry.speedMs) > 6
    ) {
      const slips = telemetry.wheelSlipRatios;
      let maxSlip = 0;
      if (slips) {
        for (let i = 0; i < slips.length; i++) {
          const a = Math.abs(slips[i]);
          if (a > maxSlip) maxSlip = a;
        }
      }
      if (maxSlip < 0.03) {
        const measuredR = Math.abs(telemetry.speedMs) / Math.abs(telemetry.driveshaftRadS);
        if (measuredR >= 0.24 && measuredR <= 0.42) {
          this.wheelRadiusM += (measuredR - this.wheelRadiusM) * Math.min(1, dtS * 2);
        }
      }
    }

    // 2. Odometer canvas readouts (redrawn only on text change, max ~10 Hz)
    for (const odo of this.odometers) {
      if (ctx.nowS - odo.lastDrawS < ODOMETER_REDRAW_INTERVAL_S && ctx.nowS >= odo.lastDrawS) continue;
      const kmVal = odo.entry.kind === "trip" ? this.tripKm : this.mainKm;
      const text = formatOdometerText(kmVal, odo.entry.units ?? "km", odo.entry.digits, odo.entry.kind === "trip");
      if (text === odo.shownText) continue;
      odo.shownText = text;
      odo.lastDrawS = ctx.nowS;
      this.drawOdometer(odo, text);
      odo.texture.needsUpdate = true;
    }

    // 3. Dashboard warning indicators (at their intensity in daylight, dimmed at night with the cabin's screens)
    const backlight = cabinBacklight();
    for (const ind of this.indicators) {
      const raw = evaluateExtSignal(ind.entry.source, telemetry, ctx, { invert: ind.entry.invert });
      const gate = evalBlinkGate(ctx.nowS, ind.entry.blinkHz ?? 0);
      const level = raw * gate;
      for (const b of ind.bindings) {
        if (level > 1e-4) {
          b.material.emissive.copy(ind.baseColor);
          b.material.emissiveIntensity = level * ind.intensity * backlight;
        } else {
          b.material.emissive.setRGB(0, 0, 0);
          b.material.emissiveIntensity = 0;
        }
      }
    }

    // 4. Analog instrument needles
    for (const needle of this.needles) {
      const val = this.sampleNeedleValue(needle, telemetry, dtS);
      const angleRad = computeNeedleAngleRad(
        val,
        needle.minValue,
        needle.maxValue,
        needle.minAngleDeg,
        needle.maxAngleDeg,
      );
      this.deltaQuat.setFromAxisAngle(needle.axis, angleRad);
      needle.node.quaternion.copy(needle.restQuat).multiply(this.deltaQuat);
    }

    // 5. Scriptable / navigator / race-dash cockpit displays (~14 Hz)
    for (const disp of this.displays) {
      if (ctx.nowS - disp.lastDrawS < DISPLAY_REDRAW_INTERVAL_S && ctx.nowS >= disp.lastDrawS) continue;
      disp.lastDrawS = ctx.nowS;
      this.drawDisplay(disp, telemetry, ctx);
      disp.texture.needsUpdate = true;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    // Restore original needle poses
    for (const needle of this.needles) {
      needle.node.quaternion.copy(needle.restQuat);
    }

    for (const unlit of this.unlit) unlit();
    this.unlit.length = 0;

    // Restore original mesh materials
    for (const saved of this.savedMaterials.values()) {
      saved.mesh.material = saved.original;
    }
    this.savedMaterials.clear();

    // Remove and dispose generated floating quads
    for (const mesh of this.createdMeshes) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
    }
    this.createdMeshes.length = 0;

    // Dispose cloned materials and canvas textures
    for (const mat of this.clonedMaterials) mat.dispose();
    this.clonedMaterials.length = 0;

    for (const tex of this.ownedTextures) tex.dispose();
    this.ownedTextures.length = 0;

    this.odometers.length = 0;
    this.indicators.length = 0;
    this.needles.length = 0;
    this.displays.length = 0;
  }

  /* ------------------------------------------------------------------------ */
  /* Initialization helpers                                                   */
  /* ------------------------------------------------------------------------ */

  /** Returns all per-rig cloned materials owned by this controller (so skin slots preserve them in place) */
  getOwnedMaterials(): ReadonlySet<THREE.Material> {
    return new Set(this.clonedMaterials);
  }

  private cloneMeshMaterial(mesh: THREE.Mesh, slot: number): THREE.MeshStandardMaterial {
    if (!this.savedMaterials.has(mesh.uuid)) {
      this.savedMaterials.set(mesh.uuid, {
        mesh,
        original: Array.isArray(mesh.material) ? mesh.material.slice() : mesh.material,
      });
    }

    const src = slot >= 0 && Array.isArray(mesh.material) ? mesh.material[slot] : (mesh.material as THREE.Material);
    let cloned: THREE.MeshStandardMaterial;
    if ((src as THREE.MeshStandardMaterial)?.isMeshStandardMaterial) {
      cloned = (src as THREE.MeshStandardMaterial).clone();
    } else {
      cloned = new THREE.MeshStandardMaterial({
        name: src?.name || "ext_display_mat",
        color: new THREE.Color(0.02, 0.02, 0.025),
        roughness: 0.2,
        metalness: 0,
      });
    }

    if (slot >= 0 && Array.isArray(mesh.material)) {
      const next = mesh.material.slice();
      next[slot] = cloned;
      mesh.material = next;
    } else {
      mesh.material = cloned;
    }

    this.clonedMaterials.push(cloned);
    return cloned;
  }

  private initInstruments(root: THREE.Object3D, config: ExtInstrumentsConfig | undefined): void {
    if (!config) return;

    // Dashboard warning indicators
    for (const entry of config.indicators ?? []) {
      const nodes = entry.node ? [entry.node] : [];
      const mats = entry.material ? [entry.material] : [];
      if (nodes.length === 0 && mats.length === 0) continue;

      const targets = collectMeshesMatching(root, nodes, mats);
      if (targets.length === 0) continue;

      const bindings: MeshMaterialBinding[] = [];
      for (const { mesh, slot } of targets) {
        const mat = this.cloneMeshMaterial(mesh, slot);
        mat.emissive.setRGB(0, 0, 0);
        mat.emissiveIntensity = 0;
        bindings.push({ mesh, slot, material: mat });
      }

      const [r, g, b] = entry.color;
      const peak = Math.max(1, r, g, b);
      const baseColor = new THREE.Color().setRGB(r / peak, g / peak, b / peak, THREE.SRGBColorSpace);
      const intensity = (entry.intensity ?? 2.0) * peak;

      this.indicators.push({ entry, bindings, baseColor, intensity });
    }

    // Analog instrument needles
    for (const n of config.needles ?? []) {
      const node = findObjectByNameInsensitive(root, n.node);
      if (!node) continue;
      const axis = new THREE.Vector3(n.axis[0], n.axis[1], n.axis[2]);
      if (axis.lengthSq() < 1e-8) axis.set(0, 0, 1);
      else axis.normalize();

      this.needles.push({
        kind: n.kind,
        node,
        restQuat: node.quaternion.clone(),
        axis,
        minValue: n.minValue,
        maxValue: n.maxValue,
        minAngleDeg: n.minAngleDeg,
        maxAngleDeg: n.maxAngleDeg,
        tachoState: {
          initialized: false,
          accumS: 0,
          latchedRpm: 0,
          needleRpm: 0,
          needleVel: 0,
        },
      });
    }
  }

  private initOdometers(root: THREE.Object3D, entries: readonly ExtOdometerEntry[]): void {
    for (const entry of entries) {
      const canvas = document.createElement("canvas");
      canvas.width = 512;
      canvas.height = 128;
      const ctx = canvas.getContext("2d");
      if (!ctx) continue;

      const texture = new THREE.CanvasTexture(canvas);
      texture.flipY = false;
      texture.colorSpace = THREE.NoColorSpace;
      texture.generateMipmaps = false;
      texture.minFilter = THREE.LinearFilter;
      texture.premultiplyAlpha = true;

      let bound = false;
      if (entry.node) {
        const targets = collectMeshesMatching(root, [entry.node], [entry.node]);
        if (targets.length > 0) {
          for (const { mesh, slot } of targets) {
            const mat = this.cloneMeshMaterial(mesh, slot);
            mat.map = null;
            mat.color.setRGB(0.015, 0.015, 0.02);
            mat.roughness = 0.2;
            mat.metalness = 0;
            mat.emissive.set(0xffffff);
            mat.emissiveMap = texture;
            mat.defines = { ...mat.defines, DECODE_VIDEO_TEXTURE_EMISSIVE: "" };
            mat.needsUpdate = true;
            // 1.65 in daylight, dimmed at night with the cabin's other screens
            this.unlit.push(backlit(mat, 1.65));
          }
          bound = true;
        }
      }

      // Fallback floating quad placed at `position` under BODY or STEER
      if (!bound && entry.position) {
        const host =
          findObjectByNameInsensitive(root, entry.attach) ??
          findObjectByNameInsensitive(root, "BODY") ??
          root;
        const heightM = entry.sizeM && entry.sizeM > 0 ? entry.sizeM : 0.018;
        const widthM = heightM * 4.0;
        const mat = new THREE.MeshBasicMaterial({
          map: texture,
          transparent: true,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        });
        // MeshBasicMaterial displays sRGB canvas directly cleanly
        texture.colorSpace = THREE.SRGBColorSpace;
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(widthM, heightM), mat);
        mesh.name = `EXT_ODOMETER_${entry.kind.toUpperCase()}`;
        mesh.rotation.y = Math.PI;
        mesh.position.set(entry.position[0], entry.position[1], entry.position[2] - ODOMETER_LIFT_M);
        mesh.renderOrder = 2;
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        host.add(mesh);
        this.createdMeshes.push(mesh);
        this.clonedMaterials.push(mat);
        bound = true;
      }

      if (!bound) {
        texture.dispose();
        continue;
      }

      this.ownedTextures.push(texture);
      const colorCss = rgb3ToCss(entry.color, entry.kind === "trip" ? "#7dd3fc" : "#fbbf24");
      const live: LiveOdometer = {
        entry,
        canvas,
        ctx,
        texture,
        colorCss,
        shownText: null,
        lastDrawS: -Infinity,
      };
      const initVal = entry.kind === "trip" ? this.tripKm : this.mainKm;
      const initText = formatOdometerText(initVal, entry.units ?? "km", entry.digits, entry.kind === "trip");
      live.shownText = initText;
      this.drawOdometer(live, initText);
      texture.needsUpdate = true;
      this.odometers.push(live);
    }
  }

  private initDisplays(root: THREE.Object3D, entries: readonly ExtScriptableDisplayEntry[]): void {
    for (const entry of entries) {
      const targets = collectMeshesMatching(root, entry.nodes ?? [], entry.materials ?? []);
      if (targets.length === 0) continue;

      const reqW = entry.resolution?.[0] ?? 512;
      const reqH = entry.resolution?.[1] ?? 256;
      const w = Math.round(clamp(reqW, 128, 1024));
      const h = Math.round(clamp(reqH, 64, 1024));

      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { alpha: false });
      if (!ctx) continue;

      const texture = new THREE.CanvasTexture(canvas);
      texture.flipY = false;
      texture.colorSpace = THREE.NoColorSpace;
      texture.generateMipmaps = false;
      texture.minFilter = THREE.LinearFilter;
      texture.premultiplyAlpha = true;

      for (const { mesh, slot } of targets) {
        const mat = this.cloneMeshMaterial(mesh, slot);
        mat.map = null;
        mat.color.setRGB(0.02, 0.02, 0.025);
        mat.roughness = 0.16;
        mat.metalness = 0;
        mat.emissive.set(0xffffff);
        mat.emissiveMap = texture;
        mat.defines = { ...mat.defines, DECODE_VIDEO_TEXTURE_EMISSIVE: "" };
        mat.needsUpdate = true;
        // 1.6 in daylight, dimmed at night with the cabin's other screens
        this.unlit.push(backlit(mat, 1.6));
      }

      this.ownedTextures.push(texture);
      const themeKey: DisplayThemeKey = entry.theme ?? (entry.kind === "race_dash" || entry.kind === "telemetry" ? "racing" : "dark");
      const palette = DISPLAY_THEMES[themeKey] ?? DISPLAY_THEMES.dark;

      ctx.fillStyle = palette.bg;
      ctx.fillRect(0, 0, w, h);
      texture.needsUpdate = true;

      this.displays.push({
        entry,
        palette,
        canvas,
        ctx,
        texture,
        lastDrawS: -Infinity,
      });
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Runtime sampling & drawing                                               */
  /* ------------------------------------------------------------------------ */

  private sampleNeedleValue(needle: LiveNeedle, telemetry: CarTelemetry, dtS: number): number {
    switch (needle.kind) {
      case "speed":
        return this.useDriveshaftSpeedo
          ? computeDriveshaftSpeedKmh(telemetry, this.wheelRadiusM)
          : Math.max(0, Number.isFinite(telemetry.speedKmh) ? telemetry.speedKmh : 0);
      case "rpm": {
        const raw = Math.max(0, Number.isFinite(telemetry.rpm) ? telemetry.rpm : 0);
        return this.useImpulseTacho ? stepImpulseTachoState(needle.tachoState, raw, dtS) : raw;
      }
      case "fuel": {
        const kg = Math.max(0, Number.isFinite(telemetry.fuelKg) ? telemetry.fuelKg : 0);
        return needle.maxValue <= 1.05 ? clamp01(kg / 60) : kg / FUEL_KG_PER_L;
      }
      case "water_temp":
        return estimateWaterTempC(telemetry);
      case "oil_temp":
        return estimateOilTempC(telemetry);
      case "turbo":
        return Math.max(0, Number.isFinite(telemetry.turboBoostBar) ? telemetry.turboBoostBar : 0);
      case "gear":
        return Number.isFinite(telemetry.gear) ? telemetry.gear : 0;
    }
  }

  private drawOdometer(odo: LiveOdometer, text: string): void {
    const { ctx, canvas, entry, colorCss } = odo;
    const { width: w, height: h } = canvas;

    ctx.fillStyle = "#06080c";
    ctx.fillRect(0, 0, w, h);

    // Subtle LCD bezel line
    ctx.strokeStyle = "#18202c";
    ctx.lineWidth = 3;
    ctx.strokeRect(4, 4, w - 8, h - 8);

    // Kind tag & unit label on right side
    const unit = (entry.units ?? "km").toUpperCase();
    const tag = entry.kind === "trip" ? "TRIP" : "ODO";
    const rightColW = w * 0.19;
    const segW = w - rightColW - 28;
    const segH = h * 0.68;

    drawSevenSegmentString(ctx, text, 14, (h - segH) * 0.5, segW, segH, colorCss, "rgba(255,255,255,0.06)");

    ctx.fillStyle = colorCss;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.font = `bold ${Math.round(h * 0.22)}px "SF Mono", Consolas, monospace`;
    ctx.fillText(tag, w - 14, h * 0.34);
    ctx.globalAlpha = 0.75;
    ctx.font = `bold ${Math.round(h * 0.2)}px Arial, Helvetica, sans-serif`;
    ctx.fillText(unit, w - 14, h * 0.68);
    ctx.globalAlpha = 1;
  }

  private drawDisplay(disp: LiveDisplay, telemetry: CarTelemetry, frameCtx: CarExtFxFrameContext): void {
    const { ctx, canvas, entry, palette } = disp;
    const { width: w, height: h } = canvas;

    switch (entry.kind) {
      case "navigator":
      case "android_auto":
        drawNavigatorDisplay(ctx, w, h, entry, palette, telemetry, frameCtx, this.tripKm);
        break;
      case "race_dash":
      case "telemetry":
        drawRaceDashDisplay(ctx, w, h, palette, telemetry, frameCtx, this.peakRpmSeen);
        break;
      case "clock":
        drawClockDisplay(ctx, w, h, palette, frameCtx, this.mainKm, this.tripKm);
        break;
      case "mirror_camera":
        drawMirrorCameraDisplay(ctx, w, h, palette, telemetry);
        break;
      case "custom":
        drawCustomDisplay(ctx, w, h, entry, palette, telemetry, frameCtx, this.mainKm, this.tripKm, this.peakRpmSeen);
        break;
    }
  }
}
