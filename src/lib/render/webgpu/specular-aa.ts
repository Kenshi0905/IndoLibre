import * as THREE from "three/webgpu";
import { clearcoatNormalView, clearcoatRoughness, dFdx, dFdy, dot, min, negateOnBackSide, normalView, normalViewGeometry, roughness, sqrt } from "three/tsl";
import { SPEC_AA_KAPPA, SPEC_AA_SIGMA2, specularAaRequested } from "../specular-aa";
import type { F, V3 } from "./world-noise";

/*
 * Specular anti-aliasing (specular-aa.ts) on the node materials: after three's own roughness (its geometric term
 * included), the GGX alpha² grows by the variance of the shading normal's perturbation across the pixel, clamped.
 * Installed over the standard material's `setupVariants`, which the physical one calls first, so every converted
 * standard and physical material gets it, the patches' roughness nodes included; the physical one's clearcoat gets the
 * same from its own normal. Read after: the wet road's traced reflections take the filtered roughness.
 */

const filtered = (r: F, n: V3): F => {
  const d = n.sub(negateOnBackSide(normalViewGeometry) as unknown as V3);
  const du = dFdx(d);
  const dv = dFdy(d);
  const k = min(dot(du, du).add(dot(dv, dv)).mul(2 * SPEC_AA_SIGMA2), SPEC_AA_KAPPA);
  const a = r.mul(r);
  return sqrt(sqrt(min(a.mul(a).add(k), 1.0))) as unknown as F;
};

type SetupVariants = (this: THREE.NodeMaterial & Record<string, unknown>, builder: THREE.NodeBuilder) => unknown;

if (specularAaRequested()) {
  const standard = THREE.MeshStandardNodeMaterial.prototype as unknown as { setupVariants: SetupVariants };
  const ownStandard = standard.setupVariants;
  standard.setupVariants = function (builder) {
    const result = ownStandard.call(this, builder);
    const r = roughness as unknown as F;
    r.assign(filtered(r, normalView as unknown as V3));
    return result;
  };
  const physical = THREE.MeshPhysicalNodeMaterial.prototype as unknown as { setupVariants: SetupVariants };
  const ownPhysical = physical.setupVariants;
  physical.setupVariants = function (builder) {
    const result = ownPhysical.call(this, builder);
    if ((this as unknown as { useClearcoat: boolean }).useClearcoat) {
      const r = clearcoatRoughness as unknown as F;
      r.assign(filtered(r, clearcoatNormalView as unknown as V3));
    }
    return result;
  };
}
