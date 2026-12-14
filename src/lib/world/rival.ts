// SPDX-License-Identifier: AGPL-3.0-or-later
import * as T from 'three';
import { base, dispose, glb, json, prepareCar } from './scene-assets';
import type { XYZ } from './geo-projection';

/** Milliseconds, cm XYZ, quaternion ×10000, steer ×1000, unwrapped spin ×100 and brake ×100. */
export type RivalFrame = [number, number, number, number, number, number, number, number, number, number, number];
export interface RivalLap {
  lapMs: number;
  pace: number;
  frames: RivalFrame[];
}
type RivalCar = 'road' | 'gt3';
type Replay = { version: 1; track: string; source: string } & Record<RivalCar, RivalLap>;

export interface Rival {
  lapMs: number;
  update(elapsedMs: number, origin: XYZ): void;
  dispose(): void;
}

/** A reference lap recorded by the native driver. No dynamic collisions or rubber-banding. */
export async function createRival(
  scene: T.Scene,
  folder: string,
  car: RivalCar,
  signal: AbortSignal,
): Promise<Rival> {
  signal.throwIfAborted();
  const replay = await json<Replay>(folder.replace(/\/?$/, '/') + 'rivals.json', signal);
  const lap = replay[car];
  if (
    replay.version !== 1 ||
    !lap ||
    !Number.isFinite(lap.lapMs) ||
    lap.lapMs <= 0 ||
    lap.frames.length < 2 ||
    lap.frames[0][0] !== 0 ||
    lap.frames.at(-1)![0] !== lap.lapMs ||
    lap.frames.some(
      (f, i) => f.length !== 11 || !f.every(Number.isFinite) || (i > 0 && f[0] <= lap.frames[i - 1][0]),
    )
  )
    throw new Error('Invalid recorded rival lap');
  const id = car === 'road' ? 'liana' : 'lc-gt3';
  const model = await glb(base + '/cars/' + id + '/model/' + id + '.glb', signal);
  const rig = new T.Group();
  rig.name = 'LibreCorsa reference lap';
  rig.add(model);
  const wheels = prepareCar(model);
  const seen = new Set<T.Material>();
  const tint = new T.Color(0x43e6ef);
  model.traverse((obj: T.Object3D) => {
    const mesh = obj as T.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = false;
    for (const mat of [mesh.material].flat()) {
      if (seen.has(mat)) continue;
      seen.add(mat);
      mat.transparent = true;
      mat.opacity *= 0.43;
      mat.depthWrite = false;
      if (mat instanceof T.MeshStandardMaterial) {
        mat.color.lerp(tint, 0.52);
        mat.emissive.copy(tint);
        mat.emissiveIntensity = 0.32;
      }
    }
  });
  let ended = false;
  function destroy() {
    if (ended) return;
    ended = true;
    signal.removeEventListener('abort', destroy);
    dispose(rig);
  }
  if (signal.aborted) {
    destroy();
    signal.throwIfAborted();
  }
  signal.addEventListener('abort', destroy, { once: true });
  rig.visible = false;
  scene.add(rig);
  const target = new T.Quaternion();
  return {
    lapMs: lap.lapMs,
    update(ms, origin) {
      if (ended) return;
      rig.visible = ms > 0 && ms <= lap.lapMs;
      if (!rig.visible) return;
      // Seeking by clock supports paused sessions, restarts and lower graphics caps.
      let lo = 0,
        hi = lap.frames.length - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >>> 1;
        if (lap.frames[mid][0] <= ms) lo = mid;
        else hi = mid;
      }
      const a = lap.frames[lo],
        b = lap.frames[hi];
      const t = (ms - a[0]) / (b[0] - a[0]);
      const mix = (i: number) => a[i] + (b[i] - a[i]) * t;
      rig.position.set(mix(1) / 100 - origin.x, mix(2) / 100 - origin.y + 0.012, mix(3) / 100 - origin.z);
      target.set(b[4], b[5], b[6], b[7]).normalize();
      rig.quaternion.set(a[4], a[5], a[6], a[7]).normalize().slerp(target, t);
      wheels(mix(8) / 1000, mix(9) / 100, mix(10) / 100);
    },
    dispose: destroy,
  };
}
