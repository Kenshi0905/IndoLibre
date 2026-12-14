import * as THREE from "three/webgpu";
import {
  abs,
  cameraPosition,
  cameraWorldMatrix,
  clamp,
  clearcoat,
  clearcoatRoughness,
  dot,
  float,
  max,
  metalness,
  mix,
  mrt,
  normalView,
  normalWorld,
  normalize,
  positionViewDirection,
  positionWorld,
  pow,
  reference,
  roughness,
  select,
  smoothstep,
  vec2,
  vec3,
  vec4,
} from "three/tsl";

/*
 * Ultra's wet reflections (webgpu/post.ts WET_SSR): the surfaces that mirror the world (the wet road, the circuit's
 * water) write where they face and how much they mirror into an output of their own beside the scene's colour, and the
 * post chain traces screen-space reflections from those pixels only. Every other material writes nothing there (the
 * pass's default, zero): the trace skips it.
 *
 * The output (half float): the world normal (octahedral, two channels), the share of the pixel's colour the
 * reflection takes (the mirror's Fresnel), and the surface's roughness.
 *
 * Ultra's dry reflections (post.ts SHEEN, `sheen` on): the same trace on dry surfaces that reflect sharply enough to
 * show it, the car paint's clearcoat and smooth metal (any facing: hence the full normal). Dry tarmac writes none by
 * default (`?sheen=<share>` tries it): even through the trace's blurred copy the walls and gantries read as a mirror
 * image in plain dry asphalt, which real asphalt never shows; its faint grazing sheen is the lighting's own (the probe's
 * and the sky's light at its roughness), as on High. Off, they write nothing.
 */

/** The scene pass's output the reflecting surfaces write */
export const WET_MRT = "lcWet";

type F = THREE.Node<"float">;
type V3 = THREE.Node<"vec3">;

/** Ultra's dry reflections (1 drawing, 0 off; post.ts sets it): every writer reads it, so switching builds nothing */
export const SHEEN_ON = { value: 0 };

/**
 * The dry reflections: dry tarmac's sheen (`road`: its share of the asphalt's Fresnel, read at `roadRoughness`; 0, none),
 * the clearcoat's and smooth metal's mirror (sharp under `sharpBelow`, none from `roughFrom`)
 */
export const SHEEN = { road: 0, roadRoughness: 0.45, sharpBelow: 0.22, roughFrom: 0.5 } as const;

/** `?sheen=<road>` overrides SHEEN.road for tuning (read once: the shaders keep it as a constant) */
const sheenRoad = (() => {
  const v = typeof window !== "undefined" ? Number(new URLSearchParams(window.location.search).get("sheen") ?? NaN) : NaN;
  return Number.isFinite(v) ? v : SHEEN.road;
})();

/** A unit vector in two channels (octahedral) */
const octEncode = (n: V3) => {
  const p = n.xz.div(abs(n.x).add(abs(n.y)).add(abs(n.z)));
  const folded = vec2(float(1).sub(abs(p.y)).mul(select(p.x.greaterThanEqual(0), 1, -1)), float(1).sub(abs(p.x)).mul(select(p.y.greaterThanEqual(0), 1, -1)));
  return select(n.y.greaterThanEqual(0), p, folded);
};

const sheenOn = () => reference("value", "float", SHEEN_ON) as unknown as F;
const fresnelOf = (n: V3, f0: number) => {
  const v = normalize(cameraPosition.sub(positionWorld));
  const nv = clamp(dot(n, v), 0.0, 1.0);
  return pow(float(1.0).sub(nv), 5.0).mul(1 - f0).add(f0);
};

/** The scene pass draws the reflections' output now (the trace's chain; never the probe's, mirrors' or side screens') */
const tracing = (builder: THREE.NodeBuilder) =>
  Boolean((builder.renderer as unknown as { getMRT(): { has(name: string): boolean } | null }).getMRT()?.has(WET_MRT));

/**
 * A dry car surface's MRT for the dry reflections (SHEEN): the clearcoat's mirror over `coat` of the surface at
 * `coatRoughness`, or a smooth metal's at its own roughness; null where the pass draws no such output
 */
export function sheenMrtFor(builder: THREE.NodeBuilder, coat: F, coatRoughness: F, metal: F, metalRoughness: F): THREE.MRTNode | null {
  if (!tracing(builder)) return null;
  // From the view-space normal and view direction the lighting already has: a world position or normal of its own
  // would be two more vertex outputs, and the tyres' shader (deformation, motion, wear) is at WebGPU's limit of 16
  const nv = clamp(dot(normalView, positionViewDirection), 0.0, 1.0);
  const fresnel = (f0: number) => pow(float(1.0).sub(nv), 5.0).mul(1 - f0).add(f0);
  const normal = normalize(cameraWorldMatrix.mul(vec4(normalView, 0.0)).xyz) as unknown as V3;
  // The roughness through a variable (a concrete f32): a material without a coat folds the call to literals only,
  // smoothstep(0.22, 0.5, 1.0), which Firefox's WGSL compiler rejects outside a constant expression (abstract types)
  const sharp = (r: F) => float(1.0).sub(smoothstep(SHEEN.sharpBelow, SHEEN.roughFrom, float(r).toVar()));
  const coatW = coat.mul(fresnel(0.04)).mul(sharp(coatRoughness));
  const metalW = metal.mul(fresnel(0.6)).mul(sharp(metalRoughness));
  const weight = max(coatW, metalW).mul(sheenOn());
  const r = select(coatW.greaterThan(metalW), coatRoughness, metalRoughness);
  return mrt({ [WET_MRT]: vec4(octEncode(normal), max(weight, 0.0), r) }) as unknown as THREE.MRTNode;
}

/**
 * The material's MRT for the wet reflections while the pass being built draws them, else null. A material with an
 * `mrtNode` drawn into a target with no such output would draw that MRT alone (NodeMaterial.setup), so the probe's,
 * the mirrors' and the side screens' builds get none. Their builds are separate: three keys a build on the target's
 * MRT layout.
 */
export function wetMrtFor(builder: THREE.NodeBuilder, mirror: F, roughness: F, dryRoad?: F): THREE.MRTNode | null {
  if (!tracing(builder)) return null;
  const n = normalWorld as unknown as V3;
  // Water's Fresnel (F0 0.02): little straight down, most of the light at a grazing view
  // A rough wet surface reflects too blurred to trace: the probe's or the sky's light stays there
  const wet = mirror.mul(fresnelOf(n, 0.02)).mul(float(1.0).sub(smoothstep(0.18, 0.45, float(roughness).toVar())));
  if (!dryRoad || !(sheenRoad > 0)) return mrt({ [WET_MRT]: vec4(octEncode(n), max(wet, 0.0), roughness) }) as unknown as THREE.MRTNode;
  // Dry tarmac's sheen (SHEEN), where the water's mirror is weaker: asphalt's Fresnel, through the blurred reflection
  const dry = dryRoad.mul(fresnelOf(n, 0.04)).mul(sheenRoad).mul(sheenOn());
  const weight = max(wet, dry);
  const r = mix(roughness, float(SHEEN.roadRoughness), select(dry.greaterThan(wet), float(1), float(0)));
  return mrt({ [WET_MRT]: vec4(octEncode(n), max(weight, 0.0), r) }) as unknown as THREE.MRTNode;
}

/** Decodes octEncode's two channels back to the unit vector (world space) */
export const octDecode = (p: THREE.Node<"vec2">): V3 => {
  const n = vec3(p.x, float(1).sub(abs(p.x)).sub(abs(p.y)), p.y).toVar();
  const t = max(n.y.negate(), 0.0);
  n.x.addAssign(select(n.x.greaterThanEqual(0), t.negate(), t));
  n.z.addAssign(select(n.z.greaterThanEqual(0), t.negate(), t));
  return normalize(n) as unknown as V3;
};

/*
 * The dry reflections on the cars (and anything else with a clearcoat or a smooth metal finish): installed over the
 * physical material's `setupVariants`, after its clearcoat and roughness are known, where the material writes no
 * reflections' output of its own
 */
type SetupVariants = (this: THREE.NodeMaterial & { mrtNode: THREE.MRTNode | null; useClearcoat?: boolean }, builder: THREE.NodeBuilder) => unknown;
const physical = THREE.MeshPhysicalNodeMaterial.prototype as unknown as { setupVariants: SetupVariants };
const ownPhysical = physical.setupVariants;
/** The materials whose `mrtNode` this patch set: set again (or cleared) on every build, as the pass it is for changes */
const ours = new WeakSet<object>();
physical.setupVariants = function (builder) {
  const result = ownPhysical.call(this, builder);
  // A material's own reflections' output (or another patch's) is left alone; ours is rebuilt for each pass, so a node
  // material that outlives its build (one made as a node material) never carries the main pass's MRT into a mirror's
  if (this.mrtNode !== null && !ours.has(this)) return result;
  const m = this as unknown as { metalness: number; transparent: boolean };
  let next: THREE.MRTNode | null = null;
  if (!m.transparent && (this.useClearcoat || m.metalness > 0.5)) {
    const coat = (this.useClearcoat ? clearcoat : float(0)) as unknown as F;
    const coatR = (this.useClearcoat ? max(clearcoatRoughness, 0.02) : float(1)) as unknown as F;
    next = sheenMrtFor(builder, coat, coatR, metalness as unknown as F, max(roughness, 0.02) as unknown as F);
  }
  this.mrtNode = next;
  if (next) ours.add(this);
  else ours.delete(this);
  return result;
};
