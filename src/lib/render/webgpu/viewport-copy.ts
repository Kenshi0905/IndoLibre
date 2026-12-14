import type * as THREE from "three/webgpu";

/*
 * three r187's viewport texture nodes (viewportTexture, viewportDepthTexture) copy the frame in `updateBefore`, sized
 * and formatted for the bound target (getRenderTarget(), else the canvas), while the backend copies from the render
 * context's target. Those two can differ: compileAsync runs every node's updateBefore as it builds the pipelines, with
 * the precompile's target bound (Ultra's OIT accumulation target, the scene pass's) but a render context that names no
 * target, so the copy read the canvas's depth buffer into a texture of the scene pass's size ("does not cover the
 * entire subresource ... Depth32Float", the owner's Ultra load at 77 %) and the canvas's bgra8 colour into a half-float
 * one ("Source and destination formats do not match"). A copy is only made for a frame being drawn, from the target
 * it is drawn into; a precompile copies nothing (it draws nothing to read).
 */

interface RendererInternals {
  _precompilationState?: unknown;
  _currentRenderContext?: { renderTarget?: unknown } | null;
  getRenderTarget(): unknown;
}

/** Makes `node`'s frame copy happen only in a draw whose render context is the bound target's; returns the node */
export function copiedWhenDrawn<N extends THREE.Node>(node: N): N {
  const n = node as unknown as { updateBefore(frame: THREE.NodeFrame): unknown };
  const own = n.updateBefore.bind(n);
  n.updateBefore = (frame: THREE.NodeFrame) => {
    const r = frame.renderer as unknown as RendererInternals | null;
    if (!r) return own(frame);
    // compileAsync building the pipelines: nothing is drawn, and its context's target is not set
    if (r._precompilationState) return undefined;
    const context = r._currentRenderContext;
    // The copy's source (the context's target, null for the canvas) must be the target it is sized for
    if (!context || (context.renderTarget ?? null) !== (r.getRenderTarget() ?? null)) return undefined;
    return own(frame);
  };
  return node;
}
