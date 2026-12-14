/**
 * Ultra's lightning (the plan's `lightning`; WebGPU, visual only): when the flashes of a storm are, from the weather's
 * seed and its clock alone (sim/weather.ts `conditions.seed`, `weatherS` over the time scale). Nothing here keeps state
 * or draws from a random generator, so every online peer on the same seed and clock sees the same flashes with no
 * packet of its own (a replay shows the flashes of the clock as it runs then, not those of the race), and nothing the
 * simulation reads ever changes.
 *
 * The clock is cut into `slotS` slots; each slot holds a flash with a chance that grows with the rain from `fromRain`
 * (heavy rain is 0.85, a storm 1) to `fullRain`, at a hashed moment inside it. A flash is one to `maxStrokes` return
 * strokes (each a sharp rise and a `strokeS` decay, `gapS` apart), under `durationS` in all, so the flicker stays far
 * under three flashes a second. `boltShare` of the flashes show a bolt, `distanceM` away.
 */
export const LIGHTNING = {
  fromRain: 0.7,
  fullRain: 0.95,
  slotS: 3.5,
  chance: 0.4,
  maxStrokes: 3,
  strokeS: 0.045,
  gapS: [0.06, 0.14] as const,
  durationS: 0.55,
  boltShare: 0.5,
  distanceM: [1600, 4200] as const,
} as const;

/** A flash lit at some moment (lightningAt) */
export interface LightningFlash {
  /** The flash's own number (its slot): the same flash keeps it from its first frame to its last */
  id: number;
  /** 0..1: how bright it is now (the strokes' envelope) */
  level: number;
  /** Whether it shows a bolt */
  bolt: boolean;
  /** 0..1 each: where it strikes round the viewer (turned into an angle and a distance by the drawing) */
  bearing: number;
  reach: number;
  /** A seed for the bolt's shape */
  shape: number;
}

/** A 32-bit integer hash of two numbers (the same on every machine) to 0..1 */
export function hash2(a: number, b: number): number {
  let h = Math.imul((a | 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((b | 0) + 0x632be5ab, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

/** The storm's strength for flashes (0: none) from the rain's intensity */
export function stormShare(rain: number): number {
  if (!Number.isFinite(rain)) return 0;
  const t = (rain - LIGHTNING.fromRain) / (LIGHTNING.fullRain - LIGHTNING.fromRain);
  return Math.min(1, Math.max(0, t));
}

/** The flash lit at `timeS` on the weather's clock, or null */
export function lightningAt(seed: number, timeS: number, rain: number): LightningFlash | null {
  const storm = stormShare(rain);
  if (storm <= 0 || !Number.isFinite(timeS) || timeS < 0) return null;
  const s = Math.floor(Number.isFinite(seed) ? seed : 1);
  const slot = Math.floor(timeS / LIGHTNING.slotS);
  // a flash starting late in the last slot may still be lit
  for (let k = slot; k >= Math.max(0, slot - 1); k--) {
    if (hash2(s, k * 7 + 1) >= LIGHTNING.chance * storm) continue;
    const start = k * LIGHTNING.slotS + hash2(s, k * 7 + 2) * (LIGHTNING.slotS - LIGHTNING.durationS);
    const t = timeS - start;
    if (t < 0 || t > LIGHTNING.durationS) continue;
    const strokes = 1 + Math.floor(hash2(s, k * 7 + 3) * LIGHTNING.maxStrokes);
    let level = 0;
    let at = 0;
    for (let i = 0; i < strokes; i++) {
      const dt = t - at;
      if (dt >= 0) {
        // a fast rise (8 ms) and the stroke's decay; the later strokes a little weaker
        const rise = Math.min(1, dt / 0.008);
        level = Math.max(level, rise * Math.exp(-dt / LIGHTNING.strokeS) * (1 - 0.25 * i));
      }
      const [g0, g1] = LIGHTNING.gapS;
      at += g0 + (g1 - g0) * hash2(s, k * 7 + 10 + i);
    }
    if (level <= 1e-3) continue;
    return {
      id: k,
      level: Math.min(1, level),
      bolt: hash2(s, k * 7 + 4) < LIGHTNING.boltShare,
      bearing: hash2(s, k * 7 + 5),
      reach: hash2(s, k * 7 + 6),
      shape: Math.floor(hash2(s, k * 7 + 7) * 1e9),
    };
  }
  return null;
}
