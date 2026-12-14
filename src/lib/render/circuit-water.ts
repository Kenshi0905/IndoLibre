import type * as THREE from "three";
import { nodePatchesActive } from "./node-patches";
import { applyCircuitWaterNodes } from "./scenery-detail";

/**
 * Ultra's moving water (RenderPlan `water`): the circuits' harbour, ponds and pools, modelled as flat textured meshes,
 * drawn as the lake is (scenery-detail.ts WATER: wind waves, rain rings, sun glitter; and with Ultra's wet reflections,
 * the harbour mirrors the boats and the buildings round it). Only on WebGPU: the mesh keeps its own material, and a
 * patched copy is swapped in while the extra is on. WebGL and the presets below Ultra draw the model's water as before.
 *
 * Named one by one (a name test would take seats and water towers): the meshes found in the circuits' models.
 */
const LAKE = "Lake_Water";
const CIRCUIT_WATER_MATERIALS: ReadonlySet<string> = new Set([
  // Monaco's harbour
  "water2",
  // Sachsenring's pond
  "Pond",
  // VIR's lakes
  "WATER",
  // Qiddiya's pool
  "qdy00076_water_pool2",
  // Rwanda's lake: drawn as water on every preset already (scenery-detail.ts); counted, not swapped
  LAKE,
]);

/** Whether a circuit material is one of the water surfaces above (its name's trailing padding ignored) */
export function isCircuitWater(name: string | undefined): boolean {
  return CIRCUIT_WATER_MATERIALS.has((name ?? "").replace(/_+$/, ""));
}

interface WaterMesh {
  mesh: THREE.Mesh;
  own: THREE.Material;
  water: THREE.Material;
}

/** The water meshes of the circuit being built (one circuit at a time, as the session builds one; resetCircuitWater) */
let meshes: WaterMesh[] = [];
let lakes = 0;
let on = false;

/** Forgets the last circuit's water (a new circuit's build, a session's end) */
export function resetCircuitWater(): void {
  for (const m of meshes) {
    if (m.mesh.material === m.water) m.mesh.material = m.own;
    m.water.dispose();
  }
  meshes = [];
  lakes = 0;
}

/**
 * Registers a water mesh of the circuit being built (scene-builder) and gives it the moving water's copy while the extra is on. Does
 * nothing on WebGL (no node patches) or for a mesh with several materials.
 */
export function registerCircuitWater(mesh: THREE.Mesh): void {
  if (!nodePatchesActive() || Array.isArray(mesh.material)) return;
  const own = mesh.material;
  if (own.name === LAKE) {
    lakes++;
    return;
  }
  const water = own.clone();
  water.name = own.name;
  applyCircuitWaterNodes(water);
  meshes.push({ mesh, own, water });
  if (on) mesh.material = water;
}

/** Ultra's moving water on or off (RenderPlan `water`); the meshes swap materials */
export function setCircuitWater(enabled: boolean): void {
  on = enabled;
  for (const m of meshes) m.mesh.material = enabled ? m.water : m.own;
}

/** How many water surfaces the circuit has (the lakes included): something that mirrors the world, wet or dry */
export function circuitWaterCount(): number {
  return meshes.length + lakes;
}
