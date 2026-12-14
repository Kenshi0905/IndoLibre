import type * as THREE from "three";

/*
 * Ultra's rain on the glass (src/lib/render/webgpu/rain-glass.ts), as the shared code sees it: tens of thousands of
 * drops simulated on the GPU in the windscreen's plane, drawn into the same water map the CPU drops of
 * windscreen-water.ts are, so everything that reads the map (the glass, the wiper blade, the side windows) is shared.
 * Types only: the builder lives in the WebGPU kit (`prepared.kit.createRainGlass`).
 */

/** The blades' sweep over one step, in the glass's own frame (m, degrees) */
export interface RainGlassSweep {
  pivots: readonly (readonly [number, number])[];
  inner: number;
  outer: number;
  fromDeg: number;
  toDeg: number;
}

/** One fixed step of the drops */
export interface RainGlassStep {
  dt: number;
  /** Drops landing on the glass per second */
  rate: number;
  /** Their size (spray: finer) */
  sizeScale: number;
  /** Felt along the glass (m/s²: gravity and the car's acceleration), and the air over it (m/s) */
  ax: number;
  ay: number;
  airMs: number;
  /** The fine beads' wetness gained per second, and the air's drying rate (1/s) */
  wetGain: number;
  airLoss: number;
  sweep: RainGlassSweep | null;
  /** How worn the blade is, 0-1: the streaks of water it leaves */
  wear: number;
}

export interface RainGlassGpu {
  readonly capacity: number;
  /** The drops and the fine beads and film, for the water map's scene (they replace the CPU drops there) */
  readonly meshes: readonly THREE.Mesh[];
  /** The glass's size (m) */
  resize(width: number, height: number): void;
  /** Dry glass from the next step */
  clear(): void;
  step(renderer: THREE.WebGLRenderer, s: RainGlassStep): void;
  dispose(): void;
}

export interface RainGlassOptions {
  capacity: number;
  /** The water map's depth sense (windscreen-water.ts reversedDepth) and its slope range */
  reversed: { value: number };
  slopeRange: number;
  /** The tallest drop drawn (m): heights are shares of it */
  rMax: number;
}
