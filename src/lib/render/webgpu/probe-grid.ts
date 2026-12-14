import type * as THREE from "three/webgpu";
import { cameraPosition, clamp, dot, mix, normalWorld, normalize, positionWorld, reference, reflect, smoothstep, step, texture } from "three/tsl";
import { PROBES } from "../lighting-look";
import { registerNodePatch } from "../node-patches";
import type { ProbeGridUniforms } from "../probe-grid";
import { hookStep, wrapModel, type LightingModelLike } from "./material-hooks";
import type { F, V3 } from "./world-noise";

/*
 * The WebGPU twin of probe-grid.ts's GLSL patch: the same two grid textures and `{ value }` uniforms, applied in the
 * lighting model's indirect step (after every light and the environment have added their part, before the diffuse
 * and specular terms read them). Wrapping `indirect` rather than `indirectDiffuse` keeps what venue-night-lighting
 * adds inside indirectDiffuse (the lamps' pools at night) out of the dimming, whatever order the patches went on in.
 */

type Ctx = { irradiance: V3; iblIrradiance: V3; radiance: V3 };
type N4 = THREE.Node<"vec4">;

registerNodePatch("probe-grid", (material, ...args) => {
  const [u, car] = args as [ProbeGridUniforms, boolean];
  hookStep(material, "setupLightingModel", {
    after: (_self, model) => {
      const lm = model as (LightingModelLike & { clearcoatRadiance?: V3 | null }) | null;
      if (!lm) return model;
      wrapModel(lm, "indirect", (base, builder) => {
        const ctx = builder.context as unknown as Ctx;
        const box = reference("value", "vec4", u.uLcProbeBox) as unknown as N4;
        const cell = reference("value", "float", u.uLcProbeCell) as unknown as F;
        const strength = reference("value", "float", u.uLcProbeStrength) as unknown as F;
        const lamp = reference("value", "color", u.uLcProbeLamp) as unknown as V3;
        const sun = reference("value", "color", u.uLcProbeSun) as unknown as V3;
        const n = normalWorld as unknown as V3;
        const pw = positionWorld as unknown as V3;
        const puv = pw.xz.add(n.xz.mul(cell.mul(0.5))).sub(box.xy).mul(box.zw).toVar();
        const pa = (texture(u.uLcProbeA.value, puv) as unknown as N4).toVar();
        const pb = (texture(u.uLcProbeB.value, puv) as unknown as N4).toVar();
        const inside = step(0.0, puv.x).mul(step(puv.x, 1.0)).mul(step(0.0, puv.y)).mul(step(puv.y, 1.0));
        const roofGate = smoothstep(pb.y.add(PROBES.roofGateM[0]), pb.y.add(PROBES.roofGateM[1]), pw.y).oneMinus();
        const g = strength.mul(inside).mul(roofGate).toVar();
        const vis = mix(1.0, clamp(pa.x.add(dot(pa.yzw, n)), 0.0, 1.0), g).toVar();
        ctx.irradiance.mulAssign(vis);
        if (!car) {
          // (a car's reflections are the live probe's: car-reflection-probe.ts films the tunnel round it already)
          ctx.iblIrradiance.mulAssign(vis);
          const r = reflect(normalize(pw.sub(cameraPosition)), n);
          const visR = mix(1.0, clamp(pa.x.add(dot(pa.yzw, r).mul(1.5)), 0.0, 1.0), g);
          ctx.radiance.mulAssign(visR);
          lm.clearcoatRadiance?.mulAssign(visR);
        }
        const lampShape = n.y.mul(0.3).add(0.7);
        ctx.irradiance.addAssign(lamp.mul(pb.z.mul(lampShape)).add(sun.mul(pb.x.mul(2.0))).mul(g));
        base(builder);
      });
      return lm;
    },
  });
  // (the car variant leaves the reflections alone: a different graph)
  return car ? "car" : undefined;
});
