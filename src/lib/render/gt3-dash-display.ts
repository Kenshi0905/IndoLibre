import * as THREE from "three";
import type { CarTelemetry } from "@/types/f1";
import { planarUvGeometry } from "./planar-uv";
import { backlit, backlitColor } from "./cabin-backlight";
import type { GlassPatch } from "./wing-mirrors";
import { perLanguage } from "@/lib/per-language";
import { text as tx, upperText } from "@/lib/text";

/** In-car dash banner labels, once per language (the dash is drawn every frame) */
const dashWords = perLanguage(() => ({
  yellowFlag: tx("game.dash.yellowFlag"),
  terminalDamage: tx("game.dash.terminalDamage"),
  puncture: tx("game.dash.puncture"),
  steeringDamage: tx("game.dash.steeringDamage"),
  suspensionDamage: tx("game.dash.suspensionDamage"),
  aeroDamage: tx("game.dash.aeroDamage"),
  damage: tx("game.dash.damage"),
}));

/** Corner codes in `PlayerDamageStatus` wheel order (FR, FL, RR, RL) */
const DAMAGE_CORNER_CODES = ["FR", "FL", "RR", "RL"] as const;

export type DashBannerTone = "critical" | "warning" | "yellow";

export interface DashBanner {
  text: string;
  tone: DashBannerTone;
}

/**
 * Resolves the highest-priority in-car dash banner for AMG GT3, BMW M4 GT3, and LC-LMDH displays:
 * 1. Terminal damage / tyre puncture (red critical)
 * 2. Race-control track-limits message (penalty = red, warning = yellow)
 * 3. Yellow flag (yellow)
 * 4. Active handling / suspension / aero damage (amber warning, escalating to red when severe)
 */
export function resolveDashBanner(t: CarTelemetry): DashBanner | null {
  const words = dashWords();
  const damage = t.race?.damage ?? t.practiceDamage;

  if (damage?.terminal) {
    return { text: upperText(words.terminalDamage), tone: "critical" };
  }
  if (damage?.punctured.some(Boolean)) {
    const puncturedCorners = DAMAGE_CORNER_CODES.filter((_, i) => damage.punctured[i]);
    const label =
      puncturedCorners.length === 1
        ? tx("game.dash.punctureCorner", { corner: puncturedCorners[0] })
        : words.puncture;
    return { text: upperText(label), tone: "critical" };
  }

  const message = t.trackLimits?.message;
  if (message) {
    return { text: upperText(message.text), tone: message.kind === "penalty" ? "critical" : "yellow" };
  }
  if (t.race?.yellow) {
    return { text: upperText(words.yellowFlag), tone: "yellow" };
  }

  if (damage) {
    const frontSusp = Math.max(damage.suspension[0] ?? 0, damage.suspension[1] ?? 0);
    const rearSusp = Math.max(damage.suspension[2] ?? 0, damage.suspension[3] ?? 0);
    const aero = Math.max(damage.front, damage.rear, damage.left, damage.right);
    const severe = damage.overall >= 0.55 || frontSusp >= 0.55 || rearSusp >= 0.55 || aero >= 0.55;
    if (frontSusp >= 0.15) {
      return { text: upperText(words.steeringDamage), tone: severe ? "critical" : "warning" };
    }
    if (rearSusp >= 0.15) {
      return { text: upperText(words.suspensionDamage), tone: severe ? "critical" : "warning" };
    }
    if (aero >= 0.18) {
      return { text: upperText(words.aeroDamage), tone: severe ? "critical" : "warning" };
    }
    if (damage.overall >= 0.06) {
      return { text: upperText(words.damage), tone: severe ? "critical" : "warning" };
    }
  }
  return null;
}

/**
 * Live dash screens for the GT3 bodies, whose models only carry a still photo of a page.
 *
 * Mercedes-AMG GT3 Evo (Vecarz's model, `/cars/amg-gt3-evo/model/amg-gt3-evo.glb`):
 * - the dash screen (`EVO_SCREEN_MATERIAL`, 118 x 89 mm on the pod behind the wheel; the photo is stuck in reverse
 *   with the pit limiter on) gets planar UVs and a page in the layout of the Bosch DDU the real car runs;
 * - the shift lights (`EVO_LIGHTS_MATERIAL`, the strip over the screen): ten lenses in one mesh, 2 + 6 + 2 across,
 *   lit in pairs from the ends inwards through the rev range and flashing blue at the shift point;
 * - its mirrors and rear-view monitor (`gt3MirrorPatches`): four islands of one mesh, for `WingMirrors`.
 *
 * BMW M4 GT3 Evo (Ddiaz Design's model): the screen is ten triangles of the interior atlas (`BMW_SCREEN`, 183 x 124 mm
 * behind the wheel, its LED dashes printed round it), so a live copy of them is laid 1.5 mm over the photo, with its
 * own bezel LEDs and a page laid out like the real car's (big green gear, coloured MAP / TC / ABS blocks).
 *
 * Both pages show only channels the simulation has: rpm, speed, gear, lap, position, delta (the last lap for a few
 * seconds after the line), tyre temperatures, ABS / TC / map and brake bias (a changed aid pops up, as on the real
 * dashes), lap time and fuel, with race control's messages over the top. The rig shares the template's materials and
 * geometry with every car in the same body (the AI GT3s), so everything here is this car's copy; `dispose` puts the
 * template's back.
 */

const EVO_SCREEN_MATERIAL = "MI_Mercedes_AMG_GT3_Evo_Cockpit_Screen";
const EVO_LIGHTS_MATERIAL = "MI_Mercedes_AMG_GT3_Evo_Interactive_Lights";
/** The export's placeholder material, on the Evo's wing mirrors, interior mirror and rear-view monitor */
const EVO_MIRROR_MATERIAL = "WorldGridMaterial";
/** LC-LMDH steering-wheel LCD mesh material (`light_004`, 102 x 66 mm, 1.54:1) and static right-edge bar overlays */
export const LMDH_WHEEL_SCREEN_MATERIAL = "light_004";
export const LMDH_WHEEL_HIDE_MATERIALS = ["light_005", "light_006", "light_007"] as const;

/** The BMW's screen: the triangles of its interior material sampling the atlas' dash photo, behind the wheel */
const BMW_SCREEN = {
  material: "BMWMAT_Details_INT1",
  /** The photo in the atlas (u0, v0, u1, v1; glTF v, 0 at the image's top) */
  uv: [0.028, 0.78, 0.32, 0.985],
  /** Behind the wheel, in the model's car frame: the atlas photo is used again under the centre screen's cover */
  box: [
    [0.19, 0.74, 0.33],
    [0.43, 0.9, 0.4],
  ],
  /** The driver's eye, which the copy is lifted toward */
  eye: [0.311, 0.96, -0.39],
} as const;

const REDRAW_INTERVAL_MS = 1000 / 20;
/** How bright the screens glow (the Evo's model asks for 10, which washed the page out) */
const SCREEN_GLOW = 1.5;
/** Race fuel, kg per litre */
const FUEL_KG_PER_L = 0.74;
const LAST_LAP_HOLD_MS = 5000;
const POPUP_HOLD_MS = 2000;

const FONT = "Arial, Helvetica, sans-serif";
const WHITE = "#f2f4f7";
const DIM = "#7d8794";
const OUTLINE = "#e8ecf2";
const GREEN = "#36e07a";
const RED = "#ff3b3b";
const AMBER = "#ffb020";
const WARN_ORANGE = "#ff8c1a";
const CYAN = "#38d9ff";
const BLUE = "#2f7bff";
const TC_LIT = "#add8e6";
const ABS_LIT = "#ffe600";

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

function findMesh(root: THREE.Object3D, materialName: string): THREE.Mesh | null {
  let found: THREE.Mesh | null = null;
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!found && m.isMesh && !Array.isArray(m.material) && m.material.name === materialName) found = m;
  });
  return found;
}

function formatLapTime(ms: number | null | undefined): string {
  if (!(typeof ms === "number" && ms > 0)) return "-:--.---";
  const m = Math.floor(ms / 60000);
  const s = (ms % 60000) / 1000;
  return `${m}:${s.toFixed(3).padStart(6, "0")}`;
}

function formatDelta(ms: number): string {
  const sign = ms > 0 ? "+" : ms < 0 ? "-" : "";
  return `${sign}${(Math.abs(ms) / 1000).toFixed(2)}`;
}

type AidKind = "tc" | "abs" | "map" | "bias";

/** What the pages remember between frames: the lap's fuel, the last lap's moment, a changed aid's pop-up */
class DashState {
  fuelPerLapL: number | null = null;
  lastLapUntilMs = 0;
  popup: { kind: AidKind; value: number; untilMs: number } | null = null;
  private lapSeen = -1;
  private fuelAtLapStartKg = NaN;
  private aids: Record<AidKind, number> | null = null;

  /** Every frame, so a lap or an aid change between redraws isn't missed */
  track(t: CarTelemetry, nowMs: number): void {
    if (t.lapCount !== this.lapSeen) {
      const used = this.fuelAtLapStartKg - t.fuelKg;
      if (this.lapSeen >= 0 && t.lapCount === this.lapSeen + 1) {
        if (used > 0) this.fuelPerLapL = used / FUEL_KG_PER_L;
        if (t.lastLapTimeMs) this.lastLapUntilMs = nowMs + LAST_LAP_HOLD_MS;
      } else {
        // A new run (or a jump in the lap count): nothing to compare yet
        this.fuelPerLapL = null;
        this.lastLapUntilMs = 0;
      }
      this.lapSeen = t.lapCount;
      this.fuelAtLapStartKg = t.fuelKg;
    }
    const tuner = t.liveTuner;
    if (!tuner) return;
    const now: Record<AidKind, number> = {
      tc: tuner.tcLevel,
      abs: tuner.absLevel,
      map: tuner.engineMap,
      bias: tuner.brakeBiasPct,
    };
    const before = this.aids;
    this.aids = now;
    if (!before) return;
    for (const kind of ["tc", "abs", "map", "bias"] as const) {
      if (now[kind] !== before[kind]) this.popup = { kind, value: now[kind], untilMs: nowMs + POPUP_HOLD_MS };
    }
  }

  /** The pop-up to show now, if any */
  popupAt(nowMs: number): { kind: AidKind; value: number } | null {
    if (this.popup && nowMs >= this.popup.untilMs) this.popup = null;
    return this.popup;
  }
}

/** Canvas drawing in page units (the page's own grid, scaled onto the canvas) */
class Painter {
  constructor(
    readonly ctx: CanvasRenderingContext2D,
    readonly revRange: readonly [number, number]
  ) {}

  text(x: number, y: number, value: string, size: number, color: string, maxWidth?: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = color;
    ctx.font = `bold ${size}px ${FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    // "middle" centres the em box, which leaves digits riding high: drop them by a share of the size
    ctx.fillText(value, x, y + size * 0.06, maxWidth);
  }

  rect(box: Box, color: string): void {
    this.ctx.fillStyle = color;
    this.ctx.fillRect(box.x, box.y, box.w, box.h);
  }

  /**
   * A boxed value. `edge`: the label sits on the top edge (the DDU's style), else inside at the top. `fill` lights the
   * box (an aid at work), and its text goes black.
   */
  field(
    box: Box,
    label: string,
    value: string,
    size: number,
    opts: { color?: string; fill?: string; edge?: boolean; labelSize?: number } = {}
  ): void {
    const ctx = this.ctx;
    const edge = opts.edge ?? true;
    const labelSize = opts.labelSize ?? 22;
    if (opts.fill) this.rect(box, opts.fill);
    ctx.strokeStyle = OUTLINE;
    ctx.lineWidth = 3;
    ctx.strokeRect(box.x, box.y, box.w, box.h);
    ctx.font = `bold ${labelSize}px ${FONT}`;
    if (edge) {
      const labelW = Math.min(box.w - 8, ctx.measureText(label).width + 14);
      this.rect({ x: box.x + (box.w - labelW) / 2, y: box.y - labelSize / 2 - 1, w: labelW, h: labelSize + 2 }, "#000");
      this.text(box.x + box.w / 2, box.y - labelSize * 0.06, label, labelSize, WHITE, box.w - 8);
      this.text(box.x + box.w / 2, box.y + box.h / 2 + 6, value, size, opts.fill ? "#000" : (opts.color ?? WHITE), box.w - 12);
    } else {
      const ink = opts.fill ? "#000" : WHITE;
      this.text(box.x + box.w / 2, box.y + labelSize * 0.75, label, labelSize, ink, box.w - 8);
      const top = box.y + labelSize * 1.4;
      this.text(box.x + box.w / 2, (top + box.y + box.h) / 2, value, size, opts.fill ? "#000" : (opts.color ?? WHITE), box.w - 12);
    }
  }

  /** The rpm bar: white below the shift lights' range, amber in it, red past the shift point */
  rpmBar(bar: Box, rpm: number, fullScaleK: number, numerals: boolean, numeralSize = 30): void {
    const ctx = this.ctx;
    const [start, shift] = this.revRange;
    this.rect(bar, "#14171c");
    const frac = Math.min(1, Math.max(0, rpm / (fullScaleK * 1000)));
    this.rect({ ...bar, w: bar.w * frac }, rpm >= shift ? RED : rpm >= start ? AMBER : WHITE);
    ctx.fillStyle = WHITE;
    for (let k = 0; k <= fullScaleK; k++) {
      const x = bar.x + (bar.w * k) / fullScaleK;
      ctx.fillStyle = WHITE;
      ctx.fillRect(x - 1.5, bar.y, 3, bar.h);
      if (numerals) {
        this.text(Math.min(bar.x + bar.w - 10, Math.max(bar.x + 10, x)), bar.y - numeralSize * 0.72, String(k), numeralSize, WHITE);
      }
    }
  }

  /** Tread temperatures, each corner coloured against the compound's window: blue cold, green in it, red hot */
  tyres(area: Box, t: CarTelemetry, size: number, showWear = false): void {
    const [lo, hi] = t.tireOptimalTempC ?? [80, 105];
    const gap = 8;
    const cw = (area.w - gap) / 2;
    const ch = (area.h - gap) / 2;
    for (let i = 0; i < 4; i++) {
      const temp = t.tireTempsC[i];
      const cell = { x: area.x + (i % 2) * (cw + gap), y: area.y + Math.floor(i / 2) * (ch + gap), w: cw, h: ch };
      const bg = !Number.isFinite(temp) ? "#30343b" : temp < lo ? "#4a9dff" : temp > hi ? RED : GREEN;
      this.rect(cell, bg);
      if (showWear) {
        const wear = Number.isFinite(t.tireWearPct?.[i]) ? Math.max(0, Math.min(100, t.tireWearPct[i])) : 0;
        const life = Math.round(100 - wear);
        this.text(cell.x + cw / 2, cell.y + ch * 0.38, Number.isFinite(temp) ? String(Math.round(temp)) : "--", size, "#000", cw - 8);
        const barH = 10;
        const barY = cell.y + ch - barH - 4;
        this.rect({ x: cell.x + 5, y: barY, w: cw - 10, h: barH }, "rgba(0,0,0,0.45)");
        this.rect(
          { x: cell.x + 5, y: barY, w: ((cw - 10) * life) / 100, h: barH },
          life < 35 ? RED : life < 65 ? AMBER : "#0c1118"
        );
        this.text(cell.x + cw / 2, barY - 10, `${life}%`, 16, "#0b0d10", cw - 8);
      } else {
        this.text(cell.x + cw / 2, cell.y + ch / 2, Number.isFinite(temp) ? String(Math.round(temp)) : "--", size, "#000", cw - 8);
      }
    }
  }

  /** A changed aid's value over `box`, in the aid's colours */
  popup(box: Box, p: { kind: AidKind; value: number }): void {
    const style = {
      tc: { bg: TC_LIT, fg: "#000", border: TC_LIT, label: "TC" },
      abs: { bg: ABS_LIT, fg: "#000", border: ABS_LIT, label: "ABS" },
      map: { bg: "#000", fg: WHITE, border: RED, label: "ENGINE MAP" },
      bias: { bg: "#000", fg: WHITE, border: OUTLINE, label: "BRAKE BIAS" },
    }[p.kind];
    this.rect({ x: box.x - 6, y: box.y - 6, w: box.w + 12, h: box.h + 12 }, style.border);
    this.rect(box, style.bg);
    this.text(box.x + box.w / 2, box.y + 30, style.label, 30, style.fg, box.w - 16);
    const value = p.kind === "bias" ? p.value.toFixed(1) : (p.kind === "tc" || p.kind === "abs") && p.value <= 0 ? "OFF" : String(p.value);
    this.text(box.x + box.w / 2, box.y + box.h / 2 + 18, value, Math.min(130, box.h * 0.6), style.fg, box.w - 20);
  }

  /** Race control / flag / damage warning banner across `box`; false when there is none */
  banner(box: Box, t: CarTelemetry): boolean {
    const b = resolveDashBanner(t);
    if (!b) return false;
    const bg = b.tone === "critical" ? RED : b.tone === "warning" ? WARN_ORANGE : ABS_LIT;
    const fg = b.tone === "critical" ? WHITE : "#000";
    this.rect(box, bg);
    this.text(box.x + box.w / 2, box.y + box.h / 2, b.text, Math.min(50, box.h * 0.55), fg, box.w - 24);
    return true;
  }

  aidValue(level: number | undefined): string {
    return level === undefined ? "--" : level > 0 ? String(level) : "OFF";
  }
}

/** A page: its grid, the canvas it is drawn on, and how it is drawn */
interface PageSpec {
  width: number;
  height: number;
  canvasW: number;
  canvasH: number;
  draw(p: Painter, t: CarTelemetry | null, deltaMs: number | null, nowMs: number, s: DashState): void;
}

/** The Evo's page, after the Bosch DDU: 800 x 600 (the screen is 4:3) */
const DDU = {
  lap: { x: 16, y: 116, w: 112, h: 116 },
  pos: { x: 144, y: 116, w: 112, h: 116 },
  delta: { x: 272, y: 116, w: 256, h: 116 },
  speed: { x: 544, y: 116, w: 240, h: 116 },
  tyres: { x: 16, y: 260, w: 240, h: 188 },
  gear: { x: 272, y: 260, w: 256, h: 188 },
  abs: { x: 544, y: 260, w: 72, h: 100 },
  tc: { x: 628, y: 260, w: 72, h: 100 },
  map: { x: 712, y: 260, w: 72, h: 100 },
  bias: { x: 544, y: 384, w: 240, h: 64 },
  lapTime: { x: 16, y: 476, w: 344, h: 108 },
  fuelLap: { x: 376, y: 476, w: 192, h: 108 },
  fuel: { x: 584, y: 476, w: 200, h: 108 },
  popup: { x: 544, y: 248, w: 240, h: 200 },
  rpm: { x: 24, y: 44, w: 752, h: 40 },
  band: { x: 8, y: 4, w: 784, h: 92 },
} satisfies Record<string, Box>;

const DDU_PAGE: PageSpec = {
  width: 800,
  height: 600,
  canvasW: 640,
  canvasH: 480,
  draw(p, t, deltaMs, nowMs, s) {
    const rpm = t?.rpm ?? 0;
    const fullScaleK = Math.max(1, Math.ceil(p.revRange[1] / 1000));
    // At the shift point the whole rpm band flashes blue
    if (rpm >= p.revRange[1] && Math.floor(nowMs / 60) % 2 === 0) p.rect(DDU.band, BLUE);
    p.rpmBar(DDU.rpm, rpm, fullScaleK, true);
    if (!t) return;

    p.field(DDU.lap, "LAP", String(Math.max(1, t.race?.lap ?? t.lapCount)), 64);
    p.field(DDU.pos, "POS", t.race ? String(t.race.position) : "--", 64, { color: t.race ? WHITE : DIM });
    if (nowMs < s.lastLapUntilMs) {
      const best = t.bestLapTimeMs !== null && t.lastLapTimeMs !== null && t.lastLapTimeMs <= t.bestLapTimeMs;
      p.field(DDU.delta, "LAST LAP", formatLapTime(t.lastLapTimeMs), 56, { color: best ? GREEN : WHITE });
    } else if (deltaMs === null || !Number.isFinite(deltaMs)) {
      p.field(DDU.delta, "DELTA", "--.--", 72, { color: DIM });
    } else {
      p.field(DDU.delta, "DELTA", formatDelta(deltaMs), 72, { color: deltaMs > 0 ? RED : GREEN });
    }
    p.field(DDU.speed, "SPEED", String(Math.round(t.speedKmh)), 84);

    p.field(DDU.tyres, "TYRES °C", "", 10);
    p.tyres({ x: DDU.tyres.x + 14, y: DDU.tyres.y + 14, w: DDU.tyres.w - 28, h: DDU.tyres.h - 28 }, t, 52);
    p.field(DDU.gear, "GEAR", t.gear < 0 ? "R" : t.gear === 0 ? "N" : String(t.gear), 180);

    const tuner = t.liveTuner;
    const aids = t.f12026;
    p.field(DDU.abs, "ABS", p.aidValue(tuner?.absLevel), 56, { fill: aids?.absActive ? ABS_LIT : undefined });
    p.field(DDU.tc, "TC", p.aidValue(tuner?.tcLevel), 56, { fill: aids?.tcActive ? TC_LIT : undefined });
    p.field(DDU.map, "MAP", tuner ? String(tuner.engineMap) : "--", 56);
    p.field(DDU.bias, "BIAS", tuner ? tuner.brakeBiasPct.toFixed(1) : "--", 44);

    p.field(DDU.lapTime, "LAP TIME", formatLapTime(t.currentLapTimeMs), 64);
    p.field(DDU.fuelLap, "FUEL/LAP", s.fuelPerLapL === null ? "--" : s.fuelPerLapL.toFixed(2), 60, {
      color: s.fuelPerLapL === null ? DIM : WHITE,
    });
    p.field(DDU.fuel, "FUEL L", (t.fuelKg / FUEL_KG_PER_L).toFixed(1), 60);

    const popup = s.popupAt(nowMs);
    if (popup) p.popup(DDU.popup, popup);
    p.banner(DDU.band, t);
  },
};

/** The BMW's page: 880 x 600 for the photo's patch (bezel with its LEDs round the LCD), 1.48:1 like the patch */
const BMW = {
  lcd: { x: 60, y: 78, w: 760, h: 482 },
  rpm: { x: 72, y: 90, w: 736, h: 28 },
  band: { x: 72, y: 84, w: 736, h: 80 },
  fuelLap: { x: 72, y: 132, w: 220, h: 100 },
  fuel: { x: 72, y: 244, w: 220, h: 100 },
  tyres: { x: 72, y: 356, w: 220, h: 192 },
  map: { x: 588, y: 132, w: 68, h: 100 },
  tc: { x: 664, y: 132, w: 68, h: 100 },
  abs: { x: 740, y: 132, w: 68, h: 100 },
  delta: { x: 588, y: 244, w: 220, h: 100 },
  best: { x: 588, y: 356, w: 220, h: 88 },
  lap: { x: 588, y: 456, w: 104, h: 92 },
  pos: { x: 704, y: 456, w: 104, h: 92 },
  lapTime: { x: 304, y: 456, w: 272, h: 92 },
  popup: { x: 588, y: 132, w: 220, h: 416 },
} satisfies Record<string, Box>;
/** The bezel's LEDs: a shift-light row over the LCD and a column each side */
const BMW_LED_ROW = { count: 10, x0: 222, step: 48, y: 34, w: 34, h: 16 };
const BMW_LED_COLUMN = { count: 5, xs: [14, 846], y0: 140, step: 40, w: 20, h: 10 };
const BMW_BLOCKS = { map: "#c81a1a", tc: "#1d2c8c", abs: "#8c1c1c" };

const BMW_PAGE: PageSpec = {
  width: 880,
  height: 600,
  canvasW: 704,
  canvasH: 480,
  draw(p, t, deltaMs, nowMs, s) {
    const rpm = t?.rpm ?? 0;
    const [start, shift] = p.revRange;
    const atShift = rpm >= shift;
    const blinkOn = !atShift || Math.floor(nowMs / 62) % 2 === 0;

    // Bezel LEDs: the row lights in pairs from its ends inwards; everything flashes blue at the shift point
    const row = BMW_LED_ROW;
    const stages = Math.ceil(row.count / 2);
    const lit = atShift ? stages : rpm < start ? 0 : Math.min(stages, 1 + Math.floor(((rpm - start) / Math.max(1, shift - start)) * stages));
    for (let i = 0; i < row.count; i++) {
      const stage = Math.min(i, row.count - 1 - i);
      const k = stages > 1 ? stage / (stages - 1) : 1;
      const on = stage < lit && blinkOn;
      p.rect({ x: row.x0 + i * row.step, y: row.y, w: row.w, h: row.h }, !on ? "#1a1c20" : atShift ? BLUE : k < 0.4 ? GREEN : k < 0.7 ? AMBER : RED);
    }
    const col = BMW_LED_COLUMN;
    for (const x of col.xs) {
      for (let i = 0; i < col.count; i++) p.rect({ x, y: col.y0 + i * col.step, w: col.w, h: col.h }, atShift && blinkOn ? BLUE : "#1a1c20");
    }

    p.rect(BMW.lcd, "#05070a");
    p.ctx.strokeStyle = "#3a3f47";
    p.ctx.lineWidth = 4;
    p.ctx.strokeRect(BMW.lcd.x, BMW.lcd.y, BMW.lcd.w, BMW.lcd.h);
    p.rpmBar(BMW.rpm, rpm, Math.max(1, Math.ceil(shift / 1000)), false);
    if (!t) return;

    const inside = { edge: false, labelSize: 20 } as const;
    p.field(BMW.fuelLap, "LAP FUEL L", s.fuelPerLapL === null ? "--" : s.fuelPerLapL.toFixed(2), 50, {
      ...inside,
      color: s.fuelPerLapL === null ? DIM : WHITE,
    });
    p.field(BMW.fuel, "FUEL L", (t.fuelKg / FUEL_KG_PER_L).toFixed(1), 50, inside);
    p.tyres(BMW.tyres, t, 46);

    // Gear and speed in the middle, the gear in the car's green
    const midX = BMW.lapTime.x + BMW.lapTime.w / 2;
    p.text(midX, 262, t.gear < 0 ? "R" : t.gear === 0 ? "N" : String(t.gear), 230, GREEN);
    p.text(midX, 404, String(Math.round(t.speedKmh)), 76, WHITE);
    p.text(midX + 98, 420, "KM/H", 18, DIM);
    p.field(BMW.lapTime, "LAP TIME", formatLapTime(t.currentLapTimeMs), 46, inside);

    const tuner = t.liveTuner;
    const aids = t.f12026;
    const block = (box: Box, label: string, value: string, color: string, lit?: string) => {
      p.rect(box, lit ?? color);
      p.text(box.x + box.w / 2, box.y + 18, label, 20, lit ? "#000" : WHITE, box.w - 6);
      p.text(box.x + box.w / 2, box.y + 62, value, 50, lit ? "#000" : WHITE, box.w - 8);
    };
    block(BMW.map, "MAP", tuner ? String(tuner.engineMap) : "--", BMW_BLOCKS.map);
    block(BMW.tc, "TC", p.aidValue(tuner?.tcLevel), BMW_BLOCKS.tc, aids?.tcActive ? TC_LIT : undefined);
    block(BMW.abs, "ABS", p.aidValue(tuner?.absLevel), BMW_BLOCKS.abs, aids?.absActive ? ABS_LIT : undefined);

    if (nowMs < s.lastLapUntilMs) {
      const best = t.bestLapTimeMs !== null && t.lastLapTimeMs !== null && t.lastLapTimeMs <= t.bestLapTimeMs;
      p.field(BMW.delta, "LAST LAP", formatLapTime(t.lastLapTimeMs), 44, { ...inside, color: best ? GREEN : WHITE });
    } else if (deltaMs === null || !Number.isFinite(deltaMs)) {
      p.field(BMW.delta, "DELTA", "--.--", 56, { ...inside, color: DIM });
    } else {
      p.field(BMW.delta, "DELTA", formatDelta(deltaMs), 56, { ...inside, color: deltaMs > 0 ? RED : GREEN });
    }
    p.field(BMW.best, "BEST LAP", formatLapTime(t.bestLapTimeMs), 40, inside);
    p.field(BMW.lap, "LAP", String(Math.max(1, t.race?.lap ?? t.lapCount)), 48, inside);
    p.field(BMW.pos, "POS", t.race ? String(t.race.position) : "--", 48, { ...inside, color: t.race ? WHITE : DIM });

    const popup = s.popupAt(nowMs);
    if (popup) p.popup(BMW.popup, popup);
    p.banner(BMW.band, t);
  },
};

/**
 * The LC-LMDH's Bosch/Cosworth-style prototype steering-wheel page: 800 x 520 (matching the 101.6 x 66.0 mm = 1.54:1
 * `light_004` LCD embedded in the wheel, full-bleed with no letterboxing).
 */
const LMDH = {
  rpm: { x: 20, y: 38, w: 760, h: 30 },
  band: { x: 8, y: 4, w: 784, h: 72 },
  lap: { x: 16, y: 94, w: 108, h: 90 },
  pos: { x: 136, y: 94, w: 108, h: 90 },
  delta: { x: 256, y: 94, w: 288, h: 90 },
  speed: { x: 556, y: 94, w: 228, h: 90 },
  tyres: { x: 16, y: 206, w: 228, h: 188 },
  gear: { x: 256, y: 206, w: 288, h: 188 },
  tc: { x: 556, y: 206, w: 70, h: 88 },
  abs: { x: 635, y: 206, w: 70, h: 88 },
  ersMode: { x: 714, y: 206, w: 70, h: 88 },
  bias: { x: 556, y: 312, w: 112, h: 82 },
  ersKw: { x: 676, y: 312, w: 108, h: 82 },
  lapTime: { x: 16, y: 416, w: 300, h: 90 },
  soc: { x: 328, y: 416, w: 296, h: 90 },
  fuel: { x: 636, y: 416, w: 148, h: 90 },
  popup: { x: 556, y: 200, w: 228, h: 194 },
} satisfies Record<string, Box>;

const LMDH_PAGE: PageSpec = {
  width: 800,
  height: 520,
  canvasW: 640,
  canvasH: 416,
  draw(p, t, deltaMs, nowMs, s) {
    const rpm = t?.rpm ?? 0;
    const fullScaleK = Math.max(1, Math.ceil(p.revRange[1] / 1000));
    if (rpm >= p.revRange[1] && Math.floor(nowMs / 60) % 2 === 0) p.rect(LMDH.band, BLUE);
    p.rpmBar(LMDH.rpm, rpm, fullScaleK, true, 24);
    if (!t) return;

    p.field(LMDH.lap, "LAP", String(Math.max(1, t.race?.lap ?? t.lapCount)), 52, { labelSize: 18 });
    p.field(LMDH.pos, "POS", t.race ? String(t.race.position) : "--", 52, { color: t.race ? WHITE : DIM, labelSize: 18 });
    if (nowMs < s.lastLapUntilMs) {
      const best = t.bestLapTimeMs !== null && t.lastLapTimeMs !== null && t.lastLapTimeMs <= t.bestLapTimeMs;
      p.field(LMDH.delta, "LAST LAP", formatLapTime(t.lastLapTimeMs), 48, { color: best ? GREEN : WHITE, labelSize: 18 });
    } else if (deltaMs === null || !Number.isFinite(deltaMs)) {
      p.field(LMDH.delta, "DELTA", "--.--", 58, { color: DIM, labelSize: 18 });
    } else {
      p.field(LMDH.delta, "DELTA", formatDelta(deltaMs), 58, { color: deltaMs > 0 ? RED : GREEN, labelSize: 18 });
    }
    p.field(LMDH.speed, "KM/H", String(Math.round(t.speedKmh)), 66, { labelSize: 18 });

    p.field(LMDH.tyres, "TYRES °C / %", "", 10, { labelSize: 18 });
    p.tyres({ x: LMDH.tyres.x + 12, y: LMDH.tyres.y + 14, w: LMDH.tyres.w - 24, h: LMDH.tyres.h - 24 }, t, 38, true);
    p.field(LMDH.gear, "GEAR", t.gear < 0 ? "R" : t.gear === 0 ? "N" : String(t.gear), 166, { labelSize: 18 });

    const tuner = t.liveTuner;
    const aids = t.f12026;
    p.field(LMDH.tc, "TC", p.aidValue(tuner?.tcLevel), 44, { fill: aids?.tcActive ? TC_LIT : undefined, labelSize: 17 });
    p.field(LMDH.abs, "ABS", p.aidValue(tuner?.absLevel), 44, { fill: aids?.absActive ? ABS_LIT : undefined, labelSize: 17 });
    const mode = (tuner?.ersMode ?? "BAL").slice(0, 3).toUpperCase();
    const modeColor = mode === "PSH" || mode === "OVT" ? RED : mode === "CHR" ? CYAN : mode === "RAC" ? GREEN : AMBER;
    p.field(LMDH.ersMode, "ERS", mode, 30, { color: modeColor, labelSize: 17 });

    p.field(LMDH.bias, "BB %", tuner ? tuner.brakeBiasPct.toFixed(1) : "--", 36, { labelSize: 17 });
    const kw = Number.isFinite(t.mgukPowerKw) ? Math.round(t.mgukPowerKw) : 0;
    const kwStr = kw > 0 ? `+${kw}` : String(kw);
    const kwColor = kw > 2 ? GREEN : kw < -2 ? CYAN : DIM;
    p.field(LMDH.ersKw, "MGU kW", kwStr, 34, { color: kwColor, labelSize: 17 });

    p.field(LMDH.lapTime, "LAP TIME", formatLapTime(t.currentLapTimeMs), 50, { labelSize: 18 });

    // ERS state-of-charge gauge + percentage
    const soc = Number.isFinite(t.ersBatteryPercent) ? Math.max(0, Math.min(100, t.ersBatteryPercent)) : 0;
    const socColor = soc < 18 ? RED : soc < 40 ? AMBER : GREEN;
    p.field(LMDH.soc, "ERS SOC", "", 10, { labelSize: 18 });
    const barBox = { x: LMDH.soc.x + 14, y: LMDH.soc.y + 52, w: LMDH.soc.w - 28, h: 24 };
    p.rect(barBox, "#161b22");
    p.rect({ ...barBox, w: (barBox.w * soc) / 100 }, socColor);
    p.text(LMDH.soc.x + LMDH.soc.w / 2, LMDH.soc.y + 30, `${Math.round(soc)}%`, 32, socColor, LMDH.soc.w - 24);

    p.field(LMDH.fuel, "FUEL L", (t.fuelKg / FUEL_KG_PER_L).toFixed(1), 46, { labelSize: 18 });

    const popup = s.popupAt(nowMs);
    if (popup) p.popup(LMDH.popup, popup);
    p.banner(LMDH.band, t);
  },
};

/**
 * Where a page is shown: the Evo's screen mesh itself (its own UVs and material), or a copy of the BMW's photo
 * triangles laid over them
 */
interface Surface {
  /** The geometry to show the page on: planar UVs, u from the driver's left, v up the screen */
  geometry: THREE.BufferGeometry;
  /** Material to clone for the screen (null: a fresh one) */
  base: THREE.MeshStandardMaterial | null;
  attach(material: THREE.Material): void;
  detach(): void;
}

/** Planar UVs across a screen: u from the driver's left (model +X) to right, v up the screen */
function screenUvs(src: THREE.BufferGeometry): THREE.BufferGeometry | null {
  return planarUvGeometry(src, { flipX: true, map: (u, v) => [u, v] });
}

function evoSurface(root: THREE.Object3D): Surface | null {
  const mesh = findMesh(root, EVO_SCREEN_MATERIAL);
  const base = mesh?.material as THREE.MeshStandardMaterial | undefined;
  if (!mesh || !base?.isMeshStandardMaterial) return null;
  const geometry = screenUvs(mesh.geometry);
  if (!geometry) return null;
  const originalGeometry = mesh.geometry;
  return {
    geometry,
    base,
    attach: (material) => {
      mesh.geometry = geometry;
      mesh.material = material;
    },
    detach: () => {
      mesh.geometry = originalGeometry;
      mesh.material = base;
    },
  };
}

/** The LC-GT3's dash screen: a 4:3 quad in the binnacle beside the wheel (scripts/cars/lc_gt3_v2/lc_gt3_cockpit.py) */
export const LC_GT3_DASH_SCREEN_MATERIAL = "dash_lcd_page";

/**
 * UVs in a flat screen's own plane, for a screen turned and tilted towards the driver (a projection on the model's
 * axes would shear its page): u from the driver's left to right along the screen's level edge, v up it
 */
function facingScreenUvs(src: THREE.BufferGeometry): THREE.BufferGeometry | null {
  const pos = src.getAttribute("position") as THREE.BufferAttribute | undefined;
  if (!pos || pos.count < 3) return null;
  const index = src.index;
  const a = new THREE.Vector3().fromBufferAttribute(pos, index ? index.getX(0) : 0);
  const b = new THREE.Vector3().fromBufferAttribute(pos, index ? index.getX(1) : 1);
  const c = new THREE.Vector3().fromBufferAttribute(pos, index ? index.getX(2) : 2);
  const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize();
  // The driver sits behind the screen: it faces the tail (the model's -Z)
  if (n.z > 0) n.negate();
  const right = new THREE.Vector3(0, 1, 0).cross(n);
  if (right.lengthSq() < 1e-8) return null;
  right.normalize();
  const up = new THREE.Vector3().crossVectors(n, right).normalize();
  const p = new THREE.Vector3();
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    const u = p.dot(right);
    const v = p.dot(up);
    uMin = Math.min(uMin, u);
    uMax = Math.max(uMax, u);
    vMin = Math.min(vMin, v);
    vMax = Math.max(vMax, v);
  }
  if (!(uMax > uMin) || !(vMax > vMin)) return null;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    uv[i * 2] = (p.dot(right) - uMin) / (uMax - uMin);
    uv[i * 2 + 1] = (p.dot(up) - vMin) / (vMax - vMin);
  }
  const geometry = src.clone();
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  return geometry;
}

function lcGt3Surface(root: THREE.Object3D): Surface | null {
  const mesh = findMesh(root, LC_GT3_DASH_SCREEN_MATERIAL);
  const base = mesh?.material as THREE.MeshStandardMaterial | undefined;
  if (!mesh || !base?.isMeshStandardMaterial) return null;
  const geometry = facingScreenUvs(mesh.geometry);
  if (!geometry) return null;
  const originalGeometry = mesh.geometry;
  return {
    geometry,
    base,
    attach: (material) => {
      mesh.geometry = geometry;
      mesh.material = material;
    },
    detach: () => {
      mesh.geometry = originalGeometry;
      mesh.material = base;
    },
  };
}

/**
 * The LC-LMDH steering-wheel LCD surface (`light_004` under `STEER`): planar UVs facing the driver so the 1.54:1
 * Bosch/Cosworth prototype page fills the full glass without grey tint or letterboxing.
 */
export function lmdhSurface(steer: THREE.Object3D): Surface | null {
  const mesh = findMesh(steer, LMDH_WHEEL_SCREEN_MATERIAL);
  const base = mesh?.material as THREE.MeshStandardMaterial | undefined;
  if (!mesh || !base?.isMeshStandardMaterial) return null;
  const geometry = screenUvs(mesh.geometry);
  if (!geometry) return null;
  const originalGeometry = mesh.geometry;
  return {
    geometry,
    base,
    attach: (material) => {
      material.name = "wheel_display";
      mesh.geometry = geometry;
      mesh.material = material;
    },
    detach: () => {
      mesh.geometry = originalGeometry;
      mesh.material = base;
    },
  };
}

/**
 * The BMW's photo triangles (in `BMW_SCREEN.box`, every corner inside the photo's UVs) copied into the `BODY` node's
 * frame (the model's car frame, where the box and the eye are), 1.5 mm toward the driver's eye, as one overlay mesh
 */
function bmwSurface(root: THREE.Object3D): Surface | null {
  const frame = root.getObjectByName("BODY");
  if (!frame) return null;
  const [u0, v0, u1, v1] = BMW_SCREEN.uv;
  const box = new THREE.Box3(new THREE.Vector3(...BMW_SCREEN.box[0]), new THREE.Vector3(...BMW_SCREEN.box[1]));
  const eye = new THREE.Vector3(...BMW_SCREEN.eye);
  const out: number[] = [];
  const frameInv = new THREE.Matrix4();
  const toFrame = new THREE.Matrix4();
  const tri = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const n = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const centre = new THREE.Vector3();
  frame.updateWorldMatrix(true, true);
  frameInv.copy(frame.matrixWorld).invert();
  frame.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || Array.isArray(mesh.material) || mesh.material.name !== BMW_SCREEN.material) return;
    const pos = mesh.geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
    const uv = mesh.geometry.getAttribute("uv") as THREE.BufferAttribute | undefined;
    if (!pos || !uv) return;
    toFrame.multiplyMatrices(frameInv, mesh.matrixWorld);
    const index = mesh.geometry.index;
    const count = index ? index.count : pos.count;
    for (let i = 0; i < count; i += 3) {
      let inPhoto = true;
      for (let k = 0; k < 3; k++) {
        const vi = index ? index.getX(i + k) : i + k;
        const u = uv.getX(vi);
        const v = uv.getY(vi);
        if (u < u0 || u > u1 || v < v0 || v > v1) inPhoto = false;
        tri[k].fromBufferAttribute(pos, vi).applyMatrix4(toFrame);
      }
      if (!inPhoto) continue;
      centre.copy(tri[0]).add(tri[1]).add(tri[2]).multiplyScalar(1 / 3);
      if (!box.containsPoint(centre)) continue;
      n.subVectors(tri[1], tri[0]).cross(ab.subVectors(tri[2], tri[0])).normalize();
      if (n.dot(ab.subVectors(eye, centre)) < 0) n.negate();
      for (const p of tri) out.push(p.x + n.x * 0.0015, p.y + n.y * 0.0015, p.z + n.z * 0.0015);
    }
  });
  if (out.length === 0) return null;
  const source = new THREE.BufferGeometry();
  source.setAttribute("position", new THREE.Float32BufferAttribute(out, 3));
  const geometry = screenUvs(source);
  source.dispose();
  if (!geometry) return null;
  geometry.computeVertexNormals();
  const parent: THREE.Object3D = frame;
  let overlay: THREE.Mesh | null = null;
  return {
    geometry,
    base: null,
    attach: (material) => {
      overlay = new THREE.Mesh(geometry, material);
      overlay.name = "LIVE_DASH_SCREEN";
      parent.add(overlay);
    },
    detach: () => {
      overlay?.removeFromParent();
      overlay = null;
    },
  };
}

/** A page drawn on a canvas, shown glowing on a surface */
class LiveScreen {
  private readonly texture: THREE.CanvasTexture;
  private readonly material: THREE.MeshStandardMaterial;
  /** Lets the screen's glow go from the cabin's backlight (cabin-backlight.ts) */
  private readonly unlit: () => void;
  private readonly painter: Painter;
  private readonly state = new DashState();
  private lastDrawMs = -Infinity;

  static create(surface: Surface | null, page: PageSpec, revRange: readonly [number, number]): LiveScreen | null {
    if (!surface || typeof document === "undefined") return null;
    const canvas = document.createElement("canvas");
    canvas.width = page.canvasW;
    canvas.height = page.canvasH;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) {
      surface.geometry.dispose();
      return null;
    }
    return new LiveScreen(surface, page, canvas, ctx, revRange);
  }

  private constructor(
    private readonly surface: Surface,
    private readonly page: PageSpec,
    canvas: HTMLCanvasElement,
    ctx: CanvasRenderingContext2D,
    revRange: readonly [number, number]
  ) {
    // As the steering-wheel screens: a linear-format upload (the sRGB decode happens in the shader), no mipmaps
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.NoColorSpace;
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    texture.premultiplyAlpha = true;
    texture.anisotropy = 4;
    this.texture = texture;

    // Dark glass lit by the page; the model's photo of a page goes
    const material = surface.base ? surface.base.clone() : new THREE.MeshStandardMaterial();
    material.map = null;
    material.color.setRGB(0.02, 0.02, 0.025);
    material.emissive.set(0xffffff);
    material.emissiveMap = texture;
    material.roughness = 0.18;
    material.metalness = 0;
    material.defines = { ...material.defines, DECODE_VIDEO_TEXTURE_EMISSIVE: "" };
    material.needsUpdate = true;
    this.material = material;
    // SCREEN_GLOW in daylight, dimmed at night with the cabin's other screens
    this.unlit = backlit(material, SCREEN_GLOW);

    ctx.setTransform(page.canvasW / page.width, 0, 0, page.canvasH / page.height, 0, 0);
    this.painter = new Painter(ctx, revRange);
    surface.attach(material);
    this.draw(null, null, 0);
  }

  update(t: CarTelemetry, nowMs: number, deltaMs: number | null): void {
    this.state.track(t, nowMs);
    if (nowMs - this.lastDrawMs < REDRAW_INTERVAL_MS && nowMs >= this.lastDrawMs) return;
    this.lastDrawMs = nowMs;
    this.draw(t, deltaMs, nowMs);
  }

  dispose(): void {
    this.surface.detach();
    this.unlit();
    this.surface.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
  }

  private draw(t: CarTelemetry | null, deltaMs: number | null, nowMs: number): void {
    this.painter.rect({ x: 0, y: 0, w: this.page.width, h: this.page.height }, "#000");
    this.page.draw(this.painter, t, deltaMs, nowMs, this.state);
    this.texture.needsUpdate = true;
  }
}

/** Shift-light colours, 0..1 RGB, scaled past 1 so the lit lenses bloom */
const LED_GLOW = 3;
const LED_OFF: readonly [number, number, number] = [0.03, 0.03, 0.035];
const LED_GREEN: readonly [number, number, number] = [0.1, 1, 0.25];
const LED_YELLOW: readonly [number, number, number] = [1, 0.75, 0.05];
const LED_RED: readonly [number, number, number] = [1, 0.08, 0.06];
const LED_BLUE: readonly [number, number, number] = [0.15, 0.4, 1];
/** Lenses further apart than this (m, across the strip) are separate lights */
const LED_GAP_M = 0.003;
const LED_BLINK_HZ = 8;

/** The Evo's shift-light strip: each lens a cluster of the mesh's vertices along X, coloured through a vertex colour */
class ShiftLights {
  private readonly mesh: THREE.Mesh;
  private readonly originalMaterial: THREE.Material;
  private readonly originalGeometry: THREE.BufferGeometry;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.MeshBasicMaterial;
  /** Lets the lenses' glow go from the cabin's backlight (cabin-backlight.ts) */
  private readonly unlit: () => void;
  private readonly colors: THREE.BufferAttribute;
  /** Each vertex's lens, numbered from the driver's left */
  private readonly lensOf: Int16Array;
  private readonly lensCount: number;
  private readonly revRange: readonly [number, number];
  private shown = "";

  static from(root: THREE.Object3D, revRange: readonly [number, number]): ShiftLights | null {
    const mesh = findMesh(root, EVO_LIGHTS_MATERIAL);
    return mesh ? new ShiftLights(mesh, revRange) : null;
  }

  private constructor(mesh: THREE.Mesh, revRange: readonly [number, number]) {
    this.mesh = mesh;
    this.revRange = revRange;
    this.originalMaterial = mesh.material as THREE.Material;
    this.originalGeometry = mesh.geometry;
    const pos = mesh.geometry.getAttribute("position") as THREE.BufferAttribute;

    // Lenses from the driver's left (model +X) to right: split the vertices' X where they leave a gap
    const xs = Array.from({ length: pos.count }, (_, i) => pos.getX(i)).sort((a, b) => b - a);
    const starts: number[] = [xs[0]];
    for (let i = 1; i < xs.length; i++) if (xs[i - 1] - xs[i] > LED_GAP_M) starts.push(xs[i]);
    this.lensCount = starts.length;
    this.lensOf = new Int16Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      let lens = 0;
      while (lens + 1 < starts.length && x <= starts[lens + 1] + 1e-6) lens++;
      this.lensOf[i] = lens;
    }

    // Shares the template's buffers; only the colours are this car's
    const geometry = new THREE.BufferGeometry();
    for (const name in mesh.geometry.attributes) geometry.setAttribute(name, mesh.geometry.getAttribute(name));
    if (mesh.geometry.index) geometry.setIndex(mesh.geometry.index);
    this.colors = new THREE.BufferAttribute(new Float32Array(pos.count * 3), 3);
    geometry.setAttribute("color", this.colors);
    this.geometry = geometry;
    this.material = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
    // The lit lenses at LED_GLOW in daylight, dimmed at night with the cabin's screens
    this.unlit = backlitColor(this.material, new THREE.Color(1, 1, 1));
    mesh.geometry = geometry;
    mesh.material = this.material;
    this.paint(0, false);
  }

  update(rpm: number, nowMs: number): void {
    const [start, shift] = this.revRange;
    const stages = Math.ceil(this.lensCount / 2);
    const atShift = rpm >= shift;
    const lit = atShift
      ? stages
      : rpm < start
        ? 0
        : Math.min(stages, 1 + Math.floor(((rpm - start) / Math.max(1, shift - start)) * stages));
    const blinkOn = !atShift || Math.floor((nowMs / 1000) * LED_BLINK_HZ * 2) % 2 === 0;
    this.paint(blinkOn ? lit : 0, atShift);
  }

  dispose(): void {
    this.mesh.geometry = this.originalGeometry;
    this.mesh.material = this.originalMaterial;
    this.unlit();
    this.geometry.dispose();
    this.material.dispose();
  }

  /** Lights the outer `lit` pairs (blue for all of them at the shift point); a no-op when nothing changed */
  private paint(lit: number, atShift: boolean): void {
    const key = `${lit}${atShift ? "s" : ""}`;
    if (key === this.shown) return;
    this.shown = key;
    const stages = Math.ceil(this.lensCount / 2);
    const arr = this.colors.array as Float32Array;
    for (let i = 0; i < this.lensOf.length; i++) {
      const lens = this.lensOf[i];
      const stage = Math.min(lens, this.lensCount - 1 - lens);
      const k = stages > 1 ? stage / (stages - 1) : 1;
      const on = stage < lit;
      const rgb = !on ? LED_OFF : atShift ? LED_BLUE : k < 0.4 ? LED_GREEN : k < 0.7 ? LED_YELLOW : LED_RED;
      const glow = on ? LED_GLOW : 1;
      arr[i * 3] = rgb[0] * glow;
      arr[i * 3 + 1] = rgb[1] * glow;
      arr[i * 3 + 2] = rgb[2] * glow;
    }
    this.colors.needsUpdate = true;
  }
}

export interface Gt3DashExtra {
  /** Live delta to the best lap, ms (+ = slower) */
  deltaMs?: number | null;
  /** Most recently applied live-tuner MPS preset, for the steering-wheel LCD confirmation popup */
  presetNotice?: { name: string; seq: number } | null;
}

/** Common interface for live wheel/dash displays driven by `PortedWheelDash` */
export interface LiveWheelScreen {
  update(t: CarTelemetry, nowMs: number, extra?: Gt3DashExtra): void;
  dispose(): void;
}

/** Creates the live Bosch/Cosworth-style steering-wheel LCD for the LC-LMDH (`light_004` under `STEER`). */
export function createLmdhWheelScreen(steer: THREE.Object3D, revRange: readonly [number, number]): LiveWheelScreen | null {
  const screen = LiveScreen.create(lmdhSurface(steer), LMDH_PAGE, revRange);
  if (!screen) return null;
  return {
    update: (t, nowMs, extra) => screen.update(t, nowMs, extra?.deltaMs ?? null),
    dispose: () => screen.dispose(),
  };
}

export type DashPageId = "ddu" | "bmw" | "lmdh";

/** Headless/test helper: draws one dash page onto a supplied 2D canvas context. */
export function drawDashPage(
  pageId: DashPageId,
  ctx: CanvasRenderingContext2D,
  t: CarTelemetry | null,
  revRange: readonly [number, number],
  deltaMs: number | null = null,
  nowMs = 0
): void {
  const page = pageId === "ddu" ? DDU_PAGE : pageId === "bmw" ? BMW_PAGE : LMDH_PAGE;
  const painter = new Painter(ctx, revRange);
  const state = new DashState();
  if (t) state.track(t, nowMs);
  painter.rect({ x: 0, y: 0, w: page.width, h: page.height }, "#000");
  page.draw(painter, t, deltaMs, nowMs, state);
}

/** A GT3 body's live dash (the Evo's screen and shift lights, or the BMW's screen), on a rig whose model has loaded */
export class Gt3DashDisplay {
  readonly found: boolean;
  private readonly screen: LiveScreen | null;
  private readonly lights: ShiftLights | null;

  /** `revRange`: where the shift lights start and the shift point (rpm), `revRangeFor` the car's vehicle model */
  constructor(root: THREE.Object3D, revRange: readonly [number, number]) {
    // The Evo's screen and the LC-GT3's run the DDU page (both 4:3); the BMW's photo patch its own
    const ddu = evoSurface(root) ?? lcGt3Surface(root);
    this.screen = ddu
      ? LiveScreen.create(ddu, DDU_PAGE, revRange)
      : LiveScreen.create(bmwSurface(root), BMW_PAGE, revRange);
    this.lights = ShiftLights.from(root, revRange);
    this.found = this.screen !== null || this.lights !== null;
  }

  update(t: CarTelemetry, nowMs: number, extra: Gt3DashExtra = {}): void {
    this.screen?.update(t, nowMs, extra.deltaMs ?? null);
    this.lights?.update(Number.isFinite(t.rpm) ? t.rpm : 0, nowMs);
  }

  dispose(): void {
    this.screen?.dispose();
    this.lights?.dispose();
  }
}

/**
 * The Evo's mirror glass and rear-view monitor, for `WingMirrors`' glass patches: one material on four islands of one
 * mesh, each with the box (the model's car frame, the mesh's parent's space) and the way it faces, from the GLB
 */
const EVO_MIRROR_ISLANDS: readonly { min: [number, number, number]; max: [number, number, number]; facing: [number, number, number] }[] = [
  // Rear-view camera monitor, on the dash right of the wheel, turned toward the driver
  { min: [0.03, 0.75, 0.02], max: [0.2, 0.865, 0.105], facing: [0.27, 0.19, -0.95] },
  // Interior mirror under the roof
  { min: [-0.12, 1.005, 0.05], max: [0.12, 1.085, 0.075], facing: [0, 0, -1] },
  // Left and right wing mirrors, each turned in toward the driver
  { min: [0.85, 0.855, -0.025], max: [1.025, 0.96, 0.07], facing: [-0.44, 0, -0.9] },
  { min: [-1.025, 0.855, -0.025], max: [-0.85, 0.96, 0.07], facing: [0.44, 0, -0.9] },
];

export function gt3MirrorPatches(root: THREE.Object3D): GlassPatch[] {
  // Unreal's default material name could turn up in another export: only the Evo body, known by its dash screen
  const frame = findMesh(root, EVO_SCREEN_MATERIAL) ? findMesh(root, EVO_MIRROR_MATERIAL)?.parent : null;
  if (!frame) return [];
  return EVO_MIRROR_ISLANDS.map((island) => ({
    material: EVO_MIRROR_MATERIAL,
    frame,
    box: new THREE.Box3(new THREE.Vector3(...island.min), new THREE.Vector3(...island.max)),
    facing: new THREE.Vector3(...island.facing).normalize(),
  }));
}
