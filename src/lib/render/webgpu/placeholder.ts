import * as THREE from "three/webgpu";

/**
 * A 1x1 stand-in for a texture a node reads per draw (`texture(stand-in).onObjectUpdate(...)`) until the real one is
 * in. Each read gets its own (three gives texture nodes with the same texture one binding) and it is filterable like
 * the real one (a nearest-filtered texture compiles to an unfiltered `textureLoad`, which the build keeps after the
 * swap): linear filtering, the real texture's wrapping and colour space.
 */
export function placeholderTexture(
  rgba: readonly [number, number, number, number],
  colorSpace: THREE.ColorSpace = THREE.NoColorSpace,
  wrap: THREE.Wrapping = THREE.ClampToEdgeWrapping
): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array(rgba), 1, 1);
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.wrapS = wrap;
  t.wrapT = THREE.ClampToEdgeWrapping;
  t.colorSpace = colorSpace;
  t.needsUpdate = true;
  return t;
}
