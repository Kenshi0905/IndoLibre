import * as THREE from "three/webgpu";
import {
  Discard,
  Fn,
  abs,
  attribute,
  clamp,
  dot,
  float,
  length,
  max,
  min,
  mix,
  normalize,
  positionGeometry,
  reference,
  reflect,
  smoothstep,
  sRGBTransferOETF,
  step,
  texture,
  toneMappingExposure,
  uv,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { registerNodePatch } from "../node-patches";
import { gt7ToneMapping } from "./gt7-tone-mapping-node";
// Types only: the shared values come in as arguments, so this chunk shares no module with WebGL's at run time
import type { VirtualMirrorGpu, VirtualMirrorUniforms } from "../virtual-mirror";
import type { LiveMirrorUniforms } from "../mirror-reflection";

/*
 * The mirrors on WebGPU: the virtual mirror's on-screen composite (virtual-mirror.ts) and the reflecting glass of a
 * ported car's mirrors (mirror-reflection.ts reflectingMirrorMaterial) as TSL, the same maths as their GLSL, reading the
 * same `{ value }` objects. The planar mirrors' plain textured glass needs nothing here.
 */

type F = THREE.Node<"float">;
type V2 = THREE.Node<"vec2">;
type V3 = THREE.Node<"vec3">;
type V4 = THREE.Node<"vec4">;

/**
 * A render target's texture read at WebGL-style coordinates (v up from the bottom). three's node textures read render
 * targets from the top-left on both backends (its GLSL builder flips them to match WebGPU's), so v is turned over here
 */
const fromBottomLeft = (at: V2): V2 => vec2(at.x, float(1.0).sub(at.y)) as unknown as V2;

/**
 * The rear view in a rounded rectangle, mirrored left to right, with a thin bezel, through GT7 tone mapping at the
 * renderer's exposure and the sRGB transfer (the GLSL's tonemapping and colorspace chunks): drawn with the renderer's own output
 * transform off, like the post chain's last pass
 */
function createComposite(map: THREE.Texture, u: VirtualMirrorUniforms): THREE.Material {
  const material = new THREE.NodeMaterial();
  material.name = "VIRTUAL_MIRROR";
  material.transparent = true;
  material.depthTest = false;
  material.depthWrite = false;
  material.fog = false;
  const sizePx = reference("value", "vec2", u.sizePx) as unknown as V2;
  const radiusPx = reference("value", "float", u.radiusPx) as unknown as F;
  // A full-screen quad: its corners straight to clip space (the viewport places it)
  material.vertexNode = vec4(positionGeometry.xy, 0.0, 1.0);
  material.fragmentNode = Fn(() => {
    const vUv = uv();
    const p = vUv.sub(0.5).mul(sizePx);
    const q = abs(p).sub(sizePx.mul(0.5)).add(radiusPx);
    const d = length(max(q, 0.0)).add(min(max(q.x, q.y), 0.0)).sub(radiusPx).toVar();
    Discard(d.greaterThan(0.5));
    const scene = texture(map, fromBottomLeft(vec2(float(1.0).sub(vUv.x), vUv.y) as unknown as V2)).rgb as unknown as V3;
    const rim = smoothstep(-3.0, -1.5, d);
    const edge = smoothstep(-4.5, -3.0, d).mul(float(1.0).sub(rim));
    const bezel = mix(scene, vec3(0.006), rim);
    const col = mix(bezel, vec3(0.6), edge.mul(0.25));
    const toned = sRGBTransferOETF(gt7ToneMapping(col as unknown as V3, toneMappingExposure as unknown as F)) as unknown as V3;
    return vec4(toned, float(1.0).sub(smoothstep(-0.5, 0.5, d) as unknown as F));
  })() as unknown as V4;
  return material;
}

export const virtualMirror: VirtualMirrorGpu = {
  createComposite: (map, uniforms) => createComposite(map as unknown as THREE.Texture, uniforms) as unknown as ReturnType<VirtualMirrorGpu["createComposite"]>,
};

/**
 * The live glass of a ported car's mirrors: each fragment looks up what its glass reflects from the driver's eye in the
 * rear view (`mirrorLookup`'s maths); glass with no reflection near black
 */
registerNodePatch("live-mirror-reflection", (material, ...args) => {
  const u = args[0] as LiveMirrorUniforms;
  const m = material as unknown as { map: THREE.Texture; colorNode: V4 | null };
  const map = m.map;
  const eye = reference("value", "vec3", u.mirrorEye) as unknown as V3;
  const cam = reference("value", "vec3", u.mirrorCamera) as unknown as V3;
  const win = reference("value", "vec4", u.mirrorWindow) as unknown as V4;
  const focus = reference("value", "float", u.mirrorFocus) as unknown as F;
  m.colorNode = Fn(() => {
    // Read in the fragment stage: three passes them through as varyings
    const pos = attribute("mirrorPos", "vec3") as unknown as V3;
    const nrm = attribute("mirrorNormal", "vec3") as unknown as V3;
    const live = step(0.25, dot(nrm, nrm));
    const n = normalize(nrm.add(vec3(0.0, 0.0, 1e-6)));
    const q = pos.add(reflect(normalize(pos.sub(eye)), n).mul(focus)).sub(cam);
    const t = q.xy.div(max(q.z.negate(), 1e-3));
    const lookup = clamp(t.sub(win.xy).div(win.zw.sub(win.xy)), 0.0, 1.0);
    return mix(vec4(vec3(0.03), 1.0), texture(map, fromBottomLeft(lookup as unknown as V2)), live);
  })() as unknown as V4;
});

/** The planar mirrors' glass (wing-mirrors.ts): the rear view on its own UVs, read the right way up */
registerNodePatch("mirror-surface", (material) => {
  const m = material as unknown as { map: THREE.Texture; colorNode: V4 | null };
  m.colorNode = texture(m.map, fromBottomLeft(uv() as unknown as V2)) as unknown as V4;
});
