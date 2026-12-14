import { BufferAttribute } from "three";
import type * as THREE from "three";

/**
 * Porting a patch: `node scripts/webgpu/glsl-to-tsl.mjs <snippet.glsl>` runs three's GLSL-to-TSL transpiler on a GLSL
 * snippet (its declarations and the code it splices in) and prints a TSL draft to start the node patch from.
 *
 * The WebGPU side of the GLSL shader patches. A WebGL material is patched with `onBeforeCompile` (GLSL); the same
 * material on WebGPURenderer is converted to a node material by three at every build (`NodeLibrary.fromMaterial`
 * copies each enumerable property, own ones included), so a patch that sets node properties (`colorNode`,
 * `positionNode`, `aoNode`, ...) or own-property hooks over the node material's setup methods (`setupDiffuseColor`,
 * `setupLightingModel`, ...; src/lib/render/webgpu/material-hooks.ts) on the material reaches the WebGPU version,
 * while WebGL ignores them.
 *
 * The TSL code itself lives in `src/lib/render/webgpu/` and is imported only when a WebGPU renderer is prepared
 * (webgpu-renderer.ts), so WebGL players never download it: there nothing is registered and `applyNodePatch` does
 * nothing. Patch sites call `applyNodePatch(name, material, ...)` next to their `onBeforeCompile`, after they set
 * their `customProgramCacheKey`.
 *
 * Shared state (quality, wetness, time, colours) stays in the GLSL module as plain `{ value }` objects; the TSL side
 * reads the same objects (TSL `reference("value", type, object)`), so the two paths never hold separate copies of a
 * constant. Values of one material go in its `userData` and are read with `materialReference("userData.<key>")`.
 *
 * Program cache: WebGPU keys a material's compiled nodes on the classic material's `customProgramCacheKey()` and its
 * property values, where a node property only counts as "set". Materials whose keys match share one build, nodes and
 * all, so a patch must not bake one material's textures or values into its nodes, and must return a variant string
 * when its node graph differs between materials (a kind, an optional part): `applyNodePatch` appends the patch's name
 * and variant to the material's key.
 */
export type NodePatch = (material: THREE.Material, ...args: unknown[]) => string | void;

const patches = new Map<string, NodePatch>();
/** The patches applied to each material, in order, for `carryNodePatches` */
const applied = new WeakMap<THREE.Material, { name: string; args: unknown[] }[]>();

/** Run when the first patch registers (whenNodePatchesStart) */
const onStart: (() => void)[] = [];

export function registerNodePatch(name: string, patch: NodePatch): void {
  const first = patches.size === 0;
  patches.set(name, patch);
  if (first) for (const run of onStart.splice(0)) run();
}

/**
 * Runs `run` when the first WebGPU patch registers (at once never: if one already is, nothing to do). A cache that
 * outlives a session (a car model's template, its materials shared by every car made from it) and was filled on a
 * WebGL session holds materials no patch reached: a switch to Ultra rebuilds the session in place, and the new one
 * would draw them unpatched (the LC26 carbon's sheen with no tangent frame filled the scene with blown-out white for
 * seconds). The cache drops what it made before, and the session builds it again with the patches.
 */
export function whenNodePatchesStart(run: () => void): void {
  if (patches.size === 0) onStart.push(run);
}

/** Applies the named WebGPU patch to `material` if one is registered (only after a WebGPU renderer was prepared) */
export function applyNodePatch(name: string, material: THREE.Material, ...args: unknown[]): void {
  const patch = patches.get(name);
  if (!patch) return;
  const variant = patch(material, ...args);
  let list = applied.get(material);
  if (!list) applied.set(material, (list = []));
  list.push({ name, args });
  const key = typeof variant === "string" && variant ? `${name}:${variant}` : name;
  const prevKey = material.customProgramCacheKey.bind(material);
  material.customProgramCacheKey = () => `${prevKey()}|np:${key}`;
  material.needsUpdate = true;
}

/**
 * Applies the WebGPU patches `from` carries to `to`, a copy made with `clone()` (which keeps no own properties). The
 * copy's `customProgramCacheKey` is left to the caller, as a clone site already carries the original's key across.
 */
export function carryNodePatches(from: THREE.Material, to: THREE.Material): void {
  const list = applied.get(from);
  if (!list) return;
  for (const { name, args } of list) patches.get(name)?.(to, ...args);
  applied.set(to, [...list]);
  to.needsUpdate = true;
}

/**
 * On a WebGPU session, gives `geometry` a float copy of a one-component 8- or 16-bit vertex attribute a node patch
 * reads: three's WebGPU backend has no vertex format for it (the pipeline fails to build). WebGL keeps the compact one.
 * `copies` maps an attribute to its copy, so geometries sharing one (a model's LOD levels) share the copy too.
 */
export function widenAttributeForNodes(
  geometry: THREE.BufferGeometry,
  name: string,
  copies: Map<object, THREE.BufferAttribute> = new Map()
): void {
  if (!nodePatchesActive()) return;
  const attr = geometry.getAttribute(name);
  if (!attr || attr.itemSize !== 1 || copies.has(attr) === false && attr.array instanceof Float32Array) return;
  let copy = copies.get(attr);
  if (!copy) {
    const out = new Float32Array(attr.count);
    // getX gives the normalised value of a normalised attribute, interleaved or not
    for (let i = 0; i < attr.count; i++) out[i] = attr.getX(i);
    copy = new BufferAttribute(out, 1);
    copies.set(attr, copy);
  }
  geometry.setAttribute(name, copy);
}

/** True once any WebGPU patch is registered: a WebGPU session is running in this page */
export function nodePatchesActive(): boolean {
  return patches.size > 0;
}
