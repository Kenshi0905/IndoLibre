import * as THREE from "three/webgpu";
import {
  abs,
  acos,
  atan,
  attribute,
  clamp,
  dFdx,
  dFdy,
  diffuseColor,
  dot,
  exp,
  float,
  fwidth,
  length,
  log,
  materialRoughness,
  max,
  min,
  mix,
  normalGeometry,
  normalLocal,
  positionGeometry,
  pow,
  select,
  smoothstep,
  sqrt,
  step,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { registerNodePatch } from "../node-patches";
import { TYRE_LOOK } from "../tyre-look";
import { PATCH_EDGE_SOFTNESS_M, SIDEWALL_BOW_SHARE, SIDEWALL_SOFTNESS_SHARE, SQUASH_CAP_SHARE } from "../tyre-shape";
import { hookStep } from "./material-hooks";
import { placeholderTexture } from "./placeholder";
import type { F, V2, V3, V4 } from "./world-noise";

/*
 * The car tyres on WebGPU: the tyre's deformation (tyre-deformation.ts DEFORM_GLSL, tyre-shape.ts) and its printed
 * surfaces, the 2025 wrap (tyre-wrap.ts), the Pirelli sidewall (pirelli-sidewall.ts) and the GT sidewall
 * (gt-tyre-sidewall.ts), the same maths as their GLSL.
 *
 * Every tyre of a kind shares one build: each wheel's own values (its spin, its road, its compound's textures) live in
 * the `{ value }` uniforms the GLSL side writes, and are read per draw through the drawn mesh's material (`object.material`,
 * so the shadow pass, which draws with its own material, reads the same ones). The deformation is the material's
 * `positionNode`, which three's shadow pass takes over too: the cast shadow deforms with the tyre (the GLSL side's
 * customDepthMaterial / customDistanceMaterial).
 */

type Uniforms = Record<string, { value: unknown }>;
type Lookup = WeakMap<THREE.Material, Uniforms>;

/** The stand-ins for the textures read per draw, by uniform name: the real ones' colour space and wrapping */
const STAND_INS: Record<string, [THREE.ColorSpace, THREE.Wrapping]> = {
  uTyreWrapRubber: [THREE.SRGBColorSpace, THREE.RepeatWrapping],
  uTyreWrapArt: [THREE.NoColorSpace, THREE.RepeatWrapping],
  uSidewallMap: [THREE.NoColorSpace, THREE.ClampToEdgeWrapping],
  uGtSwMap: [THREE.SRGBColorSpace, THREE.ClampToEdgeWrapping],
};

/** The drawn object's own value of `name`, from the uniforms its material was patched with */
function perObject<T>(lookup: Lookup, name: string, init: T, type: string): THREE.UniformNode<string, T> {
  return (uniform as unknown as (v: unknown, t: string) => THREE.UniformNode<string, unknown>)(init, type).onObjectUpdate(({ object }) => {
    const u = lookup.get((object as THREE.Mesh).material as THREE.Material);
    return (u ? u[name].value : init) as never;
  }) as unknown as THREE.UniformNode<string, T>;
}

/**
 * The drawn object's own texture `name` (a 1x1 black one until it is in), sampled at `at` (with explicit gradients when
 * given: set before the update, since `grad()` returns a copy of the node without it)
 */
function perObjectTexture(lookup: Lookup, name: string, at: V2, grad?: [V2, V2]): THREE.TextureNode {
  const [colorSpace, wrap] = STAND_INS[name];
  const standIn = placeholderTexture([0, 0, 0, 255], colorSpace, wrap);
  const node = grad ? texture(standIn, at).grad(grad[0], grad[1]) : texture(standIn, at);
  return node.onObjectUpdate(({ object }) => {
    const u = lookup.get((object as THREE.Mesh).material as THREE.Material);
    return (u?.[name].value as THREE.Texture | null) ?? standIn;
  }) as unknown as THREE.TextureNode;
}

/** diffuseColor.rgb = rgb, after the class's setupDiffuseColor (GLSL: after color_fragment) */
const setDiffuseRgb = (rgb: V3) => diffuseColor.assign(vec4(rgb, diffuseColor.a));

// --- tyre-deformation.ts --------------------------------------------------------------------------------------

const deformUniforms: Lookup = new WeakMap();

/** tyreRoadSide: one side of a road profile at u >= 0, (height, slope) */
function roadSide(u: F, ab: V4, end: V2): V2 {
  const k1 = ab.y.div(max(ab.x, 1e-4));
  const k2 = ab.w.sub(ab.y).div(max(ab.z.sub(ab.x), 1e-4));
  const k3 = end.y.sub(ab.w).div(max(end.x.sub(ab.z), 1e-4));
  const r1 = vec2(k1.mul(u), k1);
  const r2 = vec2(ab.y.add(k2.mul(u.sub(ab.x))), k2);
  const r3 = vec2(ab.w.add(k3.mul(u.sub(ab.z))), k3);
  return select(u.lessThanEqual(ab.x), r1, select(u.lessThanEqual(ab.z), r2, select(u.lessThanEqual(end.x), r3, vec2(end.y, 0.0)))) as unknown as V2;
}

/** tyreRoadProfile: the road profile above the plane at carrier coordinate t, (height, slope) */
function roadProfile(t: F, neg: V4, pos: V4, ends: V4): V2 {
  const n = roadSide(t.negate(), neg, ends.xy);
  const p = roadSide(t, pos, ends.zw);
  return select(t.lessThan(0.0), vec2(n.x, n.y.negate()), p) as unknown as V2;
}

/** tyreSafeNormalize */
function safeNormalize(v: V3, fallback: V3): V3 {
  const l2 = dot(v, v);
  return select(l2.greaterThan(1e-12), v.mul(l2.inverseSqrt()), fallback) as unknown as V3;
}

/** tyreSoftplus: about max(x, 0), eased over about k */
function softplus(x: F, k: F): F {
  return max(x, 0.0).add(log(float(1.0).add(exp(abs(x).negate().div(k)))).mul(k)) as unknown as F;
}

// The maths of tyre-shape.ts deformTyreVertex, step for step (the GLSL's tyreDeform)
registerNodePatch("tyre-deform", (material, ...args) => {
  const u = args[0] as Uniforms;
  deformUniforms.set(material, u);
  const f = (name: string) => perObject(deformUniforms, name, 0, "float") as unknown as F;
  const v4 = (name: string) => perObject(deformUniforms, name, new THREE.Vector4(), "vec4") as unknown as V4;
  const v3 = (name: string) => perObject(deformUniforms, name, new THREE.Vector3(), "vec3") as unknown as V3;
  const spin = f("uSpinAngle");
  const squash = f("uDeflection");
  const profile = v3("uTyreProfile");
  const plane = v4("uRoadPlane");
  const lean = v3("uLean");
  const windup = f("uWindup");
  const patch = v3("uPatch");

  const pos = positionGeometry as unknown as V3;
  const nrm = normalGeometry as unknown as V3;
  const c = spin.cos().toVar();
  const s = spin.sin().toVar();
  // Carrier (non-spinning wheel) frame: Rx(theta) * local
  const p0 = vec3(pos.x, c.mul(pos.y).sub(s.mul(pos.z)), s.mul(pos.y).add(c.mul(pos.z)));
  const n0 = vec3(nrm.x, c.mul(nrm.y).sub(s.mul(nrm.z)), s.mul(nrm.y).add(c.mul(nrm.z)));
  const bead = profile.x;
  const shoulder = profile.y;
  const H = max(profile.z.sub(bead), 1e-3).toVar();
  const contact = patch.z;
  const roadN = plane.xyz.toVar();
  const r0 = max(length(p0.yz), 1e-6).toVar();
  // Up the section: 0 at the bead (it never moves), 1 on the crown
  const t = clamp(r0.sub(bead).div(H), 0.0, 1.0).toVar();
  const side = select(pos.x.greaterThanEqual(0.0), float(1.0), float(-1.0));
  // Wind-up: the tread band turned about the axle against the rim
  const a = windup.mul(t);
  const ca = a.cos().toVar();
  const sa = a.sin().toVar();
  const p1 = vec3(p0.x, ca.mul(p0.y).sub(sa.mul(p0.z)), sa.mul(p0.y).add(ca.mul(p0.z)));
  const n1 = vec3(n0.x, ca.mul(n0.y).sub(sa.mul(n0.z)), sa.mul(n0.y).add(ca.mul(n0.z))).toVar();
  // Patch weight
  const down = roadN.yz.negate().div(max(length(roadN.yz), 1e-6));
  const ang = acos(clamp(dot(p1.yz, down).div(r0), -1.0, 1.0));
  const past = max(ang.sub(patch.x), 0.0).div(patch.y);
  const w = exp(past.mul(past).negate()).toVar();
  // Lean
  const p2 = p1.add(lean.mul(t.mul(w))).toVar();
  // The road along the vertex's ray from the axle
  const r = max(length(p2.yz), 1e-6).toVar();
  const dir = p2.yz.div(r).toVar();
  const cosRay = max(dot(roadN.yz, dir).negate(), 0.05).toVar();
  const across = roadProfile(p2.x, v4("uAcrossNeg"), v4("uAcrossPos"), v4("uAcrossEnds")).toVar();
  const hx = roadN.x.mul(p2.x).sub(plane.w).sub(across.x).toVar();
  // (the profile along the tread where the ray meets the plane)
  const along = roadProfile(hx.div(cosRay).mul(dir.y), v4("uAlongNeg"), v4("uAlongPos"), v4("uAlongEnds")).toVar();
  const reach = hx.sub(along.x).div(cosRay).toVar();
  // Radial squash: the tread down to the shoulder onto the road, the sidewall about the bead once the road reaches it
  const top = max(r, shoulder);
  const soft = float(PATCH_EDGE_SOFTNESS_M).add(max(shoulder.sub(r), 0.0).mul(SIDEWALL_SOFTNESS_SHARE));
  const over = min(softplus(top.sub(reach), soft as unknown as F), H.mul(SQUASH_CAP_SHARE)).mul(contact);
  const scale = float(1.0).sub(over.div(max(top.sub(bead), 1e-3))).toVar();
  const onTread = r.greaterThanEqual(shoulder);
  const flatAmt = select(
    onTread,
    contact.div(float(1.0).add(exp(clamp(r.sub(reach).negate().div(PATCH_EDGE_SOFTNESS_M), -30.0, 30.0)))),
    float(0.0)
  ).toVar() as unknown as F;
  // Sidewall bow along the axle, from the patch's squash (falling off past its edge)
  const chord = H.sub(min(squash.mul(w), H.mul(SQUASH_CAP_SHARE)));
  const bowM = sqrt(max(chord.mul(0.375).mul(H.sub(chord)), 0.0)).mul(SIDEWALL_BOW_SHARE).toVar();
  const keep = float(1.0).sub(flatAmt).toVar();
  const bow = side.mul(bowM).mul(4.0).mul(t).mul(float(1.0).sub(t)).mul(keep);
  const p3 = vec3(p2.x.add(bow), dir.mul(bead.add(r.sub(bead).mul(scale)))).toVar();
  // Anything still under the road is lifted onto it
  const height = dot(roadN, p3).sub(plane.w).sub(across.x).sub(along.x);
  const p4 = p3.add(roadN.mul(max(height.negate(), 0.0).mul(contact))).toVar();
  // Normals: the sidewall's remap shortens it radially and its bow tilts it; the flattened tread faces the road
  const sideScale = select(onTread, float(1.0), max(scale, 0.2)).toVar();
  const slope = side.mul(bowM).mul(4.0).mul(float(1.0).sub(t.mul(2.0))).mul(keep).div(H.mul(sideScale));
  const dr = dot(n1.yz, dir).mul(float(1.0).div(sideScale).sub(1.0)).sub(n1.x.mul(slope));
  const n2 = safeNormalize(vec3(n1.x, n1.yz.add(dir.mul(dr))), nrm);
  const surfN = safeNormalize(vec3(across.y, 0.0, along.y).sub(roadN), roadN.negate());
  const n3 = safeNormalize(mix(n2, surfN, flatAmt), surfN);
  // Back to mesh-local space: Rx(-theta)
  const outPos = vec3(p4.x, c.mul(p4.y).add(s.mul(p4.z)), s.negate().mul(p4.y).add(c.mul(p4.z)));
  const outNrm = safeNormalize(vec3(n3.x, c.mul(n3.y).add(s.mul(n3.z)), s.negate().mul(n3.y).add(c.mul(n3.z))), nrm);

  const m = material as unknown as { positionNode: THREE.Node | null };
  m.positionNode = outPos;
  // The deformed normal for the lit pass (the shadow pass needs the position only)
  hookStep(material, "setupPosition", { after: () => void normalLocal.assign(outNrm) });
});

// --- tyre-wrap.ts ---------------------------------------------------------------------------------------------

/** The strip's layout (tyre-wrap.ts): its tread edges and the art band, as v */
export interface TyreWrapLayout {
  treadOuter: number;
  treadInner: number;
  artV0: number;
  artV1: number;
  innerToOuter: number;
}

const wrapUniforms: Lookup = new WeakMap();

registerNodePatch("tyre-wrap", (material, ...args) => {
  const [u, layout] = args as [Uniforms, TyreWrapLayout];
  wrapUniforms.set(material, u);
  hookStep(material, "setupDiffuseColor", {
    after: () => {
      const f = (name: string) => perObject(wrapUniforms, name, 0, "float") as unknown as F;
      const outer = f("uTyreWrapOuter");
      const acrossAttr = attribute("tyreAcross", "float") as unknown as F;
      const t = select(outer.greaterThan(0.0), float(1.0).sub(acrossAttr), acrossAttr) as unknown as F;
      const { treadOuter: vo, treadInner: vi } = layout;
      const v = select(
        t.lessThan(1.0 / 3.0),
        t.mul(3.0 * vo),
        select(t.lessThan(2.0 / 3.0), mix(vo, vi, t.mul(3.0).sub(1.0)), mix(vi, 1.0, t.mul(3.0).sub(2.0)))
      ).toVar() as unknown as F;
      const rest = (positionGeometry as unknown as V3).yz.toVar();
      const turn = outer.mul(0.15915494);
      const uu = turn.mul(atan(rest.y, rest.x)).toVar();
      const dx = dFdx(rest);
      const dy = dFdy(rest);
      const r2 = max(dot(rest, rest), 1e-8);
      const gradX = vec2(turn.mul(rest.x.mul(dx.y).sub(rest.y.mul(dx.x))).div(r2), dFdx(v)).toVar();
      const gradY = vec2(turn.mul(rest.x.mul(dy.y).sub(rest.y.mul(dy.x))).div(r2), dFdy(v)).toVar();
      const rubber = perObjectTexture(wrapUniforms, "uTyreWrapRubber", vec2(uu, v) as unknown as V2, [gradX as unknown as V2, gradY as unknown as V2]).rgb;
      // The print on both sidewalls: the inner one mirrored across the tread and round the tyre
      const inner = step(vi, v);
      const sideV = mix(v, float(1.0).sub(v).mul(layout.innerToOuter), inner);
      const sideU = mix(uu, uu.negate(), inner);
      const band = layout.artV1 - layout.artV0;
      const artScale = mix(1.0, layout.innerToOuter, inner).mul(1.0 / band);
      const artV = sideV.sub(layout.artV0).div(band).toVar();
      const art = perObjectTexture(wrapUniforms, "uTyreWrapArt", vec2(sideU, artV) as unknown as V2, [
        vec2(gradX.x, gradX.y.mul(artScale)) as unknown as V2,
        vec2(gradY.x, gradY.y.mul(artScale)) as unknown as V2,
      ]).rg;
      const print = mix(art.r, art.g, f("uTyreWrapCinturato")).mul(step(0.0, artV)).mul(step(artV, 1.0));
      const tint = perObject(wrapUniforms, "uTyreWrapTint", new THREE.Color(), "color") as unknown as V3;
      setDiffuseRgb(mix(diffuseColor.rgb, mix(rubber, tint, print), f("uTyreWrapReady")) as unknown as V3);
    },
  });
});

// --- pirelli-sidewall.ts and gt-tyre-sidewall.ts ------------------------------------------------------------------

const sidewallUniforms: Lookup = new WeakMap();
const gtSidewallUniforms: Lookup = new WeakMap();

/** The sidewall disc's lookup at the rest position: (uv, face weight); `clampT` caps the radius (the GT discs) */
function sidewallUv(fit: V3, clampT: number | null): { uv: V2; face: F } {
  const rest = positionGeometry as unknown as V3;
  const radius = length(rest.yz);
  const t0 = fit.y.add(radius.sub(fit.x).mul(fit.z));
  const t = clampT === null ? t0 : clamp(t0, 0.0, clampT);
  const dir = rest.yz.div(max(radius, 1e-5));
  const side = select(rest.x.greaterThanEqual(0.0), float(1.0), float(-1.0));
  const uv = vec2(side.negate().mul(dir.y), dir.x).mul(t.mul(0.5)).add(0.5) as unknown as V2;
  const face = smoothstep(0.55, 0.8, abs((normalGeometry as unknown as V3).x)) as unknown as F;
  return { uv, face };
}

registerNodePatch("pirelli-sidewall", (material, ...args) => {
  const u = args[0] as Uniforms;
  sidewallUniforms.set(material, u);
  hookStep(material, "setupDiffuseColor", {
    after: () => {
      const f = (name: string) => perObject(sidewallUniforms, name, 0, "float") as unknown as F;
      const fit = perObject(sidewallUniforms, "uSidewallFit", new THREE.Vector3(), "vec3") as unknown as V3;
      const { uv, face } = sidewallUv(fit, null);
      const sw = perObjectTexture(sidewallUniforms, "uSidewallMap", uv).rgb;
      const rubber = pow(sw.r, 2.2);
      const logo = mix(sw.g, sw.b, f("uSidewallWet"));
      const tint = perObject(sidewallUniforms, "uSidewallTint", new THREE.Color(), "color") as unknown as V3;
      const color = mix(vec3(rubber), tint, logo);
      setDiffuseRgb(mix(diffuseColor.rgb, color, face.mul(f("uSidewallReady"))) as unknown as V3);
    },
  });
});

registerNodePatch("gt-tyre-sidewall", (material, ...args) => {
  const u = args[0] as Uniforms;
  gtSidewallUniforms.set(material, u);
  hookStep(material, "setupDiffuseColor", {
    after: () => {
      const fit = perObject(gtSidewallUniforms, "uGtSwFit", new THREE.Vector3(), "vec3") as unknown as V3;
      const { uv, face } = sidewallUv(fit, 0.98);
      const color = perObjectTexture(gtSidewallUniforms, "uGtSwMap", uv).rgb;
      const ready = perObject(gtSidewallUniforms, "uGtSwReady", 0, "float") as unknown as F;
      setDiffuseRgb(mix(diffuseColor.rgb, color, face.mul(ready)) as unknown as V3);
    },
  });
});

// --- tyre-look.ts ---------------------------------------------------------------------------------------------

const lookUniforms: Lookup = new WeakMap();

/** tyreLookHash / tyreLookNoise (tyre-look.ts) */
function lookHash(q: V2): F {
  const p = q.mul(vec2(123.34, 456.21)).fract().toVar();
  p.addAssign(dot(p, p.add(45.32)));
  return p.x.mul(p.y).fract() as unknown as F;
}
function lookNoise(q: V2): F {
  const i = q.floor().toVar();
  const f0 = q.fract();
  const u = f0.mul(f0).mul(f0.mul(-2.0).add(3.0)).toVar();
  const a = mix(lookHash(i), lookHash(i.add(vec2(1.0, 0.0))), u.x);
  const b = mix(lookHash(i.add(vec2(0.0, 1.0))), lookHash(i.add(vec2(1.0, 1.0))), u.x);
  return mix(a, b, u.y) as unknown as F;
}

registerNodePatch("tyre-look", (material, ...args) => {
  const u = args[0] as Uniforms;
  lookUniforms.set(material, u);
  const L = TYRE_LOOK;
  const frame = () => {
    const look = perObject(lookUniforms, "uTyreLook", new THREE.Vector4(), "vec4") as unknown as V4;
    const pickup = perObject(lookUniforms, "uTyrePickup", 0, "float") as unknown as F;
    const fit = perObject(lookUniforms, "uTyreLookFit", new THREE.Vector2(), "vec2") as unknown as V2;
    const p = positionGeometry as unknown as V3;
    const R = fit.x;
    const r = length(p.yz);
    const tread = smoothstep(R.mul(0.86), R.mul(0.92), r)
      .mul(float(1.0).sub(smoothstep(fit.y.mul(0.86), fit.y.mul(0.98), abs(p.x))))
      .toVar();
    const tc = vec2(atan(p.z, p.y).mul(R), p.x).toVar();
    const fw = fwidth(p);
    const near = float(1.0).sub(smoothstep(L.fade[0], L.fade[1], max(fw.x, max(fw.y, fw.z))));
    return { look, pickup, tread, tc, near };
  };
  // The matte: on the roughness the class reads (after any other patch's roughness node)
  hookStep(material, "setupVariants", {
    before: (self) => {
      const { look, tread } = frame();
      const prev = (self.roughnessNode as F | null) ?? (materialRoughness as unknown as F);
      const matte = clamp(look.x.mul(0.8).add(look.y.mul(0.5)), 0.0, 1.0).mul(tread);
      self.roughnessNode = mix(prev, max(prev, L.matteRoughness), matte);
    },
  });
  hookStep(material, "setupDiffuseColor", {
    after: () => {
      const { look, pickup, tread, tc, near } = frame();
      const k = tread.mul(near).toVar();
      const g = lookNoise(tc.mul(vec2(L.grainFreq[0], L.grainFreq[1])));
      const grain = smoothstep(float(1.0).sub(look.z.mul(L.grainCover)), float(1.05).sub(look.z.mul(L.grainCover)), g).mul(step(0.02, look.z));
      const cell = tc.mul(L.blisterCells).toVar();
      const id = cell.floor().toVar();
      const has = step(lookHash(id.add(7.1)), look.w.mul(L.blisterShare));
      const at = vec2(lookHash(id.add(1.3)), lookHash(id.add(4.7))).mul(0.4).add(0.3);
      const dist = length(cell.fract().sub(at)).div(L.blisterRadius).toVar();
      const pit = has.mul(float(1.0).sub(smoothstep(0.55, 1.0, dist)));
      const lip = has.mul(smoothstep(0.7, 1.0, dist)).mul(float(1.0).sub(smoothstep(1.0, 1.25, dist)));
      const sc = tc.mul(L.pickupCells).toVar();
      const sp = sc.floor().toVar();
      const sAt = vec2(lookHash(sp.add(2.9)), lookHash(sp.add(8.3))).mul(0.4).add(0.3);
      const speck = step(lookHash(sp), pickup.mul(L.pickupShare)).mul(
        float(1.0).sub(smoothstep(L.pickupRadius * 0.6, L.pickupRadius, length(sc.fract().sub(sAt))))
      );
      const matte = clamp(look.x.mul(0.8).add(look.y.mul(0.5)), 0.0, 1.0).mul(tread);
      const dark = float(1.0).sub(k.mul(grain.mul(L.grainDark).add(pit.mul(L.blisterDark)).sub(lip.mul(0.25)))).mul(matte.mul(L.dusty).add(1.0));
      setDiffuseRgb(mix(diffuseColor.rgb.mul(dark), vec3(...L.pickupColor), k.mul(speck)) as unknown as V3);
    },
  });
});
