import * as THREE from "three";

/**
 * The one material of every car's placeholder box (the ported and GT3 rigs' stand-in while their model loads).
 *
 * Each rig used to make its own, and the session's patches (car surface, probe grid, street-lamp light) chain onto a
 * material in the order they reach it: during the loading the lamps' patch came before the probe grid's, but a rig
 * made at a race's start (its model already loaded, the placeholder drawn for a frame) met the probe grid first. Same
 * shader, another program key, so WebGL built it after Drive (once for the AI field's pool, once for the player's
 * rig). One shared material is patched once and compiled with the loading's warm-up for every later placeholder.
 * It is never disposed (`userData.lcKeep`, which disposeTree leaves alone): a disposed material's program goes with
 * it and the next placeholder would build it again.
 */
let shared: THREE.MeshStandardMaterial | null = null;

export function placeholderMaterial(): THREE.MeshStandardMaterial {
  if (!shared) {
    shared = new THREE.MeshStandardMaterial({ color: 0x9aa3ad, metalness: 0.6, roughness: 0.4 });
    shared.name = "lc-car-placeholder";
    shared.userData.lcKeep = true;
  }
  return shared;
}
