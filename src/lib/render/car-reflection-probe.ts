import * as THREE from "three";
import { mobileClassGpu } from "@/lib/vr/headset";
import { guardPmremSource } from "./finite-guard";
import { loopPmremGgx } from "./pmrem-loops";
import { ShadowHold } from "./shadow-hold";
import { ProbeReach } from "./probe-reach";
import type { NodeSkyKit } from "./golden-hour-environment";
import { darkenForOffscreen } from "./offscreen-lights";
import { probeEnvIntensityFor } from "./probe-env-gain";

/**
 * Live reflections for the cars: a cube camera that rides above the player's car and films the world around it (track,
 * barriers, stands, trees, sky, the other cars), prefiltered into the same kind of environment map as the sky's, and
 * set as the `envMap` of every car material. Without it the cars only reflect the sky dome, so paint never shows the
 * circuit it drives through. This is what most real-time racing games do (a dynamic cube map around the player);
 * screen-space reflections would need the WebGPU renderer.
 *
 * Cost control: one cube face is drawn per update, an update every second frame on WebGL High (the shadow map is
 * reused, the player's own car hidden, far plane clipped to 350 m while both sky shaders stay pinned to the far plane),
 * and the PMREM prefilter runs on its own 7th turn slot so the 42-draw prefilter never stacks on top of a cube face
 * render in the same frame. The cube stays at the sky bake's size (256), so the materials' shader variant does not
 * change when the probe takes over from the sky.
 *
 * The turn runs on time, not frames: a step (a face or the prefilter) every 1/60 s at most, the rate a 60 fps frame
 * gave it. A 144 Hz screen used to film 2.4 times as often for the same picture, and the faster the machine the more of
 * its frame went to the probe. With the car standing still (the grid, the pits) a step every 1/15 s, back to the full
 * rate as soon as it moves.
 */
export type ReflectionQuality = "off" | "medium" | "high";

export interface CarReflectionProbeOptions {
  /** Override the phone-class GPU detection (`mobileClassGpu()`) for deterministic tests. */
  mobile?: boolean;
  /**
   * The WebGPU renderer's cube target and PMREM generator (the session's WebGPU kit: three/webgpu's CubeRenderTarget and
   * PMREMGenerator, which films and prefilters with node materials). Without it, WebGL's
   */
  gpu?: Pick<NodeSkyKit, "createCubeTarget" | "createPmrem">;
  /**
   * WebGL, the owner's look option `?lever-probe4x=on` (shader-levers.ts): on High each face is filmed into a 4x
   * multisampled target with the view's formats and copied into the cube, so the probe's GPU pipelines are the view's
   * own (built once on a first visit, not once per sample count); the faces come out antialiased
   */
  msaaFaces?: boolean;
}

/** Copies a filmed face (the 4x target's resolved texture) into the cube's face, texel for texel */
function faceCopyMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { map: { value: null } },
    vertexShader: "varying vec2 vUv;\nvoid main() {\n  vUv = uv;\n  gl_Position = vec4(position.xy, 0.0, 1.0);\n}",
    fragmentShader: "uniform sampler2D map;\nvarying vec2 vUv;\nvoid main() {\n  gl_FragColor = texture2D(map, vUv);\n}",
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
}

const CUBE_SIZE = 256;
const CUBE_SIZE_MOBILE = 128;
/** Distant geometry past 350 m (300 m mobile) is sub-pixel in a blurred reflection map; sky shaders stay pinned to far */
const PROBE_FAR_M = 350;
const PROBE_FAR_MOBILE_M = 300;
/**
 * Share of the filmed world's brightness the cars take from the probe. three.js scales a material's whole
 * environment light by it, the diffuse ambient as well as the reflections, so anything under 1 lights the cars
 * dimmer than the track around them: at 0.55 they went near black in shade (issues #53, #54). The green-chrome
 * look that cut was made for came from the probe filming the sun disc (now hidden while it films) and from
 * metallic paint (now a dielectric under its clearcoat), so the world is reflected at its own strength
 */
const PROBE_INTENSITY = 1;
/** Above the car's roof: what a glossy body sees of its surroundings */
const PROBE_HEIGHT_M = 1.1;
/** One step of the turn (a face or the prefilter) at most this often per frame of stride: a 60 fps frame's (ms) */
const STEP_MS = 1000 / 60;
/** A step this often while the car stands still (ms) */
const STILL_STEP_MS = 1000 / 15;
/** The probe moved less than this over its last turn: standing still (m) */
const STILL_M = 0.3;

/**
 * At most one step per `stepMs` of frame time, on average exactly that (a 144 Hz screen alternates gaps of 2 and 3
 * frames), without a burst after a stall
 */
export class StepPacer {
  private lastMs = -1;

  due(nowMs: number, stepMs: number): boolean {
    const since = nowMs - this.lastMs;
    // (a frame a little early still counts: a 60 Hz frame's time jitters around 1/60 s)
    if (this.lastMs >= 0 && since < stepMs * 0.9) return false;
    // The rhythm holds unless the game fell behind it
    this.lastMs = this.lastMs >= 0 && since < 2 * stepMs ? this.lastMs + stepMs : nowMs;
    return true;
  }
}

export class CarReflectionProbe {
  readonly isMobile: boolean;
  readonly faceSize: number;
  readonly farDistanceM: number;
  private readonly cubeTarget: THREE.WebGLCubeRenderTarget;
  private readonly cubeCamera: THREE.CubeCamera;
  private readonly pmrem: THREE.PMREMGenerator;
  private envTarget: THREE.WebGLRenderTarget | null = null;
  private face = 0;
  private frame = 0;
  /** Paces the turn's steps; where the probe was when its turn began */
  private readonly pacer = new StepPacer();
  private framesSinceStep = 0;
  private readonly turnFrom = new THREE.Vector3(Number.NaN, 0, 0);
  private still = false;
  private quality: ReflectionQuality = "high";
  /** Car roots whose materials take the probe (the player's car, the opponents) */
  private readonly roots = new Set<THREE.Object3D>();
  private readonly assigned = new WeakSet<THREE.Material>();
  private primed = false;
  /** The visible sky's sun-disc switch: hidden while the probe films (as the sky's own environment bake does) */
  private sunDisc: { value: number } | null = null;
  private readonly skyPosScratch = new THREE.Vector3();
  private readonly shadows = new ShadowHold();
  /** Leaves out of each face the circuit meshes with nothing inside it (probe-reach.ts) */
  private readonly reach = new ProbeReach();
  /** High's frames per step: 2 on WebGL (main's bc4226bf); Ultra (WebGPU, which draws High's probe) keeps every frame */
  private readonly highStride: number;
  /** `msaaFaces`: the 4x target a face is filmed into, and the copy into the cube (made at the first face) */
  private readonly msaaFaces: boolean;
  private msaa: { target: THREE.WebGLRenderTarget; copy: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>; scene: THREE.Scene; camera: THREE.Camera } | null = null;

  /** Its cull of the circuit's merged meshes, built as it runs: other small views of the circuit can use it too */
  get viewReach(): ProbeReach {
    return this.reach;
  }

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    options?: CarReflectionProbeOptions
  ) {
    this.isMobile = options?.mobile ?? mobileClassGpu();
    this.highStride = options?.gpu ? 1 : 2;
    this.msaaFaces = !options?.gpu && options?.msaaFaces === true;
    this.faceSize = this.isMobile ? CUBE_SIZE_MOBILE : CUBE_SIZE;
    this.farDistanceM = this.isMobile ? PROBE_FAR_MOBILE_M : PROBE_FAR_M;
    const gpu = options?.gpu;
    this.cubeTarget = gpu?.createCubeTarget(this.faceSize) ?? new THREE.WebGLCubeRenderTarget(this.faceSize, { type: THREE.HalfFloatType, generateMipmaps: false });
    // Both classic Sky and PhysicalSky pin their vertices to the far plane (frustumCulled = false), so clipping
    // at 300-350 m drops distant trackside clutter and far opponents while the full sky dome still films cleanly.
    this.cubeCamera = new THREE.CubeCamera(0.3, this.farDistanceM, this.cubeTarget);
    this.pmrem = gpu?.createPmrem(renderer) ?? new THREE.PMREMGenerator(renderer);
    // A NaN or infinite texel filmed on one face would spread through the prefilter's mipmaps into every car's whole
    // lighting, black until the next turn (issue #244): the prefilter takes such a texel as black (finite-guard.ts).
    // The GLSL guard has no WebGPU twin yet: there the sky guards its own output, the rest of the world does not
    if (!gpu) {
      guardPmremSource(this.pmrem);
      // The same GGX loop as the sky's bake (pmrem-loops.ts): kept a loop on Direct3D
      loopPmremGgx(this.pmrem);
    }
    if (typeof window !== "undefined" && new URLSearchParams(window.location.search).has("profile")) {
      (window as unknown as { __lcProbeReach?: unknown }).__lcProbeReach = this.reach;
    }
  }

  /**
   * The sky dome whose sun disc to hide during the probe's renders: its capped HDR disc, prefiltered, spreads into a
   * bright blob that makes every car look polished chrome
   */
  setSky(sky: { material: { uniforms: Record<string, { value: unknown }> } }): void {
    this.sunDisc = (sky.material.uniforms.showSunDisc as { value: number } | undefined) ?? null;
  }

  /** What the probe films with (a face's camera, the target it draws into), to compile its programs ahead; null while off */
  filmingView(): { camera: THREE.Camera; target: THREE.WebGLRenderTarget } | null {
    if (this.quality === "off") return null;
    return { camera: this.cubeCamera.children[0] as THREE.Camera, target: this.faceTarget() };
  }

  /** The target a face is drawn into: the cube's, or on High with `msaaFaces` the 4x one copied into it */
  private faceTarget(): THREE.WebGLRenderTarget {
    if (!this.msaaFaces || this.quality !== "high") return this.cubeTarget;
    if (!this.msaa) {
      const target = new THREE.WebGLRenderTarget(this.faceSize, this.faceSize, { type: THREE.HalfFloatType, samples: 4, generateMipmaps: false });
      const copy = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), faceCopyMaterial());
      copy.frustumCulled = false;
      copy.material.uniforms.map.value = target.texture;
      const scene = new THREE.Scene();
      scene.add(copy);
      this.msaa = { target, copy, scene, camera: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1) };
    }
    return this.msaa.target;
  }

  /** Films face `i` (its camera's view) into the cube, through the 4x target where it is on */
  private filmFace(i: number): void {
    const r = this.renderer;
    const cams = this.cubeCamera.children as THREE.Camera[];
    const target = this.faceTarget();
    if (target === this.cubeTarget) {
      r.setRenderTarget(this.cubeTarget, i);
      r.render(this.scene, cams[i]);
      return;
    }
    const msaa = this.msaa!;
    r.setRenderTarget(target);
    r.render(this.scene, cams[i]);
    r.setRenderTarget(this.cubeTarget, i);
    r.render(msaa.scene, msaa.camera);
  }

  /** The prefiltered reflection map (null until the first full turn after it was switched on, or when off) */
  get texture(): THREE.Texture | null {
    return this.quality === "off" || !this.primed ? null : (this.envTarget?.texture ?? null);
  }

  /** Where the probe films from (world): over the car it follows */
  get position(): THREE.Vector3 {
    return this.cubeCamera.position;
  }

  setQuality(quality: ReflectionQuality): void {
    if (quality === this.quality) return;
    const wasOff = this.quality === "off";
    this.quality = quality;
    // Off: hand the cars back to the sky's environment map
    if (quality === "off") this.applyTo(null);
    // Back on: the map from before is stale, so the next update films all six faces and hands the cars the new one
    else if (wasOff) this.primed = false;
  }

  /** A car whose materials should reflect the probe (call again after its model swaps in: new materials are caught) */
  track(root: THREE.Object3D): void {
    this.roots.add(root);
  }

  /**
   * Hands the tracked cars the probe's map now (it is otherwise handed on its next turn): a car switched to in the
   * menus, where the probe holds still, took it at the first frame driven, every material of it built again then.
   * Call before compiling them. `envIntensity` as `update` takes it
   */
  applyNow(envIntensity: number): void {
    const tex = this.texture;
    if (tex) this.applyTo(tex, envIntensity * PROBE_INTENSITY);
  }

  untrack(root: THREE.Object3D): void {
    this.roots.delete(root);
  }

  /** The tracked roots whose materials receive the probe's reflection map (the player car and opponents/FX) */
  trackedRoots(): readonly THREE.Object3D[] {
    return [...this.roots];
  }

  /**
   * Per frame, before the main render: moves the probe over `carPos`, draws the next face (with `hide` hidden) and,
   * after a full turn, re-filters the map. `envIntensity` matches the sky's environment intensity. `nowMs` (the frame's
   * time) paces the turn; without it each call is a step (the tests).
   */
  /**
   * WebGL, the loading's draws ahead while the programs link (compile-slices.ts pipelinesBesideLinks): a face filmed as
   * a turn films it (`hide` hidden, the off-screen lights dark, the shadow maps held, the sun disc off) into `target`, a
   * stand-in with the cube's formats. Nothing of the probe's own changes
   */
  filmInto(target: THREE.WebGLRenderTarget, hide: THREE.Object3D | null): void {
    if (this.quality === "off") return;
    const r = this.renderer;
    const cam = this.cubeCamera;
    if (cam.coordinateSystem !== r.coordinateSystem) {
      cam.coordinateSystem = r.coordinateSystem;
      cam.updateCoordinateSystem();
    }
    const prevAutoClear = r.autoClear;
    const hidden = hide?.visible ?? false;
    if (hide) hide.visible = false;
    const undark = hide ? darkenForOffscreen() : null;
    this.shadows.hold(r, this.scene);
    r.autoClear = true;
    const disc = this.sunDisc?.value ?? 0;
    if (this.sunDisc) this.sunDisc.value = 0;
    try {
      r.setRenderTarget(target);
      r.render(this.scene, cam.children[0] as THREE.Camera);
    } finally {
      this.shadows.release(r);
      r.autoClear = prevAutoClear;
      if (this.sunDisc) this.sunDisc.value = disc;
      if (hide) hide.visible = hidden;
      undark?.();
    }
  }

  update(carPos: THREE.Vector3, hide: THREE.Object3D | null, envIntensity: number, nowMs?: number): void {
    if (this.quality === "off") return;
    this.frame++;
    this.reach.step();
    // WebGL: a step every second frame on High (every third on Medium), and at most every stride / 60 s: a full turn and
    // a new map 4-5 times a second at 60 fps and above. Every frame cost 1-2 ms on Las Vegas and 4.6-5 ms of a 21-23 ms
    // frame on High at 4x CPU throttle (M4 Max, 1 Dec 2026); main's bc4226bf, on the time pacing
    const stride = this.isMobile ? (this.quality === "medium" ? 4 : 2) : this.quality === "medium" ? 3 : this.highStride;
    if (this.primed) {
      if (nowMs === undefined) {
        if (this.frame % stride !== 0) return;
      } else {
        // Never more often than every `stride` frames (the rate before the time pacing, on a slow machine)
        if (++this.framesSinceStep < stride) return;
        // Moving off: back to the full rate at once, not after the slow turn
        if (this.still && (carPos.x - this.turnFrom.x) ** 2 + (carPos.z - this.turnFrom.z) ** 2 > STILL_M * STILL_M) this.still = false;
        if (!this.pacer.due(nowMs, (this.still ? STILL_STEP_MS : STEP_MS) * stride)) return;
        this.framesSinceStep = 0;
      }
    }
    this.cubeCamera.position.set(carPos.x, carPos.y + PROBE_HEIGHT_M, carPos.z);
    this.cubeCamera.updateMatrixWorld();

    const r = this.renderer;
    const prevTarget = r.getRenderTarget();
    const prevXr = r.xr.enabled;
    const prevAutoClear = r.autoClear;
    const hidden = hide?.visible ?? false;
    if (hide) hide.visible = false;
    // The car's own spots, counted but dark while it is left out (offscreen-lights.ts)
    const undark = hide ? darkenForOffscreen() : null;
    this.shadows.hold(r, this.scene);
    r.xr.enabled = false;
    // The post-processing chain turns the renderer's autoClear off. Uncleared, each face kept the depth of what it
    // filmed a turn earlier, the sky (drawn last, at the far plane) failed the depth test there, and the old grass
    // and trees stayed smeared across the sky: the cars reflected a green sky.
    r.autoClear = true;
    const disc = this.sunDisc?.value ?? 0;
    if (this.sunDisc) this.sunDisc.value = 0;
    // Classic Sky is a 4500 m box centered on the view camera; center it on the probe while filming so a distant
    // camera (warmup or TV cam on a large circuit) cannot place the probe outside the box.
    let skyObj: THREE.Object3D | null = null;
    for (const child of this.scene.children) {
      const sky = child as { isSky?: boolean; isNodeSky?: boolean };
      if ((sky.isSky || sky.isNodeSky) && child.visible) {
        skyObj = child;
        break;
      }
    }
    if (skyObj) {
      this.skyPosScratch.copy(skyObj.position);
      skyObj.position.copy(this.cubeCamera.position);
      skyObj.updateMatrixWorld();
    }
    let filtered = false;
    try {
      if (!this.primed && this.faceTarget() !== this.cubeTarget) {
        // The first time, through the 4x target: every face at once
        if (this.cubeCamera.coordinateSystem !== r.coordinateSystem) {
          this.cubeCamera.coordinateSystem = r.coordinateSystem;
          this.cubeCamera.updateCoordinateSystem();
        }
        for (let i = 0; i < 6; i++) this.filmFace(i);
        this.cubeTarget.texture.needsPMREMUpdate = true;
        this.primed = true;
        this.face = 0;
        this.filter();
        filtered = true;
      } else if (!this.primed) {
        // The first time: every face at once (also sets the cube cameras up for this renderer's coordinate system)
        this.cubeCamera.update(r, this.scene);
        this.primed = true;
        this.face = 0;
        this.filter();
        filtered = true;
      } else if (this.face < 6) {
        if (this.face === 0) {
          // A new turn: standing still if the last one hardly moved
          const p = this.cubeCamera.position;
          this.still = Number.isFinite(this.turnFrom.x) && this.turnFrom.distanceToSquared(p) < STILL_M * STILL_M;
          this.turnFrom.copy(p);
        }
        const cams = this.cubeCamera.children as THREE.PerspectiveCamera[];
        // The main render updates the scene's matrices this frame anyway: the face films last frame's poses rather
        // than walking the whole scene graph a second time
        const autoMatrices = this.scene.matrixWorldAutoUpdate;
        this.scene.matrixWorldAutoUpdate = false;
        this.reach.hideOutside(cams[this.face]);
        try {
          this.filmFace(this.face);
          if (this.faceTarget() !== this.cubeTarget) this.cubeTarget.texture.needsPMREMUpdate = true;
        } finally {
          this.reach.restore();
          this.scene.matrixWorldAutoUpdate = autoMatrices;
        }
        this.face++;
      } else {
        // Dedicated 7th slot: run the 42-draw PMREM prefilter without stacking a scene cube-face render in the same frame
        this.filter();
        this.face = 0;
        filtered = true;
      }
    } finally {
      if (skyObj) {
        skyObj.position.copy(this.skyPosScratch);
        skyObj.updateMatrixWorld();
      }
      r.setRenderTarget(prevTarget);
      this.shadows.release(r);
      r.xr.enabled = prevXr;
      r.autoClear = prevAutoClear;
      if (this.sunDisc) this.sunDisc.value = disc;
      if (hide) hide.visible = hidden;
      undark?.();
    }
    // New materials (a model that swapped in, a new opponent) are caught within half a second
    if (filtered || this.frame % 30 === 0) this.applyTo(this.envTarget?.texture ?? null, envIntensity * PROBE_INTENSITY);
  }

  private filter(): void {
    // Reuses the previous output target (the typings name it a cube target; PMREM takes and returns a 2D one)
    this.envTarget = this.pmrem.fromCubemap(
      this.cubeTarget.texture,
      this.envTarget as unknown as THREE.WebGLCubeRenderTarget | null
    );
  }

  /** Sets (or clears, with null) the reflection map on every car material; cheap when nothing changed */
  private applyTo(tex: THREE.Texture | null, intensity = 1): void {
    for (const root of this.roots) {
      root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
          const std = m as THREE.MeshStandardMaterial;
          if (!std.isMeshStandardMaterial) continue;
          if (std.envMap !== tex) {
            // Owned maps (a mirror's, a material's own) are left alone
            if (std.envMap && !this.assigned.has(std)) continue;
            std.envMap = tex;
            std.needsUpdate = true;
            if (tex) this.assigned.add(std);
            else this.assigned.delete(std);
          }
          if (tex) std.envMapIntensity = probeEnvIntensityFor(std, intensity);
        }
      });
    }
  }

  dispose(): void {
    this.applyTo(null);
    this.roots.clear();
    this.cubeTarget.dispose();
    this.envTarget?.dispose();
    this.pmrem.dispose();
    if (this.msaa) {
      this.msaa.target.dispose();
      this.msaa.copy.geometry.dispose();
      this.msaa.copy.material.dispose();
    }
  }
}
