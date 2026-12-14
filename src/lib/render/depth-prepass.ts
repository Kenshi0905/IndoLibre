import * as THREE from "three";

/*
 * A depth pre-pass for the circuit, before the scene's own draws into High's multisampled scene buffer (WebGL).
 *
 * Why: under ANGLE over Metal (every browser on a Mac), a draw into a multisampled target loses the tile GPU's own
 * hidden-surface removal: every fragment that passes the depth test at its draw is shaded, then painted over by what
 * is drawn nearer later. three draws opaque objects grouped by material, not front to back, so the circuit's overdraw
 * is shaded in full, at about 2.6x a pixel's cost at 4x MSAA (perf/webgl-perf-8, 1 Dec 2026, M4 Max: a full-screen
 * draw 4.1 ms at 1x, 10.7 ms at 4x; four stacked 4.9 ms at 1x, 50.7 ms at 4x, 13.8 ms after a depth-only pass). Early
 * depth tests still work there, so the circuit's opaque surfaces are drawn depth-only first, and its shaded draws
 * after find what is hidden already rejected.
 *
 * Same picture: the pre-pass writes depth only, pushed back by a polygon offset (never in front of the surface the
 * shaded draw puts there, whatever the two programs' rounding), and the scene's draws then run as before, in the same
 * order with the same depth test, writing their own depth: what was nearest still wins, what was hidden is still
 * hidden. Only surfaces whose shaded draw puts their vertices where three's own vertex stages do take part (opaque,
 * written depth, no cut-out, no polygon offset, no displacement, no patch that moves vertices: the crowds, the
 * drifting objects and the deformed tyres mark theirs with `markMovesVertices`; the wires' grown tubes are see-through),
 * and only what the camera's layers show: the circuit's meshes and the player's car's.
 */

/** The layer the pre-pass draws (only it: the camera's own mask is put back after) */
const PREPASS_LAYER = 30;
/** How often the circuit is walked for its meshes (ms): a lamp, a level of detail or a cut-out switched since */
const RESCAN_MS = 2000;

/** Marks a material whose shader moves its vertices (the pre-pass, with three's own vertex stages, leaves it out) */
export function markMovesVertices(mat: THREE.Material): void {
  mat.userData.lcMovesVertices = true;
}

function eligible(m: THREE.Material | null | undefined): m is THREE.Material {
  if (!m || !m.visible) return false;
  const s = m as THREE.MeshStandardMaterial & { isShaderMaterial?: boolean; isRawShaderMaterial?: boolean; alphaHash?: boolean };
  if (s.isShaderMaterial || s.isRawShaderMaterial) return false;
  if (!(s.isMeshStandardMaterial || (m as THREE.MeshLambertMaterial).isMeshLambertMaterial || (m as THREE.MeshPhongMaterial).isMeshPhongMaterial || (m as THREE.MeshBasicMaterial).isMeshBasicMaterial)) return false;
  if (m.transparent || m.alphaTest > 0 || m.alphaToCoverage || s.alphaHash) return false;
  if (!m.depthTest || !m.depthWrite || !m.colorWrite || m.polygonOffset || m.blending !== THREE.NormalBlending) return false;
  if (s.wireframe || (s.displacementMap && s.displacementScale !== 0)) return false;
  if (m.clippingPlanes && m.clippingPlanes.length > 0) return false;
  return m.userData.lcMovesVertices !== true;
}

export interface DepthPrepass {
  /** The circuit (its static meshes take part); null: none */
  setRoot(root: THREE.Object3D | null): void;
  /** The player's car (its meshes take part too: the cockpit hides most of the circuit); null: none */
  setCar(root: THREE.Object3D | null): void;
  /** Whether the car takes part (`?profile`: window.__lcKnob.prepassCar, for A/B timing) */
  withCar: boolean;
  /** On by default; off draws nothing (`?profile`: window.__lcKnob.prepass, for A/B timing) */
  enabled: boolean;
  /**
   * Draws the pre-pass for `camera` into the bound target (cleared already). Call right before `scene`'s own render,
   * which needn't bring its matrices up to date again then.
   * Skipped while a draw is being turned into a compile (compile-slices.ts compileDrawn): three's compile gathers the
   * lights by the camera's layers, so the pre-pass's layer would compile the circuit again without its lights.
   * Whether it drew (the scene's matrices are current then)
   */
  draw(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): boolean;
  dispose(): void;
}

export function createDepthPrepass(compiling: () => boolean): DepthPrepass {
  let root: THREE.Object3D | null = null;
  let car: THREE.Object3D | null = null;
  let meshes: THREE.Mesh[] = [];
  /** Where the car's meshes start in `meshes` */
  let carFrom = 0;
  let scannedAt = -Infinity;
  /** The depth-only stand-ins, one per face side */
  const depthBySide = new Map<THREE.Side, THREE.MeshBasicMaterial>();
  const standIn = (side: THREE.Side): THREE.MeshBasicMaterial => {
    let m = depthBySide.get(side);
    if (!m) {
      m = new THREE.MeshBasicMaterial({ colorWrite: false, fog: false, side, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 4 });
      m.name = "lc-depth-prepass";
      depthBySide.set(side, m);
    }
    return m;
  };
  const scan = () => {
    const found: THREE.Mesh[] = [];
    const take = (o: THREE.Object3D) => {
      const mesh = o as THREE.Mesh;
      const g = mesh.geometry as (THREE.BufferGeometry & { isInstancedBufferGeometry?: boolean }) | undefined;
      // (instanced through its own attributes, which the vertex stage reads: the crowds')
      if (!mesh.isMesh || !g?.attributes?.position || g.isInstancedBufferGeometry) return;
      found.push(mesh);
    };
    root?.traverse(take);
    carFrom = found.length;
    car?.traverse(take);
    for (const m of meshes) m.layers.disable(PREPASS_LAYER);
    meshes = found;
    scannedAt = performance.now();
  };
  /** Whether `o` and everything above it is shown (a root drawn on its own doesn't look above itself) */
  const shown = (o: THREE.Object3D) => {
    for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
    return true;
  };
  const drawn: THREE.Object3D[] = [];
  const roots = (withCar: boolean): readonly THREE.Object3D[] => {
    drawn.length = 0;
    if (root && shown(root)) drawn.push(root);
    if (withCar && car && shown(car)) drawn.push(car);
    return drawn;
  };
  const taking: THREE.Mesh[] = [];
  const saved: Array<THREE.Material | THREE.Material[]> = [];
  const savedLayers = new THREE.Layers();
  return {
    enabled: true,
    withCar: true,
    setCar(next) {
      if (next === car) return;
      car = next;
      scannedAt = -Infinity;
    },
    setRoot(next) {
      if (next === root) return;
      for (const m of meshes) m.layers.disable(PREPASS_LAYER);
      meshes = [];
      root = next;
      scannedAt = -Infinity;
    },
    draw(renderer, scene, camera) {
      if (!this.enabled || !root || compiling()) return false;
      if (performance.now() - scannedAt > RESCAN_MS) scan();
      savedLayers.mask = camera.layers.mask;
      taking.length = 0;
      saved.length = 0;
      const count = this.withCar ? meshes.length : carFrom;
      for (let i = 0; i < meshes.length; i++) {
        const mesh = meshes[i];
        if (i >= count) {
          mesh.layers.disable(PREPASS_LAYER);
          continue;
        }
        // (the camera's layers as the scene's draw has them: a mesh it doesn't show must not write depth)
        mesh.layers.disable(PREPASS_LAYER);
        if (!mesh.layers.test(savedLayers)) continue;
        const mat = mesh.material;
        let swap: THREE.Material | THREE.Material[];
        if (Array.isArray(mat)) {
          if (!mat.every(eligible)) continue;
          swap = mat.map((m) => standIn(m.side));
        } else {
          if (!eligible(mat)) continue;
          swap = standIn(mat.side);
        }
        mesh.layers.enable(PREPASS_LAYER);
        taking.push(mesh);
        saved.push(mat);
        mesh.material = swap;
      }
      if (taking.length === 0) return false;
      // The scene's matrices (and so the camera's, wherever it hangs) brought up to date here, as its own render would:
      // the pre-pass draws through the circuit's and the car's roots, whose renders don't walk the rest
      if (scene.matrixWorldAutoUpdate) scene.updateMatrixWorld();
      if (camera.parent === null && camera.matrixWorldAutoUpdate) camera.updateMatrixWorld();
      const shadows = renderer.shadowMap.autoUpdate;
      renderer.shadowMap.autoUpdate = false;
      camera.layers.set(PREPASS_LAYER);
      try {
        // Each root drawn as a scene of its own: three keeps a render state (its lights) per scene drawn, and draws a
        // frame's shadow maps with the lights its scene's state gathered last. Drawn as the scene itself, the
        // pre-pass's layer (no lights) was that state when the scene's shadows drew next, and their casters' depth
        // programs were made again for it. A root drawn so has no background, fog or scene hooks either
        for (const r of roots(this.withCar)) {
          const auto = r.matrixWorldAutoUpdate;
          r.matrixWorldAutoUpdate = false;
          try {
            renderer.render(r, camera);
          } finally {
            r.matrixWorldAutoUpdate = auto;
          }
        }
      } finally {
        camera.layers.mask = savedLayers.mask;
        renderer.shadowMap.autoUpdate = shadows;
        for (let i = 0; i < taking.length; i++) taking[i].material = saved[i];
      }
      return true;
    },
    dispose() {
      for (const m of meshes) m.layers.disable(PREPASS_LAYER);
      meshes = [];
      for (const m of depthBySide.values()) m.dispose();
      depthBySide.clear();
    },
  };
}
