import * as THREE from "three/webgpu";
import { Discard, If, clamp, dot, float, fract, length, mix, normalWorldGeometry, positionWorld, screenCoordinate, smoothstep, step, uniform, vec2 } from "three/tsl";
import { registerNodePatch } from "../node-patches";
import { hookStep } from "./material-hooks";

/*
 * Ultra's see-through for the TV cameras: what stands between a trackside camera and the car it films (trees, fences,
 * posts, walls) fades out in a dither, so the car stays in shot. The circuit's materials carry the patch (applied when
 * the track loads, on Ultra); each pixel inside a cone from the camera to the car (thin at the camera, `radiusM` wide
 * at the car, stopping `clearM` short of it) is dropped against a screen-space noise by up to `fade`, which the TRAA
 * blends into a see-through veil. Surfaces facing up (the ground, the road, roofs) are kept, and the shadow passes
 * (an override material) never run it: what fades still casts its shadow.
 */

const DITHER = { radiusM: 3.2, nearRadiusM: 0.5, clearM: 2.8, nearM: 1.5, fade: 0.85 } as const;

/** 1 while a TV camera films a car with the rung on; 0 skips the test */
const active = uniform(0);
const eye = uniform(new THREE.Vector3());
const target = uniform(new THREE.Vector3());

/** Each frame: the camera and the car it films, or null (no TV camera, rung off) */
export function setOcclusionDither(view: { eye: THREE.Vector3; target: THREE.Vector3 } | null): void {
  if (!view) {
    active.value = 0;
    return;
  }
  active.value = 1;
  eye.value.copy(view.eye);
  target.value.copy(view.target);
}

registerNodePatch("occlusion-dither", (material) => {
  hookStep(material, "setupDiffuseColor", {
    after: () => {
      If(active.greaterThan(0.5), () => {
        const ab = target.sub(eye).toVar();
        const len = length(ab).toVar();
        const dir = ab.div(len.max(1e-3));
        const ap = positionWorld.sub(eye).toVar();
        const t = dot(ap, dir).toVar();
        const off = length(ap.sub(dir.mul(t)));
        const r = mix(float(DITHER.nearRadiusM), float(DITHER.radiusM), clamp(t.div(len.max(1e-3)), 0, 1));
        const inside = float(1)
          .sub(smoothstep(r.mul(0.55), r, off))
          .mul(step(DITHER.nearM, t))
          .mul(step(t, len.sub(DITHER.clearM)));
        const upright = float(1).sub(smoothstep(0.6, 0.85, normalWorldGeometry.y));
        // interleaved gradient noise on the screen: a fine, even dither the TRAA turns into a veil
        const noise = fract(fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715))).mul(52.9829189));
        Discard(inside.mul(upright).mul(DITHER.fade).greaterThan(noise));
      });
    },
  });
});
