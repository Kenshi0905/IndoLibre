import * as THREE from "three";

/**
 * What the sun's cached static shadows (static-shadow-cache.ts on WebGL, webgpu/sun-shadow-node.ts on WebGPU) need
 * to know from the rest of the session, on either renderer:
 *   - `staticShadowRoots`: the roots whose shadow casters never move (the circuit, the flag panels' frames); every
 *     other caster is drawn every frame
 *   - `staticShadowFrame`: per frame, the view the next shadow pass may use the cache for (one view: not the mirrors,
 *     the probe, a headset or triple screens) and the player's car (drawn only into the cascades its shadow reaches)
 *   - changes to the casters' shapes that don't move them: `bumpStaticShadows` (anything anywhere: every cascade is
 *     redrawn) and the level source (scenery-instances.ts: the tiles whose level of detail changed since the last
 *     shadow pass; only the cascades their boxes are in)
 * No dependencies beyond three, so the scenery code can report changes cheaply.
 */
export const staticShadowEpoch = { value: 0 };

export const staticShadowRoots = new Set<THREE.Object3D>();

export const staticShadowFrame = {
  /** The camera the next shadow pass may use the cache for (null: three's own pass) */
  armedFor: null as THREE.Camera | null,
  /** The player's car this frame */
  mover: null as THREE.Object3D | null,
  /** Off: three's own pass every frame (`?shadowcache=off`; the perf harness flips it in one session) */
  enabled: true,
};

type BoxVisitor = (box: THREE.Box3) => void;
let levelSource: ((visit: BoxVisitor) => void) | null = null;

export function bumpStaticShadows(): void {
  staticShadowEpoch.value++;
}

/** Where shadow casters changed shape without moving (one source: the scenery's levels of detail) */
export function setStaticShadowLevelSource(source: (visit: BoxVisitor) => void): void {
  levelSource = source;
}

/** Each world-space box whose static shadow casters changed shape since the last call */
export function takeChangedBoxes(visit: BoxVisitor): void {
  levelSource?.(visit);
}

/** Whether `o` and every parent of it are shown */
export function shownInScene(o: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}

/** What the static roots show now (a root or a parent hidden, children added or taken away) */
export function staticRootsSignature(): string {
  let s = "";
  for (const root of staticShadowRoots) s += `${root.id}:${shownInScene(root) ? 1 : 0}:${root.children.length};`;
  return s;
}
