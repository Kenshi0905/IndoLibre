import * as THREE from "three";

/**
 * Which texels of a headlight's colour texture glow when the lamp is on, for a lamp material with no emissive map of
 * its own: the bright, near-white ones (LED strips, bulbs, the projector's lens), not the whole texture. A headlight unit
 * is often one material over one atlas, housing, bezel and reflector included; lit through its colour texture as a
 * mask, the whole unit glowed as one flat white shape. Transparent texels never glow.
 *
 * Built once per image on a canvas (at most `MAX_SIZE` across). Null where the texels cannot be read (a compressed
 * texture, no DOM): the caller keeps its old mask.
 */
const MAX_SIZE = 512;
/** Luminance (sRGB-encoded, 0-1) from which a texel starts to glow, and at which it glows fully */
const LUM_FROM = 0.55;
const LUM_FULL = 0.85;
/** Saturation from which a texel stops glowing (amber indicators, red tail lamps on a shared atlas), and fully */
const SAT_FROM = 0.3;
const SAT_FULL = 0.55;

const masks = new WeakMap<object, THREE.Texture | null>();

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** How much a texel glows, 0-1 (sRGB-encoded channels and alpha, 0-1) */
export function lensTexelGlow(r: number, g: number, b: number, a = 1): number {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const sat = mx > 0 ? (mx - mn) / mx : 0;
  return smooth(LUM_FROM, LUM_FULL, lum) * (1 - smooth(SAT_FROM, SAT_FULL, sat)) * a;
}

/** The glow mask for a lamp material's colour texture `map` (shared across materials using the same image), or null */
export function lensGlowMask(map: THREE.Texture): THREE.Texture | null {
  const image = map.image as (CanvasImageSource & { width?: number; height?: number }) | undefined;
  if (!image || typeof document === "undefined") return null;
  const cached = masks.get(image as object);
  if (cached !== undefined) return cached;
  let out: THREE.Texture | null = null;
  try {
    const w0 = image.width ?? 0;
    const h0 = image.height ?? 0;
    if (w0 > 0 && h0 > 0) {
      const scale = Math.min(1, MAX_SIZE / Math.max(w0, h0));
      const w = Math.max(1, Math.round(w0 * scale));
      const h = Math.max(1, Math.round(h0 * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (ctx) {
        ctx.drawImage(image, 0, 0, w, h);
        const data = ctx.getImageData(0, 0, w, h);
        const px = data.data;
        for (let i = 0; i < px.length; i += 4) {
          const v = Math.round(255 * lensTexelGlow(px[i] / 255, px[i + 1] / 255, px[i + 2] / 255, px[i + 3] / 255));
          px[i] = px[i + 1] = px[i + 2] = v;
          px[i + 3] = 255;
        }
        ctx.putImageData(data, 0, 0);
        const tex = new THREE.CanvasTexture(canvas);
        // The colour texture's own sampling (glTF textures are not flipped; a texture transform carries over)
        tex.flipY = map.flipY;
        tex.wrapS = map.wrapS;
        tex.wrapT = map.wrapT;
        tex.channel = map.channel;
        tex.offset.copy(map.offset);
        tex.repeat.copy(map.repeat);
        tex.center.copy(map.center);
        tex.rotation = map.rotation;
        tex.matrixAutoUpdate = map.matrixAutoUpdate;
        tex.matrix.copy(map.matrix);
        tex.colorSpace = THREE.NoColorSpace;
        tex.needsUpdate = true;
        out = tex;
      }
    }
  } catch {
    out = null;
  }
  masks.set(image as object, out);
  return out;
}
