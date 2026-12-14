import type * as THREE from "three/webgpu";
import { cameraViewMatrix, float, length, materialOpacity, max, modelWorldMatrix, normalLocal, positionLocal, reference, varying, vec4 } from "three/tsl";
import { registerNodePatch } from "../node-patches";
import type { F } from "./world-noise";

/*
 * The wires' phone-wire AA (wire-aa.ts) on WebGPU: the tube kept at least about a pixel wide in the vertex stage, its
 * opacity faded by how much it was widened. The pixel's size is the GLSL module's shared `{ value }`, written before
 * each draw of the wire.
 */

type Value = { value: number };

registerNodePatch("wire-aa", (material, ...args) => {
  const a = args[0] as { pixel: Value; radius: Value; minPx: number };
  const m = material as THREE.Material & Record<string, unknown>;
  const r0 = reference("value", "float", a.radius) as unknown as F;
  const world = modelWorldMatrix.mul(vec4(positionLocal, 1.0));
  const depth = max(cameraViewMatrix.mul(world).z.negate(), 0.01);
  const r = max(r0, depth.mul(reference("value", "float", a.pixel) as unknown as F).mul(0.5 * a.minPx));
  const scale = max(length(modelWorldMatrix.mul(vec4(normalLocal, 0.0)).xyz), 1e-6);
  m.positionNode = positionLocal.add(normalLocal.mul(r.sub(r0).div(scale)));
  m.opacityNode = materialOpacity.mul(varying(r0.div(r) as unknown as THREE.Node, "v_lcWireCover") as unknown as F).mul(float(1.0));
});
