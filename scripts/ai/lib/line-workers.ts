/**
 * The racing-line optimiser's heavy jobs (scripts/ai/optimize-lines.ts) on worker threads: the lap-time searches from
 * each start, and the physics laps that judge every candidate. Each job is what the optimiser ran one after another
 * on its main thread, run as it was (the same code on the same inputs, so the same result to the last bit), several
 * at once: on a 20-core machine a long circuit's import kept one core busy for over an hour.
 *
 * A worker loads the circuit and its model itself the first time it drives a lap (`public/tracks/<id>`, read from the
 * working folder as the main thread reads it). `jobs: 0` runs every job on the main thread instead, in order.
 */
import { existsSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import type * as THREE from 'three';
import { getActiveTrackData, setActiveTrack, type BuiltTrackData, type RawTrackJson } from '../../../src/lib/track-data';
import type { AiTrack } from '../../../src/lib/sim/ai/ai-track';
import { carLimitsFor } from '../../../src/lib/sim/ai/ggv';
import type { RacingLineId, VehicleModelId } from '../../../src/types/f1';
import { loadGlbGeometry } from '../../lib/glb-geometry';
import { LineParam, minCurvatureLine, optimiseLapTime, type LineBounds, type OptResult, type RunSpec, type WallClearance } from './line-opt';
import { physicsLap, type PhysicsLap } from './physics-lap';

/** A physics lap as the optimiser reads it: the drive plan's lap time only, not the plan (it holds the whole grid) */
export type JudgeLap = Omit<PhysicsLap, 'plan'> & { plan: { lapS: number } };

/** A lap-time search: `optimiseLapTime` from `start`, or from the minimum-curvature line from `start` (`minCurvature`) */
export interface RefineJob {
  kind: 'refine';
  t: AiTrack;
  spacingM: number;
  bounds: LineBounds;
  vehicle: VehicleModelId;
  grip: number;
  start: Float64Array;
  minCurvature?: boolean;
  iters: number;
  walls?: WallClearance;
  straightW: number;
  run?: RunSpec;
  locked?: Uint8Array;
  deadline?: number;
  /** Logs each sweep (`--verbose`) */
  verbose?: boolean;
}

/** A physics lap of `car` on `offsets`; `readBack`: on the circuit as this track data (JSON) gives it, not the file's */
export interface LapJob {
  kind: 'lap';
  car: VehicleModelId;
  offsets: Float64Array;
  grip: number;
  line: RacingLineId;
  readBack?: string;
  /** Wall-clock time (Date.now()) the lap must end by, else it is cut short (`--time-limit`); none: it runs to its end */
  deadline?: number;
}

export type LineJob = RefineJob | LapJob;
type JobResult<J extends LineJob> = J extends RefineJob ? OptResult : JudgeLap;

/** Where the circuit is: what a worker loads to drive its laps */
export interface LineWorkerSetup {
  trackId: string;
  trackPath: string;
}

/** A circuit loaded to drive laps on: the file's, or the track data of a read-back */
interface LoadedTrack {
  key: string;
  raw: RawTrackJson;
  track: BuiltTrackData;
}

/** Runs jobs on one thread: the circuit as the file has it, its model loaded once, and a read-back's as asked for */
class JobRunner {
  private root: THREE.Object3D | null | undefined;
  private loaded: LoadedTrack | null = null;

  constructor(
    private readonly setup: LineWorkerSetup,
    /** The main thread's own circuit and model, when it runs the jobs itself */
    own?: { raw: RawTrackJson; track: BuiltTrackData; root: THREE.Object3D | null }
  ) {
    if (own) {
      this.loaded = { key: 'file', raw: own.raw, track: own.track };
      this.root = own.root;
    }
  }

  private trackFor(readBack?: string): BuiltTrackData {
    const key = readBack === undefined ? 'file' : readBack;
    if (this.loaded?.key !== key) {
      const raw = (readBack === undefined ? JSON.parse(readFileSync(this.setup.trackPath, 'utf8')) : JSON.parse(readBack)) as RawTrackJson;
      setActiveTrack(this.setup.trackId, raw);
      this.loaded = { key, raw, track: getActiveTrackData(1200) };
    } else setActiveTrack(this.setup.trackId, this.loaded.raw);
    return this.loaded.track;
  }

  run(job: LineJob, progress: (done: number) => void): OptResult | JudgeLap {
    if (job.kind === 'refine') {
      const param = new LineParam(job.t, job.spacingM);
      const limits = carLimitsFor(job.vehicle, job.grip);
      // A search from the minimum-curvature line: that line's own search is a tenth of the time of the refine
      const start = job.minCurvature ? minCurvatureLine(param, job.bounds, job.start, 300, (f) => progress(0.1 * f), job.deadline) : job.start;
      const share = job.minCurvature ? 0.9 : 1;
      return optimiseLapTime(param, job.bounds, limits, start, {
        iters: job.iters,
        walls: job.walls,
        straightW: job.straightW,
        run: job.run,
        locked: job.locked,
        deadline: job.deadline,
        log: job.verbose ? (m) => console.log(m) : undefined,
        progress: (f) => progress(1 - share + share * f),
      });
    }
    const track = this.trackFor(job.readBack);
    if (this.root === undefined) this.root = loadGlbGeometry(`public${track.meshUrl}`);
    const lap = physicsLap(track, this.root, job.car, job.offsets, job.grip, undefined, { line: job.line, progress, deadline: job.deadline });
    return slim(lap);
  }
}

/** The lap without its plan (the plan's arrays are the grid's, and a worker would copy them all to send it) */
function slim(l: PhysicsLap): JudgeLap {
  const { plan, ...rest } = l;
  return { ...rest, plan: { lapS: plan.lapS } };
}

/** The worker's side: runs each job it is sent, reporting its progress about four times a second */
function serve() {
  const runner = new JobRunner(workerData.setup as LineWorkerSetup);
  parentPort!.on('message', (msg: { id: number; job: LineJob }) => {
    let last = 0;
    const progress = (done: number) => {
      const now = Date.now();
      if (now - last < 250) return;
      last = now;
      parentPort!.postMessage({ id: msg.id, progress: done });
    };
    try {
      const result = runner.run(msg.job, progress);
      parentPort!.postMessage({ id: msg.id, result });
    } catch (e) {
      parentPort!.postMessage({ id: msg.id, error: e instanceof Error ? `${e.message}\n${e.stack}` : String(e) });
    }
  });
}

if (!isMainThread && (workerData as { lineWorker?: boolean } | null)?.lineWorker) serve();

/**
 * How many workers by default: every core but the main thread's. A worker only starts when a job is waiting for one,
 * and a line never has more than a handful of jobs at once, so a big machine does not start (or fill memory with) a
 * worker per core.
 */
export const defaultLineJobs = () => Math.max(1, availableParallelism() - 1);

interface Pending {
  id: number;
  job: LineJob;
  progress?: (done: number) => void;
  resolve: (r: OptResult | JudgeLap) => void;
  reject: (e: Error) => void;
}

/**
 * A pool of worker threads running line jobs as many at once as there are workers (`size`; 0: on the main thread, one
 * after another, when `run` is called): in the order given, but a search ahead of the laps still waiting
 */
export class LineWorkers {
  private readonly idle: Worker[] = [];
  private readonly all: Worker[] = [];
  private readonly queue: Pending[] = [];
  private readonly busy = new Map<Worker, Pending>();
  private nextId = 1;
  /** Set by `close`: the workers' exits from then on are its own, not failed jobs */
  private closing = false;
  private readonly inline: JobRunner | null;
  private readonly script: string;

  constructor(
    readonly size: number,
    private readonly setup: LineWorkerSetup,
    own: { raw: RawTrackJson; track: BuiltTrackData; root: THREE.Object3D | null }
  ) {
    this.inline = size > 0 ? null : new JobRunner(setup, own);
    // The worker's script: this module (scripts/ai/lib/line-worker.ts in a clone, its bundle in the launcher's
    // converter, where the sources are not)
    const here = join(__dirname);
    this.script = existsSync(join(here, 'line-worker.ts')) ? join(here, 'line-worker.ts') : join(here, 'line-worker.mjs');
  }

  run<J extends LineJob>(job: J, progress?: (done: number) => void): Promise<JobResult<J>> {
    if (this.inline) {
      try {
        return Promise.resolve(this.inline.run(job, progress ?? (() => {})) as JobResult<J>);
      } catch (e) {
        return Promise.reject(e);
      }
    }
    return new Promise<JobResult<J>>((resolve, reject) => {
      const p: Pending = { id: this.nextId++, job, progress, resolve: resolve as (r: OptResult | JudgeLap) => void, reject };
      // A search goes ahead of the laps waiting: its candidate's laps wait on it, where the current line's are only
      // needed at the end (it matters with fewer workers than jobs, on a machine with few cores)
      const at = job.kind === 'refine' ? this.queue.findIndex((q) => q.job.kind === 'lap') : -1;
      if (at >= 0) this.queue.splice(at, 0, p);
      else this.queue.push(p);
      this.pump();
    });
  }

  private pump() {
    while (this.queue.length) {
      let w = this.idle.pop();
      if (!w && this.all.length < this.size) w = this.spawn();
      if (!w) return;
      const p = this.queue.shift()!;
      this.busy.set(w, p);
      w.postMessage({ id: p.id, job: p.job });
    }
  }

  private spawn(): Worker {
    const workerData = { lineWorker: true, setup: this.setup };
    // In a clone the script is TypeScript, run through tsx: a worker thread does not get the main thread's tsx hooks
    // (it loads line-worker.ts with Node's own type stripping, which cannot resolve `import './line-workers'`), so it
    // registers tsx itself before loading the script
    const tsxApi = this.script.endsWith('.ts') ? join(require.resolve('tsx/package.json'), '..', 'dist', 'cjs', 'api', 'index.cjs') : null;
    const w = tsxApi
      ? new Worker(`require(${JSON.stringify(tsxApi)}).register(); require(${JSON.stringify(this.script)});`, { eval: true, workerData })
      : new Worker(this.script, { workerData });
    w.on('message', (msg: { id: number; progress?: number; result?: OptResult | JudgeLap; error?: string }) => {
      const p = this.busy.get(w);
      if (!p || p.id !== msg.id) return;
      if (msg.progress !== undefined) {
        p.progress?.(msg.progress);
        return;
      }
      this.busy.delete(w);
      this.idle.push(w);
      if (msg.error !== undefined) p.reject(new Error(msg.error));
      else p.resolve(msg.result!);
      this.pump();
    });
    const drop = (why: Error) => {
      const p = this.busy.get(w);
      this.busy.delete(w);
      for (const list of [this.all, this.idle]) {
        const at = list.indexOf(w);
        if (at >= 0) list.splice(at, 1);
      }
      p?.reject(why);
    };
    w.on('error', (e) => drop(e instanceof Error ? e : new Error(String(e))));
    // A worker gone without an error (out of memory, say) fails its job rather than leaving it waiting for ever
    // A job still running when the optimiser closes the pool (one cut short by its time limit) is no longer awaited:
    // failing it then would end the process on an unhandled rejection, with exit code 1 after the line was written
    w.on('exit', (code) => {
      if (!this.closing) drop(new Error(`a line worker stopped (exit code ${code}) before its job was done`));
    });
    this.all.push(w);
    return w;
  }

  /** Stops the workers (the process exits once they are gone) */
  async close() {
    this.closing = true;
    await Promise.all(this.all.map((w) => w.terminate()));
    this.all.length = 0;
    this.idle.length = 0;
  }
}
