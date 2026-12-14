import type * as THREE from "three";

/**
 * Points are sized in canvas pixels (three multiplies by the renderer's pixel ratio on both renderers). Below the
 * canvas's resolution (an upscaler drawing the scene smaller, adaptive-quality.ts renderSizes) they would come out too
 * big by the canvas's share, so their size follows it: the share of the canvas the scene draws at (1 at native),
 * set by applyGraphicsQuality. WebGPU's sprites read it too (webgpu/points-sprites.ts, as their scale)
 */
export const POINT_SCALE = { value: 1 };

const patched = new WeakSet<THREE.Material>();

/** A WebGL PointsMaterial whose size follows POINT_SCALE (keeps the material's own shader hooks) */
export function scalePointsWithRender<M extends THREE.PointsMaterial>(material: M): M {
  if (patched.has(material)) return material;
  patched.add(material);
  const prev = material.onBeforeCompile;
  const prevKey = material.customProgramCacheKey.bind(material);
  material.onBeforeCompile = (shader, renderer) => {
    prev.call(material, shader, renderer);
    shader.uniforms.uLcPointScale = POINT_SCALE;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nuniform float uLcPointScale;")
      .replace("#include <fog_vertex>", "#include <fog_vertex>\n\tgl_PointSize *= uLcPointScale;");
  };
  material.customProgramCacheKey = () => `${prevKey()}|lcPointScale`;
  material.needsUpdate = true;
  return material;
}
