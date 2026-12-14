import * as THREE from "three/webgpu";
import { instancedBufferAttribute, reference } from "three/tsl";
import { POINT_SCALE } from "../point-scale";

/*
 * WebGPU draws a THREE.Points as one pixel per point (it has no point size), and its map then asks for a "uv" the
 * geometry doesn't have. three sizes points on WebGPU only as sprites: one instanced Sprite whose material places each
 * instance at its point (PointsNodeMaterial's sprite path keeps `size` and `sizeAttenuation` as WebGL draws them).
 * The sprite draws the points' own material, so whatever changes it frame to frame (opacity, colour) still reaches it.
 */

const placed = new WeakMap<THREE.Material, THREE.BufferAttribute>();

/** Every THREE.Points under `root` swapped for an instanced sprite drawing its points at the size WebGL would */
export function pointsAsSprites(root: THREE.Object3D): void {
  const found: THREE.Points[] = [];
  root.traverse((o) => {
    if ((o as THREE.Points).isPoints) found.push(o as THREE.Points);
  });
  for (const points of found) {
    const position = points.geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
    const parent = points.parent;
    if (!position || position.count === 0 || !parent || Array.isArray(points.material)) continue;
    let material = points.material as THREE.PointsMaterial & { positionNode?: unknown };
    // A material another points object already placed (by other positions) gets its own copy
    const before = placed.get(material);
    if (before && before !== position) material = material.clone();
    const instanced = new THREE.InstancedBufferAttribute(position.array as Float32Array, 3);
    material.positionNode = instancedBufferAttribute(instanced);
    // Sized in canvas pixels: drawn below the canvas (Ultra's upscaling) they keep their size on screen
    (material as unknown as { scaleNode?: unknown }).scaleNode = reference("value", "float", POINT_SCALE);
    placed.set(material, position);
    const sprite = new THREE.Sprite(material as unknown as THREE.SpriteMaterial);
    sprite.count = position.count;
    sprite.name = points.name;
    sprite.frustumCulled = false;
    sprite.renderOrder = points.renderOrder;
    sprite.visible = points.visible;
    sprite.matrixAutoUpdate = points.matrixAutoUpdate;
    sprite.position.copy(points.position);
    sprite.quaternion.copy(points.quaternion);
    sprite.scale.copy(points.scale);
    sprite.matrix.copy(points.matrix);
    parent.add(sprite);
    parent.remove(points);
  }
}
