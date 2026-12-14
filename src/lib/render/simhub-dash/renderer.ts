/**
 * Draws one screen of a baked SimHub dash on a 2D canvas. Two passes per redraw tick:
 *   1. `evaluate` runs every binding of the screen (all of them, hidden or not, so `changed()` sees every sample) and
 *      returns a hash of what would be drawn: the caller redraws and uploads the texture only when it changed
 *   2. `draw` paints the items in order (later items on top, as SimHub's WPF canvas), each layer's opacity and
 *      visibility applying to its children
 * Item positions are in the dash's design pixels; the caller scales the context to the canvas.
 */
import { formatValue } from "./dotnet-format";
import { cssColor, scaleColor, toNumber, truthy, type DashEvaluator } from "./evaluate";
import type { BakedDash, DashBinding, DashItem, DashRect, DashText } from "./types";

/** An item with its parent's index in the flat list (-1 at the screen's top) */
interface FlatItem {
  item: DashItem;
  parent: number;
}

/** Image sources by the dash's image key */
export type DashImages = ReadonlyMap<string, CanvasImageSource>;

/** Font metrics the text layout needs, as fractions of the font size */
interface FontMetrics {
  ascent: number;
  descent: number;
}

/**
 * WPF centres a text's line box: the font's ascent + descent (hhea). The free substitutes keep the originals' metrics
 * (Arimo: Arial's, Selawik: Segoe UI's)
 */
const FONT_METRICS: Readonly<Record<string, FontMetrics>> = {
  Arimo: { ascent: 0.905, descent: 0.212 },
  Selawik: { ascent: 1.079, descent: 0.251 },
};
const DEFAULT_METRICS: FontMetrics = { ascent: 0.9, descent: 0.22 };

const DEFAULT_BLINK_MS = 250;

const colorCache = new Map<string, string>();
function css(c: string): string {
  let v = colorCache.get(c);
  if (v === undefined) {
    v = cssColor(c);
    colorCache.set(c, v);
  }
  return v;
}

/** FNV-1a over the values a redraw depends on */
class Hasher {
  h = 0x811c9dc5;
  str(s: string): void {
    for (let i = 0; i < s.length; i++) {
      this.h ^= s.charCodeAt(i);
      this.h = Math.imul(this.h, 0x01000193);
    }
    this.int(s.length);
  }
  int(n: number): void {
    this.h ^= n | 0;
    this.h = Math.imul(this.h, 0x01000193);
  }
}

export class DashScreenRenderer {
  private readonly flat: FlatItem[] = [];
  private readonly shown: Uint8Array;
  private readonly texts: string[];
  private readonly textColors: string[];
  private readonly backgrounds: string[];
  private readonly values: Float64Array;
  private readonly alpha: Float32Array;

  constructor(
    private readonly dash: BakedDash,
    readonly screenIndex: number
  ) {
    const screen = dash.screens[screenIndex] ?? dash.screens[0];
    const walk = (items: readonly DashItem[], parent: number) => {
      for (const item of items) {
        const idx = this.flat.length;
        this.flat.push({ item, parent });
        if (item.kind === "layer") walk(item.children, idx);
      }
    };
    walk(screen.items, -1);
    const n = this.flat.length;
    this.shown = new Uint8Array(n);
    this.texts = new Array<string>(n).fill("");
    this.textColors = new Array<string>(n).fill("");
    this.backgrounds = new Array<string>(n).fill("");
    this.values = new Float64Array(n);
    this.alpha = new Float32Array(n);
  }

  get background(): string {
    return (this.dash.screens[this.screenIndex] ?? this.dash.screens[0]).background;
  }

  /**
   * Runs every binding; returns the hash of what the screen shows now. Without an evaluator the items keep the values
   * the dash was designed with (its preview)
   */
  evaluate(ev: DashEvaluator | null, nowMs: number): number {
    if (ev) ev.nowMs = nowMs;
    const hash = new Hasher();
    for (let i = 0; i < this.flat.length; i++) {
      const { item, parent } = this.flat[i];
      const bind = ev ? item.bind : undefined;
      let visible = ev && bind?.visible ? truthy(ev.eval(bind.visible.expr)) : item.visible;
      const blink = ev && bind?.blink ? truthy(ev.eval(bind.blink.expr)) : item.blink === true;
      if (blink && Math.floor(nowMs / (item.blinkMs ?? DEFAULT_BLINK_MS)) % 2 === 1) visible = false;
      if (parent >= 0 && !this.shown[parent]) visible = false;
      this.shown[i] = visible ? 1 : 0;

      if (item.kind === "text") {
        this.texts[i] = ev && bind?.text ? this.textOf(ev, bind.text, item) : item.text;
        this.textColors[i] = ev ? this.colorOf(ev, bind?.textColor, item.color) : item.color;
        this.backgrounds[i] = ev ? this.colorOf(ev, bind?.background, item.background) : item.background;
      } else if (item.kind === "rect" || item.kind === "gauge" || item.kind === "image") {
        this.backgrounds[i] = ev ? this.colorOf(ev, bind?.background, item.background ?? "#00000000") : (item.background ?? "#00000000");
      }
      if (item.kind === "gauge") {
        const v = ev && bind?.value ? toNumber(ev.eval(bind.value.expr)) : null;
        this.values[i] = v === null || !Number.isFinite(v) ? item.value : v;
      }

      if (!visible) continue;
      hash.int(i);
      if (item.kind === "text") {
        hash.str(this.texts[i]);
        hash.str(this.textColors[i]);
        hash.str(this.backgrounds[i]);
      } else if (item.kind === "gauge") {
        // To the pixel the bar ends on
        const span = item.max - item.min;
        const f = span !== 0 ? Math.min(1, Math.max(0, (this.values[i] - item.min) / span)) : 0;
        hash.int(Math.round(f * (item.vertical ? item.h : item.w)));
        hash.str(this.backgrounds[i]);
      } else if (item.kind !== "layer") {
        hash.str(this.backgrounds[i]);
      }
    }
    return hash.h >>> 0;
  }

  private textOf(ev: DashEvaluator, b: DashBinding, item: DashText): string {
    const v = ev.eval(b.expr);
    if (v === null) return item.noData ?? "";
    return formatValue(v, b.format);
  }

  private colorOf(ev: DashEvaluator, b: DashBinding | undefined, fallback: string): string {
    if (!b) return fallback;
    const v = ev.eval(b.expr);
    if (b.colors) return scaleColor(b.colors, v);
    return typeof v === "string" && /^#[0-9a-f]{6,8}$/i.test(v) ? v : fallback;
  }

  /** Paints the screen as last evaluated (the context is in dash pixels) */
  draw(ctx: CanvasRenderingContext2D, images: DashImages): void {
    ctx.globalAlpha = 1;
    ctx.fillStyle = css(this.background);
    ctx.fillRect(0, 0, this.dash.width, this.dash.height);
    const alpha = this.alpha;
    for (let i = 0; i < this.flat.length; i++) {
      const { item, parent } = this.flat[i];
      alpha[i] = (parent >= 0 ? alpha[parent] : 1) * (item.opacity ?? 1);
      if (!this.shown[i] || item.kind === "layer") continue;
      ctx.globalAlpha = alpha[i];
      if (item.kind === "rect") {
        this.box(ctx, item.x, item.y, item.w, item.h, this.backgrounds[i], item.radius);
        if (item.border) this.border(ctx, item);
      } else if (item.kind === "text") {
        this.box(ctx, item.x, item.y, item.w, item.h, this.backgrounds[i], item.radius);
        if (item.border) this.border(ctx, item);
        this.text(ctx, item, this.texts[i], this.textColors[i]);
      } else if (item.kind === "gauge") {
        this.box(ctx, item.x, item.y, item.w, item.h, this.backgrounds[i]);
        const span = item.max - item.min;
        const f = span !== 0 ? Math.min(1, Math.max(0, (this.values[i] - item.min) / span)) : 0;
        if (f <= 0) continue;
        const img = item.image ? images.get(item.image) : undefined;
        const meta = item.image ? this.dash.images[item.image] : undefined;
        if (item.vertical) {
          const fh = item.h * f;
          if (img && meta) ctx.drawImage(img, 0, meta.h * (1 - f), meta.w, meta.h * f, item.x, item.y + item.h - fh, item.w, fh);
          else this.box(ctx, item.x, item.y + item.h - fh, item.w, fh, item.color);
        } else {
          const fw = item.w * f;
          if (img && meta) ctx.drawImage(img, 0, 0, meta.w * f, meta.h, item.x, item.y, fw, item.h);
          else this.box(ctx, item.x, item.y, fw, item.h, item.color);
        }
      } else if (item.kind === "image") {
        this.box(ctx, item.x, item.y, item.w, item.h, this.backgrounds[i]);
        const img = images.get(item.image);
        if (img) ctx.drawImage(img, item.x, item.y, item.w, item.h);
      }
    }
    ctx.globalAlpha = 1;
  }

  private box(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string, radius?: number): void {
    if (!color || /^#00/i.test(color) || w <= 0 || h <= 0) return;
    ctx.fillStyle = css(color);
    if (radius && radius > 0) {
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, Math.min(radius, w / 2, h / 2));
      ctx.fill();
    } else ctx.fillRect(x, y, w, h);
  }

  private border(ctx: CanvasRenderingContext2D, item: DashText | DashRect): void {
    const b = item.border;
    if (!b || /^#00/i.test(b.color)) return;
    ctx.fillStyle = css(b.color);
    if (b.t) ctx.fillRect(item.x, item.y, item.w, b.t);
    if (b.b) ctx.fillRect(item.x, item.y + item.h - b.b, item.w, b.b);
    if (b.l) ctx.fillRect(item.x, item.y, b.l, item.h);
    if (b.r) ctx.fillRect(item.x + item.w - b.r, item.y, b.r, item.h);
  }

  private text(ctx: CanvasRenderingContext2D, item: DashText, text: string, color: string): void {
    if (!text || /^#00/i.test(color)) return;
    const m = FONT_METRICS[item.font] ?? DEFAULT_METRICS;
    ctx.font = `${item.italic ? "italic " : ""}${item.weight} ${item.size}px "${item.font}", sans-serif`;
    ctx.fillStyle = css(color);
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = item.hAlign === 1 ? "center" : item.hAlign === 2 ? "right" : "left";
    const x = item.hAlign === 1 ? item.x + item.w / 2 : item.hAlign === 2 ? item.x + item.w : item.x;
    const lines = text.includes("\n") ? text.replace(/\r/g, "").split("\n") : [text];
    const lineH = (m.ascent + m.descent) * item.size;
    const blockH = lineH * lines.length;
    const top = item.vAlign === 0 ? item.y : item.vAlign === 2 ? item.y + item.h - blockH : item.y + (item.h - blockH) / 2;
    for (let l = 0; l < lines.length; l++) ctx.fillText(lines[l], x, top + l * lineH + m.ascent * item.size);
  }
}
