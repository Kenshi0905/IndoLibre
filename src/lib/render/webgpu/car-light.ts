import * as THREE from "three/webgpu";
import { If, attribute, clamp, cross, dot, float, inverseSqrt, length, max, normalWorld, positionWorld, pow, reference, renderGroup, smoothstep, uniform, uniformArray, vec3 } from "three/tsl";
import { isPooled, poolVaryings } from "./car-surface";
import { registerNodePatch } from "../node-patches";
import { hookStep, wrapModel, type LightingModelLike } from "./material-hooks";
import type { F, V3, V4 } from "./world-noise";
import { LOW_BEAM_GAIN } from "../car-headlights";
import {
  CUTOFF_DEG,
  CUTOFF_SOFT_OVER,
  CUTOFF_SOFT_UNDER,
  CUTOFF_STEP_DEG,
  CUTOFF_STEP_FROM_DEG,
  CUTOFF_STEP_SLOPE,
  FALLOFF_DEG,
  HOT_BAND_DEG,
  HOT_LEAN_DEG,
  HOT_SHARE,
  HOT_WIDTH_DEG,
  SPREAD_DEG,
  SPREAD_WIDEN,
} from "../headlight-profile";

/*
 * Light the lighting model takes as ambient (GLSL: `irradiance +=` before lights_fragment_end), on WebGPU:
 *  - car-lamp-light.ts: the circuit lamps' light at each car. On WebGL a shared material's uniform is set around each
 *    car mesh's draw (with a forced uniform upload); here it is a per-draw uniform read from the drawn object, so the
 *    cars of one model share their material, their build and each its own light.
 *  - opponent-beams.ts: the other cars' merged headlight beams on the circuit's materials.
 */

const addIrradiance = (material: THREE.Material, light: (builder: THREE.NodeBuilder) => V3): void => {
  hookStep(material, "setupLightingModel", {
    after: (_self, model) => {
      const lm = model as LightingModelLike | null;
      if (!lm) return model;
      wrapModel(lm, "indirectDiffuse", (base, builder) => {
        const irradiance = (builder.context as unknown as { irradiance: V3 }).irradiance;
        irradiance.addAssign(light(builder));
        base(builder);
      });
      return lm;
    },
  });
};

// --- car-lamp-light.ts ----------------------------------------------------------------------------------------

const BLACK = new THREE.Color(0, 0, 0);

/** Lit once: a livery copy carries the patch (carryNodePatches) and the next walk of its car offers it again */
const lampLit = new WeakSet<THREE.Material>();

registerNodePatch("car-lamp-light", (material, ...args) => {
  const lightOf = args[0] as (object: THREE.Object3D) => THREE.Color | null;
  if (lampLit.has(material)) return;
  lampLit.add(material);
  addIrradiance(material, (builder) =>
    // The AI field's instanced pool brings each instance's car's light
    isPooled(builder) ? (poolVaryings(builder).lamp.xyz as unknown as V3) : (uniform as unknown as (v: THREE.Color, t: string) => THREE.UniformNode<"color", THREE.Color>)(new THREE.Color(), "color").onObjectUpdate(
      ({ object }) => lightOf(object as THREE.Object3D) ?? BLACK
    ) as unknown as V3
  );
});

// --- opponent-beams.ts ----------------------------------------------------------------------------------------

interface BeamUniforms {
  uLcBeamPos: { value: THREE.Vector4[] };
  uLcBeamDir: { value: THREE.Vector4[] };
  uLcBeamColor: { value: THREE.Color };
  uLcBeamCone: { value: THREE.Vector2 };
  /** Slots with a beam this frame (0: the loop is skipped) */
  uLcBeamCount: { value: number };
}

/** headlight-profile.ts lowBeamLite in TSL (the bell for the Gaussians, a square for the fall-off's power) */
const bell = (x: F): F => {
  const x2 = x.mul(x);
  return float(1).div(float(1).add(x2.mul(float(1).add(x2.mul(0.5))))) as unknown as F;
};
export function lowBeamLite(h: F, v: F): F {
  const cut = float(CUTOFF_DEG).add(clamp(h.sub(CUTOFF_STEP_FROM_DEG).mul(CUTOFF_STEP_SLOPE), 0, CUTOFF_STEP_DEG));
  const d = cut.sub(v);
  const edge = smoothstep(-CUTOFF_SOFT_OVER, CUTOFF_SOFT_UNDER, d);
  const q = max(d.sub(HOT_BAND_DEG), 0).div(FALLOFF_DEG);
  const hot = bell(h.sub(HOT_LEAN_DEG).div(HOT_WIDTH_DEG) as unknown as F);
  const wide = bell(h.div(float(SPREAD_DEG).add(max(d, 0).mul(SPREAD_WIDEN))) as unknown as F);
  return edge.div(float(1).add(q.mul(q))).mul(hot.mul(HOT_SHARE).add(wide.mul(1 - HOT_SHARE))) as unknown as F;
}

/**
 * One set of nodes per set of beams (a session's), shared by every circuit material and read from the render group:
 * made per material, each material had its own two uniform arrays and uploaded them for itself every frame (~620 of
 * the frame's uniform uploads at RISE); shared, the arrays upload once a frame
 */
interface BeamNodes {
  pos: { element(i: number): V4 };
  dir: { element(i: number): V4 };
  color: V3;
  cone: THREE.Node<"vec2"> & { x: F; y: F };
  count: F;
}
const beamNodes = new WeakMap<BeamUniforms, BeamNodes>();
function nodesFor(u: BeamUniforms): BeamNodes {
  let nodes = beamNodes.get(u);
  if (!nodes) {
    type Grouped = { setGroup(g: unknown): unknown };
    const g = <T>(n: T): T => (n as unknown as Grouped).setGroup(renderGroup) as T;
    nodes = {
      pos: g(uniformArray(u.uLcBeamPos.value, "vec4")) as unknown as BeamNodes["pos"],
      dir: g(uniformArray(u.uLcBeamDir.value, "vec4")) as unknown as BeamNodes["dir"],
      color: g(reference("value", "color", u.uLcBeamColor)) as unknown as V3,
      cone: g(reference("value", "vec2", u.uLcBeamCone)) as unknown as BeamNodes["cone"],
      count: g(reference("value", "float", u.uLcBeamCount)) as unknown as F,
    };
    beamNodes.set(u, nodes);
  }
  return nodes;
}

const holderIds = new WeakMap<object, number>();
let nextHolder = 0;

registerNodePatch("opponent-beams", (material, ...args) => {
  const u = args[0] as BeamUniforms;
  const count = u.uLcBeamPos.value.length;
  addIrradiance(material, () => {
    const { pos, dir, color, cone, count: beamCount } = nodesFor(u);
    const n = normalWorld as unknown as V3;
    const world = positionWorld as unknown as V3;
    // (unrolled: a slot with no beam, intensity 0, adds nothing)
    // Skipped while no car shines (all day: Ultra sets the beams up on every session, so the first dusk or rain
    // builds nothing)
    const lit = vec3(0.0).toVar();
    If(beamCount.greaterThan(0.0), () => {
      for (let i = 0; i < count; i++) {
        const p = pos.element(i);
        const d = dir.element(i);
        const l = p.xyz.sub(world);
        const dist = length(l);
        const r = dist.div(d.w);
        // a slot with no beam, or a pixel beyond its reach or outside its cone (most of the circuit): nothing
        const ray = l.div(max(dist, 1e-3)).negate();
        const fwd = d.xyz;
        const z = dot(ray, fwd);
        If(p.w.greaterThan(0.0).and(r.lessThan(1.0)).and(z.greaterThan(cone.x)), () => {
          // the point's angles off the beam's axis, right and up (the world's up: tangents in degrees)
          const right = vec3(fwd.z.negate(), 0.0, fwd.x).mul(inverseSqrt(max(fwd.x.mul(fwd.x).add(fwd.z.mul(fwd.z)), 1e-6)));
          const up = cross(right, fwd);
          const spot = lowBeamLite(dot(ray, right).div(z).mul(57.29578) as unknown as F, dot(ray, up).div(z).mul(57.29578) as unknown as F);
          const ndl = max(dot(n, ray).negate(), 0.0);
          const win = float(1.0).sub(r.mul(r).mul(r).mul(r));
          lit.addAssign(color.mul(p.w.mul(LOW_BEAM_GAIN).mul(spot).mul(ndl).mul(win).mul(win).div(pow(max(dist, 0.1), 0.8))));
        });
      }
    });
    return lit as unknown as V3;
  });
  let id = holderIds.get(u);
  if (id === undefined) holderIds.set(u, (id = nextHolder++));
  // One build per set of beams (a session's): another session's materials must not read this one's arrays
  return `${count}-${id}`;
});
