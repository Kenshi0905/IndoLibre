/**
 * `lineCost` (line-opt.ts) of a line whose control points move a few at a time, without planning the whole lap again
 * for every move. The lap-time search tries tens of thousands of moves per start; on a 20 km circuit a whole-lap plan
 * for each took the search an hour, and the work grew with the square of the circuit's length.
 *
 * A move changes the grid offsets only near the controls it moved, so the line's geometry and its cornering limit are
 * worked out again there only. The speed plan (speed-plan.ts) is a run of passes round the lap: two braking passes of
 * two laps each for the braking envelope, then forward and braking passes of two laps each, twice. Each lap of each
 * pass is kept, and after a move it is stepped again from the first point whose inputs changed until its speed comes
 * back, to the last bit, to what it was before with no changed input ahead: from there the lap is what it was. The
 * lap time and the penalties are sums in index order, so they are added up again from the first term that changed,
 * starting from the stored running total there, in lineCost's order. The cost is therefore lineCost's to the last bit
 * and the search takes exactly the steps it takes on lineCost, only sooner.
 *
 * The plan's arithmetic is speed-plan.ts's and the geometry's ai-track.ts's, repeated here operation for operation.
 * `matchesLineCost` compares the current cost with lineCost itself, so a change made there and not here is caught:
 * optimiseLapTime checks once a sweep and goes back to lineCost if they ever differ.
 */
import type { AiTrack } from '../../../src/lib/sim/ai/ai-track';
import { G, type CarLimits } from '../../../src/lib/sim/ai/ggv';
import type { LineBounds, LineParam, RunSpec, WallClearance } from './line-opt';

/** Weights as in line-opt.ts's lineCost (WALL_W, LOCK_W) */
const WALL_W = 200;
const LOCK_W = 1000;
/** speed-plan.ts's friction ellipse exponent */
const COMBINED_EXP = 2;

const longShare = (aLatUsed: number, aLatMax: number) => {
  const r = Math.min(1, Math.abs(aLatUsed) / Math.max(1e-6, aLatMax));
  return Math.pow(Math.max(0, 1 - Math.pow(r, COMBINED_EXP)), 1 / COMBINED_EXP);
};

/** Index ranges [a, b] (inclusive, a ≤ b) of a periodic grid */
type Ranges = number[];

/** The cyclic stretch lo..hi (any integers, hi − lo < n) as at most two plain index ranges */
function cyclicRanges(lo: number, hi: number, n: number, out: Ranges = []): Ranges {
  if (hi - lo + 1 >= n) {
    out.push(0, n - 1);
    return out;
  }
  const a = ((lo % n) + n) % n;
  const b = a + (hi - lo);
  if (b < n) out.push(a, b);
  else out.push(a, n - 1, 0, b - n);
  return out;
}

/**
 * Old values of arrays a trial overwrites, so a rejected move is put back in place: each array has a shadow of the
 * same size holding what each index held before the trial wrote it (each index is written at most once a trial)
 */
class Journal {
  private readonly arrays: Float64Array[] = [];
  private readonly shadows: Float64Array[] = [];
  private entries: number[] = [];

  track(arr: Float64Array): number {
    this.arrays.push(arr);
    this.shadows.push(new Float64Array(arr.length));
    return this.arrays.length - 1;
  }

  /** Keeps a's old values over the index range [a, b] */
  save(id: number, a: number, b: number) {
    this.shadows[id].set(this.arrays[id].subarray(a, b + 1), a);
    this.entries.push(id, a, b);
  }

  /** The shadow of an array, for a caller that keeps old values itself as it writes (then `record`s the ranges) */
  shadow(id: number): Float64Array {
    return this.shadows[id];
  }

  /** Index range [a, b] of an array whose old values the caller put in its shadow */
  record(id: number, a: number, b: number) {
    this.entries.push(id, a, b);
  }

  undo() {
    const e = this.entries;
    for (let k = e.length - 3; k >= 0; k -= 3) {
      const id = e[k], a = e[k + 1], b = e[k + 2];
      this.arrays[id].set(this.shadows[id].subarray(a, b + 1), a);
    }
    this.entries = [];
  }

  clear() {
    this.entries = [];
  }
}

/** A cyclic stretch of the grid, as plain index ranges, or the whole lap */
const win = (lo: number, hi: number, n: number, all: boolean): Ranges => (all ? [0, n - 1] : cyclicRanges(lo, hi, n));

/** The first index of some ranges (n if none) */
const first = (rs: Ranges, n: number) => {
  let f = n;
  for (let r = 0; r < rs.length; r += 2) f = Math.min(f, rs[r]);
  return f;
};

/**
 * The line on the grid from its controls (LineParam.toGrid) and its geometry (ai-track.ts pathGeometry: a Menger span
 * of `span` points, the curvature smoothed over ±1), worked out again near the controls a move changed
 */
class LineGeometry {
  readonly n: number;
  readonly m: number;
  readonly off: Float64Array;
  readonly px: Float64Array;
  readonly pz: Float64Array;
  readonly seg: Float64Array;
  readonly raw: Float64Array;
  readonly kap: Float64Array;
  private readonly ids: number[];

  constructor(
    private readonly t: AiTrack,
    param: LineParam,
    private readonly b: LineBounds,
    private readonly c: Float64Array,
    private readonly span: number,
    readonly j: Journal
  ) {
    const n = (this.n = t.n);
    this.m = param.m;
    const arr = () => new Float64Array(n);
    [this.off, this.px, this.pz, this.seg, this.raw, this.kap] = [arr(), arr(), arr(), arr(), arr(), arr()];
    this.ids = [this.off, this.px, this.pz, this.seg, this.raw, this.kap].map((a) => j.track(a));
  }

  /** Saves the old values over each range, then sets each index in them */
  each(rs: Ranges, id: number, f: (i: number) => void) {
    for (let r = 0; r < rs.length; r += 2) {
      this.j.save(id, rs[r], rs[r + 1]);
      for (let i = rs[r]; i <= rs[r + 1]; i++) f(i);
    }
  }

  /**
   * After the caller moved controls ka..kb (a cyclic run: ka may be below 0, kb above m − 1), or all of them. Returns
   * the grid points moved (g0..g1, unwrapped) and the ranges the step lengths and the curvature changed over
   */
  update(ka: number, kb: number, all: boolean) {
    const { n, m, t, span } = this;
    const [idOff, idPx, idPz, idSeg, idRaw, idKap] = this.ids;
    // Grid points whose Catmull-Rom span reads a moved control (one more each side for rounding in u)
    let g0 = Math.floor(((ka - 2) * n) / m) - 1;
    let g1 = Math.ceil(((kb + 2) * n) / m) + 1;
    // A move over a large part of the lap is worked out whole
    if (all || g1 - g0 + 1 + 16 > n / 2) {
      all = true;
      g0 = 0;
      g1 = n - 1;
    }
    const c = this.c, lo = this.b.lo, hi = this.b.hi;
    const off = this.off, px = this.px, pz = this.pz, seg = this.seg, raw = this.raw, kap = this.kap;
    const wOff = win(g0, g1, n, all);
    this.each(wOff, idOff, (i) => {
      const u = (i * m) / n;
      const k = Math.floor(u);
      const s = u - k;
      const p0 = c[(k - 1 + m) % m], p1 = c[k % m], p2 = c[(k + 1) % m], p3 = c[(k + 2) % m];
      const v = 0.5 * (2 * p1 + (-p0 + p2) * s + (2 * p0 - 5 * p1 + 4 * p2 - p3) * s * s + (-p0 + 3 * p1 - 3 * p2 + p3) * s * s * s);
      off[i] = Math.min(hi[i], Math.max(lo[i], v));
    });
    this.each(wOff, idPx, (i) => (px[i] = t.x[i] + t.rx[i] * off[i]));
    this.each(wOff, idPz, (i) => (pz[i] = t.z[i] + t.rz[i] * off[i]));
    const wSeg = win(g0 - 1, g1, n, all);
    this.each(wSeg, idSeg, (i) => {
      const jj = (i + 1) % n;
      seg[i] = Math.hypot(px[jj] - px[i], pz[jj] - pz[i]);
    });
    this.each(win(g0 - span, g1 + span, n, all), idRaw, (i) => {
      const a = (i - span + n) % n, b = (i + span) % n;
      const ax = px[a], az = pz[a], bx = px[i], bz = pz[i], cx = px[b], cz = pz[b];
      const cross = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
      const d1 = Math.hypot(bx - ax, bz - az), d2 = Math.hypot(cx - bx, cz - bz), d3 = Math.hypot(cx - ax, cz - az);
      const kk = (2 * Math.abs(cross)) / Math.max(1e-6, d1 * d2 * d3);
      const mx = 0.5 * (ax + cx), mz = 0.5 * (az + cz);
      const side = (mx - bx) * t.rx[i] + (mz - bz) * t.rz[i];
      raw[i] = side >= 0 ? kk : -kk;
    });
    const wKap = win(g0 - span - 1, g1 + span + 1, n, all);
    this.each(wKap, idKap, (i) => {
      let sum = 0;
      for (let k = -1; k <= 1; k++) sum += raw[(i + k + n) % n];
      kap[i] = sum / 3;
    });
    return { all, g0, g1, wSeg, wKap };
  }
}

/**
 * Σκ²·ds of a line (minCurvatureLine's cost: a Menger span of 2 points), kept up to date as single controls move: its
 * finite-difference gradient moves each control in turn, and the whole-lap sum for each made it quadratic in the
 * circuit's length too
 */
export class IncrementalCurvatureEnergy {
  private readonly g: LineGeometry;
  private readonly j = new Journal();
  private readonly term: Float64Array;
  private readonly termId: number;
  private readonly P: Float64Array;
  private from = 0;
  private cur = NaN;
  private pending: number | null = null;

  constructor(t: AiTrack, param: LineParam, b: LineBounds, c: Float64Array) {
    this.g = new LineGeometry(t, param, b, c, 2, this.j);
    this.term = new Float64Array(t.n);
    this.termId = this.j.track(this.term);
    this.P = new Float64Array(t.n + 1);
    this.reset();
  }

  /** The energy of the controls as they are now, over the whole lap */
  reset(): number {
    this.pending = null;
    this.evaluate(0, 0, true);
    this.accept();
    return this.cur;
  }

  get current(): number {
    return this.cur;
  }

  trial(ka: number, kb: number): number {
    if (this.pending !== null) throw new Error('IncrementalCurvatureEnergy: accept or reject the previous trial first');
    return this.evaluate(ka, kb, false);
  }

  accept() {
    if (this.pending === null) return;
    const P = this.P, T = this.term, n = this.g.n;
    let s = P[this.from];
    for (let i = this.from; i < n; i++) P[i + 1] = s += T[i];
    this.j.clear();
    this.cur = this.pending;
    this.pending = null;
  }

  reject() {
    if (this.pending === null) return;
    this.j.undo();
    this.pending = null;
  }

  private evaluate(ka: number, kb: number, all: boolean): number {
    const g = this.g, n = g.n, kap = g.kap, seg = g.seg, T = this.term;
    const { wKap } = g.update(ka, kb, all);
    g.each(wKap, this.termId, (i) => (T[i] = kap[i] * kap[i] * seg[i]));
    const f = (this.from = first(wKap, n));
    let s = this.P[f];
    for (let i = f; i < n; i++) s += T[i];
    this.pending = s;
    return s;
  }
}

export interface CostResult {
  cost: number;
  lapS: number;
}

/**
 * lineCost of `c` (the caller's control points, which it moves in place), kept up to date move by move: `trial`
 * after moving controls ka..kb, then `accept` or `reject` (the caller puts its controls back on a reject)
 */
export class IncrementalLineCost {
  private readonly n: number;
  private readonly vTop: number;
  private readonly kMax: number;
  private readonly gc: Float64Array;
  private readonly gsb: Float64Array;
  private readonly gss: Float64Array;
  private readonly g: LineGeometry;
  /** vLat, then each lap of each pass of the plan: 4 braking laps (vLimit), then F F B B F F B B (v) */
  private readonly stage: Float64Array[] = [];
  private readonly lapT: Float64Array;
  private readonly smT: Float64Array;
  private readonly lockT: Float64Array;
  private readonly enT: Float64Array | null;
  /** Per grid point and barrier probe, the wall penalty's term (0 where none is added) */
  private readonly wallT: Float64Array | null;
  /** Per grid point, how many of its probe terms are not 0 (most points have none) */
  private readonly wallCnt: Float64Array | null;
  /** The standing run of a point-to-point course: speed at the start of each step, and each step's time */
  private readonly runV: Float64Array | null;
  private readonly runT: Float64Array | null;
  /** Running totals before each index, in lineCost's order */
  private readonly lapP: Float64Array;
  private readonly smP: Float64Array;
  private readonly lockP: Float64Array;
  private readonly enP: Float64Array | null;
  private readonly wallP: Float64Array | null;
  private readonly runP: Float64Array | null;
  private readonly j = new Journal();
  private readonly id: Record<string, number> = {};
  private readonly stageId: number[] = [];
  private readonly nProbes: number;
  /** First index each sum was changed from by the pending trial (its running totals are updated on accept) */
  private from = { lap: 0, sm: 0, lock: 0, en: 0, wall: 0, run: 0 };
  private cur: CostResult = { cost: NaN, lapS: NaN };
  private pending: CostResult | null = null;

  constructor(
    private readonly t: AiTrack,
    param: LineParam,
    b: LineBounds,
    private readonly limits: CarLimits,
    c: Float64Array,
    private readonly smoothW: number,
    private readonly walls?: WallClearance,
    private readonly straightW = 0,
    private readonly run?: RunSpec
  ) {
    const n = (this.n = t.n);
    this.vTop = limits.topSpeedMs;
    this.kMax = limits.maxKappa;
    this.gc = new Float64Array(n);
    this.gsb = new Float64Array(n);
    this.gss = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      this.gc[i] = G * Math.cos(t.slope[i]) * Math.cos(t.bank[i]);
      this.gsb[i] = G * Math.sin(t.bank[i]);
      this.gss[i] = G * Math.sin(t.slope[i]);
    }
    const arr = (name: string) => {
      const a = new Float64Array(n);
      this.id[name] = this.j.track(a);
      return a;
    };
    this.g = new LineGeometry(t, param, b, c, 3, this.j);
    for (let s = 0; s <= 12; s++) {
      const a = new Float64Array(n);
      this.stage.push(a);
      this.stageId.push(this.j.track(a));
    }
    this.lapT = arr('lapT');
    this.smT = arr('smT');
    this.lockT = arr('lockT');
    this.enT = straightW > 0 ? arr('enT') : null;
    this.nProbes = walls ? walls.probes.length : 0;
    if (walls) {
      this.wallT = new Float64Array(n * this.nProbes);
      this.id.wallT = this.j.track(this.wallT);
      this.wallCnt = arr('wallCnt');
    } else this.wallT = this.wallCnt = null;
    if (run) {
      this.runV = new Float64Array(run.finishI + 1);
      this.runT = new Float64Array(Math.max(1, run.finishI));
      this.id.runV = this.j.track(this.runV);
      this.id.runT = this.j.track(this.runT);
    } else this.runV = this.runT = null;
    this.lapP = new Float64Array(n + 1);
    this.smP = new Float64Array(n + 1);
    this.lockP = new Float64Array(n + 1);
    this.enP = straightW > 0 ? new Float64Array(n + 1) : null;
    this.wallP = walls ? new Float64Array(n + 1) : null;
    this.runP = run ? new Float64Array(run.finishI + 1) : null;
    this.reset();
  }

  /** The cost of the controls as they are now, worked out over the whole lap (after the caller changed them all) */
  reset(): CostResult {
    this.pending = null;
    this.evaluate(0, 0, true);
    this.accept();
    return this.cur;
  }

  get current(): CostResult {
    return this.cur;
  }

  /**
   * The cost with controls ka..kb (a cyclic run: ka may be below 0, kb above m − 1) moved by the caller since the last
   * accept or reject
   */
  trial(ka: number, kb: number): CostResult {
    if (this.pending) throw new Error('IncrementalLineCost: accept or reject the previous trial first');
    return this.evaluate(ka, kb, false);
  }

  accept() {
    const p = this.pending;
    if (!p) return;
    const n = this.n;
    const prefix = (P: Float64Array, T: Float64Array, f: number, end: number, skipZero: boolean) => {
      let s = P[f];
      for (let i = f; i < end; i++) {
        const v = T[i];
        if (!skipZero || v !== 0) s += v;
        P[i + 1] = s;
      }
    };
    prefix(this.lapP, this.lapT, this.from.lap, n, false);
    prefix(this.smP, this.smT, this.from.sm, n, false);
    prefix(this.lockP, this.lockT, this.from.lock, n, true);
    if (this.enT && this.enP) prefix(this.enP, this.enT, this.from.en, n, false);
    if (this.wallT && this.wallP && this.wallCnt) {
      const P = this.wallP, T = this.wallT, np = this.nProbes;
      let s = P[this.from.wall];
      for (let i = this.from.wall; i < n; i++) {
        if (this.wallCnt[i] !== 0) for (let q = i * np; q < i * np + np; q++) if (T[q] !== 0) s += T[q];
        P[i + 1] = s;
      }
    }
    if (this.runT && this.runP && this.run) prefix(this.runP, this.runT, this.from.run, this.run.finishI, false);
    this.j.clear();
    this.cur = p;
    this.pending = null;
  }

  reject() {
    if (!this.pending) return;
    this.j.undo();
    this.pending = null;
  }

  /** The grid offsets of the current line (a copy) */
  grid(): Float64Array {
    return Float64Array.from(this.g.off);
  }

  /** Whether the current cost is lineCost's to the last bit (`full` is lineCost on the current controls) */
  matches(full: CostResult): boolean {
    return full.cost === this.cur.cost && full.lapS === this.cur.lapS;
  }

  private evaluate(ka: number, kb: number, all: boolean): CostResult {
    const { n, t } = this;
    const j = this.j, g = this.g, seg = g.seg, kap = g.kap;
    const each = (rs: Ranges, id: number, f: (i: number) => void) => g.each(rs, id, f);
    const geo = g.update(ka, kb, all);
    all = geo.all;
    const { g0, g1, wSeg, wKap } = geo;

    // The speed plan (speed-plan.ts planSpeeds): the cornering limit, then each lap of each pass
    const L = this.limits, vTop = this.vTop, gc = this.gc, gsb = this.gsb, gss = this.gss, vc = t.vcurv;
    const vLat = this.stage[0];
    each(wKap, this.stageId[0], (i) => {
      const k = Math.abs(kap[i]);
      if (k < 1e-5) {
        vLat[i] = vTop;
        return;
      }
      const help = gsb[i] * Math.sign(kap[i] || 1);
      let lo2 = 1, hi2 = vTop;
      for (let it = 0; it < 30; it++) {
        const v = 0.5 * (lo2 + hi2);
        if (v * v * k <= L.lateral(v, gc[i] + v * v * vc[i]) + help) lo2 = v;
        else hi2 = v;
      }
      vLat[i] = lo2;
    });
    // A lap of a pass reads the curvature and step length a point either side of its own
    let dirty = win(g0 - 5, g1 + 5, n, all);
    const back = (i: number, vin: number, vj: number) => {
      const jj = i + 1 === n ? 0 : i + 1;
      const gEff = gc[jj] + vj * vj * vc[jj];
      const aLatMax = L.lateral(vj, gEff) + gsb[jj] * Math.sign(kap[jj] || 1);
      const aBrake = L.braking(vj, gEff) * longShare(vj * vj * kap[jj], aLatMax) + gss[i];
      const vMax = Math.sqrt(vj * vj + 2 * Math.max(0.5, aBrake) * seg[i]);
      return vMax < vin ? vMax : vin;
    };
    const fwd = (jj: number, vin: number, vi: number) => {
      const i = jj === 0 ? n - 1 : jj - 1;
      const aLatMax = L.lateral(vi, gc[i] + vi * vi * vc[i]) + gsb[i] * Math.sign(kap[i] || 1);
      const aAcc = L.traction(vi) * longShare(vi * vi * kap[i], aLatMax) - gss[i];
      const vMax = Math.sqrt(Math.max(0, vi * vi + 2 * aAcc * seg[i]));
      return vMax < vin ? Math.max(vMax, 1) : vin;
    };
    const passes: (1 | -1)[] = [-1, -1, -1, -1, 1, 1, -1, -1, 1, 1, -1, -1];
    for (let s = 1; s <= 12; s++) dirty = this.lap(s, passes[s - 1], dirty, passes[s - 1] < 0 ? back : fwd);

    // The lap time: each step's time, from the first that changed (a speed at either end, or its length)
    const v = this.stage[12];
    const wLap: Ranges = [];
    for (let r = 0; r < dirty.length; r += 2) cyclicRanges(dirty[r] - 1, dirty[r + 1], n, wLap);
    if (!all) wLap.push(...wSeg);
    const lapT = this.lapT;
    each(wLap.length > 0 ? merged(wLap) : [], this.id.lapT, (i) => (lapT[i] = seg[i] / Math.max(1, 0.5 * (v[i] + v[(i + 1) % n]))));
    const fLap = first(wLap, n);
    let lapS = this.lapP[fLap];
    for (let i = fLap; i < n; i++) lapS += lapT[i];

    // The smoothness, steering-lock and straightness penalties
    const wSm = win(g0 - 5, g1 + 4, n, all);
    const smT = this.smT, ds = t.ds;
    each(wSm, this.id.smT, (i) => {
      const d = kap[(i + 1) % n] - kap[i];
      smT[i] = (d * d) / ds;
    });
    const fSm = first(wSm, n);
    let sm = this.smP[fSm];
    for (let i = fSm; i < n; i++) sm += smT[i];
    const lockT = this.lockT, kMax = this.kMax;
    each(wKap, this.id.lockT, (i) => {
      const e = Math.abs(kap[i]) - kMax;
      lockT[i] = e > 0 ? e * e * seg[i] : 0;
    });
    const fLock = first(wKap, n);
    let lock = this.lockP[fLock];
    for (let i = fLock; i < n; i++) if (lockT[i] !== 0) lock += lockT[i];
    let en = 0;
    const enT = this.enT;
    if (enT && this.enP) {
      each(wKap, this.id.enT, (i) => (enT[i] = kap[i] * kap[i] * seg[i]));
      en = this.enP[fLock];
      for (let i = fLock; i < n; i++) en += enT[i];
    }
    let wall = 0, fWall = n;
    if (this.walls && this.wallT && this.wallCnt && this.wallP) {
      const wWall = win(g0 - 1, g1 + 1, n, all);
      const T = this.wallT, cnt = this.wallCnt, np = this.nProbes;
      for (let r = 0; r < wWall.length; r += 2) j.save(this.id.wallT, wWall[r] * np, wWall[r + 1] * np + np - 1);
      each(wWall, this.id.wallCnt, (i) => (cnt[i] = this.wallTerms(i, T)));
      fWall = first(wWall, n);
      wall = this.wallP[fWall];
      for (let i = fWall; i < n; i++) if (cnt[i] !== 0) for (let q = i * np; q < i * np + np; q++) if (T[q] !== 0) wall += T[q];
    }

    // A point-to-point course is timed on its standing run (line-opt.ts standingRunS) on the braking envelope
    let fRun = 0;
    if (this.run && this.runV && this.runT && this.runP) lapS = this.standingRun(all, wKap, this.stageDirty[4], (f) => (fRun = f));

    let cost = lapS + this.smoothW * sm + LOCK_W * lock;
    if (this.walls) cost += WALL_W * wall;
    if (this.straightW > 0) cost += this.straightW * en;
    this.from = { lap: fLap, sm: fSm, lock: fLock, en: fLock, wall: fWall, run: fRun };
    this.pending = { cost, lapS };
    return this.pending;
  }

  /** The dirty ranges each stage left, for the standing run (it reads the braking envelope, stage 4) */
  private stageDirty: Ranges[] = [];

  /**
   * One lap of a pass, stage `s` from stage s − 1, in place (speed-plan.ts's backward / forward loops: a braking lap
   * runs from the last point down to 0, each point from the one after it; a forward lap from point 1 up to the last
   * and then 0, each from the one before it; both start from point 0 as the previous lap left it). Only the points
   * whose inputs changed, and the ones after them until the speed is what it was, are stepped. Returns the ranges it
   * stepped, where its output may differ
   */
  private lap(s: number, dir: 1 | -1, dirty: Ranges, step: (i: number, vin: number, carry: number) => number): Ranges {
    const n = this.n;
    const IN = this.stage[s - 1], OUT = this.stage[s];
    const id = this.stageId[s];
    const OLD = this.j.shadow(id);
    const idx = dir < 0 ? (p: number) => n - 1 - p : (p: number) => (p === n - 1 ? 0 : p + 1);
    // Positions in stepping order of the dirty points, and the first step (it reads point 0) if point 0 is dirty
    const runs: number[] = [];
    let zero = false;
    for (let r = 0; r < dirty.length; r += 2) {
      const a = dirty[r], b = dirty[r + 1];
      if (a === 0) zero = true;
      if (dir < 0) runs.push(n - 1 - b, n - 1 - a);
      else if (a === 0) {
        runs.push(n - 1, n - 1);
        if (b >= 1) runs.push(0, b - 1);
      } else runs.push(a - 1, b - 1);
    }
    if (zero) runs.push(0, 0);
    const sorted = merged(runs);
    const done: Ranges = [];
    let r = 0;
    while (r < sorted.length) {
      const pa = sorted[r];
      let pb = sorted[r + 1];
      r += 2;
      let p = pa;
      let carry = p === 0 ? IN[0] : OUT[idx(p - 1)];
      for (;;) {
        while (r < sorted.length && sorted[r] <= p) {
          pb = Math.max(pb, sorted[r + 1]);
          r += 2;
        }
        if (p >= n) break;
        const i = idx(p);
        const was = OUT[i];
        const o = step(i, IN[i], carry);
        OLD[i] = was;
        OUT[i] = o;
        carry = o;
        p++;
        if (p > pb && o === was) break;
      }
      // Back to index ranges, kept for an undo
      const P0 = pa, P1 = p - 1;
      if (dir < 0) done.push(n - 1 - P1, n - 1 - P0);
      else if (P1 === n - 1) {
        if (P0 <= n - 2) done.push(P0 + 1, n - 1);
        done.push(0, 0);
      } else done.push(P0 + 1, P1 + 1);
    }
    for (let k = 0; k < done.length; k += 2) this.j.record(id, done[k], done[k + 1]);
    const out = merged(done);
    this.stageDirty[s] = out;
    return out;
  }

  /** The wall penalty's terms at grid point i (line-opt.ts wallPenalty), into T; how many are not 0 */
  private wallTerms(i: number, T: Float64Array): number {
    const t = this.t, w = this.walls!, N = this.n, n = this.g.off, np = this.nProbes;
    for (let q = i * np; q < i * np + np; q++) T[q] = 0;
    const room = Math.min(w.left[i], w.right[i]) - Math.abs(n[i]);
    if (room > 4) return 0;
    const a = (i - 1 + N) % N, b = (i + 1) % N;
    const px = t.x[i] + t.rx[i] * n[i], pz = t.z[i] + t.rz[i] * n[i];
    let hx = t.x[b] + t.rx[b] * n[b] - (t.x[a] + t.rx[a] * n[a]);
    let hz = t.z[b] + t.rz[b] * n[b] - (t.z[a] + t.rz[a] * n[a]);
    const hl = Math.hypot(hx, hz) || 1;
    hx /= hl;
    hz /= hl;
    const sgn = Math.sign(t.rx[i] * -t.tz[i] + t.rz[i] * t.tx[i]) || 1;
    const qx0 = -hz * sgn, qz0 = hx * sgn;
    let cnt = 0;
    for (let p = 0; p < np; p++) {
      const pr = w.probes[p];
      const r = -pr.x;
      const qx = px + hx * pr.z + qx0 * r, qz = pz + hz * pr.z + qz0 * r;
      let jj = (i + Math.round(pr.z / t.ds) + N) % N;
      for (let it = 0; it < 3; it++) {
        const along = (qx - t.x[jj]) * t.tx[jj] + (qz - t.z[jj]) * t.tz[jj];
        const step = Math.round(along / t.ds);
        if (step === 0) break;
        jj = (jj + step + N) % N;
      }
      const nq = (qx - t.x[jj]) * t.rx[jj] + (qz - t.z[jj]) * t.rz[jj];
      const e = nq >= 0 ? nq - (w.right[jj] - w.marginM) : -nq - (w.left[jj] - w.marginM);
      if (e > 0) {
        T[i * np + p] = e * e * t.ds;
        cnt++;
      }
    }
    return cnt;
  }

  /** The standing run's time (line-opt.ts standingRunS), stepped again from the first step whose inputs changed */
  private standingRun(all: boolean, wKap: Ranges, envDirty: Ranges, setFrom: (f: number) => void): number {
    const t = this.t, L = this.limits, finishI = this.run!.finishI;
    const V = this.runV!, T = this.runT!, P = this.runP!, kap = this.g.kap, seg = this.g.seg, env = this.stage[4];
    const n = this.n;
    // Step i reads the curvature and length at i and the envelope at i + 1
    let f = all ? 0 : finishI;
    let last = -1;
    for (let r = 0; r < wKap.length; r += 2) {
      f = Math.min(f, wKap[r]);
      last = Math.max(last, wKap[r + 1]);
    }
    for (let r = 0; r < envDirty.length; r += 2) {
      f = Math.min(f, Math.max(0, envDirty[r] - 1));
      last = Math.max(last, envDirty[r + 1] - 1);
    }
    if (all) last = finishI;
    f = Math.min(f, finishI);
    setFrom(f);
    let time = P[f];
    if (f >= finishI) return time;
    this.j.save(this.id.runV, f + 1, finishI);
    this.j.save(this.id.runT, f, finishI - 1);
    let v = V[f];
    let i = f;
    for (; i < finishI; i++) {
      const gEff = this.gc[i] + v * v * t.vcurv[i];
      const aLatMax = L.lateral(v, gEff) + this.gsb[i] * Math.sign(kap[i] || 1);
      const r = Math.min(1, Math.abs(v * v * kap[i]) / Math.max(1e-6, aLatMax));
      const aAcc = L.traction(v) * Math.sqrt(Math.max(0, 1 - r * r)) - this.gss[i];
      const vNext = Math.min(env[(i + 1) % n], Math.sqrt(Math.max(0, v * v + 2 * aAcc * seg[i])));
      const dt = seg[i] / Math.max(0.5, 0.5 * (v + vNext));
      T[i] = dt;
      time += dt;
      const was = V[i + 1];
      V[i + 1] = vNext;
      v = vNext;
      // Past every changed input with the speed back to what it was: the rest of the run is as before
      if (i >= last && vNext === was) {
        i++;
        break;
      }
    }
    for (; i < finishI; i++) time += T[i];
    return time;
  }
}

/** Sorted, merged ranges (overlapping or touching ones joined) */
function merged(rs: Ranges): Ranges {
  if (rs.length <= 2) return rs.slice();
  const pairs: [number, number][] = [];
  for (let r = 0; r < rs.length; r += 2) pairs.push([rs[r], rs[r + 1]]);
  pairs.sort((x, y) => x[0] - y[0]);
  const out: Ranges = [pairs[0][0], pairs[0][1]];
  for (let k = 1; k < pairs.length; k++) {
    const [a, b] = pairs[k];
    if (a <= out[out.length - 1] + 1) out[out.length - 1] = Math.max(out[out.length - 1], b);
    else out.push(a, b);
  }
  return out;
}
