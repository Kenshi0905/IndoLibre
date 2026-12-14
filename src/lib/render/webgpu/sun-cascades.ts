import type * as THREE from "three";
import { SunLightShadowN } from "./sun-light-shadow";

/**
 * Gives the sun (golden-hour-environment.ts' SunLight) a shadow with room for `capacity` cascades, copying the settings
 * of three's two-cascade one it replaces (map size, biases, softness, near and reach, the casters' layers). It fits
 * and draws two, as three's does, until `setCascades` asks for more (Ultra's long shadows).
 */
export function useSunCascades(sunLight: THREE.Light, capacity: number): void {
  const old = (sunLight as unknown as { shadow: THREE.LightShadow<THREE.OrthographicCamera> }).shadow;
  if ((old as unknown as { cascadeCount?: number }).cascadeCount === capacity) return;
  const next = new SunLightShadowN(capacity);
  next.mapSize.copy(old.mapSize);
  next.bias = old.bias;
  next.normalBias = old.normalBias;
  next.radius = old.radius;
  next.intensity = old.intensity;
  next.autoUpdate = old.autoUpdate;
  next.camera.near = old.camera.near;
  next.camera.far = old.camera.far;
  next.camera.layers.mask = old.camera.layers.mask;
  // WebGPU draws each cascade with its own camera and that camera's layers: the same layers on all of them
  for (let i = 0; i < capacity; i++) next.getCamera(i).layers.mask = old.camera.layers.mask;
  next.setCascades(2, old.camera.far, 0.5);
  old.dispose();
  (sunLight as unknown as { shadow: THREE.LightShadow }).shadow = next;
}
