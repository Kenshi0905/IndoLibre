import type * as THREE from "three/webgpu";
import { abs, alphaT, anisotropy, anisotropyB, anisotropyT, cross, materialAnisotropy, normalView, normalize, positionLocal, positionPrevious, roughness, select, vec3 } from "three/tsl";

/*
 * Hooks over a node material's setup steps, set on the classic material as own properties. three converts a classic
 * material to a fresh node material at every build and copies each property across (NodeLibrary.fromMaterial), so a
 * function set here becomes the node material's own method and runs, with `this` the node material, in place of its
 * class's. The hook calls the class's method itself, with the patches' steps before and after it in the order the
 * patches were applied: the same order the GLSL patches chain in on WebGL.
 *
 * The steps (NodeMaterial.setup): `setupDiffuseColor` (diffuseColor, opacity, alpha test), `setupVariants` (metalness,
 * roughness, then `setupSpecular`), `setupNormal` (the view-space normal, built when first read) and
 * `setupLightingModel` (the lighting model, whose methods a patch can wrap), and `setupPosition` (the vertex stage's
 * position, after the material's `positionNode`; a hook there may set `normalLocal`). A step's `before` runs first (to set a
 * node property such as `roughnessNode`, wrapping what is there); its `after` gets the step's result and may return a
 * new one.
 */

type Self = THREE.NodeMaterial & Record<string, unknown>;
type Step = "setupDiffuseColor" | "setupVariants" | "setupSpecular" | "setupNormal" | "setupLightingModel" | "setupPosition";

interface Hook {
  before?: (self: Self, builder: THREE.NodeBuilder) => void;
  after?: (self: Self, result: unknown, builder: THREE.NodeBuilder) => unknown;
}

const installed = new WeakMap<object, Map<Step, Hook[]>>();

export function hookStep(material: THREE.Material, step: Step, hook: Hook): void {
  let steps = installed.get(material);
  if (!steps) installed.set(material, (steps = new Map()));
  let hooks = steps.get(step);
  if (!hooks) {
    const list: Hook[] = (hooks = []);
    steps.set(step, list);
    (material as unknown as Record<string, unknown>)[step] = function (this: Self, builder: THREE.NodeBuilder) {
      for (const h of list) h.before?.(this, builder);
      const own = Object.getPrototypeOf(this)[step] as (this: Self, builder: THREE.NodeBuilder) => unknown;
      const frameless = step === "setupVariants" && anisotropicWithoutFrame(this, builder);
      // The backing field, not the setter: the setter bumps the material's version when the lobe turns on or off
      const aniso = this._anisotropy;
      if (frameless) this._anisotropy = 0;
      let result = own.call(this, builder);
      if (frameless) {
        this._anisotropy = aniso;
        normalFrameAnisotropy();
      }
      for (const h of list) if (h.after) result = h.after(this, result, builder) ?? result;
      return result;
    };
  }
  hooks.push(hook);
}

/*
 * three's own anisotropy setup takes its tangent frame from the UVs' screen derivatives when the geometry has no
 * tangents, and a car part with neither (most of LC26's body) logs 'Vertex attribute "uv" not found' and gets a zero
 * frame. Such a build skips three's setup (anisotropy held at 0 through the class's step, so the lighting model, built
 * later, still has the lobe) and gets the same values with a frame from the normal; the patches' `after` hooks then
 * set their own directions over it as before.
 */
function anisotropicWithoutFrame(self: Self, builder: THREE.NodeBuilder): boolean {
  if (!((self.anisotropy as number) > 0) || self.anisotropyNode) return false;
  const g = (builder as unknown as { geometry?: THREE.BufferGeometry }).geometry;
  return Boolean(g && !g.hasAttribute("uv") && !g.hasAttribute("tangent"));
}

function normalFrameAnisotropy(): void {
  const n = normalView;
  const t = normalize(cross(n, select(abs(n.y).lessThan(0.9), vec3(0.0, 1.0, 0.0), vec3(1.0, 0.0, 0.0)))).toVar();
  anisotropy.assign(materialAnisotropy.length().saturate());
  alphaT.assign(anisotropy.pow2().mix(roughness.pow2(), 1.0));
  anisotropyT.assign(t);
  anisotropyB.assign(cross(n, t));
}

/**
 * Drops every hook on `material`: for a patch whose GLSL site replaces `onBeforeCompile` (rather than chaining onto
 * it), which on WebGL drops the earlier patches too
 */
export function clearSteps(material: THREE.Material): void {
  const steps = installed.get(material);
  if (!steps) return;
  for (const step of steps.keys()) delete (material as unknown as Record<string, unknown>)[step];
  installed.delete(material);
}

/**
 * The motion vectors (Ultra's TRAA/TAAU, its motion blur) of a material whose `positionNode` places the vertex itself
 * (the crowd's figures, the edge grass, the drifting objects). three's VelocityNode takes last frame's position from
 * the raw geometry (`positionPrevious` is `positionGeometry`), so such a vertex moved, by its reckoning, from the
 * mesh's origin to where it is drawn, every frame: the resolve then reprojected each figure from somewhere else on
 * screen, threw that history away and drew it from one upscaled frame (the grandstands' crowd smeared into streaks).
 * Here last frame's position is this frame's placed one (as three's own Line2NodeMaterial does), so the vector holds
 * the camera's and the object's movement; the pose's own small movement between two frames is left out.
 */
export function previousFromPlaced(material: THREE.Material): void {
  hookStep(material, "setupPosition", {
    after: (_self, _result, builder) => {
      if ((builder as unknown as { needsPreviousData(): boolean }).needsPreviousData()) positionPrevious.assign(positionLocal);
    },
  });
}

/** Values one patch works out in one step and reads in a later one, per build (the node material is new each build) */
export function perBuild<T>(): { set(self: object, value: T): void; get(self: object): T | undefined } {
  const map = new WeakMap<object, T>();
  return { set: (self, value) => void map.set(self, value), get: (self) => map.get(self) };
}

/** The lighting model's methods a patch wraps (PhysicalLightingModel) */
export interface LightingModelLike {
  direct(input: { lightDirection: THREE.Node; lightColor: THREE.Node; lightNode: { light?: unknown }; reflectedLight: ReflectedLight }, builder: THREE.NodeBuilder): void;
  indirect(builder: THREE.NodeBuilder): void;
  indirectDiffuse(builder: THREE.NodeBuilder): void;
}

export interface ReflectedLight {
  directDiffuse: THREE.Node;
  directSpecular: THREE.Node;
  indirectDiffuse: THREE.Node;
  indirectSpecular: THREE.Node;
}

/** Wraps a lighting model method on this build's model (the model is made per build too) */
export function wrapModel<K extends keyof LightingModelLike>(
  model: LightingModelLike,
  method: K,
  wrap: (base: LightingModelLike[K], ...args: Parameters<LightingModelLike[K]>) => void
): void {
  const base = model[method].bind(model) as LightingModelLike[K];
  (model as unknown as Record<string, unknown>)[method] = (...args: Parameters<LightingModelLike[K]>) => wrap(base, ...args);
}

/** True when the light a `direct` call is for is the sun (SunLight, the scene's key light) */
export const isSunLight = (lightNode: { light?: unknown }): boolean => Boolean((lightNode.light as { isSunLight?: boolean } | undefined)?.isSunLight);
