import type * as THREE from "three";

/**
 * Per-draw uniforms on a shared WebGL material (car-surface.ts, car-lamp-light.ts): three uploads a material's
 * uniforms at a draw only when its material differs from the previous draw's (or the program does, and in each render
 * call's first draw). A value changed between two draws of the same material reaches the GPU only if the upload is
 * forced. This remembers the last hooked draw so a hook can tell whether the draw it precedes follows one of the same
 * material directly (nothing drawn since): only then does a changed value need the force.
 */
export interface DrawMark {
  material: THREE.Material | null;
  calls: number;
}

export function newDrawMark(): DrawMark {
  return { material: null, calls: -1 };
}

/** After a hooked draw (onAfterRender) */
export function markDraw(mark: DrawMark, renderer: THREE.WebGLRenderer, material: THREE.Material): void {
  mark.material = material;
  mark.calls = renderer.info.render.calls;
}

/**
 * Before a hooked draw (onBeforeRender): true when the last draw was a hooked one of `material` and nothing has been
 * drawn since, so three will not upload the material's uniforms for this draw on its own. (A draw of the same
 * material by an unhooked mesh in between is not seen: every mesh drawn with these materials is hooked.)
 */
export function sameMaterialBound(mark: DrawMark, renderer: THREE.WebGLRenderer, material: THREE.Material): boolean {
  return mark.material === material && renderer.info.render.calls === mark.calls;
}
