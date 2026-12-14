import type * as THREE from "three";

/**
 * Which of a car's materials are one car's own copies of a shared one, and what the copy changes, so the AI field's
 * instanced pool (`opponent-instanced-pool.ts`) can draw every car's copy as one shared material with the change as a
 * per-instance value:
 * - `emissive`: the copy's emissive colour x intensity (a disc glowing by its temperature, a lamp lens lit)
 * - `color`: the copy's base colour (a livery's rim tint)
 * - `tyre`: a tyre deforming under its own corner's loads (`tyre-deformation.ts`); the pool draws it undeformed
 * - `paint`: a painted zone with its car's livery (`f1-livery-painter.ts`); the pool paints from the livery sheet
 * A copy nobody marked is drawn by the pool as its own material, one draw per car, as before.
 */
export type CarPoolVary = "emissive" | "color" | "tyre" | "paint";

export interface CarPoolSource {
  source: THREE.Material;
  vary: CarPoolVary;
}

const sources = new WeakMap<THREE.Material, CarPoolSource>();
let copiesMade = 0;

/** Marks `copy` as one car's copy of `source` that differs from it only in `vary` */
export function markPerCarCopy(copy: THREE.Material, source: THREE.Material, vary: CarPoolVary): void {
  sources.set(copy, { source, vary });
  copiesMade++;
}

/** How many per-car copies have been made so far: a change means a car has materials its patches have not reached */
export function perCarCopiesMade(): number {
  return copiesMade;
}

export function perCarCopyOf(mat: THREE.Material): CarPoolSource | undefined {
  return sources.get(mat);
}
