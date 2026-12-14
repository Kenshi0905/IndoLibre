import * as TSL from "three/tsl";
import { registerNodePatch } from "../node-patches";
import { hookStep } from "./material-hooks";
// Types only: the uniforms come in as the patch's arguments
import type { retroUniforms as RetroUniforms } from "../retroreflection";

/*
 * Retroreflection on WebGPU (retroreflection.ts): for each headlight beam, the light it brings to the surface times a
 * narrow lobe round the way back to the lamp, seen from the camera, added to the emission in the surface's own colour.
 */

// TSL's typings cannot follow the type promotions of shader maths written this freely; three checks the graphs
type N = any;

const { abs, cameraPosition, diffuseColor, dot, exp, float, length, materialEmissive, max, normalize, normalWorld, positionWorld, smoothstep, sqrt, uniform, vec3 } =
  TSL as N;

/** The lobe's half width (rad): sheeting returns light within a few degrees of the lamp */
const LOBE_RAD = 0.06;

/**
 * One set of uniform nodes for every patched material, read once a frame from the shared `{ value }` objects (per
 * material `reference` nodes cost a uniform update on every draw of every sign)
 */
const shared = new WeakMap<object, { on: N; gain: N; knee: N; pos: N[]; dir: N[] }>();

function nodesFor(u: typeof RetroUniforms): { on: N; gain: N; knee: N; pos: N[]; dir: N[] } {
  let n = shared.get(u);
  if (!n) {
    n = {
      on: uniform(0).onFrameUpdate(() => u.uRetroOn.value),
      gain: uniform(0).onFrameUpdate(() => u.uRetroGain.value / Math.PI),
      knee: uniform(0).onFrameUpdate(() => u.uRetroKnee.value),
      // The nodes hold the same vectors the CPU side writes in place
      pos: u.uRetroPos.map((p) => uniform(p.value)),
      dir: u.uRetroDir.map((d) => uniform(d.value)),
    };
    shared.set(u, n);
  }
  return n;
}

registerNodePatch("retroreflect", (material, ...args) => {
  const u = args[0] as typeof RetroUniforms;
  const cone = args[1] as readonly [number, number];
  const nodes = nodesFor(u);
  hookStep(material, "setupDiffuseColor", {
    before: (self) => {
      const P = positionWorld;
      const V = normalize(cameraPosition.sub(P));
      const on = nodes.on;
      let sum: N = float(0.0);
      for (let i = 0; i < u.uRetroPos.length; i++) {
        const bp = nodes.pos[i];
        const bd = nodes.dir[i];
        const toLamp = bp.xyz.sub(P);
        const d = max(length(toLamp), 0.5);
        const L = toLamp.div(d);
        const spot = smoothstep(cone[0], cone[1], dot(L.negate(), bd.xyz));
        // Decay 1, as the headlight spots, faded out past the beam's reach
        const fall = bp.w.div(d).mul(float(1.0).sub(smoothstep(bd.w.mul(0.7), bd.w, d)));
        const lobe = exp(float(1.0).sub(dot(L, V)).mul(-2.0 / (LOBE_RAD * LOBE_RAD)));
        // Sheeting works up to wide entrance angles; either face (boards are often single planes)
        const entrance = sqrt(abs(dot(normalWorld, L)));
        sum = sum.add(fall.mul(spot).mul(lobe).mul(entrance));
      }
      // Past the knee the return rolls off (k / (1 + k / knee)): bright, and still the sheeting's colour
      const k = sum.mul(on).mul(nodes.gain);
      const term = diffuseColor.rgb.mul(k.div(k.div(nodes.knee).add(1.0)));
      const own = (self as unknown as { emissive?: { isColor?: boolean } }).emissive?.isColor ? materialEmissive : vec3(0);
      const prev = (self.emissiveNode as N) ?? own;
      self.emissiveNode = prev.add(term);
    },
  });
  return "v1";
});
