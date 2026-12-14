// SPDX-License-Identifier: AGPL-3.0-or-later
type Sample = { p: number[]; s: number; w: number; sec?: number };
type Track = {
  metadata: { lengthMeters: number; pointToPoint?: unknown };
  samples: Sample[];
  checkpoints?: { s: number }[];
};
type Pose = { x: number; y: number; z: number; tick: number; waiting: boolean };
type Observation = Pose & { s: number };
export interface TrialState {
  status: 'ready' | 'running' | 'invalid';
  elapsedMs: number;
  bestMs: number | null;
  lastMs: number | null;
  lap: number;
  sector: number;
  checkpoints: number;
  total: number;
  reason: string;
}

const MS_PER_TICK = 2; // LibreCorsa VehiclePhysics.FIXED_DT
const EPS = 1e-6;

/** Closed street loops only. Local practice results are never submitted as race records. */
export class TimeTrial {
  private readonly length: number;
  private readonly samples: Sample[];
  private readonly gates: number[];
  private previous?: Observation;
  private started = 0;
  private furthest = 0;
  private result: TrialState = {
    status: 'ready',
    elapsedMs: 0,
    bestMs: null,
    lastMs: null,
    lap: 0,
    sector: 1,
    checkpoints: 0,
    total: 0,
    reason: '',
  };

  constructor(track: Track) {
    this.length = track.metadata.lengthMeters;
    this.samples = track.samples;
    if (
      track.metadata.pointToPoint ||
      !Number.isFinite(this.length) ||
      this.length <= 0 ||
      this.samples.length < 3 ||
      this.samples[0].s !== 0 ||
      this.samples.some(
        (v, i) =>
          ![v.s, v.w, v.p[0], v.p[1], v.p[2]].every(Number.isFinite) ||
          v.w <= 0 ||
          v.s >= this.length ||
          (i > 0 && this.samples[i - 1].s >= v.s),
      )
    )
      throw new Error('Time trials require a closed course with ordered distance samples');
    const gates = (track.checkpoints ?? []).map((c) => c.s).filter((s) => s > EPS && s < this.length - EPS);
    if (gates.some((s, i) => i > 0 && gates[i - 1] >= s))
      throw new Error('Checkpoints must follow the direction of travel');
    // A course without checkpoint metadata still needs a sequence of gates.
    const n = Math.max(4, Math.ceil(this.length / 200));
    this.gates = gates.length ? gates : Array.from({ length: n - 1 }, (_, i) => ((i + 1) * this.length) / n);
    this.result.total = this.gates.length;
  }

  /** Discard this attempt on a manual reset. Keep completed times for the same car. */
  reset(): void {
    this.previous = undefined;
    this.furthest = 0;
    this.result = { ...this.result, status: 'ready', reason: '', checkpoints: 0, elapsedMs: 0, sector: 1 };
  }

  private invalid(reason: string) {
    if (this.result.status === 'running') {
      this.result.status = 'invalid';
      this.result.reason = reason;
    }
  }

  // Project onto the actual 3D centreline segments. A road crossing overhead
  // must not count as the checkpoint below it. Width is interpolated in metres.
  private locate(p: Pose) {
    const samples = this.samples;
    let best = Infinity,
      s = 0,
      width = 0,
      sector = 1,
      dy = Infinity,
      lateralSq = Infinity;
    for (let i = 0; i < samples.length; i++) {
      const a = samples[i],
        b = samples[(i + 1) % samples.length];
      const x = b.p[0] - a.p[0],
        y = b.p[1] - a.p[1],
        z = b.p[2] - a.p[2];
      const u = p.x - a.p[0],
        v = p.y - a.p[1],
        w = p.z - a.p[2];
      const d = x * x + y * y + z * z;
      if (d < EPS) continue;
      const f = Math.max(0, Math.min(1, (x * u + y * v + z * w) / d));
      const dx = u - x * f,
        dz = w - z * f,
        h = v - y * f;
      const dist = dx * dx + dz * dz + h * h;
      if (dist >= best) continue;
      best = dist;
      lateralSq = dx * dx + dz * dz;
      dy = Math.abs(h);
      width = a.w + f * (b.w - a.w);
      s = (a.s + f * ((b.s || this.length) - a.s)) % this.length;
      sector = (f < 0.5 ? a.sec : b.sec) ?? Math.min(3, 1 + Math.floor((3 * s) / this.length));
    }
    return { s, sector, inside: dy < 2 && lateralSq <= (width / 2 + 0.15) ** 2 };
  }

  private start(tick: number): void {
    this.started = tick;
    this.furthest = 0;
    this.result.lap++;
    this.result.status = 'running';
    this.result.reason = '';
    this.result.checkpoints = 0;
  }

  update(pose: Pose): TrialState {
    const r = this.result;
    if (pose.waiting) return { ...r };
    if (![pose.x, pose.y, pose.z, pose.tick].every(Number.isFinite)) {
      this.invalid('Missing position');
      this.previous = undefined;
      return { ...r };
    }
    const a = this.previous;
    const { s, sector, inside } = this.locate(pose);
    r.sector = sector;
    this.previous = { ...pose, s };
    if (!inside) {
      this.invalid('Outside track limits');
      this.previous = undefined;
    } else if (a) {
      const ticks = pose.tick - a.tick;
      let delta = s - a.s;
      if (delta < -this.length / 2) delta += this.length;
      if (delta > this.length / 2) delta -= this.length;
      const distance = Math.hypot(pose.x - a.x, pose.z - a.z, pose.y - a.y);
      if (ticks < 0 || ticks > 250 || distance > 1 + 0.26 * ticks || Math.abs(delta) > 4 + distance * 1.8) {
        this.invalid('Position jump');
      } else if (delta < 0 && (s > a.s || this.furthest - s > 8)) {
        this.invalid('Wrong direction');
      } else if (delta > EPS && ticks > 0) {
        const end = a.s + delta;
        if (r.status === 'running') {
          while (r.checkpoints < this.gates.length && this.gates[r.checkpoints] <= end + EPS) {
            if (this.gates[r.checkpoints] < a.s - EPS) {
              this.invalid('Missed checkpoint');
              break;
            }
            r.checkpoints++;
          }
        }
        const crossing = s < a.s;
        if (crossing || (a.s === 0 && r.status === 'ready')) {
          const at = crossing ? a.tick + (ticks * (this.length - a.s)) / delta : a.tick;
          if (r.status === 'running' && r.checkpoints === this.gates.length) {
            r.lastMs = Math.round((at - this.started) * MS_PER_TICK);
            r.bestMs = Math.min(r.bestMs ?? Infinity, r.lastMs);
          }
          this.start(at);
        }
        this.furthest = Math.max(this.furthest, s);
      }
    }
    if (r.status === 'running') r.elapsedMs = Math.max(0, Math.round((pose.tick - this.started) * MS_PER_TICK));
    return { ...r };
  }
}
