import type * as THREE from "three";
import type { EffectComposer } from "postprocessing";
import type { PostFx } from "./golden-hour-environment";

/**
 * The bare scene's stand-in for the post-processing chain (webgpu-renderer.ts `bareRequested`): one plain render of the
 * scene straight to the canvas, tone mapped and converted to sRGB by the renderer itself. No MSAA, bloom, clouds,
 * sharpening or grade; one view (no triple screens). It works on WebGLRenderer and WebGPURenderer alike, and the
 * composer is a stub whose input buffer is the canvas, so the loading warm-up's render-target calls still make sense.
 */
export function createBarePostFx(renderer: THREE.WebGLRenderer, scene: THREE.Scene, initialCamera: THREE.Camera): PostFx {
  let camera = initialCamera;
  const composer = { inputBuffer: null } as unknown as EffectComposer;
  return {
    composer,
    render() {
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
    },
    setSize(width, height) {
      renderer.setSize(width, height);
    },
    setCamera(next) {
      camera = next;
    },
    setViews() {},
    setQuality() {},
    addScenePass() {},
    setClouds() {},
    setSharpness() {},
    setEdgeGlow() {},
    setNightShare() {},
    setSunGlare() {},
    setGradeLut() {},
    dispose() {},
  };
}
