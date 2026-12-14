import * as THREE from "three";
import type { BuiltTrackData } from "@/lib/track-data";
import { offroadPlaceholderTexture, offroadUniforms } from "./offroad-uniforms";
import { clipAxis } from "./track-state-map";

/**
 * Ultra's off-road map: what the cars do to the gravel and the grass beside the road, kept like the track's state map
 * (track-state-map.ts: square tiles of world XZ packed into one atlas, an index texture mapping each tile of the grid
 * to its slot), but only where a car has been: a tile gets a slot the first time a wheel runs off the road in it, and
 * when every slot is taken the one stamped longest ago is given up (its marks go). Channels:
 *   red    rut depth in a gravel trap: each pass of a tyre digs it deeper; it stays for the session
 *   green  grass flattened by a tyre; it springs back over about 40 s
 *   blue   gravel pushed up into a low ridge either side of a rut; it stays
 *   alpha  grass worn by tyres (more when they slide); it fades over minutes
 *
 * Read on WebGPU only: the gravel's surface detail (webgpu/surface-detail.ts) digs the ruts in by parallax and tilts
 * the light across them, and the grass blades by the road (webgpu/grass-blades.ts) lie down where the green says. Fed
 * by the track's state map, which hands over each wheel segment that runs off the paved road (`stampWheel`). Built only
 * when an Ultra plan on WebGPU asks for the ruts or the grass, so WebGL sessions draw and allocate nothing here.
 */

/** A tile's side (m), its texels a side (12.5 cm a texel), and the atlas's side in texels (16 x 16 slots) */
const TILE_M = 16;
const TILE_TEXELS = 128;
const ATLAS_TEXELS = 2048;
const SLOTS_PER_ROW = ATLAS_TEXELS / TILE_TEXELS;
const SLOTS = SLOTS_PER_ROW * SLOTS_PER_ROW;
/** How far past the road's edge the grid reaches (m): the widest gravel traps and run-off grass */
const MARGIN_M = 60;
/** Vertices one frame's stamps and slot clears may hold */
const MAX_VERTS = 12288;
const MAX_CLEARS = 32;

/** One pass of a tyre adds this much (in 1/255 steps): rut depth, ridge, flattened grass, worn grass (and sliding) */
const RUT_PASS = 46;
const RIDGE_PASS = 34;
const FLAT_PASS = 255;
const WEAR_PASS = 6;
const WEAR_SLIDE_PASS = 40;
/** Seconds per 1/255 of fade: flattened grass, worn grass (ruts and ridges stay) */
const FLAT_FADE_S = 0.16;
const WEAR_FADE_S = 2.5;
/** A ridge's reach past the tyre's edge (m) */
const RIDGE_OUT_M = 0.22;
/** A tyre flattens grass a little wider than its tread (m) */
const GRASS_EXTRA_M = 0.1;

/** Surface codes (tyre-slide-fx.ts SURFACE_CODE): paved run-off (2) takes no ruts */
const GRAVEL = 4;
const GRASS = 3;

export interface OffroadStats {
  enabled: boolean;
  slotsUsed: number;
  evictions: number;
  gravelSegments: number;
  grassSegments: number;
  lastVerts: number;
  lastCpuMs: number;
}

/** A pass's profile across a tyre: strip edges (as shares of the half width) and the level at each edge */
const TREAD_EDGES = [-1, -0.45, 0.45, 1] as const;
const TREAD_LEVEL = [0.25, 1, 1, 0.25] as const;

export class OffroadMap {
  private target: THREE.WebGLRenderTarget | null = null;
  private indexTex: THREE.DataTexture | null = null;
  private readonly minX: number;
  private readonly minZ: number;
  private readonly gridW: number;
  private readonly gridH: number;
  private readonly slotOf: Int32Array;
  private readonly tileOf = new Int32Array(SLOTS).fill(-1);
  private readonly lastUse = new Float64Array(SLOTS);
  private readonly index: Uint8Array;
  private slotsUsed = 0;
  private frame = 0;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(0, 1, 1, 0, -1, 1);
  private readonly stampGeom = new THREE.BufferGeometry();
  private readonly positions = new Float32Array(MAX_VERTS * 3);
  private readonly colors = new Float32Array(MAX_VERTS * 4);
  private readonly stampMesh: THREE.Mesh;
  private readonly clearGeom = new THREE.BufferGeometry();
  private readonly clearPositions = new Float32Array(MAX_CLEARS * 6 * 3);
  private readonly clearMesh: THREE.Mesh;
  private readonly fadeMat: THREE.MeshBasicMaterial;
  private readonly fadeMesh: THREE.Mesh;
  private verts = 0;
  private clears = 0;
  private clearAll = true;
  private readonly fadeClock = [0, 0];
  private cpuMs = 0;
  private readonly stats: OffroadStats = { enabled: false, slotsUsed: 0, evictions: 0, gravelSegments: 0, grassSegments: 0, lastVerts: 0, lastCpuMs: 0 };
  private readonly polyA = new Float64Array(12 * 6);
  private readonly polyB = new Float64Array(12 * 6);
  private readonly clipTmp = new Float64Array(12 * 6);

  constructor(track: BuiltTrackData) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const s of track.samples) {
      const r = (s.width ?? 15) * 0.5 + MARGIN_M;
      minX = Math.min(minX, s.position.x - r);
      maxX = Math.max(maxX, s.position.x + r);
      minZ = Math.min(minZ, s.position.z - r);
      maxZ = Math.max(maxZ, s.position.z + r);
    }
    if (!Number.isFinite(minX)) minX = maxX = minZ = maxZ = 0;
    this.minX = minX;
    this.minZ = minZ;
    this.gridW = Math.max(1, Math.ceil((maxX - minX) / TILE_M) + 1);
    this.gridH = Math.max(1, Math.ceil((maxZ - minZ) / TILE_M) + 1);
    this.slotOf = new Int32Array(this.gridW * this.gridH).fill(-1);
    this.index = new Uint8Array(this.gridW * this.gridH * 4);

    this.stampGeom.setAttribute("position", new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    this.stampGeom.setAttribute("color", new THREE.BufferAttribute(this.colors, 4).setUsage(THREE.DynamicDrawUsage));
    this.stampGeom.setDrawRange(0, 0);
    const additive = {
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      blendEquationAlpha: THREE.AddEquation,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneFactor,
    } as const;
    const plain = { toneMapped: false, fog: false, depthTest: false, depthWrite: false, side: THREE.DoubleSide } as const;
    this.stampMesh = new THREE.Mesh(this.stampGeom, new THREE.MeshBasicMaterial({ vertexColors: true, ...plain, ...additive }));
    this.stampMesh.frustumCulled = false;
    this.stampMesh.renderOrder = 2;
    // A recycled slot is wiped first: black with zero alpha, written over what is there
    this.clearGeom.setAttribute("position", new THREE.BufferAttribute(this.clearPositions, 3).setUsage(THREE.DynamicDrawUsage));
    this.clearGeom.setDrawRange(0, 0);
    this.clearMesh = new THREE.Mesh(
      this.clearGeom,
      new THREE.MeshBasicMaterial({ color: 0x000000, opacity: 0, transparent: true, blending: THREE.NoBlending, ...plain })
    );
    this.clearMesh.frustumCulled = false;
    this.clearMesh.renderOrder = 0;
    this.fadeMat = new THREE.MeshBasicMaterial({
      color: 0x000000,
      ...plain,
      blending: THREE.CustomBlending,
      blendEquation: THREE.ReverseSubtractEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      blendEquationAlpha: THREE.ReverseSubtractEquation,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneFactor,
    });
    const quad = new THREE.PlaneGeometry(1, 1);
    quad.translate(0.5, 0.5, 0);
    this.fadeMesh = new THREE.Mesh(quad, this.fadeMat);
    this.fadeMesh.frustumCulled = false;
    this.fadeMesh.renderOrder = 1;
    this.scene.add(this.clearMesh, this.fadeMesh, this.stampMesh);
  }

  get enabled(): boolean {
    return this.target !== null;
  }

  /** Builds the atlas (or frees it); what was laid goes with a change */
  setEnabled(on: boolean): void {
    if (on === this.enabled) return;
    if (!on) {
      this.free();
      return;
    }
    const target = new THREE.WebGLRenderTarget(ATLAS_TEXELS, ATLAS_TEXELS, {
      type: THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
    });
    target.texture.colorSpace = THREE.NoColorSpace;
    target.texture.name = "offroad-atlas";
    this.target = target;
    this.index.fill(0);
    this.slotOf.fill(-1);
    this.tileOf.fill(-1);
    this.slotsUsed = 0;
    const index = new THREE.DataTexture(this.index, this.gridW, this.gridH, THREE.RGBAFormat, THREE.UnsignedByteType);
    index.minFilter = THREE.NearestFilter;
    index.magFilter = THREE.NearestFilter;
    index.generateMipmaps = false;
    index.flipY = false;
    index.colorSpace = THREE.NoColorSpace;
    index.needsUpdate = true;
    this.indexTex = index;
    const u = offroadUniforms;
    u.uStateIndex.value = index;
    u.uStateAtlas.value = target.texture;
    u.uStateGrid.value.set(this.minX, this.minZ, 1 / TILE_M, TILE_M / TILE_TEXELS);
    u.uStateGridSize.value.set(this.gridW, this.gridH);
    u.uStateAtlasInfo.value.set(TILE_TEXELS, 1 / ATLAS_TEXELS, 1 / ATLAS_TEXELS);
    u.uStateOn.value = 1;
    this.clearAll = true;
    this.fadeClock.fill(0);
    this.stats.enabled = true;
  }

  /**
   * One wheel's segment off the paved road, from (x0, z0) to (x1, z1): `surface` its code (4 gravel, 3
   * grass), `halfW` the tyre's half width (m), `slide` its skid-mark level (0..1, sliding tears the grass)
   */
  stampWheel(x0: number, z0: number, x1: number, z1: number, surface: number, halfW: number, slide: number): void {
    if (!this.target) return;
    const t0 = performance.now();
    if (surface === GRAVEL) {
      // The rut under the tread, and the gravel it pushes aside into a ridge either side
      this.stampProfile(x0, z0, x1, z1, TREAD_EDGES, TREAD_LEVEL, halfW, RUT_PASS / 255, 0, 0, 0);
      const out = (halfW + RIDGE_OUT_M) / halfW;
      const inner = 0.85;
      this.stampProfile(x0, z0, x1, z1, [-out, -(inner + out) / 2, -inner], [0, 1, 0], halfW, 0, 0, RIDGE_PASS / 255, 0);
      this.stampProfile(x0, z0, x1, z1, [inner, (inner + out) / 2, out], [0, 1, 0], halfW, 0, 0, RIDGE_PASS / 255, 0);
      this.stats.gravelSegments++;
    } else if (surface === GRASS) {
      const w = halfW + GRASS_EXTRA_M;
      const wear = (WEAR_PASS + WEAR_SLIDE_PASS * Math.min(1, Math.max(0, slide))) / 255;
      this.stampProfile(x0, z0, x1, z1, TREAD_EDGES, TREAD_LEVEL, w, 0, FLAT_PASS / 255, 0, wear);
      this.stats.grassSegments++;
    }
    this.cpuMs += performance.now() - t0;
  }

  /** `?profile` testing: a car's four wheels driven through the given surface along a line, `passes` times */
  debugDrive(x0: number, z0: number, x1: number, z1: number, surface: number, passes = 1): void {
    const len = Math.hypot(x1 - x0, z1 - z0);
    if (!(len > 0)) return;
    const px = -(z1 - z0) / len;
    const pz = (x1 - x0) / len;
    const steps = Math.ceil(len / 1.5);
    for (let p = 0; p < passes; p++) {
      for (const side of [-0.8, 0.8]) {
        for (let i = 0; i < steps; i++) {
          const a = i / steps;
          const b = (i + 1) / steps;
          this.stampWheel(x0 + (x1 - x0) * a + px * side, z0 + (z1 - z0) * a + pz * side, x0 + (x1 - x0) * b + px * side, z0 + (z1 - z0) * b + pz * side, surface, 0.17, 0.3);
        }
      }
    }
  }

  private stampProfile(
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    edges: readonly number[],
    levels: readonly number[],
    halfW: number,
    r: number,
    g: number,
    b: number,
    a: number
  ): void {
    const dx = x1 - x0;
    const dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    if (!(len > 0)) return;
    const px = -dz / len;
    const pz = dx / len;
    for (let s = 0; s + 1 < edges.length; s++) {
      const la = edges[s] * halfW;
      const lb = edges[s + 1] * halfW;
      const ka = levels[s];
      const kb = levels[s + 1];
      const p = this.polyA;
      this.setVert(p, 0, x0 + px * la, z0 + pz * la, ka, r, g, b, a);
      this.setVert(p, 1, x1 + px * la, z1 + pz * la, ka, r, g, b, a);
      this.setVert(p, 2, x1 + px * lb, z1 + pz * lb, kb, r, g, b, a);
      this.setVert(p, 3, x0 + px * lb, z0 + pz * lb, kb, r, g, b, a);
      this.emitPolygon(4);
    }
  }

  private setVert(p: Float64Array, i: number, x: number, z: number, k: number, r: number, g: number, b: number, a: number): void {
    const o = i * 6;
    p[o] = x;
    p[o + 1] = z;
    p[o + 2] = r * k;
    p[o + 3] = g * k;
    p[o + 4] = b * k;
    p[o + 5] = a * k;
  }

  /** The slot of grid tile (gx, gz), given one now if it has none (the slot stamped longest ago when all are taken) */
  private slotFor(gx: number, gz: number): number {
    const k = gz * this.gridW + gx;
    let slot = this.slotOf[k];
    if (slot >= 0) {
      this.lastUse[slot] = this.frame;
      return slot;
    }
    // A new slot is wiped before it is drawn into: no more than the frame's clears hold
    if (this.clears >= MAX_CLEARS) return -1;
    if (this.slotsUsed < SLOTS) slot = this.slotsUsed++;
    else {
      let oldest = Infinity;
      for (let s = 0; s < SLOTS; s++) {
        if (this.lastUse[s] < oldest && this.lastUse[s] < this.frame) {
          oldest = this.lastUse[s];
          slot = s;
        }
      }
      if (slot < 0) return -1;
      const was = this.tileOf[slot];
      this.slotOf[was] = -1;
      this.index[was * 4 + 2] = 0;
      this.stats.evictions++;
    }
    this.slotOf[k] = slot;
    this.tileOf[slot] = k;
    this.lastUse[slot] = this.frame;
    this.index[k * 4] = slot % SLOTS_PER_ROW;
    this.index[k * 4 + 1] = Math.floor(slot / SLOTS_PER_ROW);
    this.index[k * 4 + 2] = 255;
    this.index[k * 4 + 3] = 255;
    if (this.indexTex) this.indexTex.needsUpdate = true;
    this.queueClear(slot);
    return slot;
  }

  private queueClear(slot: number): void {
    const u0 = ((slot % SLOTS_PER_ROW) * TILE_TEXELS) / ATLAS_TEXELS;
    const v0 = (Math.floor(slot / SLOTS_PER_ROW) * TILE_TEXELS) / ATLAS_TEXELS;
    const d = TILE_TEXELS / ATLAS_TEXELS;
    const q = [u0, v0, u0 + d, v0, u0 + d, v0 + d, u0, v0, u0 + d, v0 + d, u0, v0 + d];
    const o = this.clears * 18;
    for (let i = 0; i < 6; i++) {
      this.clearPositions[o + i * 3] = q[i * 2];
      this.clearPositions[o + i * 3 + 1] = q[i * 2 + 1];
      this.clearPositions[o + i * 3 + 2] = 0;
    }
    this.clears++;
  }

  /** Clips the polygon in `polyA` to each tile it crosses and writes it into that tile's slot */
  private emitPolygon(n: number): void {
    const src = this.polyA;
    let x0 = Infinity;
    let x1 = -Infinity;
    let z0 = Infinity;
    let z1 = -Infinity;
    for (let i = 0; i < n; i++) {
      x0 = Math.min(x0, src[i * 6]);
      x1 = Math.max(x1, src[i * 6]);
      z0 = Math.min(z0, src[i * 6 + 1]);
      z1 = Math.max(z1, src[i * 6 + 1]);
    }
    const gx0 = Math.max(0, Math.floor((x0 - this.minX) / TILE_M));
    const gx1 = Math.min(this.gridW - 1, Math.floor((x1 - this.minX) / TILE_M));
    const gz0 = Math.max(0, Math.floor((z0 - this.minZ) / TILE_M));
    const gz1 = Math.min(this.gridH - 1, Math.floor((z1 - this.minZ) / TILE_M));
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const tx0 = this.minX + gx * TILE_M;
        const tz0 = this.minZ + gz * TILE_M;
        let poly = src;
        let count = n;
        if (x0 < tx0 || x1 > tx0 + TILE_M || z0 < tz0 || z1 > tz0 + TILE_M) {
          const work = this.polyB;
          work.set(src.subarray(0, n * 6));
          count = clipAxis(work, count, 0, tx0, 1, this.clipTmp);
          count = clipAxis(work, count, 0, tx0 + TILE_M, -1, this.clipTmp);
          count = clipAxis(work, count, 1, tz0, 1, this.clipTmp);
          count = clipAxis(work, count, 1, tz0 + TILE_M, -1, this.clipTmp);
          if (count < 3) continue;
          poly = work;
        }
        const slot = this.slotFor(gx, gz);
        if (slot < 0) continue;
        this.writeFan(poly, count, slot % SLOTS_PER_ROW, Math.floor(slot / SLOTS_PER_ROW), tx0, tz0);
      }
    }
  }

  private writeFan(p: Float64Array, n: number, sx: number, sy: number, tx0: number, tz0: number): void {
    const tris = n - 2;
    if (this.verts + tris * 3 > MAX_VERTS) return;
    const texPerM = TILE_TEXELS / TILE_M;
    const ou = sx * TILE_TEXELS;
    const ov = sy * TILE_TEXELS;
    const inv = 1 / ATLAS_TEXELS;
    const pos = this.positions;
    const col = this.colors;
    for (let t = 0; t < tris; t++) {
      for (let j = 0; j < 3; j++) {
        const o = (j === 0 ? 0 : t + j) * 6;
        const v = this.verts++;
        pos[v * 3] = (ou + (p[o] - tx0) * texPerM) * inv;
        pos[v * 3 + 1] = (ov + (p[o + 1] - tz0) * texPerM) * inv;
        pos[v * 3 + 2] = 0;
        col[v * 4] = p[o + 2];
        col[v * 4 + 1] = p[o + 3];
        col[v * 4 + 2] = p[o + 4];
        col[v * 4 + 3] = p[o + 5];
      }
    }
  }

  /**
   * What draws into the map, to build its programs ahead: its scene, camera and target, and a switch that shows every
   * mesh of it (the stamp shows only once marks are laid, and its first draw compiled mid-drive). null while off
   */
  forCompile(): { scene: THREE.Scene; camera: THREE.Camera; target: THREE.WebGLRenderTarget; showAll(): () => void } | null {
    if (!this.target) return null;
    return {
      scene: this.scene,
      camera: this.camera,
      target: this.target,
      showAll: () => {
        const was = [this.clearMesh.visible, this.fadeMesh.visible, this.stampMesh.visible];
        this.clearMesh.visible = this.fadeMesh.visible = this.stampMesh.visible = true;
        return () => {
          [this.clearMesh.visible, this.fadeMesh.visible, this.stampMesh.visible] = was;
        };
      },
    };
  }

  /** Draws this frame's slot clears, fades and stamps into the atlas (once a frame, before the scene) */
  render(renderer: THREE.WebGLRenderer, dt: number): void {
    this.frame++;
    if (!this.target) return;
    const t0 = performance.now();
    const d = Math.min(0.25, Math.max(0, dt));
    const periods = [FLAT_FADE_S, WEAR_FADE_S];
    const steps = [0, 0];
    let fade = false;
    for (let c = 0; c < 2; c++) {
      this.fadeClock[c] += d;
      const n = Math.floor(this.fadeClock[c] / periods[c]);
      if (n > 0) {
        this.fadeClock[c] -= n * periods[c];
        steps[c] = Math.min(255, n);
        fade = true;
      }
    }
    const verts = this.verts;
    const clears = this.clears;
    this.verts = 0;
    this.clears = 0;
    // Nothing laid yet: the fades have nothing to take
    if (this.slotsUsed === 0 && !this.clearAll) {
      this.stats.lastVerts = 0;
      return;
    }
    if (!fade && verts === 0 && clears === 0 && !this.clearAll) return;
    this.fadeMesh.visible = fade;
    if (fade) {
      this.fadeMat.color.setRGB(0, steps[0] / 255, 0);
      this.fadeMat.opacity = steps[1] / 255;
    }
    this.clearMesh.visible = clears > 0;
    if (clears > 0) {
      const a = this.clearGeom.getAttribute("position") as THREE.BufferAttribute;
      a.clearUpdateRanges();
      a.addUpdateRange(0, clears * 18);
      a.needsUpdate = true;
      this.clearGeom.setDrawRange(0, clears * 6);
    }
    this.stampMesh.visible = verts > 0;
    if (verts > 0) {
      const pa = this.stampGeom.getAttribute("position") as THREE.BufferAttribute;
      const ca = this.stampGeom.getAttribute("color") as THREE.BufferAttribute;
      pa.clearUpdateRanges();
      ca.clearUpdateRanges();
      pa.addUpdateRange(0, verts * 3);
      ca.addUpdateRange(0, verts * 4);
      pa.needsUpdate = true;
      ca.needsUpdate = true;
      this.stampGeom.setDrawRange(0, verts);
    }
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevXr = renderer.xr.enabled;
    renderer.xr.enabled = false;
    renderer.autoClear = false;
    renderer.setRenderTarget(this.target);
    if (this.clearAll) {
      this.clearAll = false;
      const prevColor = renderer.getClearColor(new THREE.Color());
      const prevAlpha = renderer.getClearAlpha();
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, false, false);
      renderer.setClearColor(prevColor, prevAlpha);
    }
    if (fade || verts > 0 || clears > 0) renderer.render(this.scene, this.camera);
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
    renderer.xr.enabled = prevXr;
    this.stats.slotsUsed = this.slotsUsed;
    this.stats.lastVerts = verts;
    this.stats.lastCpuMs = this.cpuMs + (performance.now() - t0);
    this.cpuMs = 0;
  }

  getStats(): Readonly<OffroadStats> {
    return this.stats;
  }

  /** The atlas, for inspection (`?profile`) */
  get atlas(): THREE.WebGLRenderTarget | null {
    return this.target;
  }

  private free(): void {
    this.target?.dispose();
    this.indexTex?.dispose();
    this.target = null;
    this.indexTex = null;
    const u = offroadUniforms;
    u.uStateOn.value = 0;
    u.uStateIndex.value = offroadPlaceholderTexture;
    u.uStateAtlas.value = offroadPlaceholderTexture;
    this.stats.enabled = false;
  }

  dispose(): void {
    this.free();
    this.stampGeom.dispose();
    this.clearGeom.dispose();
    (this.stampMesh.material as THREE.Material).dispose();
    (this.clearMesh.material as THREE.Material).dispose();
    this.fadeMesh.geometry.dispose();
    this.fadeMat.dispose();
  }
}
