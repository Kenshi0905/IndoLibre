import * as THREE from "three";
import { PROBES } from "./lighting-look";
import { applyNodePatch } from "./node-patches";
import { SegmentOccluder, type NearestHit } from "./segment-occluder";
import { patchShader, type ShaderPatch } from "./shader-patch";

/**
 * Covered places look covered: a grid of sky-visibility probes over the circuit's corridor (the road, its walls and
 * run-off, the pit lane and its garages), baked from the circuit model's geometry after load, sampled by the lit
 * materials to dim the sky's light where a roof hides it (the Monaco tunnel, pit canopies, garages) and to add the
 * light bounced off sunlit surfaces nearby and the covered places' own lamps.
 *
 * Why not three's LightProbeGrid (examples/jsm/lighting): it is a uniform 3D box of RGB probes captured by rendering
 * cube faces, and it only adds irradiance on top of the environment, so the sky's own light would still leak under the
 * roof; a box over a 3-5 km circuit at a few metres' spacing is far too many captures. What it does that we keep: L1/L2
 * SH evaluation of cosine-convolved irradiance, and sampling half a cell out along the normal, so a wall reads the probes
 * in front of it rather than the ones inside it.
 *
 * What is baked is geometry only (lighting changes live: time of day, weather, night), so the grid stores per cell:
 *   A = sky visibility as cosine-convolved L1 SH: vis(n) = A.x + dot(A.yzw, n), 1 everywhere out in the open;
 *   B = (sunlit bounce share, the roof's height, the lamps' share, 0).
 * A cell is "covered" by how many of its zenith-cone rays meet something (PROBES.coverage): a street canyon or trees
 * at the roadside keep the sky overhead and read 1 (screen-space AO and the baked AO already darken those creases), a
 * tunnel's or a canopy's roof doesn't. Each probe is a ray test against the model (segment-occluder.ts), spread over
 * a worker (the triangles and the ground under each probe are gathered on the main thread in idle slices first); a
 * probe with nothing in its zenith cone (most of a circuit) costs 7 rays, a covered one ~52 plus a sun
 * ray per sunlit hit. See-through materials (fences, foliage, glass) don't count as cover.
 */

/** A line the corridor follows: points (x, y, z flattened), its half width (m, per point or one for all) and margin */
export interface CorridorLine {
  xyz: ArrayLike<number>;
  halfWidth: ArrayLike<number> | number;
  marginM: number;
}

/** Where the grid lies and which of its cells are probed */
export interface ProbeGridLayout {
  minX: number;
  minZ: number;
  cellM: number;
  nx: number;
  nz: number;
  /** 1 where the cell is in the corridor (probed), 0 elsewhere (open sky) */
  inCorridor: Uint8Array;
  /** The corridor line's height nearest each cell (the probe's ground when the colliders say nothing) */
  baseY: Float32Array;
}

/** A covered cell's data, 4 floats each in `a` and `b` (see the header) */
export interface ProbeGridData {
  a: Float32Array;
  b: Float32Array;
}

export interface ProbeBakeStats {
  probed: number;
  covered: number;
  inside: number;
  rays: number;
}

const OPEN_ROOF_Y = 1e4;
/** Rays this close to level count as "across" for the inside-a-solid test */
const ACROSS_Y = 0.4;
const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** The grid over these corridor lines: cells of PROBES.cellM (more when the box is large), a 2-cell open border */
export function planProbeGrid(lines: readonly CorridorLine[], cellM: number = PROBES.cellM, maxCells: number = PROBES.maxCells): ProbeGridLayout {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  const hwAt = (l: CorridorLine, i: number) => (typeof l.halfWidth === "number" ? l.halfWidth : l.halfWidth[i]);
  for (const l of lines) {
    for (let i = 0; i + 2 < l.xyz.length; i += 3) {
      const r = hwAt(l, i / 3) + l.marginM;
      minX = Math.min(minX, l.xyz[i] - r);
      maxX = Math.max(maxX, l.xyz[i] + r);
      minZ = Math.min(minZ, l.xyz[i + 2] - r);
      maxZ = Math.max(maxZ, l.xyz[i + 2] + r);
    }
  }
  if (!Number.isFinite(minX)) return { minX: 0, minZ: 0, cellM, nx: 1, nz: 1, inCorridor: new Uint8Array(1), baseY: new Float32Array(1) };
  const cell = Math.max(cellM, (maxX - minX) / (maxCells - 4), (maxZ - minZ) / (maxCells - 4));
  minX -= 2 * cell;
  minZ -= 2 * cell;
  const nx = Math.ceil((maxX - minX) / cell) + 2;
  const nz = Math.ceil((maxZ - minZ) / cell) + 2;
  const inCorridor = new Uint8Array(nx * nz);
  const baseY = new Float32Array(nx * nz);
  const best = new Float32Array(nx * nz).fill(Infinity);
  const mark = (x: number, y: number, z: number, r: number) => {
    const cx0 = Math.max(0, Math.floor((x - r - minX) / cell)), cx1 = Math.min(nx - 1, Math.floor((x + r - minX) / cell));
    const cz0 = Math.max(0, Math.floor((z - r - minZ) / cell)), cz1 = Math.min(nz - 1, Math.floor((z + r - minZ) / cell));
    for (let cz = cz0; cz <= cz1; cz++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const dx = minX + (cx + 0.5) * cell - x, dz = minZ + (cz + 0.5) * cell - z;
        const d2 = dx * dx + dz * dz;
        if (d2 > r * r) continue;
        const k = cz * nx + cx;
        inCorridor[k] = 1;
        if (d2 < best[k]) {
          best[k] = d2;
          baseY[k] = y;
        }
      }
    }
  };
  for (const l of lines) {
    const n = Math.floor(l.xyz.length / 3);
    for (let i = 0; i < n; i++) {
      const j = Math.min(n - 1, i + 1);
      const x0 = l.xyz[i * 3], y0 = l.xyz[i * 3 + 1], z0 = l.xyz[i * 3 + 2];
      const x1 = l.xyz[j * 3], y1 = l.xyz[j * 3 + 1], z1 = l.xyz[j * 3 + 2];
      const r0 = hwAt(l, i) + l.marginM, r1 = hwAt(l, j) + l.marginM;
      // Stepped finely enough that the marked discs overlap along the line
      const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / (cell * 0.5)));
      for (let s = 0; s < (j === i ? 1 : steps); s++) {
        const t = s / steps;
        mark(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, z0 + (z1 - z0) * t, r0 + (r1 - r0) * t);
      }
    }
  }
  return { minX, minZ, cellM: cell, nx, nz, inCorridor, baseY };
}

/** `n` directions spread evenly (equal solid angle) over the upper (+1) or lower (-1) hemisphere */
export function hemisphereDirections(n: number, sign: 1 | -1): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - (i + 0.5) / n; // uniform in height = uniform in solid angle
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const phi = i * golden;
    out.push(new THREE.Vector3(Math.cos(phi) * r, sign * y, Math.sin(phi) * r));
  }
  return out;
}

/**
 * Cosine-convolved L1 SH of a visibility function sampled at equal-solid-angle directions, normalised so that the
 * result reads straight as the share of irradiance: vis(n) = s0 + dot(s1, n) (1 for a function that is 1 everywhere,
 * 1 up and 0 down for the upper hemisphere alone). `weights` are each direction's share of the sphere (they sum to 1).
 */
export function projectL1(dirs: readonly THREE.Vector3[], values: ArrayLike<number>, weights: ArrayLike<number>, out: Float32Array | number[], offset = 0): void {
  let s0 = 0, sx = 0, sy = 0, sz = 0;
  for (let i = 0; i < dirs.length; i++) {
    const v = values[i] * weights[i];
    s0 += v;
    sx += v * dirs[i].x;
    sy += v * dirs[i].y;
    sz += v * dirs[i].z;
  }
  // E(n)/pi of L1 SH: c0*Y0*A0/pi + (A1/pi) * 3 * mean(V d).n with A1/pi = 2/3, i.e. mean + 2 mean(V d).n
  out[offset] = s0;
  out[offset + 1] = 2 * sx;
  out[offset + 2] = 2 * sy;
  out[offset + 3] = 2 * sz;
}

/** The irradiance share an L1 visibility (projectL1) gives a surface facing `n`, clamped to 0..1 */
export function evalL1(sh: ArrayLike<number>, n: THREE.Vector3, offset = 0): number {
  return Math.min(1, Math.max(0, sh[offset] + sh[offset + 1] * n.x + sh[offset + 2] * n.y + sh[offset + 3] * n.z));
}

/** Materials whose triangles don't count as cover: see-through ones (fences, foliage, glass) and invisible ones */
export function coversSky(m: THREE.Material): boolean {
  if (!m.visible || m.transparent || m.alphaTest > 0 || m.alphaToCoverage) return false;
  return !(m as THREE.MeshBasicMaterial).alphaMap;
}

/** Fills the grid's open defaults: vis 1 (A = 1,0,0,0), no roof, no lamps, no bounce */
export function openGridData(layout: ProbeGridLayout): ProbeGridData {
  const n = layout.nx * layout.nz;
  const a = new Float32Array(n * 4);
  const b = new Float32Array(n * 4);
  for (let k = 0; k < n; k++) {
    a[k * 4] = 1;
    b[k * 4 + 1] = OPEN_ROOF_Y;
  }
  return { a, b };
}

export interface ProbeBakeInput {
  layout: ProbeGridLayout;
  /** The model's index, built (with `coversSky` as its filter) */
  occluder: SegmentOccluder;
  /** Unit vector toward the sun (bounce off sunlit surfaces; nothing bounces with the sun under the horizon) */
  sunDir: THREE.Vector3;
  /** The ground's height at each cell (the colliders'), NaN where they said nothing: the corridor line's height then */
  groundY?: Float32Array;
}

/**
 * What a bake keeps to bake the sun's bounce again for another sun (rebakeBounce): each covered probe's ray hits (the
 * point just off the surface, the surface's normal toward the probe, the ray's weight) and which probes stood inside a
 * solid. Only the bounce depends on the sun.
 */
export interface BounceRecord {
  /** The covered probes' cells */
  probes: Int32Array;
  /** Each one's coverage (the bounce's multiplier) */
  covered: Float64Array;
  /** Each one's first hit in `hits` (one more entry: the end) */
  start: Int32Array;
  /** 7 numbers a hit: point, normal, weight (doubles: a re-bake gives the bake's numbers exactly) */
  hits: Float64Array;
  /** The cells inside a solid before their neighbours filled them in */
  inside: Uint8Array;
}

/**
 * Bakes the probes into `data` (from openGridData), one probe per step: the caller runs steps while its idle slice
 * lasts. Probes standing inside a solid (most of their rays meet faces from behind) take their neighbours' values.
 * `keep`: receives the record a bounce re-bake needs.
 */
export function* bakeProbeGrid(input: ProbeBakeInput, data: ProbeGridData, keep?: { record?: BounceRecord }): Generator<void, ProbeBakeStats, void> {
  const { layout, occluder, sunDir, groundY } = input;
  const { nx, nz, cellM, minX, minZ, inCorridor, baseY } = layout;
  const cone = Math.cos(THREE.MathUtils.degToRad(PROBES.coneDeg));
  // The quick test: the zenith and a ring inside the cone
  const quick = [new THREE.Vector3(0, 1, 0)];
  const ringAngle = THREE.MathUtils.degToRad(PROBES.coneDeg * 0.6);
  for (let i = 0; i < 6; i++) {
    const phi = (i / 6) * Math.PI * 2;
    quick.push(new THREE.Vector3(Math.cos(phi) * Math.sin(ringAngle), Math.cos(ringAngle), Math.sin(phi) * Math.sin(ringAngle)));
  }
  const upper = hemisphereDirections(PROBES.upperRays, 1);
  const lower = hemisphereDirections(PROBES.lowerRays, -1);
  const dirs = [...upper, ...lower];
  const weights = dirs.map((_, i) => (i < upper.length ? 0.5 / upper.length : 0.5 / lower.length));
  const values = new Float32Array(dirs.length);
  const hit: NearestHit = { normal: new THREE.Vector3(), back: false };
  const origin = new THREE.Vector3();
  const p = new THREE.Vector3();
  const sh = new Float32Array(4);
  const sunUp = sunDir.y > 0.02;
  const acrossTotal = dirs.filter((d) => Math.abs(d.y) < ACROSS_Y).length;
  const inside = new Uint8Array(nx * nz);
  const stats: ProbeBakeStats = { probed: 0, covered: 0, inside: 0, rays: 0 };
  const far = PROBES.rayM;
  // The bounce record (keep): this probe's hits, committed once it proves covered and not inside a solid
  const recProbes: number[] = [];
  const recCovered: number[] = [];
  const recStart: number[] = [];
  const recHits: number[] = [];
  const probeHits: number[] = [];

  for (let cz = 0; cz < nz; cz++) {
    for (let cx = 0; cx < nx; cx++) {
      const k = cz * nx + cx;
      if (!inCorridor[k]) continue;
      stats.probed++;
      const x = minX + (cx + 0.5) * cellM, z = minZ + (cz + 0.5) * cellM;
      const ground = groundY ? groundY[k] : NaN;
      origin.set(x, (Number.isFinite(ground) && Math.abs(ground - baseY[k]) < 12 ? ground : baseY[k]) + PROBES.heightM, z);
      let coneHits = 0;
      let roof = Infinity;
      for (const d of quick) {
        const t = occluder.nearestHit(origin, d, far);
        stats.rays++;
        if (t < Infinity) {
          coneHits++;
          roof = Math.min(roof, origin.y + t * d.y);
        }
      }
      if (coneHits === 0) {
        yield;
        continue;
      }
      // Covered somewhat: the whole sphere
      let coneN = quick.length;
      // Inside a solid, the rays across meet its walls from behind (a roof alone, however it is wound, doesn't)
      let acrossBack = 0;
      let skyUp = 0;
      let bounce = 0;
      probeHits.length = 0;
      for (let i = 0; i < dirs.length; i++) {
        const d = dirs[i];
        const t = occluder.nearestHit(origin, d, far, hit);
        stats.rays++;
        const isUpper = i < upper.length;
        // A covered probe is ~60 rays and a sun ray per sunlit hit: a few steps, not one long one
        if ((i & 3) === 3) yield;
        if (t === Infinity) {
          values[i] = 1;
          if (isUpper) {
            skyUp++;
            if (d.y >= cone) coneN++;
          }
          continue;
        }
        values[i] = 0;
        if (Math.abs(d.y) < ACROSS_Y && hit.back) acrossBack++;
        if (isUpper && d.y >= cone) {
          coneN++;
          coneHits++;
          roof = Math.min(roof, origin.y + t * d.y);
        }
        // Light off a sunlit surface the ray met (its face toward the probe)
        if (sunUp || keep) {
          const n = hit.normal;
          if (n.dot(d) > 0) n.negate();
          p.copy(d).multiplyScalar(t).add(origin).addScaledVector(n, 0.05);
          if (keep) probeHits.push(p.x, p.y, p.z, n.x, n.y, n.z, weights[i]);
          const cosSun = n.dot(sunDir);
          if (sunUp && cosSun > 0) {
            stats.rays++;
            if (occluder.nearestHit(p, sunDir, far * 1.5) === Infinity) bounce += cosSun * weights[i];
          }
        }
      }
      if (acrossBack > acrossTotal * PROBES.insideShare) {
        inside[k] = 1;
        stats.inside++;
        yield;
        continue;
      }
      const skyShare = skyUp / upper.length;
      // The lower hemisphere: the ground round the probe, lit about as much as the sky it sees
      for (let i = upper.length; i < dirs.length; i++) values[i] = skyShare;
      projectL1(dirs, values, weights, sh);
      const covered = smooth(PROBES.coverage[0], PROBES.coverage[1], coneHits / coneN);
      if (covered > 0) stats.covered++;
      const o = k * 4;
      data.a[o] = 1 + (sh[0] - 1) * covered;
      data.a[o + 1] = sh[1] * covered;
      data.a[o + 2] = sh[2] * covered;
      data.a[o + 3] = sh[3] * covered;
      data.b[o] = bounce * covered;
      data.b[o + 1] = covered > 0.01 && roof < Infinity ? roof : OPEN_ROOF_Y;
      data.b[o + 2] = covered * (1 - smooth(PROBES.lampSky[1], PROBES.lampSky[0], skyShare));
      if (keep) {
        recProbes.push(k);
        recCovered.push(covered);
        recStart.push(recHits.length / 7);
        for (let h = 0; h < probeHits.length; h++) recHits.push(probeHits[h]);
      }
      yield;
    }
  }
  if (keep) {
    recStart.push(recHits.length / 7);
    keep.record = {
      probes: Int32Array.from(recProbes),
      covered: Float64Array.from(recCovered),
      start: Int32Array.from(recStart),
      hits: Float64Array.from(recHits),
      inside: inside.slice(),
    };
  }
  yield* fillInsideProbes(layout, inside, data, false);
  return stats;
}

/**
 * Probes inside solids: their probed neighbours' average (two passes), or open sky. `inside` is used up (each cell
 * filled in is cleared). `bounceOnly`: only the bounce channel (a bounce re-bake: the rest stands from the bake).
 */
function* fillInsideProbes(layout: ProbeGridLayout, inside: Uint8Array, data: ProbeGridData, bounceOnly: boolean): Generator<void, void, void> {
  const { nx, nz, inCorridor } = layout;
  for (let pass = 0; pass < 2; pass++) {
    for (let k = 0; k < nx * nz; k++) {
      if ((k & 4095) === 4095) yield;
      if (!inside[k]) continue;
      const cx = k % nx, cz = (k - cx) / nx;
      let w = 0;
      const sum = [0, 0, 0, 0, 0, 0, 0, 0];
      let roof = OPEN_ROOF_Y;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const x = cx + dx, z = cz + dz;
          if (x < 0 || z < 0 || x >= nx || z >= nz) continue;
          const j = z * nx + x;
          if (j === k || inside[j] || !inCorridor[j]) continue;
          for (let c = 0; c < 4; c++) {
            sum[c] += data.a[j * 4 + c];
            sum[4 + c] += data.b[j * 4 + c];
          }
          roof = Math.min(roof, data.b[j * 4 + 1]);
          w++;
        }
      }
      if (w === 0 && pass === 0) continue;
      inside[k] = 0;
      if (w === 0) continue;
      if (bounceOnly) {
        data.b[k * 4] = sum[4] / w;
        continue;
      }
      for (let c = 0; c < 4; c++) {
        data.a[k * 4 + c] = sum[c] / w;
        data.b[k * 4 + c] = sum[4 + c] / w;
      }
      data.b[k * 4 + 1] = roof;
    }
  }
}

/**
 * The sun's bounce baked again for `sunDir` into `data.b`'s bounce channel, from a bake's record (BounceRecord): one
 * shadow ray per sunlit hit, no other ray. The same numbers a whole bake for that sun gives.
 */
export function rebakeBounce(record: BounceRecord, occluder: SegmentOccluder, sunDir: THREE.Vector3, layout: ProbeGridLayout, data: ProbeGridData): void {
  const steps = rebakeBounceSteps(record, occluder, sunDir, layout, data);
  while (!steps.next().done);
}

/** rebakeBounce a step at a time: one covered probe's shadow rays a step (yields), then the cells inside solids */
function* rebakeBounceSteps(record: BounceRecord, occluder: SegmentOccluder, sunDir: THREE.Vector3, layout: ProbeGridLayout, data: ProbeGridData): Generator<void, void, void> {
  const { probes, covered, start, hits } = record;
  const sunUp = sunDir.y > 0.02;
  const far = PROBES.rayM;
  const p = new THREE.Vector3();
  let rays = 0;
  for (let r = 0; r < probes.length; r++) {
    let bounce = 0;
    if (sunUp) {
      for (let h = start[r]; h < start[r + 1]; h++) {
        const o = h * 7;
        const cosSun = hits[o + 3] * sunDir.x + hits[o + 4] * sunDir.y + hits[o + 5] * sunDir.z;
        if (cosSun <= 0) continue;
        p.set(hits[o], hits[o + 1], hits[o + 2]);
        if (occluder.nearestHit(p, sunDir, far * 1.5) === Infinity) bounce += cosSun * hits[o + 6];
        // a few shadow rays a step (one through a dense street can take a fraction of a millisecond)
        if ((++rays & 3) === 0) yield;
      }
    }
    data.b[probes[r] * 4] = bounce * covered[r];
    yield;
  }
  yield* fillInsideProbes(layout, record.inside.slice(), data, true);
}

/**
 * The grid's values at a world point as the shaders read them (bilinear between cell centres, half a cell out along
 * the normal, the roof gate): the irradiance share for normal `n`, the lamps' share and the bounce share
 */
export function sampleProbeGrid(layout: ProbeGridLayout, data: ProbeGridData, pos: THREE.Vector3, n: THREE.Vector3): { vis: number; lamp: number; bounce: number; roofY: number } {
  const { minX, minZ, cellM, nx, nz } = layout;
  const u = (pos.x + n.x * cellM * 0.5 - minX) / cellM - 0.5;
  const v = (pos.z + n.z * cellM * 0.5 - minZ) / cellM - 0.5;
  const x0 = Math.max(0, Math.min(nx - 1, Math.floor(u))), z0 = Math.max(0, Math.min(nz - 1, Math.floor(v)));
  const x1 = Math.min(nx - 1, x0 + 1), z1 = Math.min(nz - 1, z0 + 1);
  const fx = Math.min(1, Math.max(0, u - x0)), fz = Math.min(1, Math.max(0, v - z0));
  const a = [0, 0, 0, 0];
  const b = [0, 0, 0, 0];
  const corners: [number, number][] = [
    [z0 * nx + x0, (1 - fx) * (1 - fz)],
    [z0 * nx + x1, fx * (1 - fz)],
    [z1 * nx + x0, (1 - fx) * fz],
    [z1 * nx + x1, fx * fz],
  ];
  for (const [k, w] of corners) {
    for (let c = 0; c < 4; c++) {
      a[c] += data.a[k * 4 + c] * w;
      b[c] += data.b[k * 4 + c] * w;
    }
  }
  const gate = 1 - smooth(b[1] + PROBES.roofGateM[0], b[1] + PROBES.roofGateM[1], pos.y);
  const vis = 1 + (evalL1(a, n) - 1) * gate;
  return { vis, lamp: b[2] * gate, bounce: b[0] * gate, roofY: b[1] };
}

// --- The grid on the materials -----------------------------------------------------------------------------------

/** The uniforms both renderers read (WebGL's patch and WebGPU's twin share these `{ value }` objects) */
export interface ProbeGridUniforms {
  uLcProbeA: { value: THREE.DataTexture };
  uLcProbeB: { value: THREE.DataTexture };
  /** minX, minZ, 1 / (nx cell), 1 / (nz cell) */
  uLcProbeBox: { value: THREE.Vector4 };
  uLcProbeCell: { value: number };
  /** 0..1: the fade-in once baked, times the rung */
  uLcProbeStrength: { value: number };
  /** The lamps' irradiance (colour times strength) */
  uLcProbeLamp: { value: THREE.Color };
  /** The sun's irradiance times the bounce albedo */
  uLcProbeSun: { value: THREE.Color };
}

const fragmentPatches = (car: boolean): readonly ShaderPatch[] => [
  [
    "#include <common>",
    "#include <common>\nuniform sampler2D uLcProbeA;\nuniform sampler2D uLcProbeB;\nuniform vec4 uLcProbeBox;\nuniform float uLcProbeCell;\nuniform float uLcProbeStrength;\nuniform vec3 uLcProbeLamp;\nuniform vec3 uLcProbeSun;",
  ],
  [
    "#include <lights_fragment_maps>",
    /* glsl */ `#include <lights_fragment_maps>
#if defined( RE_IndirectDiffuse )
	if ( uLcProbeStrength > 0.0 ) {
		vec3 lcPw = ( ( vec4( geometryPosition, 1.0 ) - viewMatrix[ 3 ] ) * viewMatrix ).xyz;
		vec3 lcPn = inverseTransformDirection( geometryNormal, viewMatrix );
		vec2 lcPuv = ( lcPw.xz + lcPn.xz * ( 0.5 * uLcProbeCell ) - uLcProbeBox.xy ) * uLcProbeBox.zw;
		vec4 lcPa = texture2D( uLcProbeA, lcPuv );
		vec4 lcPb = texture2D( uLcProbeB, lcPuv );
		float lcPin = step( 0.0, lcPuv.x ) * step( lcPuv.x, 1.0 ) * step( 0.0, lcPuv.y ) * step( lcPuv.y, 1.0 );
		float lcPg = uLcProbeStrength * lcPin * ( 1.0 - smoothstep( lcPb.y + ${PROBES.roofGateM[0].toFixed(2)}, lcPb.y + ${PROBES.roofGateM[1].toFixed(2)}, lcPw.y ) );
		float lcPvis = mix( 1.0, clamp( lcPa.x + dot( lcPa.yzw, lcPn ), 0.0, 1.0 ), lcPg );
		irradiance *= lcPvis;
		${
      car
        ? "// A car's reflections come from the live probe round the player's car (car-reflection-probe.ts): already local"
        : /* glsl */ `#if defined( RE_IndirectSpecular )
			iblIrradiance *= lcPvis;
			vec3 lcPr = inverseTransformDirection( reflect( - geometryViewDir, geometryNormal ), viewMatrix );
			float lcPvr = mix( 1.0, clamp( lcPa.x + 1.5 * dot( lcPa.yzw, lcPr ), 0.0, 1.0 ), lcPg );
			radiance *= lcPvr;
			#ifdef USE_CLEARCOAT
				clearcoatRadiance *= lcPvr;
			#endif
		#endif`
    }
		irradiance += lcPg * ( lcPb.z * ( 0.7 + 0.3 * lcPn.y ) * uLcProbeLamp + 2.0 * lcPb.x * uLcProbeSun );
	}
#endif`,
  ],
];

const patched = new WeakSet<THREE.Material>();

/** Puts the grid on a lit material (MeshStandardMaterial and up); `car`: its reflections are the live probe's */
export function installProbeGrid(material: THREE.Material, uniforms: ProbeGridUniforms, car = false): boolean {
  const std = material as THREE.MeshStandardMaterial;
  if (!std.isMeshStandardMaterial || patched.has(material)) return false;
  patched.add(material);
  // A copy made with its source's hooks (cloneWithHooks) carries the patch, its key and its nodes already: wrapped again
  // its key changed (a second build of the material mid-race) and its WebGPU node patch ran on it twice
  if (material.customProgramCacheKey().includes("|probe-grid")) return false;
  const prev = material.onBeforeCompile;
  const prevKey = material.customProgramCacheKey.bind(material);
  const patches = fragmentPatches(car);
  material.onBeforeCompile = (shader, renderer) => {
    prev.call(material, shader, renderer);
    Object.assign(shader.uniforms, uniforms);
    // A clone of a patched material (a car's rim per car) carries the patch in `prev` already: twice would declare the
    // grid's uniforms twice and the program would not compile
    if (shader.fragmentShader.includes("uniform sampler2D uLcProbeA;")) return;
    shader.fragmentShader = patchShader(shader.fragmentShader, patches, `${material.name} probe grid`);
  };
  material.customProgramCacheKey = () => `${prevKey()}|probe-grid${car ? "-car" : ""}`;
  material.needsUpdate = true;
  applyNodePatch("probe-grid", material, uniforms, car);
  return true;
}

/** Floats to half floats */
export function toHalfArray(data: Float32Array): Uint16Array {
  const half = new Uint16Array(data.length);
  for (let i = 0; i < data.length; i++) half[i] = THREE.DataUtils.toHalfFloat(data[i]);
  return half;
}

/** A bake's input, as posted to the worker (typed arrays only) */
export interface ProbeBakeJob {
  layout: ProbeGridLayout;
  /** Plain meshes' opaque triangles, world space, 9 floats each */
  tris: Float32Array;
  /** Instanced meshes: each shape's triangles once (its own space) and its instances' world matrices (16 floats each) */
  shapes: { tris: Float32Array; matrices: Float32Array }[];
  groundY: Float32Array;
  /** Unit vector toward the sun */
  sun: [number, number, number];
}

export interface ProbeBakeResult {
  a: Float32Array;
  b: Float32Array;
  aHalf: Uint16Array;
  bHalf: Uint16Array;
  stats: ProbeBakeStats;
  /** ms the bake took where it ran */
  ms: number;
}

/** What a bake leaves for bounce re-bakes (runProbeBake's `keep`) */
export interface BounceBaker {
  occluder: SegmentOccluder;
  record: BounceRecord;
  layout: ProbeGridLayout;
  data: ProbeGridData;
}

/**
 * Runs a prepared bake: indexes the triangles, bakes every probe (yielding often), and packs the textures' data.
 * `keep`: receives what a bounce re-bake for another sun needs (bounceFor).
 */
export function* runProbeBake(job: ProbeBakeJob, keep?: { baker?: BounceBaker }): Generator<void, ProbeBakeResult, void> {
  const t0 = performance.now();
  const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const meshes: THREE.Object3D[] = [];
  if (job.tris.length >= 9) {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(job.tris, 3));
    meshes.push(new THREE.Mesh(geom, material));
  }
  const m = new THREE.Matrix4();
  for (const shape of job.shapes) {
    if (shape.tris.length < 9) continue;
    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(shape.tris, 3));
    const count = shape.matrices.length / 16;
    const inst = new THREE.InstancedMesh(geom, material, count);
    for (let i = 0; i < count; i++) inst.setMatrixAt(i, m.fromArray(shape.matrices, i * 16));
    meshes.push(inst);
  }
  for (const mesh of meshes) mesh.updateMatrixWorld(true);
  const occluder = new SegmentOccluder();
  const build = occluder.build(meshes);
  while (!build.next().done) yield;
  const data = openGridData(job.layout);
  const sunDir = new THREE.Vector3(...job.sun).normalize();
  const kept: { record?: BounceRecord } = {};
  const bake = bakeProbeGrid({ layout: job.layout, occluder, sunDir, groundY: job.groundY }, data, keep ? kept : undefined);
  let step = bake.next();
  while (!step.done) {
    yield;
    step = bake.next();
  }
  // (its own copy of the data: the result's arrays are handed over)
  if (keep && kept.record) keep.baker = { occluder, record: kept.record, layout: job.layout, data: { a: data.a.slice(), b: data.b.slice() } };
  const aHalf = toHalfArray(data.a);
  yield;
  const bHalf = toHalfArray(data.b);
  return { a: data.a, b: data.b, aHalf, bHalf, stats: step.value, ms: performance.now() - t0 };
}

/** A re-bake of the bounce for `sun` (unit vector toward it): the bounce channel of every cell, nx * nz */
export function bounceFor(baker: BounceBaker, sun: [number, number, number]): Float32Array {
  const steps = bounceSteps(baker, sun);
  let r = steps.next();
  while (!r.done) r = steps.next();
  return r.value;
}

/** bounceFor a step at a time (the re-bake on this thread, where no worker could start) */
export function* bounceSteps(baker: BounceBaker, sun: [number, number, number]): Generator<void, Float32Array, void> {
  yield* rebakeBounceSteps(baker.record, baker.occluder, new THREE.Vector3(...sun).normalize(), baker.layout, baker.data);
  const n = baker.layout.nx * baker.layout.nz;
  const out = new Float32Array(n);
  for (let k = 0; k < n; k++) out[k] = baker.data.b[k * 4];
  return out;
}

/** Messages to the bake worker: the bake, then (`keep`) bounce re-bakes for another sun */
export type ProbeWorkerRequest = { kind: "bake"; job: ProbeBakeJob; keep: boolean } | { kind: "bounce"; sun: [number, number, number] };
export type ProbeWorkerReply =
  | ({ kind: "bake" } & ProbeBakeResult)
  | { kind: "bounce"; bounce: Float32Array; sun: [number, number, number]; ms: number }
  | { kind: "error"; error: string };
