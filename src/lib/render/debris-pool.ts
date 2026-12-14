import * as THREE from "three";
import type { DebrisChunk } from "./offtrack-debris";

/**
 * The thrown chunks off the paved road on the CPU (WebGL, and WebGPU below Ultra): stones, clods and torn grass as
 * one instanced draw of a small lumpy rock, lit by the scene's own lights. Each chunk flies, bounces off the ground it
 * came from, rolls as it slides and settles, then shrinks away at the end of its life. Densely packed (live slots are
 * always [0, count)), so only those reach the GPU. Visual only.
 */

/** Chunks alive at once per preset (phones their own, the fewest) */
export const DEBRIS_BUDGET = { phone: 40, low: 64, medium: 128, high: 256 } as const;
const MAX_DEBRIS = DEBRIS_BUDGET.high;

/** Share of its life over which a chunk shrinks away */
const FADE_SHARE = 0.2;

/** A rough stone: an icosahedron with its corners pushed in and out (the same lumps on every chunk, each one turned) */
function rockGeometry(): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1, 0);
  const pos = g.getAttribute("position") as THREE.BufferAttribute;
  // Shared corners move together, so the faces stay closed
  const bumps = new Map<string, number>();
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < pos.count; i++) {
    const key = `${pos.getX(i).toFixed(3)},${pos.getY(i).toFixed(3)},${pos.getZ(i).toFixed(3)}`;
    let k = bumps.get(key);
    if (k === undefined) bumps.set(key, (k = 0.7 + 0.5 * rnd()));
    pos.setXYZ(i, pos.getX(i) * k, pos.getY(i) * k * 0.75, pos.getZ(i) * k);
  }
  g.computeVertexNormals();
  return g;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _dq = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _c = new THREE.Color();

export class DebrisPool {
  readonly mesh: THREE.InstancedMesh;
  private budget: number = DEBRIS_BUDGET.high;
  private count = 0;
  private cursor = 0;
  // Per slot: position, velocity, ground, radius, age, life, bounce, drag; shape; rotation (quaternion) and spin (rad/s
  // about an axis, xyz scaled by the rate)
  private readonly p = new Float32Array(MAX_DEBRIS * 3);
  private readonly v = new Float32Array(MAX_DEBRIS * 3);
  private readonly f = new Float32Array(MAX_DEBRIS * 6);
  private readonly q = new Float32Array(MAX_DEBRIS * 4);
  private readonly w = new Float32Array(MAX_DEBRIS * 3);
  private readonly col = new Float32Array(MAX_DEBRIS * 3);
  private readonly shapeOf = new Uint8Array(MAX_DEBRIS);
  private colorDirty = false;
  /** Chunks thrown since the last `stats()` read (debugging, perf checks) */
  private spawned = 0;

  constructor() {
    const material = new THREE.MeshLambertMaterial({ color: 0xffffff });
    material.name = "OffTrackDebris";
    this.mesh = new THREE.InstancedMesh(rockGeometry(), material, MAX_DEBRIS);
    this.mesh.name = "OffTrackDebris";
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.setColorAt(0, _c.setRGB(1, 1, 1));
    this.mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    // Drawn with no instances while nothing flies: the loading warm-up compiles its program, so the first chunk thrown
    // mid-slide does not wait for it
    this.mesh.count = 0;
  }

  /** How many chunks may fly at once (the preset's DEBRIS_BUDGET); the extra ones go at once */
  setBudget(n: number): void {
    this.budget = Math.max(0, Math.min(MAX_DEBRIS, Math.floor(n)));
    if (this.count > this.budget) this.count = this.budget;
  }

  get liveCount(): number {
    return this.count;
  }

  /** Chunks alive now and thrown since the last call */
  stats(): { live: number; spawned: number } {
    const out = { live: this.count, spawned: this.spawned };
    this.spawned = 0;
    return out;
  }

  /** Throws one chunk (copied); past the budget it takes the oldest-placed slot's turn */
  spawn(c: DebrisChunk): void {
    if (this.budget <= 0) return;
    let i: number;
    if (this.count < this.budget) i = this.count++;
    else i = this.cursor++ % this.budget;
    this.spawned++;
    const p3 = i * 3;
    this.p[p3] = c.x;
    this.p[p3 + 1] = c.y;
    this.p[p3 + 2] = c.z;
    this.v[p3] = c.vx;
    this.v[p3 + 1] = c.vy;
    this.v[p3 + 2] = c.vz;
    const f6 = i * 6;
    this.f[f6] = c.ground;
    this.f[f6 + 1] = c.size;
    this.f[f6 + 2] = 0;
    this.f[f6 + 3] = c.life;
    this.f[f6 + 4] = c.bounce;
    this.f[f6 + 5] = c.drag;
    this.shapeOf[i] = c.shape;
    // A random turn, and a tumble while it flies
    _q.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
    const q4 = i * 4;
    this.q[q4] = _q.x;
    this.q[q4 + 1] = _q.y;
    this.q[q4 + 2] = _q.z;
    this.q[q4 + 3] = _q.w;
    const tumble = c.shape === 2 ? 18 : 10;
    this.w[p3] = (Math.random() - 0.5) * tumble;
    this.w[p3 + 1] = (Math.random() - 0.5) * tumble;
    this.w[p3 + 2] = (Math.random() - 0.5) * tumble;
    this.col[p3] = c.r;
    this.col[p3 + 1] = c.g;
    this.col[p3 + 2] = c.b;
    this.mesh.instanceColor!.setXYZ(i, c.r, c.g, c.b);
    this.colorDirty = true;
  }

  /** Moves every chunk and uploads the live ones (once a frame) */
  step(dt: number): void {
    if (this.count === 0) {
      this.mesh.count = 0;
      return;
    }
    const d = Math.min(Math.max(dt, 0), 0.1);
    const { p, v, f, q, w } = this;
    const mats = this.mesh.instanceMatrix.array as Float32Array;
    let i = 0;
    while (i < this.count) {
      const p3 = i * 3;
      const f6 = i * 6;
      const age = (f[f6 + 2] += d);
      const life = f[f6 + 3];
      if (age >= life) {
        this.moveDown(--this.count, i);
        continue;
      }
      const ground = f[f6];
      const radius = f[f6 + 1];
      const bounce = f[f6 + 4];
      const shape = this.shapeOf[i];
      const drag = f[f6 + 5];
      // Air: drag towards still air, gravity (a blade of grass falls slowly, fluttering)
      const take = Math.exp(-drag * d);
      v[p3] *= take;
      v[p3 + 2] *= take;
      v[p3 + 1] = v[p3 + 1] * (shape === 2 ? take : 1) - 9.81 * d;
      p[p3] += v[p3] * d;
      p[p3 + 1] += v[p3 + 1] * d;
      p[p3 + 2] += v[p3 + 2] * d;
      const rest = ground + radius * 0.6;
      let rolling = false;
      if (p[p3 + 1] < rest) {
        p[p3 + 1] = rest;
        if (v[p3 + 1] < 0) {
          v[p3 + 1] = -v[p3 + 1] * bounce;
          v[p3] *= 0.62;
          v[p3 + 2] *= 0.62;
        }
        // Too slow to leave the ground again: it rolls (a stone) or slides (a clod, a blade) to a stop
        if (v[p3 + 1] < 0.45) {
          v[p3 + 1] = 0;
          const k = Math.exp(-(shape === 0 ? 3 : 8) * d);
          v[p3] *= k;
          v[p3 + 2] *= k;
          rolling = shape === 0;
        }
      }
      // Turn: tumbling in the air, rolling on the ground (about the axis across its motion, at speed / radius)
      const q4 = i * 4;
      _q.set(q[q4], q[q4 + 1], q[q4 + 2], q[q4 + 3]);
      if (rolling) {
        const sp = Math.hypot(v[p3], v[p3 + 2]);
        if (sp > 0.02) {
          _axis.set(v[p3 + 2], 0, -v[p3]).divideScalar(sp);
          _dq.setFromAxisAngle(_axis, (sp / Math.max(radius, 0.005)) * d);
          _q.premultiply(_dq);
        }
        w[p3] = w[p3 + 1] = w[p3 + 2] = 0;
      } else if (p[p3 + 1] > rest + 1e-3) {
        const rate = Math.hypot(w[p3], w[p3 + 1], w[p3 + 2]);
        if (rate > 0) {
          _axis.set(w[p3] / rate, w[p3 + 1] / rate, w[p3 + 2] / rate);
          _dq.setFromAxisAngle(_axis, rate * d);
          _q.premultiply(_dq);
        }
      }
      q[q4] = _q.x;
      q[q4 + 1] = _q.y;
      q[q4 + 2] = _q.z;
      q[q4 + 3] = _q.w;
      // Shrinks away over the end of its life
      const t = age / life;
      const s = radius * (t > 1 - FADE_SHARE ? (1 - t) / FADE_SHARE : 1);
      _s.set(s, shape === 2 ? s * 0.18 : s, shape === 2 ? s * 0.5 : s);
      _p.set(p[p3], p[p3 + 1], p[p3 + 2]);
      _m.compose(_p, _q, _s);
      _m.toArray(mats, i * 16);
      i++;
    }
    const n = this.count;
    this.mesh.count = n;
    if (n > 0) {
      const im = this.mesh.instanceMatrix;
      im.clearUpdateRanges();
      im.addUpdateRange(0, n * 16);
      im.needsUpdate = true;
      if (this.colorDirty) {
        const ic = this.mesh.instanceColor!;
        ic.clearUpdateRanges();
        ic.addUpdateRange(0, n * 3);
        ic.needsUpdate = true;
        this.colorDirty = false;
      }
    }
  }

  /** The last live slot `from` moves into the freed slot `to` (keeps the live slots packed) */
  private moveDown(from: number, to: number): void {
    if (from === to) return;
    const { p, v, f, q, w, col } = this;
    p.copyWithin(to * 3, from * 3, from * 3 + 3);
    v.copyWithin(to * 3, from * 3, from * 3 + 3);
    w.copyWithin(to * 3, from * 3, from * 3 + 3);
    col.copyWithin(to * 3, from * 3, from * 3 + 3);
    f.copyWithin(to * 6, from * 6, from * 6 + 6);
    q.copyWithin(to * 4, from * 4, from * 4 + 4);
    this.shapeOf[to] = this.shapeOf[from];
    this.mesh.instanceColor!.setXYZ(to, col[to * 3], col[to * 3 + 1], col[to * 3 + 2]);
    this.colorDirty = true;
  }

  /** Every chunk gone (a jump, a new session) */
  clear(): void {
    this.count = 0;
    this.mesh.count = 0;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
  }
}
