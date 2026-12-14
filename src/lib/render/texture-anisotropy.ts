import type * as THREE from "three";
import type { GraphicsQuality } from "@/lib/settings/player-settings";
import { leverOptIn } from "./shader-levers";

/*
 * Anisotropic filtering by graphics quality on the circuit's textures (the road, the kerbs and run-off, the ground's and
 * the surfaces' detail): the grazing road and verges are where a weak GPU's texture cache pays for each extra sample.
 * A texture keeps its own setting as the ceiling; the quality caps it. Applied to a texture already on the GPU
 * straight through its sampler state (three sets anisotropy only when it uploads a texture), so a graphics change
 * re-uploads nothing.
 */

/** The cap per graphics quality (High and Ultra: each texture's own) */
const CAP: Readonly<Record<GraphicsQuality, number>> = { low: 2, medium: 4, high: Infinity, ultra: Infinity };

const own = new WeakMap<THREE.Texture, number>();
const tracked = new Set<WeakRef<THREE.Texture>>();
let cap = Infinity;
let renderer: THREE.WebGLRenderer | null = null;

/**
 * Opt-in, `?lever-aniso=on` (owner decision): no measurable gain on the M4 Max (whose filtering is cheap) and a
 * softer distant road on Low; kept to time on a weak GPU (Intel UHD 6xx), where it is meant to pay
 */
const on = (): boolean => leverOptIn("aniso");

/** Sets a circuit texture's anisotropy: `ownAnisotropy` at High, capped by the quality below it */
export function tieredAnisotropy(tex: THREE.Texture, ownAnisotropy: number): void {
  if (!own.has(tex)) tracked.add(new WeakRef(tex));
  own.set(tex, ownAnisotropy);
  apply(tex);
}

function apply(tex: THREE.Texture): void {
  const want = Math.min(own.get(tex) ?? tex.anisotropy, on() ? cap : Infinity);
  if (tex.anisotropy === want) return;
  tex.anisotropy = want;
  const r = renderer;
  // (the circuit's are plain 2-d textures: anything else waits for its next upload)
  const t = tex as THREE.Texture & { isDataArrayTexture?: boolean; isData3DTexture?: boolean; isCubeTexture?: boolean; isCompressedArrayTexture?: boolean };
  if (!r || t.isDataArrayTexture || t.isData3DTexture || t.isCubeTexture || t.isCompressedArrayTexture || !r.properties.has(tex)) return;
  const p = r.properties.get(tex) as { __webglTexture?: WebGLTexture; __currentAnisotropy?: number };
  if (!p.__webglTexture) return;
  const ext = r.extensions.get("EXT_texture_filter_anisotropic") as { TEXTURE_MAX_ANISOTROPY_EXT: number } | null;
  if (!ext) return;
  const gl = r.getContext();
  r.state.bindTexture(gl.TEXTURE_2D, p.__webglTexture);
  gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(Math.max(1, want), r.capabilities.getMaxAnisotropy()));
  p.__currentAnisotropy = want;
}

/**
 * The graphics quality now (and the WebGL renderer the circuit's textures are on; null on WebGPU, whose Ultra keeps
 * every texture's own): re-caps every tracked texture
 */
export function setAnisotropyQuality(quality: GraphicsQuality, webgl: THREE.WebGLRenderer | null): void {
  renderer = webgl;
  const next = webgl ? CAP[quality] : Infinity;
  if (next === cap) return;
  cap = next;
  for (const ref of tracked) {
    const tex = ref.deref();
    if (tex) apply(tex);
    else tracked.delete(ref);
  }
}
