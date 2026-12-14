import * as THREE from "three/webgpu";
import {
  attribute,
  abs,
  alphaT,
  anisotropy,
  anisotropyB,
  anisotropyT,
  modelViewMatrix,
  roughness,
  clamp,
  cross,
  dFdx,
  dFdy,
  diffuseColor,
  dot,
  faceDirection,
  float,
  floor,
  fract,
  frontFacing,
  fwidth,
  length,
  materialReference,
  materialRoughness,
  max,
  mix,
  mod,
  normalGeometry,
  normalView,
  normalize,
  positionGeometry,
  positionView,
  pow,
  reference,
  select,
  sign,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { registerNodePatch } from "../node-patches";
import { hookStep, perBuild } from "./material-hooks";
import { placeholderTexture } from "./placeholder";
import { isPooled, poolVaryings, unpackPair } from "./car-surface";
import type { F, V2, V3, V4 } from "./world-noise";
// Types only: the shared values and constants come in as arguments, so this chunk shares no module with WebGL's
import type { F1_PROJECTION as F1Projection, PORTED_PROJECTION as PortedProjection } from "../livery-projection";

/*
 * The car paint on WebGPU: the LC26 livery mask and carbon weave (car-materials.ts) and the tri-orthographic livery
 * projections (livery-projection.ts: the F1 painter's, the ported cars' and the GT3's), the same maths as their GLSL,
 * reading the same `{ value }` objects. Materials of a kind share one build; one material's (one car's) atlas, frame
 * and switches are read per draw through the drawn material. Adapted in part from adamikoo's PR #212 (LC26 carbon and
 * livery mask).
 */

type Value<T> = { value: T };
type Mat = THREE.Material & Record<string, unknown>;

/** diffuseColor.rgb = rgb, after the class's setupDiffuseColor */
const setDiffuseRgb = (rgb: V3) => diffuseColor.assign(vec4(rgb, diffuseColor.a));

// --- car-materials.ts: the LC26 skin's livery mask -------------------------------------------------------------

interface LiveryMaskColours {
  lc26Primary: Value<THREE.Color>;
  lc26Secondary: Value<THREE.Color>;
  lc26Accent: Value<THREE.Color>;
}

registerNodePatch("lc26-livery-mask", (material, ...args) => {
  const c = args[0] as LiveryMaskColours;
  hookStep(material, "setupDiffuseColor", {
    before: (self) => {
      // GLSL map_fragment: the map holds weights, not colour: diffuse = colour * mix of the livery's three
      const map = materialReference("map", "texture") as unknown as THREE.TextureNode;
      const w0 = (map as unknown as V4).rgb;
      const w = w0.div(max(w0.r.add(w0.g).add(w0.b), 1e-3));
      const mixed = (reference("value", "color", c.lc26Primary) as unknown as V3)
        .mul(w.r)
        .add((reference("value", "color", c.lc26Secondary) as unknown as V3).mul(w.g))
        .add((reference("value", "color", c.lc26Accent) as unknown as V3).mul(w.b));
      const colour = materialReference("color", "color") as unknown as V3;
      // (alpha 1: three multiplies the opacity in after the colour node)
      self.colorNode = vec4(colour.mul(mixed), 1.0);
    },
  });
});

// --- car-materials.ts: the LC26 carbon weave --------------------------------------------------------------------

/** lc26Twill: (profile across the tow, 1 where the warp is on top) */
function twill(p: V2): { prof: F; warpOver: F } {
  const c = floor(p);
  const f = fract(p);
  const warpOver = step(mod(c.x.add(c.y), 4.0), 1.5) as unknown as F;
  const prof = mix(sin(f.x.mul(Math.PI)), sin(f.y.mul(Math.PI)), warpOver) as unknown as F;
  return { prof, warpOver };
}

/**
 * lc26PerturbNormal: three's perturbNormalArb with unnormalised sigmas, on the view-space normal `n`, by the gradient
 * of `height` (m) across the screen; no area under the derivatives gives no bump
 */
function perturbNormal(n: V3, height: F): V3 {
  const eye = positionView as unknown as V3;
  const dPdx = dFdx(eye);
  const dPdy = dFdy(eye);
  const r1 = cross(dPdy, n);
  const r2 = cross(n, dPdx);
  const det = dot(dPdx, r1).mul(faceDirection);
  const grad = sign(det).mul(r1.mul(dFdx(height)).add(r2.mul(dFdy(height))));
  const bumped = n.mul(abs(det)).sub(grad);
  return select(dot(bumped, bumped).greaterThan(1e-30), normalize(bumped), n) as unknown as V3;
}

interface CarbonArgs {
  towPitch: number;
  reliefM: number;
}

const carbonState = perBuild<{ sign: F; fade: F; relief: F; w: V3; tow: F }>();

registerNodePatch("lc26-carbon", (material, ...args) => {
  const a = args[0] as CarbonArgs;
  const inv = 1 / a.towPitch;
  const weave = (self: object) => {
    let s = carbonState.get(self);
    if (!s) {
      const p = varying(positionGeometry, "vLc26ObjPos") as unknown as V3;
      const nrm = normalize(varying(normalGeometry, "vLc26ObjNrm")) as unknown as V3;
      const w4 = pow(abs(nrm), vec3(4.0));
      const w = w4.div(w4.x.add(w4.y).add(w4.z)).toVar();
      const hx = twill(vec2(p.z, p.y).mul(inv) as unknown as V2);
      const hy = twill(vec2(p.x, p.z).mul(inv) as unknown as V2);
      const hz = twill(vec2(p.x, p.y).mul(inv) as unknown as V2);
      const height = dot(w, vec3(hx.prof, hy.prof, hz.prof));
      const tow = dot(w, vec3(hx.warpOver, hy.warpOver, hz.warpOver));
      // Tows per pixel: sub-pixel weave averages to flat instead of shimmering
      const dp = fwidth(p);
      const towPerPx = max(dp.x, max(dp.y, dp.z)).mul(inv);
      const fade = float(1.0)
        .sub(smoothstep(0.15, 0.3, towPerPx))
        .mul(float(1.0).sub(smoothstep(8.0, 25.0, length(positionView))))
        .toVar() as unknown as F;
      const sgn = tow.mul(2.0).sub(1.0).toVar() as unknown as F;
      s = { sign: sgn, fade, relief: height.mul(a.reliefM).mul(fade) as unknown as F, w: w as unknown as V3, tow: tow as unknown as F };
      carbonState.set(self, s);
    }
    return s;
  };
  hookStep(material, "setupDiffuseColor", {
    after: (self) => {
      const s = weave(self);
      setDiffuseRgb(diffuseColor.rgb.mul(s.sign.mul(s.fade).mul(0.2).add(1.0)) as unknown as V3);
    },
  });
  hookStep(material, "setupVariants", {
    before: (self) => {
      const s = weave(self);
      self.roughnessNode = s.sign.mul(s.fade).mul(0.06).add(0.32);
    },
  });
  hookStep(material, "setupNormal", { after: (self, normal) => perturbNormal(normal as V3, weave(self).relief) });
  // The tows' anisotropic sheen (car-materials.ts' lights_physical_fragment patch): the weave's directions, not the UVs'
  hookStep(material, "setupVariants", {
    after: (self) => {
      if (!((self as unknown as { anisotropy?: number }).anisotropy! > 0)) return;
      const s = weave(self);
      const axis = (x: number, y: number, z: number) => modelViewMatrix.mul(vec4(x, y, z, 0.0)).xyz as unknown as V3;
      const onX = s.w.x.greaterThanEqual(max(s.w.y, s.w.z));
      const onY = onX.not().and(s.w.y.greaterThanEqual(s.w.z));
      const axA = select(onX, axis(0, 0, 1), axis(1, 0, 0));
      const axB = select(onX, axis(0, 1, 0), select(onY, axis(0, 0, 1), axis(0, 1, 0)));
      const n = normalView as unknown as V3;
      const dir = mix(axA, axB, s.tow) as unknown as V3;
      const t0 = dir.sub(n.mul(dot(dir, n))).toVar() as unknown as V3;
      const t = select(dot(t0, t0).greaterThan(1e-8), normalize(t0), normalize(cross(n, vec3(1e-3, 1.0, 0.0)))).toVar() as unknown as V3;
      anisotropyT.assign(t);
      anisotropyB.assign(cross(n, t));
      anisotropy.mulAssign(s.fade);
      alphaT.assign(mix((roughness as unknown as F).mul(roughness as unknown as F), 1.0, (anisotropy as unknown as F).mul(anisotropy as unknown as F)));
    },
  });
});

// --- The livery projections: f1-livery-painter.ts, ported-procedural-livery.ts, gt3-livery-painter.ts ---------------

/** One painted surface's values: its car's shared uniforms and its own frame */
interface LiverySurface {
  shared: Record<string, Value<unknown>>;
  frame: Value<THREE.Matrix4>;
}

const surfaces = new WeakMap<THREE.Material, LiverySurface>();


/** The drawn material's value `name` (from its car's shared uniforms, or `frame`) */
function own<T>(name: string, init: T, type: string): THREE.Node {
  return (uniform as unknown as (v: unknown, t: string) => THREE.UniformNode<string, unknown>)(init, type).onObjectUpdate(({ material }) => {
    const s = surfaces.get(material as THREE.Material);
    if (!s) return init as never;
    return (name === "frame" ? s.frame.value : s.shared[name].value) as never;
  }) as unknown as THREE.Node;
}

/** The drawn material's car's atlas, sampled at `at` (`tile`: the instanced pool's livery sheet tile, offset and scale) */
function atlas(name: string, at: V2, tile?: V4): V3 {
  const blankAtlas = placeholderTexture([255, 255, 255, 255], THREE.SRGBColorSpace);
  const uv = tile ? (tile.xy.add(at.mul(tile.zw)) as unknown as V2) : at;
  const node = texture(blankAtlas, uv).onObjectUpdate(({ material }) => {
    const s = surfaces.get(material as THREE.Material);
    return (s?.shared[name].value as THREE.Texture | undefined) ?? blankAtlas;
  });
  return (node as unknown as V4).rgb;
}

/** f1AtlasClamp / procAtlasClamp: a panel-local uv clamped into its padded atlas rect */
function atlasClamp(at: V2, origin: V2, size: V2, pad: number): V2 {
  const padV = vec2(pad, pad);
  return origin.add(padV).add(clamp(at, 0.0, 1.0).mul(max(size.sub(padV.mul(2.0)), 0.0001))) as unknown as V2;
}

/** f1CarbonTwill: +-1 by the 2x2 twill's tow */
const carbonTwill = (p: V2): F => step(mod(floor(p.x).add(floor(p.y)), 4.0), 1.5).mul(2.0).sub(1.0) as unknown as F;

/** The panel's rect as (origin, size) in atlas units */
const rect = (r: { x: number; y: number; w: number; h: number }, s: number): [V2, V2] => [
  vec2(r.x / s, r.y / s) as unknown as V2,
  vec2(r.w / s, r.h / s) as unknown as V2,
];

const liveryState = perBuild<{ mask: F; pos: V3; nrm: V3 }>();

/** The car-space position and normal through the surface's frame (vertex stage, as the GLSL's varyings) */
function framed(): { lp: V3; nrmRaw: V3 } {
  const frame = own("frame", new THREE.Matrix4(), "mat4") as unknown as THREE.Node<"mat4">;
  const lp = varying((frame as unknown as { mul(v: V4): V4 }).mul(vec4(positionGeometry, 1.0)).xyz, "vLcLivPos") as unknown as V3;
  const nrmRaw = varying(normalize((frame as unknown as { mul(v: V4): V4 }).mul(vec4(normalGeometry, 0.0)).xyz), "vLcLivNrm") as unknown as V3;
  return { lp, nrmRaw };
}

/** The carbon sheen where the livery is dark carbon: roughness and the twill's diffuse modulation (GLSL roughness patch) */
function installLiveryCarbon(material: THREE.Material, roughnessMix: number): void {
  hookStep(material, "setupVariants", {
    before: (self) => {
      const s = liveryState.get(self);
      if (!s) return;
      const r = (self.roughnessNode as F | null) ?? (materialRoughness as unknown as F);
      const t = liveryTwill(s);
      // Branch-free, as the diffuse in finishLivery: the twill already carries the mask, so a zero mask leaves it as it was
      self.roughnessNode = mix(r, 0.36, s.mask.mul(roughnessMix)).add(t.mul(0.055));
    },
  });
}

/** The twill term (fade and mask in), from the car-space position and normal */
function liveryTwill(s: { mask: F; pos: V3; nrm: V3 }): F {
  const cn = abs(s.nrm);
  const cp = select(cn.y.greaterThan(0.6), s.pos.xz, select(cn.x.greaterThan(0.6), s.pos.zy, s.pos.xy)) as unknown as V2;
  const invPitch = 190.0;
  const dp = fwidth(s.pos);
  const towsPerPx = max(dp.x, max(dp.y, dp.z)).mul(invPitch);
  const fade = float(1.0).sub(smoothstep(0.15, 0.32, towsPerPx)).mul(float(1.0).sub(smoothstep(8.0, 24.0, length(positionView))));
  return carbonTwill(cp.mul(invPitch) as unknown as V2).mul(fade).mul(s.mask) as unknown as F;
}

/** Sets the livery colour, the carbon mask and the twill's diffuse modulation (GLSL map patch, then roughness patch) */
function finishLivery(self: object, enabled: F, livCol: V3, lp: V3, ln: V3, carbon: { from: number; to: number }, strength: F): void {
  const maxC = max(livCol.r, max(livCol.g, livCol.b));
  const mask = select(enabled.greaterThan(0.5), float(1.0).sub(smoothstep(carbon.from, carbon.to, maxC)).mul(strength), float(0.0)).toVar() as unknown as F;
  const s = { mask, pos: lp, nrm: ln };
  liveryState.set(self, s);
  const base = select(enabled.greaterThan(0.5), livCol, diffuseColor.rgb) as unknown as V3;
  const t = liveryTwill(s);
  // Branch-free (the twill carries the mask, so a zero mask leaves the colour as it was): with
  // select(mask > 0.01, ..., base) the texels just off the carbon (the weave's lighter tows) came out in the body's
  // colour on WebGPU, as speckles over every carbon panel
  setDiffuseRgb(base.mul(t.mul(0.14).add(1.0)) as unknown as V3);
}

registerNodePatch("f1-livery", (material, ...args) => {
  const [shared, frame, p] = args as [Record<string, Value<unknown>>, Value<THREE.Matrix4>, typeof F1Projection];
  surfaces.set(material, { shared, frame });
  hookStep(material, "setupDiffuseColor", {
    after: (self, _result, builder) => {
      // The AI field's instanced pool (f1-livery-painter.ts f1LiveryPoolMaterial): the livery sheet's tile and the
      // livery's switch and carbon per instance
      const g = (builder as unknown as { geometry?: THREE.BufferGeometry }).geometry;
      const pv = isPooled(builder) && g?.getAttribute("aLcLivTile") ? poolVaryings(builder) : null;
      const tile = pv?.tile ?? undefined;
      // A zero tile: no livery on (its base colours); the carbon is the low half of the packed specular and carbon
      const liv = pv && tile ? { x: select(tile.z.notEqual(0.0), float(1.0), float(0.0)) as unknown as F, y: unpackPair(pv.lamp.w).y } : undefined;
      const b = p.bounds;
      const s = p.atlasSize;
      const pad = p.padPx / s;
      const fw = p.fwEndplate;
      const halo = p.haloInner;
      const rf = p.rearFace;
      const ff = p.frontFace;
      const w = p.weights;
      const { lp: lpV, nrmRaw } = framed();
      const lp = lpV.toVar() as unknown as V3;
      const ln = normalize(nrmRaw).toVar() as unknown as V3;
      const at = (uvNode: V2, r: [V2, V2]) => atlas("uLiveryAtlas", atlasClamp(uvNode, r[0], r[1], pad), tile);

      // 1) Top
      const uvTop = vec2(lp.z.sub(b.zMin).div(b.zSpan), float(b.xMax).sub(lp.x).div(b.xSpan)) as unknown as V2;
      const colTop = at(uvTop, rect(p.panels.top, s)).toVar() as unknown as V3;
      // 2) Side: the front wing's endplates, left (+X) or right (-X); one lookup at the chosen panel
      const isLeft = ln.x.greaterThanEqual(0.0);
      const onEndplate = lp.z.greaterThan(fw.zMinTrigger).and(abs(lp.x).greaterThan(fw.absXMinTrigger));
      const fwU = select(isLeft, float(fw.zMax).sub(lp.z).div(fw.zSpan), lp.z.sub(fw.zMin).div(fw.zSpan));
      const fwV = float(fw.yMax).sub(lp.y).div(fw.ySpan);
      const [fwO, fwS] = rect(p.panels.fwEndplateLeft, s);
      const fwOrigin = vec2(fwO.x, select(isLeft, float(p.panels.fwEndplateLeft.y / s), float(p.panels.fwEndplateRight.y / s)));
      const [lO, lS] = rect(p.panels.left, s);
      const [rO, rS] = rect(p.panels.right, s);
      const uvL = vec2(float(b.zMax).sub(lp.z).div(b.zSpan), float(b.yMax).sub(lp.y).div(b.ySpan));
      const uvR = vec2(lp.z.sub(b.zMin).div(b.zSpan), float(b.yMax).sub(lp.y).div(b.ySpan));
      const sideUv = select(onEndplate, vec2(fwU, fwV), select(isLeft, uvL, uvR)) as unknown as V2;
      const sideO = select(onEndplate, fwOrigin, select(isLeft, lO, rO)) as unknown as V2;
      const sideS = select(onEndplate, fwS, select(isLeft, lS, rS)) as unknown as V2;
      const colSide0 = atlas("uLiveryAtlas", atlasClamp(sideUv, sideO, sideS, pad), tile);
      // The halo's inner faces take the top view's colour
      const haloInner = lp.y
        .greaterThan(halo.yMin)
        .and(lp.z.greaterThan(halo.zMin))
        .and(lp.z.lessThan(halo.zMax))
        .and(abs(lp.x).lessThan(halo.absXMax))
        .and(ln.x.mul(lp.x).lessThan(0.0));
      const colSide = select(haloInner, colTop, colSide0) as unknown as V3;
      // 3) Rear or front face
      const rear = ln.z.lessThan(0.0);
      const uvRear = vec2(float(rf.xMax).sub(lp.x).div(rf.xSpan), float(rf.yMax).sub(lp.y).div(rf.ySpan));
      const uvFront = vec2(lp.x.sub(b.xMin).div(b.xSpan), float(ff.yMax).sub(lp.y).div(ff.ySpan));
      const [reO, reS] = rect(p.panels.rear, s);
      const [frO, frS] = rect(p.panels.front, s);
      const colEnd0 = atlas(
        "uLiveryAtlas",
        atlasClamp(select(rear, uvRear, uvFront) as unknown as V2, select(rear, reO, frO) as unknown as V2, select(rear, reS, frS) as unknown as V2, pad),
        tile
      );
      const midCar = smoothstep(rf.midCarZFrom, rf.midCarZTo, lp.z).mul(smoothstep(rf.midCarYFrom, rf.midCarYTo, lp.y));
      const colEnd = select(rear, mix(colEnd0, colTop, midCar), colEnd0) as unknown as V3;
      // Sharp tri-orthographic weights
      const wx = pow(abs(ln.x), w.xPower);
      const wy = pow(max(ln.y, 0.0).add(max(ln.y.negate(), 0.0).mul(w.yNegScale)), w.yPower);
      const wz0 = pow(abs(ln.z), w.zPower);
      const rearWing = lp.z
        .lessThan(w.rearWingZMax)
        .and(lp.y.greaterThan(w.rearWingYMin))
        .and(abs(lp.x).lessThan(w.rearWingAbsXMax))
        .and(ln.z.lessThan(w.rearWingNzMax));
      const wz = select(rearWing, max(wz0, w.rearWingWzMin), wz0);
      const livCol = colTop.mul(wy).add(colSide.mul(wx)).add(colEnd.mul(wz)).div(max(wx.add(wy).add(wz), 1e-4)) as unknown as V3;
      const enabled = (liv ? liv.x : own("uLiveryEnabled", 0, "float")) as unknown as F;
      const strength = (liv ? liv.y : own("uLiveryCarbonStrength", 0, "float")) as unknown as F;
      finishLivery(self, enabled, livCol, lp, nrmRaw, { from: p.carbon.smoothFrom, to: p.carbon.smoothTo }, strength);
    },
  });
  installLiveryCarbon(material, 0.7);
});

/** The ported (GT3, LMDh, classics) and the GT3 painters' projections: the same five panels, a few constants apart */
interface PortedVariant {
  /** Uniform name prefix: "uProc" or "uGt3" */
  prefix: string;
  /** Fixed heights the GT3 shader has where the ported one reads uniforms */
  hoodMinY: number | null;
  wingMinY: number | null;
  hoodWyMul: number;
  flipBackfacing: boolean;
}

registerNodePatch("ported-livery", (material, ...args) => {
  const [shared, frame, p, v] = args as [Record<string, Value<unknown>>, Value<THREE.Matrix4>, typeof PortedProjection, PortedVariant];
  surfaces.set(material, { shared, frame });
  const u = (name: string, init: unknown, type: string) => own(`${v.prefix}${name}`, init, type);
  hookStep(material, "setupDiffuseColor", {
    after: (self, _result, builder) => {
      // The AI field's instanced pool (ported-procedural-livery.ts portedPoolMaterial): tile and switches per instance
      const g = (builder as unknown as { geometry?: THREE.BufferGeometry }).geometry;
      const pv = isPooled(builder) && g?.getAttribute("aLcLivTile") ? poolVaryings(builder) : null;
      const tile = pv?.tile ?? undefined;
      const s = p.atlasSize;
      const pad = p.padPx / s;
      const w = p.weights;
      const { lp: lpV, nrmRaw } = framed();
      const lp = lpV.toVar() as unknown as V3;
      const ln0 = normalize(nrmRaw);
      const flip = v.flipBackfacing ? (u("FlipBackfacing", 0, "float") as unknown as F).greaterThan(0.5).and(frontFacing.not()) : null;
      const ln = (flip ? select(flip, ln0.negate(), ln0) : ln0).toVar() as unknown as V3;
      const min = u("Min", new THREE.Vector3(), "vec3") as unknown as V3;
      const maxB = u("Max", new THREE.Vector3(), "vec3") as unknown as V3;
      const span = max(maxB.sub(min), vec3(0.001)).toVar() as unknown as V3;
      // 1) Top
      const uvTop = vec2(lp.z.sub(min.z).div(span.z), maxB.x.sub(lp.x).div(span.x)) as unknown as V2;
      const [tO, tS] = rect(p.panels.top, s);
      const colTop = atlas(`${v.prefix}Atlas`, atlasClamp(uvTop, tO, tS, pad), tile);
      // 2) Left (+X) or right (-X)
      const sideV = maxB.y.sub(lp.y).div(span.y).toVar();
      const isLeft = ln.x.greaterThanEqual(0.0);
      const [lO, lS] = rect(p.panels.left, s);
      const [rO, rS] = rect(p.panels.right, s);
      const sideU = select(isLeft, maxB.z.sub(lp.z).div(span.z), lp.z.sub(min.z).div(span.z));
      const colSide = atlas(
        `${v.prefix}Atlas`,
        atlasClamp(vec2(sideU, sideV) as unknown as V2, select(isLeft, lO, rO) as unknown as V2, select(isLeft, lS, rS) as unknown as V2, pad),
        tile
      );
      // 3) Rear (-Z) or front (+Z)
      const rear = ln.z.lessThan(0.0);
      const [reO, reS] = rect(p.panels.rear, s);
      const [frO, frS] = rect(p.panels.front, s);
      const endU = select(rear, maxB.x.sub(lp.x).div(span.x), lp.x.sub(min.x).div(span.x));
      const colEnd = atlas(
        `${v.prefix}Atlas`,
        atlasClamp(vec2(endU, sideV) as unknown as V2, select(rear, reO, frO) as unknown as V2, select(rear, reS, frS) as unknown as V2, pad),
        tile
      );
      const wx0 = pow(abs(ln.x), w.xPower);
      const wy0 = pow(max(ln.y, 0.0).add(max(ln.y.negate(), 0.0).mul(w.yNegScale)), w.yPower);
      const wz0 = pow(abs(ln.z), w.zPower);
      // Sloped hoods and noses stay sharp on the top projection
      const hoodMinY = v.hoodMinY === null ? (u("HoodMinY", 0, "float") as unknown as F) : float(v.hoodMinY);
      const hood = lp.z
        .greaterThan(u("HoodStartZ", 0, "float") as unknown as F)
        .and(lp.y.greaterThan(hoodMinY))
        .and(ln.y.greaterThan(w.hoodNyMin));
      const wy1 = select(hood, wy0.mul(v.hoodWyMul), wy0);
      // The rear wing: mainplane top / rear and endplate sides crisp
      const wingMinY = v.wingMinY === null ? (u("WingMinY", 0, "float") as unknown as F) : float(v.wingMinY);
      const wing = lp.z.lessThan(u("WingRearZ", 0, "float") as unknown as F).and(lp.y.greaterThan(wingMinY));
      const mainplane = wing.and(abs(lp.x).lessThan(w.wingAbsXMax));
      const facesRear = ln.z.lessThan(w.wingRearNzMax);
      const wz = select(mainplane.and(facesRear), max(wz0, w.wingMainMinWeight), wz0);
      const wy = select(mainplane.and(facesRear.not()), max(wy1, w.wingMainMinWeight), wy1);
      const wx = select(wing.and(mainplane.not()), max(wx0, w.wingEndplateWxMin), wx0);
      const livCol0 = colTop.mul(wy).add(colSide.mul(wx)).add(colEnd.mul(wz)).div(max(wx.add(wy).add(wz), 1e-4));
      // The protruding front splitter tray stays dark carbon
      const splitterMaxY = u("SplitterMaxY", 0, "float") as unknown as F;
      const splitter = splitterMaxY.greaterThan(0.0).and(lp.y.lessThan(splitterMaxY)).and(lp.z.greaterThan(u("SplitterMinZ", 0, "float") as unknown as F));
      const livCol = select(splitter, vec3(0.011, 0.012, 0.015), livCol0) as unknown as V3;
      // A zero tile: no livery on (its base colours); the carbon is the low half of the packed specular and carbon
      const enabled = (pv && tile ? select(tile.z.notEqual(0.0), float(1.0), float(0.0)) : u("Enabled", 0, "float")) as unknown as F;
      const strength = (pv && tile ? unpackPair(pv.lamp.w).y : u("CarbonStrength", 0, "float")) as unknown as F;
      finishLivery(self, enabled, livCol, lp, nrmRaw, { from: p.carbon.smoothFrom, to: p.carbon.smoothTo }, strength);
    },
  });
  installLiveryCarbon(material, 0.72);
  return v.prefix;
});
