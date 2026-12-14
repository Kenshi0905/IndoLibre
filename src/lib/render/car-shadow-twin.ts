import * as THREE from "three";
import { SHADOW_PROXY_LAYER } from "./layers";
import { simplifyIndices } from "./car-lod";

/**
 * The player's car casts its sun shadow through a twin of its rigid bodywork: one position-only mesh per shadow side
 * (usually one or two draws) instead of every body mesh (the GT3: ~27 draws and 0.35 M triangles in each cascade it
 * reaches, the same again as the view draws). The twin holds the very same triangles, in the body's own frame, and
 * casts with the side three's shadow pass gives each source material, so the shadow on the road and on the car itself
 * is the one the meshes cast. It sits on SHADOW_PROXY_LAYER (the sun's shadow camera alone draws it); its sources stop
 * casting and still receive.
 *
 * Left to cast on their own: what the shadow pass draws with a material of its own (an alpha-tested map, alpha to
 * coverage, displacement, clipping), skinned or morphing meshes, a mesh with a custom depth material, a hidden mesh, and
 * whatever `skip` names (parts that move or swap on the body: the caller's).
 *
 * Off the main thread (the opponents' LOD worker), its vertices are welded (a UV seam splits none of a shadow's) and its
 * triangles simplified (meshoptimizer) within a few centimetres of the body's surface: the twin casts with all of them
 * until that is back, then with the rest. The main thread only copies positions and indices into typed arrays.
 */

/** The welding grid (m): positions closer than this are one vertex */
const WELD_M = 1e-4;
/** The simplified twin keeps about this share of its triangles, at most... */
const SIMPLIFY_RATIO = 0.2;
/** ...within this distance of the full surface, relative to the body's size (a 4.6 m GT3: about 2.3 cm) */
const SIMPLIFY_ERROR = 0.005;

const TWIN_NAME = "CarShadowTwin";

/** The side three's (non-VSM) shadow pass draws a material with: its shadowSide, else its side flipped */
function castSide(m: THREE.Material): THREE.Side {
  if (m.shadowSide !== null && m.shadowSide !== undefined) return m.shadowSide;
  return m.side === THREE.FrontSide ? THREE.BackSide : m.side === THREE.BackSide ? THREE.FrontSide : THREE.DoubleSide;
}

/** Whether three's shadow pass draws this material with its shared depth material (no state of its own) */
function plainDepth(m: THREE.Material): boolean {
  const s = m as THREE.MeshStandardMaterial;
  if (!m.visible || m.transparent) return false;
  if (m.alphaToCoverage) return false;
  if ((s.alphaMap || s.map) && m.alphaTest > 0) return false;
  if (s.displacementMap && s.displacementScale !== 0) return false;
  if (m.clipShadows && Array.isArray(m.clippingPlanes) && m.clippingPlanes.length > 0) return false;
  return true;
}

export interface ShadowTwinOptions {
  /** True for an object whose subtree moves or swaps relative to `body`: it keeps casting itself */
  skip?: (obj: THREE.Object3D) => boolean;
  /** Simplify its triangles off the main thread (default true) */
  simplify?: boolean;
}

export interface ShadowTwin {
  /** The source meshes now casting through the twin */
  readonly sources: number;
  /** Its draws per shadow pass (one per side) and triangles */
  readonly draws: number;
  /** Its triangles now (fewer once the simplified ones are in) */
  readonly triangles: number;
  /** Settles once the simplified triangles are in (or kept the full ones) */
  readonly simplified: Promise<void>;
  /** Takes the twin off and gives its sources their shadows back */
  dispose(): void;
}

interface Part {
  mesh: THREE.Mesh;
  /** Index ranges of the mesh drawn by the twin (start, count), per side */
  ranges: { side: THREE.Side; start: number; count: number }[];
}

const _rel = new THREE.Matrix4();
const _inv = new THREE.Matrix4();
const _v = new THREE.Vector3();

/** Builds the twin under `body` (the rigid bodywork's node), or null when nothing qualifies */
export function installShadowTwin(body: THREE.Object3D, options: ShadowTwinOptions = {}): ShadowTwin | null {
  body.updateMatrixWorld(true);
  _inv.copy(body.matrixWorld).invert();
  const parts: Part[] = [];
  const visit = (obj: THREE.Object3D) => {
    if (obj !== body && (!obj.visible || options.skip?.(obj) || obj.name === TWIN_NAME)) return;
    const mesh = obj as THREE.Mesh;
    if (
      mesh.isMesh &&
      mesh.castShadow &&
      !(mesh as THREE.SkinnedMesh).isSkinnedMesh &&
      !(mesh as THREE.InstancedMesh).isInstancedMesh &&
      mesh.customDepthMaterial === undefined &&
      mesh.geometry?.attributes.position &&
      Object.keys(mesh.geometry.morphAttributes).length === 0
    ) {
      const g = mesh.geometry;
      const total = g.index ? g.index.count : g.attributes.position.count;
      const drawStart = Math.max(0, g.drawRange.start);
      const drawEnd = Math.min(total, g.drawRange.start + g.drawRange.count);
      const ranges: Part["ranges"] = [];
      if (Array.isArray(mesh.material)) {
        // Every opaque group drawn; transparent glass groups are omitted so sunlight reaches the cockpit
        for (const group of g.groups) {
          const m = mesh.material[group.materialIndex ?? 0];
          if (!m || m.transparent) continue;
          const start = Math.max(drawStart, group.start);
          const end = Math.min(drawEnd, group.start + group.count);
          if (end <= start) continue;
          if (!plainDepth(m)) return void visitChildren(obj);
          ranges.push({ side: castSide(m), start, count: end - start });
        }
      } else if (mesh.material && plainDepth(mesh.material) && drawEnd > drawStart) {
        ranges.push({ side: castSide(mesh.material), start: drawStart, count: drawEnd - drawStart });
      }
      if (ranges.length) parts.push({ mesh, ranges });
    }
    visitChildren(obj);
  };
  const visitChildren = (obj: THREE.Object3D) => {
    for (const child of obj.children) visit(child);
  };
  visit(body);
  if (!parts.length) return null;

  // One geometry per side: each source mesh's positions in the body's frame (once), its ranges' triangles after them.
  // Typed arrays only: the welding (a hash per vertex) runs in the worker with the simplification
  const sizes = new Map<THREE.Side, { vertices: number; indices: number }>();
  for (const { mesh, ranges } of parts) {
    const seen = new Set<THREE.Side>();
    for (const r of ranges) {
      let size = sizes.get(r.side);
      if (!size) sizes.set(r.side, (size = { vertices: 0, indices: 0 }));
      if (!seen.has(r.side)) {
        seen.add(r.side);
        size.vertices += mesh.geometry.attributes.position.count;
      }
      size.indices += r.count - (r.count % 3);
    }
  }
  const bySide = new Map<THREE.Side, { positions: Float32Array; indices: Uint32Array; vertices: number; count: number }>();
  for (const [side, size] of sizes) {
    bySide.set(side, { positions: new Float32Array(size.vertices * 3), indices: new Uint32Array(size.indices), vertices: 0, count: 0 });
  }
  for (const { mesh, ranges } of parts) {
    _rel.multiplyMatrices(_inv, mesh.matrixWorld);
    const flip = _rel.determinant() < 0;
    const pos = mesh.geometry.attributes.position;
    const index = mesh.geometry.index;
    const base = new Map<THREE.Side, number>();
    for (const r of ranges) {
      const out = bySide.get(r.side)!;
      let first = base.get(r.side);
      if (first === undefined) {
        first = out.vertices;
        base.set(r.side, first);
        for (let i = 0; i < pos.count; i++) {
          _v.fromBufferAttribute(pos, i).applyMatrix4(_rel);
          out.positions[(first + i) * 3] = _v.x;
          out.positions[(first + i) * 3 + 1] = _v.y;
          out.positions[(first + i) * 3 + 2] = _v.z;
        }
        out.vertices += pos.count;
      }
      const end = r.start + r.count - (r.count % 3);
      for (let i = r.start; i < end; i += 3) {
        const a = first + (index ? index.getX(i) : i);
        const b = first + (index ? index.getX(i + 1) : i + 1);
        const c = first + (index ? index.getX(i + 2) : i + 2);
        out.indices[out.count++] = a;
        out.indices[out.count++] = flip ? c : b;
        out.indices[out.count++] = flip ? b : c;
      }
    }
  }

  const twins: THREE.Mesh[] = [];
  let triangles = 0;
  let disposed = false;
  const jobs: Promise<void>[] = [];
  for (const [side, out] of bySide) {
    const positions = out.positions;
    const indices = out.count === out.indices.length ? out.indices : out.indices.slice(0, out.count);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();
    const material = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: true });
    material.side = side;
    material.shadowSide = side;
    const twin = new THREE.Mesh(geometry, material);
    twin.name = TWIN_NAME;
    twin.layers.set(SHADOW_PROXY_LAYER);
    twin.castShadow = true;
    twin.receiveShadow = false;
    twin.matrixAutoUpdate = false;
    body.add(twin);
    twin.updateMatrixWorld(true);
    twins.push(twin);
    triangles += indices.length / 3;
    if (options.simplify !== false && indices.length >= 3000) {
      const full = indices.length;
      jobs.push(
        simplifyIndices(new Float32Array(positions), new Uint32Array(indices), Math.floor((full * SIMPLIFY_RATIO) / 3) * 3, SIMPLIFY_ERROR, WELD_M).then((fewer) => {
          if (!fewer || disposed) return;
          // A geometry of its own for the new index (three frees a geometry's buffers only all together): the old one
          // goes, and the positions upload again with the new
          const lighter = new THREE.BufferGeometry();
          lighter.setAttribute("position", geometry.attributes.position);
          lighter.setIndex(new THREE.BufferAttribute(fewer, 1));
          lighter.boundingSphere = geometry.boundingSphere;
          lighter.boundingBox = geometry.boundingBox;
          twin.geometry = lighter;
          geometry.dispose();
          triangles += (fewer.length - full) / 3;
        })
      );
    }
  }
  for (const { mesh } of parts) mesh.castShadow = false;

  return {
    sources: parts.length,
    draws: twins.length,
    get triangles() {
      return triangles;
    },
    simplified: Promise.all(jobs).then(() => {}),
    dispose() {
      disposed = true;
      for (const { mesh } of parts) mesh.castShadow = true;
      for (const twin of twins) {
        twin.removeFromParent();
        twin.geometry.dispose();
        (twin.material as THREE.Material).dispose();
      }
      twins.length = 0;
    },
  };
}
