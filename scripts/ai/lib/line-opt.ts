/**
 * Racing line optimisation on the AI grid (`src/lib/sim/ai`): the line is a periodic Catmull-Rom curve through lateral
 * control points every few metres, kept inside the usable road, and chosen to minimise the lap time of the car's own
 * speed plan (`planSpeeds` on its measured limits, with slope, crests and banking) plus a penalty on how fast the
 * curvature changes (the role of TUM's steering-rate penalty: a drivable line, not a jagged one).
 *
 * Starts: the current line and a minimum-curvature line (TUM's starting point for its lap-time optimisation); each is
 * refined by projected gradient descent with finite-difference gradients and a backtracking step, and the faster wins.
 *
 * Both searches move a few controls at a time and price each move with line-cost-incremental.ts, which works the cost
 * out again only where the move changed it and gets the whole-lap value to the last bit: the same search, done in a
 * time that grows with the circuit's length rather than with its square.
 */
import { pathGeometry, type AiTrack } from '../../../src/lib/sim/ai/ai-track';
import { G, type CarLimits } from '../../../src/lib/sim/ai/ggv';
import { planSpeeds, type SpeedPlan } from '../../../src/lib/sim/ai/speed-plan';
import { IncrementalCurvatureEnergy, IncrementalLineCost } from './line-cost-incremental';

export interface LineBounds {
  lo: Float64Array;
  hi: Float64Array;
}

/**
 * Where the car's centre may be: `edgeM` inside each edge, `kerbM` where that edge has a kerb within ±`kerbReachM`
 * (the line may put two wheels on it); `extra` narrows one side further (an inside / outside line)
 */
export function lineBounds(t: AiTrack, edgeM = 1.2, kerbM = 0.6, kerbReachM = 8): LineBounds {
  const n = t.n;
  const lo = new Float64Array(n), hi = new Float64Array(n);
  const reach = Math.round(kerbReachM / t.ds);
  for (let i = 0; i < n; i++) {
    let kL = false, kR = false;
    for (let k = -reach; k <= reach; k++) {
      const j = (i + k + n) % n;
      if (t.kerbL[j]) kL = true;
      if (t.kerbR[j]) kR = true;
    }
    const half = t.width[i] / 2;
    lo[i] = -(half - (kL ? kerbM : edgeM));
    hi[i] = half - (kR ? kerbM : edgeM);
    if (lo[i] > hi[i]) lo[i] = hi[i] = 0.5 * (lo[i] + hi[i]);
  }
  return { lo, hi };
}

/** Bounds from a car's own usable road (`lateralRangeAt`: edges, lips, kerbs), less `marginM` for tracking error */
export function lineBoundsFromCar(t: AiTrack, rangeAt: (s: number) => [number, number], marginM = 0.15): LineBounds {
  const lo = new Float64Array(t.n), hi = new Float64Array(t.n);
  for (let i = 0; i < t.n; i++) {
    const [a, b] = rangeAt(i * t.ds);
    lo[i] = a + marginM;
    hi[i] = b - marginM;
    if (lo[i] > hi[i]) lo[i] = hi[i] = 0.5 * (lo[i] + hi[i]);
  }
  return { lo, hi };
}

/** Control points every `spacingM` and the interpolation onto the grid */
export class LineParam {
  readonly m: number;
  /** Fractional control coordinate of each grid point */
  private readonly u: Float64Array;

  constructor(readonly t: AiTrack, spacingM = 6) {
    this.m = Math.max(8, Math.round(t.lengthM / spacingM));
    this.u = new Float64Array(t.n);
    for (let i = 0; i < t.n; i++) this.u[i] = (i * this.m) / t.n;
  }

  /** Grid offsets from control points (periodic Catmull-Rom), clamped into the bounds */
  toGrid(c: Float64Array, b: LineBounds, out = new Float64Array(this.t.n)): Float64Array {
    const m = this.m;
    for (let i = 0; i < this.t.n; i++) {
      const u = this.u[i];
      const k = Math.floor(u);
      const s = u - k;
      const p0 = c[(k - 1 + m) % m], p1 = c[k % m], p2 = c[(k + 1) % m], p3 = c[(k + 2) % m];
      const v =
        0.5 * (2 * p1 + (-p0 + p2) * s + (2 * p0 - 5 * p1 + 4 * p2 - p3) * s * s + (-p0 + 3 * p1 - 3 * p2 + p3) * s * s * s);
      out[i] = Math.min(b.hi[i], Math.max(b.lo[i], v));
    }
    return out;
  }

  /** Control points that reproduce grid offsets (sampled at the control positions) */
  fromGrid(n: ArrayLike<number>): Float64Array {
    const c = new Float64Array(this.m);
    for (let k = 0; k < this.m; k++) {
      const x = (k * this.t.n) / this.m;
      const i = Math.floor(x), f = x - i;
      c[k] = n[i % this.t.n] * (1 - f) + n[(i + 1) % this.t.n] * f;
    }
    return c;
  }

  /** Per-control bounds: the tightest grid bound around each control point */
  controlBounds(b: LineBounds): LineBounds {
    const lo = new Float64Array(this.m), hi = new Float64Array(this.m);
    for (let k = 0; k < this.m; k++) {
      const i = Math.round((k * this.t.n) / this.m) % this.t.n;
      lo[k] = b.lo[i];
      hi[k] = b.hi[i];
    }
    return { lo, hi };
  }
}

export interface OptOptions {
  /** Weight on Σ(Δκ)²/ds (s·m) */
  smoothW?: number;
  iters?: number;
  log?: (msg: string) => void;
  /** Stop when the step falls below this (m) */
  minStepM?: number;
  /** Keep the whole car off the barriers */
  walls?: WallClearance;
  /**
   * Weight on Σκ²·ds (s·m), the minimum-curvature objective, as a tie-break: where the lap time hardly depends on the
   * line (a kink taken flat out) it takes the widest, straightest path through, as a driver does, instead of staying
   * wherever the start left it (often the inside). 0: off
   */
  straightW?: number;
  /** A point-to-point course: the run is timed, not a lap */
  run?: RunSpec;
  /** Control points the search leaves where the start put them (1): a seeded shape kept on purpose (`--lock`) */
  locked?: Uint8Array;
  /** Called as the search goes (after each move tried), with the share of its schedule done, 0 to 1 */
  progress?: (done: number) => void;
  /**
   * Stop at this time (Date.now(), ms) and return the best line so far (`timedOut`): a mod's import, where waiting
   * an hour for the last hundredths is worse than a line a little slower. The search only ever keeps a quicker line,
   * so wherever it stops the line is the best it has found
   */
  deadline?: number;
}

/** A point-to-point course (a hill climb): timed from rest at the start line (grid point 0) to the finish (`finishI`) */
export interface RunSpec {
  finishI: number;
}

/**
 * Time of a standing run from grid point 0 to `finishI` on a plan: speed-plan.ts's forward (traction) pass, here from
 * rest, under the plan's cornering and braking envelope (`vLimit`). The plan's own lap closes the loop through the
 * stretch with no road, so its lap time is no measure of a hill climb's run
 */
export function standingRunS(t: AiTrack, plan: SpeedPlan, limits: CarLimits, finishI: number): number {
  const { kappa, seg } = plan.geometry;
  let v = 0, time = 0;
  for (let i = 0; i < finishI; i++) {
    const gEff = G * Math.cos(t.slope[i]) * Math.cos(t.bank[i]) + v * v * t.vcurv[i];
    const aLatMax = limits.lateral(v, gEff) + G * Math.sin(t.bank[i]) * Math.sign(kappa[i] || 1);
    // Grip left along the road (the plan's friction ellipse, exponent 2)
    const r = Math.min(1, Math.abs(v * v * kappa[i]) / Math.max(1e-6, aLatMax));
    const aAcc = limits.traction(v) * Math.sqrt(Math.max(0, 1 - r * r)) - G * Math.sin(t.slope[i]);
    const vNext = Math.min(plan.vLimit[(i + 1) % t.n], Math.sqrt(Math.max(0, v * v + 2 * aAcc * seg[i])));
    time += seg[i] / Math.max(0.5, 0.5 * (v + vNext));
    v = vNext;
  }
  return time;
}

export interface OptResult {
  n: Float64Array;
  lapS: number;
  cost: number;
  iters: number;
  /** Stopped at `deadline` before the schedule's end */
  timedOut?: boolean;
}

function curvatureRatePenalty(kappa: Float64Array, ds: number): number {
  let sum = 0;
  const n = kappa.length;
  for (let i = 0; i < n; i++) {
    const d = kappa[(i + 1) % n] - kappa[i];
    sum += (d * d) / ds;
  }
  return sum;
}

/** Σ(|κ| − κmax)²·ds over the stretches tighter than the car can steer (1/m) */
export function lockPenalty(kappa: Float64Array, seg: Float64Array, kMax: number): number {
  let sum = 0;
  for (let i = 0; i < kappa.length; i++) {
    const e = Math.abs(kappa[i]) - kMax;
    if (e > 0) sum += e * e * seg[i];
  }
  return sum;
}

/**
 * The barriers beside the road, for keeping the whole car off them: per grid point the distance from the centreline to
 * the first wall on each side (m, Infinity where there is none within reach), and the car's barrier probe points
 * (body frame: x left, z forward; the physics' own `wallProbePoints`)
 */
export interface WallClearance {
  left: Float64Array;
  right: Float64Array;
  probes: { x: number; z: number }[];
  /** Room kept between any probe and a wall (m): the tracker's own error in a slow corner is ~0.4 m */
  marginM: number;
}

/**
 * Σ excess²·ds of the car's probe points past the walls less the margin, with the car on the line, pointing along it.
 * A probe is placed in the world, then read back in track coordinates at the centreline point it lies beside, so a
 * nose aimed at an apex wall, or a long car's corners in a tight curve, are seen as they are.
 */
export function wallPenalty(t: AiTrack, n: Float64Array, w: WallClearance): number {
  const N = t.n;
  let sum = 0;
  for (let i = 0; i < N; i++) {
    const room = Math.min(w.left[i], w.right[i]) - Math.abs(n[i]);
    if (room > 4) continue;
    const a = (i - 1 + N) % N, b = (i + 1) % N;
    const px = t.x[i] + t.rx[i] * n[i], pz = t.z[i] + t.rz[i] * n[i];
    let hx = t.x[b] + t.rx[b] * n[b] - (t.x[a] + t.rx[a] * n[a]);
    let hz = t.z[b] + t.rz[b] * n[b] - (t.z[a] + t.rz[a] * n[a]);
    const hl = Math.hypot(hx, hz) || 1;
    hx /= hl;
    hz /= hl;
    // The car's right, turned from its heading as the track's right is from its tangent
    const sgn = Math.sign(t.rx[i] * -t.tz[i] + t.rz[i] * t.tx[i]) || 1;
    const qx0 = -hz * sgn, qz0 = hx * sgn;
    for (const pr of w.probes) {
      const r = -pr.x;
      const qx = px + hx * pr.z + qx0 * r, qz = pz + hz * pr.z + qz0 * r;
      // The centreline point it lies beside: along-track offset ~0 near the probe's own distance
      let j = (i + Math.round(pr.z / t.ds) + N) % N;
      for (let it = 0; it < 3; it++) {
        const along = (qx - t.x[j]) * t.tx[j] + (qz - t.z[j]) * t.tz[j];
        const step = Math.round(along / t.ds);
        if (step === 0) break;
        j = (j + step + N) % N;
      }
      const nq = (qx - t.x[j]) * t.rx[j] + (qz - t.z[j]) * t.rz[j];
      const e = nq >= 0 ? nq - (w.right[j] - w.marginM) : -nq - (w.left[j] - w.marginM);
      if (e > 0) sum += e * e * t.ds;
    }
  }
  return sum;
}

/** Weight on the barrier penalty (s·m): half a metre into the margin over 10 m costs 500 s */
const WALL_W = 200;

/** Weight on the steering-lock penalty (s·m): a 0.1 /m excess over 20 m costs 200 s, i.e. never worth it */
const LOCK_W = 1000;

/** Σκ²·ds of a line (1/m) */
function curvatureEnergy(kappa: Float64Array, seg: Float64Array): number {
  let sum = 0;
  for (let i = 0; i < kappa.length; i++) sum += kappa[i] * kappa[i] * seg[i];
  return sum;
}

/**
 * Lap time (a point-to-point course's run time, with `run`) plus the smoothness penalty of a line, and a wall at the
 * car's steering lock (`straightW`: OptOptions)
 */
export function lineCost(
  t: AiTrack,
  n: Float64Array,
  limits: CarLimits,
  smoothW: number,
  walls?: WallClearance,
  straightW = 0,
  run?: RunSpec
): { cost: number; lapS: number; plan: SpeedPlan } {
  const geo = pathGeometry(t, n);
  const plan = planSpeeds(t, n, limits, geo);
  const lapS = run ? standingRunS(t, plan, limits, run.finishI) : plan.lapS;
  let cost = lapS + smoothW * curvatureRatePenalty(geo.kappa, t.ds) + LOCK_W * lockPenalty(geo.kappa, geo.seg, limits.maxKappa);
  if (walls) cost += WALL_W * wallPenalty(t, n, walls);
  if (straightW > 0) cost += straightW * curvatureEnergy(geo.kappa, geo.seg);
  return { cost, lapS, plan };
}

/** Minimum Σκ²·ds line by projected gradient on the controls (a smooth, symmetric starting line) */
export function minCurvatureLine(
  param: LineParam,
  b: LineBounds,
  start: Float64Array,
  iters = 300,
  progress?: (done: number) => void,
  /** Stop at this time (Date.now(), ms) with the line so far (OptOptions.deadline) */
  deadline?: number
): Float64Array {
  const t = param.t;
  const cb = param.controlBounds(b);
  const c = Float64Array.from(start);
  const grid = new Float64Array(t.n);
  const cost = (cc: Float64Array) => {
    const g = pathGeometry(t, param.toGrid(cc, b, grid), 2);
    let s = 0;
    for (let i = 0; i < t.n; i++) s += g.kappa[i] * g.kappa[i] * g.seg[i];
    return s;
  };
  let f = cost(c);
  // The gradient moves one control at a time: priced where it changes the line only (the same sum, to the last bit)
  const energy = new IncrementalCurvatureEnergy(t, param, b, c);
  let exact = energy.current === f;
  let step = 0.5;
  const grad = new Float64Array(param.m);
  const h = 0.02;
  for (let it = 0; it < iters && step > 0.002; it++) {
    if (deadline !== undefined && Date.now() > deadline) break;
    progress?.(it / iters);
    for (let k = 0; k < param.m; k++) {
      const keep = c[k];
      c[k] = keep + h;
      if (exact) {
        grad[k] = (energy.trial(k, k) - f) / h;
        energy.reject();
      } else grad[k] = (cost(c) - f) / h;
      c[k] = keep;
    }
    let gmax = 0;
    for (let k = 0; k < param.m; k++) gmax = Math.max(gmax, Math.abs(grad[k]));
    if (gmax === 0) break;
    for (;;) {
      const trial = new Float64Array(param.m);
      for (let k = 0; k < param.m; k++) trial[k] = Math.min(cb.hi[k], Math.max(cb.lo[k], c[k] - (step * grad[k]) / gmax));
      const ft = cost(trial);
      if (ft < f) {
        c.set(trial);
        f = ft;
        if (exact && energy.reset() !== f) {
          exact = false;
          console.error('minCurvatureLine: the incremental curvature energy no longer matches its own sum (line-cost-incremental.ts); using the whole-lap sum');
        }
        step *= 1.3;
        break;
      }
      step *= 0.5;
      if (step < 0.002) break;
    }
  }
  return c;
}

/**
 * Lap-time optimisation of the controls from `start`: a pattern search with smooth moves. Each move shifts a run of
 * neighbouring controls by a raised-cosine bump (a single control on its own only makes a kink, which the smoothness
 * term and the speed plan both reject); bumps go from about 130 m wide down to one control, each scale with step sizes
 * from 0.8 m down to 0.05 m. A move is kept when the cost drops and carried on in its direction while it keeps
 * dropping. The cost has kinks (the bounds, the speed passes' minima) that stall a finite-difference gradient.
 */
export function optimiseLapTime(param: LineParam, b: LineBounds, limits: CarLimits, start: Float64Array, opts: OptOptions = {}): OptResult {
  const t = param.t;
  const m = param.m;
  const smoothW = opts.smoothW ?? 40;
  const maxSweeps = opts.iters ?? 3;
  const cb = param.controlBounds(b);
  const c = Float64Array.from(start);
  for (let k = 0; k < m; k++) c[k] = Math.min(cb.hi[k], Math.max(cb.lo[k], c[k]));
  const grid = new Float64Array(t.n);
  const evalC = () => lineCost(t, param.toGrid(c, b, grid), limits, smoothW, opts.walls, opts.straightW ?? 0, opts.run);
  const locked = opts.locked;
  // Each move is priced where it changed the line (line-cost-incremental.ts), to lineCost's last bit. That is checked
  // against lineCost at the start and after each sweep; should they ever differ (speed-plan.ts changed and the copy of
  // its arithmetic there did not), the search carries on with lineCost itself
  const model = new IncrementalLineCost(t, param, b, limits, c, smoothW, opts.walls, opts.straightW ?? 0, opts.run);
  let exact = true;
  const checkExact = () => {
    const full = evalC();
    if (exact && !model.matches(full)) {
      exact = false;
      console.error('optimiseLapTime: the incremental cost no longer matches lineCost (line-cost-incremental.ts); using lineCost for every move');
    }
    return full;
  };
  let cur: { cost: number; lapS: number } = checkExact();
  let sweeps = 0;
  const saved = new Float64Array(64);
  const schedule: [number, number[]][] = [
    [10, [0.8, 0.4]],
    [5, [0.8, 0.4, 0.2]],
    [2, [0.4, 0.2, 0.1]],
    [1, [0.2, 0.1, 0.05]],
    [0, [0.1, 0.05]],
  ];
  // Progress in moves tried, a wide bump's weighted for the longer stretch of line it moves
  const bumpWork = (half: number) => 1 + half / 4;
  let total = 0, done = 0;
  for (const [half, deltas] of schedule) total += deltas.length * maxSweeps * Math.ceil(m / Math.max(1, Math.ceil(half / 2))) * bumpWork(half);
  let timedOut = false;
  search: for (const [half, deltas] of schedule) {
    const w: number[] = [];
    for (let j = -half; j <= half; j++) w.push(half === 0 ? 1 : 0.5 * (1 + Math.cos((Math.PI * j) / (half + 1))));
    const stride = Math.max(1, Math.ceil(half / 2));
    const sweepWork = Math.ceil(m / stride) * bumpWork(half);
    for (const delta of deltas) {
      for (let sweep = 0; sweep < maxSweeps; sweep++) {
        sweeps++;
        let improved = 0;
        for (let k0 = 0; k0 < m; k0 += stride) {
          if (opts.deadline !== undefined && Date.now() > opts.deadline) {
            timedOut = true;
            break search;
          }
          done += bumpWork(half);
          opts.progress?.(done / total);
          let accepted = false;
          for (const dir of [1, -1]) {
            for (let run = 0; run < 6; run++) {
              for (let j = -half; j <= half; j++) saved[j + half] = c[(k0 + j + m) % m];
              let changed = false;
              for (let j = -half; j <= half; j++) {
                const k = (k0 + j + m) % m;
                const v = locked?.[k] ? c[k] : Math.min(cb.hi[k], Math.max(cb.lo[k], c[k] + dir * delta * w[j + half]));
                if (v !== c[k]) changed = true;
                c[k] = v;
              }
              if (!changed) break;
              const r = exact ? model.trial(k0 - half, k0 + half) : evalC();
              if (r.cost < cur.cost - 1e-5) {
                if (exact) model.accept();
                cur = r;
                accepted = true;
              } else {
                if (exact) model.reject();
                for (let j = -half; j <= half; j++) c[(k0 + j + m) % m] = saved[j + half];
                break;
              }
            }
            if (accepted) break;
          }
          if (accepted) improved++;
        }
        if (exact) checkExact();
        opts.log?.(`  bump ±${half} δ ${delta} sweep ${sweep}: lap ${cur.lapS.toFixed(3)} s, cost ${cur.cost.toFixed(3)} (${improved} moves kept)`);
        if (improved < 2) {
          // The sweeps this step size will not run
          done += (maxSweeps - 1 - sweep) * sweepWork;
          break;
        }
      }
    }
  }
  opts.progress?.(timedOut ? done / total : 1);
  return { n: param.toGrid(c, b), lapS: cur.lapS, cost: cur.cost, iters: sweeps, timedOut };
}
