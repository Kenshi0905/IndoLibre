// SPDX-License-Identifier: AGPL-3.0-or-later
import * as T from 'three';
import { asset } from './bundled';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'meshoptimizer';
import { cleanPortedCarMaterial } from '../render/ported-car-materials';
import type { ColliderTile, DriveCommand, RoadLayer } from './drive-protocol';
import type { Job, Loaded } from './tile-streamer';
import { detailSurface, isSurfaceTexture } from './surface-detail';
import { plantVegetation } from './vegetation';

export const base = (process.env.NEXT_PUBLIC_BASE_PATH || '').replace(/\/$/, '');
export const city = base + '/world/cuttack/';
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
async function file(path: string, signal?: AbortSignal) {
  const res = await asset(path, signal);
  if (!res.ok) throw Error(path + ' returned ' + res.status + '. Check your local asset build.');
  return res;
}
export async function json<T>(path: string, signal?: AbortSignal): Promise<T> {
  return (await file(path, signal)).json();
}
export async function glb(path: string, signal?: AbortSignal) {
  const bytes = await (await file(path, signal)).arrayBuffer();
  const { scene } = await loader.parseAsync(bytes, path.slice(0, path.lastIndexOf('/') + 1));
  if (signal?.aborted) {
    dispose(scene);
    signal.throwIfAborted();
  }
  return scene;
}
export function dispose(root: T.Object3D) {
  root.removeFromParent();
  const seen = new Set<T.Material | T.Texture | T.BufferGeometry>();
  root.traverse((obj) => {
    if (!(obj instanceof T.Mesh || obj instanceof T.Line || obj instanceof T.Points)) return;
    if (obj instanceof T.InstancedMesh) {
      obj.dispose();
      // Vegetation batches keep shared CPU/GPU assets until the last user.
      if (obj.userData.vegetationKind) return;
    }
    seen.add(obj.geometry);
    for (const m of [obj.material].flat()) {
      seen.add(m);
      for (const value of Object.values(m))
        if (value instanceof T.Texture && !isSurfaceTexture(value)) seen.add(value);
    }
  });
  for (const part of seen) part.dispose();
}
function setEmission(mat: T.Material, time: 'day' | 'night') {
  const intensity = mat.userData.nightEmissive?.[time];
  if (Number.isFinite(intensity) && 'emissiveIntensity' in mat) mat.emissiveIntensity = intensity;
}
export function updateNightSurfaces(root: T.Object3D, night: boolean) {
  root.userData.night = night;
  root.traverse((node) => {
    if (node instanceof T.Mesh)
      for (const mat of [node.material].flat()) setEmission(mat, night ? 'night' : 'day');
  });
}
export function surfaces(root: T.Object3D, timeOfDay: 'day' | 'night' = 'day', far = false) {
  root.traverse((node) => {
    if (node.userData.hidden || node.userData.collider) node.visible = false;
    const mesh = node as T.Mesh;
    if (!mesh.isMesh || node.userData.vegetationKind) return;
    node.receiveShadow = true;
    node.castShadow = /Building|Facade_|Roof_|Barrier|Prop_|Tree|Bridge_Parapet/.test(node.name);
    for (const mat of [mesh.material].flat()) {
      const offset = mat.userData.depthOffset ?? node.userData.depthOffset;
      if (Number.isFinite(offset)) {
        mat.polygonOffset = true;
        mat.polygonOffsetFactor = mat.polygonOffsetUnits = offset;
      }
      detailSurface(mesh, mat);
      setEmission(mat, timeOfDay);
    }
  });
  plantVegetation(root, far);
}

type PropMap = Map<T.Object3D, number>;
const densities = new WeakMap<PropMap, number>();
function showProp(prop: T.Object3D, threshold: number, density: number) {
  if (prop instanceof T.InstancedMesh && prop.userData.vegetationKind) {
    const { vegetationCount, pinnedCount } = prop.userData;
    prop.count = pinnedCount + Math.ceil((vegetationCount - pinnedCount) * density);
    prop.visible = prop.count > 0;
  } else prop.visible = density >= threshold;
}
export function setPropDensity(props: PropMap, fraction: number) {
  const density = T.MathUtils.clamp(fraction, 0, 1);
  densities.set(props, density);
  for (const [prop, threshold] of props) showProp(prop, threshold, density);
}
export function prepareCar(model: T.Group) {
  model.rotation.y = Math.PI;
  const rearLights = new Set<T.MeshStandardMaterial>();
  model.traverse((mesh) => {
    if (!(mesh instanceof T.Mesh)) return;
    mesh.castShadow = true;
    mesh.material = Array.isArray(mesh.material)
      ? mesh.material.map(cleanPortedCarMaterial)
      : cleanPortedCarMaterial(mesh.material);
    for (const material of [mesh.material].flat()) {
      if (material instanceof T.MeshStandardMaterial && material.name === 'Taillight') rearLights.add(material);
    }
  });
  // DriveSession reports normalized road steer and wheel rotation in radians.
  // Apply the native profile's steering ratio, keeping the authored rest pose.
  const gt = (model.getObjectByName('CAR')?.userData.wheelbaseM ?? 0) > 2.55;
  const lock = T.MathUtils.degToRad(gt ? 270 : 540);
  const wheelLock = lock / (gt ? 12.6 : 15);
  const column = model.getObjectByName('STEER');
  const rest = column?.quaternion.clone();
  const wheels = ['RF', 'LF', 'RR', 'LR'].map((id) => {
    const hub = model.getObjectByName('WHEEL_' + id);
    const parts = ['RIM', 'TYRE', 'DISC'].map((suffix) => hub?.getObjectByName('WHEEL_' + id + '_' + suffix));
    return { hub, parts };
  });
  return (steer: number, spin: number, brake = 0) => {
    if (column && rest) {
      column.quaternion.copy(rest);
      column.rotateZ(steer * lock);
    }
    for (const light of rearLights) light.emissiveIntensity = brake > 0.04 ? 2.2 : 0.24;
    wheels.forEach(({ hub, parts }, i) => {
      if (!hub) return;
      hub.rotation.y = i < 2 ? -steer * wheelLock : 0;
      for (const part of parts) if (part) part.rotation.x = spin;
    });
  };
}
export function extractCollider(root: T.Object3D, id: string, x: number, z: number): ColliderTile {
  root.updateMatrixWorld(true);
  const roads: RoadLayer[] = [],
    walls: Float32Array[] = [];
  const v = new T.Vector3();
  root.traverse((mesh) => {
    if (!(mesh instanceof T.Mesh)) return;
    const { collider, surface, grip } = mesh.userData;
    if (collider !== 'wall' && collider !== 'road' && !surface) return;
    const pos = mesh.geometry.getAttribute('position'),
      idx = mesh.geometry.index;
    const count = idx?.count ?? pos.count,
      triangles = new Float32Array(count * 3);
    for (let i = 0; i < count; i++)
      v.fromBufferAttribute(pos, idx ? idx.getX(i) : i)
        .applyMatrix4(mesh.matrixWorld)
        .toArray(triangles, 3 * i);
    if (collider === 'wall') walls.push(triangles);
    else roads.push({ triangles, surface: surface || 'road', grip, structural: collider === 'road' });
  });
  if (!roads.length) throw Error(id + ' has no tagged road or terrain');
  const wall = new Float32Array(walls.reduce((n, m) => n + m.length, 0));
  let offset = 0;
  for (const a of walls) {
    wall.set(a, offset);
    offset += a.length;
  }
  return { id, x, z, roads, walls: wall };
}
export function sendTile(worker: Worker, tile: ColliderTile) {
  const cmd: DriveCommand = { type: 'tile', ...tile };
  worker.postMessage(cmd, [tile.walls.buffer, ...tile.roads.map((r) => r.triangles.buffer)] as ArrayBuffer[]);
}
export function loadTile(worker: Worker, world: T.Group, props: Map<T.Object3D, number>, folder = city) {
  return async ({ id, tile, kind }: Job, signal: AbortSignal): Promise<Loaded> => {
    const root = await glb(folder + tile[kind], signal);
    const x = tile.x * 500,
      z = tile.z * 500;
    if (kind === 'collider') {
      let data: ColliderTile,
        mounted = false;
      try {
        data = extractCollider(root, id, x, z);
      } finally {
        dispose(root);
      }
      return {
        mount() {
          sendTile(worker, data);
          mounted = true;
        },
        dispose() {
          if (mounted) worker.postMessage({ type: 'unload', id });
        },
      };
    }
    root.position.set(x, 0, z);
    surfaces(root, 'day', kind === 'lod1');
    const parts: T.Object3D[] = [];
    return {
      mount() {
        updateNightSurfaces(root, !!world.userData.night);
        const density = densities.get(props) ?? 1;
        root.traverse((obj) => {
          const match = /^Prop_(\d)_/.exec(obj.name);
          if (match || obj.userData.vegetationKind) {
            const threshold = match ? (Number(match[1]) + 0.5) / 4 : 0;
            props.set(obj, threshold);
            showProp(obj, threshold, density);
            parts.push(obj);
          }
        });
        world.add(root);
      },
      dispose() {
        for (const part of parts) props.delete(part);
        dispose(root);
      },
    };
  };
}
