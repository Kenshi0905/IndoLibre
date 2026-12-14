import type * as THREE from "three";

/**
 * The stand-ins an opponent rig keeps for the extras it draws through the AI field's shared pools (`car-fx-pool.ts`):
 * plain `Object3D`s at the places its own meshes would be, positioned, scaled and shown or hidden by the same code, so
 * car LOD, a hidden or retired rig and the lamps' state reach the pools unchanged. The pools read their world matrices
 * each frame and draw every car's in one call per kind.
 */
export interface CarFxFlares {
  /** Front and rear lamp flares, on the car's chassis */
  front: readonly THREE.Object3D[];
  rear: readonly THREE.Object3D[];
  /** Their colours and opacities this frame (a sprite material's, kept as the record of them) */
  frontMat: { color: THREE.Color; opacity: number };
  rearMat: { color: THREE.Color; opacity: number };
}

export interface CarFxSlots {
  /** The sun's shadow silhouette (`car-shadow-proxy.ts`), with its body kind */
  proxy: THREE.Object3D | null;
  /** The car-wide contact shadow (`contact-shadow.ts`), scaled to its footprint */
  contact: THREE.Object3D | null;
  /** The tyres' contact shadows (`tyre-contact-shadow.ts`), made on the wheels' first seating */
  tyres: THREE.Object3D[];
  /** The lamps' flares (`car-headlights.ts`) */
  flares: CarFxFlares | null;
}

const slotsByRoot = new WeakMap<THREE.Object3D, CarFxSlots>();

/** Has the rig at `root` draw its extras through the shared pools: call before they are added */
export function poolCarFx(root: THREE.Object3D): CarFxSlots {
  let slots = slotsByRoot.get(root);
  if (!slots) {
    slots = { proxy: null, contact: null, tyres: [], flares: null };
    slotsByRoot.set(root, slots);
  }
  return slots;
}

/** The slots of the pooled rig `obj` is part of (it or an ancestor is the rig's root); null for a rig drawing its own */
export function carFxSlotsOf(obj: THREE.Object3D | null): CarFxSlots | null {
  for (let o = obj; o; o = o.parent) {
    const slots = slotsByRoot.get(o);
    if (slots) return slots;
  }
  return null;
}

/** The slots of a pooled rig's root itself (no walk up) */
export function carFxSlotsAt(root: THREE.Object3D): CarFxSlots | null {
  return slotsByRoot.get(root) ?? null;
}
