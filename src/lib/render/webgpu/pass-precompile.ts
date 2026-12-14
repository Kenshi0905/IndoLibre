import * as THREE from "three/webgpu";
import { vec4 } from "three/tsl";
import { setTargetMrt } from "../compile-queue";
import type { WebGPUPostFx } from "./post";

/*
 * The passes besides the scene pass that draw a car with pipelines of their own, for a precompile when a new car comes
 * in (drive-session.ts precompileCarModel). three r187's compileAsync builds a scene's pipelines for the target bound,
 * so each of these is one more compile of the car with that pass's target, outputs and state set as the pass sets them
 * for its draw:
 *  - Ultra's OIT pass (three's OITPassNode): the see-through surfaces that qualify, into the accumulation targets, with
 *    no depth writes and nothing opaque.
 *  - The sun's shadow (three's ShadowNode.updateShadow, three issue #35086: compileAsync never builds it): the casters,
 *    with the shadow pass's override material. three keeps that material private (one per light); a stand-in made as
 *    it is (black, no blending, no fog, a shadow-pass material) compiles to the same shaders, so to the same pipelines.
 */

export interface PassPrecompile {
  label: string;
  target: import("three").RenderTarget;
  camera: import("three").Camera | null;
  /** Sets the pass's state for the compile's synchronous part (restore puts it back) */
  prepare(): void;
  restore(): void;
}

let standIn: THREE.NodeMaterial | null = null;
/** three's shadow-pass material (ShadowBaseNode's _getShadowMaterial), made the same way */
function shadowPassMaterial(): THREE.NodeMaterial {
  if (standIn) return standIn;
  const m = new THREE.NodeMaterial();
  m.colorNode = vec4(0, 0, 0, 1);
  (m as unknown as { isShadowPassMaterial: boolean }).isShadowPassMaterial = true;
  m.name = "ShadowMaterial";
  m.blending = THREE.NoBlending;
  m.fog = false;
  standIn = m;
  return m;
}

/** The meshes under `root` (shown ones only, as compileAsync takes) */
function meshesOf(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.traverseVisible((o) => {
    if ((o as THREE.Mesh).isMesh) out.push(o as THREE.Mesh);
  });
  return out;
}

/**
 * Shows the hidden meshes under `root` that `keep` takes (as the loading's showHiddenParts does), returning the switch
 * back: a part shown later (the wheels' blur discs at speed, the mirrors' glass in the cockpit) is drawn in these passes
 * too, and was built by its first draw there
 */
function showHidden(root: THREE.Object3D, keep: (m: THREE.Mesh) => boolean): () => void {
  const shown: THREE.Mesh[] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || m.visible || !keep(m)) return;
    m.visible = true;
    shown.push(m);
  });
  return () => {
    for (const m of shown) m.visible = false;
  };
}

const materialsOf = (m: THREE.Mesh) => (Array.isArray(m.material) ? m.material : [m.material]);

/** OITPassNode's test: a see-through surface with normal blending and no transmission */
function oitCapable(material: THREE.Material): boolean {
  return material.transparent === true && material.blending === THREE.NormalBlending && !((material as THREE.MeshPhysicalMaterial).transmission > 0);
}

/** The extra passes `root` is drawn in now: Ultra's OIT pass, the sun's shadow */
export function carPassPrecompiles(
  renderer: THREE.WebGPURenderer,
  postFx: WebGPUPostFx,
  scene: THREE.Scene,
  root: THREE.Object3D,
  sunLight: THREE.Light | null,
  viewCamera: THREE.Camera,
  /** Other shadowed lights the car is drawn into the shadow of (the shaped headlight's spot) */
  moreShadowLights?: readonly import("three").Light[]
): PassPrecompile[] {
  const out: { label: string; target: THREE.RenderTarget; camera: THREE.Camera | null; prepare(): void; restore(): void }[] = [];
  const r = renderer as unknown as { opaque: boolean; transparent: boolean };

  const oit = postFx.oitPass();
  if (oit) {
    const oitMesh = (m: THREE.Mesh) => materialsOf(m).some(oitCapable);
    let any = false;
    root.traverse((o) => void (any ||= (o as THREE.Mesh).isMesh === true && oitMesh(o as THREE.Mesh)));
    if (any) {
      setTargetMrt(oit.target, oit.mrt);
      let hidden: THREE.Mesh[] = [];
      let depthWrites: [THREE.Material, boolean][] = [];
      let unshow = () => {};
      out.push({
        label: "precompile car model (see-through)",
        target: oit.target,
        camera: null,
        prepare() {
          r.opaque = false;
          r.transparent = true;
          unshow = showHidden(root, oitMesh);
          hidden = meshesOf(root).filter((m) => !oitMesh(m));
          const capable = meshesOf(root).filter(oitMesh);
          for (const m of hidden) m.visible = false;
          depthWrites = [];
          for (const m of capable) {
            for (const mat of materialsOf(m)) {
              if (!oitCapable(mat)) continue;
              depthWrites.push([mat, mat.depthWrite]);
              mat.depthWrite = false;
            }
          }
        },
        restore() {
          r.opaque = true;
          r.transparent = true;
          for (const m of hidden) m.visible = true;
          for (const [mat, dw] of depthWrites) mat.depthWrite = dw;
          unshow();
          unshow = () => {};
          hidden = [];
          depthWrites = [];
        },
      });
    }
  }

  // The sun's, and the shaped headlight's (a perspective shadow camera: pipelines of its own, made by the car's wheels'
  // first draw into it after a switch otherwise)
  for (const light of [sunLight, ...(moreShadowLights ?? [])]) {
  const shadow = (light as (THREE.Light & { shadow?: THREE.LightShadow & { map?: THREE.RenderTarget | null } }) | null)?.shadow;
  if (!(light?.castShadow && shadow?.map && renderer.shadowMap.enabled)) continue;
  {
    let hidden: THREE.Mesh[] = [];
    let prevOverride: THREE.Material | null = null;
    let prevLayers = 0;
    let unshow = () => {};
    out.push({
      label: light === sunLight ? "precompile car model (shadow)" : "precompile car model (headlight shadow)",
      target: shadow.map,
      camera: shadow.camera,
      prepare() {
        prevOverride = scene.overrideMaterial;
        scene.overrideMaterial = shadowPassMaterial();
        // As updateShadow does: a shadow camera on the default layer alone sees what the view sees
        prevLayers = shadow.camera.layers.mask;
        if ((prevLayers & 0xfffffffe) === 0) shadow.camera.layers.mask = viewCamera.layers.mask;
        // The shadow pass draws its casters only (hidden ones too)
        unshow = showHidden(root, (m) => m.castShadow);
        hidden = meshesOf(root).filter((m) => !m.castShadow);
        for (const m of hidden) m.visible = false;
      },
      restore() {
        scene.overrideMaterial = prevOverride;
        prevOverride = null;
        shadow.camera.layers.mask = prevLayers;
        for (const m of hidden) m.visible = true;
        unshow();
        unshow = () => {};
        hidden = [];
      },
    });
  }
  }
  return out as unknown as PassPrecompile[];
}
