import { SURFACE_CODE } from "@/lib/sim/tyre-slide-fx";
import type { GpuParticleSink, GpuParticleSpawn } from "./gpu-particles-gpu";
import { newSpawn } from "./gpu-particles-gpu";

/**
 * What a wheel throws up off the paved road, on every renderer and preset (visual only: reads the wheels, changes
 * nothing). One emitter decides what flies and when, for the player's car and the AI cars near the camera; a sink
 * draws it: the CPU's instanced chunks and soft puffs (debris-pool.ts, visual-fx.ts) on WebGL and on WebGPU below
 * Ultra, the GPU's particles on Ultra (`GpuDebrisSink`).
 *
 * - Gravel (and sand): stones flung up and back off the tread, more the faster the wheel turns over the ground and the
 *   harder it slides or spins (a rooster tail off a spinning wheel, a sideways fan off a sliding one). They bounce,
 *   roll and settle; some lie where they land for a few seconds (on the track's edge where a car rejoins). A pale
 *   dust plume when dry, none when wet (wet gravel throws fewer, heavier stones).
 * - Grass (the circuits' terrain counts as grass): clods of earth and torn blades, a light brown dust when dry; mud
 *   when wet, flung in dark specks with a low spray.
 * - Paved run-off: the road's own effects (marks, smoke) and nothing thrown, at most a faint puff of dust from a tyre
 *   sliding hard on a dry surface.
 */

/** One wheel as the debris reads it (world space) */
export interface DebrisWheel {
  x: number;
  z: number;
  /** The ground's height under it (m) */
  ground: number;
  /** What it stands on (tyre-slide-fx.ts SURFACE_CODE) */
  code: number;
  /** The contact's world velocity across the ground (m/s) */
  vx: number;
  vz: number;
  /** The car's forward direction across the ground (unit) */
  fx: number;
  fz: number;
  /** How hard the tyre slides, 0..1 */
  slide: number;
  /** The tread's speed over the ground beyond rolling (wheelspin, m/s; 0 when unknown) */
  spin: number;
}

/** A chunk thrown (the sink copies it): a stone, a clod of earth or a torn blade of grass */
export interface DebrisChunk {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  ground: number;
  /** Radius (m) */
  size: number;
  r: number;
  g: number;
  b: number;
  /** Restitution off the ground */
  bounce: number;
  /** The rate (1/s) the air slows it */
  drag: number;
  /** Seconds */
  life: number;
  /** 0 a stone, 1 a clod, 2 a flat blade of grass */
  shape: 0 | 1 | 2;
}

/** A soft puff (the sink copies it): dust or mud spray */
export interface DebrisPuff {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  ground: number;
  size0: number;
  size1: number;
  life: number;
  r: number;
  g: number;
  b: number;
  alpha: number;
  /** Downward pull (m/s²): mud falls, dust floats */
  gravity: number;
}

export interface DebrisSink {
  chunk(c: DebrisChunk): void;
  puff(p: DebrisPuff): void;
}

const smooth = (x: number, a: number, b: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Linear colours of the materials thrown */
const GRAVEL_STONES: readonly (readonly [number, number, number])[] = [
  [0.22, 0.2, 0.17],
  [0.3, 0.27, 0.22],
  [0.16, 0.15, 0.13],
  [0.36, 0.32, 0.26],
];
const EARTH: readonly (readonly [number, number, number])[] = [
  [0.07, 0.045, 0.025],
  [0.1, 0.07, 0.04],
];
const BLADES: readonly (readonly [number, number, number])[] = [
  [0.05, 0.12, 0.025],
  [0.08, 0.17, 0.035],
];
const MUD: readonly [number, number, number] = [0.045, 0.032, 0.022];
const GRAVEL_DUST: readonly [number, number, number] = [0.42, 0.38, 0.3];
const EARTH_DUST: readonly [number, number, number] = [0.28, 0.19, 0.1];
const PAVED_DUST: readonly [number, number, number] = [0.49, 0.45, 0.38];

/** At most this many of one kind from one wheel in one frame (a long frame does not burst) */
const MAX_PER_FRAME = 4;
/** Share of the stones that settle and lie a while (the track edge's scattered gravel) */
const LINGER_SHARE = 0.1;

const _chunk: DebrisChunk = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, ground: 0, size: 0, r: 0, g: 0, b: 0, bounce: 0, drag: 0, life: 1, shape: 0 };
const _puff: DebrisPuff = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, ground: 0, size0: 0, size1: 0, life: 1, r: 0, g: 0, b: 0, alpha: 0, gravity: 0 };

const pick = <T>(list: readonly T[]): T => list[(Math.random() * list.length) | 0];

/** One wheel's emitter: what it owes of each kind carries over between frames, so the rates hold at any frame rate */
export class WheelDebris {
  private chunks = 0;
  private bits = 0;
  private puffs = 0;

  reset(): void {
    this.chunks = 0;
    this.bits = 0;
    this.puffs = 0;
  }

  /**
   * Throws this frame's debris off the wheel into `sink`. `wet`: the road's wetness (0..1); `rate`: the preset's
   * share of the full rates (the GPU expands each spawn further); `chunkRate`: its share for the stones and clods,
   * when that differs (Low keeps a few chunks flying, they are what reads as debris)
   */
  emit(w: DebrisWheel, dt: number, wet: number, rate: number, sink: DebrisSink, chunkRate = rate): void {
    const speed = Math.hypot(w.vx, w.vz);
    const code = w.code;
    const loose = code === SURFACE_CODE.gravel || code === SURFACE_CODE.grass;
    if (!(dt > 0) || (!loose && code !== SURFACE_CODE.paved) || (speed < 2 && w.spin < 3)) {
      this.reset();
      return;
    }
    const dry = 1 - smooth(wet, 0.05, 0.25);
    const spinK = Math.min(1, w.spin / 12);
    // How much the tread churns: rolling fast, sliding, spinning
    const churn = 0.35 * smooth(speed, 2, 30) + 0.9 * w.slide + 0.8 * spinK;

    if (code === SURFACE_CODE.paved) {
      // The road's own marks and smoke; a dry run-off's dust only under a tyre sliding hard
      this.chunks = this.bits = 0;
      const dust = dry * smooth(w.slide, 0.7, 1);
      this.puffs = Math.min(MAX_PER_FRAME, this.puffs + dt * 6 * dust * rate);
      for (; this.puffs >= 1; this.puffs--) this.dust(w, speed, PAVED_DUST, 0.12, 0.3, 1.6, 0.9, sink);
      return;
    }

    if (code === SURFACE_CODE.gravel) {
      this.chunks = Math.min(MAX_PER_FRAME, this.chunks + dt * 28 * churn * (1 - 0.3 * (1 - dry)) * chunkRate);
      for (; this.chunks >= 1; this.chunks--) this.stone(w, speed, wet, sink);
      this.bits = 0;
      this.puffs = Math.min(MAX_PER_FRAME, this.puffs + dt * 22 * dry * Math.min(1.2, churn) * rate);
      for (; this.puffs >= 1; this.puffs--) this.dust(w, speed, GRAVEL_DUST, 0.26, 0.45, 2.4 + 1.2 * Math.min(1, churn), 1.3 + 0.5 * Math.random(), sink);
      return;
    }

    // Grass: clods and blades dry, mud wet
    const wetK = 1 - dry;
    this.chunks = Math.min(MAX_PER_FRAME, this.chunks + dt * (16 * dry + 26 * wetK) * churn * chunkRate);
    for (; this.chunks >= 1; this.chunks--) {
      if (Math.random() < wetK) this.mud(w, speed, sink);
      else this.clod(w, speed, sink);
    }
    this.bits = Math.min(MAX_PER_FRAME, this.bits + dt * (20 * dry + 6 * wetK) * churn * rate);
    for (; this.bits >= 1; this.bits--) this.blade(w, speed, sink);
    this.puffs = Math.min(MAX_PER_FRAME, this.puffs + dt * (10 * dry + 8 * wetK) * Math.min(1.2, churn) * rate);
    for (; this.puffs >= 1; this.puffs--) {
      if (Math.random() < wetK) this.mudSpray(w, speed, sink);
      else this.dust(w, speed, EARTH_DUST, 0.16, 0.35, 1.7, 0.8, sink);
    }
  }

  /**
   * Velocity of a thrown piece: most of the contact's own (what leaves the back of a rolling tyre keeps the car's
   * speed, and the tread lifts it), back off the tread when it spins or slides, up, and spread
   */
  private fling(c: DebrisChunk | DebrisPuff, w: DebrisWheel, carry: number, back: number, up: number, spread: number): void {
    c.vx = w.vx * carry - w.fx * back + (Math.random() - 0.5) * spread;
    c.vz = w.vz * carry - w.fz * back + (Math.random() - 0.5) * spread;
    c.vy = up;
    c.x = w.x - w.fx * 0.3 + (Math.random() - 0.5) * 0.2;
    c.z = w.z - w.fz * 0.3 + (Math.random() - 0.5) * 0.2;
    c.ground = w.ground + 0.02;
  }

  private stone(w: DebrisWheel, speed: number, wet: number, sink: DebrisSink): void {
    const c = _chunk;
    const spin = Math.min(w.spin, 25);
    this.fling(c, w, 0.85, 1 + 3 * w.slide + 0.55 * spin, Math.min(7, 1.5 + Math.random() * (1.5 + 0.08 * speed + 0.15 * spin)), 1.6 + 3 * w.slide);
    c.y = w.ground + 0.06;
    const col = pick(GRAVEL_STONES);
    // Wet stones are darker
    const shade = 1 - 0.35 * Math.min(1, wet * 2);
    c.r = col[0] * shade;
    c.g = col[1] * shade;
    c.b = col[2] * shade;
    c.size = 0.018 + 0.03 * Math.random() * Math.random() + 0.012 * Math.random();
    c.bounce = 0.38;
    c.drag = 0.6;
    c.life = Math.random() < LINGER_SHARE ? 3 + 1.5 * Math.random() : 0.8 + 0.6 * Math.random();
    c.shape = 0;
    sink.chunk(c);
  }

  private clod(w: DebrisWheel, speed: number, sink: DebrisSink): void {
    const c = _chunk;
    this.fling(c, w, 0.8, 1 + 2.5 * w.slide + 0.4 * Math.min(w.spin, 25), Math.min(6, 1.2 + Math.random() * (1.2 + 0.06 * speed)), 1.4 + 2.5 * w.slide);
    c.y = w.ground + 0.06;
    const col = pick(EARTH);
    c.r = col[0];
    c.g = col[1];
    c.b = col[2];
    c.size = 0.03 + 0.04 * Math.random();
    c.bounce = 0.12;
    c.drag = 0.3;
    c.life = 1.2 + 0.8 * Math.random();
    c.shape = 1;
    sink.chunk(c);
  }

  private blade(w: DebrisWheel, speed: number, sink: DebrisSink): void {
    const c = _chunk;
    this.fling(c, w, 0.7, 1 + 2 * w.slide, Math.min(6, 1.4 + Math.random() * (1.4 + 0.06 * speed)), 1.8 + 2 * w.slide);
    c.y = w.ground + 0.08;
    const col = pick(BLADES);
    c.r = col[0];
    c.g = col[1];
    c.b = col[2];
    c.size = 0.035 + 0.035 * Math.random();
    c.bounce = 0.05;
    // Light and flat: the air takes it
    c.drag = 2.2;
    c.life = 1 + 0.7 * Math.random();
    c.shape = 2;
    sink.chunk(c);
  }

  private mud(w: DebrisWheel, speed: number, sink: DebrisSink): void {
    const c = _chunk;
    this.fling(c, w, 0.85, 1 + 3 * w.slide + 0.6 * Math.min(w.spin, 25), Math.min(7, 1.6 + Math.random() * (1.6 + 0.08 * speed)), 1.8 + 2.5 * w.slide);
    c.y = w.ground + 0.06;
    c.r = MUD[0] * (0.8 + 0.4 * Math.random());
    c.g = MUD[1] * (0.8 + 0.4 * Math.random());
    c.b = MUD[2];
    c.size = 0.012 + 0.025 * Math.random();
    c.bounce = 0.04;
    c.drag = 0.4;
    c.life = 0.9 + 0.6 * Math.random();
    c.shape = 1;
    sink.chunk(c);
  }

  private dust(w: DebrisWheel, speed: number, col: readonly [number, number, number], alpha: number, size0: number, size1: number, life: number, sink: DebrisSink): void {
    const p = _puff;
    this.fling(p, w, 0.65, 0, 0.8 + Math.random() * 0.9, 1.6);
    p.y = w.ground + 0.15;
    p.ground = w.ground;
    p.size0 = size0;
    p.size1 = size1;
    p.life = life;
    p.r = col[0];
    p.g = col[1];
    p.b = col[2];
    p.alpha = alpha;
    p.gravity = 0;
    sink.puff(p);
  }

  private mudSpray(w: DebrisWheel, speed: number, sink: DebrisSink): void {
    const p = _puff;
    this.fling(p, w, 0.7, 1 + 2 * w.slide, 1.2 + Math.random() * 1.2, 1.4);
    p.y = w.ground + 0.12;
    p.ground = w.ground;
    p.size0 = 0.2;
    p.size1 = 0.9;
    p.life = 0.55;
    p.r = MUD[0] * 1.6;
    p.g = MUD[1] * 1.6;
    p.b = MUD[2] * 1.6;
    p.alpha = 0.3;
    p.gravity = 6;
    sink.puff(p);
  }
}

/**
 * Ultra: the debris on the GPU's particles, each spawn expanded to `thicken.dust` jittered pieces (the CPU's rates
 * times the GPU's density). Chunks go to the solid group (lit, writing depth, bouncing), puffs to the soft one.
 */
export class GpuDebrisSink implements DebrisSink {
  private readonly s: GpuParticleSpawn = newSpawn();
  /** Extra pieces per spawn beyond the sink's own thickening (the AI cars' share) */
  scale = 1;

  constructor(private readonly gpu: GpuParticleSink | { spawn: GpuParticleSink["spawn"]; thicken: GpuParticleSink["thicken"] }) {}

  chunk(c: DebrisChunk): void {
    const s = this.s;
    s.x = c.x;
    s.y = c.y;
    s.z = c.z;
    s.vx = c.vx;
    s.vy = c.vy;
    s.vz = c.vz;
    s.ground = c.ground;
    s.life = c.life;
    // A blade lies flat and reads thinner; a lingering stone shrinks a little as it fades out
    s.size0 = c.shape === 2 ? c.size * 0.8 : c.size;
    s.size1 = c.life > 2.5 ? c.size * 0.7 : s.size0;
    s.alpha = 1;
    s.spin = Math.random() * Math.PI * 2;
    s.spinRate = (Math.random() - 0.5) * (c.shape === 2 ? 20 : 12);
    s.glow = 0;
    s.glowFade = 0;
    s.r = c.r;
    s.g = c.g;
    s.b = c.b;
    s.solidLight = 1;
    s.drag = c.drag;
    s.gravity = 9.81;
    s.rise = 0;
    s.bounce = c.bounce;
    s.count = Math.max(1, Math.min(8, Math.round(this.gpu.thicken.dust * this.scale)));
    s.posJitter = 0.1;
    s.velJitter = 0.5 + 0.03 * Math.hypot(c.vx, c.vz);
    s.sizeJitter = 0.5;
    this.gpu.spawn("solid", s);
  }

  puff(p: DebrisPuff): void {
    const s = this.s;
    s.x = p.x;
    s.y = p.y;
    s.z = p.z;
    s.vx = p.vx;
    s.vy = p.vy;
    s.vz = p.vz;
    s.ground = p.ground;
    s.life = p.life * 1.1;
    s.size0 = p.size0;
    s.size1 = p.size1;
    s.alpha = p.alpha * 0.8;
    s.spin = Math.random() * Math.PI * 2;
    s.spinRate = (Math.random() - 0.5) * 1.2;
    s.glow = 0;
    s.glowFade = 0;
    s.r = p.r;
    s.g = p.g;
    s.b = p.b;
    s.solidLight = 1;
    s.drag = 2.2;
    s.gravity = p.gravity;
    s.rise = p.gravity > 0 ? 0 : 0.05;
    s.bounce = 0;
    s.count = Math.max(1, Math.min(8, Math.round(this.gpu.thicken.dust * this.scale)));
    s.posJitter = 0.2;
    s.velJitter = 0.6;
    s.sizeJitter = 0.35;
    this.gpu.spawn("soft", s);
  }
}
