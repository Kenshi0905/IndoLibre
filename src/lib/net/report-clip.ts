/**
 * The clip a player's report carries (cloudflare/api/reports.ts): a minute of the game's replay around the moment
 * reported, as AssettoServer's ReportPlugin takes the last minute, cut down to what the owner needs to judge it in
 * /admin (src/app/admin/ClipViewer.tsx): the reporting car and every car that came within NEAR_M of it, ten times a
 * second, and the circuit's centreline nearby.
 *
 * No three.js and no DOM.
 */
import { yawOf } from './steward/car-history';
import type { ReplayCarState } from '../sim/lap-types';

/** A car: [ms from the moment reported, x, z, heading (rad), speed (m/s), brake, throttle] ten times a second */
export interface ReportClipCar {
  id: string;
  label: string;
  samples: number[][];
}

export interface ReportClip {
  v: 1;
  hz: number;
  /** The moment reported is 0 ms in every car's samples */
  cars: ReportClipCar[];
  /** The circuit's centreline near the cars: runs of [x, z] */
  outline?: number[][][];
}

export interface ClipSource {
  readonly startS: number;
  readonly endS: number;
  frameAt(tS: number): { cars: readonly ReplayCarState[] } | null;
}

/** What a report says happened */
export const REPORT_REASONS = ["punt", "collision", "blocking", "brake_test", "wrong_way", "other"] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

/** The clip's minute: this long before the moment and this long after (s), as the replay has it */
export const CLIP_BEFORE_S = 45;
export const CLIP_AFTER_S = 15;
const CLIP_HZ = 10;
/** A car that came within this of the reporting car is in the clip (m) */
export const NEAR_M = 80;
const MAX_CARS = 12;

const r2 = (v: number) => Math.round(v * 100) / 100;

/**
 * The clip around `markS` (the replay's clock; the end of the replay when null), centred on the car `focusId`.
 * `centreline` gives the circuit's points; `labelOf` a car's code. Null when the replay has nothing there
 */
export function buildReportClip(
  src: ClipSource,
  opts: { markS: number | null; focusId: string; labelOf: (id: string) => string; centreline?: readonly { x: number; z: number }[] },
): ReportClip | null {
  if (!(src.endS > src.startS)) return null;
  const mark = Math.min(src.endS, Math.max(src.startS, opts.markS ?? src.endS - CLIP_AFTER_S));
  const from = Math.max(src.startS, mark - CLIP_BEFORE_S);
  const to = Math.min(src.endS, mark + CLIP_AFTER_S);
  const frames: { t: number; cars: readonly ReplayCarState[] }[] = [];
  for (let t = from; t <= to + 1e-6; t += 1 / CLIP_HZ) {
    const f = src.frameAt(t);
    if (f) frames.push({ t, cars: f.cars });
  }
  if (frames.length === 0) return null;
  // The reporting car, and the cars that came near it
  const near = new Set<string>([opts.focusId]);
  for (const f of frames) {
    const me = f.cars.find((c) => c.id === opts.focusId);
    if (!me) continue;
    for (const c of f.cars) if (c.id !== opts.focusId && Math.hypot(c.x - me.x, c.z - me.z) < NEAR_M) near.add(c.id);
  }
  const ids = [...near].slice(0, MAX_CARS);
  const cars: ReportClipCar[] = ids.map((id) => ({ id, label: opts.labelOf(id), samples: [] }));
  let x0 = Infinity;
  let x1 = -Infinity;
  let z0 = Infinity;
  let z1 = -Infinity;
  for (const f of frames) {
    for (const car of cars) {
      const c = f.cars.find((k) => k.id === car.id);
      if (!c) continue;
      car.samples.push([Math.round((f.t - mark) * 1000), r2(c.x), r2(c.z), Math.round(yawOf([c.qx, c.qy, c.qz, c.qw]) * 1000) / 1000, r2(c.speedKmh / 3.6), r2(c.brake), r2(c.throttle)]);
      x0 = Math.min(x0, c.x);
      x1 = Math.max(x1, c.x);
      z0 = Math.min(z0, c.z);
      z1 = Math.max(z1, c.z);
    }
  }
  const out = cars.filter((c) => c.samples.length > 0);
  if (out.length === 0) return null;
  // The centreline's stretches inside the cars' box (and a margin), each a run of its own
  const pad = 60;
  const outline: number[][][] = [];
  let run: number[][] = [];
  for (const p of opts.centreline ?? []) {
    if (p.x > x0 - pad && p.x < x1 + pad && p.z > z0 - pad && p.z < z1 + pad) run.push([r2(p.x), r2(p.z)]);
    else if (run.length > 0) {
      if (run.length > 1) outline.push(run);
      run = [];
    }
  }
  if (run.length > 1) outline.push(run);
  return { v: 1, hz: CLIP_HZ, cars: out, ...(outline.length > 0 ? { outline } : {}) };
}
