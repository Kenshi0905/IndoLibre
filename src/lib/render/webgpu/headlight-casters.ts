import { BackSide, BufferAttribute, BufferGeometry, DoubleSide, FrontSide, Matrix4, Mesh, MeshBasicMaterial, Object3D, Vector3, type Camera, type Material, type Side } from "three/webgpu";
import { shownInScene, staticRootsSignature, staticShadowRoots } from "../static-shadow-epoch";

/*
 * The player's headlight shadow (headlight-beam.ts) with the circuit drawn as two meshes instead of ~100.
 *
 * The spot's shadow is a perspective camera riding on the car, so nothing it draws can be cached the way the sun's
 * static casters are (sun-shadow-node.ts), and the circuit's meshes are merged per material across the whole lap: every
 * one of them reaches into the beam's frustum, so a shorter shadow range culls almost none (RISE, GT3, night: 103
 * circuit draws a frame at 260 m, ~95 at 100 m). A shadow pass draws depth only, so the circuit's static casters whose
 * depth is their triangles alone are merged into world-space position-only meshes, one per side the shadow pass draws
 * (three's: a material's `shadowSide`, else the side opposite its own), and the headlight's shadow camera draws those in
 * their place (LcDrawingPipeline.project asks `casterSwapFor`). Every other camera draws the circuit as before; the
 * stand-ins are on no layer.
 *
 * Left to draw themselves: anything that moves or is instanced, a material whose depth is more than its triangles
 * (alpha test, alpha or displacement map, transparency, a node that places its vertices or shapes its shadow), and
 * meshes under a level of detail. The stand-ins follow what the static roots show (sun's cache signature, each merged
 * mesh still shown): when that changes they are built again (the same vertex layout and material: no new pipeline).
 */

/** The shadow side three's shadow pass draws for a material (Renderer.renderObject's `_shadowSide`) */
function shadowSideOf(material: Material): Side {
  const own = (material as Material & { shadowSide: Side | null }).shadowSide;
  if (own !== null && own !== undefined) return own;
  return material.side === FrontSide ? BackSide : material.side === BackSide ? FrontSide : DoubleSide;
}

type Loose = { [key: string]: unknown };

/** A static caster whose depth is its triangles alone */
function mergeable(mesh: Mesh): boolean {
  const m = mesh as Mesh & Loose;
  if (!mesh.isMesh || !mesh.castShadow || m.isInstancedMesh || m.isSkinnedMesh || m.isBatchedMesh || mesh.matrixAutoUpdate !== false) return false;
  if (Array.isArray(mesh.material)) return false;
  const g = mesh.geometry;
  if (!g || !g.attributes.position || Object.keys(g.morphAttributes).length > 0) return false;
  const mat = mesh.material as Material & Loose;
  if (!mat || mat.visible === false || mat.transparent || (mat.alphaTest as number) > 0 || mat.alphaMap || mat.displacementMap || (mat.transmission as number) > 0) return false;
  for (const k of ["positionNode", "castShadowNode", "castShadowPositionNode", "maskNode", "maskShadowNode", "depthNode", "transmissionNode", "backdropNode"]) if (mat[k]) return false;
  // A material hook that places its vertices (material-hooks.ts hookStep "setupPosition")
  if (Object.prototype.hasOwnProperty.call(mat, "setupPosition")) return false;
  for (let p: Object3D | null = mesh.parent; p; p = p.parent) if ((p as Object3D & { isLOD?: boolean }).isLOD) return false;
  return true;
}

interface Swap {
  /** The meshes the stand-ins draw for */
  replaced: WeakSet<Object3D>;
  /** The stand-ins */
  proxies: WeakSet<Object3D>;
}

const cameras = new WeakSet<Camera>();
let swap: Swap | null = null;
let built: { meshes: Mesh[]; proxies: Mesh[]; signature: string } | null = null;
let checkedFrame = -1;
const materials = new Map<Side, MeshBasicMaterial>();

/** `?profile` A/B switch (window.__lcHeadlightCasters): off draws the circuit's own meshes into the headlight's shadow */
export const headlightCasters = { enabled: true, merged: 0, triangles: 0 };

/** The headlight's shadow camera draws the stand-ins (makeShapedHeadlight) */
export function useHeadlightCasters(camera: Camera): void {
  cameras.add(camera);
}

/**
 * The swap for `camera` this frame, or null (not a headlight's shadow camera, or nothing to merge). `frameId`: the
 * renderer's frame, so the stand-ins are checked against what the circuit shows once a frame
 */
export function casterSwapFor(camera: Camera, frameId: number): Swap | null {
  if (!headlightCasters.enabled || !cameras.has(camera) || staticShadowRoots.size === 0) return null;
  if (frameId !== checkedFrame) {
    checkedFrame = frameId;
    if (built && (built.signature !== staticRootsSignature() || built.meshes.some((m) => !shownInScene(m)))) dispose();
    if (!built) build();
  }
  return swap;
}

const _m = new Matrix4();
const _v = new Vector3();

function build(): void {
  const signature = staticRootsSignature();
  const bySide = new Map<Side, Mesh[]>();
  let scene: Object3D | null = null;
  for (const root of staticShadowRoots) {
    if (!shownInScene(root)) continue;
    let top = root;
    while (top.parent) top = top.parent;
    scene ??= top;
    root.updateWorldMatrix(true, true);
    root.traverse((o) => {
      const mesh = o as Mesh;
      if (!mergeable(mesh) || !shownInScene(mesh)) return;
      const side = shadowSideOf(mesh.material as Material);
      let list = bySide.get(side);
      if (!list) bySide.set(side, (list = []));
      list.push(mesh);
    });
  }
  const meshes: Mesh[] = [];
  const proxies: Mesh[] = [];
  let triangles = 0;
  if (scene) {
    for (const [side, list] of bySide) {
      let verts = 0;
      let indices = 0;
      for (const m of list) {
        verts += m.geometry.attributes.position.count;
        indices += m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count;
      }
      const pos = new Float32Array(verts * 3);
      const idx = verts > 65535 ? new Uint32Array(indices) : new Uint16Array(indices);
      let vo = 0;
      let io = 0;
      for (const m of list) {
        const g = m.geometry;
        const p = g.attributes.position;
        _m.copy(m.matrixWorld);
        // A mirrored mesh's triangles wind the other way: the pass culls by winding
        const flip = _m.determinant() < 0;
        for (let i = 0; i < p.count; i++) {
          _v.fromBufferAttribute(p, i).applyMatrix4(_m);
          pos[(vo + i) * 3] = _v.x;
          pos[(vo + i) * 3 + 1] = _v.y;
          pos[(vo + i) * 3 + 2] = _v.z;
        }
        const start = g.drawRange.start;
        const end = Math.min(g.index ? g.index.count : p.count, start + g.drawRange.count);
        for (let i = start; i + 2 < end; i += 3) {
          const a = g.index ? g.index.getX(i) : i;
          const b = g.index ? g.index.getX(i + 1) : i + 1;
          const c = g.index ? g.index.getX(i + 2) : i + 2;
          idx[io++] = vo + a;
          idx[io++] = vo + (flip ? c : b);
          idx[io++] = vo + (flip ? b : c);
        }
        vo += p.count;
        meshes.push(m);
      }
      const geometry = new BufferGeometry();
      geometry.setAttribute("position", new BufferAttribute(pos, 3));
      geometry.setIndex(new BufferAttribute(io === idx.length ? idx : idx.slice(0, io), 1));
      geometry.computeBoundingSphere();
      geometry.computeBoundingBox();
      let material = materials.get(side);
      if (!material) {
        material = new MeshBasicMaterial({ side: side === DoubleSide ? DoubleSide : side === BackSide ? FrontSide : BackSide });
        (material as MeshBasicMaterial & { shadowSide: Side }).shadowSide = side;
        material.name = "HeadlightCasters";
        materials.set(side, material);
      }
      const proxy = new Mesh(geometry, material);
      proxy.name = "HeadlightCasters";
      proxy.castShadow = true;
      proxy.receiveShadow = false;
      proxy.matrixAutoUpdate = false;
      proxy.layers.mask = 0;
      scene.add(proxy);
      proxy.updateMatrixWorld(true);
      proxies.push(proxy);
      triangles += io / 3;
    }
  }
  built = { meshes, proxies, signature };
  headlightCasters.merged = meshes.length;
  headlightCasters.triangles = triangles;
  if (meshes.length === 0) {
    swap = null;
    return;
  }
  const replaced = new WeakSet<Object3D>(meshes);
  swap = { replaced, proxies: new WeakSet<Object3D>(proxies) };
}

function dispose(): void {
  if (!built) return;
  for (const p of built.proxies) {
    p.removeFromParent();
    p.geometry.dispose();
  }
  built = null;
  swap = null;
}
