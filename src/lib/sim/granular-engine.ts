/**
 * Granular engine: plays an engine's recorded rev sweeps cycle by cycle at whatever rpm the car is at, the way the
 * game the recordings were made for plays them (`scripts/audio/port_ego_bdl.py`), instead of crossfading a few loops.
 *
 * Each sweep comes with the sample position of every engine cycle (two crank turns) in it. A read head plays the
 * recording on, one cycle after the next, each cycle stretched to the length the revs ask for, so the pitch is exact.
 * While the cycle coming up was recorded near those revs the head carries on into it; when the revs have moved away
 * (or held still while the recording swept on) it crosses, over one cycle, into a cycle recorded near them, picked at
 * random among those within a narrow window. Cycles start at the same point of the crank's turn, so the two heads are
 * in phase through the crossfade, whose gains hold the power steady for however alike the two cycles are. A run of revs that follows the recording plays it as it was recorded; held revs
 * wander through the stretch of recording around them, never the same loop twice.
 *
 * The audio thread mixes the on-load and overrun sweeps of each source (an engine and an exhaust microphone) into two
 * outputs, the outside view's (0) and the cockpit's (1), by four layer weights the bank sets every frame.
 */

export const GRANULAR_PROCESSOR = 'lc-granular-engine';

/** One recorded sweep, decoded at the context's rate, with its cycle boundaries in samples at that rate */
export interface GranularTrack {
  pcm: Float32Array;
  grains: Float64Array;
  layer: 'on' | 'off';
  /** Its level in the outside view and in the cockpit */
  ext: number;
  int: number;
}

export interface GranularOptions {
  /** How far (fraction of the revs) the next recorded cycle may be from them and still be played on into */
  trigger: number;
  /** How near (fraction) a cycle crossed into must have been recorded to the revs */
  window: number;
  /**
   * Every head turns with the crank all the time, a silent layer's too, so the on-load and overrun sweeps stay at the
   * same point of the turn and a blend of them is one engine changing load (a bank whose sweeps were cut at the same
   * crank angle). Off: a silent layer's head waits where it was
   */
  lockstep?: boolean;
}

export const DEFAULT_GRANULAR_OPTIONS: GranularOptions = { trigger: 0.03, window: 0.012 };

/** The layer weights the bank sets per frame: each layer's level in each view */
export interface GranularWeights {
  onExt: number;
  offExt: number;
  onInt: number;
  offInt: number;
}

/**
 * The processor, run on the audio thread (also evaluated by `scripts/verify/verify-granular-engine.ts` with a stand-in
 * for the worklet scope). No backticks or template placeholders inside.
 */
export const GRANULAR_WORKLET_SOURCE = String.raw`
/** Points per cycle at which two cycles are compared before crossing between them */
const COMPARE_POINTS = 48;

/** Each cycle's rpm from its length (a cycle is two crank turns) */
function cycleRpm(g, sr) {
  const n = g.length - 1;
  const r = new Float64Array(n);
  for (let c = 0; c < n; c++) r[c] = (120 * sr) / Math.max(1, g[c + 1] - g[c]);
  return r;
}

/** The recording's revs with its cycle-to-cycle jitter taken out: a running median of 7 cycles, then a mean of 5 */
function smoothRpm(r) {
  const n = r.length;
  const med = new Float64Array(n);
  const out = new Float64Array(n);
  const w = [];
  for (let c = 0; c < n; c++) {
    w.length = 0;
    for (let k = Math.max(0, c - 3); k <= Math.min(n - 1, c + 3); k++) w.push(r[k]);
    w.sort((a, b) => a - b);
    med[c] = w[w.length >> 1];
  }
  for (let c = 0; c < n; c++) {
    let s = 0;
    let m = 0;
    for (let k = Math.max(0, c - 2); k <= Math.min(n - 1, c + 2); k++) {
      s += med[k];
      m++;
    }
    out[c] = s / m;
  }
  return out;
}

class SweepPlayer {
  constructor(pcm, grains, sr, opts, seed) {
    this.pcm = pcm;
    this.g = grains;
    this.n = grains.length - 1;
    this.sr = sr;
    this.rs = smoothRpm(cycleRpm(grains, sr));
    const order = new Int32Array(this.n);
    for (let c = 0; c < this.n; c++) order[c] = c;
    order.sort((x, y) => this.rs[x] - this.rs[y]);
    this.order = order;
    this.sorted = new Float64Array(this.n);
    for (let k = 0; k < this.n; k++) this.sorted[k] = this.rs[order[k]];
    this.trigger = opts.trigger;
    this.window = opts.window;
    this.seed = (seed >>> 0) || 1;
    this.a = -1;
    this.b = -1;
    this.phase = 0;
    this.rho = 0;
  }
  rand() {
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x >>> 0;
    return this.seed / 4294967296;
  }
  /** First place in the rpm-sorted cycles at or above x */
  lower(x) {
    let lo = 0;
    let hi = this.n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.sorted[mid] < x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  /** A cycle recorded near rpm r, other than "not": at random within the window, else among the six nearest */
  pick(r, not) {
    let lo = this.lower(r * (1 - this.window));
    let hi = this.lower(r * (1 + this.window));
    if (hi - lo < 4) {
      const at = this.lower(r);
      lo = Math.max(0, Math.min(this.n - 6, at - 3));
      hi = Math.min(this.n, lo + 6);
    }
    const k = lo + Math.floor(this.rand() * (hi - lo));
    const c = this.order[k];
    if (c !== not || hi - lo < 2) return c;
    return this.order[k + 1 < hi ? k + 1 : lo];
  }
  /** Cycle c at phase 0..1, read between samples with a Catmull-Rom cubic */
  read(c, phase) {
    const g = this.g;
    const p = this.pcm;
    const last = p.length - 1;
    const pos = g[c] + phase * (g[c + 1] - g[c]);
    const i = Math.min(last, Math.max(0, Math.floor(pos)));
    const t = pos - i;
    const y0 = p[i > 0 ? i - 1 : 0];
    const y1 = p[i];
    const y2 = p[i + 1 <= last ? i + 1 : last];
    const y3 = p[i + 2 <= last ? i + 2 : last];
    return y1 + 0.5 * t * (y2 - y0 + t * (2 * y0 - 5 * y1 + 4 * y2 - y3 + t * (3 * (y1 - y2) + y3 - y0)));
  }
  /** How alike two cycles are, 0..1 (their correlation at the same points of the turn, none below 0) */
  alike(c, d) {
    let ab = 0;
    let aa = 0;
    let bb = 0;
    for (let k = 0; k < COMPARE_POINTS; k++) {
      const ph = (k + 0.5) / COMPARE_POINTS;
      const x = this.read(c, ph);
      const y = this.read(d, ph);
      ab += x * y;
      aa += x * x;
      bb += y * y;
    }
    return Math.max(0, Math.min(1, ab / (Math.sqrt(aa * bb) + 1e-12)));
  }
  /** At a cycle boundary: on into the next recorded cycle while it is near the revs, else across into one that is */
  next(r) {
    if (this.b >= 0) {
      this.a = this.b;
      this.b = -1;
    }
    const nx = this.a + 1;
    if (nx < this.n && Math.abs(this.rs[nx] / r - 1) <= this.trigger) {
      this.a = nx;
      return;
    }
    const j = this.pick(r, nx);
    // The fading head plays on into its own next cycle (the last one again at the recording's end), so it never jumps
    if (nx < this.n) this.a = nx;
    if (j !== this.a) {
      this.b = j;
      this.rho = this.alike(this.a, j);
    }
  }
  /** On by one sample at rpm r without reading it (a silent head in lockstep) */
  advance(r) {
    if (this.a < 0) {
      this.a = this.pick(r, -1);
      this.phase = 0;
    }
    this.phase += r / (120 * this.sr);
    if (this.phase >= 1) {
      this.phase -= 1;
      this.next(r);
    }
  }
  /** One sample at rpm r */
  sample(r) {
    if (this.a < 0) {
      this.a = this.pick(r, -1);
      this.phase = 0;
    }
    let y = this.read(this.a, this.phase);
    if (this.b >= 0) {
      // Equal-power gains, divided by the power two signals that alike add up to at them: steady for any likeness
      const q = 0.5 * Math.PI * this.phase;
      const co = Math.cos(q);
      const si = Math.sin(q);
      y = (y * co + this.read(this.b, this.phase) * si) / Math.sqrt(1 + 2 * this.rho * si * co);
    }
    this.phase += r / (120 * this.sr);
    if (this.phase >= 1) {
      this.phase -= 1;
      this.next(r);
    }
    return y;
  }
}

class GranularEngine extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: "rpm", defaultValue: 6000, minValue: 100, maxValue: 30000 },
      { name: "onExt", defaultValue: 0, minValue: 0, maxValue: 8 },
      { name: "offExt", defaultValue: 0, minValue: 0, maxValue: 8 },
      { name: "onInt", defaultValue: 0, minValue: 0, maxValue: 8 },
      { name: "offInt", defaultValue: 0, minValue: 0, maxValue: 8 },
    ];
  }
  constructor(options) {
    super();
    const o = options.processorOptions;
    this.tracks = o.tracks.map((t, i) => ({
      player: new SweepPlayer(t.pcm, t.grains, sampleRate, o.options, 0x9e3779b9 ^ ((i + 1) * 2654435761)),
      on: t.layer === "on",
      ext: t.ext,
      int: t.int,
    }));
    this.lockstep = !!o.options.lockstep;
    this.alive = true;
    this.port.onmessage = (e) => {
      if (e.data === "stop") this.alive = false;
    };
  }
  process(inputs, outputs, p) {
    if (!this.alive) return false;
    const ext = outputs[0] && outputs[0][0];
    const int = outputs[1] && outputs[1][0];
    if (!ext || !int) return true;
    const n = ext.length;
    const rpm = p.rpm;
    for (const t of this.tracks) {
      const we = t.on ? p.onExt : p.offExt;
      const wi = t.on ? p.onInt : p.offInt;
      // A layer silent in both views through the whole block is not played (its head waits where it was, or in
      // lockstep turns on with the others unread)
      if (we.length === 1 && wi.length === 1 && we[0] * t.ext < 1e-6 && wi[0] * t.int < 1e-6) {
        if (this.lockstep) for (let k = 0; k < n; k++) t.player.advance(rpm.length > 1 ? rpm[k] : rpm[0]);
        continue;
      }
      for (let k = 0; k < n; k++) {
        const y = t.player.sample(rpm.length > 1 ? rpm[k] : rpm[0]);
        ext[k] += y * t.ext * (we.length > 1 ? we[k] : we[0]);
        int[k] += y * t.int * (wi.length > 1 ? wi[k] : wi[0]);
      }
    }
    return true;
  }
}

registerProcessor("lc-granular-engine", GranularEngine);
`;

/** The processor module added to each context once */
const modules = new WeakMap<BaseAudioContext, Promise<void>>();

/** The context can run the granular engine (an AudioWorklet: a secure page, a browser from 2021 on) */
export function granularSupported(ctx: BaseAudioContext): boolean {
  return typeof AudioWorkletNode !== 'undefined' && !!(ctx as { audioWorklet?: unknown }).audioWorklet;
}

function addModule(ctx: BaseAudioContext): Promise<void> {
  let p = modules.get(ctx);
  if (!p) {
    const url = URL.createObjectURL(new Blob([GRANULAR_WORKLET_SOURCE], { type: 'text/javascript' }));
    p = ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
    modules.set(ctx, p);
    // A failed add may be tried again by the next bank
    p.catch(() => modules.delete(ctx));
  }
  return p;
}

/** The engine on the audio thread, its two outputs connected to the outside and cockpit buses */
export class GranularEngineNode {
  private constructor(
    private readonly node: AudioWorkletNode,
    private readonly params: Record<'rpm' | keyof GranularWeights, AudioParam>
  ) {}

  public static async create(
    ctx: AudioContext,
    tracks: GranularTrack[],
    options: GranularOptions,
    ext: AudioNode,
    int: AudioNode
  ): Promise<GranularEngineNode> {
    await addModule(ctx);
    const node = new AudioWorkletNode(ctx, GRANULAR_PROCESSOR, {
      numberOfInputs: 0,
      numberOfOutputs: 2,
      outputChannelCount: [1, 1],
      processorOptions: { tracks, options },
    });
    node.connect(ext, 0);
    node.connect(int, 1);
    const param = (name: string) => {
      const p = node.parameters.get(name);
      if (!p) throw new Error(`granular engine: no ${name} parameter`);
      return p;
    };
    return new GranularEngineNode(node, {
      rpm: param('rpm'),
      onExt: param('onExt'),
      offExt: param('offExt'),
      onInt: param('onInt'),
      offInt: param('offInt'),
    });
  }

  /** The revs (gliding over `pitchTau`) and the layer weights (over `tau`), as a loop grid takes them */
  public set(rpm: number, w: GranularWeights, now: number, pitchTau: number, tau: number): void {
    this.params.rpm.setTargetAtTime(rpm, now, pitchTau);
    this.params.onExt.setTargetAtTime(w.onExt, now, tau);
    this.params.offExt.setTargetAtTime(w.offExt, now, tau);
    this.params.onInt.setTargetAtTime(w.onInt, now, tau);
    this.params.offInt.setTargetAtTime(w.offInt, now, tau);
  }

  public dispose(): void {
    this.node.port.postMessage('stop');
    this.node.disconnect();
  }
}
