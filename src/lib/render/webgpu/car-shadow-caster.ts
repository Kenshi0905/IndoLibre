import {
  BackSide,
  Bone,
  BufferAttribute,
  BufferGeometry,
  DetachedBindMode,
  DoubleSide,
  FrontSide,
  Matrix4,
  MeshBasicMaterial,
  Skeleton,
  SkinnedMesh,
  Sphere,
  Uint16BufferAttribute,
  Uint32BufferAttribute,
  Float32BufferAttribute,
  type Layers,
  type Material,
  type Mesh,
  type Object3D,
  type Side,
} from "three/webgpu";
import { SHADOW_PROXY_LAYER } from "@/lib/render/layers";

/**
 * The player's car in the sun's shadow as one draw per face side instead of one per part.
 *
 * The car is ~50 casters (body panels per paint, wings, 18 suspension arms, wheels, steering wheel), and since it moves,
 * each takes three's full per-draw refresh in every cascade it reaches, every frame: ~50 of the ~80 draws of Ultra's
 * shadow pass at RISE. Under the shadow pass's override material the parts differ only in their face side, so their
 * geometry is merged here (positions in each part's own space) into a skinned mesh with one bone per part, each bone
 * set to the part's transform relative to the car before the pass: the same depth, one draw.
 *
 * Swapped in only for the movers of the cached sun shadow (sun-shadow-node.ts, the armed view's pass): the parts stop
 * casting and the stand-in shows, then everything is put back. Every other shadow pass (the headlight's, the mirrors',
 * an unarmed view's) draws the parts as before. A part that is hidden (itself or a parent), stops casting, leaves the
 * sun camera's layers or changes geometry or material collapses its bone (and in the last case casts itself again).
 * Parts the override material treats differently stay out (their own casters): see-through, alpha-tested or masked
 * materials, materials with a position, depth or shadow node (the tyres' deformation), skinned, morphed, instanced.
 */

interface Part {
  mesh: Mesh;
  geometry: BufferGeometry;
  material: Material;
  bone: Bone;
}

interface Bucket {
  mesh: SkinnedMesh;
  parts: Part[];
}

export interface CarShadowCaster {
  /** Before the movers' cascades (`camera`: a cascade's) / after them */
  swap(on: boolean, camera: { layers: Layers }): void;
  dispose(): void;
}

const _rootInverse = new Matrix4();
const _collapsed = new Matrix4().makeScale(0, 0, 0);
const _identity = new Matrix4();

/** The face side the shadow pass draws a material with (three r187's Renderer: PCF flips one-sided materials) */
function shadowSideOf(material: Material): Side {
  if (material.shadowSide !== null && material.shadowSide !== undefined) return material.shadowSide;
  return material.side === FrontSide ? BackSide : material.side === BackSide ? FrontSide : DoubleSide;
}

function mergeable(mesh: Mesh): boolean {
  const m = mesh as Mesh & { isSkinnedMesh?: boolean; isInstancedMesh?: boolean; isBatchedMesh?: boolean };
  if (m.isSkinnedMesh || m.isInstancedMesh || m.isBatchedMesh || Array.isArray(mesh.material)) return false;
  const g = mesh.geometry;
  if (!g?.attributes.position || Object.keys(g.morphAttributes).length > 0) return false;
  if (g.drawRange.start !== 0 || (Number.isFinite(g.drawRange.count) && g.drawRange.count < (g.index ? g.index.count : g.attributes.position.count))) return false;
  const mat = mesh.material as Material & Record<string, unknown>;
  if (mat.transparent || mat.alphaTest > 0 || mat.alphaMap || mat.displacementMap) return false;
  if ((mat.transmission as number) > 0 || mat.transmissionNode || mat.backdropNode) return false;
  for (const node of ["positionNode", "castShadowPositionNode", "depthNode", "castShadowNode", "maskNode", "maskShadowNode"]) if (mat[node]) return false;
  // (a map's or colour node's alpha reaches only the shadow pass's colour, unused without `shadowMap.transmitted`; opaque
  // and without an alpha test, the depth is the geometry's)
  return true;
}

/** Shown, from `part` up to (not including) `root` */
function shownUnder(part: Object3D, root: Object3D): boolean {
  for (let p: Object3D | null = part; p && p !== root; p = p.parent) {
    if (!p.visible) return false;
    if (!p.parent) return false;
  }
  return true;
}

function buildBucket(parts: Part[], side: Side): SkinnedMesh {
  let vertices = 0;
  let indices = 0;
  for (const p of parts) {
    vertices += p.geometry.attributes.position.count;
    indices += p.geometry.index ? p.geometry.index.count : p.geometry.attributes.position.count;
  }
  const positions = new Float32Array(vertices * 3);
  const skinIndex = new Uint16Array(vertices * 4);
  const skinWeight = new Float32Array(vertices * 4);
  const index = vertices > 65535 ? new Uint32Array(indices) : new Uint16Array(indices);
  let v = 0;
  let i = 0;
  parts.forEach((p, bone) => {
    const pos = p.geometry.attributes.position;
    for (let k = 0; k < pos.count; k++) {
      positions[(v + k) * 3] = pos.getX(k);
      positions[(v + k) * 3 + 1] = pos.getY(k);
      positions[(v + k) * 3 + 2] = pos.getZ(k);
      skinIndex[(v + k) * 4] = bone;
      skinWeight[(v + k) * 4] = 1;
    }
    const idx = p.geometry.index;
    if (idx) for (let k = 0; k < idx.count; k++) index[i + k] = v + idx.getX(k);
    else for (let k = 0; k < pos.count; k++) index[i + k] = v + k;
    i += idx ? idx.count : pos.count;
    v += pos.count;
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setAttribute("skinIndex", new Uint16BufferAttribute(skinIndex, 4));
  geometry.setAttribute("skinWeight", new Float32BufferAttribute(skinWeight, 4));
  geometry.setIndex(index instanceof Uint32Array ? new Uint32BufferAttribute(index, 1) : new BufferAttribute(index, 1));
  const material = new MeshBasicMaterial({ side, colorWrite: false });
  material.shadowSide = side;
  material.name = "CarShadowCaster";
  const mesh = new SkinnedMesh(geometry, material);
  mesh.name = "CarShadowCaster";
  mesh.bindMode = DetachedBindMode;
  mesh.bind(
    new Skeleton(
      parts.map((p) => p.bone),
      parts.map(() => _identity.clone())
    ),
    _identity
  );
  return mesh;
}

/**
 * The stand-in for the car under `root` (its casters as they are now), added under `root`; null when fewer than four
 * parts can merge
 */
export function buildCarShadowCaster(root: Object3D, sunLayers: Layers): CarShadowCaster | null {
  const bySide = new Map<Side, Part[]>();
  let count = 0;
  root.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh || !mesh.castShadow || !mesh.layers.test(sunLayers) || !mergeable(mesh)) return;
    const material = mesh.material as Material;
    const side = shadowSideOf(material);
    let list = bySide.get(side);
    if (!list) bySide.set(side, (list = []));
    const bone = new Bone();
    bone.matrixAutoUpdate = false;
    bone.matrixWorldAutoUpdate = false;
    list.push({ mesh, geometry: mesh.geometry, material, bone });
    count++;
  });
  if (count < 4) return null;
  const buckets: Bucket[] = [];
  root.updateMatrixWorld(true);
  _rootInverse.copy(root.matrixWorld).invert();
  for (const [side, parts] of bySide) {
    const mesh = buildBucket(parts, side);
    mesh.layers.set(SHADOW_PROXY_LAYER);
    mesh.castShadow = true;
    mesh.receiveShadow = false;
    mesh.visible = false;
    // A sphere around the whole car in its own space, with room for the wheels' and wings' travel
    mesh.geometry.computeBoundingBox();
    const sphere = new Sphere();
    mesh.geometry.boundingBox!.getBoundingSphere(sphere);
    let reach = 0;
    for (const p of parts) {
      p.geometry.computeBoundingSphere?.();
      const s = p.geometry.boundingSphere;
      if (!s) continue;
      const rel = _identity.clone().multiplyMatrices(_rootInverse, p.mesh.matrixWorld);
      const c = s.center.clone().applyMatrix4(rel);
      reach = Math.max(reach, c.length() + s.radius * rel.getMaxScaleOnAxis());
    }
    mesh.boundingSphere = new Sphere(sphere.center.set(0, 0, 0), reach + 0.5);
    root.add(mesh);
    buckets.push({ mesh, parts });
  }
  const touched: Mesh[] = [];
  return {
    swap(on, camera) {
      if (!on) {
        for (const m of touched) m.castShadow = true;
        touched.length = 0;
        for (const b of buckets) b.mesh.visible = false;
        return;
      }
      _rootInverse.copy(root.matrixWorld).invert();
      for (const b of buckets) {
        for (const p of b.parts) {
          const m = p.mesh;
          const same = m.geometry === p.geometry && m.material === p.material;
          if (same && m.castShadow && m.layers.test(camera.layers) && shownUnder(m, root)) {
            p.bone.matrixWorld.multiplyMatrices(_rootInverse, m.matrixWorld);
            m.castShadow = false;
            touched.push(m);
          } else {
            p.bone.matrixWorld.copy(_collapsed);
          }
        }
        b.mesh.visible = true;
      }
    },
    dispose() {
      for (const b of buckets) {
        b.mesh.removeFromParent();
        b.mesh.geometry.dispose();
        (b.mesh.material as Material).dispose();
        b.mesh.skeleton.dispose();
      }
      buckets.length = 0;
    },
  };
}

/** `?profile` A/B switch (window.__lcCarShadow): off, the parts cast as before */
export const carShadowCasters = { enabled: true, built: 0 };
if (typeof window !== "undefined" && new URLSearchParams(window.location.search).has("profile")) {
  (window as unknown as { __lcCarShadow?: unknown }).__lcCarShadow = carShadowCasters;
}

const casters = new WeakMap<Object3D, CarShadowCaster | null>();

/** The stand-in for the car under `root`, built on first use (null: none for this car, or switched off) */
export function carShadowCasterFor(root: Object3D, sunLayers: Layers): CarShadowCaster | null {
  if (!carShadowCasters.enabled) return null;
  let caster = casters.get(root);
  if (caster === undefined) {
    caster = buildCarShadowCaster(root, sunLayers);
    casters.set(root, caster);
    if (caster) carShadowCasters.built++;
  }
  return caster;
}
