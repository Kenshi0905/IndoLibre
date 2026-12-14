import * as THREE from "three";
import { patchShader, type ShaderPatch } from "./shader-patch";
import { markDraw, newDrawMark, sameMaterialBound } from "./draw-mark";
import { leverOptIn } from "./shader-levers";
import { chainShaderPatch } from "./venue-night-lighting";
import { applyNodePatch } from "./node-patches";
import { CAR_FLOOD_GLSL, CAR_FLOOD_PARS_GLSL, carFloodUniforms } from "./flood-lights";

/*
 * Street lamps on the cars. On a moonlit circuit with lamps (venue-night-lighting.ts, "lamps" mode) the lamps' pools
 * reach only the circuit's own materials, so a car under a lamp stayed a dark shape on a lit road. Each car now takes
 * the pools' light at its own position, as light that is simply there, like the road under it.
 *
 * Car materials are shared: the same template paints every car of a model, the ghost, and the menus' previews. So the
 * light is not a material setting: each car mesh sets it just before its own draw and puts it back to black just after
 * (onBeforeRender / onAfterRender). three.js uploads a built-in material's uniforms only when the material or the
 * program changes between draws, and two cars of one model are drawn back to back with the same material, so each
 * change also clears the renderer's note of the program in use (`forceUniformUpload`): the next draw then sets its
 * program again and uploads all its uniforms, this one included. Anything else drawn with the material, a preview
 * included, sees black and looks as it always did.
 *
 * Costs: one shader compile per car material when the car is prepared; per car mesh draw, a function call, and only
 * while the car stands in lamp light, a full uniform upload for the draw and the one after it (three.js sends only the
 * values that changed).
 *
 * WebGL's floodlights (flood-lights.ts) light the cars here too: the nearest few lamps as real lights, in world space,
 * one shared uniform set for every car material (no per-draw juggling: every car stands under the same lamps).
 */

/*
 * The AI field's instanced pool (opponent-instanced-pool.ts) draws many cars in one draw: there each instance brings its
 * car's light (aLcLamp). The vertex stage picks the uniform or the instance's value for the fragment stage.
 */
const VERTEX_PATCHES: readonly ShaderPatch[] = [
  [
    "#include <common>",
    "#include <common>\nuniform vec3 uLcLampLight;\nvarying vec3 vLcLampLight;\n#ifdef USE_INSTANCING\nattribute vec3 aLcLamp;\n#endif",
  ],
  [
    "#include <begin_vertex>",
    "#include <begin_vertex>\n#ifdef USE_INSTANCING\n\tvLcLampLight = aLcLamp;\n#else\n\tvLcLampLight = uLcLampLight;\n#endif",
  ],
];

const PATCHES: readonly ShaderPatch[] = [
  ["#include <common>", "#include <common>\nvarying vec3 vLcLampLight;" + CAR_FLOOD_PARS_GLSL],
  [
    "#include <lights_fragment_end>",
    /* glsl */ `
	#if defined( RE_IndirectDiffuse )
		irradiance += vLcLampLight;
	#endif
${CAR_FLOOD_GLSL}
#include <lights_fragment_end>`,
  ],
];

/** Each patched material's uniform (black outside a lit car's draw) */
const uniforms = new WeakMap<THREE.Material, { value: THREE.Color }>();

/**
 * The owner's option `?lever-floodplayer=on`: the floodlights light the player's car alone. The other cars' draws see
 * a lamp count of 0 (the AI field's pool through its own count; a car drawn with its own meshes, whose materials the
 * player's car of the same model shares, per draw). `on` may change at any time (`?profile`: window.__lcKnob)
 */
export const floodPlayerOnly: { on: boolean; root: THREE.Object3D | null } = { on: leverOptIn("floodplayer"), root: null };
/** Whether the switch is wired into the draws at all: with the option, or for timing it (`?profile`) */
const floodSwitchable = floodPlayerOnly.on || (typeof window !== "undefined" && new URLSearchParams(window.location.search).has("profile"));
/** The pool's lamp count: none while the floodlights are the player's alone */
const poolFloodCount = {
  get value(): number {
    return floodPlayerOnly.on ? 0 : carFloodUniforms.uLcFloodCount.value;
  },
};

function uniformFor(mat: THREE.Material, pool = false): { value: THREE.Color } | null {
  const existing = uniforms.get(mat);
  if (existing) return existing;
  if (!(mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) return null;
  const u = { value: new THREE.Color(0, 0, 0) };
  uniforms.set(mat, u);
  chainShaderPatch(mat, "car-lamp-v2", (shader) => {
    shader.uniforms.uLcLampLight = u;
    Object.assign(shader.uniforms, carFloodUniforms);
    if (pool && floodSwitchable) shader.uniforms.uLcFloodCount = poolFloodCount;
    // A copy made with its source's hooks (cloneWithHooks) runs the source's patch first: this one only binds its own
    // light, as declaring it twice would not compile
    if (shader.vertexShader.includes("vLcLampLight")) return;
    shader.vertexShader = patchShader(shader.vertexShader, VERTEX_PATCHES, "car lamp light");
    shader.fragmentShader = patchShader(shader.fragmentShader, PATCHES, "car lamp light");
  });
  // WebGPU: the light is read per draw from the drawn mesh's car (meshLight), no uniform juggling around draws
  applyNodePatch("car-lamp-light", mat, meshLight);
  return u;
}

interface CarState {
  /** The car's rig */
  root: THREE.Object3D;
  /** The light at the car now (linear irradiance) */
  light: THREE.Color;
  lit: boolean;
  hooked: WeakSet<THREE.Object3D>;
  nextScanMs: number;
}

/** How often a car is walked for meshes its model added since (a late model load, a level of detail) */
const RESCAN_MS = 1000;
/** Below this the light is left out (black): no upload per draw for a car in the dark */
const MIN_LIGHT = 0.004;

const cars = new WeakMap<THREE.Object3D, CarState>();
let lampsUsed = false;
/** Each hooked mesh's car (for WebGPU's per-draw light) */
const meshCars = new WeakMap<THREE.Object3D, CarState>();

/** The light on a mesh's car now, or null outside lamp light (or for a mesh of no lit car: a menu's preview) */
function meshLight(mesh: THREE.Object3D): THREE.Color | null {
  const state = meshCars.get(mesh);
  return state?.lit ? state.light : null;
}

/**
 * The next draw uploads every uniform of its program, as after a program change. (Switching to the material's own
 * program here instead would make three.js skip the upload of the camera and the lights for the draw.)
 */
function forceUniformUpload(renderer: THREE.WebGLRenderer): void {
  // WebGPURenderer has no WebGL state (and no GLSL uniforms to upload): nothing to do there
  renderer.state?.useProgram(null as unknown as WebGLProgram);
}

/** The last hooked draw (draw-mark.ts) */
const lastDraw = newDrawMark();

function hook(mesh: THREE.Mesh, state: CarState): void {
  meshCars.set(mesh, state);
  hookLamps(mesh, state);
  if (!floodSwitchable) return;
  // The floodlights left out of another car's draw (floodPlayerOnly), put back after it
  const before = mesh.onBeforeRender;
  const after = mesh.onAfterRender;
  let held = -1;
  mesh.onBeforeRender = function (renderer, scene, camera, geometry, material, group) {
    before.call(this, renderer, scene, camera, geometry, material, group);
    const count = carFloodUniforms.uLcFloodCount;
    if (!floodPlayerOnly.on || state.root === floodPlayerOnly.root || count.value === 0 || !uniforms.has(material)) return;
    held = count.value;
    count.value = 0;
    forceUniformUpload(renderer);
  };
  mesh.onAfterRender = function (renderer, scene, camera, geometry, material, group) {
    after.call(this, renderer, scene, camera, geometry, material, group);
    if (held < 0) return;
    carFloodUniforms.uLcFloodCount.value = held;
    held = -1;
    forceUniformUpload(renderer);
  };
}

function hookLamps(mesh: THREE.Mesh, state: CarState): void {
  const before = mesh.onBeforeRender;
  const after = mesh.onAfterRender;
  if (leverOptIn("uniforms")) {
    // The car's light set before its draws, forced in only after a draw of the same material with another light (another
    // car's, or none): three uploads it at a change of material anyway (draw-mark.ts). WebGPU reads meshLight per draw
    mesh.onBeforeRender = function (renderer, scene, camera, geometry, material, group) {
      before.call(this, renderer, scene, camera, geometry, material, group);
      const u = uniforms.get(material);
      if (!u) return;
      const want = state.lit ? state.light : BLACK;
      if (u.value.equals(want)) return;
      u.value.copy(want);
      if ((renderer as THREE.WebGLRenderer).state && sameMaterialBound(lastDraw, renderer, material)) forceUniformUpload(renderer);
    };
    mesh.onAfterRender = function (renderer, scene, camera, geometry, material, group) {
      after.call(this, renderer, scene, camera, geometry, material, group);
      markDraw(lastDraw, renderer, material);
    };
    return;
  }
  mesh.onBeforeRender = function (renderer, scene, camera, geometry, material, group) {
    before.call(this, renderer, scene, camera, geometry, material, group);
    if (!state.lit) return;
    const u = uniforms.get(material);
    if (!u) return;
    u.value.copy(state.light);
    forceUniformUpload(renderer);
  };
  mesh.onAfterRender = function (renderer, scene, camera, geometry, material, group) {
    after.call(this, renderer, scene, camera, geometry, material, group);
    const u = uniforms.get(material);
    if (!u || (u.value.r === 0 && u.value.g === 0 && u.value.b === 0)) return;
    u.value.setRGB(0, 0, 0);
    forceUniformUpload(renderer);
  };
}

/**
 * Lights one car (its rig's root) with `light`, the lamps' light at its position, until the next call. Call each frame
 * for every car on a circuit with lamps at night; a car not called keeps its last light, so pass black when it leaves.
 * The first call walks the car and patches its materials (a shader compile each): make it early, while loading
 * (`prepareCarForLamps`), not when the car first drives under a lamp.
 */
export function lightCarByLamps(root: THREE.Object3D, light: THREE.Color, nowMs: number): void {
  lampsUsed = true;
  let state = cars.get(root);
  if (!state) {
    state = { root, light: new THREE.Color(0, 0, 0), lit: false, hooked: new WeakSet(), nextScanMs: 0 };
    cars.set(root, state);
  }
  const lit = Math.max(light.r, light.g, light.b) >= MIN_LIGHT;
  state.lit = lit;
  if (lit) state.light.copy(light);
  if (nowMs < state.nextScanMs) return;
  state.nextScanMs = nowMs + RESCAN_MS;
  const s = state;
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    // a livery or a late model load brings new materials: patch those too (already patched ones are kept)
    let any = false;
    for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) if (uniformFor(mat)) any = true;
    if (any && !s.hooked.has(mesh)) {
      s.hooked.add(mesh);
      hook(mesh, s);
    }
  });
}

const BLACK = new THREE.Color(0, 0, 0);

/** The lamps' light on a car now (the instanced pool's), or null outside it or on a circuit without lamps */
export function carLampLightOf(root: THREE.Object3D): THREE.Color | null {
  const state = cars.get(root);
  return state?.lit ? state.light : null;
}

/** True once any car was lit by (or prepared for) the circuit lamps this page */
export function carLampsInUse(): boolean {
  return lampsUsed;
}

/** Patches one material for lamp light (the instanced pool's shared materials, which are on no car's mesh) */
export function prepareLampMaterial(mat: THREE.Material): void {
  uniformFor(mat, true);
}

/** Patches a car's materials for lamp light now (in the dark), so the shader compiles happen while loading */
export function prepareCarForLamps(root: THREE.Object3D): void {
  lightCarByLamps(root, BLACK, Number.MAX_VALUE);
  const state = cars.get(root);
  // the next frame's call walks it again (a model that was still loading)
  if (state) state.nextScanMs = 0;
}
