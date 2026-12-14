import * as THREE from "three";
import { simplifyIndices } from "./car-lod";
import { applyNodePatch } from "./node-patches";
import { poolLiveryOf, type LiveryTap } from "./pool-livery";
import { patchShader, type ShaderPatch } from "./shader-patch";

/*
 * The AI cars' far level: one mesh, one material, one instanced draw for every far car of a model (the pool draws a
 * near car by part, ~60 draws per model; opponent-instanced-pool.ts). Baked at load from a car of the model as it
 * stands (its visible parts merged into the car's frame, then simplified in the LOD worker), with no files of its own.
 *
 * Colour: each far vertex keeps where it came from (part and material). Each car gets a row of a small texture with
 * its own colour at every far vertex, filled from its own materials: base colour x the map's mean colour x vertex
 * colour and baked occlusion, and on a painted zone the livery's atlas where the painter's projection puts the
 * vertex (pool-livery.ts `project`), so a livery the player paints keeps its main colours at distance. The vertex
 * reads its colour from its car's row (instance value) by its own index.
 * Roughness and metalness per vertex from the model's materials. The car's dirt and the circuit lamps' light come
 * per instance as for every pooled part (car-surface.ts, car-lamp-light.ts).
 *
 * Handover: a car fades onto it by its size on screen. In between both are drawn, the far level drawn a hair nearer
 * (polygon offset) through a screen-door dither that grows with the fade, so when the parts go it already covers
 * them. Only this material dithers: the parts' materials are untouched.
 *
 * Lamp lenses (each car's own copies, car-headlights.ts) glow on it as the car's lamps do: a lens is baked in like the
 * rest (opaque: it is the car's outer surface there), its vertices carry the model's lamp slot and the emissive map's
 * brightness at the vertex (its row's alpha: 1 + slot + 8 x brightness in 31 steps), the slot its lamp's colour lit
 * (uLcFarGlow, and front or rear), and each car brings its rear and front lamps' level per instance (tail, brake,
 * headlights). Without it the lenses were left out (see-through)
 * and the far level's body behind them came a hair nearer through the dither: at night the handover punched a moving
 * dark pattern into the lit lamps for a frame or two, and a car on its far level had dark lamps (only the flares).
 */

/** Lamp slots per model (lens surfaces past these are baked as plain surfaces) */
const MAX_GLOW = 8;

/** A car's lamp lens: its own copy of a lamp material, lit by the car's lamps (car-headlights.ts) */
export function isLampLens(material: THREE.Material | null | undefined): boolean {
  return material?.userData?.__headlightClone === true;
}

/** A lens's lamp ("front" or "rear") and its emissive colour lit (sRGB hex), as car-headlights.ts gives them */
export function lampOf(material: THREE.Material): { side: "front" | "rear"; lit: number } | null {
  const u = material.userData;
  if (u?.__headlightClone !== true || (u.__lampSide !== "front" && u.__lampSide !== "rear")) return null;
  return { side: u.__lampSide, lit: typeof u.__lampLit === "number" ? u.__lampLit : 0xffffff };
}

const _lit = new THREE.Color();
/**
 * A lens's level now against its colour lit (emissive x intensity over the lit colour's brightest channel): the
 * far level's per-instance glow for its lamp
 */
export function lensLevel(material: THREE.MeshStandardMaterial, lit: number): number {
  const e = material.emissive;
  if (!e) return 0;
  _lit.setHex(lit);
  const top = Math.max(_lit.r, _lit.g, _lit.b, 1e-4);
  return (material.emissiveIntensity ?? 1) * (Math.max(e.r, e.g, e.b) / top);
}

/** Colour texture: 4096 wide, two rows per car, 32 cars per model */
const TEX_W = 4096;
const ROWS_PER_CAR = 2;
const MAX_CARS = 32;
/** Far vertices at most (two rows of the texture) */
const MAX_VERTS = TEX_W * ROWS_PER_CAR;
/** Simplification target (triangles) and error (share of the car's size) */
const TARGET_TRIS = 5000;
const TARGET_ERROR = 0.02;
const RETRY_ERROR = 0.06;
/** Side of the thumbnail a livery atlas is sampled from */
const THUMB = 256;
/** Rows (re)filled per frame at most, and how often a car's materials are checked for a repaint (ms) */
const FILLS_PER_FRAME = 2;
const CHECK_MS = 500;

/** One merged surface: a part (index in the car's poolable meshes) and a material of it */
interface Source {
  part: number;
  slot: number;
  painted: boolean;
  /** Its lamp slot (1..MAX_GLOW, uLcFarGlow's index + 1), 0 for none */
  lamp: number;
}

let nextModelId = 1;
const attrIds = new WeakMap<object, number>();
let nextAttrId = 1;

function attrId(attr: object): number {
  let id = attrIds.get(attr);
  if (id === undefined) attrIds.set(attr, (id = nextAttrId++));
  return id;
}

/** The far level's key for a car's poolable meshes: the same model shares vertex buffers (LOD levels too) */
export function farModelKey(meshes: readonly THREE.Mesh[]): string {
  let key = "";
  for (const m of meshes) {
    const pos = m.geometry.getAttribute("position") as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined;
    key += `${pos ? attrId((pos as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute ? (pos as THREE.InterleavedBufferAttribute).data : pos) : 0}.`;
  }
  return key;
}

// --- Colour helpers ---------------------------------------------------------------------------------------------

const SRGB_TO_LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
function linearToSrgbByte(v: number): number {
  const c = v <= 0 ? 0 : v >= 1 ? 1 : v;
  const s = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(s * 255);
}

type Drawable = CanvasImageSource & { width: number; height: number };
function drawableOf(tex: THREE.Texture | null | undefined): Drawable | null {
  if (!tex || (tex as THREE.CompressedTexture).isCompressedTexture || (tex as THREE.DataTexture).isDataTexture) return null;
  const img = tex.image as Drawable | undefined;
  if (!img || !(img.width > 0) || !(img.height > 0)) return null;
  const ok =
    (typeof HTMLImageElement !== "undefined" && img instanceof HTMLImageElement && img.complete) ||
    (typeof HTMLCanvasElement !== "undefined" && img instanceof HTMLCanvasElement) ||
    (typeof ImageBitmap !== "undefined" && img instanceof ImageBitmap) ||
    (typeof OffscreenCanvas !== "undefined" && img instanceof OffscreenCanvas);
  return ok ? img : null;
}

let scratch: CanvasRenderingContext2D | null = null;
function scratchCtx(size: number): CanvasRenderingContext2D | null {
  if (typeof document === "undefined") return null;
  if (!scratch) {
    const c = document.createElement("canvas");
    scratch = c.getContext("2d", { willReadFrequently: true });
  }
  if (scratch && scratch.canvas.width !== size) {
    scratch.canvas.width = size;
    scratch.canvas.height = size;
  }
  return scratch;
}

/** A texture's image read back small (sRGB bytes), refreshed when its version moves on */
const thumbs = new WeakMap<THREE.Texture, { version: number; data: Uint8ClampedArray }>();
function thumbOf(tex: THREE.Texture): Uint8ClampedArray | null {
  const known = thumbs.get(tex);
  if (known && known.version === tex.version) return known.data;
  const img = drawableOf(tex);
  const ctx = img ? scratchCtx(THUMB) : null;
  if (!img || !ctx) return null;
  try {
    ctx.clearRect(0, 0, THUMB, THUMB);
    ctx.drawImage(img, 0, 0, THUMB, THUMB);
    const data = ctx.getImageData(0, 0, THUMB, THUMB).data;
    thumbs.set(tex, { version: tex.version, data });
    return data;
  } catch {
    return null;
  }
}

/** A map's mean colour (linear), or a mid grey for one that can't be read (compressed) */
const means = new WeakMap<THREE.Texture, [number, number, number]>();
function meanOf(tex: THREE.Texture): [number, number, number] {
  let m = means.get(tex);
  if (m) return m;
  const data = thumbOf(tex);
  if (!data) m = [0.35, 0.35, 0.35];
  else {
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    // Every 4th texel of the thumbnail, weighted by its alpha
    for (let i = 0; i < data.length; i += 16) {
      const a = data[i + 3] / 255;
      r += SRGB_TO_LINEAR[data[i]] * a;
      g += SRGB_TO_LINEAR[data[i + 1]] * a;
      b += SRGB_TO_LINEAR[data[i + 2]] * a;
      n += a;
    }
    m = n > 0 ? [r / n, g / n, b / n] : [1, 1, 1];
  }
  means.set(tex, m);
  return m;
}

// --- Material -----------------------------------------------------------------------------------------------------

const FAR_VERTEX: readonly ShaderPatch[] = [
  [
    "#include <common>",
    `#include <common>
attribute vec3 aLcFar;
attribute vec4 aLcFarInst;
uniform sampler2D uLcFarColors;
uniform vec4 uLcFarGlow[ ${MAX_GLOW} ];
varying vec3 vLcFarCol;
varying vec3 vLcFarPbr;
varying vec3 vLcFarGlow;`,
  ],
  [
    "#include <begin_vertex>",
    `#include <begin_vertex>
	{
		float lcVid = aLcFar.x;
		float lcCol = mod( lcVid, ${TEX_W}.0 );
		float lcRow = aLcFarInst.x * ${ROWS_PER_CAR}.0 + floor( lcVid / ${TEX_W}.0 );
		vec4 lcTexel = texelFetch( uLcFarColors, ivec2( int( lcCol ), int( lcRow ) ), 0 );
		vLcFarCol = lcTexel.rgb;
		vLcFarPbr = vec3( aLcFar.y, aLcFar.z, aLcFarInst.y );
		// A lamp lens: its slot's colour lit x the emissive map's brightness x the car's level for that lamp (z rear,
		// w front)
		int lcLamp = int( lcTexel.a * 255.0 + 0.5 );
		int lcSlot = max( lcLamp - 1, 0 );
		vec4 lcGlow = uLcFarGlow[ lcSlot - ( lcSlot / 8 ) * 8 ];
		float lcBright = float( lcSlot / 8 ) / 30.0;
		vLcFarGlow = lcLamp > 0 ? lcGlow.rgb * lcBright * ( lcGlow.w > 1.5 ? aLcFarInst.z : aLcFarInst.w ) : vec3( 0.0 );
	}`,
  ],
];
const FAR_FRAGMENT: readonly ShaderPatch[] = [
  [
    "#include <common>",
    `#include <common>
varying vec3 vLcFarCol;
varying vec3 vLcFarPbr;
varying vec3 vLcFarGlow;
float lcFarDither( vec2 p ) {
	return fract( 52.9829189 * fract( dot( p, vec2( 0.06711056, 0.00583715 ) ) ) );
}`,
  ],
  ["#include <clipping_planes_fragment>", "if ( lcFarDither( gl_FragCoord.xy ) >= vLcFarPbr.z ) discard;\n#include <clipping_planes_fragment>"],
  ["#include <color_fragment>", "diffuseColor.rgb *= vLcFarCol;\n#include <color_fragment>"],
  ["#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance += vLcFarGlow;"],
  ["#include <roughnessmap_fragment>", "#define roughness ( vLcFarPbr.x )\n#include <roughnessmap_fragment>\n#undef roughness"],
  ["#include <metalnessmap_fragment>", "#define metalness ( vLcFarPbr.y )\n#include <metalnessmap_fragment>\n#undef metalness"],
];

function makeMaterial(colors: THREE.DataTexture, glow: THREE.Vector4[], modelId: number): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ name: "CarFarLevel", color: 0xffffff, roughness: 0.5, metalness: 0 });
  // A hair nearer than the parts it takes over from: covered by it as its dither fills in
  m.polygonOffset = true;
  m.polygonOffsetFactor = -1;
  m.polygonOffsetUnits = -2;
  const uniform = { value: colors };
  const glowU = { value: glow };
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uLcFarColors = uniform;
    shader.uniforms.uLcFarGlow = glowU;
    shader.vertexShader = patchShader(shader.vertexShader, FAR_VERTEX, "car far level");
    shader.fragmentShader = patchShader(shader.fragmentShader, FAR_FRAGMENT, "car far level");
  };
  m.customProgramCacheKey = () => "lcpool-far-v2";
  applyNodePatch("car-pool-far", m, colors, { width: TEX_W, rowsPerCar: ROWS_PER_CAR, glow }, modelId);
  return m;
}

// --- Model ----------------------------------------------------------------------------------------------------------

interface CarRow {
  row: number;
  sig: string;
  checkMs: number;
}

const _inv = new THREE.Matrix4();
const _m = new THREE.Matrix4();
const _nm = new THREE.Matrix3();
const _fn = new THREE.Matrix3();
const _v = new THREE.Vector3();
const _n = new THREE.Vector3();
const _c = new THREE.Color();

/** A placeholder with the final vertex layout: the warm-up compiles the far level's programs before it is baked */
function placeholder(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(9), 3));
  g.setAttribute("normal", new THREE.BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
  g.setAttribute("aLcFar", new THREE.BufferAttribute(new Float32Array(9), 3));
  g.setIndex(new THREE.BufferAttribute(new Uint32Array([0, 1, 2]), 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 3);
  return g;
}

export class FarModel {
  readonly id = nextModelId++;
  geometry: THREE.BufferGeometry = placeholder();
  readonly material: THREE.MeshStandardMaterial;
  readonly colors: THREE.DataTexture;
  /** Baked and drawable (else the cars stay on their parts) */
  ready = false;
  /** The bake gave nothing usable: the model stays on its parts */
  failed = false;
  /** The lamp slots' colour lit (linear) and lamp (w: 1 front, 2 rear, 0 unused), uLcFarGlow */
  readonly glow: THREE.Vector4[] = Array.from({ length: MAX_GLOW }, () => new THREE.Vector4());
  /** Called once the baked mesh replaces the placeholder */
  onReady: (() => void) | null = null;
  /** The baked car's size (m: its bounding sphere's diameter, about its length), which its handover is judged by */
  size = 6;
  /** Bake timing (ms on the main thread), triangles and vertices, and why it gave nothing */
  readonly stats = { bakeMs: 0, tris: 0, verts: 0, srcTris: 0, srcVerts: 0, why: "" };

  private readonly sources: Source[] = [];
  /** Per far vertex: its source, its colour factors (map mean x vertex colour x occlusion) and livery taps */
  private src = new Uint16Array(0);
  private shade = new Float32Array(0);
  private occl = new Float32Array(0);
  /** Per far vertex: the emissive map's brightness there (a lamp lens's; 0..1) */
  private glowB = new Float32Array(0);
  private taps = new Float32Array(0);
  private readonly rows = new Map<object, CarRow>();
  private readonly freeRows: number[] = [];
  private fillsThisFrame = 0;
  private glowUsed = 0;
  private frame = -1;

  constructor() {
    const data = new Uint8Array(TEX_W * ROWS_PER_CAR * MAX_CARS * 4);
    this.colors = new THREE.DataTexture(data, TEX_W, ROWS_PER_CAR * MAX_CARS, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.colors.colorSpace = THREE.SRGBColorSpace;
    this.colors.magFilter = THREE.NearestFilter;
    this.colors.minFilter = THREE.NearestFilter;
    this.colors.generateMipmaps = false;
    this.colors.name = "CarFarLevelColours";
    this.colors.needsUpdate = true;
    for (let r = MAX_CARS - 1; r >= 0; r--) this.freeRows.push(r);
    this.material = makeMaterial(this.colors, this.glow, this.id);
  }

  /**
   * Bakes the far level from the car at `root` as it stands now (its meshes' world matrices current): `meshes` is the
   * car's poolable meshes in the pool's order, `shown` which of them are drawn
   */
  bake(root: THREE.Object3D, meshes: readonly THREE.Mesh[], shown: (mesh: THREE.Mesh) => boolean): void {
    const t0 = performance.now();
    _inv.copy(root.matrixWorld).invert();
    const pos: number[] = [];
    const nrm: number[] = [];
    const srcOf: number[] = [];
    const shade: number[] = [];
    const occl: number[] = [];
    const glowB: number[] = [];
    const taps: number[] = [];
    const idx: number[] = [];
    const pbr: number[] = [];
    const lp: [number, number, number] = [0, 0, 0];
    const ln: [number, number, number] = [0, 0, 0];
    meshes.forEach((mesh, part) => {
      if (!shown(mesh)) return;
      const g = mesh.geometry;
      const P = g.getAttribute("position");
      const N = g.getAttribute("normal");
      if (!P) return;
      const C = g.getAttribute("color");
      const O = g.getAttribute("_occlusion");
      const index = g.index;
      _m.multiplyMatrices(_inv, mesh.matrixWorld);
      _nm.getNormalMatrix(_m);
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const groups = g.groups.length ? g.groups : [{ start: 0, count: index ? index.count : P.count, materialIndex: 0 }];
      for (const grp of groups) {
        const slot = grp.materialIndex ?? 0;
        const mat = mats[slot] as THREE.MeshStandardMaterial | undefined;
        if (!mat || !mat.visible) continue;
        // A lamp lens (see-through, but the car's outer surface there) is baked with a lamp slot of its own
        const lamp = lampOf(mat);
        let lampSlot = 0;
        // Its emissive map read back small, and the vertex's place on it, for the brightness at each vertex
        let emThumb: Uint8ClampedArray | null = null;
        let emUv: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined;
        if (lamp && this.glowUsed < MAX_GLOW) {
          lampSlot = ++this.glowUsed;
          _c.setHex(lamp.lit);
          this.glow[lampSlot - 1].set(_c.r, _c.g, _c.b, lamp.side === "rear" ? 2 : 1);
          if (mat.emissiveMap) {
            emThumb = thumbOf(mat.emissiveMap);
            const ch = mat.emissiveMap.channel ?? 0;
            emUv = g.getAttribute(ch === 0 ? "uv" : `uv${ch}`);
          }
        } else if (mat.transparent) continue;
        const emFlip = mat.emissiveMap?.flipY ?? false;
        const lv = poolLiveryOf(mat);
        const painted = Boolean(lv?.project);
        const s = this.sources.length;
        this.sources.push({ part, slot, painted, lamp: lampSlot });
        const mean = mat.map ? meanOf(mat.map) : null;
        const frame = painted ? lv!.frame.value : null;
        if (frame) _fn.getNormalMatrix(frame);
        const rough = typeof mat.roughness === "number" ? mat.roughness : 0.5;
        const metal = typeof mat.metalness === "number" ? mat.metalness : 0;
        const remap = new Map<number, number>();
        const end = Math.min(grp.start + grp.count, index ? index.count : P.count);
        for (let i = grp.start; i < end; i++) {
          const vi = index ? index.getX(i) : i;
          let out = remap.get(vi);
          if (out === undefined) {
            out = pos.length / 3;
            remap.set(vi, out);
            _v.fromBufferAttribute(P, vi);
            if (N) _n.fromBufferAttribute(N, vi);
            else _n.set(0, 1, 0);
            if (frame) {
              const e = frame.elements;
              lp[0] = e[0] * _v.x + e[4] * _v.y + e[8] * _v.z + e[12];
              lp[1] = e[1] * _v.x + e[5] * _v.y + e[9] * _v.z + e[13];
              lp[2] = e[2] * _v.x + e[6] * _v.y + e[10] * _v.z + e[14];
              const f = _fn.elements;
              ln[0] = f[0] * _n.x + f[3] * _n.y + f[6] * _n.z;
              ln[1] = f[1] * _n.x + f[4] * _n.y + f[7] * _n.z;
              ln[2] = f[2] * _n.x + f[5] * _n.y + f[8] * _n.z;
              const t: readonly LiveryTap[] = lv!.project!(lp, ln);
              for (let k = 0; k < 3; k++) {
                const tap = t[k];
                taps.push(tap ? tap[0] : 0, tap ? tap[1] : 0, tap ? tap[2] : 0);
              }
            } else taps.push(-1, 0, 0, 0, 0, 0, 0, 0, 0);
            _v.applyMatrix4(_m);
            _n.applyMatrix3(_nm).normalize();
            pos.push(_v.x, _v.y, _v.z);
            nrm.push(_n.x, _n.y, _n.z);
            srcOf.push(s);
            let r = mean ? mean[0] : 1;
            let gg = mean ? mean[1] : 1;
            let b = mean ? mean[2] : 1;
            if (C && mat.vertexColors) {
              r *= C.getX(vi);
              gg *= C.getY(vi);
              b *= C.getZ(vi);
            }
            shade.push(r, gg, b);
            // Baked occlusion darkens the sky's light: about half of it shows in the colour
            occl.push(O ? 0.45 + 0.55 * THREE.MathUtils.clamp(O.getX(vi), 0, 1) : 1);
            let bright = lampSlot ? 1 : 0;
            if (lampSlot && emThumb && emUv) {
              const u = emUv.getX(vi) - Math.floor(emUv.getX(vi));
              const vv = emUv.getY(vi) - Math.floor(emUv.getY(vi));
              const x = Math.min(THUMB - 1, Math.floor(u * THUMB));
              const y = Math.min(THUMB - 1, Math.floor((emFlip ? 1 - vv : vv) * THUMB));
              const t = (y * THUMB + x) * 4;
              bright = Math.max(SRGB_TO_LINEAR[emThumb[t]], SRGB_TO_LINEAR[emThumb[t + 1]], SRGB_TO_LINEAR[emThumb[t + 2]]);
            }
            glowB.push(bright);
            pbr.push(rough, metal);
          }
          idx.push(out);
        }
        // Each triangle's corners within this group
        const rem = idx.length % 3;
        if (rem) idx.length -= rem;
      }
    });
    const verts = pos.length / 3;
    this.stats.srcTris = idx.length / 3;
    this.stats.srcVerts = verts;
    if (verts < 3 || verts > 0xffff * 16) {
      this.fail(`${verts} vertices`);
      return;
    }
    const positions = new Float32Array(pos);
    const indices = new Uint32Array(idx);
    const shadeA = new Float32Array(shade);
    const occlA = new Float32Array(occl);
    const glowA = new Float32Array(glowB);
    const tapsA = new Float32Array(taps);
    const srcA = new Uint16Array(srcOf);
    const nrmA = new Float32Array(nrm);
    const pbrA = new Float32Array(pbr);
    this.stats.bakeMs = performance.now() - t0;
    const finish = (simplified: Uint16Array | Uint32Array | null, retry: boolean) => {
      if (!simplified) {
        this.fail("not simplified");
        return;
      }
      // Only the vertices the simplified mesh uses
      const map = new Int32Array(verts).fill(-1);
      let n = 0;
      for (let i = 0; i < simplified.length; i++) if (map[simplified[i]] < 0) map[simplified[i]] = n++;
      if (n > MAX_VERTS) {
        if (retry) {
          void simplifyIndices(positions.slice(), indices.slice(), TARGET_TRIS * 3, RETRY_ERROR).then((s) => finish(s, false));
        } else this.fail(`${n} vertices after simplifying`);
        return;
      }
      const P = new Float32Array(n * 3);
      const N = new Float32Array(n * 3);
      const F = new Float32Array(n * 3);
      this.src = new Uint16Array(n);
      this.shade = new Float32Array(n * 3);
      this.occl = new Float32Array(n);
      this.glowB = new Float32Array(n);
      this.taps = new Float32Array(n * 9);
      for (let v = 0; v < verts; v++) {
        const o = map[v];
        if (o < 0) continue;
        for (let k = 0; k < 3; k++) {
          P[o * 3 + k] = positions[v * 3 + k];
          N[o * 3 + k] = nrmA[v * 3 + k];
          this.shade[o * 3 + k] = shadeA[v * 3 + k];
        }
        F[o * 3] = o;
        F[o * 3 + 1] = pbrA[v * 2];
        F[o * 3 + 2] = pbrA[v * 2 + 1];
        this.src[o] = srcA[v];
        this.occl[o] = occlA[v];
        this.glowB[o] = glowA[v];
        for (let k = 0; k < 9; k++) this.taps[o * 9 + k] = tapsA[v * 9 + k];
      }
      const I = new Uint32Array(simplified.length);
      for (let i = 0; i < simplified.length; i++) I[i] = map[simplified[i]];
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(P, 3));
      g.setAttribute("normal", new THREE.BufferAttribute(N, 3));
      g.setAttribute("aLcFar", new THREE.BufferAttribute(F, 3));
      g.setIndex(new THREE.BufferAttribute(I, 1));
      g.computeBoundingSphere();
      g.name = "CarFarLevel";
      this.size = 2 * (g.boundingSphere?.radius ?? 3);
      this.geometry.dispose();
      this.geometry = g;
      this.stats.tris = I.length / 3;
      this.stats.verts = n;
      // Rows filled for the placeholder are filled again for the real vertices
      for (const r of this.rows.values()) r.sig = "";
      this.ready = true;
      this.onReady?.();
    };
    const target = Math.min(TARGET_TRIS, Math.floor(indices.length / 3)) * 3;
    void simplifyIndices(positions.slice(), indices.slice(), target, TARGET_ERROR).then((s) => finish(s, true));
  }

  /** Called when the bake gives nothing usable (the model stays on its parts) */
  onFail: ((why: string) => void) | null = null;

  private fail(why: string): void {
    this.failed = true;
    this.stats.why = why;
    this.onFail?.(why);
  }

  /** Starts a frame: rows (re)filled per frame are limited */
  tick(frame: number): void {
    if (frame === this.frame) return;
    this.frame = frame;
    this.fillsThisFrame = 0;
  }

  /**
   * The car's row of colours (filled or refreshed as its materials change), or -1 while it has none (it stays on
   * its parts). `meshes`: the car's poolable meshes in the bake's order
   */
  rowOf(car: object, meshes: readonly THREE.Mesh[], nowMs: number): number {
    if (!this.ready) return -1;
    let r = this.rows.get(car);
    if (!r) {
      const row = this.freeRows.pop();
      if (row === undefined) return -1;
      r = { row, sig: "", checkMs: 0 };
      this.rows.set(car, r);
    }
    if (nowMs >= r.checkMs || r.sig === "") {
      r.checkMs = nowMs + CHECK_MS;
      const sig = this.signature(meshes);
      if (sig !== r.sig) {
        if (this.fillsThisFrame >= FILLS_PER_FRAME) return r.sig === "" ? -1 : r.row;
        this.fillsThisFrame++;
        this.fill(r.row, meshes);
        r.sig = sig;
      }
    }
    return r.row;
  }

  /** A car left the field: its row goes back */
  release(car: object): void {
    const r = this.rows.get(car);
    if (!r) return;
    this.rows.delete(car);
    this.freeRows.push(r.row);
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.colors.dispose();
  }

  /** What a car's colours depend on: its materials' colours and its liveries' atlases and switches */
  private signature(meshes: readonly THREE.Mesh[]): string {
    let sig = "";
    for (const s of this.sources) {
      const mesh = meshes[s.part];
      if (!mesh) return "x";
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const mat = mats[s.slot] as THREE.MeshStandardMaterial | undefined;
      if (!mat) return "x";
      if (s.painted) {
        const lv = poolLiveryOf(mat);
        if (lv && lv.enabled.value > 0.5) {
          const atlas = lv.atlas.value;
          sig += `L${atlas.id}.${atlas.version}.${drawableOf(atlas) ? 1 : 0};`;
          continue;
        }
      }
      sig += mat.color ? `${mat.color.getHex()};` : "-;";
    }
    return sig;
  }

  private fill(row: number, meshes: readonly THREE.Mesh[]): void {
    const data = this.colors.image.data as Uint8Array;
    const base = row * ROWS_PER_CAR * TEX_W * 4;
    const n = this.src.length;
    // Each source's colour and, when painted with a livery on, its atlas thumbnail
    const colours = new Float32Array(this.sources.length * 3);
    const atlases: (Uint8ClampedArray | null)[] = [];
    this.sources.forEach((s, i) => {
      const mesh = meshes[s.part];
      const mats = mesh ? (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) : [];
      const mat = mats[s.slot] as THREE.MeshStandardMaterial | undefined;
      _c.setRGB(1, 1, 1);
      if (mat?.color) _c.copy(mat.color);
      colours[i * 3] = _c.r;
      colours[i * 3 + 1] = _c.g;
      colours[i * 3 + 2] = _c.b;
      let thumb: Uint8ClampedArray | null = null;
      if (s.painted && mat) {
        const lv = poolLiveryOf(mat);
        if (lv && lv.enabled.value > 0.5) thumb = thumbOf(lv.atlas.value);
      }
      atlases.push(thumb);
    });
    for (let v = 0; v < n; v++) {
      const s = this.src[v];
      const thumb = atlases[s];
      let r: number;
      let g: number;
      let b: number;
      if (thumb && this.taps[v * 9] >= 0) {
        r = g = b = 0;
        let wsum = 0;
        for (let k = 0; k < 3; k++) {
          const w = this.taps[v * 9 + k * 3 + 2];
          if (!(w > 0)) continue;
          const x = Math.min(THUMB - 1, Math.max(0, Math.floor(this.taps[v * 9 + k * 3] * THUMB)));
          const y = Math.min(THUMB - 1, Math.max(0, Math.floor(this.taps[v * 9 + k * 3 + 1] * THUMB)));
          const t = (y * THUMB + x) * 4;
          r += SRGB_TO_LINEAR[thumb[t]] * w;
          g += SRGB_TO_LINEAR[thumb[t + 1]] * w;
          b += SRGB_TO_LINEAR[thumb[t + 2]] * w;
          wsum += w;
        }
        if (wsum > 0) {
          r /= wsum;
          g /= wsum;
          b /= wsum;
        }
      } else {
        r = colours[s * 3] * this.shade[v * 3];
        g = colours[s * 3 + 1] * this.shade[v * 3 + 1];
        b = colours[s * 3 + 2] * this.shade[v * 3 + 2];
      }
      const o = this.occl[v];
      const t = base + v * 4;
      data[t] = linearToSrgbByte(r * o);
      data[t + 1] = linearToSrgbByte(g * o);
      data[t + 2] = linearToSrgbByte(b * o);
      // Its lamp slot and the emissive map's brightness there (0: none)
      const lamp = this.sources[s].lamp;
      data[t + 3] = lamp ? lamp + 8 * Math.round(THREE.MathUtils.clamp(this.glowB[v], 0, 1) * 30) : 0;
    }
    this.colors.needsUpdate = true;
  }
}
