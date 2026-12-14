import * as THREE from "three";
import type { CarTelemetry } from "@/types/f1";
import { planarUvGeometry } from "./planar-uv";
import { backlit } from "./cabin-backlight";
import { revLedBand, revLeds, revRangeFor, type RevLedBand } from "@/lib/sim/rev-range";
import {
  steeringAeroBanner,
  tyreTempColour,
  WheelPopupTracker,
  type WheelPopupAccent,
  type WheelPresetNotice,
  type WheelSettingPopup,
} from "./steering-display-state";
import { mobileClassGpu } from "@/lib/vr/headset";

/**
 * Steering-wheel screen for the LC26 GLB.
 *
 * The display is the `INT_DISPLAY` primitive under `STEER_BASE`: a flat 2-triangle quad facing the driver
 * (normal -Z in model space), 94 mm x 55 mm (aspect ~1.72). Its UVs run 0.04..0.96 x 0.23..0.77 of the unit
 * square, which is only a sub-rectangle of the texture, so the mesh gets its own UV set (the GLB position and
 * index buffers are shared, not copied) that maps the canvas content box onto the quad:
 *   - canvas x grows toward the driver's right (model -X), canvas y grows downward (flipY texture, v = 1 at top)
 *   - the 512x256 canvas holds a 440x256 content box (aspect 1.72) centred horizontally, so nothing is stretched
 */

const CANVAS_W = 512;
const CANVAS_H = 256;
/** Content box in canvas pixels; the UVs map this box onto the display quad */
const BOX_X = 36;
const BOX_W = 440;
const REDRAW_INTERVAL_MS = 1000 / 30;
/**
 * On phones and tablets (the phone profile) 15 Hz: each redraw is a canvas upload inside the frame, which costs a
 * phone more than the screen's own rate shows
 */
const TOUCH_REDRAW_INTERVAL_MS = 1000 / 15;

const LED_COUNT = 15;
const LED_GAP = 4;
const LED_TOP = 6;
const LED_H = 24;

const COLOR_BG = "#000000";
const COLOR_LED_OFF = "#16191e";
const COLOR_LED_BLUE = "#2f7bff";
/** The wheel's LED colour for each band the HUD lights its shift lights in */
const LED_BAND_COLOR: Record<RevLedBand, string> = {
  green: "#22ff55",
  yellow: "#ffd21f",
  red: "#ff2b2b",
  shift: COLOR_LED_BLUE,
};
const COLOR_TEXT = "#f4f6f8";
const COLOR_TEXT_DIM = "#7d8794";
const COLOR_SLOWER = "#ff3b3b";
const COLOR_FASTER = "#36ff7a";
const COLOR_TYRE_LABEL = "#0b0d10";
const COLOR_AERO_IDLE_BG = "#16191e";
const COLOR_AERO_IDLE_FG = "#6c7684";
const COLOR_AERO_ARMED_BG = "#f0cc1a";
const COLOR_AERO_OPEN_BG = "#24e05a";
const COLOR_AERO_QUEUED_BG = "#2892ff";
const COLOR_AERO_ACTIVE_FG = "#090c10";
const COLOR_POPUP_BG = "#10141b";
const POPUP_ACCENT_COLOR: Record<WheelPopupAccent, string> = {
  chalk: "#f4f6f8",
  info: "#38a3ff",
  warn: "#f0cc1a",
  ok: "#2ee06b",
};

const TYRE_NAMES = ["FL", "FR", "RL", "RR"] as const;

const FONT_GEAR = "bold 164px Arial, Helvetica, sans-serif";
const FONT_GEAR_FULL = "bold 190px Arial, Helvetica, sans-serif";
const FONT_AERO = "bold 24px Arial, Helvetica, sans-serif";
const FONT_SPEED = "bold 78px Arial, Helvetica, sans-serif";
const FONT_UNIT = "18px Arial, Helvetica, sans-serif";
const FONT_LAP = "bold 26px Arial, Helvetica, sans-serif";
const FONT_DELTA = "bold 30px Arial, Helvetica, sans-serif";
const FONT_TYRE = "bold 30px Arial, Helvetica, sans-serif";
const FONT_TYRE_LABEL = "bold 13px Arial, Helvetica, sans-serif";
const FONT_POPUP_TITLE = "bold 28px Arial, Helvetica, sans-serif";
const FONT_POPUP_VALUE = "bold 92px Arial, Helvetica, sans-serif";
const FONT_POPUP_VALUE_SM = "bold 62px Arial, Helvetica, sans-serif";
const FONT_POPUP_DETAIL = "bold 22px Arial, Helvetica, sans-serif";

const DISPLAY_MATERIAL = "INT_DISPLAY";

type ScreenInput = Pick<
  CarTelemetry,
  "rpm" | "gear" | "speedKmh" | "currentLapTimeMs" | "tireTempsC" | "tireOptimalTempC" | "activeAeroMode" | "overtakingRules" | "runId" | "liveTuner" | "f12026"
>;
const BLANK_SCREEN: ScreenInput = {
  rpm: 0,
  gear: 0,
  speedKmh: 0,
  currentLapTimeMs: 0,
  tireTempsC: [0, 0, 0, 0],
  activeAeroMode: "Z_MODE",
};

function formatLap(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "--:--.---";
  const total = Math.floor(ms);
  const min = Math.floor(total / 60000);
  const sec = Math.floor(total / 1000) % 60;
  const milli = total % 1000;
  return `${min}:${sec < 10 ? "0" : ""}${sec}.${milli < 100 ? (milli < 10 ? "00" : "0") : ""}${milli}`;
}

/**
 * The display mesh with its own UVs onto the canvas' display box (driver's left is model +X: u runs from xMax). With
 * `keepAspect` the box keeps its proportions on a screen of another shape: a squarer screen shows the canvas' black
 * above and below it (the texture clamps at its edges), a wider one beside it
 */
function buildDisplayGeometry(src: THREE.BufferGeometry, keepAspect = false): THREE.BufferGeometry | null {
  return planarUvGeometry(src, {
    flipX: true,
    map: (u, v, w, h) => {
      if (!keepAspect) return [(BOX_X + u * BOX_W) / CANVAS_W, v];
      const k = w / h / (BOX_W / CANVAS_H);
      const bu = k > 1 ? 0.5 + (u - 0.5) * k : u;
      const bv = k < 1 ? 0.5 + (v - 0.5) / k : v;
      return [(BOX_X + bu * BOX_W) / CANVAS_W, bv];
    },
  });
}

/** Where a wheel's screen is, for a model whose screen is not an `INT_DISPLAY` mesh */
export interface WheelScreenSpec {
  /** The screen's material, under the steering wheel */
  material: string;
  /** Keep the page's proportions on the screen (for a screen not of the LC26's 1.72 : 1) */
  keepAspect?: boolean;
}

/**
 * Steering-wheel LCD: a 512x256 canvas drawn at <= 30 Hz and used as the emissive map of a cloned INT_DISPLAY
 * material. Create one per car (the GLB template's materials and geometry are shared between clones).
 */
export class SteeringWheelDisplay {
  readonly found: boolean;

  private readonly mesh: THREE.Mesh | null = null;
  private readonly originalMaterial: THREE.Material | null = null;
  private readonly originalGeometry: THREE.BufferGeometry | null = null;
  private readonly ownGeometry: THREE.BufferGeometry | null = null;
  private readonly ownMaterial: THREE.MeshStandardMaterial | null = null;
  /** Lets the screen's glow go from the cabin's backlight (cabin-backlight.ts) */
  private unlit: (() => void) | null = null;
  private readonly canvas: HTMLCanvasElement | null = null;
  private readonly ctx: CanvasRenderingContext2D | null = null;
  private readonly texture: THREE.CanvasTexture | null = null;
  private lastDrawMs = -Infinity;
  private readonly redrawIntervalMs = typeof window !== "undefined" && mobileClassGpu() ? TOUCH_REDRAW_INTERVAL_MS : REDRAW_INTERVAL_MS;
  /** What the screen shows now: a redraw that would show the same is skipped, upload and all */
  private shown = "";
  /** The LED bar's first LED and shift point (rpm); unset, the bar follows `revRangeFor` the telemetry's car, as the HUD */
  private readonly revRange: readonly [number, number] | null;
  private readonly popups = new WheelPopupTracker();

  constructor(steerRoot: THREE.Object3D, revRange?: readonly [number, number], screen?: WheelScreenSpec) {
    this.revRange = revRange ?? null;
    const materialName = screen?.material ?? DISPLAY_MATERIAL;
    let target: THREE.Mesh | null = null;
    steerRoot.traverse((obj) => {
      if (target) return;
      const m = obj as THREE.Mesh;
      if (!m.isMesh || Array.isArray(m.material)) return;
      if (m.material.name === materialName) target = m;
    });

    const mesh = target as THREE.Mesh | null;
    const src = mesh?.material as THREE.MeshStandardMaterial | undefined;
    const srcGeo = mesh?.geometry as THREE.BufferGeometry | undefined;
    const ownGeo = mesh && srcGeo ? buildDisplayGeometry(srcGeo, screen?.keepAspect) : null;
    if (!mesh || !src || !srcGeo || !ownGeo || !src.isMeshStandardMaterial) {
      this.found = false;
      return;
    }

    this.found = true;
    this.mesh = mesh;
    this.originalMaterial = src;
    this.originalGeometry = srcGeo;
    this.ownGeometry = ownGeo;

    this.canvas = document.createElement("canvas");
    this.canvas.width = CANVAS_W;
    this.canvas.height = CANVAS_H;
    this.ctx = this.canvas.getContext("2d", { alpha: false });

    // Uploaded as a plain (linear-format) premultiplied texture: an sRGB-format upload of a canvas leaves the
    // browser's GPU copy path and cost ~4.5 ms per 30 Hz redraw. The sRGB decode happens in the shader instead
    // (DECODE_VIDEO_TEXTURE_EMISSIVE below), so the colours are unchanged.
    const tex = new THREE.CanvasTexture(this.canvas);
    tex.colorSpace = THREE.NoColorSpace;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.premultiplyAlpha = true;
    this.texture = tex;

    // Clone so the shared template material (and every other car's wheel) keeps its dark base
    const mat = src.clone();
    // A screen borrowed from a generic material (a ported body's `light_004`) is named as a dash, so the headlights,
    // which light the models' generic light materials, leave it alone, and darkened so sunlight never washes out the LCD
    if (screen) {
      mat.name = "wheel_display";
      mat.map = null;
      mat.color.setRGB(0.02, 0.02, 0.025);
      mat.roughness = 0.18;
      mat.metalness = 0;
    }
    mat.emissive.set(0xffffff);
    mat.emissiveMap = tex;
    mat.defines = { ...mat.defines, DECODE_VIDEO_TEXTURE_EMISSIVE: "" };
    mat.needsUpdate = true;
    this.ownMaterial = mat;
    // 1.6 in daylight, dimmed at night with the cabin's other screens
    this.unlit = backlit(mat, 1.6);

    mesh.geometry = ownGeo;
    mesh.material = mat;
    this.draw(BLANK_SCREEN, 0, null, null);
    this.shown = this.screenKey(BLANK_SCREEN, 0, null, null);
    tex.needsUpdate = true;
  }

  /**
   * Redraws at most 30 Hz (15 on touch screens), and only when something it shows changed; the texture is only flagged
   * for upload when the canvas was redrawn
   */
  update(t: CarTelemetry, nowMs: number, extra?: { deltaMs?: number | null; presetNotice?: WheelPresetNotice | null }): void {
    if (!this.found || !this.ctx || !this.texture) return;
    if (nowMs - this.lastDrawMs < this.redrawIntervalMs && nowMs >= this.lastDrawMs) return;
    this.lastDrawMs = nowMs;
    const popup = this.popups.observe(t, nowMs, extra?.presetNotice);
    const deltaMs = extra?.deltaMs ?? null;
    const key = this.screenKey(t, nowMs, deltaMs, popup);
    if (key === this.shown) return;
    this.shown = key;
    this.draw(t, nowMs, deltaMs, popup);
    this.texture.needsUpdate = true;
  }

  /** Everything `draw` puts on the screen, as text */
  private screenKey(t: ScreenInput, nowMs: number, deltaMs: number | null, popup: WheelSettingPopup | null): string {
    const { lit, atShift } = revLeds(t.rpm, this.revRange ?? revRangeFor(t.f12026?.carId), LED_COUNT);
    const leds = atShift ? (Math.floor(nowMs / 100) % 2 === 0 ? "S" : "s") : String(lit);
    // A setting's popup covers everything but the LEDs
    if (popup) return `${leds}|P|${popup.title}|${popup.value}|${popup.detail ?? ""}|${popup.accent}`;
    const aero = steeringAeroBanner(t);
    const temps = t.tireTempsC.map((c) => (Number.isFinite(c) ? Math.round(c) : 0)).join(",");
    const speed = Number.isFinite(t.speedKmh) ? Math.round(t.speedKmh) : 0;
    const delta = deltaMs === null || !Number.isFinite(deltaMs) ? "-" : (deltaMs / 1000).toFixed(3);
    const aeroKey = aero ? `${aero.state}:${aero.label}` : "-";
    return `${leds}|${temps}|${t.tireOptimalTempC ?? "-"}|${t.gear}|${aeroKey}|${speed}|${formatLap(t.currentLapTimeMs)}|${delta}`;
  }

  dispose(): void {
    if (!this.found || !this.mesh) return;
    if (this.originalMaterial) this.mesh.material = this.originalMaterial;
    if (this.originalGeometry) this.mesh.geometry = this.originalGeometry;
    this.unlit?.();
    this.unlit = null;
    this.ownGeometry?.dispose();
    this.ownMaterial?.dispose();
    this.texture?.dispose();
  }

  private drawPopup(ctx: CanvasRenderingContext2D, popup: WheelSettingPopup): void {
    const accent = POPUP_ACCENT_COLOR[popup.accent];
    const top = 42;
    const height = CANVAS_H - top - 8;
    ctx.fillStyle = COLOR_POPUP_BG;
    ctx.fillRect(BOX_X, top, BOX_W, height);
    // Accent title strip at top of popup card
    ctx.fillStyle = accent;
    ctx.fillRect(BOX_X, top, BOX_W, 44);
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    ctx.fillStyle = COLOR_AERO_ACTIVE_FG;
    ctx.font = FONT_POPUP_TITLE;
    ctx.fillText(popup.title, BOX_X + BOX_W / 2, top + 23);

    // Big centred setting value
    ctx.fillStyle = COLOR_TEXT;
    ctx.font = popup.value.length > 6 ? FONT_POPUP_VALUE_SM : FONT_POPUP_VALUE;
    ctx.fillText(popup.value, BOX_X + BOX_W / 2, top + (popup.detail ? 116 : 132));

    if (popup.detail) {
      ctx.fillStyle = accent;
      ctx.font = FONT_POPUP_DETAIL;
      ctx.fillText(popup.detail, BOX_X + BOX_W / 2, top + 178);
    }
  }

  private draw(t: ScreenInput, nowMs: number, deltaMs: number | null, popup: WheelSettingPopup | null): void {
    const ctx = this.ctx;
    if (!ctx) return;
    ctx.fillStyle = COLOR_BG;
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

    // RPM LEDs on the HUD's range and bands (green / yellow / red / blue), all blue and flashing at the shift point.
    // Always drawn even while a setting-change popup is up so the driver never misses a shift point.
    const range = this.revRange ?? revRangeFor(t.f12026?.carId);
    const segW = (BOX_W - (LED_COUNT - 1) * LED_GAP) / LED_COUNT;
    const { lit: litCount, atShift } = revLeds(t.rpm, range, LED_COUNT);
    const flashOn = Math.floor(nowMs / 100) % 2 === 0;
    for (let i = 0; i < LED_COUNT; i++) {
      let colour = COLOR_LED_OFF;
      if (atShift) {
        if (flashOn) colour = COLOR_LED_BLUE;
      } else if (i < litCount) {
        colour = LED_BAND_COLOR[revLedBand(i, LED_COUNT)];
      }
      ctx.fillStyle = colour;
      ctx.fillRect(BOX_X + i * (segW + LED_GAP), LED_TOP, segW, LED_H);
    }

    if (popup) {
      this.drawPopup(ctx, popup);
      return;
    }

    // Tyre temperatures: 2x2 grid, FL FR on top, RL RR below, coloured relative to the compound's optimal window
    ctx.textBaseline = "alphabetic";
    for (let i = 0; i < 4; i++) {
      const col = i & 1;
      const row = i >> 1;
      const x = BOX_X + col * 74;
      const y = 44 + row * 104;
      const temp = Number.isFinite(t.tireTempsC[i]) ? t.tireTempsC[i] : 0;
      ctx.fillStyle = tyreTempColour(temp, t.tireOptimalTempC);
      ctx.fillRect(x, y, 68, 98);
      ctx.fillStyle = COLOR_TYRE_LABEL;
      ctx.font = FONT_TYRE_LABEL;
      ctx.textAlign = "left";
      ctx.fillText(TYRE_NAMES[i], x + 5, y + 16);
      ctx.font = FONT_TYRE;
      ctx.textAlign = "center";
      ctx.fillText(String(Math.round(temp)), x + 34, y + 66);
    }

    // Gear, centre column, with optional DRS / Straight-Mode status strip underneath on aero-equipped cars
    const aero = steeringAeroBanner(t);
    const gear = t.gear;
    ctx.fillStyle = COLOR_TEXT;
    ctx.font = aero ? FONT_GEAR : FONT_GEAR_FULL;
    ctx.textAlign = "center";
    ctx.fillText(gear < 0 ? "R" : gear === 0 ? "N" : String(gear), 256, aero ? 176 : 196);

    if (aero) {
      const pillW = 122;
      const pillH = 38;
      const pillX = 256 - pillW / 2;
      const pillY = 204;
      ctx.fillStyle =
        aero.state === "open"
          ? COLOR_AERO_OPEN_BG
          : aero.state === "armed"
            ? COLOR_AERO_ARMED_BG
            : aero.state === "queued"
              ? COLOR_AERO_QUEUED_BG
              : COLOR_AERO_IDLE_BG;
      ctx.fillRect(pillX, pillY, pillW, pillH);
      ctx.fillStyle = aero.state === "idle" ? COLOR_AERO_IDLE_FG : COLOR_AERO_ACTIVE_FG;
      ctx.font = FONT_AERO;
      ctx.textBaseline = "middle";
      ctx.textAlign = "center";
      ctx.fillText(aero.label, 256, pillY + pillH / 2 + 1);
      ctx.textBaseline = "alphabetic";
    }

    // Speed, lap time and delta, right column
    const speed = Number.isFinite(t.speedKmh) ? Math.round(t.speedKmh) : 0;
    ctx.fillStyle = COLOR_TEXT;
    ctx.font = FONT_SPEED;
    ctx.fillText(String(speed), 406, 104);
    ctx.fillStyle = COLOR_TEXT_DIM;
    ctx.font = FONT_UNIT;
    ctx.fillText("km/h", 406, 128);

    ctx.fillStyle = COLOR_TEXT;
    ctx.font = FONT_LAP;
    ctx.fillText(formatLap(t.currentLapTimeMs), 406, 172);

    ctx.font = FONT_DELTA;
    if (deltaMs === null || !Number.isFinite(deltaMs)) {
      ctx.fillStyle = COLOR_TEXT_DIM;
      ctx.fillText("-.---", 406, 222);
    } else {
      const secs = Math.abs(deltaMs) / 1000;
      ctx.fillStyle = deltaMs > 0 ? COLOR_SLOWER : COLOR_FASTER;
      ctx.fillText(`${deltaMs > 0 ? "+" : "-"}${secs.toFixed(3)}`, 406, 222);
    }
  }
}
