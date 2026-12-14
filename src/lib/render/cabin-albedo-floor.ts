import * as THREE from "three";

/**
 * An AC port's cabin trim, darker than anything real, lifted to real black.
 *
 * AC lights its materials in gamma space, where a texture at a few percent still shows its grain under a cabin's
 * high ambient (ksAmbient up to 1.0); several mods paint their cabins that way, an ambient-occlusion map times a
 * carbon or leather detail (the Zonda C12R's tex_int_full_ao). Under physically based light the same texels reflect
 * 0.1-0.8 % of it, below black velvet: the Scirocco's, Zonda's, Chaparrals' and M6 GT3's cabins read as holes. Real
 * black plastic, leather, carbon and cloth reflect 2-5 %. A cabin material's colour is raised, by one factor for the
 * whole material (its grain and baked occlusion keep their contrast), until its median texel reaches `FLOOR` or its
 * open surface (the brightest tenth of its texels) reaches `OPEN_CEILING`, whichever comes first, never past
 * `MAX_ALBEDO` at its brightest texels nor by more than `MAX_GAIN`. The occlusion baked into these textures darkens
 * most of their texels: the median alone lifted the Scirocco's dash, mostly creases, to 13 % on its flat top (a light
 * grey); the open surface alone left the M6 GT3's and Chaparrals' creased cabins as they were.
 *
 * The texels are the ones the material's triangles cover (an atlas shared by a whole cabin, the M6 GT3's, holds
 * other parts' bright labels), read from the texture at `MEASURE_PX`.
 */

/** The linear albedo a cabin material's median texel is raised to: real black trim's, at its dark end */
export const CABIN_ALBEDO_FLOOR = 0.02;
/** Its open surface (90th percentile texel) is never raised past this: a dark grey plastic's */
export const OPEN_CEILING = 0.06;
/** The brightest texels (99th percentile) are never raised past this (a label stays a label, not a lamp) */
const MAX_ALBEDO = 0.8;
const MAX_GAIN = 32;
/** sRGB luminance (0-255) under which a texel is unused atlas background, when there is no coverage to say */
const BACKGROUND_SRGB = 1.5;
/** The size a texture is measured at */
export const MEASURE_PX = 128;

/** The material's texels: linear luminance at the median, the 90th percentile (its open surface) and the 99th */
export interface AlbedoStats {
  median: number;
  p90: number;
  p99: number;
}

const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const LINEAR = Float32Array.from({ length: 256 }, (_, i) => toLinear(i / 255));

/**
 * The linear luminance statistics of sRGB RGBA bytes over the texels `mask` marks (non-zero); without one, over the
 * texels above an atlas's black background (or all of them when nearly none are: a texture that is all near-black is
 * the material). Transparent texels never count; null with none left
 */
export function albedoStats(rgba: ArrayLike<number>, mask?: ArrayLike<number> | null): AlbedoStats | null {
  const all: number[] = [];
  const used: number[] = [];
  for (let i = 0, t = 0; i + 3 < rgba.length; i += 4, t++) {
    if (rgba[i + 3] < 8 || (mask && !mask[t])) continue;
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const lum = 0.2126 * LINEAR[r] + 0.7152 * LINEAR[g] + 0.0722 * LINEAR[b];
    all.push(lum);
    if (mask || 0.2126 * r + 0.7152 * g + 0.0722 * b > BACKGROUND_SRGB) used.push(lum);
  }
  if (all.length === 0) return null;
  const pick = used.length >= all.length * 0.02 ? used : all;
  pick.sort((a, b) => a - b);
  const at = (q: number) => pick[Math.min(pick.length - 1, Math.floor(q * pick.length))];
  return { median: at(0.5), p90: at(0.9), p99: at(0.99) };
}

/**
 * Marks in `mask` (size x size, row 0 at v = 0) the texels the triangles given by their UVs (`us`/`vs`, three per
 * triangle) cover, at least the texel under each corner (a sliver still counts). A triangle repeating the texture
 * (wider than one tile) covers it all
 */
export function rasterizeUvCoverage(size: number, us: ArrayLike<number>, vs: ArrayLike<number>, mask: Uint8Array): void {
  const texel = (u: number, v: number) => {
    const x = Math.min(size - 1, Math.max(0, Math.floor((u - Math.floor(u)) * size)));
    const y = Math.min(size - 1, Math.max(0, Math.floor((v - Math.floor(v)) * size)));
    mask[y * size + x] = 1;
  };
  for (let i = 0; i + 2 < us.length; i += 3) {
    const minU = Math.min(us[i], us[i + 1], us[i + 2]);
    const minV = Math.min(vs[i], vs[i + 1], vs[i + 2]);
    const maxU = Math.max(us[i], us[i + 1], us[i + 2]);
    const maxV = Math.max(vs[i], vs[i + 1], vs[i + 2]);
    if (!(Number.isFinite(minU) && Number.isFinite(minV) && Number.isFinite(maxU) && Number.isFinite(maxV))) continue;
    if (maxU - minU > 1 + 1e-6 || maxV - minV > 1 + 1e-6) {
      mask.fill(1);
      return;
    }
    // Into the texture's 0-1 by the triangle's own whole tile, in texels
    const ou = Math.floor(minU);
    const ov = Math.floor(minV);
    const ax = (us[i] - ou) * size;
    const ay = (vs[i] - ov) * size;
    const bx = (us[i + 1] - ou) * size;
    const by = (vs[i + 1] - ov) * size;
    const cx = (us[i + 2] - ou) * size;
    const cy = (vs[i + 2] - ov) * size;
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (area !== 0) {
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
      const x1 = Math.min(2 * size - 1, Math.ceil(Math.max(ax, bx, cx)));
      const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy)));
      const y1 = Math.min(2 * size - 1, Math.ceil(Math.max(ay, by, cy)));
      for (let y = y0; y <= y1; y++) {
        const py = y + 0.5;
        for (let x = x0; x <= x1; x++) {
          const px = x + 0.5;
          const w0 = (bx - px) * (cy - py) - (cx - px) * (by - py);
          const w1 = (cx - px) * (ay - py) - (ax - px) * (cy - py);
          const w2 = (ax - px) * (by - py) - (bx - px) * (ay - py);
          if ((w0 >= 0 && w1 >= 0 && w2 >= 0) || (w0 <= 0 && w1 <= 0 && w2 <= 0)) mask[(y % size) * size + (x % size)] = 1;
        }
      }
    }
    texel(us[i], vs[i]);
    texel(us[i + 1], vs[i + 1]);
    texel(us[i + 2], vs[i + 2]);
  }
}

/**
 * The factor a cabin material's colour is multiplied by (`colorLum`: the colour factor's luminance, `colorMax` its
 * largest channel): 1 when its median texel is at the floor or its open surface at the ceiling already; else until
 * the first of them reaches its mark, within `MAX_ALBEDO` at the brightest texels and `MAX_GAIN`
 */
export function cabinAlbedoGain(stats: AlbedoStats, colorLum: number, colorMax: number): number {
  const median = stats.median * colorLum;
  const open = stats.p90 * colorLum;
  if (!(median >= 0) || !(open >= 0) || median >= CABIN_ALBEDO_FLOOR || open >= OPEN_CEILING) return 1;
  const toFloor = CABIN_ALBEDO_FLOOR / Math.max(median, 1e-6);
  const toCeiling = OPEN_CEILING / Math.max(open, 1e-6);
  const room = MAX_ALBEDO / Math.max(stats.p99 * colorMax, 1e-6);
  return Math.max(1, Math.min(toFloor, toCeiling, room, MAX_GAIN));
}

const texelCache = new WeakMap<object, Uint8ClampedArray | null>();

/** A loaded texture's texels at MEASURE_PX (row 0 at v = 0), read once per image on a small canvas; null when unreadable */
function textureTexels(tex: THREE.Texture): Uint8ClampedArray | null {
  const image = tex.image as (CanvasImageSource & { width?: number; height?: number }) | null | undefined;
  if (!image || typeof document === "undefined" || !(Number(image.width) > 0) || !(Number(image.height) > 0)) return null;
  const cached = texelCache.get(image);
  if (cached !== undefined) return cached;
  let data: Uint8ClampedArray | null = null;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = MEASURE_PX;
    canvas.height = MEASURE_PX;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (ctx) {
      ctx.imageSmoothingQuality = "high";
      // A texture three flips on upload has v = 0 at the image's bottom row: drawn upside down, row 0 is v = 0 again
      if (tex.flipY) {
        ctx.translate(0, MEASURE_PX);
        ctx.scale(1, -1);
      }
      ctx.drawImage(image, 0, 0, MEASURE_PX, MEASURE_PX);
      data = ctx.getImageData(0, 0, MEASURE_PX, MEASURE_PX).data;
    }
  } catch {
    data = null;
  }
  texelCache.set(image, data);
  return data;
}

/** The triangles' UVs, in the map's channel and through its transform, of every mesh drawing `mat` */
function coverageOf(meshes: readonly { geometry: THREE.BufferGeometry; materialIndex: number | null }[], map: THREE.Texture): Uint8Array {
  const mask = new Uint8Array(MEASURE_PX * MEASURE_PX);
  const channel = map.channel ?? 0;
  if (map.matrixAutoUpdate) map.updateMatrix();
  const m = map.matrix.elements;
  const us: number[] = [];
  const vs: number[] = [];
  for (const { geometry, materialIndex } of meshes) {
    const uv = geometry.getAttribute(channel === 0 ? "uv" : `uv${channel}`);
    if (!uv) continue;
    const index = geometry.getIndex();
    const count = index ? index.count : uv.count;
    const ranges = materialIndex !== null && geometry.groups.length > 0 ? geometry.groups.filter((g) => g.materialIndex === materialIndex) : [{ start: 0, count }];
    for (const r of ranges) {
      const end = Math.min(count, r.start + r.count);
      for (let i = Math.max(0, r.start); i < end; i++) {
        const vi = index ? index.getX(i) : i;
        const u = uv.getX(vi);
        const v = uv.getY(vi);
        // three's uv transform (Matrix3, column-major): offset, repeat, rotation
        us.push(m[0] * u + m[3] * v + m[6]);
        vs.push(m[1] * u + m[4] * v + m[7]);
      }
    }
  }
  rasterizeUvCoverage(MEASURE_PX, us, vs, mask);
  return mask;
}

/**
 * Raises to real black every material under `root` that `isTrim` takes for cabin trim and whose texels (where its
 * triangles cover its colour texture) or plain colour are darker; the materials raised and their factors
 */
export function liftCabinTrim(root: THREE.Object3D, isTrim: (m: THREE.Material) => boolean): Map<THREE.MeshStandardMaterial, number> {
  const users = new Map<THREE.MeshStandardMaterial, { geometry: THREE.BufferGeometry; materialIndex: number | null }[]>();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    mats.forEach((mat, i) => {
      const std = mat as THREE.MeshStandardMaterial;
      if (!std?.isMeshStandardMaterial || !isTrim(std)) return;
      const list = users.get(std) ?? [];
      list.push({ geometry: mesh.geometry, materialIndex: Array.isArray(mesh.material) ? i : null });
      users.set(std, list);
    });
  });
  const lifted = new Map<THREE.MeshStandardMaterial, number>();
  for (const [std, meshes] of users) {
    const c = std.color;
    const colorMax = Math.max(c.r, c.g, c.b);
    if (!(colorMax > 0)) continue;
    let stats: AlbedoStats | null = { median: 1, p90: 1, p99: 1 };
    if (std.map) {
      const texels = textureTexels(std.map);
      if (!texels) continue;
      const mask = coverageOf(meshes, std.map);
      stats = albedoStats(texels, mask) ?? albedoStats(texels);
    }
    if (!stats) continue;
    const gain = cabinAlbedoGain(stats, 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b, colorMax);
    if (gain > 1) {
      c.multiplyScalar(gain);
      lifted.set(std, gain);
    }
  }
  return lifted;
}
