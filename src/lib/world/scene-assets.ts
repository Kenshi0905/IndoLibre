// SPDX-License-Identifier: AGPL-3.0-or-later
import * as T from 'three';
import { asset } from './bundled';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'meshoptimizer';
import { cleanPortedCarMaterial } from '../render/ported-car-materials';
import type { ColliderTile, DriveCommand, RoadLayer, WheelPoses } from './drive-protocol';
import type { Job, Loaded, TileMetrics } from './tile-streamer';
import { detailSurface, isSurfaceTexture } from './surface-detail';
import { mountShopfronts } from './storefronts';
import { mountBazaar } from './bazaar';
import { plantVegetation } from './vegetation';
import { tileChannel } from './tile-channel';
import { addBatch, addStreetPanels } from './tile-materials';
export { updateCityMaterials } from './hd-material';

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
export async function glb(path: string, signal?: AbortSignal, metrics?: TileMetrics) {
  const start = metrics ? performance.now() : 0;
  const bytes = await (await file(path, signal)).arrayBuffer();
  const fetched = metrics ? performance.now() : 0;
  if (metrics) {
    metrics.fetchMs = fetched - start;
    metrics.bytes = bytes.byteLength;
  }
  // An embedded or cached response can finish after its job has been evicted.
  signal?.throwIfAborted();
  const { scene } = await loader.parseAsync(bytes, path.slice(0, path.lastIndexOf('/') + 1));
  if (metrics) metrics.decodeMs = performance.now() - fetched;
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
export function surfaces(root: T.Object3D, timeOfDay: 'day' | 'night' = 'day', far = false, range=false) {
  root.traverse((node) => {
    if (node.userData.hidden || node.userData.collider) node.visible = false;
    const mesh = node as T.Mesh;
    if (!mesh.isMesh || node.userData.vegetationKind) return;
    node.receiveShadow = true;
    node.castShadow = !far && /Building|Facade_|Roof_|Barrier|Prop_|Tree|Bridge_|Landmark_/.test(node.name);
    for (const mat of [mesh.material].flat()) {
      const offset = mat.userData.depthOffset ?? node.userData.depthOffset;
      if (Number.isFinite(offset)) {
        mat.polygonOffset = true;
        mat.polygonOffsetFactor = mat.polygonOffsetUnits = offset;
      }
      detailSurface(mesh, mat, far);
      if (!far && /^(Prop_\d_Light|Facade_|Landmark_)/.test(node.name) && mat.userData.nightEmissive) node.layers.enable(13);
      setEmission(mat, timeOfDay);
    }
  });
  plantVegetation(root, far, range);
  if (!far) mountShopfronts(root);
}

type PropMap = Map<T.Object3D, number>;
const densities = new WeakMap<PropMap, number>();
function showProp(prop: T.Object3D, threshold: number, density: number) {
  if (prop instanceof T.InstancedMesh && prop.userData.vegetationKind) {
    const { vegetationCount, pinnedCount } = prop.userData;
    const active = pinnedCount + Math.ceil((vegetationCount - pinnedCount) * density);
    if(prop.userData.activePlants===active) return;
    prop.userData.activePlants=prop.count=active;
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
    // Only the exterior silhouette contributes to the sun's depth pass.
    mesh.castShadow = /^(IL_(Carpaint|Carbon_trim|Window_Glass)|WHEEL_.._TYRE)$/.test(mesh.name);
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
    return { hub, parts, restY: hub?.position.y ?? 0 };
  });
  return (steer: number, spin: number, brake = 0, corners?: WheelPoses) => {
    if (column && rest) {
      column.quaternion.copy(rest);
      column.rotateZ(steer * lock);
    }
    for (const light of rearLights) light.emissiveIntensity = brake > 0.04 ? 2.2 : 0.24;
    wheels.forEach(({ hub, parts, restY }, i) => {
      if (!hub) return;
      // The model pivots sit one tyre radius above the local ground. Seat
      // each tyre on its own contact as the chassis pitches and rolls.
      const corner = corners?.[i];
      hub.position.y = restY + (corner?.[2] ?? 0);
      hub.rotation.y = corner?.[1] ?? (i < 2 ? -steer * wheelLock : 0);
      for (const part of parts) if (part) part.rotation.x = corner?.[0] ?? spin;
    });
  };
}
const identity = new T.Matrix4();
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
    // City GLBs already store tile-local XYZ. Expand their indices directly
    // into the worker transfer buffer. Other layouts keep the full transform.
    if (pos instanceof T.BufferAttribute && pos.itemSize === 3 && pos.array instanceof Float32Array &&
        !pos.normalized && mesh.matrixWorld.equals(identity) && (!idx || (idx.itemSize === 1 && !idx.normalized))) {
      const coords = pos.array;
      if (!idx) triangles.set(coords);
      else for (let i = 0; i < count; i++) {
        const k = idx.array[i] * 3;
        triangles[3 * i] = coords[k];
        triangles[3 * i + 1] = coords[k + 1];
        triangles[3 * i + 2] = coords[k + 2];
      }
    } else {
      for (let i = 0; i < count; i++)
        v.fromBufferAttribute(pos, idx ? idx.getX(i) : i)
          .applyMatrix4(mesh.matrixWorld)
          .toArray(triangles, 3 * i);
    }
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
export function loadTile(worker: Worker, world: T.Group, props: Map<T.Object3D, number>, folder = city, drive?: AbortSignal, revision?: string) {
  const decode = drive && tileChannel(base, drive, revision);
  return async (job: Job, signal: AbortSignal, metrics?: TileMetrics): Promise<Loaded> => {
    const { id, tile, kind } = job;
    const path = folder + (tile[kind] ?? tile.lod1);
    const start = performance.now();
    const bytes = decode && await (await file(path, signal)).arrayBuffer();
    const fetched = performance.now();
    if (bytes && metrics) metrics.bytes = bytes.byteLength;
    const packet = decode && bytes && await decode(job, bytes, signal);
    signal.throwIfAborted();
    const root = packet ? new T.Group() : await glb(path, signal, metrics);
    if (packet && metrics) {
      metrics.fetchMs = fetched - start;
      metrics.decodeMs = performance.now() - fetched;
    }
    const x = tile.x * 500,
      z = tile.z * 500;
    if (kind === 'collider') {
      let data: ColliderTile,
        mounted = false;
      try {
        data = packet && 'roads' in packet ? packet : extractCollider(root, id, x, z);
        if (metrics) metrics.geometryBytes = data.roads.reduce(
          (sum, road) => sum + road.triangles.byteLength, data.walls.byteLength,
        );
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
    try {
      root.userData.cityTile = true;
      if (packet && 'batches' in packet) {
        Object.assign(root.userData, packet.extras);
        for (const batch of packet.batches) addBatch(root, batch, kind !== 'lod0');
        if (packet.panels) addStreetPanels(root, packet.panels);
        if (packet.market) mountBazaar(root, packet.market);
        plantVegetation(root, kind !== 'lod0', true);
        if (kind === 'lod0') mountShopfronts(root);
      } else surfaces(root, 'day', kind !== 'lod0', true);
    } catch (error) {
      dispose(root);
      throw error;
    }
    const parts: T.Object3D[] = [];
    return {
      mount() {
        updateNightSurfaces(root, !!world.userData.night);
        const density = densities.get(props) ?? 1;
        // Count per-tile typed arrays once. Shared vegetation prototypes,
        // textures and driver-managed GPU memory are outside this number.
        const arrays = metrics ? new Set<T.TypedArray>() : undefined;
        root.traverse((obj) => {
            // City placements are authored once. World matrices still
            // inherit floating-origin shifts and foliage moves in shaders.
            if (obj.matrixAutoUpdate) {
              obj.updateMatrix();
              obj.matrixAutoUpdate = false;
            }
          if (arrays && obj instanceof T.Mesh) {
            if (obj instanceof T.InstancedMesh) {
              arrays.add(obj.instanceMatrix.array);
              if (obj.instanceColor) arrays.add(obj.instanceColor.array);
            }
            if (!obj.userData.vegetationKind) {
              const geometry: T.BufferGeometry = obj.geometry;
              if (geometry.index) arrays.add(geometry.index.array);
              for (const attribute of Object.values(geometry.attributes)) arrays.add(attribute.array);
            }
          }
          const match = /^Prop_(\d)_/.exec(obj.name);
          if (match || (obj.userData.vegetationKind && !obj.userData.rangeProxy)) {
            const threshold = match ? (Number(match[1]) + 0.5) / 4 : 0;
            props.set(obj, threshold);
            showProp(obj, threshold, density);
            parts.push(obj);
          }
        });
        if (metrics && arrays) {
          metrics.geometryBytes = 0;
          for (const data of arrays) metrics.geometryBytes += data.byteLength;
        }
        world.add(root);
      },
      dispose() {
        for (const part of parts) props.delete(part);
        dispose(root);
      },
    };
  };
}
