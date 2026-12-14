import * as THREE from "three";
import { staticShadowRoots, staticRootsSignature } from "./static-shadow-epoch";

/**
 * Leaves out of a reflection face the circuit meshes that have nothing inside that face's view volume.
 *
 * A circuit's scenery is merged per material across the whole circuit (one mesh for every barrier of a kind, every
 * hoarding, every patch of verge), so each mesh's bounding sphere is a kilometre wide and passes every face's frustum
 * test: the probe drew ~110 of them in each 90 degree face, though its 350 m far plane leaves most with no triangle in
 * the face (the lakeside, the village across the circuit). Each mesh's triangles are binned here once, by the cell
 * their centre falls in (a 48 m grid on the ground), into one box per cell that holds them whole; a face draws a mesh
 * only when one of its boxes meets the face's frustum, far plane included. The GPU would have clipped everything left
 * out, so the picture is the same.
 *
 * Only fixed meshes under the static roots (`staticShadowRoots`: the circuit) whose vertices no shader moves (a
 * position node, the drifting objects' slots), and only after their boxes are built:
 * built a few meshes a frame (`step`), a mesh not yet done or whose geometry changed is drawn as before. Instanced,
 * skinned and batched meshes are always drawn.
 */

/** The meshes a face's render has hidden (nothing of them inside it), while it renders (WebGPU's bundles keep them) */
export const reachHidden = new WeakSet<THREE.Object3D>();

const CELL_M = 48;
/** Cells per side of a tile: a tile's box is tested first, its cells' boxes only when it meets the frustum */
const TILE_CELLS = 8;
/** Room around each box: the wires' distance widening (wire-aa), rounding (m) */
const PAD_M = 2;
/** Building budget a frame (ms) */
const STEP_BUDGET_MS = 1;

interface Entry {
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  /** The positions' version and the world matrix the boxes were built from */
  version: number;
  matrix: Float32Array;
  /** Per tile: min x, y, z, max x, y, z (world), the union of its cells' boxes */
  tiles: Float32Array;
  /** Tile i's cells are cells[cellStart[i] .. cellStart[i + 1]) (in boxes) */
  cellStart: Int32Array;
  /** Per cell: min x, y, z, max x, y, z (world) */
  cells: Float32Array;
}

const _frustum = new THREE.Frustum();
const _m = new THREE.Matrix4();
const _box = new THREE.Box3();

function eligible(o: THREE.Object3D): o is THREE.Mesh {
  const m = o as THREE.Mesh & { isInstancedMesh?: boolean; isSkinnedMesh?: boolean; isBatchedMesh?: boolean };
  if (!m.isMesh || m.isInstancedMesh || m.isSkinnedMesh || m.isBatchedMesh || m.matrixAutoUpdate !== false || !m.geometry?.attributes.position) return false;
  // Vertices a shader moves (the drifting objects' slots, a node patch's position) are not where the boxes say
  if (m.geometry.attributes._drift) return false;
  const materials = Array.isArray(m.material) ? m.material : [m.material];
  return !materials.some((mat) => (mat as THREE.Material & { positionNode?: unknown }).positionNode);
}

/** One box per occupied ground cell (by triangle centre), each holding its triangles whole; grouped in tiles */
function boxesOf(mesh: THREE.Mesh): Pick<Entry, "tiles" | "cellStart" | "cells"> {
  const g = mesh.geometry;
  const pos = g.attributes.position as THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
  const n = pos.count;
  const world = new Float32Array(n * 3);
  const e = mesh.matrixWorld.elements;
  for (let i = 0; i < n; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    world[i * 3] = e[0] * x + e[4] * y + e[8] * z + e[12];
    world[i * 3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
    world[i * 3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
  }
  const cells = new Map<number, number[]>();
  const cellKey = (cx: number, cz: number) => (cx + 32768) * 65536 + (cz + 32768);
  const index = g.index;
  const start = g.drawRange.start;
  const total = index ? index.count : n;
  const end = Math.min(total, start + (Number.isFinite(g.drawRange.count) ? g.drawRange.count : total));
  for (let t = start; t + 2 < end; t += 3) {
    const a = (index ? index.getX(t) : t) * 3;
    const b = (index ? index.getX(t + 1) : t + 1) * 3;
    const c = (index ? index.getX(t + 2) : t + 2) * 3;
    const minX = Math.min(world[a], world[b], world[c]);
    const minY = Math.min(world[a + 1], world[b + 1], world[c + 1]);
    const minZ = Math.min(world[a + 2], world[b + 2], world[c + 2]);
    const maxX = Math.max(world[a], world[b], world[c]);
    const maxY = Math.max(world[a + 1], world[b + 1], world[c + 1]);
    const maxZ = Math.max(world[a + 2], world[b + 2], world[c + 2]);
    const key = cellKey(Math.floor((minX + maxX) / (2 * CELL_M)), Math.floor((minZ + maxZ) / (2 * CELL_M)));
    const box = cells.get(key);
    if (!box) cells.set(key, [minX - PAD_M, minY - PAD_M, minZ - PAD_M, maxX + PAD_M, maxY + PAD_M, maxZ + PAD_M]);
    else {
      if (minX - PAD_M < box[0]) box[0] = minX - PAD_M;
      if (minY - PAD_M < box[1]) box[1] = minY - PAD_M;
      if (minZ - PAD_M < box[2]) box[2] = minZ - PAD_M;
      if (maxX + PAD_M > box[3]) box[3] = maxX + PAD_M;
      if (maxY + PAD_M > box[4]) box[4] = maxY + PAD_M;
      if (maxZ + PAD_M > box[5]) box[5] = maxZ + PAD_M;
    }
  }
  // Cells grouped by tile
  const byTile = new Map<number, number[][]>();
  for (const [key, box] of cells) {
    const cx = Math.floor(key / 65536) - 32768;
    const cz = (key % 65536) - 32768;
    const tile = cellKey(Math.floor(cx / TILE_CELLS), Math.floor(cz / TILE_CELLS));
    let list = byTile.get(tile);
    if (!list) byTile.set(tile, (list = []));
    list.push(box);
  }
  const tiles = new Float32Array(byTile.size * 6);
  const cellStart = new Int32Array(byTile.size + 1);
  const out = new Float32Array(cells.size * 6);
  let t = 0;
  let c = 0;
  for (const list of byTile.values()) {
    const u = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    cellStart[t] = c;
    for (const box of list) {
      for (let k = 0; k < 3; k++) {
        if (box[k] < u[k]) u[k] = box[k];
        if (box[k + 3] > u[k + 3]) u[k + 3] = box[k + 3];
      }
      out.set(box, c * 6);
      c++;
    }
    tiles.set(u, t * 6);
    t++;
  }
  cellStart[t] = c;
  return { tiles, cellStart, cells: out };
}

function positionVersion(g: THREE.BufferGeometry): number {
  const p = g.attributes.position as THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
  return (p as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute ? (p as THREE.InterleavedBufferAttribute).data.version : (p as THREE.BufferAttribute).version;
}

function sameMatrix(a: Float32Array, b: number[]): boolean {
  for (let i = 0; i < 16; i++) if (a[i] !== Math.fround(b[i])) return false;
  return true;
}

function meets(boxes: Float32Array, i: number): boolean {
  _box.min.set(boxes[i], boxes[i + 1], boxes[i + 2]);
  _box.max.set(boxes[i + 3], boxes[i + 4], boxes[i + 5]);
  return _frustum.intersectsBox(_box);
}

export class ProbeReach {
  /** Off: every face draws what its frustum test passes, as three does (`?profile` A/B: window.__lcProbeReach) */
  enabled = true;
  /** Meshes left out of the faces since the last reset (`?profile`) */
  culled = 0;
  /** Building: total ms and the longest single mesh (`?profile`) */
  buildMs = 0;
  worstMs = 0;
  private signature = "";
  private readonly entries = new Map<THREE.Mesh, Entry>();
  private queue: THREE.Mesh[] = [];
  private readonly hidden: THREE.Object3D[] = [];

  /** Builds boxes for a few more meshes (call once a frame) */
  step(): void {
    if (!this.enabled) return;
    const signature = staticRootsSignature();
    if (signature !== this.signature) {
      this.signature = signature;
      const seen = new Set<THREE.Mesh>();
      for (const root of staticShadowRoots) {
        root.traverse((o) => {
          if (!eligible(o)) return;
          seen.add(o);
          if (!this.entries.has(o) && !this.queue.includes(o)) this.queue.push(o);
        });
      }
      for (const mesh of this.entries.keys()) if (!seen.has(mesh)) this.entries.delete(mesh);
      this.queue = this.queue.filter((m) => seen.has(m));
    }
    if (!this.queue.length) return;
    const t0 = performance.now();
    while (this.queue.length && performance.now() - t0 < STEP_BUDGET_MS) {
      const mesh = this.queue.shift()!;
      const t = performance.now();
      mesh.updateWorldMatrix(true, false);
      this.entries.set(mesh, { mesh, geometry: mesh.geometry, version: positionVersion(mesh.geometry), matrix: Float32Array.from(mesh.matrixWorld.elements), ...boxesOf(mesh) });
      const ms = performance.now() - t;
      this.buildMs += ms;
      if (ms > this.worstMs) this.worstMs = ms;
    }
  }

  /** Hides, for one render with `camera`, the built meshes with nothing in its view volume (`restore` after it) */
  hideOutside(camera: THREE.Camera): void {
    if (!this.enabled || this.entries.size === 0) return;
    camera.updateMatrixWorld();
    _m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const cam = camera as THREE.Camera & { coordinateSystem: THREE.CoordinateSystem; reversedDepth?: boolean };
    _frustum.setFromProjectionMatrix(_m, cam.coordinateSystem, cam.reversedDepth ?? false);
    for (const entry of this.entries.values()) {
      const mesh = entry.mesh;
      if (!mesh.visible) continue;
      if (mesh.geometry !== entry.geometry || positionVersion(mesh.geometry) !== entry.version || !sameMatrix(entry.matrix, mesh.matrixWorld.elements)) {
        // Changed or moved: drawn as it is until its boxes are rebuilt
        this.entries.delete(mesh);
        this.queue.push(mesh);
        continue;
      }
      const { tiles, cellStart, cells } = entry;
      let inside = false;
      for (let t = 0; t < cellStart.length - 1 && !inside; t++) {
        if (!meets(tiles, t * 6)) continue;
        for (let c = cellStart[t]; c < cellStart[t + 1]; c++) {
          if (meets(cells, c * 6)) {
            inside = true;
            break;
          }
        }
      }
      if (inside) continue;
      mesh.visible = false;
      this.hidden.push(mesh);
      reachHidden.add(mesh);
    }
    this.culled += this.hidden.length;
  }

  restore(): void {
    for (const o of this.hidden) {
      o.visible = true;
      reachHidden.delete(o);
    }
    this.hidden.length = 0;
  }
}
