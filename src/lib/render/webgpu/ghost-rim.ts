import type * as THREE from "three/webgpu";
import { abs, diffuseColor, dot, float, materialEmissive, materialOpacity, max, min, normalViewGeometry, pow, positionViewDirection, uniform, vec3, vec4 } from "three/tsl";
import { registerNodePatch } from "../node-patches";
import { hookStep, perBuild } from "./material-hooks";

/*
 * Ultra's outline on the best-lap ghost: a glowing rim where its surfaces turn away from the camera (a fresnel term on
 * the geometry's normal), so the translucent car reads against the road and the sky at any distance. Drawn in the
 * ghost's own materials (visual-fx.ts ghostify applies the patch), it costs a few instructions per ghost pixel and no
 * pass of its own; three's OutlineNode would draw the whole scene's depth again every frame.
 *
 * The rim follows the ghost's fade (its opacity against GHOST_OPACITY), so it goes as the ghost nears the player.
 */

/** The rim's colour (linear, a little over white so the bloom catches it), how sharp it is, its opacity at the edge */
const RIM = { color: [0.45, 0.85, 1.25] as const, power: 3, alpha: 0.7, ghostOpacity: 0.3 } as const;

/** 1 while Ultra's outline rung is on (setUltra `outline`), 0 off: the materials keep the patch either way */
const rimOn = uniform(0);
/** Each build's rim term, worked out before the diffuse colour and read after it */
const rimOf = perBuild<THREE.Node<"float">>();

export function setGhostRim(on: boolean): void {
  rimOn.value = on ? 1 : 0;
}

registerNodePatch("ghost-rim", (material) => {
  hookStep(material, "setupDiffuseColor", {
    before: (self) => {
      const edge = float(1).sub(abs(dot(normalViewGeometry, positionViewDirection)));
      // the ghost's fade: its opacity now against the ghost's full opacity
      const share = min(materialOpacity.div(RIM.ghostOpacity), 1);
      const rim = pow(edge, RIM.power).mul(share).mul(rimOn);
      // A material with no emissive colour of its own (a basic one: the lamps' lenses) has no uniform to read
      const own = (self as unknown as { emissive?: { isColor?: boolean } }).emissive?.isColor ? (materialEmissive as unknown as THREE.Node<"vec3">) : vec3(0);
      const prev = (self.emissiveNode as THREE.Node<"vec3"> | null) ?? own;
      self.emissiveNode = prev.add(vec3(...RIM.color).mul(rim)) as unknown as THREE.Node;
      rimOf.set(self, rim as unknown as THREE.Node<"float">);
    },
    after: (self) => {
      const rim = rimOf.get(self);
      if (rim) diffuseColor.assign(vec4(diffuseColor.rgb, max(diffuseColor.a, rim.mul(RIM.alpha))));
    },
  });
});
