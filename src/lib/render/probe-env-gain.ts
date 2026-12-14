import type * as THREE from "three";

/**
 * A material's own share of the probe's light (`material.userData`), multiplied into the intensity the probe sets.
 * The probe sets every car material's `envMapIntensity` itself, so a value a material set on its own is lost; this one
 * stays. Opt-in: the cabin parts take it (ported-car-materials.ts), nothing else does
 */
export const PROBE_ENV_GAIN_KEY = "lcProbeEnvGain";

/** The probe's light on `mat` times its own gain (`PROBE_ENV_GAIN_KEY`, 1 when unset or not a positive number) */
export function probeEnvIntensityFor(mat: THREE.Material, intensity: number): number {
  const gain = mat.userData?.[PROBE_ENV_GAIN_KEY] as unknown;
  return typeof gain === "number" && Number.isFinite(gain) && gain > 0 ? intensity * gain : intensity;
}
