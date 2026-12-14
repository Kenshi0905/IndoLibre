/**
 * Road micro-unevenness the tyres roll over (`src/lib/sim/road-texture.ts`).
 *
 * The track colliders are flat triangles, so on the road the tyre would otherwise roll on a glass-smooth surface. This
 * is a deterministic function of world position (never of time), added to the ground height under each tyre, so the
 * tyre's vertical spring, its forces, and through them the steering rack all feel the same bumps (a parked car feels
 * none).
 *
 * The spectrum is ISO 8608's road displacement PSD Gd(n) = Gd(n0)·(n/n0)^-w with n0 = 0.1 cycles/m and w = 2, at a
 * smooth class A level (see ROAD_GD0): about 0.5 mm RMS between 0.2 m and 5 m wavelength. Longer waves are the
 * track mesh's own; shorter ones the contact patch swallows. It is synthesised as one plane wave per band
 * (amplitude √(2·Gd(n)·Δn), the standard sum-of-sinusoids road model) at spread headings, so along any path the
 * profile has the spectrum's variance and the left and right tyres see different bumps. Surfaces that carry their own
 * ripple data (kerbs, grass, gravel: `SurfaceProps.bumpHeightM`) keep it on top, through the ground query.
 *
 * The tyre averages the road over its contact length: a wave of wavenumber k under a patch of half-length a reaches
 * the tyre attenuated by sin(k·a)/(k·a), the box average of a sinusoid (the tyre's geometric enveloping filter).
 */

/** ISO 8608 reference spatial frequency (cycles/m) */
const ISO8608_N0 = 0.1;
/**
 * Displacement PSD at n0 (m³): a smooth class A surface, a quarter of the class's geometric mean (16·10⁻⁶, a good
 * road; class A runs up to 32·10⁻⁶). A circuit is laid smoother than a road: this is ≈ 0.5 mm RMS over 0.2–5 m
 */
const ROAD_GD0 = 4e-6;
/** Band edges of the synthesised texture: wavelengths (m), about one octave per band */
const LONGEST_WAVELENGTH_M = 5;
const SHORTEST_WAVELENGTH_M = 0.2;
const BANDS = 6;
/** Golden angle (rad): spreads the bands' headings evenly without repeating */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/** sin(x)/x tabulated over [0, SINC_MAX] (the hot loop's patch envelope without a sine per band) */
const SINC_MAX = 12;
const SINC_STEPS = 1024;
const sincTable = new Float64Array(SINC_STEPS + 2);
for (let i = 0; i <= SINC_STEPS + 1; i++) {
  const x = (i * SINC_MAX) / SINC_STEPS;
  sincTable[i] = x > 0 ? Math.sin(x) / x : 1;
}
function sinc(x: number): number {
  if (x >= SINC_MAX) return Math.sin(x) / x;
  const u = (x * SINC_STEPS) / SINC_MAX;
  const i = u | 0;
  return sincTable[i] + (sincTable[i + 1] - sincTable[i]) * (u - i);
}

/** Tabulated sin over [0, 2π) (4096 entries -> < 3e-7 error, < 0.5 nm on the 0.5 mm RMS texture) */
const SIN_BITS = 12;
const SIN_STEPS = 1 << SIN_BITS;
const SIN_MASK = SIN_STEPS - 1;
const COS_OFFSET = SIN_STEPS >> 2;
const INV_TWO_PI_STEPS = SIN_STEPS / (2 * Math.PI);
const sinTable = new Float64Array(SIN_STEPS + 1);
for (let i = 0; i <= SIN_STEPS; i++) {
  sinTable[i] = Math.sin((i * 2 * Math.PI) / SIN_STEPS);
}

const bandK = new Float64Array(BANDS);
const bandKx = new Float64Array(BANDS);
const bandKz = new Float64Array(BANDS);
const bandAmp = new Float64Array(BANDS);
const bandPhase = new Float64Array(BANDS);
{
  const ratio = Math.pow(LONGEST_WAVELENGTH_M / SHORTEST_WAVELENGTH_M, 1 / (BANDS - 1));
  const halfBand = Math.sqrt(ratio);
  for (let i = 0; i < BANDS; i++) {
    const n = 1 / (LONGEST_WAVELENGTH_M / Math.pow(ratio, i));
    // Each band covers the log-spaced interval around its centre frequency
    const dn = n * (halfBand - 1 / halfBand);
    const gd = ROAD_GD0 * (ISO8608_N0 / n) ** 2;
    const k = 2 * Math.PI * n;
    const heading = (i + 0.5) * GOLDEN_ANGLE;
    bandK[i] = k;
    bandKx[i] = k * Math.cos(heading);
    bandKz[i] = k * Math.sin(heading);
    bandAmp[i] = Math.sqrt(2 * gd * dn);
    // Fixed, irrational phase offsets: deterministic, but no two bands line up
    bandPhase[i] = 2 * Math.PI * ((i * Math.SQRT2) % 1);
  }
}

/** Slope of the texture (dh/dx, dh/dz), written by `roadTextureHeightM` when asked */
export interface RoadTextureSlope {
  dhdx: number;
  dhdz: number;
}

/**
 * A concrete-runway or rough-pavement zone in world XZ space (axis-aligned rectangle with smooth edge fade).
 * Inside the zone, the ISO 8608 micro-roughness scales up, settled slabs heave and tilt on a WWII airfield grid
 * (7.62 m × 6.10 m = 25 ft × 20 ft), and smooth expansion-joint seams sit on each slab boundary.
 */
export interface ConcreteSlabZone {
  /** World-space centre (m) */
  readonly cx: number;
  readonly cz: number;
  /** Half-extents along world X and Z (m) */
  readonly halfX: number;
  readonly halfZ: number;
  /** Smooth fade width inside each edge (m) */
  readonly fadeM: number;
  /** Multiplier on the base ISO 8608 spectrum at full weight */
  readonly roughnessScale: number;
  /** Orientation of the concrete slab grid in world XZ (rad) */
  readonly gridAngleRad: number;
  /** Slab spacing along local U and V (m) */
  readonly slabLengthM: number;
  readonly slabWidthM: number;
  /** Peak settled-slab undulation amplitude (m) */
  readonly slabAmpM: number;
  /** Expansion-joint seam depth/lip amplitude (m) */
  readonly seamAmpM: number;
  /** Expansion-joint Gaussian half-width (m) */
  readonly seamSigmaM: number;
}

/** Per-circuit road roughness and concrete slab bump profile */
export interface CircuitRoadProfile {
  /** Baseline multiplier on the ISO 8608 spectrum across the circuit (1.0 = smooth GP asphalt) */
  readonly baseRoughnessScale: number;
  /** Concrete runway / heavy-bump zones */
  readonly slabZones: readonly ConcreteSlabZone[];
}

/**
 * Per-circuit road-surface bump profiles.
 * Sebring International Raceway sits on former Hendricks Army Airfield (1941 B-17 bomber runways): Turn 1 and
 * Turn 17 (Sunset Bend) run over settled 25 ft × 20 ft (7.62 m × 6.10 m) WWII concrete slabs with pronounced
 * diagonal expansion joints, and the connecting asphalt is noticeably rougher than a modern Grade-1 circuit.
 */
const CIRCUIT_ROAD_PROFILES: Readonly<Record<string, CircuitRoadProfile>> = {
  sebring: {
    baseRoughnessScale: 1.5,
    slabZones: [
      // Turn 1: heavy braking off the front straight onto WWII concrete runway slabs (s ≈ 295..640 m)
      {
        cx: 265,
        cz: 205,
        halfX: 130,
        halfZ: 100,
        fadeM: 22,
        roughnessScale: 2.8,
        gridAngleRad: 0.14,
        slabLengthM: 7.62,
        slabWidthM: 6.1,
        slabAmpM: 0.0065,
        seamAmpM: 0.0038,
        seamSigmaM: 0.18,
      },
      // Turn 17 (Sunset Bend): the iconic concrete runway sweep onto the front straight (s ≈ 5105..5720 m)
      {
        cx: -425,
        cz: 390,
        halfX: 145,
        halfZ: 135,
        fadeM: 24,
        roughnessScale: 3.4,
        gridAngleRad: -0.18,
        slabLengthM: 7.62,
        slabWidthM: 6.1,
        slabAmpM: 0.009,
        seamAmpM: 0.0052,
        seamSigmaM: 0.18,
      },
    ],
  },
};

/** Per-circuit road bump profile, or null for the standard smooth circuit asphalt spectrum */
export function circuitRoadProfile(trackId: string | undefined): CircuitRoadProfile | null {
  return (trackId && CIRCUIT_ROAD_PROFILES[trackId]) || null;
}

/** Deterministic integer hash in [-1, 1] for settled concrete slab heights */
function slabHash(ix: number, iz: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iz, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  n = n ^ (n >>> 16);
  return ((n >>> 0) / 2147483647.5) - 1;
}

/** Quintic smoothstep s(t) on [0, 1] and its derivative s'(t) */
function fade5(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}
function dfade5(t: number): number {
  return 30 * t * t * (t - 1) * (t - 1);
}

/**
 * Axis-aligned box weight w ∈ [0, 1] with smooth edge fade, plus (dwdx, dwdz) written to `_zoneGrad`.
 * Returns 0 immediately outside the box.
 */
let _zwDx = 0;
let _zwDz = 0;
function zoneWeight(x: number, z: number, zf: ConcreteSlabZone): number {
  const rx = x - zf.cx;
  const ax = Math.abs(rx);
  if (ax >= zf.halfX) return 0;
  const rz = z - zf.cz;
  const az = Math.abs(rz);
  if (az >= zf.halfZ) return 0;

  const invFade = 1 / Math.max(1e-3, zf.fadeM);
  const mx = zf.halfX - ax;
  const mz = zf.halfZ - az;
  let wx = 1;
  let dwx = 0;
  if (mx < zf.fadeM) {
    const t = mx * invFade;
    wx = fade5(t);
    dwx = (rx >= 0 ? -1 : 1) * dfade5(t) * invFade;
  }
  let wz = 1;
  let dwz = 0;
  if (mz < zf.fadeM) {
    const t = mz * invFade;
    wz = fade5(t);
    dwz = (rz >= 0 ? -1 : 1) * dfade5(t) * invFade;
  }
  _zwDx = dwx * wz;
  _zwDz = wx * dwz;
  return wx * wz;
}

/**
 * Evaluate one concrete slab zone's slab-settlement undulation and expansion-joint seams at world (x, z).
 * Adds height into return value and world gradient into `_slabDx` / `_slabDz`.
 */
let _slabDx = 0;
let _slabDz = 0;
function evalConcreteSlabs(
  worldX: number,
  worldZ: number,
  patchA: number,
  seamScale: number,
  zone: ConcreteSlabZone,
  needSlope: boolean,
): number {
  const ca = Math.cos(zone.gridAngleRad);
  const sa = Math.sin(zone.gridAngleRad);
  const lx = worldX - zone.cx;
  const lz = worldZ - zone.cz;
  // Local runway grid coordinates (m)
  const u = lx * ca + lz * sa;
  const v = -lx * sa + lz * ca;

  const invL = 1 / zone.slabLengthM;
  const invW = 1 / zone.slabWidthM;
  const gu = u * invL;
  const gv = v * invW;
  const iu = Math.floor(gu);
  const iv = Math.floor(gv);
  const fu = gu - iu;
  const fv = gv - iv;

  // 1. Settled slab undulations (2D quintic value noise on the WWII slab grid; wavelengths ~7.6 m × 6.1 m)
  const h00 = slabHash(iu, iv);
  const h10 = slabHash(iu + 1, iv);
  const h01 = slabHash(iu, iv + 1);
  const h11 = slabHash(iu + 1, iv + 1);
  const su = fade5(fu);
  const sv = fade5(fv);
  const a0 = h00 + (h10 - h00) * su;
  const a1 = h01 + (h11 - h01) * su;
  let h = zone.slabAmpM * (a0 + (a1 - a0) * sv);

  let dhu = 0;
  let dhv = 0;
  if (needSlope) {
    const dsu = dfade5(fu) * invL;
    const dsv = dfade5(fv) * invW;
    dhu = zone.slabAmpM * (((h10 - h00) + ((h11 - h01) - (h10 - h00)) * sv) * dsu);
    dhv = zone.slabAmpM * ((a1 - a0) * dsv);
  }

  // 2. Concrete expansion-joint seams along both slab edges (smooth Gaussian dip + slight asymmetric slab lip),
  //    enveloped by the tyre contact patch half-length `patchA` so seams excite suspension & FFB realistically.
  if (zone.seamAmpM > 0 && seamScale > 0) {
    const sig = zone.seamSigmaM;
    const env = 1 / Math.sqrt(1 + (patchA / sig) * (patchA / sig));
    const amp = zone.seamAmpM * env * seamScale;
    const invTwoSig2 = 0.5 / (sig * sig);

    // Distance to nearest transverse joint along U (m), signed in [-L/2, +L/2]
    const du = (fu < 0.5 ? fu : fu - 1) * zone.slabLengthM;
    if (Math.abs(du) < sig * 4) {
      const e = Math.exp(-du * du * invTwoSig2);
      // Slight dip at the joint (-amp) plus a small asymmetric lip (+0.35 * amp * du/sig) from settled slab edges
      const lip = 0.35 * (du / sig);
      h += amp * (-1 + lip) * e;
      if (needSlope) {
        // d/du [(-1 + 0.35*u/s) * exp(-u^2/(2s^2))] = (0.35/s - (-1 + 0.35*u/s)*u/s^2) * e
        dhu += amp * (0.35 / sig - (-1 + lip) * (du / (sig * sig))) * e;
      }
    }

    // Longitudinal joint along V (half amplitude of transverse runway joints)
    const dv = (fv < 0.5 ? fv : fv - 1) * zone.slabWidthM;
    if (Math.abs(dv) < sig * 4) {
      const e = Math.exp(-dv * dv * invTwoSig2);
      const ampV = 0.55 * amp;
      h += -ampV * e;
      if (needSlope) {
        dhv += ampV * (dv / (sig * sig)) * e;
      }
    }
  }

  if (needSlope) {
    _slabDx = dhu * ca - dhv * sa;
    _slabDz = dhu * sa + dhv * ca;
  }
  return h;
}

/**
 * Road height perturbation (m, + = up) at world (x, z), as a tyre with contact half-length `patchHalfLengthM` (m)
 * feels it. Pass 0 for the point height (a multi-point contact patch that samples several points itself). With
 * `slope`, also its gradient, so the road's vertical speed under a moving tyre is slope · velocity.
 * Optional `profile` adds per-circuit roughness scaling and concrete runway slab undulations / expansion joints;
 * `seamScale` (default 1) lets 500 Hz distant AI attenuate narrow expansion-joint impulses cleanly.
 */
export function roadTextureHeightM(
  worldX: number,
  worldZ: number,
  patchHalfLengthM = 0,
  slope?: RoadTextureSlope,
  profile?: CircuitRoadProfile | null,
  seamScale = 1,
): number {
  let h = 0;
  let dx = 0;
  let dz = 0;
  const patchA = patchHalfLengthM > 0 ? patchHalfLengthM : 0;
  for (let i = 0; i < BANDS; i++) {
    const amp = bandAmp[i] * sinc(bandK[i] * patchA);
    const u = (bandKx[i] * worldX + bandKz[i] * worldZ + bandPhase[i]) * INV_TWO_PI_STEPS;
    const uf = Math.floor(u);
    const frac = u - uf;
    const idx = uf & SIN_MASK;
    const sVal = sinTable[idx] + (sinTable[idx + 1] - sinTable[idx]) * frac;
    h += amp * sVal;
    if (slope) {
      const cIdx = (idx + COS_OFFSET) & SIN_MASK;
      const cVal = sinTable[cIdx] + (sinTable[cIdx + 1] - sinTable[cIdx]) * frac;
      const c = amp * cVal;
      dx += c * bandKx[i];
      dz += c * bandKz[i];
    }
  }

  if (profile) {
    let roughScale = profile.baseRoughnessScale;
    let dRoughDx = 0;
    let dRoughDz = 0;
    let slabH = 0;
    let slabDx = 0;
    let slabDz = 0;
    const zones = profile.slabZones;
    for (let zIdx = 0; zIdx < zones.length; zIdx++) {
      const zone = zones[zIdx];
      const w = zoneWeight(worldX, worldZ, zone);
      if (w <= 0) continue;
      const extraRough = zone.roughnessScale - profile.baseRoughnessScale;
      roughScale += w * extraRough;
      if (slope) {
        dRoughDx += _zwDx * extraRough;
        dRoughDz += _zwDz * extraRough;
      }
      const sh = evalConcreteSlabs(worldX, worldZ, patchA, seamScale, zone, !!slope);
      slabH += w * sh;
      if (slope) {
        slabDx += w * _slabDx + _zwDx * sh;
        slabDz += w * _slabDz + _zwDz * sh;
      }
    }
    if (slope) {
      dx = dx * roughScale + h * dRoughDx + slabDx;
      dz = dz * roughScale + h * dRoughDz + slabDz;
    }
    h = h * roughScale + slabH;
  }

  if (slope) {
    slope.dhdx = dx;
    slope.dhdz = dz;
  }
  return h;
}

/** RMS of the unfiltered texture (m): the variance the bands carry */
export const ROAD_TEXTURE_RMS_M = Math.sqrt(bandAmp.reduce((s, a) => s + 0.5 * a * a, 0));
