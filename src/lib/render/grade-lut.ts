import * as THREE from "three";

/*
 * The colour grade's 3D LUT: a look per weather and time of day (overcast, rain, dusk, night) and per circuit (Monaco's
 * warm stone, VIR's greens, Qiddiya's night), blended by the conditions on the CPU and baked into one small LUT the
 * display grade reads with one 3D lookup (both renderers: DisplayGradeEffect on WebGL, the grade in webgpu/post.ts).
 *
 * Today's look is the neutral baseline: a clear day at a circuit with no look of its own grades exactly as before (the
 * mix is 0 and the lookup is skipped). Every look is a modest nudge on top of the grade's contrast and saturation, in
 * the same display (gamma 2.2) space.
 *
 * The LUT stores the change, not the colour: (look(c) - c) x DELTA_SCALE about 128/255, so the 8-bit texels resolve half
 * a display level and the identity is exact. The grade adds (texel - 128/255) / DELTA_SCALE x mix.
 *
 * No `document` and no WebGPU import here: the verify suites load this in node, and both chains share it.
 */

/** Lattice points per axis */
export const GRADE_LUT_SIZE = 32;
/** The stored change is scaled up by this (a look may move a channel by at most 1 / DELTA_SCALE) */
export const GRADE_LUT_DELTA_SCALE = 2;
/** The texel value of no change */
export const GRADE_LUT_ZERO = 128 / 255;

type Rgb = readonly [number, number, number];

/** One look, as nudges in display space (all zero: no change) */
interface Look {
  /** White balance: + warmer (red up, blue down) */
  warmth: number;
  /** + magenta, - green */
  tint: number;
  /** Saturation gain on top of the grade's (+0.1: 10 % more) */
  saturation: number;
  /** Raises (+) or crushes (-) the blacks, in display levels (0..1) */
  lift: number;
  /** Highlights' gain (+0.05: 5 % brighter whites) */
  gain: number;
  /** Added to the shadows (split toning), fading out by the mids */
  shadows: Rgb;
  /** Added to the highlights, fading in from the mids */
  highlights: Rgb;
  /** Extra saturation on greens only (foliage, grass) */
  greens: number;
}

const NONE: Look = { warmth: 0, tint: 0, saturation: 0, lift: 0, gain: 0, shadows: [0, 0, 0], highlights: [0, 0, 0], greens: 0 };
const look = (l: Partial<Look>): Look => ({ ...NONE, ...l });

/** The looks: weather and time (blended by the conditions) and the circuits' own */
export const GRADE_LOOKS = {
  /** Flat grey light: a touch cooler and paler, the shadows lifted so the cloud's soft light reads */
  overcast: look({ warmth: -0.012, saturation: -0.05, lift: 0.008, highlights: [-0.004, 0, 0.006] }),
  /** Rain: cooler, paler still, a blue-green cast in the shadows and wet highlights a little silvery */
  rain: look({ warmth: -0.013, tint: -0.003, saturation: -0.07, lift: 0.006, shadows: [-0.004, 0.003, 0.007], highlights: [0, 0.002, 0.006] }),
  /** Dawn and dusk: warm highlights against slightly teal shadows */
  dusk: look({ warmth: 0.012, saturation: 0.03, shadows: [-0.006, 0.002, 0.01], highlights: [0.016, 0.006, -0.01] }),
  /** Night: cool moonlit shadows, the lamps' warmth kept in the highlights, colour held back in the dark */
  night: look({ warmth: -0.01, saturation: -0.06, shadows: [-0.004, 0.002, 0.014], highlights: [0.01, 0.004, -0.004] }),
  /** Monaco: warm stone and sea light */
  monaco: look({ warmth: 0.016, saturation: 0.03, highlights: [0.012, 0.006, -0.006], shadows: [0, 0.002, 0.006] }),
  /** VIR: lush Virginia greens, slightly golden mids */
  vir: look({ warmth: 0.006, greens: 0.12, highlights: [0.004, 0.006, -0.006] }),
  /** Qiddiya at night: teal shadows, amber lamplight */
  qiddiyaNight: look({ saturation: 0.04, shadows: [-0.008, 0.006, 0.014], highlights: [0.016, 0.006, -0.012] }),
} as const satisfies Record<string, Look>;

type LookId = keyof typeof GRADE_LOOKS;

/** Which circuits have a look of their own (by circuit id prefix), and when it applies */
const CIRCUIT_LOOKS: ReadonlyArray<{ prefix: string; day?: LookId; night?: LookId }> = [
  { prefix: "monaco", day: "monaco" },
  { prefix: "vir", day: "vir" },
  { prefix: "qiddiya", night: "qiddiyaNight" },
];

export interface GradeConditions {
  /** 0 day .. 1 full night (nightShareOf) */
  night: number;
  /** The sun's elevation (degrees) */
  elevationDeg: number;
  /** Cloud cover 0..1 */
  cloud: number;
  /** Rain intensity 0..1 */
  rain: number;
  /** The circuit (layout) id */
  trackId: string;
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : Number.isFinite(x) ? x : 0);
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Each look's weight for the conditions (absent: 0) */
export function gradeWeights(c: GradeConditions): Partial<Record<LookId, number>> {
  const night = clamp01(c.night);
  const rain = clamp01(c.rain);
  const w: Partial<Record<LookId, number>> = {};
  w.rain = smooth(0.05, 0.6, rain);
  // the cloud's grey only where it isn't raining already (the rain look has it)
  w.overcast = smooth(0.45, 0.95, clamp01(c.cloud)) * (1 - w.rain);
  // the low sun's warmth: from just under the horizon to about 12 degrees up, fading as the night or the cloud comes
  const el = Number.isFinite(c.elevationDeg) ? c.elevationDeg : 45;
  w.dusk = smooth(-5, 1, el) * (1 - smooth(5, 14, el)) * (1 - night) * (1 - 0.7 * Math.max(w.overcast, w.rain));
  w.night = night;
  const id = c.trackId.toLowerCase();
  const circuit = CIRCUIT_LOOKS.find((l) => id.startsWith(l.prefix));
  if (circuit?.day) w[circuit.day] = (w[circuit.day] ?? 0) + (1 - night) * (1 - 0.5 * w.rain);
  if (circuit?.night) w[circuit.night] = (w[circuit.night] ?? 0) + night;
  return w;
}

/** The looks summed by weight (each is a nudge, so they add) */
function blend(weights: Partial<Record<LookId, number>>): Look {
  const out = { ...NONE, shadows: [0, 0, 0] as [number, number, number], highlights: [0, 0, 0] as [number, number, number] };
  for (const id of Object.keys(weights) as LookId[]) {
    const k = weights[id] ?? 0;
    if (!(k > 0)) continue;
    const l = GRADE_LOOKS[id];
    out.warmth += l.warmth * k;
    out.tint += l.tint * k;
    out.saturation += l.saturation * k;
    out.lift += l.lift * k;
    out.gain += l.gain * k;
    out.greens += l.greens * k;
    for (let i = 0; i < 3; i++) {
      out.shadows[i] += l.shadows[i] * k;
      out.highlights[i] += l.highlights[i] * k;
    }
  }
  return out;
}

/** A look applied to one display-space colour (0..1 in, 0..1 out) */
export function applyLook(l: Look, r: number, g: number, b: number): [number, number, number] {
  // lift and gain about the ends of the range
  const lg = (x: number) => l.lift * (1 - x) + x * (1 + l.gain);
  r = lg(r);
  g = lg(g);
  b = lg(b);
  // white balance
  r += l.warmth + l.tint * 0.5;
  g -= l.tint;
  b += -l.warmth + l.tint * 0.5;
  // saturation (and the greens' own)
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const greenness = clamp01((g - Math.max(r, b)) * 4);
  const s = 1 + l.saturation + l.greens * greenness;
  r = y + (r - y) * s;
  g = y + (g - y) * s;
  b = y + (b - y) * s;
  // split toning by luma
  const sh = 1 - smooth(0.05, 0.55, y);
  const hi = smooth(0.45, 0.95, y);
  r += l.shadows[0] * sh + l.highlights[0] * hi;
  g += l.shadows[1] * sh + l.highlights[1] * hi;
  b += l.shadows[2] * sh + l.highlights[2] * hi;
  return [clamp01(r), clamp01(g), clamp01(b)];
}

let idle: THREE.Data3DTexture | null = null;
/** A LUT of no change, bound before the session hands its own over (the grade skips it at mix 0 anyway) */
export function idleGradeLut(): THREE.Data3DTexture {
  if (idle) return idle;
  const zero = Math.round(GRADE_LUT_ZERO * 255);
  idle = new THREE.Data3DTexture(new Uint8Array([zero, zero, zero, 255]), 1, 1, 1);
  idle.minFilter = idle.magFilter = THREE.LinearFilter;
  idle.unpackAlignment = 1;
  idle.needsUpdate = true;
  return idle;
}

/** The weights' change that bakes the LUT again */
const REBAKE_STEP = 0.01;

export interface GradeLut {
  /** The baked change (RGBA8, GRADE_LUT_SIZE cubed); always valid (no change until a look applies) */
  readonly texture: THREE.Data3DTexture;
  /** 0 while no look applies (the grade skips the lookup), 1 otherwise */
  readonly mix: number;
  /** Re-bakes when the conditions moved the looks' weights enough; returns whether it did */
  update(c: GradeConditions): boolean;
  dispose(): void;
}

export function createGradeLut(): GradeLut {
  const n = GRADE_LUT_SIZE;
  const data = new Uint8Array(n * n * n * 4);
  const texture = new THREE.Data3DTexture(data, n, n, n);
  texture.format = THREE.RGBAFormat;
  texture.type = THREE.UnsignedByteType;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = texture.wrapT = texture.wrapR = THREE.ClampToEdgeWrapping;
  texture.generateMipmaps = false;
  texture.unpackAlignment = 1;
  texture.colorSpace = THREE.NoColorSpace;
  const zero = Math.round(GRADE_LUT_ZERO * 255);
  data.fill(zero);
  texture.needsUpdate = true;
  let mix = 0;
  let last: Partial<Record<LookId, number>> | null = null;

  const bake = (l: Look) => {
    const k = GRADE_LUT_DELTA_SCALE * 255;
    let i = 0;
    for (let bi = 0; bi < n; bi++) {
      const b = bi / (n - 1);
      for (let gi = 0; gi < n; gi++) {
        const g = gi / (n - 1);
        for (let ri = 0; ri < n; ri++) {
          const r = ri / (n - 1);
          const o = applyLook(l, r, g, b);
          data[i++] = Math.max(0, Math.min(255, Math.round(zero + (o[0] - r) * k)));
          data[i++] = Math.max(0, Math.min(255, Math.round(zero + (o[1] - g) * k)));
          data[i++] = Math.max(0, Math.min(255, Math.round(zero + (o[2] - b) * k)));
          data[i++] = 255;
        }
      }
    }
    texture.needsUpdate = true;
  };

  return {
    texture,
    get mix() {
      return mix;
    },
    update(c) {
      const w = gradeWeights(c);
      const ids = Object.keys(GRADE_LOOKS) as LookId[];
      if (last && ids.every((id) => Math.abs((w[id] ?? 0) - (last![id] ?? 0)) < REBAKE_STEP)) return false;
      // snap a weight near nothing to nothing, so a clear day at an ungraded circuit is exactly today's look
      for (const id of ids) if ((w[id] ?? 0) < REBAKE_STEP) delete w[id];
      last = w;
      const any = ids.some((id) => (w[id] ?? 0) > 0);
      mix = any ? 1 : 0;
      if (any) bake(blend(w));
      return true;
    },
    dispose() {
      texture.dispose();
    },
  };
}
