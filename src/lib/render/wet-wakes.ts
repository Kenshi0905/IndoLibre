import * as THREE from "three";
import type { RacingLineMask } from "./asphalt-sheen";

/**
 * Ultra's puddle wakes (RenderPlan `wakes`): where a car's wheel runs through standing water it leaves a trail on the
 * puddle behind it, the water churned (the mirror broken) along the tyre's track and a crest running out to each side
 * (the WebGPU asphalt reads the slots below), and the tyre throws a sheet of water out to the side (tyre-spray.ts,
 * through `puddleAt`). Visual only: the puddles are the road's look (the racing-line mask's relief and the weather's
 * water level, as the shader draws them), never the tyres' grip.
 */

/**
 * Where standing water at `level` (asphalt-sheen.ts standingWaterLevel) has its shoreline on the puddle relief (the
 * mask's green, with the road's own unevenness on it, which reaches about 1.23): relief above it stands under water.
 * From a dry road it starts above the deepest relief, so the first water collects in the deepest hollows and spreads
 * out from them as the level rises (and drains back into them), instead of every deep hollow filling at once as the
 * level leaves 0. From level 0.04 on (0.43 mm of water, under light rain's 0.5 mm) it is the shoreline the puddles
 * were tuned on (1.05 - 0.45 x level), so every preset looks as it did.
 */
export function puddleShore(level: number): number {
  return Math.max(1.05 - 0.45 * level, 1.25 - 5.45 * level);
}

/**
 * Wake segments the road shader reads (a ring buffer, the oldest overwritten). Only the rear wheels of the cars near the
 * player lay them (tyre-spray.ts), each from the wheel's last point to where it is now, one every `spacing` metres
 * (longer at speed: a car at 50 m/s lays about 8 a second per wheel, so a lone car's trails live their whole
 * WAKE_LIFE_S; with more cars about, the oldest go first)
 */
export const WAKE_SLOTS = 48;
/** A wake's trail lives this long (s): long enough for the car behind to drive into it */
export const WAKE_LIFE_S = 2.2;
/** A wheel lays a new segment every this many metres it runs through a puddle, or this many seconds' running at speed */
const WAKE_SPACING_M = 3;
const WAKE_SPACING_S = 0.12;
/**
 * A segment longer than this (a wheel that left the water and came back) starts afresh; at speed, half as long again
 * as the spacing (from 75 m/s the spacing alone is 9 m, and a frame's run past it took every segment over)
 */
const WAKE_MAX_SEGMENT_M = 9;

/**
 * Shared with the WebGPU asphalt: each slot is the segment's newest end (world X, Z), the time it was laid (uWakeTime's
 * clock) and its strength; its twin in uWakeDirs the direction it ran (X, Z), its length back to the last point (m) and
 * the wheel's speed (m/s)
 */
export const wakeUniforms = {
  uWakes: { value: Array.from({ length: WAKE_SLOTS }, () => new THREE.Vector4(0, 0, -100, 0)) },
  uWakeDirs: { value: Array.from({ length: WAKE_SLOTS }, () => new THREE.Vector4(0, 1, 0, 1)) },
  uWakeTime: { value: 0 },
  uWakeOn: { value: 0 },
};

/** The water level the asphalt draws (asphalt-sheen.ts waterUniforms), read through a getter so no copy drifts */
export type WaterLevelSource = () => number;

export class PuddleWakes {
  private relief: Uint8Array | null = null;
  private line: Uint8Array | null = null;
  private size = 0;
  private next = 0;
  private readonly last = new Map<string, { x: number; z: number }>();
  enabled = false;

  constructor(
    private readonly mask: RacingLineMask,
    private readonly level: WaterLevelSource,
    private readonly lineLevel: WaterLevelSource = level
  ) {}

  /**
   * How deep in a puddle the road at world (x, z) stands, 0..1, as the asphalt draws its shoreline (without the shader's
   * fine noise): 0 with the extra off or no standing water. On the racing line the line's own (swept) water level, as
   * the shader blends them by the line's rubber: with the off-line level alone the wheels laid wakes on a line the
   * road drew no water on
   */
  puddleAt(x: number, z: number): number {
    if (!this.enabled) return 0;
    const relief = this.reliefAt(x, z);
    const level = THREE.MathUtils.lerp(this.level(), this.lineLevel(), this.lineAt(x, z));
    if (!(level > 0)) return 0;
    const shore = puddleShore(level);
    return THREE.MathUtils.smoothstep(relief, shore - 0.12, shore + 0.05);
  }

  /** A wheel (`id`) at (x, z) through `depth` (puddleAt) at `speedMs`: lays a wake point once it has moved far enough */
  wake(id: string, x: number, z: number, depth: number, speedMs: number): void {
    if (!this.enabled || depth <= 0.05 || speedMs < 3) {
      this.last.delete(id);
      return;
    }
    const prev = this.last.get(id);
    const len = prev ? Math.hypot(x - prev.x, z - prev.z) : 0;
    const spacing = Math.max(WAKE_SPACING_M, speedMs * WAKE_SPACING_S);
    if (prev && len < spacing) return;
    const dir = wakeUniforms.uWakeDirs.value[this.next];
    if (prev && len <= Math.max(WAKE_MAX_SEGMENT_M, 1.5 * spacing)) dir.set((x - prev.x) / len, (z - prev.z) / len, len, speedMs);
    else dir.set(0, 1, 0, speedMs);
    if (prev) {
      prev.x = x;
      prev.z = z;
    } else this.last.set(id, { x, z });
    const slot = wakeUniforms.uWakes.value[this.next];
    slot.set(x, z, wakeUniforms.uWakeTime.value, Math.min(1, depth * (0.4 + speedMs / 40)));
    this.next = (this.next + 1) % WAKE_SLOTS;
  }

  /** Reads the mask's relief back now (switching the wakes on), not at the first puddle a wheel finds */
  prime(): void {
    this.reliefAt(0, 0);
  }

  /** Runs the wakes' clock (call every frame with the frame time) */
  advance(dt: number): void {
    wakeUniforms.uWakeOn.value = this.enabled ? 1 : 0;
    if (!(dt > 0)) return;
    wakeUniforms.uWakeTime.value += Math.min(0.1, dt);
    // Wrapped only when every wake is long gone, so no trail jumps
    if (wakeUniforms.uWakeTime.value > 3600) {
      wakeUniforms.uWakeTime.value = 0;
      for (const w of wakeUniforms.uWakes.value) w.z = -100;
    }
  }

  dispose(): void {
    this.enabled = false;
    wakeUniforms.uWakeOn.value = 0;
    for (const w of wakeUniforms.uWakes.value) w.set(0, 0, -100, 0);
    for (const d of wakeUniforms.uWakeDirs.value) d.set(0, 1, 0, 1);
    this.last.clear();
    this.relief = null;
    this.line = null;
  }

  /** The mask's puddle relief at world (x, z), 0..1 (its green channel, read back once) */
  private reliefAt(x: number, z: number): number {
    if (!this.relief) {
      const canvas = this.mask.canvas;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) return 0;
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const green = new Uint8Array(canvas.width * canvas.height);
      const red = new Uint8Array(canvas.width * canvas.height);
      for (let i = 0; i < green.length; i++) {
        red[i] = data[i * 4];
        green[i] = data[i * 4 + 1];
      }
      this.relief = green;
      this.line = red;
      this.size = canvas.width;
    }
    const i = this.texel(x, z);
    return i < 0 ? 0 : this.relief[i] / 255;
  }

  /** The mask's racing line (its rubber, red) at world (x, z), 0..1; read with the relief */
  private lineAt(x: number, z: number): number {
    const i = this.line ? this.texel(x, z) : -1;
    return i < 0 ? 0 : this.line![i] / 255;
  }

  private texel(x: number, z: number): number {
    const u = Math.floor(((x - this.mask.worldMin.x) / this.mask.worldSize.x) * this.size);
    const v = Math.floor(((z - this.mask.worldMin.y) / this.mask.worldSize.y) * this.size);
    return u < 0 || v < 0 || u >= this.size || v >= this.size ? -1 : v * this.size + u;
  }
}
