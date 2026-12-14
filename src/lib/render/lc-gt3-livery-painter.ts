import * as THREE from "three";
import { liveryAtlasSize } from "@/lib/render/livery-atlas-size";
import { PORTED_PROJECTION } from "@/lib/render/livery-projection";
import type { LiveryFinish } from "@/types/f1";

/**
 * The LC-GT3's own liveries (`public/cars/lc-gt3/model/lc-gt3.glb`), drawn in code on the shared 2048x2048 5-panel
 * atlas (`PORTED_PROJECTION`: top, left side, right side, rear, front) that `ported-procedural-livery.ts` projects onto
 * the body's paint (`body_paint_primary`, `body_paint_accent`; carbon, glass, lamps and trim keep their own look).
 * The atlas is calibrated to `PROCEDURAL_BODY_PROFILES["lc-gt3"]`; the panels and the body's outline in each are in
 * the paint template, `docs/livery-templates/lc-gt3/lc-gt3-template.png` (and its line overlay; `npx tsx
 * scripts/cars/build-livery-templates.ts --models public/cars lc-gt3`).
 *
 * Every livery here is LibreCorsa's own: no real team, sponsor, brand or driver. The factory white and teal is the
 * model's own paint (`useModelPaint`, `src/lib/cars/lc-gt3-skins.ts`), not drawn here.
 */

export const LC_GT3_ATLAS_SIZE: number = PORTED_PROJECTION.atlasSize;

const TOP_H = PORTED_PROJECTION.panels.top.h; // 832
const SIDE_H = PORTED_PROJECTION.panels.left.h; // 448
const LEFT_Y = PORTED_PROJECTION.panels.left.y; // 832
const RIGHT_Y = PORTED_PROJECTION.panels.right.y; // 1280
const BOTTOM_Y = PORTED_PROJECTION.panels.rear.y; // 1728
const BOTTOM_H = PORTED_PROJECTION.panels.rear.h; // 320
const HALF_W = PORTED_PROJECTION.panels.rear.w; // 1024

export interface LcGt3LiverySpec {
  id: string;
  name: string;
  number: string;
  finish: LiveryFinish;
  swatch: readonly [string, string] | readonly [string, string, string];
  /** The colour under everything, and what a canvas without 2D drawing falls back to */
  primary: string;
  /** How much of the bodywork's carbon stays bare (0..1), as the other painters use it */
  carbonExposure: number;
  /** Draws the livery on the full-size atlas (the context is already scaled to LC_GT3_ATLAS_SIZE) */
  paint: (ctx: CanvasRenderingContext2D) => void;
}

// ---------------------------------------------------------------------------
// Geometry & Canvas2D Helpers calibrated to lc-gt3-template.png
// ---------------------------------------------------------------------------

interface SideMapper {
  isLeft: boolean;
  x: (zN: number) => number;
  y: (yN: number) => number;
  pts: (coords: readonly (readonly [number, number])[]) => [number, number][];
}

interface PlateStyle {
  bg: string;
  text: string;
  headerBg: string;
  headerText: string;
  headerLabel: string;
  border: string;
  accent?: string;
}

const topX = (zN: number): number => zN * LC_GT3_ATLAS_SIZE;
const topY = (xN: number): number => (0.5 - xN * 0.5) * TOP_H;
const topPts = (coords: readonly (readonly [number, number])[]): [number, number][] =>
  coords.map(([zN, xN]) => [topX(zN), topY(xN)]);

const rearX = (xN: number): number => (0.5 - xN * 0.5) * HALF_W;
const frontX = (xN: number): number => HALF_W + (0.5 + xN * 0.5) * HALF_W;
const endY = (yN: number): number => BOTTOM_Y + (1 - yN) * BOTTOM_H;

function makeSideMapper(isLeft: boolean): SideMapper {
  const y0 = isLeft ? LEFT_Y : RIGHT_Y;
  const x = (zN: number) => (isLeft ? (1 - zN) * LC_GT3_ATLAS_SIZE : zN * LC_GT3_ATLAS_SIZE);
  const y = (yN: number) => y0 + (1 - yN) * SIDE_H;
  return { isLeft, x, y, pts: (coords) => coords.map(([zN, yN]) => [x(zN), y(yN)]) };
}

function clipRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, draw: () => void): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  draw();
  ctx.restore();
}

function paintTop(ctx: CanvasRenderingContext2D, fn: () => void): void {
  clipRect(ctx, 0, 0, LC_GT3_ATLAS_SIZE, TOP_H, fn);
}

function paintSides(ctx: CanvasRenderingContext2D, fn: (m: SideMapper) => void): void {
  for (const isLeft of [true, false]) {
    const m = makeSideMapper(isLeft);
    clipRect(ctx, 0, isLeft ? LEFT_Y : RIGHT_Y, LC_GT3_ATLAS_SIZE, SIDE_H, () => fn(m));
  }
}

function paintRear(ctx: CanvasRenderingContext2D, fn: () => void): void {
  clipRect(ctx, 0, BOTTOM_Y, HALF_W, BOTTOM_H, fn);
}

function paintFront(ctx: CanvasRenderingContext2D, fn: () => void): void {
  clipRect(ctx, HALF_W, BOTTOM_Y, HALF_W, BOTTOM_H, fn);
}

function createCarbonFill(ctx: CanvasRenderingContext2D): CanvasPattern | string {
  if (typeof document === "undefined" || typeof ctx.createPattern !== "function") return "#11151b";
  const tile = document.createElement("canvas");
  tile.width = 16;
  tile.height = 16;
  const tc = tile.getContext("2d");
  if (!tc || typeof tc.fillRect !== "function") return "#11151b";
  tc.fillStyle = "#10141a";
  tc.fillRect(0, 0, 16, 16);
  for (let y = 0; y < 16; y += 4) {
    for (let x = 0; x < 16; x += 4) {
      const p = ((x + y) / 4) % 4;
      tc.fillStyle = p < 2 ? "#1a2029" : "#0c1015";
      tc.fillRect(x, y, 4, 4);
    }
  }
  return ctx.createPattern(tile, "repeat") ?? "#11151b";
}

function fillPoly(
  ctx: CanvasRenderingContext2D,
  pts: readonly (readonly [number, number])[],
  fill: string | CanvasGradient | CanvasPattern
): void {
  if (pts.length < 3) return;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
}

function strokePolyline(
  ctx: CanvasRenderingContext2D,
  pts: readonly (readonly [number, number])[],
  color: string,
  width: number
): void {
  if (pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineJoin = "round";
  ctx.lineCap = "butt";
  ctx.stroke();
}

function fillTopMirror(
  ctx: CanvasRenderingContext2D,
  coords: readonly (readonly [number, number])[],
  fill: string | CanvasGradient | CanvasPattern
): void {
  fillPoly(ctx, topPts(coords), fill);
  fillPoly(ctx, topPts(coords.map(([z, x]) => [z, -x] as const)), fill);
}

function strokeTopMirror(
  ctx: CanvasRenderingContext2D,
  coords: readonly (readonly [number, number])[],
  color: string,
  width: number
): void {
  strokePolyline(ctx, topPts(coords), color, width);
  strokePolyline(ctx, topPts(coords.map(([z, x]) => [z, -x] as const)), color, width);
}

interface TextOpts {
  italic?: boolean;
  weight?: number;
  maxW?: number;
  outline?: string;
  outlineW?: number;
}

function drawStyledText(ctx: CanvasRenderingContext2D, text: string, fontPx: number, color: string, opts?: TextOpts): void {
  if (typeof ctx.fillText !== "function") return;
  const weight = opts?.weight ?? 900;
  ctx.font = `${opts?.italic ? "italic " : ""}${weight} ${fontPx}px "Arial Black", Arial, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if (opts?.outline && typeof ctx.strokeText === "function") {
    ctx.strokeStyle = opts.outline;
    ctx.lineWidth = opts.outlineW ?? Math.max(3, fontPx * 0.12);
    ctx.lineJoin = "round";
    ctx.strokeText(text, 0, 0, opts.maxW);
  }
  ctx.fillStyle = color;
  ctx.fillText(text, 0, 0, opts?.maxW);
}

/** Draws top-panel text reading upright when viewed from ahead of the car */
function drawTopText(
  ctx: CanvasRenderingContext2D,
  text: string,
  zN: number,
  xN: number,
  fontPx: number,
  color: string,
  opts?: TextOpts
): void {
  ctx.save();
  ctx.translate(topX(zN), topY(xN));
  ctx.rotate(-Math.PI / 2);
  drawStyledText(ctx, text, fontPx, color, opts);
  ctx.restore();
}

/** Draws right-reading text on either side panel */
function drawSideText(
  ctx: CanvasRenderingContext2D,
  m: SideMapper,
  text: string,
  zN: number,
  yN: number,
  fontPx: number,
  color: string,
  opts?: TextOpts
): void {
  ctx.save();
  ctx.translate(m.x(zN), m.y(yN));
  drawStyledText(ctx, text, fontPx, color, opts);
  ctx.restore();
}

/** Draws right-reading text on the rear or front fascia panel */
function drawEndText(
  ctx: CanvasRenderingContext2D,
  isRear: boolean,
  text: string,
  xN: number,
  yN: number,
  fontPx: number,
  color: string,
  opts?: TextOpts
): void {
  ctx.save();
  ctx.translate(isRear ? rearX(xN) : frontX(xN), endY(yN));
  drawStyledText(ctx, text, fontPx, color, opts);
  ctx.restore();
}

/** Draws a crisp GT3 framed number plate with chamfered accents and class header */
function drawGt3Plate(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  w: number,
  h: number,
  number: string,
  style: PlateStyle,
  rotationRad = 0
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rotationRad);
  const x0 = -w / 2;
  const y0 = -h / 2;
  const headerH = h * 0.25;

  // Soft drop shadow
  ctx.fillStyle = "rgba(0,0,0,0.34)";
  ctx.fillRect(x0 + 3, y0 + 3, w, h);

  // Plate field
  ctx.fillStyle = style.bg;
  ctx.fillRect(x0, y0, w, h);

  // Class header bar
  ctx.fillStyle = style.headerBg;
  ctx.fillRect(x0, y0, w, headerH);

  // Thin accent separator under header
  if (style.accent) {
    ctx.fillStyle = style.accent;
    ctx.fillRect(x0, y0 + headerH, w, Math.max(3, h * 0.032));
  }

  // Border frame
  ctx.strokeStyle = style.border;
  ctx.lineWidth = Math.max(3, w * 0.028);
  ctx.strokeRect(x0, y0, w, h);

  // Header label
  if (typeof ctx.fillText === "function") {
    ctx.fillStyle = style.headerText;
    ctx.font = `900 ${Math.round(headerH * 0.62)}px "Arial Black", Arial, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(style.headerLabel, 0, y0 + headerH * 0.54, w * 0.88);

    // Racing number
    const numPx = Math.round(h * (number.length >= 3 ? 0.44 : number.length === 2 ? 0.54 : 0.6));
    ctx.fillStyle = style.text;
    ctx.font = `italic 900 ${numPx}px "Arial Black", Impact, Arial, sans-serif`;
    ctx.fillText(number, -1, y0 + headerH + (h - headerH) * 0.54, w * 0.86);
  }
  ctx.restore();
}

/** Paints the LC-GT3's door mirror housings on top/front/rear panels (isolated outboard of the A-pillars) */
function paintMirrorCaps(ctx: CanvasRenderingContext2D, base: string, stripe?: string): void {
  // Top view: mirrors protrude cleanly at zN 0.462..0.508, |xN| 0.84..1.00
  paintTop(ctx, () => {
    fillTopMirror(
      ctx,
      [
        [0.462, 0.84],
        [0.508, 0.84],
        [0.508, 1.0],
        [0.462, 1.0],
      ],
      base
    );
    if (stripe) {
      fillTopMirror(
        ctx,
        [
          [0.483, 0.845],
          [0.495, 0.845],
          [0.495, 1.0],
          [0.483, 1.0],
        ],
        stripe
      );
    }
  });
  // Rear & Front views: isolated mirror lozenges in the top outer corners (|xN| 0.80..1.00, yN 0.64..0.78)
  paintRear(ctx, () => {
    const yTop = endY(0.78);
    const h = endY(0.64) - yTop;
    ctx.fillStyle = base;
    ctx.fillRect(0, yTop, HALF_W * 0.11, h);
    ctx.fillRect(HALF_W * 0.89, yTop, HALF_W * 0.11, h);
    if (stripe) {
      ctx.fillStyle = stripe;
      ctx.fillRect(0, endY(0.725), HALF_W * 0.11, 7);
      ctx.fillRect(HALF_W * 0.89, endY(0.725), HALF_W * 0.11, 7);
    }
  });
  paintFront(ctx, () => {
    const yTop = endY(0.78);
    const h = endY(0.64) - yTop;
    ctx.fillStyle = base;
    ctx.fillRect(HALF_W, yTop, HALF_W * 0.11, h);
    ctx.fillRect(HALF_W + HALF_W * 0.89, yTop, HALF_W * 0.11, h);
    if (stripe) {
      ctx.fillStyle = stripe;
      ctx.fillRect(HALF_W, endY(0.725), HALF_W * 0.11, 7);
      ctx.fillRect(HALF_W + HALF_W * 0.89, endY(0.725), HALF_W * 0.11, 7);
    }
  });
}

/** Subtle motorsport tow-arrow & quick-fill fuel ring stencils (placed on clean paint zones) */
function paintRaceStencils(
  ctx: CanvasRenderingContext2D,
  arrowColor: string,
  fuelRingColor: string,
  frontArrowXN = 0.24
): void {
  paintTop(ctx, () => {
    // Front tow-point triangle (nose left-of-centre)
    fillPoly(
      ctx,
      topPts([
        [0.972, frontArrowXN],
        [0.954, frontArrowXN - 0.018],
        [0.954, frontArrowXN + 0.018],
      ]),
      arrowColor
    );
    // Rear tow-point triangle (rear deck)
    fillPoly(
      ctx,
      topPts([
        [0.028, -0.22],
        [0.046, -0.202],
        [0.046, -0.238],
      ]),
      arrowColor
    );
    // Quick-fill fuel coupling ring on right rear quarter (zN ~0.175, xN ~-0.805)
    ctx.save();
    ctx.beginPath();
    ctx.arc(topX(0.175), topY(-0.805), 22, 0, Math.PI * 2);
    ctx.strokeStyle = fuelRingColor;
    ctx.lineWidth = 3.5;
    ctx.stroke();
    ctx.restore();
  });
}

// ---------------------------------------------------------------------------
// Original Hand-Coded Vector Emblems (pure Canvas 2D geometry)
// ---------------------------------------------------------------------------

/** LibreCorsa hexagonal wing crest */
function drawLcHexCrest(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  fill: string,
  accent: string,
  stroke: string,
  rot = 0
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rot);
  // Stretched motorsport hexagon
  ctx.beginPath();
  ctx.moveTo(-r * 1.15, 0);
  ctx.lineTo(-r * 0.58, -r * 0.72);
  ctx.lineTo(r * 0.58, -r * 0.72);
  ctx.lineTo(r * 1.15, 0);
  ctx.lineTo(r * 0.58, r * 0.72);
  ctx.lineTo(-r * 0.58, r * 0.72);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = Math.max(2, r * 0.11);
  ctx.stroke();

  // Inner twin forward speed chevrons
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.moveTo(-r * 0.52, -r * 0.34);
  ctx.lineTo(-r * 0.08, -r * 0.34);
  ctx.lineTo(r * 0.22, 0);
  ctx.lineTo(-r * 0.08, r * 0.34);
  ctx.lineTo(-r * 0.52, r * 0.34);
  ctx.lineTo(-r * 0.22, 0);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = stroke;
  ctx.beginPath();
  ctx.moveTo(r * 0.14, -r * 0.34);
  ctx.lineTo(r * 0.42, -r * 0.34);
  ctx.lineTo(r * 0.72, 0);
  ctx.lineTo(r * 0.42, r * 0.34);
  ctx.lineTo(r * 0.14, r * 0.34);
  ctx.lineTo(r * 0.44, 0);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/** Svalbrik 4-point compass-wing emblem */
function drawNordCompass(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  primary: string,
  accent: string,
  highlight: string,
  rot = 0
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rot);
  // Outer crisp ring
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.94, 0, Math.PI * 2);
  ctx.fillStyle = primary;
  ctx.fill();
  ctx.strokeStyle = highlight;
  ctx.lineWidth = Math.max(2, r * 0.1);
  ctx.stroke();

  // 4-point star
  ctx.beginPath();
  ctx.moveTo(0, -r * 0.78);
  ctx.lineTo(r * 0.22, -r * 0.22);
  ctx.lineTo(r * 0.78, 0);
  ctx.lineTo(r * 0.22, r * 0.22);
  ctx.lineTo(0, r * 0.78);
  ctx.lineTo(-r * 0.22, r * 0.22);
  ctx.lineTo(-r * 0.78, 0);
  ctx.lineTo(-r * 0.22, -r * 0.22);
  ctx.closePath();
  ctx.fillStyle = accent;
  ctx.fill();

  // Inner diamond highlight
  ctx.beginPath();
  ctx.moveTo(0, -r * 0.32);
  ctx.lineTo(r * 0.32, 0);
  ctx.lineTo(0, r * 0.32);
  ctx.lineTo(-r * 0.32, 0);
  ctx.closePath();
  ctx.fillStyle = highlight;
  ctx.fill();
  ctx.restore();
}

/** Roscorvo classic crest shield */
function drawVermigliaShield(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  red: string,
  gold: string,
  ivory: string,
  rot = 0
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rot);
  ctx.beginPath();
  ctx.moveTo(-r * 0.78, -r * 0.85);
  ctx.lineTo(r * 0.78, -r * 0.85);
  ctx.lineTo(r * 0.78, r * 0.05);
  ctx.quadraticCurveTo(r * 0.72, r * 0.65, 0, r * 0.98);
  ctx.quadraticCurveTo(-r * 0.72, r * 0.65, -r * 0.78, r * 0.05);
  ctx.closePath();
  ctx.fillStyle = red;
  ctx.fill();
  ctx.strokeStyle = gold;
  ctx.lineWidth = Math.max(2.5, r * 0.14);
  ctx.stroke();

  // Ivory diagonal sash + gold V chevron
  ctx.save();
  ctx.clip();
  ctx.fillStyle = ivory;
  ctx.beginPath();
  ctx.moveTo(-r, -r * 0.25);
  ctx.lineTo(r, -r * 0.25);
  ctx.lineTo(r, r * 0.12);
  ctx.lineTo(-r, r * 0.12);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = gold;
  ctx.lineWidth = Math.max(2, r * 0.11);
  ctx.beginPath();
  ctx.moveTo(-r * 0.45, -r * 0.56);
  ctx.lineTo(0, r * 0.56);
  ctx.lineTo(r * 0.45, -r * 0.56);
  ctx.stroke();
  ctx.restore();
  ctx.restore();
}

/** Halvorn geometric rising-horizon disc emblem */
function drawHorizonArc(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  orange: string,
  amber: string,
  bone: string,
  navy: string,
  rot = 0
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rot);
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.96, 0, Math.PI * 2);
  ctx.fillStyle = navy;
  ctx.fill();
  ctx.strokeStyle = bone;
  ctx.lineWidth = Math.max(2, r * 0.09);
  ctx.stroke();

  // Upper half rising sun
  ctx.beginPath();
  ctx.arc(0, r * 0.06, r * 0.64, Math.PI, 0, false);
  ctx.closePath();
  ctx.fillStyle = orange;
  ctx.fill();

  // Inner amber core
  ctx.beginPath();
  ctx.arc(0, r * 0.06, r * 0.36, Math.PI, 0, false);
  ctx.closePath();
  ctx.fillStyle = amber;
  ctx.fill();

  // Three horizontal dusk horizon bars
  ctx.fillStyle = bone;
  ctx.fillRect(-r * 0.72, r * 0.14, r * 1.44, r * 0.11);
  ctx.fillStyle = orange;
  ctx.fillRect(-r * 0.56, r * 0.34, r * 1.12, r * 0.1);
  ctx.fillStyle = amber;
  ctx.fillRect(-r * 0.36, r * 0.53, r * 0.72, r * 0.09);
  ctx.restore();
}

/** Keldberg twin-peak alpine diamond emblem */
function drawAlpineCrest(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  pine: string,
  copper: string,
  cream: string,
  rot = 0
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rot);
  ctx.beginPath();
  ctx.moveTo(0, -r * 0.95);
  ctx.lineTo(r * 0.95, 0);
  ctx.lineTo(0, r * 0.95);
  ctx.lineTo(-r * 0.95, 0);
  ctx.closePath();
  ctx.fillStyle = pine;
  ctx.fill();
  ctx.strokeStyle = copper;
  ctx.lineWidth = Math.max(2.5, r * 0.12);
  ctx.stroke();

  // Twin alpine mountain chevrons
  ctx.fillStyle = cream;
  ctx.beginPath();
  ctx.moveTo(-r * 0.58, r * 0.22);
  ctx.lineTo(-r * 0.16, -r * 0.44);
  ctx.lineTo(r * 0.08, -r * 0.04);
  ctx.lineTo(r * 0.28, -r * 0.36);
  ctx.lineTo(r * 0.58, r * 0.22);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = copper;
  ctx.fillRect(-r * 0.44, r * 0.32, r * 0.88, r * 0.12);
  ctx.restore();
}

/** Dornvek angular stealth prism mark */
function drawStealthPrism(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  volt: string,
  graphite: string,
  dark: string,
  rot = 0
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rot);
  ctx.beginPath();
  ctx.moveTo(-r * 0.95, r * 0.45);
  ctx.lineTo(-r * 0.35, -r * 0.72);
  ctx.lineTo(r * 0.95, -r * 0.45);
  ctx.lineTo(r * 0.35, r * 0.72);
  ctx.closePath();
  ctx.fillStyle = dark;
  ctx.fill();
  ctx.strokeStyle = volt;
  ctx.lineWidth = Math.max(2.5, r * 0.11);
  ctx.stroke();

  // Fractured volt & graphite inner blades
  ctx.fillStyle = volt;
  ctx.beginPath();
  ctx.moveTo(-r * 0.52, r * 0.25);
  ctx.lineTo(-r * 0.02, -r * 0.45);
  ctx.lineTo(r * 0.18, -r * 0.45);
  ctx.lineTo(-r * 0.32, r * 0.25);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = graphite;
  ctx.beginPath();
  ctx.moveTo(r * 0.04, r * 0.42);
  ctx.lineTo(r * 0.54, -r * 0.28);
  ctx.lineTo(r * 0.3, -r * 0.28);
  ctx.lineTo(-r * 0.2, r * 0.42);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

// ---------------------------------------------------------------------------
// 6 Bespoke Original LC-GT3 Livery Painters
// ---------------------------------------------------------------------------

/**
 * 1. #4 LibreCorsa Works Inverted (works alternate of the factory white-and-teal #3)
 */
function paintWorksInverted(ctx: CanvasRenderingContext2D): void {
  const tealDark = "#004e58";
  const tealMid = "#006d78";
  const tealBright = "#008794";
  const white = "#eef2f5";
  const mint = "#2dd4bf";
  const dark = "#10151b";
  const carbon = createCarbonFill(ctx);

  const plate: PlateStyle = {
    bg: white,
    text: "#0b1117",
    headerBg: tealMid,
    headerText: "#ffffff",
    headerLabel: "LC-GT3",
    border: dark,
    accent: mint,
  };

  paintTop(ctx, () => {
    const g = ctx.createLinearGradient(0, 0, LC_GT3_ATLAS_SIZE, 0);
    g.addColorStop(0, tealDark);
    g.addColorStop(0.48, tealBright);
    g.addColorStop(1, tealMid);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, LC_GT3_ATLAS_SIZE, TOP_H);

    // Sculpted obsidian-carbon central bonnet spine running cleanly between the two leaf vents
    fillPoly(
      ctx,
      topPts([
        [0.60, -0.30],
        [0.955, -0.20],
        [0.985, 0.0],
        [0.955, 0.20],
        [0.60, 0.30],
      ]),
      carbon
    );
    // Glacier-white & aqua-mint contour rails hugging the central bonnet spine
    fillTopMirror(
      ctx,
      [
        [0.60, 0.295],
        [0.955, 0.195],
        [0.96, 0.228],
        [0.60, 0.335],
      ],
      white
    );
    strokeTopMirror(
      ctx,
      [
        [0.60, 0.285],
        [0.952, 0.185],
        [0.98, 0.0],
      ],
      mint,
      5
    );

    // Inverted factory shoulder swooshes along outer flanks, C-pillars & rear haunches
    fillTopMirror(
      ctx,
      [
        [0.01, 0.56],
        [0.14, 0.64],
        [0.34, 0.72],
        [0.68, 0.80],
        [0.78, 0.86],
        [0.74, 0.94],
        [0.32, 0.88],
        [0.08, 0.84],
        [0.01, 0.78],
      ],
      white
    );
    strokeTopMirror(
      ctx,
      [
        [0.02, 0.555],
        [0.14, 0.635],
        [0.34, 0.715],
        [0.68, 0.795],
      ],
      mint,
      6
    );

    // Subtle dark carbon roof spine framed by crisp white outer roof rails
    fillPoly(
      ctx,
      topPts([
        [0.27, -0.34],
        [0.47, -0.34],
        [0.47, 0.34],
        [0.27, 0.34],
      ]),
      dark
    );
    fillTopMirror(
      ctx,
      [
        [0.27, 0.34],
        [0.47, 0.34],
        [0.47, 0.42],
        [0.27, 0.42],
      ],
      white
    );

    // Rear deck glacier-white lip band
    fillPoly(
      ctx,
      topPts([
        [0.0, -0.82],
        [0.055, -0.82],
        [0.055, 0.82],
        [0.0, 0.82],
      ]),
      white
    );

    // Hood GT3 plate, LC crest, nose wordmark, and roof #4
    drawGt3Plate(ctx, topX(0.765), topY(0), 146, 134, "4", plate, -Math.PI / 2);
    drawLcHexCrest(ctx, topX(0.935), topY(0), 25, tealMid, mint, white, -Math.PI / 2);
    drawTopText(ctx, "LIBRECORSA", 0.88, 0, 21, white, { italic: true, maxW: 160, outline: dark, outlineW: 3.5 });
    drawTopText(ctx, "4", 0.37, 0, 118, white, { italic: true, outline: mint, outlineW: 5 });
    drawTopText(ctx, "WORKS", 0.305, 0, 22, mint, { italic: true, maxW: 210 });
  });

  paintSides(ctx, (m) => {
    const y0 = m.isLeft ? LEFT_Y : RIGHT_Y;
    const g = ctx.createLinearGradient(0, y0, 0, y0 + SIDE_H);
    g.addColorStop(0, tealBright);
    g.addColorStop(0.55, tealMid);
    g.addColorStop(1, tealDark);
    ctx.fillStyle = g;
    ctx.fillRect(0, y0, LC_GT3_ATLAS_SIZE, SIDE_H);

    // Carbon lower sill
    fillPoly(
      ctx,
      m.pts([
        [0.0, 0.0],
        [1.0, 0.0],
        [1.0, 0.145],
        [0.0, 0.145],
      ]),
      carbon
    );

    // Signature LC-GT3 shoulder swoosh (white on teal, mirroring the factory teal on white!)
    fillPoly(
      ctx,
      m.pts([
        [0.02, 0.56],
        [0.24, 0.625],
        [0.34, 0.615],
        [0.54, 0.585],
        [0.74, 0.585],
        [0.78, 0.565],
        [0.54, 0.545],
        [0.34, 0.565],
        [0.22, 0.585],
        [0.02, 0.515],
      ]),
      white
    );
    strokePolyline(
      ctx,
      m.pts([
        [0.02, 0.515],
        [0.22, 0.585],
        [0.34, 0.565],
        [0.54, 0.545],
        [0.78, 0.565],
      ]),
      mint,
      4
    );

    // Inverted lower-door L kicking boldly up the rear haunch ahead of the rear wheel arch
    fillPoly(
      ctx,
      m.pts([
        [0.23, 0.145],
        [0.64, 0.145],
        [0.61, 0.215],
        [0.36, 0.215],
        [0.31, 0.34],
        [0.29, 0.445],
        [0.22, 0.445],
      ]),
      white
    );
    strokePolyline(
      ctx,
      m.pts([
        [0.635, 0.215],
        [0.36, 0.215],
        [0.31, 0.34],
        [0.29, 0.445],
      ]),
      mint,
      5
    );

    // Subtle dark carbon roof arch accent
    fillPoly(
      ctx,
      m.pts([
        [0.25, 0.72],
        [0.52, 0.72],
        [0.52, 0.96],
        [0.25, 0.96],
      ]),
      dark
    );

    // Door #4 plate + right-reading LibreCorsa branding
    drawGt3Plate(ctx, m.x(0.495), m.y(0.41), 116, 108, "4", plate);
    drawSideText(ctx, m, "LIBRECORSA", 0.388, 0.445, 34, white, {
      italic: true,
      maxW: 235,
      outline: "rgba(0,0,0,0.65)",
      outlineW: 5,
    });
    drawSideText(ctx, m, "WORKS V8", 0.388, 0.34, 19, mint, {
      italic: true,
      maxW: 190,
      outline: "rgba(0,0,0,0.7)",
      outlineW: 3.5,
    });
    drawSideText(ctx, m, "LC MOTORSPORT", 0.618, 0.455, 16, white, {
      italic: true,
      maxW: 150,
      outline: "rgba(0,0,0,0.65)",
      outlineW: 3,
    });
    drawSideText(ctx, m, "LC-GT3", 0.935, 0.23, 14, mint, {
      italic: true,
      maxW: 110,
      outline: "rgba(0,0,0,0.7)",
      outlineW: 3,
    });
  });

  paintFront(ctx, () => {
    ctx.fillStyle = tealMid;
    ctx.fillRect(HALF_W, BOTTOM_Y, HALF_W, BOTTOM_H);
    // Crisp white collar framing the central grille slot + mint chin pinstripe
    ctx.strokeStyle = white;
    ctx.lineWidth = 10;
    ctx.strokeRect(HALF_W + HALF_W * 0.28, endY(0.35), HALF_W * 0.44, endY(0.25) - endY(0.35));
    ctx.fillStyle = mint;
    ctx.fillRect(HALF_W + HALF_W * 0.12, endY(0.16), HALF_W * 0.76, 8);
  });

  paintRear(ctx, () => {
    ctx.fillStyle = dark;
    ctx.fillRect(0, BOTTOM_Y, HALF_W, BOTTOM_H);
    // White tail brow matching rear deck lip + teal accent bar
    ctx.fillStyle = white;
    ctx.fillRect(0, endY(0.66), HALF_W, endY(0.57) - endY(0.66));
    ctx.fillStyle = mint;
    ctx.fillRect(0, endY(0.575), HALF_W, 6);
    drawEndText(ctx, true, "LIBRECORSA", 0, 0.624, 18, tealDark, { italic: true, maxW: 380 });
  });

  paintMirrorCaps(ctx, white, mint);
  paintRaceStencils(ctx, "#ef4444", mint, 0.12);
}

/**
 * 2. #17 Svalbrik Racing (Nordic cobalt blue, glacier white, arctic yellow & frost cyan)
 */
function paintSvalbrikCobalt(ctx: CanvasRenderingContext2D): void {
  const cobaltDark = "#091e4a";
  const cobalt = "#0f2d6b";
  const cobaltBright = "#174299";
  const white = "#f2f5f9";
  const yellow = "#f0c419";
  const cyan = "#38bdf8";
  const dark = "#0c1220";
  const carbon = createCarbonFill(ctx);

  const plate: PlateStyle = {
    bg: white,
    text: "#091326",
    headerBg: yellow,
    headerText: "#091326",
    headerLabel: "LC-GT3",
    border: cobalt,
    accent: cyan,
  };

  paintTop(ctx, () => {
    ctx.fillStyle = white;
    ctx.fillRect(0, 0, LC_GT3_ATLAS_SIZE, TOP_H);

    // Bold cobalt forward nose & fender chevron sweeping back around the bonnet vents
    fillPoly(
      ctx,
      topPts([
        [0.64, -1.0],
        [1.0, -1.0],
        [1.0, 1.0],
        [0.64, 1.0],
        [0.64, 0.44],
        [0.86, 0.24],
        [0.94, 0.0],
        [0.86, -0.24],
        [0.64, -0.44],
      ]),
      cobalt
    );
    // Arctic yellow & frost cyan chevron speed stripes separating cobalt nose from white bonnet
    fillTopMirror(
      ctx,
      [
        [0.61, 0.48],
        [0.86, 0.24],
        [0.94, 0.0],
        [0.90, 0.0],
        [0.82, 0.22],
        [0.57, 0.46],
      ],
      yellow
    );
    fillTopMirror(
      ctx,
      [
        [0.57, 0.46],
        [0.82, 0.22],
        [0.90, 0.0],
        [0.875, 0.0],
        [0.795, 0.205],
        [0.545, 0.445],
      ],
      cyan
    );

    // Cobalt rear haunches flanking rear window + cyan accent border
    fillTopMirror(
      ctx,
      [
        [0.0, 0.48],
        [0.28, 0.56],
        [0.36, 1.0],
        [0.0, 1.0],
      ],
      cobalt
    );
    strokeTopMirror(
      ctx,
      [
        [0.0, 0.48],
        [0.28, 0.56],
        [0.36, 1.0],
      ],
      yellow,
      8
    );

    // Subtle cobalt rear deck centre stripe
    fillPoly(
      ctx,
      topPts([
        [0.0, -0.22],
        [0.123, -0.22],
        [0.123, 0.22],
        [0.0, 0.22],
      ]),
      cobaltDark
    );
    fillPoly(
      ctx,
      topPts([
        [0.116, -0.22],
        [0.125, -0.22],
        [0.125, 0.22],
        [0.116, 0.22],
      ]),
      yellow
    );

    // Hood plate, compass crest, nose wordmark, and roof #17
    drawGt3Plate(ctx, topX(0.755), topY(0), 146, 134, "17", plate, -Math.PI / 2);
    drawNordCompass(ctx, topX(0.862), topY(0), 24, cobaltDark, yellow, white, -Math.PI / 2);
    drawTopText(ctx, "SVALBRIK", 0.948, 0, 23, yellow, { italic: true, maxW: 190, outline: cobaltDark, outlineW: 4 });
    drawTopText(ctx, "17", 0.375, 0, 114, cobalt, { italic: true, outline: yellow, outlineW: 5 });
    drawTopText(ctx, "LUNDVEX AERO", 0.305, 0, 20, cobaltDark, { italic: true, maxW: 230 });
  });

  paintSides(ctx, (m) => {
    const y0 = m.isLeft ? LEFT_Y : RIGHT_Y;
    ctx.fillStyle = white;
    ctx.fillRect(0, y0, LC_GT3_ATLAS_SIZE, SIDE_H);

    // Deep cobalt lower body & front nose block
    const g = ctx.createLinearGradient(0, y0, 0, y0 + SIDE_H);
    g.addColorStop(0, cobaltBright);
    g.addColorStop(1, cobaltDark);
    fillPoly(
      ctx,
      m.pts([
        [0.67, 0.0],
        [1.0, 0.0],
        [1.0, 0.64],
        [0.755, 0.64],
        [0.625, 0.16],
        [0.67, 0.0],
      ]),
      g
    );
    // Lower sill cobalt band + exposed carbon floor lip
    fillPoly(
      ctx,
      m.pts([
        [0.0, 0.0],
        [1.0, 0.0],
        [1.0, 0.12],
        [0.0, 0.12],
      ]),
      carbon
    );
    fillPoly(
      ctx,
      m.pts([
        [0.0, 0.12],
        [0.72, 0.12],
        [0.68, 0.21],
        [0.0, 0.21],
      ]),
      cobalt
    );

    // Cobalt rear haunch & wheel arch sweep
    fillPoly(
      ctx,
      m.pts([
        [0.0, 0.18],
        [0.34, 0.18],
        [0.24, 0.68],
        [0.0, 0.68],
      ]),
      g
    );

    // Forward-slashed arctic-yellow & frost-cyan diagonal blades on front fender and rear haunch
    fillPoly(
      ctx,
      m.pts([
        [0.625, 0.20],
        [0.66, 0.20],
        [0.785, 0.62],
        [0.75, 0.62],
      ]),
      yellow
    );
    fillPoly(
      ctx,
      m.pts([
        [0.602, 0.20],
        [0.625, 0.20],
        [0.75, 0.62],
        [0.727, 0.62],
      ]),
      cyan
    );
    fillPoly(
      ctx,
      m.pts([
        [0.325, 0.20],
        [0.355, 0.20],
        [0.265, 0.66],
        [0.235, 0.66],
      ]),
      yellow
    );
    fillPoly(
      ctx,
      m.pts([
        [0.355, 0.20],
        [0.375, 0.20],
        [0.285, 0.66],
        [0.265, 0.66],
      ]),
      cyan
    );

    // Thin yellow sill pinstripe
    fillPoly(
      ctx,
      m.pts([
        [0.02, 0.205],
        [0.64, 0.205],
        [0.64, 0.222],
        [0.02, 0.222],
      ]),
      yellow
    );

    // Door #17 plate + right-reading sponsors
    drawGt3Plate(ctx, m.x(0.495), m.y(0.415), 116, 108, "17", plate);
    drawSideText(ctx, m, "SVALBRIK", 0.39, 0.45, 34, cobaltDark, {
      italic: true,
      maxW: 230,
      outline: "rgba(255,255,255,0.85)",
      outlineW: 4,
    });
    drawSideText(ctx, m, "LUNDVEX AERO", 0.39, 0.34, 18, "#0284c7", {
      italic: true,
      maxW: 195,
    });
    drawSideText(ctx, m, "KOLDBRIK", 0.605, 0.48, 17, cobaltDark, {
      italic: true,
      maxW: 125,
    });
    drawSideText(ctx, m, "FLUIDS", 0.605, 0.415, 12, "#0284c7", { maxW: 115 });
    drawSideText(ctx, m, "LC-GT3", 0.935, 0.23, 14, yellow, { italic: true, maxW: 110, outline: cobaltDark, outlineW: 3 });
  });

  paintFront(ctx, () => {
    ctx.fillStyle = cobalt;
    ctx.fillRect(HALF_W, BOTTOM_Y, HALF_W, BOTTOM_H);
    ctx.strokeStyle = yellow;
    ctx.lineWidth = 10;
    ctx.strokeRect(HALF_W + HALF_W * 0.28, endY(0.35), HALF_W * 0.44, endY(0.25) - endY(0.35));
    ctx.fillStyle = cyan;
    ctx.fillRect(HALF_W + HALF_W * 0.08, endY(0.16), HALF_W * 0.84, 9);
  });

  paintRear(ctx, () => {
    ctx.fillStyle = cobaltDark;
    ctx.fillRect(0, BOTTOM_Y, HALF_W, BOTTOM_H);
    ctx.fillStyle = white;
    ctx.fillRect(0, endY(0.66), HALF_W, endY(0.575) - endY(0.66));
    ctx.fillStyle = yellow;
    ctx.fillRect(0, endY(0.58), HALF_W, 7);
    drawEndText(ctx, true, "SVALBRIK RACING", 0, 0.624, 18, cobaltDark, { italic: true, maxW: 420 });
  });

  paintMirrorCaps(ctx, yellow, cobalt);
  paintRaceStencils(ctx, "#ef4444", yellow, 0.29);
}

/**
 * 3. #28 Roscorvo GT (Italian vermilion crimson, warm ivory, champagne gold)
 */
function paintRoscorvoVermilion(ctx: CanvasRenderingContext2D): void {
  const redDark = "#8a0c17";
  const red = "#b91624";
  const redBright = "#d41e2e";
  const ivory = "#f5f0e6";
  const gold = "#d4a64a";
  const dark = "#13151a";
  const carbon = createCarbonFill(ctx);

  const plate: PlateStyle = {
    bg: ivory,
    text: "#140c0d",
    headerBg: red,
    headerText: ivory,
    headerLabel: "LC-GT3",
    border: gold,
    accent: gold,
  };

  paintTop(ctx, () => {
    const g = ctx.createLinearGradient(0, 0, LC_GT3_ATLAS_SIZE, 0);
    g.addColorStop(0, redDark);
    g.addColorStop(0.5, redBright);
    g.addColorStop(1, red);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, LC_GT3_ATLAS_SIZE, TOP_H);

    // Classic continuous twin-tapered warm-ivory centerline stripe from tail to nose
    fillTopMirror(
      ctx,
      [
        [0.0, 0.025],
        [0.48, 0.025],
        [0.985, 0.02],
        [0.985, 0.135],
        [0.48, 0.175],
        [0.0, 0.175],
      ],
      ivory
    );
    // Champagne-gold hairline flanking both sides of the twin ivory stripes
    fillTopMirror(
      ctx,
      [
        [0.0, 0.185],
        [0.48, 0.185],
        [0.985, 0.145],
        [0.985, 0.165],
        [0.48, 0.205],
        [0.0, 0.205],
      ],
      gold
    );

    // Sculpted ivory & gold fender darts outboard of the leaf vents
    fillTopMirror(
      ctx,
      [
        [0.64, 0.56],
        [0.90, 0.60],
        [0.86, 0.69],
        [0.60, 0.64],
      ],
      ivory
    );
    strokeTopMirror(
      ctx,
      [
        [0.64, 0.56],
        [0.90, 0.60],
        [0.86, 0.69],
      ],
      gold,
      5
    );

    // Dark carbon rear deck strip with gold border
    fillPoly(
      ctx,
      topPts([
        [0.0, -0.78],
        [0.06, -0.78],
        [0.06, 0.78],
        [0.0, 0.78],
      ]),
      dark
    );
    fillPoly(
      ctx,
      topPts([
        [0.056, -0.78],
        [0.072, -0.78],
        [0.072, 0.78],
        [0.056, 0.78],
      ]),
      gold
    );

    // Hood plate, shield crest, nose wordmark, and roof #28
    drawGt3Plate(ctx, topX(0.765), topY(0), 146, 134, "28", plate, -Math.PI / 2);
    drawVermigliaShield(ctx, topX(0.938), topY(0), 25, redDark, gold, ivory, -Math.PI / 2);
    drawTopText(ctx, "ROSCORVO", 0.88, 0, 20, redDark, { italic: true, maxW: 150, outline: ivory, outlineW: 4.5 });
    drawTopText(ctx, "28", 0.37, 0, 114, redDark, { italic: true, outline: ivory, outlineW: 8 });
    drawTopText(ctx, "BRAMELLO", 0.305, 0, 16, gold, { italic: true, maxW: 160, outline: redDark, outlineW: 3.5 });
  });

  paintSides(ctx, (m) => {
    const y0 = m.isLeft ? LEFT_Y : RIGHT_Y;
    const g = ctx.createLinearGradient(0, y0, 0, y0 + SIDE_H);
    g.addColorStop(0, redBright);
    g.addColorStop(0.6, red);
    g.addColorStop(1, redDark);
    ctx.fillStyle = g;
    ctx.fillRect(0, y0, LC_GT3_ATLAS_SIZE, SIDE_H);

    // Carbon lower sill topped by champagne-gold trim
    fillPoly(
      ctx,
      m.pts([
        [0.0, 0.0],
        [1.0, 0.0],
        [1.0, 0.155],
        [0.0, 0.155],
      ]),
      carbon
    );
    fillPoly(
      ctx,
      m.pts([
        [0.02, 0.155],
        [0.98, 0.155],
        [0.98, 0.185],
        [0.02, 0.185],
      ]),
      gold
    );

    // Sculpted warm-ivory side spear sweeping across the door and rising over the rear haunch
    fillPoly(
      ctx,
      m.pts([
        [0.04, 0.50],
        [0.24, 0.56],
        [0.36, 0.535],
        [0.64, 0.50],
        [0.69, 0.42],
        [0.60, 0.255],
        [0.33, 0.255],
        [0.22, 0.42],
        [0.04, 0.44],
      ]),
      ivory
    );
    strokePolyline(
      ctx,
      m.pts([
        [0.04, 0.50],
        [0.24, 0.56],
        [0.36, 0.535],
        [0.64, 0.50],
        [0.69, 0.42],
        [0.60, 0.255],
        [0.33, 0.255],
        [0.22, 0.42],
        [0.04, 0.44],
      ]),
      gold,
      6
    );

    // Door #28 plate + right-reading Italian GT lettering
    drawGt3Plate(ctx, m.x(0.495), m.y(0.41), 116, 108, "28", plate);
    drawSideText(ctx, m, "ROSCORVO", 0.39, 0.445, 33, redDark, {
      italic: true,
      maxW: 225,
    });
    drawSideText(ctx, m, "BRAMELLO", 0.39, 0.335, 18, "#2a1f16", {
      italic: true,
      maxW: 195,
    });
    drawSideText(ctx, m, "LC FRENI", 0.618, 0.445, 16, redDark, {
      italic: true,
      maxW: 135,
      outline: ivory,
      outlineW: 3,
    });
    drawSideText(ctx, m, "GT3 V8", 0.935, 0.24, 14, ivory, {
      italic: true,
      maxW: 110,
      outline: redDark,
      outlineW: 3,
    });
  });

  paintFront(ctx, () => {
    ctx.fillStyle = red;
    ctx.fillRect(HALF_W, BOTTOM_Y, HALF_W, BOTTOM_H);
    // Ivory twin nose stripes continuing down front fascia
    ctx.fillStyle = ivory;
    ctx.fillRect(frontX(-0.14), BOTTOM_Y, frontX(-0.02) - frontX(-0.14), BOTTOM_H);
    ctx.fillRect(frontX(0.02), BOTTOM_Y, frontX(0.14) - frontX(0.02), BOTTOM_H);
    // Gold grille surround
    ctx.strokeStyle = gold;
    ctx.lineWidth = 9;
    ctx.strokeRect(HALF_W + HALF_W * 0.28, endY(0.35), HALF_W * 0.44, endY(0.25) - endY(0.35));
  });

  paintRear(ctx, () => {
    ctx.fillStyle = dark;
    ctx.fillRect(0, BOTTOM_Y, HALF_W, BOTTOM_H);
    ctx.fillStyle = gold;
    ctx.fillRect(0, endY(0.65), HALF_W, 7);
    ctx.fillRect(0, endY(0.57), HALF_W, 7);
    drawEndText(ctx, true, "ROSCORVO GT", 0, 0.62, 18, ivory, { italic: true, maxW: 420 });
  });

  paintMirrorCaps(ctx, ivory, gold);
  paintRaceStencils(ctx, gold, gold);
}

/**
 * 4. #44 Halvorn Endurance (Satin burnt tangerine, midnight indigo, amber & bone white)
 */
function paintHalvornDusk(ctx: CanvasRenderingContext2D): void {
  const orange = "#e05319";
  const orangeBright = "#f26a27";
  const amber = "#f59e0b";
  const navy = "#131b2e";
  const navyDeep = "#0b1120";
  const bone = "#f7f4ee";

  const plate: PlateStyle = {
    bg: bone,
    text: navyDeep,
    headerBg: orange,
    headerText: "#ffffff",
    headerLabel: "LC-GT3",
    border: navyDeep,
    accent: amber,
  };

  paintTop(ctx, () => {
    ctx.fillStyle = navy;
    ctx.fillRect(0, 0, LC_GT3_ATLAS_SIZE, TOP_H);

    // Satin burnt-tangerine nose & front fenders sweeping back in layered horizon chevrons
    fillPoly(
      ctx,
      topPts([
        [0.72, -1.0],
        [1.0, -1.0],
        [1.0, 1.0],
        [0.72, 1.0],
        [0.82, 0.0],
      ]),
      orange
    );
    // Layered dusk chevron ribs (amber -> bone -> tangerine)
    fillPoly(
      ctx,
      topPts([
        [0.68, -1.0],
        [0.72, -1.0],
        [0.82, 0.0],
        [0.72, 1.0],
        [0.68, 1.0],
        [0.78, 0.0],
      ]),
      amber
    );
    fillPoly(
      ctx,
      topPts([
        [0.65, -1.0],
        [0.68, -1.0],
        [0.78, 0.0],
        [0.68, 1.0],
        [0.65, 1.0],
        [0.75, 0.0],
      ]),
      bone
    );
    fillPoly(
      ctx,
      topPts([
        [0.61, -1.0],
        [0.635, -1.0],
        [0.735, 0.0],
        [0.635, 1.0],
        [0.61, 1.0],
        [0.71, 0.0],
      ]),
      orange
    );

    // Bone & tangerine horizon stripes running down the midnight-indigo roof & rear haunches
    fillTopMirror(
      ctx,
      [
        [0.01, 0.50],
        [0.46, 0.44],
        [0.46, 0.48],
        [0.01, 0.56],
      ],
      bone
    );
    fillTopMirror(
      ctx,
      [
        [0.01, 0.57],
        [0.46, 0.49],
        [0.46, 0.53],
        [0.01, 0.62],
      ],
      orange
    );

    // Rear deck dusk sunset bar
    fillPoly(
      ctx,
      topPts([
        [0.0, -0.84],
        [0.045, -0.84],
        [0.045, 0.84],
        [0.0, 0.84],
      ]),
      orange
    );
    fillPoly(
      ctx,
      topPts([
        [0.045, -0.84],
        [0.062, -0.84],
        [0.062, 0.84],
        [0.045, 0.84],
      ]),
      amber
    );

    // Hood plate, horizon disc emblem, nose wordmark, and roof #44
    drawGt3Plate(ctx, topX(0.765), topY(0), 146, 134, "44", plate, -Math.PI / 2);
    drawHorizonArc(ctx, topX(0.935), topY(0), 25, orangeBright, amber, bone, navyDeep, -Math.PI / 2);
    drawTopText(ctx, "HALVORN", 0.878, 0, 26, bone, { italic: true, maxW: 205, outline: navyDeep, outlineW: 4.5 });
    drawTopText(ctx, "44", 0.37, 0, 118, bone, { italic: true, outline: orange, outlineW: 5 });
    drawTopText(ctx, "ENDURANCE", 0.305, 0, 19, amber, { italic: true, maxW: 215 });
  });

  paintSides(ctx, (m) => {
    const y0 = m.isLeft ? LEFT_Y : RIGHT_Y;
    const g = ctx.createLinearGradient(0, y0, 0, y0 + SIDE_H);
    g.addColorStop(0, "#19243d");
    g.addColorStop(1, navyDeep);
    ctx.fillStyle = g;
    ctx.fillRect(0, y0, LC_GT3_ATLAS_SIZE, SIDE_H);

    // Burnt-tangerine front overhang & front fender sweeping back across the front fender gill
    fillPoly(
      ctx,
      m.pts([
        [0.675, 0.0],
        [1.0, 0.0],
        [1.0, 0.65],
        [0.755, 0.65],
        [0.625, 0.14],
      ]),
      orange
    );

    // Three layered dusk speed chevrons breaking from tangerine into midnight indigo
    fillPoly(
      ctx,
      m.pts([
        [0.605, 0.14],
        [0.635, 0.14],
        [0.76, 0.64],
        [0.73, 0.64],
      ]),
      amber
    );
    fillPoly(
      ctx,
      m.pts([
        [0.58, 0.14],
        [0.605, 0.14],
        [0.73, 0.64],
        [0.705, 0.64],
      ]),
      bone
    );
    fillPoly(
      ctx,
      m.pts([
        [0.555, 0.14],
        [0.572, 0.14],
        [0.697, 0.64],
        [0.68, 0.64],
      ]),
      orange
    );

    // Crisp bone-white + tangerine sill runner & upper shoulder horizon ribbon
    fillPoly(
      ctx,
      m.pts([
        [0.0, 0.145],
        [0.98, 0.145],
        [0.98, 0.195],
        [0.0, 0.195],
      ]),
      orange
    );
    fillPoly(
      ctx,
      m.pts([
        [0.0, 0.195],
        [0.60, 0.195],
        [0.60, 0.215],
        [0.0, 0.215],
      ]),
      bone
    );
    strokePolyline(
      ctx,
      m.pts([
        [0.02, 0.56],
        [0.24, 0.615],
        [0.56, 0.58],
      ]),
      bone,
      7
    );
    strokePolyline(
      ctx,
      m.pts([
        [0.02, 0.535],
        [0.24, 0.59],
        [0.56, 0.555],
      ]),
      orange,
      5
    );

    // Door #44 plate + right-reading Halvorn Endurance typography
    drawGt3Plate(ctx, m.x(0.495), m.y(0.41), 116, 108, "44", plate);
    drawSideText(ctx, m, "HALVORN GT", 0.388, 0.445, 32, bone, {
      italic: true,
      maxW: 230,
      outline: navyDeep,
      outlineW: 5,
    });
    drawSideText(ctx, m, "BREVORN LABS", 0.388, 0.335, 18, amber, {
      italic: true,
      maxW: 195,
      outline: navyDeep,
      outlineW: 3,
    });
    drawSideText(ctx, m, "SOLVRIK", 0.595, 0.475, 16, bone, {
      italic: true,
      maxW: 118,
      outline: navyDeep,
      outlineW: 3.5,
    });
    drawSideText(ctx, m, "24H GT3", 0.935, 0.23, 14, bone, {
      italic: true,
      maxW: 110,
      outline: navyDeep,
      outlineW: 3,
    });
  });

  paintFront(ctx, () => {
    ctx.fillStyle = orange;
    ctx.fillRect(HALF_W, BOTTOM_Y, HALF_W, BOTTOM_H);
    ctx.strokeStyle = navyDeep;
    ctx.lineWidth = 10;
    ctx.strokeRect(HALF_W + HALF_W * 0.28, endY(0.35), HALF_W * 0.44, endY(0.25) - endY(0.35));
    ctx.fillStyle = bone;
    ctx.fillRect(HALF_W + HALF_W * 0.14, endY(0.16), HALF_W * 0.72, 8);
  });

  paintRear(ctx, () => {
    ctx.fillStyle = navyDeep;
    ctx.fillRect(0, BOTTOM_Y, HALF_W, BOTTOM_H);
    ctx.fillStyle = orange;
    ctx.fillRect(0, endY(0.66), HALF_W, endY(0.58) - endY(0.66));
    ctx.fillStyle = amber;
    ctx.fillRect(0, endY(0.585), HALF_W, 7);
    drawEndText(ctx, true, "HALVORN ENDURANCE", 0, 0.625, 18, bone, {
      italic: true,
      maxW: 430,
      outline: navyDeep,
      outlineW: 3,
    });
  });

  paintMirrorCaps(ctx, orangeBright, bone);
  paintRaceStencils(ctx, amber, amber);
}

/**
 * 5. #62 Keldberg GT (Metallic deep forest pine, warm vintage cream, burnished copper-bronze)
 */
function paintKeldbergPine(ctx: CanvasRenderingContext2D): void {
  const pineDark = "#09261c";
  const pine = "#104231";
  const pineBright = "#175943";
  const cream = "#f0e7d5";
  const copper = "#c87d42";
  const dark = "#0e1714";
  const carbon = createCarbonFill(ctx);

  const plate: PlateStyle = {
    bg: cream,
    text: pineDark,
    headerBg: pine,
    headerText: cream,
    headerLabel: "LC-GT3",
    border: copper,
    accent: copper,
  };

  paintTop(ctx, () => {
    const g = ctx.createLinearGradient(0, 0, LC_GT3_ATLAS_SIZE, 0);
    g.addColorStop(0, pineDark);
    g.addColorStop(0.5, pineBright);
    g.addColorStop(1, pine);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, LC_GT3_ATLAS_SIZE, TOP_H);

    // Classic asymmetric offset heritage racing stripe on the driver (+X) side
    fillPoly(
      ctx,
      topPts([
        [0.0, 0.08],
        [1.0, 0.08],
        [1.0, 0.23],
        [0.0, 0.23],
      ]),
      cream
    );
    fillPoly(
      ctx,
      topPts([
        [0.0, 0.015],
        [1.0, 0.015],
        [1.0, 0.06],
        [0.0, 0.06],
      ]),
      copper
    );
    fillPoly(
      ctx,
      topPts([
        [0.0, 0.245],
        [1.0, 0.245],
        [1.0, 0.268],
        [0.0, 0.268],
      ]),
      copper
    );

    // Subtle cream nose collar & copper fender shoulder pinstripes
    fillPoly(
      ctx,
      topPts([
        [0.945, -0.58],
        [1.0, -0.64],
        [1.0, 0.64],
        [0.945, 0.58],
      ]),
      cream
    );
    strokeTopMirror(
      ctx,
      [
        [0.04, 0.66],
        [0.30, 0.72],
        [0.64, 0.76],
        [0.90, 0.68],
      ],
      copper,
      7
    );

    // Hood plate, alpine diamond crest, nose wordmark, and roof #62
    drawGt3Plate(ctx, topX(0.765), topY(0), 146, 134, "62", plate, -Math.PI / 2);
    drawAlpineCrest(ctx, topX(0.922), topY(-0.09), 24, pineDark, copper, cream, -Math.PI / 2);
    drawTopText(ctx, "KELDBERG", 0.875, 0, 22, cream, { italic: true, maxW: 190, outline: pineDark, outlineW: 5.5 });
    drawTopText(ctx, "62", 0.37, 0, 114, cream, { italic: true, outline: pineDark, outlineW: 6 });
    drawTopText(ctx, "WALDVEK AERO", 0.305, 0, 18, copper, { italic: true, maxW: 195, outline: pineDark, outlineW: 4.5 });
  });

  paintSides(ctx, (m) => {
    const y0 = m.isLeft ? LEFT_Y : RIGHT_Y;
    const g = ctx.createLinearGradient(0, y0, 0, y0 + SIDE_H);
    g.addColorStop(0, pineBright);
    g.addColorStop(0.58, pine);
    g.addColorStop(1, pineDark);
    ctx.fillStyle = g;
    ctx.fillRect(0, y0, LC_GT3_ATLAS_SIZE, SIDE_H);

    // Dark carbon lower sill with copper-bronze trim bar
    fillPoly(
      ctx,
      m.pts([
        [0.0, 0.0],
        [1.0, 0.0],
        [1.0, 0.145],
        [0.0, 0.145],
      ]),
      carbon
    );
    fillPoly(
      ctx,
      m.pts([
        [0.02, 0.145],
        [0.98, 0.145],
        [0.98, 0.178],
        [0.02, 0.178],
      ]),
      copper
    );
    fillPoly(
      ctx,
      m.pts([
        [0.24, 0.185],
        [0.66, 0.185],
        [0.64, 0.22],
        [0.26, 0.22],
      ]),
      cream
    );

    // Graceful heritage cream-and-copper shoulder ribbon wrapping the full flank
    fillPoly(
      ctx,
      m.pts([
        [0.02, 0.51],
        [0.24, 0.59],
        [0.56, 0.56],
        [0.94, 0.49],
        [0.94, 0.54],
        [0.56, 0.61],
        [0.24, 0.64],
        [0.02, 0.565],
      ]),
      cream
    );
    strokePolyline(
      ctx,
      m.pts([
        [0.02, 0.51],
        [0.24, 0.59],
        [0.56, 0.56],
        [0.94, 0.49],
      ]),
      copper,
      6
    );

    // Subtle vintage cream front nose cheek wrap
    fillPoly(
      ctx,
      m.pts([
        [0.935, 0.15],
        [1.0, 0.15],
        [1.0, 0.52],
        [0.955, 0.52],
      ]),
      cream
    );

    // Door #62 plate + right-reading heritage branding
    drawGt3Plate(ctx, m.x(0.495), m.y(0.405), 116, 108, "62", plate);
    drawSideText(ctx, m, "KELDBERG", 0.388, 0.44, 32, cream, {
      italic: true,
      maxW: 230,
      outline: pineDark,
      outlineW: 4.5,
    });
    drawSideText(ctx, m, "WALDVEK AERO", 0.388, 0.335, 18, copper, {
      italic: true,
      maxW: 195,
      outline: pineDark,
      outlineW: 3,
    });
    drawSideText(ctx, m, "TANNBRIK WORKS", 0.618, 0.445, 15, cream, {
      italic: true,
      maxW: 145,
      outline: pineDark,
      outlineW: 3,
    });
    drawSideText(ctx, m, "GT3 V8", 0.918, 0.25, 13, cream, {
      italic: true,
      maxW: 90,
      outline: pineDark,
      outlineW: 3,
    });
  });

  paintFront(ctx, () => {
    ctx.fillStyle = cream;
    ctx.fillRect(HALF_W, BOTTOM_Y, HALF_W, BOTTOM_H);
    // Forest pine lower valence + copper grille surround
    ctx.fillStyle = pine;
    ctx.fillRect(HALF_W, endY(0.24), HALF_W, endY(0.0) - endY(0.24));
    ctx.strokeStyle = copper;
    ctx.lineWidth = 10;
    ctx.strokeRect(HALF_W + HALF_W * 0.28, endY(0.35), HALF_W * 0.44, endY(0.25) - endY(0.35));
  });

  paintRear(ctx, () => {
    ctx.fillStyle = dark;
    ctx.fillRect(0, BOTTOM_Y, HALF_W, BOTTOM_H);
    ctx.fillStyle = cream;
    ctx.fillRect(0, endY(0.66), HALF_W, endY(0.575) - endY(0.66));
    ctx.fillStyle = copper;
    ctx.fillRect(0, endY(0.58), HALF_W, 7);
    drawEndText(ctx, true, "KELDBERG GT", 0, 0.624, 18, pineDark, { italic: true, maxW: 400 });
  });

  paintMirrorCaps(ctx, copper, cream);
  paintRaceStencils(ctx, "#d97706", copper);
}

/**
 * 6. #88 Dornvek Carbon (Matte obsidian carbon, fractured titanium graphite & electric volt)
 */
function paintDornvekCarbon(ctx: CanvasRenderingContext2D): void {
  const dark = "#12161e";
  const gunmetal = "#2c3442";
  const graphite = "#5b6578";
  const volt = "#b8e61e";
  const white = "#f4f7fa";
  const carbon = createCarbonFill(ctx);

  const plate: PlateStyle = {
    bg: "#161b24",
    text: white,
    headerBg: volt,
    headerText: "#0d1117",
    headerLabel: "LC-GT3",
    border: volt,
    accent: white,
  };

  paintTop(ctx, () => {
    ctx.fillStyle = carbon;
    ctx.fillRect(0, 0, LC_GT3_ATLAS_SIZE, TOP_H);

    // Fractured angular titanium-graphite stealth facets mirrored across the body
    fillTopMirror(
      ctx,
      [
        [0.64, 0.22],
        [0.92, 0.48],
        [0.78, 0.86],
        [0.54, 0.62],
      ],
      gunmetal
    );
    fillTopMirror(
      ctx,
      [
        [0.24, 0.46],
        [0.52, 0.56],
        [0.34, 0.94],
        [0.08, 0.78],
      ],
      gunmetal
    );
    fillTopMirror(
      ctx,
      [
        [0.70, 0.54],
        [0.88, 0.66],
        [0.76, 0.92],
        [0.60, 0.76],
      ],
      graphite
    );
    fillTopMirror(
      ctx,
      [
        [0.28, 0.14],
        [0.46, 0.06],
        [0.46, 0.36],
        [0.28, 0.44],
      ],
      gunmetal
    );

    // Razor electric-volt aero contour blades hugging bonnet vents, nose lip & rear haunches
    fillTopMirror(
      ctx,
      [
        [0.62, 0.27],
        [0.92, 0.19],
        [0.92, 0.225],
        [0.62, 0.305],
      ],
      volt
    );
    fillPoly(
      ctx,
      topPts([
        [0.982, -0.46],
        [0.996, -0.54],
        [0.996, 0.54],
        [0.982, 0.46],
      ]),
      volt
    );
    fillTopMirror(
      ctx,
      [
        [0.04, 0.52],
        [0.24, 0.64],
        [0.20, 0.70],
        [0.02, 0.58],
      ],
      volt
    );
    fillTopMirror(
      ctx,
      [
        [0.27, 0.42],
        [0.47, 0.38],
        [0.47, 0.42],
        [0.27, 0.46],
      ],
      volt
    );

    // Hood plate, stealth prism mark, nose wordmark, and roof #88
    drawGt3Plate(ctx, topX(0.765), topY(0), 146, 134, "88", plate, -Math.PI / 2);
    drawStealthPrism(ctx, topX(0.93), topY(0), 24, volt, graphite, dark, -Math.PI / 2);
    drawTopText(ctx, "DORNVEK", 0.875, 0, 26, white, { italic: true, maxW: 210, outline: dark, outlineW: 4.5 });
    drawTopText(ctx, "88", 0.37, 0, 118, volt, { italic: true, outline: dark, outlineW: 6 });
    drawTopText(ctx, "SKORVEK DATA", 0.305, 0, 18, white, { italic: true, maxW: 230 });
  });

  paintSides(ctx, (m) => {
    const y0 = m.isLeft ? LEFT_Y : RIGHT_Y;
    ctx.fillStyle = carbon;
    ctx.fillRect(0, y0, LC_GT3_ATLAS_SIZE, SIDE_H);

    // Angular stealth titanium & graphite shards raked forward across doors and haunches
    fillPoly(
      ctx,
      m.pts([
        [0.54, 0.18],
        [0.74, 0.18],
        [0.62, 0.60],
        [0.44, 0.56],
      ]),
      gunmetal
    );
    fillPoly(
      ctx,
      m.pts([
        [0.14, 0.18],
        [0.36, 0.18],
        [0.24, 0.66],
        [0.06, 0.58],
      ]),
      gunmetal
    );
    fillPoly(
      ctx,
      m.pts([
        [0.28, 0.18],
        [0.36, 0.18],
        [0.24, 0.66],
        [0.18, 0.64],
      ]),
      graphite
    );

    // Electric-volt razor rocker blade, front fender slash & rear shoulder contour
    fillPoly(
      ctx,
      m.pts([
        [0.02, 0.14],
        [0.98, 0.14],
        [0.98, 0.182],
        [0.02, 0.182],
      ]),
      volt
    );
    fillPoly(
      ctx,
      m.pts([
        [0.625, 0.182],
        [0.655, 0.182],
        [0.745, 0.58],
        [0.715, 0.58],
      ]),
      volt
    );
    fillPoly(
      ctx,
      m.pts([
        [0.662, 0.182],
        [0.678, 0.182],
        [0.768, 0.58],
        [0.752, 0.58],
      ]),
      white
    );
    strokePolyline(
      ctx,
      m.pts([
        [0.02, 0.54],
        [0.24, 0.62],
        [0.38, 0.59],
      ]),
      volt,
      7
    );

    // Door #88 plate + right-reading high-contrast stealth sponsors
    drawGt3Plate(ctx, m.x(0.495), m.y(0.415), 116, 108, "88", plate);
    drawSideText(ctx, m, "DORNVEK", 0.388, 0.45, 34, white, {
      italic: true,
      maxW: 230,
      outline: dark,
      outlineW: 5,
    });
    drawSideText(ctx, m, "SKORVEK DATA", 0.388, 0.34, 17, volt, {
      italic: true,
      maxW: 210,
      outline: dark,
      outlineW: 3,
    });
    drawSideText(ctx, m, "NYKVEK LABS", 0.608, 0.47, 15, white, {
      italic: true,
      maxW: 132,
      outline: dark,
      outlineW: 3.5,
    });
    drawSideText(ctx, m, "CARBON V8", 0.935, 0.23, 14, volt, {
      italic: true,
      maxW: 110,
      outline: dark,
      outlineW: 3,
    });
  });

  paintFront(ctx, () => {
    ctx.fillStyle = carbon;
    ctx.fillRect(HALF_W, BOTTOM_Y, HALF_W, BOTTOM_H);
    // Electric-volt grille surround & cheek aero blades
    ctx.strokeStyle = volt;
    ctx.lineWidth = 10;
    ctx.strokeRect(HALF_W + HALF_W * 0.28, endY(0.35), HALF_W * 0.44, endY(0.25) - endY(0.35));
    ctx.fillStyle = volt;
    ctx.fillRect(HALF_W + HALF_W * 0.08, endY(0.16), HALF_W * 0.16, 10);
    ctx.fillRect(HALF_W + HALF_W * 0.76, endY(0.16), HALF_W * 0.16, 10);
  });

  paintRear(ctx, () => {
    ctx.fillStyle = carbon;
    ctx.fillRect(0, BOTTOM_Y, HALF_W, BOTTOM_H);
    ctx.fillStyle = volt;
    ctx.fillRect(0, endY(0.655), HALF_W, 7);
    ctx.fillRect(0, endY(0.57), HALF_W, 6);
    drawEndText(ctx, true, "DORNVEK GT", 0, 0.62, 18, white, { italic: true, maxW: 400 });
  });

  paintMirrorCaps(ctx, volt, dark);
  paintRaceStencils(ctx, volt, volt);
}

// ---------------------------------------------------------------------------
// Exported Livery Roster
// ---------------------------------------------------------------------------

export const LC_GT3_LIVERIES: readonly LcGt3LiverySpec[] = [
  {
    id: "lc_gt3_works_alt",
    name: "#4 LibreCorsa Works Inverted",
    number: "4",
    finish: "metallic",
    swatch: ["#006d78", "#eef2f5", "#10151b"],
    primary: "#006d78",
    carbonExposure: 0.72,
    paint: paintWorksInverted,
  },
  {
    id: "lc_gt3_nord_cobalt",
    name: "#17 Svalbrik Racing",
    number: "17",
    finish: "gloss",
    swatch: ["#0f2d6b", "#f2f5f9", "#f0c419"],
    primary: "#0f2d6b",
    carbonExposure: 0.58,
    paint: paintSvalbrikCobalt,
  },
  {
    id: "lc_gt3_vermilion",
    name: "#28 Roscorvo GT",
    number: "28",
    finish: "gloss",
    swatch: ["#b91624", "#f5f0e6", "#d4a64a"],
    primary: "#b91624",
    carbonExposure: 0.65,
    paint: paintRoscorvoVermilion,
  },
  {
    id: "lc_gt3_halvorn_dusk",
    name: "#44 Halvorn Endurance",
    number: "44",
    finish: "satin",
    swatch: ["#e05319", "#131b2e", "#f7f4ee"],
    primary: "#e05319",
    carbonExposure: 0.7,
    paint: paintHalvornDusk,
  },
  {
    id: "lc_gt3_pine_heritage",
    name: "#62 Keldberg GT",
    number: "62",
    finish: "metallic",
    swatch: ["#104231", "#f0e7d5", "#c87d42"],
    primary: "#104231",
    carbonExposure: 0.55,
    paint: paintKeldbergPine,
  },
  {
    id: "lc_gt3_obsidian_volt",
    name: "#88 Dornvek Carbon",
    number: "88",
    finish: "matte",
    swatch: ["#141820", "#b8e61e", "#6b7688"],
    primary: "#141820",
    carbonExposure: 0.88,
    paint: paintDornvekCarbon,
  },
];

const BY_ID: ReadonlyMap<string, LcGt3LiverySpec> = new Map(LC_GT3_LIVERIES.map((l) => [l.id, l]));

export function lcGt3LiveryById(id: string): LcGt3LiverySpec | undefined {
  return BY_ID.get(id);
}

function isCapableCtx(ctx: CanvasRenderingContext2D | null | undefined): ctx is CanvasRenderingContext2D {
  return (
    !!ctx &&
    typeof ctx.save === "function" &&
    typeof ctx.fillRect === "function" &&
    typeof ctx.beginPath === "function"
  );
}

export function renderLcGt3LiveryToContext(
  ctx: CanvasRenderingContext2D,
  spec: LcGt3LiverySpec,
  pixelSize = LC_GT3_ATLAS_SIZE
): void {
  if (!isCapableCtx(ctx)) {
    const partial = ctx as Partial<CanvasRenderingContext2D> | null | undefined;
    if (partial && typeof partial.fillRect === "function") {
      partial.fillStyle = spec.primary;
      partial.fillRect(0, 0, pixelSize, pixelSize);
    }
    return;
  }
  const scale = pixelSize / LC_GT3_ATLAS_SIZE;
  ctx.save();
  if (scale !== 1) ctx.scale(scale, scale);
  ctx.fillStyle = spec.primary;
  ctx.fillRect(0, 0, LC_GT3_ATLAS_SIZE, LC_GT3_ATLAS_SIZE);
  spec.paint(ctx);
  ctx.restore();
}

const cache = new Map<string, THREE.CanvasTexture>();

export function getLcGt3LiveryAtlasTexture(id: string): THREE.CanvasTexture | null {
  const spec = lcGt3LiveryById(id);
  if (!spec || typeof document === "undefined" || typeof document.createElement !== "function") return null;
  const size = liveryAtlasSize(LC_GT3_ATLAS_SIZE);
  const key = `${id}@${size}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const canvas = document.createElement("canvas");
  if (!canvas || typeof canvas.getContext !== "function") return null;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!isCapableCtx(ctx)) return null;
  renderLcGt3LiveryToContext(ctx, spec, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.name = `lc_gt3_livery_atlas_${id}`;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  cache.set(key, tex);
  return tex;
}

export function clearLcGt3LiveryCache(): void {
  for (const tex of cache.values()) tex.dispose();
  cache.clear();
}
