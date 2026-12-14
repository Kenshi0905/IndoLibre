import * as THREE from "three";
import type { GroundHit, GroundQuery } from "@/lib/sim/f12026-car/TrackColliderQuery";
import type { BuiltTrackData } from "@/lib/track-data";
import { DETAIL_LAYER } from "./layers";
import { queueCompile } from "./compile-queue";
import { applyNodePatch, nodePatchesActive } from "./node-patches";
import { offroadUniforms } from "./offroad-uniforms";
import { surfaceKindForName } from "./surface-detail";

/**
 * Ultra's trackside grass (WebGPU): short instanced blades on the grass along both edges of the road, which lie down
 * where cars have run over them (the green channel of the off-road map, offroad-map.ts) and stand back up as it fades.
 *
 * The verge is cut into pieces of road (CHUNK_M long, each side apart) and a piece is planted the first time the
 * camera comes near: the ground is probed on a coarse grid across the band (only points whose surface is grass, at
 * their height), then clumps are scattered over those cells. A piece's clumps are stored in random order, so drawing
 * the first N thins it evenly: far pieces draw fewer, and the shader collapses each clump past its own share of the
 * distance fade, so the thinning is a dither rather than a line. Pieces are a fixed pool of meshes rewritten in place
 * (no geometry is freed while the session runs). The blades' shape, bend and colour are the node patch
 * "grass-blades" (webgpu/grass-blades.ts); on WebGL nothing here is built.
 */

/** A piece of verge: road length (m), the band's reach past the road's edge (m), and where it starts (m) */
const CHUNK_M = 16;
const BAND_M = 6.5;
const EDGE_GAP_M = 0.35;
/** The probe grid's spacing along and across the road (m) */
const PROBE_ALONG_M = 1.0;
const PROBE_ACROSS_M = 0.8;
/** Clumps per square metre of grass, and the most one piece holds */
const CLUMPS_PER_M2 = 7;
const CAPACITY = 1100;
/** Blades per clump and segments per blade */
const BLADES = 4;
const SEGMENTS = 3;
/** Pieces are planted within this distance of the camera, drawn within the fade's far end, and recycled past it */
const PLANT_M = 110;
export const GRASS_FADE_M: readonly [number, number] = [28, 70];
/** Meshes in the pool */
const POOL = 40;
/** CPU time a frame may spend planting (ms) */
const PLANT_BUDGET_MS = 1.5;
/** The blades' colour when the circuit's grass gives none (linear) */
const DEFAULT_GRASS = new THREE.Color(0.075, 0.12, 0.035);

interface Piece {
  /** Centre of the piece's band (world), and a radius round it */
  cx: number;
  cz: number;
  radius: number;
  i0: number;
  i1: number;
  side: 1 | -1;
  /** Pool slot drawing it, -1 when not planted */
  slot: number;
  /** Planted and found to hold no grass */
  empty: boolean;
}

interface Slot {
  mesh: THREE.Mesh;
  geometry: THREE.InstancedBufferGeometry;
  clumps: THREE.InstancedBufferAttribute;
  count: number;
  piece: number;
}

export interface GrassEdgeStats {
  pieces: number;
  planted: number;
  drawnClumps: number;
  lastPlantMs: number;
}

/** The node patch's arguments (webgpu/grass-blades.ts) */
export interface GrassBladeArgs {
  offroad: typeof offroadUniforms;
  colour: { value: THREE.Color };
  fade: readonly [number, number];
}

const _hit = { height: 0 } as GroundHit;
/** Points along the lap where `takeColourFrom` looks down at the verge (each side) */
const VERGE_PROBES = 8;

/** Verge hits `measureColour` samples at most, and the texture's span round each (uv units: a few metres of a
 * circuit-wide ground image) */
const MAX_VERGE_SAMPLES = 16;
const VERGE_UV_SPAN = 0.004;

/** One quad per sample, each filling its own pixel of an n x 1 target, its uvs a small window round the hit */
function sampleQuads(uvs: readonly THREE.Vector2[]): THREE.BufferGeometry {
  const n = uvs.length;
  const pos = new Float32Array(n * 12);
  const uv = new Float32Array(n * 8);
  const index: number[] = [];
  const h = VERGE_UV_SPAN / 2;
  uvs.forEach((c, i) => {
    const x0 = -1 + (2 * i) / n;
    const x1 = -1 + (2 * (i + 1)) / n;
    pos.set([x0, -1, 0, x1, -1, 0, x1, 1, 0, x0, 1, 0], i * 12);
    uv.set([c.x - h, c.y - h, c.x + h, c.y - h, c.x + h, c.y + h, c.x - h, c.y + h], i * 8);
    index.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  g.setIndex(index);
  return g;
}

/** What `measureColour` draws and reads back with (three's WebGPU renderer; WebGL's lacks the async read) */
export interface GpuReadback {
  getRenderTarget(): THREE.RenderTarget | null;
  setRenderTarget(target: THREE.RenderTarget | null): void;
  render(scene: THREE.Object3D, camera: THREE.Camera): void;
  getMRT?(): unknown;
  setMRT?(mrt: unknown): void;
  readRenderTargetPixelsAsync?(target: THREE.RenderTarget, x: number, y: number, w: number, h: number): Promise<ArrayLike<number>>;
}

/** A ray's hit as the verge's ground: a shown, opaque, standard circuit material that is not road, kerb or gravel */
function vergeMaterial(hit: THREE.Intersection): THREE.MeshStandardMaterial | null {
  const mesh = hit.object as THREE.Mesh;
  if (!mesh.isMesh) return null;
  for (let o: THREE.Object3D | null = mesh; o; o = o.parent) if (!o.visible) return null;
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  const mat = (hit.face && Array.isArray(mesh.material) ? mats[hit.face.materialIndex] : mats[0]) as THREE.MeshStandardMaterial | undefined;
  if (!mat?.isMeshStandardMaterial || !mat.visible || mat.transparent || mat.metalness > 0.5) return null;
  if (/paint|line|marking/i.test(mat.name)) return null;
  const kind = surfaceKindForName(mat.name);
  return kind === null || kind === "grass" ? mat : null;
}

/** Hits on one verge material: how many, their uvs, and the sum of their vertex colours (over `tinted` of them) */
interface VergeVotes {
  n: number;
  uvs: THREE.Vector2[];
  tint: THREE.Color;
  tinted: number;
}

/** Adds the vertex colour at a ray's hit to `sum` when its material draws vertex colours; false when it does not */
function addVertexColour(hit: THREE.Intersection, sum: THREE.Color): boolean {
  const mesh = hit.object as THREE.Mesh;
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  const mat = hit.face && Array.isArray(mesh.material) ? mats[hit.face.materialIndex] : mats[0];
  const col = mesh.geometry.getAttribute("color") as THREE.BufferAttribute | undefined;
  if (!mat?.vertexColors || !col || !hit.face || !hit.barycoord) return false;
  const { a, b, c } = hit.face;
  const w = hit.barycoord;
  sum.r += col.getX(a) * w.x + col.getX(b) * w.y + col.getX(c) * w.z;
  sum.g += col.getY(a) * w.x + col.getY(b) * w.y + col.getY(c) * w.z;
  sum.b += col.getZ(a) * w.x + col.getZ(b) * w.y + col.getZ(c) * w.z;
  return true;
}

/** A seeded random number (mulberry32) */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One clump's blades: per vertex (height share 0..1, side -1..1, the blade's facing (rad), the blade's own random) */
function clumpGeometry(): { position: Float32Array; blade: Float32Array; index: Uint16Array } {
  const perBlade = SEGMENTS * 2 + 1;
  const position = new Float32Array(BLADES * perBlade * 3);
  const blade = new Float32Array(BLADES * perBlade * 4);
  const index: number[] = [];
  const r = rng(91);
  for (let b = 0; b < BLADES; b++) {
    const facing = (b / BLADES) * Math.PI + r() * 0.6;
    const own = r();
    const base = b * perBlade;
    for (let s = 0; s <= SEGMENTS; s++) {
      const t = s / SEGMENTS;
      const sides = s === SEGMENTS ? [0] : [-1, 1];
      for (const side of sides) {
        const v = base + (s === SEGMENTS ? SEGMENTS * 2 : s * 2 + (side > 0 ? 1 : 0));
        blade.set([t, side, facing, own], v * 4);
        // A stand-in for the bounds; the shader places every vertex
        position.set([side * 0.01, t * 0.2, 0], v * 3);
      }
    }
    for (let s = 0; s < SEGMENTS; s++) {
      const a = base + s * 2;
      if (s < SEGMENTS - 1) index.push(a, a + 1, a + 3, a, a + 3, a + 2);
      else index.push(a, a + 1, base + SEGMENTS * 2);
    }
  }
  return { position, blade, index: new Uint16Array(index) };
}

export class GrassEdge {
  readonly group = new THREE.Group();
  private readonly pieces: Piece[] = [];
  private readonly slots: Slot[] = [];
  private readonly material: THREE.MeshStandardMaterial;
  private readonly colour = { value: DEFAULT_GRASS.clone() };
  /** Where the blades' colour came from (`?profile` checks): the material, its hits, and how many were tinted */
  colourFrom = "default";
  /** The verge's texture and colour while its mean waits for the GPU (`measureColour`) */
  private pendingMap: { map: THREE.Texture; colour: THREE.Color; uvs: THREE.Vector2[] } | null = null;
  private enabled = false;
  private frame = 0;
  private readonly stats: GrassEdgeStats = { pieces: 0, planted: 0, drawnClumps: 0, lastPlantMs: 0 };

  constructor(
    private readonly track: BuiltTrackData,
    private readonly ground: GroundQuery
  ) {
    this.group.name = "Trackside_Grass";
    this.group.matrixAutoUpdate = false;
    this.group.visible = false;
    this.material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0, side: THREE.DoubleSide });
    // The blades leave the depth to the verge under them (drawn after the opaque scene, still hidden behind it): the
    // screen-space occlusion read their thin edges as deep creases and drew every blade near black
    this.material.depthWrite = false;
    this.material.name = "trackside-grass";
    const args: GrassBladeArgs = { offroad: offroadUniforms, colour: this.colour, fade: GRASS_FADE_M };
    applyNodePatch("grass-blades", this.material, args);
    this.cutPieces();
    const g = clumpGeometry();
    const position = new THREE.BufferAttribute(g.position, 3);
    const blade = new THREE.BufferAttribute(g.blade, 4);
    const index = new THREE.BufferAttribute(g.index, 1);
    for (let i = 0; i < POOL; i++) {
      const geometry = new THREE.InstancedBufferGeometry();
      geometry.setIndex(index);
      geometry.setAttribute("position", position);
      geometry.setAttribute("blade", blade);
      const clumps = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4);
      clumps.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute("clump", clumps);
      geometry.instanceCount = 0;
      geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1);
      const mesh = new THREE.Mesh(geometry, this.material);
      mesh.name = `Trackside_Grass_${i}`;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.renderOrder = 1;
      mesh.visible = false;
      mesh.matrixAutoUpdate = false;
      mesh.layers.set(DETAIL_LAYER);
      this.group.add(mesh);
      this.slots.push({ mesh, geometry, clumps, count: 0, piece: -1 });
    }
    this.stats.pieces = this.pieces.length;
  }

  /** Whether a WebGPU session can draw the blades (their node patch is registered) */
  static available(): boolean {
    return nodePatchesActive();
  }

  /**
   * The verge's colour for the blades: the circuit material a ray straight down meets at grass points along the verge
   * (the one met most), its colour times its texture where the rays met it. That texture is read on the GPU
   * (`measureColour`: a circuit's ground is often one compressed image over the whole map, whose mean is the trees' and
   * the roads' as much as the verge's); meanwhile, and with no hits, its mean as read here, or the first grass-named
   * material's.
   */
  takeColourFrom(root: THREE.Object3D): void {
    const votes = new Map<THREE.MeshStandardMaterial, VergeVotes>();
    const s = this.track.samples;
    const ray = new THREE.Raycaster();
    const down = new THREE.Vector3(0, -1, 0);
    const from = new THREE.Vector3();
    const hits: THREE.Intersection[] = [];
    root.updateMatrixWorld();
    for (let k = 0; k < VERGE_PROBES && s.length > 1; k++) {
      const p = s[Math.floor(((k + 0.5) / VERGE_PROBES) * s.length)];
      const half = (p.width ?? 15) / 2;
      for (const side of [1, -1]) {
        const x = p.position.x + p.binormal.x * side * (half + 3);
        const z = p.position.z + p.binormal.z * side * (half + 3);
        if (!this.ground.query(x, z, p.position.y + 30, _hit) || _hit.surface !== "grass") continue;
        ray.set(from.set(x, _hit.height + 5, z), down);
        ray.far = 10;
        hits.length = 0;
        ray.intersectObject(root, true, hits);
        // The ground itself (within a metre of the collider's), not a tree or a fence over it
        const ground = _hit.height;
        const hit = hits.find((h) => Math.abs(h.point.y - ground) < 1 && vergeMaterial(h) !== null);
        const mat = hit ? vergeMaterial(hit) : null;
        if (!hit || !mat) continue;
        const v = votes.get(mat) ?? { n: 0, uvs: [], tint: new THREE.Color(0, 0, 0), tinted: 0 };
        v.n++;
        if (hit.uv) v.uvs.push(hit.uv.clone());
        if (addVertexColour(hit, v.tint)) v.tinted++;
        votes.set(mat, v);
      }
    }
    let picked: THREE.MeshStandardMaterial | null = null;
    for (const [mat, v] of votes) if (!picked || v.n > (votes.get(picked)?.n ?? 0)) picked = mat;
    if (!picked) {
      root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (picked || !mesh.isMesh) return;
        for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
          const std = mat as THREE.MeshStandardMaterial;
          if (!picked && std.isMeshStandardMaterial && surfaceKindForName(std.name) === "grass") picked = std;
        }
      });
    }
    const mat = picked as THREE.MeshStandardMaterial | null;
    if (!mat) return;
    // The blades shine as the ground does (they take its up as their normal too)
    this.material.roughness = mat.roughness;
    // Its colour, tinted by the ground's vertex colours where the rays met it (a grey texture coloured per vertex)
    const v = votes.get(mat);
    this.colourFrom = `${mat.name || "unnamed"}: ${v ? `${v.n} hits, ${v.tinted} tinted` : "by name"}`;
    const colour = mat.color.clone();
    if (v && v.tinted > 0) colour.multiply(v.tint.multiplyScalar(1 / v.tinted));
    const mean = mat.map ? textureMean(mat.map) : null;
    if (!mat.map || mean) this.setColour(mean ? colour.clone().multiply(mean) : colour);
    const uvs = (v?.uvs ?? []).slice(0, MAX_VERGE_SAMPLES);
    if (mat.map && uvs.length > 0) this.pendingMap = { map: mat.map, colour, uvs };
  }

  /**
   * The verge texture where `takeColourFrom`'s rays met it: a few metres round each hit drawn into a pixel of its own
   * on the GPU (a mip that averages them) and read back, the pixels' mean the blades' colour. Through the compile
   * queue, as the draw builds a pipeline
   */
  measureColour(renderer: GpuReadback): Promise<void> {
    const pending = this.pendingMap;
    this.pendingMap = null;
    if (!pending || !renderer.readRenderTargetPixelsAsync) return Promise.resolve();
    return queueCompile(
      renderer,
      async () => {
        const n = pending.uvs.length;
        const target = new THREE.RenderTarget(n, 1, { type: THREE.HalfFloatType, depthBuffer: false });
        const material = new THREE.MeshBasicMaterial({ map: pending.map, toneMapped: false });
        const geometry = sampleQuads(pending.uvs);
        const scene = new THREE.Scene();
        scene.add(new THREE.Mesh(geometry, material));
        const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 2);
        camera.position.z = 1;
        const prevTarget = renderer.getRenderTarget();
        const prevMrt = renderer.getMRT?.() ?? null;
        try {
          renderer.setMRT?.(null);
          renderer.setRenderTarget(target);
          renderer.render(scene, camera);
        } finally {
          renderer.setRenderTarget(prevTarget);
          renderer.setMRT?.(prevMrt);
        }
        try {
          const px = await renderer.readRenderTargetPixelsAsync!(target, 0, 0, n, 1);
          const read = px instanceof Uint16Array ? (i: number) => THREE.DataUtils.fromHalfFloat(px[i]) : (i: number) => Number(px[i]);
          let r = 0;
          let g = 0;
          let b = 0;
          for (let i = 0; i < n; i++) {
            r += read(i * 4);
            g += read(i * 4 + 1);
            b += read(i * 4 + 2);
          }
          if (Number.isFinite(r + g + b)) this.setColour(pending.colour.multiply(new THREE.Color(r / n, g / n, b / n)));
        } finally {
          target.dispose();
          material.dispose();
          geometry.dispose();
        }
      },
      "grass colour"
    );
  }

  private setColour(c: THREE.Color): void {
    // A blade is a little darker than the ground's flat texture round it (it shades itself)
    if (c.r + c.g + c.b > 0.02) this.colour.value.copy(c).multiplyScalar(0.9);
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    this.group.visible = on;
  }

  /** Plants pieces near the camera (within a time budget), recycles far ones, thins what is drawn by distance */
  update(camera: THREE.Vector3): void {
    if (!this.enabled) return;
    this.frame++;
    const t0 = performance.now();
    // Recycle: slots whose piece has fallen behind
    for (const slot of this.slots) {
      if (slot.piece < 0) continue;
      const p = this.pieces[slot.piece];
      const d = Math.hypot(p.cx - camera.x, p.cz - camera.z) - p.radius;
      if (d > PLANT_M * 1.25) {
        p.slot = -1;
        slot.piece = -1;
        slot.mesh.visible = false;
        slot.geometry.instanceCount = 0;
        continue;
      }
      // Draw only the share the nearest blade still keeps (the shader fades each clump on its own)
      const keep = 1 - smoothstep(GRASS_FADE_M[0], GRASS_FADE_M[1], Math.max(0, d));
      const n = Math.ceil(slot.count * keep);
      slot.geometry.instanceCount = n;
      slot.mesh.visible = n > 0;
    }
    // Plant the nearest unplanted pieces in reach
    let planted = 0;
    while (performance.now() - t0 < PLANT_BUDGET_MS) {
      let best = -1;
      let bestD = PLANT_M;
      for (let i = 0; i < this.pieces.length; i++) {
        const p = this.pieces[i];
        if (p.slot >= 0 || p.empty) continue;
        const d = Math.hypot(p.cx - camera.x, p.cz - camera.z) - p.radius;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      if (best < 0) break;
      const slot = this.freeSlot(camera);
      if (!slot) break;
      this.plant(best, slot);
      planted++;
    }
    let drawn = 0;
    for (const slot of this.slots) if (slot.mesh.visible) drawn += slot.geometry.instanceCount;
    this.stats.drawnClumps = drawn;
    if (planted > 0) this.stats.lastPlantMs = performance.now() - t0;
  }

  getStats(): Readonly<GrassEdgeStats> {
    return this.stats;
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const s of this.slots) s.geometry.dispose();
    this.material.dispose();
  }

  /** A slot with no piece, or the one whose piece is furthest from the camera */
  private freeSlot(camera: THREE.Vector3): Slot | null {
    let far: Slot | null = null;
    let farD = -1;
    for (const s of this.slots) {
      if (s.piece < 0) return s;
      const p = this.pieces[s.piece];
      const d = Math.hypot(p.cx - camera.x, p.cz - camera.z);
      if (d > farD) {
        farD = d;
        far = s;
      }
    }
    if (!far || farD < PLANT_M) return null;
    this.pieces[far.piece].slot = -1;
    far.piece = -1;
    return far;
  }

  /** Cuts the lap into pieces of CHUNK_M, each side apart */
  private cutPieces(): void {
    const s = this.track.samples;
    if (s.length < 2) return;
    let i0 = 0;
    let run = 0;
    for (let i = 1; i < s.length; i++) {
      const len = Math.hypot(s[i].position.x - s[i - 1].position.x, s[i].position.z - s[i - 1].position.z);
      // A long jump (a point-to-point road's seam) ends a piece
      if (len > 4 * CHUNK_M) {
        i0 = i;
        run = 0;
        continue;
      }
      run += len;
      if (run >= CHUNK_M || i === s.length - 1) {
        for (const side of [1, -1] as const) this.pieces.push(this.describe(i0, i, side));
        i0 = i;
        run = 0;
      }
    }
  }

  private describe(i0: number, i1: number, side: 1 | -1): Piece {
    const s = this.track.samples;
    const a = s[i0];
    const b = s[i1];
    const mid = s[(i0 + i1) >> 1];
    const lat = side * ((mid.width ?? 15) * 0.5 + EDGE_GAP_M + BAND_M * 0.5);
    const cx = mid.position.x + mid.binormal.x * lat;
    const cz = mid.position.z + mid.binormal.z * lat;
    const radius = Math.hypot(b.position.x - a.position.x, b.position.z - a.position.z) * 0.5 + BAND_M;
    return { cx, cz, radius, i0, i1, side, slot: -1, empty: false };
  }

  /** Probes the piece's band and scatters its clumps into the slot */
  private plant(index: number, slot: Slot): void {
    const p = this.pieces[index];
    const s = this.track.samples;
    const r = rng(index * 7919 + 17);
    const data = slot.clumps.array as Float32Array;
    const across = Math.max(1, Math.round(BAND_M / PROBE_ACROSS_M));
    // The grid's points: along the piece's samples, across the band; height where the ground is grass, NaN elsewhere
    const rows: { x: Float32Array; z: Float32Array; y: Float32Array; tx: number; tz: number }[] = [];
    const addRow = (px: number, py: number, pz: number, bx: number, bz: number, width: number, tx: number, tz: number) => {
      const x = new Float32Array(across + 1);
      const z = new Float32Array(across + 1);
      const y = new Float32Array(across + 1);
      const bl = Math.hypot(bx, bz) || 1;
      const edge = width * 0.5 + EDGE_GAP_M;
      for (let k = 0; k <= across; k++) {
        const lat = p.side * (edge + (BAND_M * k) / across);
        x[k] = px + (bx / bl) * lat;
        z[k] = pz + (bz / bl) * lat;
        y[k] = this.ground.query(x[k], z[k], py + 30, _hit) && _hit.surface === "grass" ? _hit.height : NaN;
      }
      rows.push({ x, z, y, tx, tz });
    };
    // Rows every PROBE_ALONG_M along the piece, between its samples
    for (let i = p.i0; i < p.i1; i++) {
      const a = s[i];
      const b = s[i + 1];
      const len = Math.hypot(b.position.x - a.position.x, b.position.z - a.position.z);
      const steps = Math.max(1, Math.round(len / PROBE_ALONG_M));
      const last = i === p.i1 - 1;
      for (let j = 0; j < steps + (last ? 1 : 0); j++) {
        const t = j / steps;
        const l = (u: number, v: number) => u + (v - u) * t;
        addRow(
          l(a.position.x, b.position.x),
          l(a.position.y, b.position.y),
          l(a.position.z, b.position.z),
          l(a.binormal.x, b.binormal.x),
          l(a.binormal.z, b.binormal.z),
          l(a.width ?? 15, b.width ?? 15),
          b.position.x - a.position.x,
          b.position.z - a.position.z
        );
      }
    }
    // Scatter over every grid cell whose four corners are grass, at their bilinear height
    let n = 0;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let j = 0; j + 1 < rows.length; j++) {
      const A = rows[j];
      const B = rows[j + 1];
      const dir = (((Math.atan2(A.tz, A.tx) / (2 * Math.PI)) % 1) + 1) % 1;
      for (let k = 0; k < across; k++) {
        const y00 = A.y[k];
        const y01 = A.y[k + 1];
        const y10 = B.y[k];
        const y11 = B.y[k + 1];
        if (!(Number.isFinite(y00) && Number.isFinite(y01) && Number.isFinite(y10) && Number.isFinite(y11))) continue;
        // The cell's area from its two diagonals
        const area = 0.5 * Math.abs((B.x[k + 1] - A.x[k]) * (B.z[k] - A.z[k + 1]) - (B.z[k + 1] - A.z[k]) * (B.x[k] - A.x[k + 1]));
        let count = area * CLUMPS_PER_M2;
        while (count > 0 && n < CAPACITY) {
          if (count < 1 && r() > count) break;
          count -= 1;
          const u = r();
          const v = r();
          const x = (A.x[k] * (1 - v) + A.x[k + 1] * v) * (1 - u) + (B.x[k] * (1 - v) + B.x[k + 1] * v) * u;
          const z = (A.z[k] * (1 - v) + A.z[k + 1] * v) * (1 - u) + (B.z[k] * (1 - v) + B.z[k + 1] * v) * u;
          const y = (y00 * (1 - v) + y01 * v) * (1 - u) + (y10 * (1 - v) + y11 * v) * u - 0.015;
          data[n * 4] = x;
          data[n * 4 + 1] = y;
          data[n * 4 + 2] = z;
          // The road's direction (thousandths of a turn) and, as the fraction, the clump's rank (set below)
          data[n * 4 + 3] = Math.floor(dir * 1000);
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
          minY = Math.min(minY, y);
          maxY = Math.max(maxY, y);
          minZ = Math.min(minZ, z);
          maxZ = Math.max(maxZ, z);
          n++;
        }
      }
    }
    if (n === 0) {
      p.empty = true;
      return;
    }
    // Random order, then each clump's rank: drawing the first N thins the piece evenly
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      for (let c = 0; c < 4; c++) {
        const t = data[i * 4 + c];
        data[i * 4 + c] = data[j * 4 + c];
        data[j * 4 + c] = t;
      }
    }
    for (let i = 0; i < n; i++) data[i * 4 + 3] = Math.floor(data[i * 4 + 3]) + Math.min(0.999, i / n);
    slot.clumps.clearUpdateRanges();
    slot.clumps.addUpdateRange(0, n * 4);
    slot.clumps.needsUpdate = true;
    const sphere = slot.geometry.boundingSphere!;
    sphere.center.set((minX + maxX) / 2, (minY + maxY) / 2 + 0.1, (minZ + maxZ) / 2);
    sphere.radius = Math.hypot(maxX - minX, maxY - minY + 0.4, maxZ - minZ) / 2;
    slot.count = n;
    slot.piece = index;
    slot.geometry.instanceCount = n;
    slot.mesh.visible = true;
    p.slot = this.slots.indexOf(slot);
    this.stats.planted++;
  }
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** A texture's mean colour (linear), from its image drawn small; null when its pixels cannot be read */
function textureMean(tex: THREE.Texture): THREE.Color | null {
  const img = tex.image as CanvasImageSource & { width?: number; height?: number };
  if (!img || typeof document === "undefined" || !(img.width && img.height)) return null;
  try {
    const c = document.createElement("canvas");
    c.width = c.height = 8;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, 8, 8);
    const d = ctx.getImageData(0, 0, 8, 8).data;
    let r = 0;
    let g = 0;
    let b = 0;
    for (let i = 0; i < d.length; i += 4) {
      r += d[i];
      g += d[i + 1];
      b += d[i + 2];
    }
    const k = 1 / (255 * 64);
    const col = new THREE.Color(r * k, g * k, b * k);
    return tex.colorSpace === THREE.SRGBColorSpace ? col.convertSRGBToLinear() : col;
  } catch {
    return null;
  }
}
