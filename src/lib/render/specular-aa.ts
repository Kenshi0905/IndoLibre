import * as THREE from "three";
import { patchShader } from "./shader-patch";

/*
 * Specular anti-aliasing from the shading normal (Kaplanyan, Hill, Patney and Lefohn, "Filtering Distributions of
 * Normals for Shading Antialiasing", HPG 2016 / GDC 2016; Tokuyoshi and Kaplanyan, "Stable Geometric Specular
 * Antialiasing with Projected-Space NDF Filtering", JCGT 10(2), 2021).
 *
 * three widens roughness only by how fast the geometry's own normal turns across a pixel (`geometryRoughness`, from the
 * unperturbed normal). A normal the shader perturbs (normal maps, the asphalt's scanned aggregate and its raindrop
 * rings, the water beads on a car) can turn many times inside one pixel: its highlight then lands on some pixels and
 * misses their neighbours, and the road and the cars sparkle as the camera moves. Worst on standing water, where the
 * roughness is near zero, and on Medium and Low, where only FXAA smooths the image.
 *
 * The fix adds the variance of the perturbation across the pixel to the GGX alpha²:
 *   α'² = min(α² + min(2σ²(|∂n/∂x|² + |∂n/∂y|²), κ), 1)
 * with σ² = 1/(2π) (the pixel filter's variance) and κ = 0.18 (the clamp, so a pixel's sudden normal jump, a
 * triangle edge, cannot turn a surface into chalk). Only the perturbation's change counts (the shading normal less the
 * geometry's): three's own geometric term stays as it was, so a smooth curved panel keeps the look it has.
 *
 * WebGL: one change to three's `lights_physical_fragment` chunk, so every standard and physical material gets it, the
 * patches that set `roughnessFactor` before the chunk included (road, kerbs, scenery, car paint and its clearcoat).
 * WebGPU: the same filter on the node materials' roughness (webgpu/specular-aa.ts).
 *
 * `?specaa=off` leaves three's chunk as it is, for comparing.
 */

/** The pixel filter's variance σ² (1 / 2π) and the clamp κ on the added α² */
export const SPEC_AA_SIGMA2 = 0.15915494;
export const SPEC_AA_KAPPA = 0.18;

export function specularAaRequested(): boolean {
  return typeof window === "undefined" || new URLSearchParams(window.location.search).get("specaa") !== "off";
}

/** GLSL that filters the perceptual roughness `r` by the change of the shading normal `n` less the geometry's `n0` */
const filter = (r: string, n: string, n0: string) => /* glsl */ `{
	vec3 lcSaaDu = dFdx( ${n} - ${n0} );
	vec3 lcSaaDv = dFdy( ${n} - ${n0} );
	float lcSaaK = min( ${(2 * SPEC_AA_SIGMA2).toFixed(6)} * ( dot( lcSaaDu, lcSaaDu ) + dot( lcSaaDv, lcSaaDv ) ), ${SPEC_AA_KAPPA.toFixed(2)} );
	float lcSaaA = ${r} * ${r};
	${r} = sqrt( sqrt( min( lcSaaA * lcSaaA + lcSaaK, 1.0 ) ) );
}`;

let installed = false;

/** Patches three's chunk once per page (before the first material compiles) */
export function installSpecularAa(): void {
  if (installed || !specularAaRequested()) return;
  installed = true;
  THREE.ShaderChunk.lights_physical_fragment = patchShader(
    THREE.ShaderChunk.lights_physical_fragment,
    [
      [
        "material.roughness = min( material.roughness, 1.0 );",
        `material.roughness = min( material.roughness, 1.0 );\n${filter("material.roughness", "normal", "nonPerturbedNormal")}`,
      ],
      [
        "material.clearcoatRoughness = min( material.clearcoatRoughness, 1.0 );",
        `material.clearcoatRoughness = min( material.clearcoatRoughness, 1.0 );\n\t${filter("material.clearcoatRoughness", "clearcoatNormal", "nonPerturbedNormal")}`,
      ],
    ],
    "specular AA"
  );
}
