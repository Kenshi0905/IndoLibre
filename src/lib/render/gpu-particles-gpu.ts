/**
 * Ultra's particles on the GPU (types only: the builder lives in the WebGPU kit, `prepared.kit.createGpuParticles`).
 *
 * The CPU systems keep deciding what is thrown and when (tyre-spray.ts, sim/visual-fx.ts, floor-sparks.ts and
 * ultra-particles.ts' extras); on Ultra they hand each spawn to this sink instead of stepping it themselves. The GPU
 * expands a spawn into `count` jittered particles, moves them all in a compute pass and draws them from the same
 * buffers, so the CPU's cost no longer grows with the particles in the air.
 */
import type * as THREE from "three";
import type { FxUniforms } from "./effects-gpu";

/**
 * How a particle is drawn:
 * - `soft`: lit, soft-edged puffs fading against the scene (smoke, spray, dust, steam), see-through (OIT on Ultra)
 * - `glow`: additive, hot, stretched along their motion (sparks, exhaust flames)
 * - `solid`: small lit chunks writing depth (gravel, dirt clods)
 */
export type GpuParticleGroup = "soft" | "glow" | "solid";

/** One spawn; the sink copies it (reuse one object) */
export interface GpuParticleSpawn {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** The road's height under the spawn (m): soft puffs thin out towards it, bouncing ones bounce off it */
  ground: number;
  /** Seconds */
  life: number;
  /** Size (m) at birth and at the end of its life */
  size0: number;
  size1: number;
  alpha: number;
  spin: number;
  spinRate: number;
  /** The rear lamps' red on it at birth, and how fast that fades (1/s) */
  glow: number;
  glowFade: number;
  /** Albedo (soft, solid) or emitted colour (glow, linear, may exceed 1) */
  r: number;
  g: number;
  b: number;
  /**
   * Soft puffs: 1 lit as matter in the daylight and the sun (smoke, dust, steam), 0 as a mist the sky and the lamps
   * light (the spray's, tyre-spray.ts)
   */
  solidLight: number;
  /** The rate (1/s) its velocity takes the air's (the wind across, `rise` up) */
  drag: number;
  /** Downward acceleration (m/s²) */
  gravity: number;
  /** The vertical speed the air settles it at (m/s) */
  rise: number;
  /** Restitution off the ground (0: passes through, soft puffs) */
  bounce: number;
  /**
   * Glow streaks only. 1: drawn as the trail it leaves over a moment of its motion, seen from the moving camera
   * (`setCameraVelocity`), so its length on screen is the true projection and one flying at the lens is a dot (the
   * floor sparks). 0: stretched along its motion against `setViewVelocity` (the exhaust flames)
   */
  trail: number;
  /** Particles this spawn expands to on the GPU (1..8) */
  count: number;
  /** Their spread round the spawn: position (m), velocity (m/s) and size (share) */
  posJitter: number;
  velJitter: number;
  sizeJitter: number;
}

/** A spark contact's glow on the road (additive splat) */
export interface GpuGroundGlow {
  x: number;
  y: number;
  z: number;
  radius: number;
  /** 0: off */
  intensity: number;
}

export interface GpuParticlesOptions {
  /**
   * The spray's light uniforms (tyre-spray.ts: uAmbient, uLamp, uSunDir, uSunColor, uGlow, uBeamScale, uBeamPos,
   * uBeamDir, uNoise), shared so the GPU's puffs are lit as the CPU's are
   */
  light: FxUniforms;
  /** Daylight on the smoke (visual-fx.ts' uLight, 0.25..1) */
  daylight: { value: number };
  /** Soft particles fade against the scene's depth (false: a plain cut) */
  softEdges: boolean;
}

export interface GpuParticlesGpu {
  /** Add to the scene (on the view-only layer); never culled */
  readonly object: THREE.Object3D;
  /** Queues a spawn for the next update (dropped past the frame's spawn budget) */
  spawn(group: GpuParticleGroup, s: GpuParticleSpawn): void;
  /** A ground glow slot (0..GROUND_GLOWS-1) */
  setGroundGlow(slot: number, g: GpuGroundGlow): void;
  readonly groundGlows: number;
  /** The player's car's velocity (m/s): the exhaust flames' streaks stretch along their motion against it */
  setViewVelocity(x: number, y: number, z: number): void;
  /** The camera's own velocity (m/s): the trails (`GpuParticleSpawn.trail`) are their motion as it sees them */
  setCameraVelocity(x: number, y: number, z: number): void;
  /** The air the puffs drift with (m/s) */
  setWind(x: number, z: number): void;
  /** Uploads the frame's spawns and moves every particle (once a frame, before the scene is drawn) */
  update(renderer: unknown, dt: number): void;
  /** Particles spawned in the last second (an estimate of those alive) */
  readonly recentSpawns: number;
  /** Every particle gone at once (a jump, a new session) */
  clear(): void;
  /**
   * Builds the compute pipelines ahead of the first use (the draws keep one dead instance each, so the session's
   * precompile builds theirs)
   */
  warm(renderer: unknown): Promise<void>;
  dispose(): void;
}

/** The sink the CPU systems hand their spawns to on Ultra (null: they step their own) */
export interface GpuParticleSink {
  spawn(group: GpuParticleGroup, s: GpuParticleSpawn): void;
  /** Extra particles a CPU spawn may expand to on the GPU, per system (1 = as many as the CPU throws) */
  readonly thicken: { smoke: number; spray: number; dust: number; sparks: number };
}

/** A blank spawn to fill and reuse */
export function newSpawn(): GpuParticleSpawn {
  return {
    x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, ground: 0, life: 1, size0: 0.3, size1: 1, alpha: 0.5, spin: 0, spinRate: 0,
    glow: 0, glowFade: 1, r: 1, g: 1, b: 1, solidLight: 1, drag: 2, gravity: 0, rise: 0, bounce: 0, trail: 0, count: 1, posJitter: 0,
    velJitter: 0, sizeJitter: 0,
  };
}
