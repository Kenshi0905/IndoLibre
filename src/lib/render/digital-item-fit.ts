/**
 * A bound on the texts of an Assetto Corsa car's wheel (`ac-digital-items.ts`): a text's digits are never drawn past
 * the surface they stand on. An item whose SIZE, parent node or font makes its digits run off its screen's edge, over
 * a step in the wheel's face or into the air past the wheel (#480: the Vanwall's gear, three times the height of its
 * screen) is drawn at the height of the surface under its digits' middle, centred on it.
 *
 * The surface is measured where the porter measures an item's `depth`: rays from the item's plane along its node's +Z
 * (away from the driver) onto the wheel's meshes, up and down the digits' height at the text's middle. It counts as one
 * surface for as long as it stays within a couple of millimetres of the depth under the digits' middle (a little more
 * further out, for a screen tilted to its node). A text with no surface under its middle is left as it is, and so is
 * one whose digits lie on their surface from top to bottom, which is every text that fits its window.
 *
 * It is a bound, not the item's right size: digits too large for their own window that still lie on one flat surface
 * (a wheel's face level with its screen) are not touched. That takes the item's own numbers.
 */
import * as THREE from "three";
import type { AcDigitalItem } from "./ac-digital-items";

/** Where a surface may lie, from the item's plane: this far in front of it and this far behind (m), as the porter looks */
const REACH_FRONT_M = 0.004;
const REACH_BEHIND_M = 0.015;
/** The same surface: within this of the depth under the digits' middle (m), plus this much per metre away from it */
const DEPTH_TOLERANCE_M = 0.002;
const DEPTH_SLOPE = 0.1;
/** Steps up and steps down the digits' half height, and the halvings that place the surface's edge between two steps */
const STEPS = 8;
const HALVINGS = 5;
/** Digits with at least this much of their height on the surface are left alone (a font's digit height is to a few %) */
export const FIT_TOLERANCE = 0.85;
/** A text is never drawn under this fraction of its size: under it the measurement, not the item, is what is off */
export const MIN_FIT_SCALE = 0.1;

/** A span along the item's node's Y (m) */
export interface Span {
  bottom: number;
  top: number;
}

/** The depth of the surface under a point `y` up the item's node, or null where there is none */
export type SurfaceCast = (y: number) => number | null;

/**
 * How much of the digits' span lies on one surface: the stretch round the span's middle over which `cast` finds a
 * surface at the middle's depth. Null with no surface under the middle.
 */
export function surfaceUnderGlyph(cast: SurfaceCast, glyph: Span): Span | null {
  const mid = (glyph.bottom + glyph.top) / 2;
  const depth = cast(mid);
  if (depth === null) return null;
  const same = (y: number) => {
    const d = cast(y);
    return d !== null && Math.abs(d - depth) <= DEPTH_TOLERANCE_M + DEPTH_SLOPE * Math.abs(y - mid);
  };
  const edge = (end: number) => {
    let good = mid;
    for (let i = 1; i <= STEPS; i++) {
      const y = mid + ((end - mid) * i) / STEPS;
      if (same(y)) {
        good = y;
        continue;
      }
      // The surface ends between the last step on it and this one
      let bad = y;
      for (let k = 0; k < HALVINGS; k++) {
        const half = (good + bad) / 2;
        if (same(half)) good = half;
        else bad = half;
      }
      return good;
    }
    return end;
  };
  return { bottom: edge(glyph.bottom), top: edge(glyph.top) };
}

/**
 * The rule: digits taller than the surface under them are scaled to its height and centred on it. Null when they need
 * nothing (no surface found, or they lie on it), else the scale and the height their middle goes to.
 */
export function fitGlyphToSurface(glyph: Span, surface: Span | null): { scale: number; centerY: number } | null {
  if (!surface) return null;
  const height = glyph.top - glyph.bottom;
  const on = surface.top - surface.bottom;
  if (!(height > 0) || on >= FIT_TOLERANCE * height) return null;
  return { scale: Math.max(MIN_FIT_SCALE, on / height), centerY: (surface.bottom + surface.top) / 2 };
}

/**
 * `item` as it is drawn: itself, or a smaller copy standing on the surface `cast` finds under its digits. `digitH` and
 * `lift` are its font's (`fontMetrics`): the digits' height and how far above the item's POSITION they stand, in text
 * heights.
 */
export function fitItemToSurface(item: AcDigitalItem, metrics: { digitH: number; lift: number }, cast: SurfaceCast): AcDigitalItem {
  const [px, py, pz] = item.position;
  const glyph: Span = { bottom: py + metrics.lift * item.size, top: py + (metrics.lift + metrics.digitH) * item.size };
  const fit = fitGlyphToSurface(glyph, surfaceUnderGlyph(cast, glyph));
  if (!fit) return item;
  const size = item.size * fit.scale;
  return { ...item, size, position: [px, fit.centerY - (metrics.lift + metrics.digitH / 2) * size, pz] };
}

/** The meshes a text can be drawn on: the host's own drawn, opaque ones (glass over a screen is looked through) */
export function surfaceMeshes(host: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  host.traverseVisible((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (materials.some((m) => m.transparent)) return;
    out.push(mesh);
  });
  return out;
}

/**
 * A {@link SurfaceCast} for an item: rays along its node's +Z at `x` across the node (the text's middle) and its
 * POSITION's depth `z`, onto `meshes`. `frame` is the item's node in `host` (as the item's `frame`); the host's world
 * matrices must be current. Depths are in the node's own units, whatever scale the node carries.
 */
export function surfaceCaster(host: THREE.Object3D, frame: THREE.Matrix4, meshes: readonly THREE.Mesh[], x: number, z: number): SurfaceCast {
  const world = new THREE.Matrix4().multiplyMatrices(host.matrixWorld, frame);
  const raycaster = new THREE.Raycaster();
  const from = new THREE.Vector3();
  const to = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const reach = REACH_FRONT_M + REACH_BEHIND_M;
  return (y) => {
    from.set(x, y, z - REACH_FRONT_M).applyMatrix4(world);
    to.set(x, y, z + REACH_BEHIND_M).applyMatrix4(world);
    const length = dir.subVectors(to, from).length();
    if (!(length > 0)) return null;
    raycaster.set(from, dir.divideScalar(length));
    raycaster.near = 0;
    raycaster.far = length;
    const hit = raycaster.intersectObjects(meshes as THREE.Mesh[], false)[0];
    return hit ? (hit.distance / length) * reach - REACH_FRONT_M : null;
  };
}
