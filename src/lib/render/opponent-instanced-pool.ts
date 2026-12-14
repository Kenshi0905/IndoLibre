import * as THREE from "three";
import { cloneWithHooks } from "./brake-glow";
import { perCarCopyOf } from "./car-pool-source";
import { prepareCarSurfaceMaterial } from "./car-surface";
import { carLampsInUse, prepareLampMaterial } from "./car-lamp-light";
import { applyNodePatch } from "./node-patches";
import { PORTED_OPPONENT_MICRO } from "./layers";
import { patchShader, type ShaderPatch } from "./shader-patch";
import { tyrePoolMaterial } from "./tyre-deformation";
import { poolLiveryFrameKey, poolLiveryOf } from "./pool-livery";
import { LiverySheet } from "./livery-sheet";
import { FarModel, farModelKey, isLampLens, lampOf, lensLevel } from "./car-far-lod";

/*
 * The AI field drawn by part, not by car. Every opponent's rig is still built, posed and updated as before (LOD, wheel
 * spin, steering, aero flaps, lamps, brake glow, dirt), but its meshes are not drawn: each frame the pool reads their
 * world matrices and draws every car's copy of a part (one geometry, at one level of detail, in one material) as one
 * instanced draw. Eleven cars of one model cost about what one did.
 *
 * What differs per car rides along per instance:
 * - aLcGrime / aLcGrimePlane: the car's dirt, wetness and speed share and its ground plane (car-surface.ts), and the
 *   part's scale for the dirt's noise (aLcGrime.y)
 * - aLcLamp: the circuit lamps' light at the car (car-lamp-light.ts)
 * - aLcEmissive: a disc's glow or a lamp lens's light, from the car's own copy of the material (`emissive` copies)
 * - instanceColor: a rim's livery tint (`color` copies)
 * A car's own copy nobody marked (car-pool-source.ts) is drawn as its own material: one draw for that car, as before.
 * Deforming tyres are drawn at rest (tyre-deformation.ts tyrePoolMaterial); the visual-fx manager keeps the cars close
 * to the player's (and the one a replay follows) on their own rigs, where the tyres deform.
 *
 * A rig mesh the pool draws keeps its visibility (LOD, hidden parts, a hidden car still read it) and drops out of every
 * camera by an empty layer mask; `release` gives it back its layers.
 *
 * A frame draws the scene several times over (the view and its see-through pass, the mirrors, a face of the
 * reflection probe, each screen of three, each eye of a headset). The cars are read once a frame (`begin` and `add`);
 * each render then fills the instances with the cars its own camera sees (`draw`), and one that comes out with the
 * same cars at the same point of their far-level handover as the render before it keeps the buffers that one wrote,
 * so the same ~660 instances are not packed and uploaded again for every pass.
 */

/** How often a car is walked for meshes it added (a late model load) */
const RESCAN_MS = 1000;

/*
 * The far level's handover (car-far-lod.ts), by a car's length on its render target: from FAR_START_PX down to
 * FAR_FULL_PX both are drawn, the far level dithering in over the parts. `?carFar=0` turns it off, `?carFarPx=<px>`
 * sets the start (checks), `?carFarLog` logs each model's bake
 */
const FAR_PARAMS = typeof window === "undefined" ? null : new URLSearchParams(window.location.search);
const FAR_ENABLED = FAR_PARAMS?.get("carFar") !== "0";
const FAR_LOG = FAR_PARAMS?.has("carFarLog") ?? false;
const FAR_PX_PARAM = Number(FAR_PARAMS?.get("carFarPx") ?? NaN);
const FAR_START_PX = Number.isFinite(FAR_PX_PARAM) ? FAR_PX_PARAM : 72;
const FAR_FULL_PX = FAR_START_PX * 0.72;

interface Part {
  mesh: THREE.Mesh;
  /** Its own layers, while the pool hides it */
  mask: number;
  hidden: boolean;
  /** The bucket it was last drawn in, and the geometry / material it was for */
  bucket: Bucket | null;
  geometry: THREE.BufferGeometry | null;
  material: THREE.Material | THREE.Material[] | null;
  /** The shared material it was drawn with (a single-material mesh) */
  shared: THREE.Material | null;
  layers: number;
}

interface CarParts {
  parts: Part[];
  known: WeakSet<THREE.Object3D>;
  nextScanMs: number;
  /** This frame's instances: their buckets, the car's own materials and the matrices (16 floats each) */
  buckets: Bucket[];
  owns: (THREE.Material | null)[];
  /** Which of this frame's instances are lamp lenses, and its rear and front lamps' level (its far level's glow) */
  lenses: number[];
  glowRear: number;
  glowFront: number;
  matrices: Float32Array;
  /** A painted part's livery tile (4), switch, carbon, specular (3 of 4) and finish (roughness, metalness, coat, coat roughness) */
  extras: Float32Array;
  count: number;
  /** The car's values this frame: dirt, wetness, speed share (car-surface.ts) */
  grime: number;
  wet: number;
  speed: number;
  plane: THREE.Vector4;
  lamp: THREE.Color;
  lit: boolean;
  /** Its reach this frame (in the pool's frame): a camera that cannot see it draws none of its parts */
  center: THREE.Vector3;
  radius: number;
  /** Its model's far level (car-far-lod.ts), its key (its poolable meshes), and its row of colours there (-1: none) */
  far: FarModel | null;
  farKey: string;
  farRow: number;
  /** Its root's matrix in the pool's frame this frame (the far level's instance) */
  rootMatrix: Float32Array;
  /** The car's poolable meshes, in the bake's order (refreshed when the parts change) */
  meshes: THREE.Mesh[];
  /** The layers its parts are drawn on (its far level's) */
  layers: number;
}

/** A car's values for this frame's instances */
export interface PoolCarValues {
  /** Dirt (x, 0-1) and ground plane (world: up xyz, offset w), or null for a clean car */
  grime: THREE.Vector4 | null;
  plane: THREE.Vector4;
  /** The circuit lamps' light at the car (linear), or null outside it */
  lamp: THREE.Color | null;
}

type Vary = "emissive" | "color" | "paint" | "far" | null;

const _m = new THREE.Matrix4();
const IDENTITY = new THREE.Matrix4();
const _inv = new THREE.Matrix4();
const _proj = new THREE.Matrix4();
const _frustum = new THREE.Frustum();
const _camPos = new THREE.Vector3();
const _corner = new THREE.Vector3();
const _min = new THREE.Vector3();
const _max = new THREE.Vector3();
const _c = new THREE.Color();

/** A sphere (pool frame) beside the camera's view (its four side planes) and nearer than `far` */
function seen(center: THREE.Vector3, radius: number, far: number): boolean {
  for (let i = 0; i < 4; i++) if (_frustum.planes[i].distanceToPoint(center) < -radius) return false;
  return center.distanceTo(_camPos) - radius <= far;
}

/**
 * Each instance's own values, interleaved in one buffer (one upload a render), packed so they reach the fragment stage
 * in few varyings (WebGPU allows 16 in all):
 *  0-3  aLcGrime: x dirt, y the part's scale, z wetness, w speed share
 *  4-7  aLcGrimePlane: the car's ground plane
 *  8-10 aLcLamp: the lamps' light at the car; 11 (aLcPoolSc): a painted part's specular and carbon, packed (packPair)
 *  12-14 aLcEmissive: a disc's or lens's emissive; or 12-15 aLcLivTile: a painted part's livery tile (zero: no livery)
 *  16-17 aLcFinish: a painted part's roughness and metalness, coat and coat roughness, packed
 */
const BASE_STRIDE = 12;
function strideOf(vary: Vary): number {
  return vary === "paint" ? 20 : vary === "emissive" || vary === "far" ? 16 : BASE_STRIDE;
}

/** Two values 0-1 in one float, ten bits each (unpacked in the shaders: hi = floor(p / 1024) / 1023, lo = mod(p, 1024) / 1023) */
export function packPair(hi: number, lo: number): number {
  const q = (v: number) => Math.round(Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0)) * 1023);
  return q(hi) * 1024 + q(lo);
}

class Bucket {
  mesh: THREE.InstancedMesh;
  count = 0;
  /** Drawn this render or the one before (its buffers then need writing or hiding) */
  active = false;
  private readonly geometry: THREE.BufferGeometry;
  private data: THREE.InstancedInterleavedBuffer;
  private readonly stride: number;
  /** How far its instances reach (begin empties it; a bucket made part-way through a fill starts empty too, not at the origin) */
  private readonly min = new THREE.Vector3(Infinity, Infinity, Infinity);
  private readonly max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
  private readonly radius: number;

  constructor(
    private readonly parent: THREE.Object3D,
    source: THREE.BufferGeometry,
    private readonly material: THREE.Material | THREE.Material[],
    readonly vary: Vary,
    readonly layers: number,
    private readonly castShadow: boolean,
    private readonly receiveShadow: boolean,
    private readonly renderOrder: number
  ) {
    // The rig's geometry's buffers, shared, and the instances' own attributes (never added to the rig's geometry)
    const g = new THREE.BufferGeometry();
    g.index = source.index;
    for (const [name, attr] of Object.entries(source.attributes)) g.setAttribute(name, attr);
    for (const grp of source.groups) g.addGroup(grp.start, grp.count, grp.materialIndex);
    g.drawRange = { ...source.drawRange };
    if (!source.boundingSphere) source.computeBoundingSphere();
    g.boundingSphere = source.boundingSphere!.clone();
    this.geometry = g;
    this.radius = g.boundingSphere.radius + g.boundingSphere.center.length();
    this.stride = strideOf(vary);
    this.data = this.makeData(16);
    this.mesh = this.build(16);
  }

  private makeData(capacity: number): THREE.InstancedInterleavedBuffer {
    const data = new THREE.InstancedInterleavedBuffer(new Float32Array(capacity * this.stride), this.stride);
    data.setUsage(THREE.DynamicDrawUsage);
    const g = this.geometry;
    g.setAttribute("aLcGrime", new THREE.InterleavedBufferAttribute(data, 4, 0));
    g.setAttribute("aLcGrimePlane", new THREE.InterleavedBufferAttribute(data, 4, 4));
    g.setAttribute("aLcLamp", new THREE.InterleavedBufferAttribute(data, 3, 8));
    if (this.vary === "emissive") g.setAttribute("aLcEmissive", new THREE.InterleavedBufferAttribute(data, 3, 12));
    // 12-15 aLcFarInst: the far level's row of colours, its handover fade, its rear and front lamps' level (car-far-lod.ts)
    if (this.vary === "far") g.setAttribute("aLcFarInst", new THREE.InterleavedBufferAttribute(data, 4, 12));
    if (this.vary === "paint") {
      g.setAttribute("aLcPoolSc", new THREE.InterleavedBufferAttribute(data, 1, 11));
      g.setAttribute("aLcLivTile", new THREE.InterleavedBufferAttribute(data, 4, 12));
      g.setAttribute("aLcFinish", new THREE.InterleavedBufferAttribute(data, 2, 16));
    }
    return data;
  }

  private build(capacity: number): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(this.geometry, this.material, capacity);
    mesh.name = "OpponentPoolPart";
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    if (this.vary === "color" || this.vary === "paint") {
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
    mesh.count = 0;
    mesh.visible = false;
    mesh.layers.mask = this.layers;
    mesh.castShadow = this.castShadow;
    mesh.receiveShadow = this.receiveShadow;
    mesh.renderOrder = this.renderOrder;
    mesh.matrixAutoUpdate = false;
    // WebGPU: its buffers are written for every render and nothing else of it changes: the static-draw gate uploads them
    // and refreshes the rest only when it changed (webgpu/static-draws.ts)
    mesh.userData.lcInstanceWriter = true;
    mesh.boundingSphere = new THREE.Sphere();
    this.parent.add(mesh);
    return mesh;
  }

  begin(): void {
    this.count = 0;
    this.min.set(Infinity, Infinity, Infinity);
    this.max.set(-Infinity, -Infinity, -Infinity);
  }

  push(e: Float32Array, off: number, car: CarParts, own: THREE.Material | null, extra: number): void {
    let mesh = this.mesh;
    if (this.count >= mesh.instanceMatrix.count) {
      // Twice the room, keeping what this render has written so far
      const capacity = mesh.instanceMatrix.count * 2;
      const old = this.data;
      this.data = this.makeData(capacity);
      (this.data.array as Float32Array).set(old.array as Float32Array);
      const grown = this.build(capacity);
      (grown.instanceMatrix.array as Float32Array).set(mesh.instanceMatrix.array as Float32Array);
      if (grown.instanceColor && mesh.instanceColor) (grown.instanceColor.array as Float32Array).set(mesh.instanceColor.array as Float32Array);
      mesh.removeFromParent();
      mesh.dispose();
      this.mesh = mesh = grown;
    }
    const i = this.count;
    const m = mesh.instanceMatrix.array as Float32Array;
    for (let k = 0; k < 16; k++) m[i * 16 + k] = e[off + k];
    const d = this.data.array as Float32Array;
    const o = i * this.stride;
    d[o] = car.grime;
    d[o + 1] = Math.sqrt(e[off] * e[off] + e[off + 1] * e[off + 1] + e[off + 2] * e[off + 2]);
    d[o + 2] = car.wet;
    d[o + 3] = car.speed;
    const pl = car.plane;
    d[o + 4] = pl.x;
    d[o + 5] = pl.y;
    d[o + 6] = pl.z;
    d[o + 7] = pl.w;
    if (car.lit) {
      d[o + 8] = car.lamp.r;
      d[o + 9] = car.lamp.g;
      d[o + 10] = car.lamp.b;
    } else d[o + 8] = d[o + 9] = d[o + 10] = 0;
    d[o + 11] = 0;
    if (this.vary === "far") {
      d[o + 12] = car.farRow < 0 ? 0 : car.farRow;
      d[o + 13] = extra;
      // Its rear and front lamps' level (the far level's lenses)
      d[o + 14] = car.glowRear;
      d[o + 15] = car.glowFront;
    } else if (this.vary === "emissive") {
      const mat = own as THREE.MeshStandardMaterial | null;
      const k = mat?.emissive ? (mat.emissiveIntensity ?? 1) : 0;
      d[o + 12] = mat?.emissive ? mat.emissive.r * k : 0;
      d[o + 13] = mat?.emissive ? mat.emissive.g * k : 0;
      d[o + 14] = mat?.emissive ? mat.emissive.b * k : 0;
      d[o + 15] = 0;
    } else if (this.vary !== null && mesh.instanceColor) {
      const mat = own as THREE.MeshStandardMaterial | null;
      const c = mesh.instanceColor.array as Float32Array;
      c[i * 3] = mat?.color ? mat.color.r : 1;
      c[i * 3 + 1] = mat?.color ? mat.color.g : 1;
      c[i * 3 + 2] = mat?.color ? mat.color.b : 1;
      if (this.vary === "paint") {
        const x = car.extras;
        d[o + 11] = x[extra + 4];
        for (let k = 0; k < 4; k++) d[o + 12 + k] = x[extra + k];
        d[o + 16] = x[extra + 5];
        d[o + 17] = x[extra + 6];
        d[o + 18] = 0;
        d[o + 19] = 0;
      }
    }
    // The instance's reach: its translation and the geometry's radius at the matrix's largest scale
    const r = this.reach(e, off);
    const min = this.min;
    const max = this.max;
    if (e[off + 12] - r < min.x) min.x = e[off + 12] - r;
    if (e[off + 13] - r < min.y) min.y = e[off + 13] - r;
    if (e[off + 14] - r < min.z) min.z = e[off + 14] - r;
    if (e[off + 12] + r > max.x) max.x = e[off + 12] + r;
    if (e[off + 13] + r > max.y) max.y = e[off + 13] + r;
    if (e[off + 14] + r > max.z) max.z = e[off + 14] + r;
    this.count++;
  }

  /** How far an instance with this matrix reaches from its origin */
  reach(e: Float32Array, off: number): number {
    const sx = e[off] * e[off] + e[off + 1] * e[off + 1] + e[off + 2] * e[off + 2];
    const sy = e[off + 4] * e[off + 4] + e[off + 5] * e[off + 5] + e[off + 6] * e[off + 6];
    const sz = e[off + 8] * e[off + 8] + e[off + 9] * e[off + 9] + e[off + 10] * e[off + 10];
    return this.radius * Math.sqrt(Math.max(sx, sy, sz));
  }

  end(): void {
    const mesh = this.mesh;
    mesh.count = this.count;
    mesh.visible = this.count > 0;
    this.active = this.count > 0;
    if (!this.count) return;
    const flag = (a: THREE.BufferAttribute | THREE.InterleavedBuffer, size: number) => {
      a.clearUpdateRanges();
      a.addUpdateRange(0, this.count * size);
      a.needsUpdate = true;
    };
    flag(mesh.instanceMatrix, 16);
    if (mesh.instanceColor) flag(mesh.instanceColor, 3);
    flag(this.data, this.stride);
    const sphere = mesh.boundingSphere!;
    sphere.center.addVectors(this.min, this.max).multiplyScalar(0.5);
    sphere.radius = this.min.distanceTo(this.max) * 0.5;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.dispose();
    this.geometry.dispose();
  }

  /** The material(s) it draws with */
  materials(): THREE.Material[] {
    return Array.isArray(this.material) ? this.material : [this.material];
  }
}

/** Each pool by its group (the session finds the visual-fx manager's under its group: opponentPoolsUnder) */
const opponentPools = new WeakMap<THREE.Object3D, OpponentCarPool>();

/** The opponents' instanced pools among `root`'s children (the visual-fx manager's group) */
export function opponentPoolsUnder(root: THREE.Object3D): OpponentCarPool[] {
  const out: OpponentCarPool[] = [];
  for (const child of root.children) {
    const pool = opponentPools.get(child);
    if (pool) out.push(pool);
  }
  return out;
}

// --- Materials ---------------------------------------------------------------------------------------------------

const EMISSIVE_VERTEX: readonly ShaderPatch[] = [
  ["#include <common>", "#include <common>\nattribute vec3 aLcEmissive;\nvarying vec3 vLcEmissive;"],
  ["#include <begin_vertex>", "#include <begin_vertex>\n\tvLcEmissive = aLcEmissive;"],
];
const EMISSIVE_FRAGMENT: readonly ShaderPatch[] = [
  ["#include <common>", "#include <common>\nvarying vec3 vLcEmissive;"],
  ["#include <emissivemap_fragment>", "#include <emissivemap_fragment>\n\ttotalEmissiveRadiance *= vLcEmissive;"],
];

const OWN = (material: THREE.Material): { material: THREE.Material; vary: Vary } => ({ material, vary: null });

/** Floats per instance of a painted part's own values (CarParts.extras: tile, then the packed pairs) */
const EXTRA = 8;

/*
 * A pooled paint's finish per instance (its livery's gloss, satin, matte...): roughness and metalness right after
 * three's own (before the livery's carbon and the dirt adjust them), the specular through the chunk that reads it, the
 * coat after it. Chained after the dirt's patch (car-surface.ts), whose code then follows these lines.
 */
const FINISH_VERTEX: readonly ShaderPatch[] = [
  [
    "#include <common>",
    "#include <common>\nattribute vec2 aLcFinish;\nvarying vec4 vLcFin;\nvarying float vLcFinSpec;\nvec2 lcUnpack( float p ) {\n\treturn vec2( floor( p / 1024.0 ), mod( p, 1024.0 ) ) / 1023.0;\n}",
  ],
  ["#include <begin_vertex>", "#include <begin_vertex>\n\tvLcFin = vec4( lcUnpack( aLcFinish.x ), lcUnpack( aLcFinish.y ) );\n\tvLcFinSpec = lcUnpack( aLcPoolSc ).x;"],
];
const FINISH_FRAGMENT: readonly ShaderPatch[] = [
  ["#include <common>", "#include <common>\nvarying vec4 vLcFin;\nvarying float vLcFinSpec;"],
  ["#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\n\troughnessFactor = vLcFin.x;"],
  ["#include <metalnessmap_fragment>", "#include <metalnessmap_fragment>\n\tmetalnessFactor = vLcFin.y;"],
  [
    "#include <lights_physical_fragment>",
    `#define specularIntensity vLcFinSpec
#include <lights_physical_fragment>
#undef specularIntensity
	#ifdef USE_CLEARCOAT
		material.clearcoat = saturate( vLcFin.z );
		material.clearcoatRoughness = min( max( vLcFin.w, 0.045 ) + geometryRoughness, 1.0 );
	#endif`,
  ],
];

function patchPoolFinish(m: THREE.Material): void {
  const prev = m.onBeforeCompile;
  m.onBeforeCompile = function (shader, renderer) {
    prev.call(this, shader, renderer);
    shader.vertexShader = patchShader(shader.vertexShader, FINISH_VERTEX, "pool finish");
    shader.fragmentShader = patchShader(shader.fragmentShader, FINISH_FRAGMENT, "pool finish");
  };
  const prevKey = m.customProgramCacheKey.bind(m);
  m.customProgramCacheKey = () => `${prevKey()}|lcpool-finish`;
  // WebGPU: the finish's node patch is applied with the livery (pool-livery.ts make), before the dirt's and carbon's
}

/** The pool's shared copy of a car's own copy: emissive (white x 1, scaled per instance) or base colour (white) */
function sharedCopy(own: THREE.MeshStandardMaterial, vary: "emissive" | "color"): THREE.Material {
  const m = cloneWithHooks(own);
  if (vary === "color") {
    m.color.setRGB(1, 1, 1);
    return m;
  }
  m.emissive = new THREE.Color(1, 1, 1);
  m.emissiveIntensity = 1;
  const prev = m.onBeforeCompile;
  m.onBeforeCompile = function (shader, renderer) {
    prev.call(this, shader, renderer);
    shader.vertexShader = patchShader(shader.vertexShader, EMISSIVE_VERTEX, "pool emissive");
    shader.fragmentShader = patchShader(shader.fragmentShader, EMISSIVE_FRAGMENT, "pool emissive");
  };
  const prevKey = m.customProgramCacheKey.bind(m);
  m.customProgramCacheKey = () => `${prevKey()}|lcpool-emissive`;
  applyNodePatch("car-pool-emissive", m);
  return m;
}

export class OpponentCarPool {
  readonly group = new THREE.Group();
  private readonly cars = new WeakMap<THREE.Object3D, CarParts>();
  private readonly buckets = new Map<string, Bucket>();
  /** The pool's shared materials, by the car copy's source, what it varies and the copy's maps */
  private readonly shared = new Map<string, THREE.Material>();
  /** Materials prepared for dirt and lamp light already */
  private readonly prepared = new WeakSet<THREE.Material>();
  private lampsOn = false;
  /** This frame's cars */
  private readonly frameCars: CarParts[] = [];
  private atOrigin = true;
  /** The cars' liveries on one texture (made on the first painted part), and the pool's paint's `{ value }` of it */
  private sheet: LiverySheet | null = null;
  private readonly sheetU: { value: THREE.Texture } = { value: new THREE.Texture() };
  private sheetTile = 1024;
  /** The models' far levels (car-far-lod.ts), by their key, and the instanced draw of each */
  private readonly farModels = new Map<string, FarModel>();
  private readonly farBuckets = new Map<FarModel, Bucket>();
  /** A car's size on its render target (px, its length) below which it starts onto its far level, and is wholly on it */
  private farStartPx = FAR_START_PX;
  private farFullPx = FAR_FULL_PX;
  private farFrame = 0;
  /**
   * How the buckets stand: bumped whenever one is made, replaced or dropped, so a render that found the buffers
   * already right (`sameAsLast`) never keeps instances the buckets no longer hold
   */
  private structure = 0;
  /** This render's cars, in the frame's order, and where each is between its parts and its far level */
  private readonly passCars: CarParts[] = [];
  private readonly passFade: number[] = [];
  /** What the last render of this frame wrote: the same again needs no writing (begin forgets it) */
  private readonly lastCars: CarParts[] = [];
  private readonly lastFade: number[] = [];
  private lastCount = -1;
  private lastAll = false;
  private lastStructure = -1;
  /** Renders that wrote the instance buffers, and renders that kept the ones before them (checks, `?carFarLog`) */
  readonly fills = { written: 0, kept: 0 };

  /**
   * When a car hands over to its far level: it starts below `startPx` (its length on the render target) and is wholly
   * on it below `fullPx`. Zero turns the far level off
   */
  setFarPixels(startPx: number, fullPx: number): void {
    this.farStartPx = startPx;
    this.farFullPx = Math.min(fullPx, startPx - 1);
  }

  /** The livery sheet's tile size (px): 512 on Low and phones. Takes effect for a sheet made after it */
  setLiveryTile(px: number): void {
    this.sheetTile = px;
  }

  /** A painted part's tile in the sheet and its livery's switch and carbon, into `out` at `at` */
  private writeLivery(own: THREE.Material, out: Float32Array, at: number): void {
    const lv = poolLiveryOf(own);
    const on = lv !== undefined && lv.enabled.value > 0.5;
    const tile = on && this.sheet ? this.sheet.tileOf(lv!.atlas.value) : null;
    if (tile) tile.toArray(out, at);
    else out.fill(0, at, at + 4);
    const p = own as THREE.MeshPhysicalMaterial;
    out[at + 4] = packPair(p.specularIntensity ?? 1, tile ? lv!.carbon.value : 0);
    out[at + 5] = packPair(p.roughness, p.metalness);
    out[at + 6] = packPair(p.clearcoat ?? 0, p.clearcoatRoughness ?? 0);
    out[at + 7] = 0;
  }

  /** The loading warm-up's parked rigs: every part of theirs drawn through the pool, hidden ones too (warmUp) */
  private warm: { root: THREE.Object3D; parts: CarParts }[] | null = null;

  constructor() {
    this.group.name = "OpponentCarPool";
    this.group.matrixAutoUpdate = false;
    opponentPools.set(this.group, this);
  }

  /**
   * Until `endWarmUp`, every draw also holds one instance of each part of `roots` (the parked rigs the loading compiles),
   * hidden parts included: the wheels' blur discs show only at speed, and their buckets were made (and their pipelines
   * built) by the first race frames that reached it. Their own meshes are left as they are.
   */
  warmUp(roots: readonly THREE.Object3D[], nowMs: number): void {
    // The lamps' patch on the pool's materials from the start where the cars take the lamps' light (otherwise it came
    // with the first race frame, after the warm-up, and every pooled part built again)
    if (carLampsInUse()) this.enableLamps();
    this.warm = roots.map((root) => {
      const parts = this.partsOf(root, nowMs);
      // A copy of the car's values, its own count: the rig's own entry is the frame's (add)
      return { root, parts: { ...parts, plane: parts.plane.clone(), lamp: parts.lamp.clone(), center: new THREE.Vector3(), buckets: [], owns: [], lenses: [], matrices: new Float32Array(64 * 16), extras: new Float32Array(64 * EXTRA), count: 0 } };
    });
    if (!this.warm.length) this.warm = null;
  }

  endWarmUp(): void {
    this.warm = null;
  }

  /** The warm-up's instances: every part of each parked rig, at its own place, in its bucket */
  private drawWarm(): void {
    for (const { root, parts } of this.warm ?? []) {
      parts.count = 0;
      for (const p of this.partsOf(root, 0).parts) {
        if (p.mask === 0 && !p.hidden) continue;
        const bucket = this.bucketFor(p);
        if (!bucket) continue;
        const n = parts.count++;
        if (parts.matrices.length < (n + 1) * 16) {
          const grown = new Float32Array(parts.matrices.length * 2);
          grown.set(parts.matrices);
          parts.matrices = grown;
          const ex = new Float32Array(parts.extras.length * 2);
          ex.set(parts.extras);
          parts.extras = ex;
        }
        _m.multiplyMatrices(_inv, p.mesh.matrixWorld).toArray(parts.matrices, n * 16);
        const own = Array.isArray(p.mesh.material) ? null : p.mesh.material;
        if (bucket.vary === "paint" && own) this.writeLivery(own, parts.extras, n * EXTRA);
        bucket.push(parts.matrices, n * 16, parts, own, n * EXTRA);
      }
    }
  }

  /** Cars are lit by the circuit lamps from now on: the pool's materials get the lamp light patch too */
  enableLamps(): void {
    if (this.lampsOn) return;
    this.lampsOn = true;
    this.lampEveryMaterial();
  }

  /** The lamps' patch on every material the pool draws with now (a part keeps its bucket without asking for it again) */
  private lampEveryMaterial(): void {
    for (const b of this.buckets.values()) {
      for (const m of b.materials()) {
        if (lampPrepared.has(m)) continue;
        prepareLampMaterial(m);
        lampPrepared.add(m);
      }
    }
  }

  /** Starts a frame's cars (their world matrices current) */
  begin(): void {
    this.frameCars.length = 0;
    // Every car has moved: the next render writes its buffers, and this frame's cars are let go of here
    this.lastCount = -1;
    this.lastCars.length = 0;
    this.lastFade.length = 0;
    this.passCars.length = 0;
    this.passFade.length = 0;
    this.farFrame++;
    if (this.sheet) {
      this.sheet.tick();
      this.sheetU.value = this.sheet.texture;
    }
    this.group.updateWorldMatrix(true, false);
    _inv.copy(this.group.matrixWorld).invert();
    this.atOrigin = this.group.matrixWorld.equals(IDENTITY);
  }

  /**
   * Draws the car at `root` through the pool this frame. `hide`: its own meshes leave the cameras (false while the
   * shader warm-up wants both its own and the pool's programs).
   */
  add(root: THREE.Object3D, car: PoolCarValues, nowMs: number, hide = true): void {
    const parts = this.partsOf(root, nowMs);
    parts.count = 0;
    parts.lenses.length = 0;
    parts.grime = car.grime ? car.grime.x : 0;
    parts.wet = car.grime ? car.grime.z : 0;
    parts.speed = car.grime ? car.grime.w : 0;
    parts.plane.copy(car.plane);
    parts.lit = car.lamp !== null;
    if (car.lamp) parts.lamp.copy(car.lamp);
    const min = _min.set(Infinity, Infinity, Infinity);
    const max = _max.set(-Infinity, -Infinity, -Infinity);
    for (const p of parts.parts) {
      const mesh = p.mesh;
      if (mesh.layers.mask !== 0) {
        // Not hidden, or something gave it layers since: those are its own now
        p.mask = mesh.layers.mask;
        p.hidden = false;
      }
      if (p.mask === 0 || !shownUnder(mesh, root)) continue;
      const bucket = this.bucketFor(p);
      if (!bucket) {
        this.restore(p);
        continue;
      }
      // (with PORTED_OPPONENT_MICRO, a car's first part can be on the view-only layer: layer 0 wins for the far level)
      if (parts.count === 0 || (PORTED_OPPONENT_MICRO && (p.mask & 1) !== 0 && (parts.layers & 1) === 0)) parts.layers = p.mask;
      const n = parts.count++;
      if (parts.matrices.length < (n + 1) * 16) {
        const grown = new Float32Array(parts.matrices.length * 2);
        grown.set(parts.matrices);
        parts.matrices = grown;
      }
      // In the pool's frame (the world's, as the pool sits at the origin)
      if (this.atOrigin) {
        const src = mesh.matrixWorld.elements;
        const dst = parts.matrices;
        for (let k = 0; k < 16; k++) dst[n * 16 + k] = src[k];
      } else _m.multiplyMatrices(_inv, mesh.matrixWorld).toArray(parts.matrices, n * 16);
      parts.buckets[n] = bucket;
      parts.owns[n] = Array.isArray(mesh.material) ? null : mesh.material;
      if (isLampLens(parts.owns[n])) parts.lenses.push(n);
      if (parts.extras.length < (n + 1) * EXTRA) {
        const grown = new Float32Array(parts.extras.length * 2);
        grown.set(parts.extras);
        parts.extras = grown;
      }
      if (bucket.vary === "paint") this.writeLivery(parts.owns[n]!, parts.extras, n * EXTRA);
      const e = parts.matrices;
      const r = bucket.reach(e, n * 16);
      min.min(_corner.set(e[n * 16 + 12] - r, e[n * 16 + 13] - r, e[n * 16 + 14] - r));
      max.max(_corner.set(e[n * 16 + 12] + r, e[n * 16 + 13] + r, e[n * 16 + 14] + r));
      if (hide && !p.hidden) {
        mesh.layers.mask = 0;
        p.hidden = true;
      } else if (!hide) this.restore(p);
    }
    if (parts.count === 0) return;
    // Its lamps' level now, for its far level's lenses (car-far-lod.ts)
    parts.glowRear = parts.glowFront = 0;
    for (const n of parts.lenses) {
      const own = parts.owns[n] as THREE.MeshStandardMaterial;
      const lamp = lampOf(own);
      if (!lamp) continue;
      const k = lensLevel(own, lamp.lit);
      if (lamp.side === "rear") parts.glowRear = Math.max(parts.glowRear, k);
      else parts.glowFront = Math.max(parts.glowFront, k);
    }
    parts.center.addVectors(min, max).multiplyScalar(0.5);
    parts.radius = min.distanceTo(max) * 0.5;
    if (this.atOrigin) parts.rootMatrix.set(root.matrixWorld.elements);
    else _m.multiplyMatrices(_inv, root.matrixWorld).toArray(parts.rootMatrix, 0);
    this.farFor(root, parts, nowMs, hide);
    this.frameCars.push(parts);
  }

  /** The car's far level and its row there (baked from this car if its model has none yet) */
  private farFor(root: THREE.Object3D, parts: CarParts, nowMs: number, hide: boolean): void {
    parts.farRow = -1;
    if (this.farStartPx <= 0 || !FAR_ENABLED) return;
    if (!parts.far) {
      const key = parts.farKey;
      let model = this.farModels.get(key);
      if (!model) {
        model = new FarModel();
        this.farModels.set(key, model);
        const m = model;
        m.onReady = () => {
          // The baked mesh replaces the placeholder: its draw is made again with it, at once (hidden, no instances):
          // a compile of another view still to come (the reflection probe's, after the main view's on Firefox, where
          // the bake lands in between) finds the far level's material in the scene and builds its program there
          const old = this.farBuckets.get(m);
          if (old) {
            old.dispose();
            this.farBuckets.delete(m);
            this.structure++;
            this.farBucket(m, old.layers);
          }
          if (FAR_LOG) console.info(`[pool] far level ${m.id}: ${m.stats.srcTris} -> ${m.stats.tris} triangles, ${m.stats.verts} vertices, bake ${m.stats.bakeMs.toFixed(1)} ms`);
        };
        m.onFail = (why) => {
          if (FAR_LOG) console.info(`[pool] far level ${m.id} not made: ${why} (${m.stats.srcTris} triangles, ${m.stats.srcVerts} vertices)`);
        };
        if (FAR_LOG) console.info(`[pool] far level ${m.id}: baking from ${parts.meshes.length} meshes`);
        model.bake(root, parts.meshes, (mesh) => {
          const p = parts.parts.find((q) => q.mesh === mesh);
          return Boolean(p && p.mask !== 0 && shownUnder(mesh, root));
        });
      }
      parts.far = model;
    }
    const model = parts.far;
    if (model.failed) return;
    // The warm-up's rigs bake the far level and compile it, and take no row
    if (!hide) return;
    model.tick(this.farFrame);
    parts.farRow = model.rowOf(root, parts.meshes, nowMs);
  }

  /** The far level's instanced draw for `model` (its material prepared as the pool's others) */
  private farBucket(model: FarModel, layers: number): Bucket {
    const material = model.material;
    if (!this.prepared.has(material)) {
      this.prepared.add(material);
      prepareCarSurfaceMaterial(material);
    }
    if (this.lampsOn && !lampPrepared.has(material)) {
      prepareLampMaterial(material);
      lampPrepared.add(material);
    }
    let b = this.farBuckets.get(model);
    if (!b) {
      b = new Bucket(this.group, model.geometry, material, "far", layers, false, true, 0);
      this.farBuckets.set(model, b);
      this.structure++;
    }
    return b;
  }

  /**
   * Fills the instances for one render with this frame's cars that `camera` can see (beside it and nearer than its
   * far plane): a car out of a mirror's or a reflection face's view adds no draw there. `all`: every car, seen or not.
   *
   * A frame draws the scene several times (the view and its see-through pass, the mirrors, a reflection face, each
   * screen of three, each eye), and the cars stand still through all of them: a render that comes out with the same
   * cars at the same point of their handover as the render before it in this frame keeps the instances that one
   * wrote, pushing nothing and marking nothing for upload (`sameAsLast`). What a render writes depends on its camera
   * only through which cars it sees and how far onto their far level they are, so two that agree on those draw the
   * same picture.
   */
  draw(camera: THREE.Camera, all = false, heightPx = 0): void {
    const persp = (camera as THREE.PerspectiveCamera).isPerspectiveCamera ? (camera as THREE.PerspectiveCamera) : null;
    _proj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(this.group.matrixWorld);
    _frustum.setFromProjectionMatrix(_proj, camera.coordinateSystem);
    _camPos.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(_inv);
    const far = persp ? persp.far : Infinity;
    // A car's length on the render target per metre of distance: (size / d) / (2 tan(fov / 2)) x height
    // (a cube camera's fov is -90: three flips its faces)
    const pxPerM = persp && heightPx > 0 ? (heightPx / (2 * Math.tan(THREE.MathUtils.degToRad(Math.abs(persp.fov)) / 2))) * Math.abs(persp.zoom || 1) : 0;
    const span = Math.max(1, this.farStartPx - this.farFullPx);
    const cars = this.passCars;
    const fades = this.passFade;
    let n = 0;
    for (const car of this.frameCars) {
      if (!all && !seen(car.center, car.radius, far)) continue;
      let fade = 0;
      // The warm-up draws every car's far level too (its placeholder until baked): its programs are built then
      if (all) fade = car.far && !car.far.failed ? 1 : 0;
      else if (car.far && car.farRow >= 0 && car.far.ready && pxPerM > 0) {
        const px = (car.far.size * pxPerM) / Math.max(0.1, car.center.distanceTo(_camPos));
        fade = THREE.MathUtils.clamp((this.farStartPx - px) / span, 0, 1);
      }
      cars[n] = car;
      fades[n] = fade;
      n++;
    }
    const kept = this.sameAsLast(n, all);
    if (kept) this.fills.kept++;
    else {
      this.fills.written++;
      for (const b of this.buckets.values()) b.begin();
      for (const b of this.farBuckets.values()) b.begin();
      for (let i = 0; i < n; i++) {
        const car = cars[i];
        const fade = fades[i];
        if (fade < 1 || all) for (let k = 0; k < car.count; k++) car.buckets[k].push(car.matrices, k * 16, car, car.owns[k], k * EXTRA);
        if (fade > 0) this.farBucket(car.far!, car.layers).push(car.rootMatrix, 0, car, null, fade);
      }
      if (this.warm) this.drawWarm();
      for (const b of this.buckets.values()) b.end();
      for (const b of this.farBuckets.values()) b.end();
      this.remember(n, all);
    }
    if (FAR_LOG) {
      let parts = 0;
      let farN = 0;
      for (const b of this.buckets.values()) parts += b.count ? 1 : 0;
      for (const b of this.farBuckets.values()) farN += b.count;
      this.lastDraws.push({ h: heightPx, pxPerM: +pxPerM.toFixed(1), partDraws: parts, farCars: farN, cars: this.frameCars.length, kept });
      if (this.lastDraws.length > 24) this.lastDraws.shift();
    }
  }

  /**
   * Whether the buffers already hold what this render wants: the same cars in the same order, each at the same point
   * of its handover, the same `all`, and the same buckets as the fill that wrote them. The warm-up's parked rigs are
   * read from their own meshes every render, so a frame that holds them always writes
   */
  private sameAsLast(n: number, all: boolean): boolean {
    if (this.warm || this.lastCount !== n || this.lastAll !== all || this.lastStructure !== this.structure) return false;
    for (let i = 0; i < n; i++) if (this.lastCars[i] !== this.passCars[i] || this.lastFade[i] !== this.passFade[i]) return false;
    return true;
  }

  /** Keeps what this fill wrote, for the renders of this frame that follow it */
  private remember(n: number, all: boolean): void {
    if (this.warm) {
      this.lastCount = -1;
      return;
    }
    for (let i = 0; i < n; i++) {
      this.lastCars[i] = this.passCars[i];
      this.lastFade[i] = this.passFade[i];
    }
    this.lastCars.length = n;
    this.lastFade.length = n;
    this.lastCount = n;
    this.lastAll = all;
    // Read after the fill: it may have made a far level's draw of its own
    this.lastStructure = this.structure;
  }

  /** `?carFarLog`: the last renders' sizes and what they drew (checks) */
  readonly lastDraws: { h: number; pxPerM: number; partDraws: number; farCars: number; cars: number; kept: boolean }[] = [];

  /** The car at `root` draws its own meshes again (it came close, became a ghost, left the field) */
  release(root: THREE.Object3D): void {
    const parts = this.cars.get(root);
    if (!parts) return;
    for (const p of parts.parts) this.restore(p);
  }

  /** Forgets a car (its rig is being disposed): its meshes get their layers back first */
  forget(root: THREE.Object3D): void {
    this.release(root);
    this.cars.get(root)?.far?.release(root);
    this.cars.delete(root);
  }

  dispose(): void {
    for (const b of this.buckets.values()) b.dispose();
    this.buckets.clear();
    for (const b of this.farBuckets.values()) b.dispose();
    this.farBuckets.clear();
    this.structure++;
    this.lastCount = -1;
    this.lastCars.length = 0;
    this.lastFade.length = 0;
    this.passCars.length = 0;
    this.passFade.length = 0;
    for (const m of this.farModels.values()) m.dispose();
    this.farModels.clear();
    for (const m of this.shared.values()) m.dispose();
    this.shared.clear();
    this.sheet?.dispose();
    this.sheet = null;
  }

  /**
   * Live instanced draws and the instances in them, and how many renders have packed the buffers against how many
   * found them already right (debugging, tests, the perf harness)
   */
  stats(): { draws: number; instances: number; written: number; kept: number } {
    let draws = 0;
    let instances = 0;
    for (const b of [...this.buckets.values(), ...this.farBuckets.values()]) {
      if (b.mesh.visible && b.mesh.count > 0) {
        draws++;
        instances += b.mesh.count;
      }
    }
    return { draws, instances, written: this.fills.written, kept: this.fills.kept };
  }

  private restore(p: Part): void {
    if (!p.hidden) return;
    p.mesh.layers.mask = p.mask;
    p.hidden = false;
  }

  private partsOf(root: THREE.Object3D, nowMs: number): CarParts {
    let c = this.cars.get(root);
    if (!c) {
      c = {
        parts: [],
        known: new WeakSet(),
        nextScanMs: 0,
        buckets: [],
        owns: [],
        lenses: [],
        glowRear: 0,
        glowFront: 0,
        matrices: new Float32Array(64 * 16),
        extras: new Float32Array(64 * EXTRA),
        count: 0,
        grime: 0,
        wet: 0,
        speed: 0,
        plane: new THREE.Vector4(0, 1, 0, 0),
        lamp: new THREE.Color(),
        lit: false,
        center: new THREE.Vector3(),
        radius: 0,
        far: null,
        farKey: "",
        farRow: -1,
        rootMatrix: new Float32Array(16),
        meshes: [],
        layers: 1,
      };
      this.cars.set(root, c);
    }
    if (nowMs >= c.nextScanMs) {
      c.nextScanMs = nowMs + RESCAN_MS;
      const cc = c;
      root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (cc.known.has(mesh) || !poolable(mesh)) return;
        cc.known.add(mesh);
        cc.parts.push({ mesh, mask: mesh.layers.mask, hidden: false, bucket: null, geometry: null, material: null, shared: null, layers: -1 });
      });
      // Meshes the rig dropped (a rebuilt model): give them their layers back and let them go
      if (cc.parts.some((p) => p.mesh.parent === null || !isUnder(p.mesh, root))) {
        cc.parts = cc.parts.filter((p) => {
          if (p.mesh.parent !== null && isUnder(p.mesh, root)) return true;
          this.restore(p);
          cc.known.delete(p.mesh);
          return false;
        });
      }
      // Its far level follows its meshes: another set is another model
      if (cc.meshes.length !== cc.parts.length || cc.parts.some((p, i) => p.mesh !== cc.meshes[i])) {
        cc.meshes = cc.parts.map((p) => p.mesh);
        const key = farModelKey(cc.meshes);
        if (key !== cc.farKey) {
          cc.far?.release(root);
          cc.far = null;
          cc.farKey = key;
        }
      }
    }
    return c;
  }

  private bucketFor(p: Part): Bucket | null {
    const mesh = p.mesh;
    // Tyres and paint are looked up each time: the shared tyre changes when its first car changes compound, a livery
    // is drawn by the car itself until its atlas is on the sheet
    const same = p.bucket !== null && p.geometry === mesh.geometry && p.layers === p.mask;
    if (same && p.material === mesh.material && !isDynamic(mesh.material)) return p.bucket;
    if (same && !Array.isArray(mesh.material)) {
      // A tyre or a painted zone: the same shared material as last time keeps its bucket
      const resolved = this.sharedFor(mesh.material);
      if (resolved && resolved.material === p.shared) {
        p.material = mesh.material;
        return p.bucket;
      }
    }
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const shared: THREE.Material[] = [];
    let vary: Vary = null;
    for (const own of mats) {
      const resolved = this.sharedFor(own);
      if (!resolved) return null;
      if (resolved.vary) {
        // One varying material per mesh (a multi-material mesh with one is drawn per car)
        if (vary || mats.length > 1) return null;
        vary = resolved.vary;
      }
      shared.push(resolved.material);
    }
    const key = `${mesh.geometry.id}|${shared.map((m) => m.id).join(",")}|${p.mask}|${mesh.castShadow ? 1 : 0}${mesh.receiveShadow ? 1 : 0}|${mesh.renderOrder}`;
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = new Bucket(this.group, mesh.geometry, Array.isArray(mesh.material) ? shared : shared[0], vary, p.mask, mesh.castShadow, mesh.receiveShadow, mesh.renderOrder);
      this.buckets.set(key, bucket);
      this.structure++;
    }
    p.bucket = bucket;
    p.geometry = mesh.geometry;
    p.material = mesh.material;
    p.shared = shared.length === 1 ? shared[0] : null;
    p.layers = p.mask;
    return bucket;
  }

  /**
   * A painted zone: the pool's shared paint for its zone, frame and finish once its livery is on the sheet (or it has
   * none on), else the car's own material (its own draw)
   */
  private paintFor(own: THREE.Material, source: THREE.Material): { material: THREE.Material; vary: Vary } {
    const lv = poolLiveryOf(own);
    if (!lv) return OWN(own);
    const on = lv.enabled.value > 0.5;
    const atlas = lv.atlas.value;
    if (on) {
      this.sheet ??= new LiverySheet(this.sheetTile);
      this.sheetU.value = this.sheet.texture;
      if (!this.sheet.tileOf(atlas)) return OWN(own);
    }
    // The finish (roughness, metalness, coat, specular) comes per instance; a coat or none compiles apart
    const p = own as THREE.MeshPhysicalMaterial;
    const coat = (p.clearcoat ?? 0) > 0;
    const last = this.lastPaint.get(own);
    if (last && last.coat === coat && last.map === p.map) return last.answer;
    const frame = poolLiveryFrameKey(own);
    if (frame === null) return OWN(own);
    // A ported car's skin may give its paint its own textures: only cars with the same ones share
    const maps = `${p.map?.id ?? -1},${p.normalMap?.id ?? -1},${p.roughnessMap?.id ?? -1},${p.metalnessMap?.id ?? -1}`;
    const key = `${source.id}|paint|${frame}|${coat ? 1 : 0}|${maps}`;
    let m = this.shared.get(key);
    if (!m) {
      m = lv.make(this.sheetU);
      prepareCarSurfaceMaterial(m);
      patchPoolFinish(m);
      this.prepared.add(m);
      this.shared.set(key, m);
    }
    const answer = { material: m, vary: "paint" as Vary };
    this.lastPaint.set(own, { coat, map: p.map, answer });
    return answer;
  }

  /** Each painted surface's last shared paint, while its coat stays on (or off) */
  private readonly lastPaint = new WeakMap<THREE.Material, { coat: boolean; map: THREE.Texture | null; answer: { material: THREE.Material; vary: Vary } }>();

  /** The material the pool draws `own` with, and what varies per instance */
  private sharedFor(own: THREE.Material): { material: THREE.Material; vary: Vary } | null {
    const src = perCarCopyOf(own);
    let material: THREE.Material;
    let vary: Vary = null;
    if (!src) material = own;
    else if (src.vary === "tyre") {
      const m = tyrePoolMaterial(own);
      if (!m) return null;
      material = m;
    } else if (src.vary === "paint") {
      const resolved = this.paintFor(own, src.source);
      material = resolved.material;
      vary = resolved.vary;
    } else {
      const std = own as THREE.MeshStandardMaterial;
      if (!std.isMeshStandardMaterial) return null;
      vary = src.vary;
      const key = `${src.source.id}|${vary}|${std.map?.id ?? -1}|${std.emissiveMap?.id ?? -1}`;
      let m = this.shared.get(key);
      if (!m) {
        m = sharedCopy(std, vary);
        this.shared.set(key, m);
      }
      material = m;
    }
    // Each patch once: the dirt's again once lamps came on wrapped it a second time (a second dirt pass, and a new
    // program for every shared material mid-race)
    if (!this.prepared.has(material)) {
      this.prepared.add(material);
      prepareCarSurfaceMaterial(material);
    }
    if (this.lampsOn && !lampPrepared.has(material)) {
      prepareLampMaterial(material);
      lampPrepared.add(material);
    }
    return { material, vary };
  }
}

const lampPrepared = new WeakSet<THREE.Material>();

function isDynamic(material: THREE.Material | THREE.Material[]): boolean {
  if (Array.isArray(material)) return false;
  const vary = perCarCopyOf(material)?.vary;
  return vary === "tyre" || vary === "paint";
}

/** A mesh the pool can draw: plain meshes (no skinning, morphs or instancing of their own) */
function poolable(mesh: THREE.Mesh): boolean {
  if (!mesh.isMesh || (mesh as THREE.SkinnedMesh).isSkinnedMesh || (mesh as THREE.InstancedMesh).isInstancedMesh) return false;
  if ((mesh as unknown as { isBatchedMesh?: boolean }).isBatchedMesh) return false;
  const g = mesh.geometry;
  if (!g || !g.attributes.position || Object.keys(g.morphAttributes).length > 0) return false;
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  for (const m of mats) if (!m || (m as unknown as { isShaderMaterial?: boolean }).isShaderMaterial) return false;
  return true;
}

function shownUnder(obj: THREE.Object3D, root: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = obj; o; o = o.parent) {
    if (!o.visible) return false;
    if (o === root) return true;
  }
  return false;
}

function isUnder(obj: THREE.Object3D, root: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = obj; o; o = o.parent) if (o === root) return true;
  return false;
}
