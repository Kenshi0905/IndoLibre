import type * as THREE from "three";

/**
 * Pipeline precompiles on the WebGPU renderer, one at a time. three r187's compileAsync keeps one precompile state per
 * renderer: two of them must not overlap, and a frame drawn while one waits on its pipelines can pick that state up.
 * So every WebGPU precompile goes through `precompile` here, and the session's frame loop skips drawing while
 * `compileBusy` says one runs (the simulation, input and sound go on; the picture holds). The hold lasts as long as
 * the compile gets somewhere: one that has made nothing for `HOLD_MAX_MS` no longer holds the picture (a lost device
 * never finishes one). It used to end 8 s after the job started, whatever it was doing: on a slow PC (a Windows CPU
 * compiles Ultra's scene for 10-40 s) the frames then drew every material not yet built, synchronously, on the draw
 * path (one frame of seconds), and drew while three's precompile was yielding, which three r187 can't take. WebGL
 * never uses this: its compile is synchronous.
 */
const HOLD_MAX_MS = 8000;

interface Job {
  run: () => Promise<void>;
  /** The picture holds while it runs or waits (false: frames draw between its yields: compileBesideFrames) */
  hold: boolean;
  /** Render objects it is expected to find, counted until it starts (then its own count replaces it) */
  estimate: number;
  /**
   * A small job the drive itself needs, run beside its frames: never held back (setCompilePaused), queued ahead of the
   * jobs that let the frames draw, and never a reason to hold the picture (compileRunning / compileWaiting with
   * `beside` false leave it out)
   */
  unpaused: boolean;
}

interface QueueState {
  /** Jobs waiting their turn: holding ones ahead of those that let the frames draw */
  pending: Job[];
  /** The running job, or null */
  running: Job | null;
  /** When the running job started (performance.now()), or null when none runs */
  runningSinceMs: number | null;
  /** When the running job last made something (performance.now()) */
  lastProgressMs: number;
  /** Render objects the started jobs have to build, and those built (for a progress bar) */
  total: number;
  done: number;
  /** The waiting jobs' estimates (render objects): a bar counts what is still to start, not only what has */
  expected: number;
  /** Called once nothing runs or waits */
  idle: (() => void)[];
  /** Jobs that let the frames draw wait to start (setCompilePaused) */
  paused: boolean;
}

const queues = new WeakMap<object, QueueState>();
/** Jobs queued or running on any renderer, and what waits for none to be left (afterCompiles) */
let activeJobs = 0;
const afterIdle: (() => void)[] = [];

/**
 * Runs `fn` once no precompile is queued or running on any renderer (at once when none is). A precompile takes its
 * render list when it starts and builds each object later, its textures uploaded then: what is freed meanwhile (a
 * stand-in car the model replaced) waits for it, or its uploads read freed sources
 */
export function afterCompiles(fn: () => void): void {
  if (activeJobs === 0) fn();
  else afterIdle.push(fn);
}
/** `?profile`: each job's time goes to the console (the perf harness reads it) */
const logJobs = typeof window !== "undefined" && new URLSearchParams(window.location.search).has("profile");

function stateOf(renderer: object): QueueState {
  let state = queues.get(renderer);
  if (!state) queues.set(renderer, (state = { pending: [], running: null, runningSinceMs: null, lastProgressMs: 0, total: 0, done: 0, expected: 0, idle: [], paused: false }));
  return state;
}

/** Starts the next job once none runs; tells the idle waiters once the queue is empty */
function pump(state: QueueState): void {
  if (state.running) return;
  // (holding jobs are ahead of the others: a paused queue has only those left when its head lets the frames draw)
  if (state.paused && state.pending.length > 0 && !state.pending[0].hold && !state.pending[0].unpaused) return;
  const next = state.pending.shift();
  if (!next) {
    const idle = state.idle.splice(0);
    for (const f of idle) f();
    return;
  }
  state.running = next;
  state.expected = Math.max(0, state.expected - next.estimate);
  void next.run().finally(() => {
    state.running = null;
    pump(state);
  });
}

/**
 * The MRT outputs a target is drawn with (WebGPU: Ultra's scene pass adds velocity and normals beside its colour).
 * Pipelines are keyed on them, so a precompile or a warm-up draw into the target binds them too
 */
const targetMrts = new WeakMap<object, unknown>();

/** Registers (or with null, forgets) the MRT outputs `target` is drawn with */
export function setTargetMrt(target: object, mrt: unknown | null): void {
  if (mrt) targetMrts.set(target, mrt);
  else targetMrts.delete(target);
}

/** The MRT outputs `target` is drawn with, or null (colour only) */
export function targetMrt(target: object | null): unknown | null {
  return (target && targetMrts.get(target)) ?? null;
}

/**
 * Runs `job` once the jobs ahead of it have finished; its result (or its failure) comes back to the caller. A holding
 * job (the default) goes ahead of every waiting one that lets the frames draw (`hold: false`): a car's own parts
 * compile before the opponents' model a switch queued earlier
 */
export function queueCompile<T>(renderer: object, job: () => Promise<T>, label = "precompile", hold = true, estimate = 0, unpaused = false): Promise<T> {
  const state = stateOf(renderer);
  state.expected += estimate;
  activeJobs++;
  return new Promise<T>((resolve, reject) => {
    const entry: Job = {
      hold,
      estimate,
      unpaused,
      run: async () => {
        const startMs = performance.now();
        state.runningSinceMs = startMs;
        state.lastProgressMs = startMs;
        const doneBefore = state.done;
        try {
          resolve(await job());
        } catch (err) {
          reject(err);
        } finally {
          state.runningSinceMs = null;
          // Timing per job in every build (a player's log says where a switch's time went), not only under ?profile
          const ms = performance.now() - startMs;
          if (logJobs || ms >= 250) console.info(`[gpu] ${label}: ${ms.toFixed(0)} ms, ${state.done - doneBefore} built${hold ? "" : " (frames drawn meanwhile)"}`);
          if (--activeJobs === 0) for (const f of afterIdle.splice(0)) f();
        }
      },
    };
    const at = hold ? state.pending.findIndex((j) => !j.hold) : unpaused ? state.pending.findIndex((j) => !j.hold && !j.unpaused) : -1;
    if (at >= 0) state.pending.splice(at, 0, entry);
    else state.pending.push(entry);
    pump(state);
  });
}

/** Resolves once no job queued on `renderer` runs or waits (worked or not) */
export function compileIdle(renderer: object): Promise<void> {
  const state = queues.get(renderer);
  if (!state || (!state.running && state.pending.length === 0)) return Promise.resolve();
  return new Promise<void>((resolve) => state.idle.push(resolve));
}

/**
 * Whether the picture holds for the queue now: a holding precompile runs and still gets somewhere, or one waits its
 * turn (behind a job that lets the frames draw, which three r187 allows between its yields: see `frameDrawsBeside`)
 */
export function compileBusy(renderer: object): boolean {
  const state = queues.get(renderer);
  if (!state) return false;
  if (state.pending.some((j) => j.hold)) return true;
  if (!state.running?.hold || state.runningSinceMs === null) return false;
  return performance.now() - state.lastProgressMs < HOLD_MAX_MS;
}

/**
 * Holds back the jobs that let the frames draw (a car switch's opponents) from starting, or lets them go again: while
 * the player drives with no opponent out, their compile's turns cost the drive's frames (a part's job runs on to its
 * end). Holding jobs are never held back
 */
export function setCompilePaused(renderer: object, paused: boolean): void {
  const state = queues.get(renderer);
  if (!state || state.paused === paused) return;
  state.paused = paused;
  if (!paused) pump(state);
}

/** Whether jobs that let the frames draw are waiting their turn (paused, or behind others); `beside` false: not counting a drive's own (unpaused) ones */
export function compileWaiting(renderer: object, beside = true): boolean {
  const pending = queues.get(renderer)?.pending ?? [];
  return beside ? pending.length > 0 : pending.some((j) => !j.unpaused);
}

/**
 * Before a frame draws beside a running precompile (one that lets the frames draw): three r187's compileAsync puts
 * back, at each of its yields, the MRT outputs bound when it was called (the precompile's target's), and every render
 * of the frame then drew with them: "a draw into a target without the bound MRT's outputs" on the rain streaks, the
 * headlights' cones and the probe's prefilter. Its next turn binds its own again
 */
export function frameDrawsBeside(renderer: object): void {
  if (!compileRunning(renderer)) return;
  (renderer as unknown as { setMRT(m: unknown): void }).setMRT(null);
}

/**
 * Whether a queued precompile is running on `renderer` now, progressing or not (render targets must stay as they are);
 * `beside` false: not counting a drive's own (unpaused) one
 */
export function compileRunning(renderer: object, beside = true): boolean {
  const state = queues.get(renderer);
  if (!state || state.runningSinceMs === null) return false;
  return beside || !state.running?.unpaused;
}

/**
 * What the precompiles queued on `renderer` so far have built, out of what they have to build: the started jobs' own
 * counts and the waiting ones' estimates (a bar over the started ones only reached 85 % with the first job, then hardly
 * moved through the others)
 */
export function compileProgress(renderer: object): { done: number; total: number } {
  const state = queues.get(renderer);
  return state ? { done: state.done, total: state.total + state.expected } : { done: 0, total: 0 };
}

/** The progress callback three's compileAsync takes, feeding the hold and the counts above */
function progressFor(renderer: object): (e: ProgressEvent) => void {
  const state = stateOf(renderer);
  let loaded = 0;
  let counted = false;
  return (e) => {
    if (!counted) {
      counted = true;
      state.total += e.total;
    }
    state.done += Math.max(0, e.loaded - loaded);
    loaded = e.loaded;
    state.lastProgressMs = performance.now();
  };
}

/**
 * Queues the pipelines `camera` draws `scene` with into `target` (null: the canvas), every shown object whatever the
 * camera's frustum (three's compileAsync culls like a draw does). Pipelines are keyed on the target's formats and
 * sample count, so compile once per kind of target that draws the scene. `prepare`/`restore` run around the call:
 * three takes the render list and the bound target synchronously when the call starts, so whatever they hide or
 * change only has to hold for the call itself.
 */
export function precompile(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Object3D,
  camera: THREE.Camera,
  target: THREE.RenderTarget | null,
  /** `hold: false`: the frames draw meanwhile (compile-queue's `queueCompile`); `unpaused`: not held back while driving */
  hooks?: { prepare?: () => void; restore?: () => void; skip?: () => boolean; hold?: boolean; unpaused?: boolean },
  label?: string,
  /** The scene `scene` is drawn in, when `scene` is part of it (one car): its lights and environment key the pipelines */
  lightsFrom?: THREE.Scene
): Promise<void> {
  return queueCompile(renderer, async () => {
    // Gone stale while it waited its turn (the car it was for has left): nothing to build, nothing to hold
    if (hooks?.skip?.()) return;
    const culled: THREE.Object3D[] = [];
    const prevTarget = renderer.getRenderTarget();
    let compiled: Promise<unknown>;
    try {
      hooks?.prepare?.();
      scene.traverseVisible((o) => {
        if (!o.frustumCulled) return;
        o.frustumCulled = false;
        culled.push(o);
      });
      renderer.setRenderTarget(target as THREE.WebGLRenderTarget | null);
      const mrt = targetMrt(target);
      // three takes the MRT with the target, synchronously
      if (mrt) (renderer as unknown as { setMRT(m: unknown): void }).setMRT(mrt);
      // three r187's compileAsync keys the pipelines on the canvas's depth and stencil whatever the target: a target
      // without a depth buffer (the marks atlas, the windscreen's copy of the frame) got pipelines its draws never use
      const rd = renderer as unknown as { depth: boolean; stencil: boolean };
      const prevDepth = rd.depth;
      const prevStencil = rd.stencil;
      if (target) {
        rd.depth = target.depthBuffer;
        rd.stencil = target.stencilBuffer;
      }
      try {
        type WithProgress = { compileAsync(s: THREE.Object3D, c: THREE.Camera, t: THREE.Scene | null, p: (e: ProgressEvent) => void): Promise<unknown> };
        compiled = (renderer as unknown as WithProgress).compileAsync(scene, camera, lightsFrom ?? null, progressFor(renderer));
      } finally {
        rd.depth = prevDepth;
        rd.stencil = prevStencil;
        if (mrt) (renderer as unknown as { setMRT(m: unknown): void }).setMRT(null);
      }
    } finally {
      renderer.setRenderTarget(prevTarget);
      for (const o of culled) o.frustumCulled = true;
      hooks?.restore?.();
    }
    try {
      await compiled;
    } finally {
      // three r187's compileAsync binds, as it finishes (asynchronously, after the restore above), the target and the
      // MRT outputs that were bound when it started: left so, the next frame draws the post chain's output into its
      // own scene target (WebGPU validation errors on the first frames after an in-place switch to Ultra), and every
      // other target is drawn with outputs it doesn't have
      if (renderer.getRenderTarget() === target) renderer.setRenderTarget(prevTarget);
      const r = renderer as unknown as { getMRT(): unknown; setMRT(m: unknown): void };
      const mrt = targetMrt(target);
      if (mrt && r.getMRT() === mrt) r.setMRT(null);
    }
  }, label, hooks?.hold ?? true, drawablesUnder(scene), hooks?.unpaused ?? false);
}

/** The meshes, points, lines and sprites under `root`, hidden ones too (a job's estimate for the progress bar) */
function drawablesUnder(root: THREE.Object3D): number {
  let n = 0;
  root.traverse((o) => {
    const d = o as THREE.Mesh & { isPoints?: boolean; isLine?: boolean; isSprite?: boolean };
    if (d.isMesh || d.isPoints || d.isLine || d.isSprite) n += Array.isArray(d.material) ? d.material.length : 1;
  });
  return n;
}
