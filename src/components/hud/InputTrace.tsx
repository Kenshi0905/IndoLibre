"use client";

import React, { useCallback, useEffect, useMemo, useRef } from "react";
import { useTranslations } from "use-intl/react";
import { useHudModeRef } from "./hud-mode";
import { tokenColor } from "@/components/ui/token-color";
import { HUD_BRAKE, HUD_GLASS, HUD_INFO, HUD_LBL, HUD_THROTTLE } from "./hud-format";
import { skinCss, SkinPanel, useHudSkin } from "./styles/third-party-skin";

/** Canvas size in CSS pixels */
const WIDTH = 260;
const HEIGHT = 64;
/** Right-hand strip holding the current-value gauges */
const GAUGE_W = 22;
/** Top band (throttle / brake); the rest is the steering band with its centre line */
const PEDAL_H = 40;
/** Ring buffer capacity: 30 changes/s over the window with headroom */
const CAPACITY = 512;

export interface InputSample {
  throttle: number;
  brake: number;
  /** Road-wheel angle over the lock, −1..1 */
  steering: number;
  /** The player's own steering (keys, stick or wheel), −1..1: drawn dashed behind the road-wheel angle */
  steerInput?: number;
  throttleOut?: number;
  brakeOut?: number;
  ffbClip?: boolean;
}

interface Point extends InputSample {
  t: number;
}

interface Ring {
  buf: (Point | undefined)[];
  head: number;
  count: number;
}

interface InputTraceProps {
  sample: InputSample;
  /** Trace window in seconds */
  seconds?: number;
  /** Canvas width in CSS pixels */
  width?: number;
  /** Live gauges beside the trace (the dual-layer pedal bars); replaces the built-in current-value strip */
  aside?: React.ReactNode;
  /** Road-wheel angle at full lock (deg): the legend then reads the road-wheel angle in degrees */
  steerLockDeg?: number;
  /** Omit the built-in glass container when embedded directly inside a third-party panel */
  frameless?: boolean;
  /**
   * Filled with the trace's own recorder: a layout whose numbers are kept without React (hot-hud.tsx) hands it a
   * sample on every commit instead of rendering this component to pass one in.
   */
  feed?: React.RefObject<((sample: InputSample) => void) | null>;
}

/**
 * Scrolling throttle / brake / steering trace (newest at the right) with current-value gauges. Dashed lines are what
 * the player asked for where the car gave something else: the pedal under TC or ABS, and the steering input against
 * the road-wheel angle (a held key against the angle the steering assist holds the tyres at).
 */
export const InputTrace: React.FC<InputTraceProps> = ({ sample, seconds = 5, width = WIDTH, aside, steerLockDeg, frameless = false, feed }) => {
  const skin = useHudSkin();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ringRef = useRef<Ring>({ buf: new Array<Point | undefined>(CAPACITY), head: 0, count: 0 });
  const { throttle, brake, steering, steerInput, throttleOut, brakeOut, ffbClip } = sample;
  const hasAside = aside !== undefined && aside !== null;
  // The HUD stays mounted under the pause menu: the trace idles there instead of redrawing an invisible canvas
  const hudModeRef = useHudModeRef();

  // Record a point whenever an input changes; between changes the trace holds the last value
  const record = useCallback((s: InputSample) => {
    const ring = ringRef.current;
    ring.buf[ring.head] = { t: performance.now(), ...s };
    ring.head = (ring.head + 1) % CAPACITY;
    ring.count = Math.min(CAPACITY, ring.count + 1);
  }, []);
  useEffect(() => {
    record({ throttle, brake, steering, steerInput, throttleOut, brakeOut, ffbClip });
  }, [record, throttle, brake, steering, steerInput, throttleOut, brakeOut, ffbClip]);
  // A layout that keeps its numbers without React feeds the trace itself, commit by commit
  useEffect(() => {
    if (!feed) return;
    feed.current = record;
    return () => {
      if (feed.current === record) feed.current = null;
    };
  }, [feed, record]);

  // Redraw every frame while mounted
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const windowMs = seconds * 1000;
    const WIDTH = width;
    const gauges = !hasAside;
    const traceW = gauges ? WIDTH - GAUGE_W : WIDTH;
    const steerTop = PEDAL_H + 2;
    const steerBottom = HEIGHT - 2;
    const steerMid = (steerTop + steerBottom) / 2;
    const steerHalf = (steerBottom - steerTop) / 2 - 1;

    const yPedal = (v: number) => PEDAL_H - 2 - Math.max(0, Math.min(1, v)) * (PEDAL_H - 4);
    const ySteer = (v: number) => steerMid - Math.max(-1, Math.min(1, v)) * steerHalf;

    /** Strokes one channel: x from the time axis, y from the channel's own mapping */
    const strokeSeries = (
      color: string,
      pts: Point[],
      xOf: (t: number) => number,
      yOf: (p: Point) => number,
      dashed = false,
      alpha = 1,
    ) => {
      if (pts.length === 0) return;
      ctx.save();
      ctx.globalAlpha = alpha;
      if (dashed) ctx.setLineDash([3, 2]);
      ctx.beginPath();
      pts.forEach((p, i) => {
        const x = xOf(p.t);
        const y = yOf(p);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = color;
      ctx.lineWidth = dashed ? 1.1 : 1.5;
      ctx.lineJoin = "round";
      ctx.stroke();
      ctx.restore();
    };

    let raf = 0;
    const draw = () => {
      if (hudModeRef.current === "hidden") {
        raf = requestAnimationFrame(draw);
        return;
      }
      const dpr = window.devicePixelRatio || 1;
      const pxW = Math.round(WIDTH * dpr);
      const pxH = Math.round(HEIGHT * dpr);
      if (canvas.width !== pxW || canvas.height !== pxH) {
        canvas.width = pxW;
        canvas.height = pxH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, WIDTH, HEIGHT);
      // The palette's colours, read where they are drawn (cached per palette, so a colour-blind palette applies at once)
      const throttleC = tokenColor("throttle");
      const brakeC = tokenColor("brake");
      const steerC = tokenColor("info");
      const cautionC = tokenColor("caution");
      const lossC = tokenColor("loss");

      // Background guides: pedal band divider and steering centre line
      ctx.fillStyle = "rgba(255,255,255,0.04)";
      ctx.fillRect(0, 0, traceW, HEIGHT);
      ctx.strokeStyle = "rgba(255,255,255,0.10)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, PEDAL_H + 0.5);
      ctx.lineTo(traceW, PEDAL_H + 0.5);
      ctx.moveTo(0, steerMid + 0.5);
      ctx.lineTo(traceW, steerMid + 0.5);
      ctx.stroke();

      const now = performance.now();
      const cutoff = now - windowMs;
      const ring = ringRef.current;

      // Oldest-to-newest points inside the window, plus the last value carried in from before it
      let carry: Point | undefined;
      const inWindow: Point[] = [];
      for (let i = 0; i < ring.count; i++) {
        const p = ring.buf[(ring.head - ring.count + i + CAPACITY) % CAPACITY];
        if (!p) continue;
        if (p.t < cutoff) carry = p;
        else inWindow.push(p);
      }
      const pts: Point[] = carry ? [carry, ...inWindow] : inWindow;
      const latest = ring.count > 0 ? ring.buf[(ring.head - 1 + CAPACITY) % CAPACITY] : undefined;
      // Extend the current value up to now
      if (latest) pts.push({ ...latest, t: now });

      // Time axis: window start at x = 0, now at the trace's right edge
      const xOf = (t: number) => Math.max(0, ((t - cutoff) / windowMs) * traceW);
      const anyTcCut = pts.some((p) => p.throttleOut !== undefined && p.throttle - p.throttleOut > 0.01);
      const anyAbsCut = pts.some((p) => p.brakeOut !== undefined && p.brake - p.brakeOut > 0.01);
      // What an aid cut, dashed in the caution colour above what got through (as on the pedal bars)
      if (anyTcCut) {
        strokeSeries(cautionC, pts, xOf, (p) => yPedal(p.throttle), true, 0.55);
      }
      if (anyAbsCut) {
        strokeSeries(cautionC, pts, xOf, (p) => yPedal(p.brake), true, 0.55);
      }
      // The player's steering where it differs from the road wheels' (no input recorded: the wheels' own)
      const anySteerGap = pts.some((p) => p.steerInput !== undefined && Math.abs(p.steerInput - p.steering) > 0.01);
      if (anySteerGap) {
        strokeSeries(steerC, pts, xOf, (p) => ySteer(p.steerInput ?? p.steering), true, 0.5);
      }
      strokeSeries(throttleC, pts, xOf, (p) => yPedal(p.throttleOut ?? p.throttle));
      strokeSeries(brakeC, pts, xOf, (p) => yPedal(p.brakeOut ?? p.brake));
      strokeSeries(steerC, pts, xOf, (p) => ySteer(p.steering));

      // FFB clipping top-edge indicator ticks
      ctx.fillStyle = lossC;
      for (let i = 0; i < pts.length; i++) {
        if (!pts[i].ffbClip) continue;
        const x0 = xOf(pts[i].t);
        const x1 = i + 1 < pts.length ? xOf(pts[i + 1].t) : traceW;
        ctx.fillRect(x0, 0, Math.max(1.5, x1 - x0), 2);
      }

      raf = requestAnimationFrame(draw);
      if (!gauges) return;

      // Current-value gauges
      const cur = latest ?? { t: now, throttle: 0, brake: 0, steering: 0 };
      const pedalTrackTop = 2;
      const pedalTrackH = PEDAL_H - 4;
      const drawPedalBar = (x: number, value: number, color: string) => {
        ctx.fillStyle = "rgba(255,255,255,0.08)";
        ctx.fillRect(x, pedalTrackTop, 4, pedalTrackH);
        const h = Math.max(0, Math.min(1, value)) * pedalTrackH;
        ctx.fillStyle = color;
        ctx.fillRect(x, pedalTrackTop + pedalTrackH - h, 4, h);
      };
      drawPedalBar(WIDTH - 18, cur.throttleOut ?? cur.throttle, throttleC);
      drawPedalBar(WIDTH - 11, cur.brakeOut ?? cur.brake, brakeC);

      // Steering: horizontal bar from centre
      const barX0 = WIDTH - 20;
      const barW = 18;
      const barCx = barX0 + barW / 2;
      ctx.fillStyle = "rgba(255,255,255,0.08)";
      ctx.fillRect(barX0, steerMid - 2, barW, 4);
      const s = Math.max(-1, Math.min(1, cur.steering));
      ctx.fillStyle = steerC;
      ctx.fillRect(Math.min(barCx, barCx + s * (barW / 2)), steerMid - 2, Math.abs(s) * (barW / 2), 4);
    };

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [seconds, width, hasAside]);

  const tx = useTranslations("hud.inputTrace");
  const L = useMemo(
    () => ({
      throttle: tx("throttle"),
      brake: tx("brake"),
      steering: tx("steering"),
      steeringTitle: tx("steeringTitle"),
      trace: tx("trace"),
      region: tx("region"),
    }),
    [tx]
  );
  const legendClass = `flex items-center gap-2.5 text-[9px] font-bold tracking-[0.12em] uppercase ${skin || frameless ? skinCss.inkDim : "text-lc-slate"}`;
  const inner = (
    <>
      {/* The legend names the traces; the panel needs no title of its own */}
      <div className={legendClass}>
        <span style={{ color: HUD_THROTTLE }}>{L.throttle}</span>
        <span style={{ color: HUD_BRAKE }}>{L.brake}</span>
        <span style={{ color: HUD_INFO }} title={L.steeringTitle}>
          {L.steering}
          {steerLockDeg !== undefined ? (
            <span className="lc-mono ms-1 inline-block min-w-[5ch] text-end">{`${Math.abs(steering * steerLockDeg).toFixed(1)}°`}</span>
          ) : null}
        </span>
      </div>
      <div className="flex items-end gap-2.5">
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={L.trace}
          className={`block ${skin && !frameless ? skinCss.radiusSm : frameless ? "rounded-sm" : "rounded-lg"}`}
          style={{ width, height: HEIGHT }}
        />
        {aside}
      </div>
    </>
  );

  if (frameless) {
    return (
      <section aria-label={L.region} className="inline-flex flex-col gap-1.5">
        {inner}
      </section>
    );
  }

  if (skin) {
    return (
      <SkinPanel cut="sm" innerClassName="inline-flex flex-col gap-1.5 px-3 pt-2 pb-2.5">
        <section aria-label={L.region} className="contents">
          {inner}
        </section>
      </SkinPanel>
    );
  }

  return (
    <section aria-label={L.region} className={`inline-flex flex-col gap-1.5 rounded-lc-tile px-3 pt-2 pb-2.5 ${HUD_GLASS}`}>
      {inner}
    </section>
  );
};
