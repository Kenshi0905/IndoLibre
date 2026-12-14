import * as THREE from "three";
import { PROBES } from "./lighting-look";
import {
  bounceSteps,
  coversSky,
  openGridData,
  planProbeGrid,
  runProbeBake,
  sampleProbeGrid,
  toHalfArray,
  type BounceBaker,
  type CorridorLine,
  type ProbeBakeJob,
  type ProbeBakeResult,
  type ProbeBakeStats,
  type ProbeGridData,
  type ProbeGridLayout,
  type ProbeGridUniforms,
  type ProbeWorkerReply,
  type ProbeWorkerRequest,
} from "./probe-grid";

/*
 * The covered-places probe grid as a session runs it (probe-grid.ts has the layout, the bake and the materials' patch).
 * This file starts the bake worker, so the worker (probe-bake-worker.ts) must never import it: a worker whose own
 * imports start it again is a cycle Turbopack's production build waits on forever.
 */

/** RGBA half-float data texture, linear filtering (WebGL2 and WebGPU filter half floats everywhere) */
function halfTexture(data: Float32Array, nx: number, nz: number): THREE.DataTexture {
  const half = toHalfArray(data);
  const tex = new THREE.DataTexture(half, nx, nz, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

const _sunNow = new THREE.Vector3();

/** The layers a default Raycaster tests: shadow-only stand-ins (other layers) aren't cover */
const DEFAULT_LAYERS = new THREE.Layers();
/** How long one step of the bake's main-thread gathering (prepareSteps) runs at most before it yields (ms) */
const PREPARE_STEP_MS = 2;

/**
 * One circuit's grid: laid out at once (the textures exist from the start, open everywhere, so the materials compile
 * with them and nothing recompiles when the bake lands), gathered in idle slices (`prepareSteps`), baked on a worker
 * (`bakeInWorker`, or on this thread with `bakeSteps`), faded in when done.
 */
export class ProbeGrid {
  readonly layout: ProbeGridLayout;
  readonly data: ProbeGridData;
  readonly uniforms: ProbeGridUniforms;
  baked = false;
  stats: ProbeBakeStats | null = null;
  /** ms from start to ready, the worker's own ms, the main thread's idle slices and car sweeps (filled in by the session) */
  timing = { bakeMs: 0, workerMs: 0, slices: 0, maxSliceMs: 0, carSweeps: 0, resuns: 0, resunWorkerMs: 0 };
  private fade = 0;
  private enabled = true;

  constructor(lines: readonly CorridorLine[]) {
    this.layout = planProbeGrid(lines);
    this.data = openGridData(this.layout);
    const { minX, minZ, cellM, nx, nz } = this.layout;
    this.uniforms = {
      uLcProbeA: { value: halfTexture(this.data.a, nx, nz) },
      uLcProbeB: { value: halfTexture(this.data.b, nx, nz) },
      uLcProbeBox: { value: new THREE.Vector4(minX, minZ, 1 / (nx * cellM), 1 / (nz * cellM)) },
      uLcProbeCell: { value: cellM },
      uLcProbeStrength: { value: 0 },
      uLcProbeLamp: { value: new THREE.Color(PROBES.lampColor).multiplyScalar(PROBES.lampIrradiance) },
      uLcProbeSun: { value: new THREE.Color(0, 0, 0) },
    };
  }

  /**
   * What the bake needs from the main thread, gathered a slice at a time: every opaque triangle of `roots` (plain meshes
   * in world space, instanced ones once per shape with their instances' matrices) and the colliders' ground under each
   * probed cell. The rest runs anywhere (a worker: bakeInWorker).
   */
  *prepareSteps(roots: readonly THREE.Object3D[], groundAt?: (x: number, z: number, nearY: number) => number | null): Generator<void, ProbeBakeJob, void> {
    // Each step stops after about PREPARE_STEP_MS whatever it is doing: counted steps (16384 vertices, 1024 cells of
    // ground queries) ran 23-52 ms each on a big circuit (Las Vegas), a hitch every slice of the first minute
    let mark = performance.now();
    const due = () => performance.now() - mark > PREPARE_STEP_MS;
    const meshes: THREE.Mesh[] = [];
    // The visible objects (as traverseVisible), walked a step at a time
    const stack: THREE.Object3D[] = [...roots].reverse();
    let walked = 0;
    while (stack.length) {
      const obj = stack.pop()!;
      if (!obj.visible) continue;
      const mesh = obj as THREE.Mesh;
      // Not the objects drifting high over the circuit (drifting-objects.ts), nor shadow-only stand-ins
      if (mesh.isMesh && !mesh.geometry.getAttribute("_drift") && mesh.layers.test(DEFAULT_LAYERS)) meshes.push(mesh);
      for (let i = obj.children.length - 1; i >= 0; i--) stack.push(obj.children[i]);
      if ((++walked & 255) === 0 && due()) {
        yield;
        mark = performance.now();
      }
    }
    const plain: Float32Array[] = [];
    let plainCount = 0;
    const shapes: { tris: Float32Array; matrices: Float32Array }[] = [];
    const v = new THREE.Vector3();
    const m = new THREE.Matrix4();
    let work = 0;
    for (const mesh of meshes) {
      mesh.updateWorldMatrix(true, false);
      const geom = mesh.geometry;
      const pos = geom.attributes.position;
      if (!pos) continue;
      const index = geom.index;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const total = index ? index.count : pos.count;
      const ranges: [number, number][] = [];
      const addRange = (start: number, end: number) => {
        const a = Math.max(0, start);
        const n = Math.floor((Math.min(total, end) - a) / 3) * 3;
        if (n > 0) ranges.push([a, a + n]);
      };
      if (Array.isArray(mesh.material)) {
        for (const g of geom.groups) {
          const mat = mats[g.materialIndex ?? 0];
          if (mat && coversSky(mat)) addRange(g.start, g.start + g.count);
        }
      } else if (coversSky(mesh.material)) {
        addRange(geom.drawRange.start, geom.drawRange.start + geom.drawRange.count);
      }
      if (!ranges.length) continue;
      const inst = mesh as THREE.InstancedMesh;
      const world = !inst.isInstancedMesh;
      let count = 0;
      for (const [a, b] of ranges) count += b - a;
      const out = new Float32Array(count * 3);
      let o = 0;
      for (const [a, b] of ranges) {
        for (let i = a; i < b; i++) {
          v.fromBufferAttribute(pos, index ? index.getX(i) : i);
          if (world) v.applyMatrix4(mesh.matrixWorld);
          out[o++] = v.x;
          out[o++] = v.y;
          out[o++] = v.z;
          if ((++work & 127) === 0 && due()) {
            yield;
            mark = performance.now();
          }
        }
      }
      if (world) {
        plain.push(out);
        plainCount += out.length;
      } else if (inst.count > 0) {
        const matrices = new Float32Array(inst.count * 16);
        for (let i = 0; i < inst.count; i++) {
          inst.getMatrixAt(i, m);
          m.premultiply(mesh.matrixWorld).toArray(matrices, i * 16);
          if ((i & 127) === 127 && due()) {
            yield;
            mark = performance.now();
          }
        }
        shapes.push({ tris: out, matrices });
      }
      if (due()) {
        yield;
        mark = performance.now();
      }
    }
    yield;
    mark = performance.now();
    const tris = new Float32Array(plainCount);
    let o = 0;
    for (const chunk of plain) {
      tris.set(chunk, o);
      o += chunk.length;
      if (due()) {
        yield;
        mark = performance.now();
      }
    }
    yield;
    mark = performance.now();
    const { nx, nz, minX, minZ, cellM, inCorridor, baseY } = this.layout;
    const groundY = new Float32Array(nx * nz).fill(NaN);
    if (groundAt) {
      let queried = 0;
      for (let k = 0; k < nx * nz; k++) {
        if (!inCorridor[k]) continue;
        const cx = k % nx, cz = (k - cx) / nx;
        groundY[k] = groundAt(minX + (cx + 0.5) * cellM, minZ + (cz + 0.5) * cellM, baseY[k]) ?? NaN;
        if ((++queried & 3) === 0 && due()) {
          yield;
          mark = performance.now();
        }
      }
    }
    return { layout: this.layout, tris, shapes, groundY, sun: [0, 1, 0] };
  }

  /**
   * The whole bake on this thread, one small step per `next()` (tests, and browsers without module workers). `follow`:
   * the bake's record is kept here and the bounce follows the sun on this thread (update), as bakeInWorker's
   */
  *bakeSteps(
    roots: readonly THREE.Object3D[],
    sunDir: THREE.Vector3,
    groundAt?: (x: number, z: number, nearY: number) => number | null,
    follow = false
  ): Generator<"build" | "bake", ProbeBakeStats, void> {
    const prepare = this.prepareSteps(roots, groundAt);
    let p = prepare.next();
    while (!p.done) {
      yield "build";
      p = prepare.next();
    }
    const job = p.value;
    job.sun = [sunDir.x, sunDir.y, sunDir.z];
    const keep: { baker?: BounceBaker } = {};
    const run = runProbeBake(job, follow ? keep : undefined);
    let r = run.next();
    while (!r.done) {
      yield "bake";
      r = run.next();
    }
    // The bounce follows the sun on this thread then (update: a little each frame)
    this.localBaker = keep.baker ?? null;
    this.land(r.value, sunDir, Boolean(this.localBaker));
    return r.value.stats;
  }

  /**
   * Bakes a prepared job on a worker; resolves once the grid holds it (rejects if no worker could start). `followSun`
   * (the session's clock runs, or the sun moved after a bake without it: takeFollowRequest): the worker stays, with the
   * circuit's index and the bake's ray hits, and `update` has the bounce baked again as the sun moves.
   */
  bakeInWorker(job: ProbeBakeJob, sunDir: THREE.Vector3, followSun = false): Promise<ProbeBakeStats> {
    job.sun = [sunDir.x, sunDir.y, sunDir.z];
    return new Promise((resolve, reject) => {
      let worker: Worker;
      try {
        // The bundler finds the worker's code by this exact `new Worker(new URL(...))` form
        worker = new Worker(new URL("./probe-bake-worker.ts", import.meta.url), { type: "module", name: "librecorsa-probes" });
      } catch (e) {
        reject(e);
        return;
      }
      this.worker = worker;
      let settled = false;
      const clearCancel = () => {
        if (this.cancelBake === cancel) this.cancelBake = null;
      };
      const cancel = () => {
        if (settled) return;
        settled = true;
        clearCancel();
        reject(new Error("probe bake cancelled"));
      };
      this.cancelBake = cancel;
      const stop = () => {
        worker.terminate();
        if (this.worker === worker) this.worker = null;
        this.resun = null;
      };
      worker.onmessage = (ev: MessageEvent<ProbeWorkerReply>) => {
        const reply = ev.data;
        if (reply.kind === "bounce") {
          this.timing.resuns++;
          this.timing.resunWorkerMs = reply.ms;
          this.startResun(reply.bounce, reply.sun);
          return;
        }
        if (!followSun || reply.kind === "error") stop();
        if (reply.kind === "error") {
          clearCancel();
          if (!settled) reject(new Error(reply.error));
          else console.warn("[probes] the sun's bounce re-bake failed: the bake's bounce stays", reply.error);
          settled = true;
          return;
        }
        if (settled) return;
        settled = true;
        clearCancel();
        this.land(reply, sunDir, followSun);
        resolve(reply.stats);
      };
      worker.onerror = (e) => {
        stop();
        clearCancel();
        if (!settled) reject(new Error(e.message || "probe bake worker failed"));
        settled = true;
      };
      const transfer: Transferable[] = [job.tris.buffer, job.groundY.buffer, ...job.shapes.flatMap((sh) => [sh.tris.buffer, sh.matrices.buffer])];
      const request: ProbeWorkerRequest = { kind: "bake", job, keep: followSun };
      try {
        worker.postMessage(request, transfer);
      } catch (e) {
        stop();
        clearCancel();
        if (!settled) {
          settled = true;
          reject(e);
        }
      }
    });
  }

  private worker: Worker | null = null;
  private cancelBake: (() => void) | null = null;
  /** Where no worker could start: the bake's record, kept on this thread for the bounce's re-bakes (bakeSteps) */
  private localBaker: BounceBaker | null = null;
  /** A re-bake on this thread under way: its steps, and the sun it is for */
  private localResun: { steps: Generator<void, Float32Array, void>; sun: [number, number, number] } | null = null;
  /** The sun the bounce in the textures was baked for */
  private readonly bakedSun = new THREE.Vector3(0, 1, 0);
  /** The sun as last seen (update), and whether a bake run again to follow it is under way */
  private readonly lastSun = new THREE.Vector3(0, 1, 0);
  private followBake = false;

  /**
   * Whether the session should run the bake again with `follow`: the sun has moved far enough from the bake's and
   * nothing kept can bake its bounce again (the bake ran with the clock stopped). Says so once; the grid then follows
   * the sun itself
   */
  takeFollowRequest(): boolean {
    if (!this.baked || this.followBake || this.resun !== null || this.worker || this.localBaker) return false;
    if (this.lastSun.angleTo(this.bakedSun) < THREE.MathUtils.degToRad(PROBES.resunDeg)) return false;
    this.followBake = true;
    return true;
  }
  /** Following the sun (a kept worker): idle, a re-bake asked for, or crossfading to its result; null: not following */
  private resun: "idle" | "baking" | "fading" | null = null;
  /** The crossfade: the cells whose bounce changes, from and to, how far along (0..1), the texture's last update */
  private resunFade: { cells: Int32Array; from: Float32Array; to: Float32Array; t: number; shownT: number } | null = null;

  /**
   * Asks for the bounce at the sun now, when it has moved far enough from the bake's: of the kept worker, or of this
   * thread a little each frame where no worker could start (stepLocalResun)
   */
  private followSun(sun: THREE.Vector3): void {
    if (this.resun !== "idle" || (!this.worker && !this.localBaker) || !this.baked) return;
    const dir = sun.lengthSq() > 0 ? _sunNow.copy(sun).normalize() : null;
    if (!dir || dir.angleTo(this.bakedSun) < THREE.MathUtils.degToRad(PROBES.resunDeg)) return;
    this.resun = "baking";
    const at: [number, number, number] = [dir.x, dir.y, dir.z];
    if (this.worker) {
      const request: ProbeWorkerRequest = { kind: "bounce", sun: at };
      this.worker.postMessage(request);
    } else if (this.localBaker) {
      this.localResun = { steps: bounceSteps(this.localBaker, at), sun: at };
    }
  }

  /** The re-bake on this thread: steps for PROBES.resunFrameMs a frame, then the crossfade as from the worker */
  private stepLocalResun(): void {
    const job = this.localResun;
    if (!job) return;
    const t0 = performance.now();
    const until = t0 + PROBES.resunFrameMs;
    let r = job.steps.next();
    while (!r.done && performance.now() < until) r = job.steps.next();
    this.timing.resunWorkerMs += performance.now() - t0;
    if (!r.done) return;
    this.localResun = null;
    this.timing.resuns++;
    this.startResun(r.value, job.sun);
  }

  /** A re-baked bounce arrived: crossfade the cells that change to it */
  private startResun(bounce: Float32Array, sun: [number, number, number]): void {
    if (this.resun === null) return;
    this.bakedSun.set(...sun).normalize();
    const n = this.layout.nx * this.layout.nz;
    const cells: number[] = [];
    for (let k = 0; k < n; k++) if (bounce[k] !== this.data.b[k * 4]) cells.push(k);
    if (cells.length === 0) {
      this.resun = "idle";
      return;
    }
    const from = new Float32Array(cells.length);
    const to = new Float32Array(cells.length);
    cells.forEach((k, i) => {
      from[i] = this.data.b[k * 4];
      to[i] = bounce[k];
    });
    this.resunFade = { cells: Int32Array.from(cells), from, to, t: 0, shownT: 0 };
    this.resun = "fading";
  }

  /** The crossfade's next step: the changing cells' bounce in the data and, a few times a second, in the texture */
  private stepResun(dtS: number): void {
    const f = this.resunFade;
    if (!f) return;
    f.t = Math.min(1, f.t + dtS / PROBES.resunFadeS);
    if (f.t < 1 && f.t - f.shownT < 1 / (PROBES.resunFadeS * PROBES.resunStepsPerS)) return;
    f.shownT = f.t;
    const e = f.t * f.t * (3 - 2 * f.t);
    const half = this.uniforms.uLcProbeB.value.image.data as Uint16Array;
    for (let i = 0; i < f.cells.length; i++) {
      const o = f.cells[i] * 4;
      const v = f.from[i] + (f.to[i] - f.from[i]) * e;
      this.data.b[o] = v;
      half[o] = THREE.DataUtils.toHalfFloat(v);
    }
    this.uniforms.uLcProbeB.value.needsUpdate = true;
    if (f.t >= 1) {
      this.resunFade = null;
      this.resun = "idle";
    }
  }

  /**
   * A finished bake for `sun` lands: the first is taken whole; a later one (the bake run again to follow the sun) only
   * brings the sun's bounce, crossfaded in (the rest is the same circuit's). `follows`: its record was kept
   */
  private land(result: ProbeBakeResult, sun: THREE.Vector3, follows: boolean): void {
    this.followBake = false;
    if (!this.baked) {
      this.take(result);
      this.bakedSun.copy(sun).normalize();
      this.resun = follows ? "idle" : null;
      return;
    }
    const n = this.layout.nx * this.layout.nz;
    const bounce = new Float32Array(n);
    for (let k = 0; k < n; k++) bounce[k] = result.b[k * 4];
    this.resun = "idle";
    this.startResun(bounce, [sun.x, sun.y, sun.z]);
  }

  /** Takes a finished bake: the floats for `at`, the half floats into the textures (uploaded on the next draw) */
  private take(result: ProbeBakeResult): void {
    this.data.a.set(result.a);
    this.data.b.set(result.b);
    (this.uniforms.uLcProbeA.value.image.data as Uint16Array).set(result.aHalf);
    (this.uniforms.uLcProbeB.value.image.data as Uint16Array).set(result.bHalf);
    this.uniforms.uLcProbeA.value.needsUpdate = true;
    this.uniforms.uLcProbeB.value.needsUpdate = true;
    this.stats = result.stats;
    this.timing.workerMs = result.ms;
    this.baked = true;
  }

  /** On or off (the `probes` rung and `?light-probes=off`): fades, no recompile */
  setEnabled(on: boolean): void {
    this.enabled = on;
  }

  /**
   * Per frame: the fade, and the sun's bounce from the scene's key light; with the bake's record kept (the worker's,
   * bakeInWorker `followSun`, or this thread's, bakeSteps) and the light's position given, the bounce follows the sun
   * (re-baked, then crossfaded)
   */
  update(dtS: number, sun: { color: THREE.Color; intensity: number; position?: THREE.Vector3 } | null): void {
    if (sun?.position && sun.position.lengthSq() > 0) this.lastSun.copy(sun.position).normalize();
    if (sun?.position) this.followSun(sun.position);
    this.stepLocalResun();
    this.stepResun(dtS);
    const target = this.baked && this.enabled ? 1 : 0;
    const step = dtS / PROBES.fadeS;
    this.fade = target > this.fade ? Math.min(target, this.fade + step) : Math.max(target, this.fade - step);
    this.uniforms.uLcProbeStrength.value = this.fade * this.fade * (3 - 2 * this.fade);
    if (sun) this.uniforms.uLcProbeSun.value.copy(sun.color).multiplyScalar(sun.intensity * PROBES.bounceAlbedo);
  }

  /** The grid at a world point (debugging, `__lcProbes.at`) */
  at(x: number, y: number, z: number, n = new THREE.Vector3(0, 1, 0)) {
    return sampleProbeGrid(this.layout, this.data, new THREE.Vector3(x, y, z), n);
  }

  /** Cancels any in-flight bake or bounce worker without freeing the grid's textures (e.g. player switched to Low) */
  cancelWorker(): void {
    const cancel = this.cancelBake;
    this.cancelBake = null;
    this.worker?.terminate();
    this.worker = null;
    this.localResun = null;
    this.resun = null;
    this.resunFade = null;
    cancel?.();
  }

  dispose(): void {
    this.cancelWorker();
    this.localBaker = null;
    this.uniforms.uLcProbeA.value.dispose();
    this.uniforms.uLcProbeB.value.dispose();
  }
}
