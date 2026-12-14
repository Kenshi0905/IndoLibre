import * as THREE from "three";

/**
 * A headlight's glow mask drawn from the lamp mesh itself: the UV islands (the pieces its texture is unwrapped in) that
 * a car names as its lit parts, by a point inside each, each at its own strength. For a model whose lamp texture says
 * nothing about what glows: one atlas for housing, reflector and light guide, or an emissive map that covers only the
 * tail lamps. A light guide or a projector lens is one island; the housing around it is others.
 *
 * Built once per lamp geometry and island list, on a canvas the colour texture's size (at most `MAX_SIZE`).
 */

/** One lit part: a UV point inside it (the colour texture's, 0-1 from the top left, as glTF stores it) and its glow 0-1 */
export type LampIsland = readonly [u: number, v: number, glow?: number];

/** The triangles of one lamp mesh drawn in the lamp material (a whole geometry, or one of its groups) */
export interface LampIslandSource {
  geometry: THREE.BufferGeometry;
  /** The geometry group's material index when the mesh draws several materials, else null */
  materialIndex: number | null;
}

const MAX_SIZE = 1024;
const DEFAULT_SIZE = 512;
/** UV vertices this close (in 1/4096ths) are one: the islands are joined through them */
const UV_QUANT = 4096;

const cache = new WeakMap<THREE.BufferGeometry, Map<string, THREE.Texture | null>>();

/** The triangles (vertex indices) of a source, within its group when it has one */
function trianglesOf(src: LampIslandSource): number[] {
  const g = src.geometry;
  const index = g.getIndex();
  const count = index ? index.count : (g.getAttribute("position")?.count ?? 0);
  let start = 0;
  let end = count;
  if (src.materialIndex !== null && g.groups.length > 0) {
    const ranges = g.groups.filter((gr) => gr.materialIndex === src.materialIndex);
    if (ranges.length === 0) return [];
    const out: number[] = [];
    for (const r of ranges) {
      const s = Math.max(0, r.start);
      const e = Math.min(count, r.start + r.count);
      for (let i = s; i < e; i++) out.push(index ? index.getX(i) : i);
    }
    return out;
  }
  const out: number[] = new Array(end - start);
  for (let i = start; i < end; i++) out[i - start] = index ? index.getX(i) : i;
  return out;
}

const insideTri = (px: number, py: number, ax: number, ay: number, bx: number, by: number, cx: number, cy: number): boolean => {
  // Degenerate (zero-area) UV triangles never contain a point
  const area2 = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
  if (Math.abs(area2) <= 1e-12) return false;
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const neg = d1 < 0 || d2 < 0 || d3 < 0;
  const pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
};

/**
 * Each triangle's glow (-1: not lit) for triangles given by their UVs (`us`/`vs`, three per triangle): the islands they
 * join into through shared UV vertices, lit where `islands` names a point inside one
 */
export function islandGlowPerTriangle(us: ArrayLike<number>, vs: ArrayLike<number>, islands: readonly LampIsland[]): Float32Array {
  const triCount = Math.floor(us.length / 3);
  const parent = new Int32Array(triCount);
  for (let t = 0; t < triCount; t++) parent[t] = t;
  const find = (a: number): number => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  const firstAt = new Map<number, number>();
  for (let i = 0; i < triCount * 3; i++) {
    const k = Math.round(us[i] * UV_QUANT) * 1e6 + Math.round(vs[i] * UV_QUANT);
    const t = (i / 3) | 0;
    const seen = firstAt.get(k);
    if (seen === undefined) firstAt.set(k, t);
    else {
      const a = find(seen);
      const b = find(t);
      if (a !== b) parent[a] = b;
    }
  }
  const glowOf = new Map<number, number>();
  for (const [u, v, glow = 1] of islands) {
    for (let t = 0; t < triCount; t++) {
      const i = t * 3;
      // As unwrapped, or shifted into 0-1 by its integer UV tile as the canvas draws it: a triangle in another tile
      // matches shifted, one that straddles a tile edge or sits a float's noise under 0 still matches as it is
      const ox = Math.floor(Math.min(us[i], us[i + 1], us[i + 2]));
      const oy = Math.floor(Math.min(vs[i], vs[i + 1], vs[i + 2]));
      const inside =
        insideTri(u, v, us[i], vs[i], us[i + 1], vs[i + 1], us[i + 2], vs[i + 2]) ||
        ((ox !== 0 || oy !== 0) && insideTri(u, v, us[i] - ox, vs[i] - oy, us[i + 1] - ox, vs[i + 1] - oy, us[i + 2] - ox, vs[i + 2] - oy));
      if (inside) {
        const r = find(t);
        glowOf.set(r, Math.max(glowOf.get(r) ?? 0, glow));
      }
    }
  }
  const out = new Float32Array(triCount).fill(-1);
  if (glowOf.size === 0) return out;
  for (let t = 0; t < triCount; t++) out[t] = glowOf.get(find(t)) ?? -1;
  return out;
}

/**
 * The glow mask for the lamp material drawn by `sources` (sampled with `map`'s UV channel and wrap), lighting the
 * islands `islands` name; null when none of them lies on these meshes (or there is no canvas)
 */
export function lampIslandMask(sources: readonly LampIslandSource[], islands: readonly LampIsland[], map: THREE.Texture | null): THREE.Texture | null {
  if (sources.length === 0 || islands.length === 0 || typeof document === "undefined") return null;
  const channel = map?.channel ?? 0;
  const image = map?.image as { width?: number; height?: number } | undefined;
  const size = Math.min(MAX_SIZE, Math.max(64, image?.width ?? DEFAULT_SIZE));
  const key = `${channel}:${size}:${islands.map((i) => i.join(",")).join(";")}:${sources.map((s) => `${s.geometry.uuid}/${s.materialIndex}`).join(",")}`;
  const perGeo = cache.get(sources[0].geometry) ?? new Map<string, THREE.Texture | null>();
  cache.set(sources[0].geometry, perGeo);
  if (perGeo.has(key)) return perGeo.get(key) ?? null;

  // Every triangle's UVs, from all the meshes, and the islands they join into
  const us: number[] = [];
  const vs: number[] = [];
  for (const src of sources) {
    const uv = src.geometry.getAttribute(channel === 0 ? "uv" : `uv${channel}`);
    if (!uv) continue;
    for (const vi of trianglesOf(src)) {
      us.push(uv.getX(vi));
      vs.push(uv.getY(vi));
    }
  }
  const glowOf = islandGlowPerTriangle(us, vs, islands);
  const triCount = glowOf.length;
  let out: THREE.Texture | null = null;
  if (glowOf.some((g) => g >= 0)) {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, size, size);
      ctx.lineJoin = "round";
      // Each island filled, its edge stroked a texel wide so the seams to its neighbours don't show a dark line
      for (let t = 0; t < triCount; t++) {
        const glow = glowOf[t];
        if (glow < 0) continue;
        const i = t * 3;
        const level = Math.round(255 * Math.min(1, Math.max(0, glow)));
        ctx.fillStyle = ctx.strokeStyle = `rgb(${level},${level},${level})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        // Within the texture's 0-1 (a repeating UV lands in the same texels)
        const ox = Math.floor(Math.min(us[i], us[i + 1], us[i + 2]));
        const oy = Math.floor(Math.min(vs[i], vs[i + 1], vs[i + 2]));
        ctx.moveTo((us[i] - ox) * size, (vs[i] - oy) * size);
        ctx.lineTo((us[i + 1] - ox) * size, (vs[i + 1] - oy) * size);
        ctx.lineTo((us[i + 2] - ox) * size, (vs[i + 2] - oy) * size);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
      const tex = new THREE.CanvasTexture(canvas);
      // Drawn in the mesh's own UVs: glTF's top-left origin, no texture transform
      tex.flipY = false;
      tex.channel = channel;
      tex.wrapS = map?.wrapS ?? THREE.RepeatWrapping;
      tex.wrapT = map?.wrapT ?? THREE.RepeatWrapping;
      tex.colorSpace = THREE.NoColorSpace;
      tex.needsUpdate = true;
      out = tex;
    }
  }
  perGeo.set(key, out);
  return out;
}
