import type * as THREE from "three";
import type { HeadlightBeam } from "./car-headlights";
import type { VenueLampLight } from "./venue-night-lighting";

/**
 * Ultra's night lights (WebGPU, webgpu/night-lights.ts): every circuit lamp and every other car's headlights as real
 * lights, shaded per pixel through three's clustered lighting, in place of the venue map's pools, the cars' lamp light
 * and the other cars' merged beams (the plan's `lamps`). Types only: the WebGL bundle never loads the module.
 */
export interface NightLightsGpu {
  /** The circuit's lamps at full night strength (venue-night-lighting.ts lampLights); replaces any set before */
  setLamps(lamps: readonly VenueLampLight[]): void;
  /**
   * Per drawn frame: the night share scales the lamps; the other cars' beams this frame (the nearest to `camera` get
   * a light each, up to the pool's size); `on` false hides every light (the approximations take over again)
   */
  update(night: number, beams: readonly HeadlightBeam[], beamCount: number, camera: THREE.Vector3, on: boolean): void;
  /** How many lamp and beam lights are lit now (for the profile line) */
  readonly litCount: number;
  dispose(): void;
}
