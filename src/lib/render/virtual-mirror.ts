import * as THREE from "three";
import { ShadowHold } from "./shadow-hold";
import { precompile } from "./compile-queue";
import { darkenForOffscreen } from "./offscreen-lights";

/**
 * Virtual rear-view mirror: a top-centre strip on screen showing the road behind, for the views where the car's own
 * wing mirrors are not in shot (TV pod, bumper / nose, shoulder, and the cockpit of cars without working mirrors).
 *
 * A rear-facing camera on the chassis (roof height, the car's own model hidden) renders into a 640x160 half-float
 * target (every second frame, or every frame at a low frame rate: `MirrorClock`). After the main post-processed frame, one screen quad draws that image into a rounded
 * rectangle through renderer.toneMapping (GT7 via CustomToneMapping) and the sRGB output transform, so it matches the main image. The quad
 * mirrors the image horizontally: a camera looking backwards has screen-right = the car's left, a mirror shows the
 * car's left on the left.
 */

const RT_W = 640;
const RT_H = 160;
const ASPECT = RT_W / RT_H;
export const VIRTUAL_MIRROR_FAR_M = 300;
export const VIRTUAL_MIRROR_HALF_FAR_M = 150;
/** Horizontal field of view of the mirror (deg) */
const H_FOV_DEG = 64;
const V_FOV_DEG = (2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(H_FOV_DEG / 2)) / ASPECT) * 180) / Math.PI;
/** Camera in the chassis frame: over the roll hoop, a little behind the driver */
const EYE = new THREE.Vector3(0, 1.08, -0.35);
/** Tilted slightly down so the road fills the lower half */
const PITCH_RAD = -0.035;

/** Where the mirror sits on screen (CSS px from the top-left), shared with the HUD so it can make room */
export function virtualMirrorRect(viewW: number, _viewH: number): { x: number; y: number; w: number; h: number } {
  const w = Math.round(Math.min(460, Math.max(260, viewW * 0.26)));
  const h = Math.round(w / ASPECT);
  return { x: Math.round((viewW - w) / 2), y: 12, w, h };
}

const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const FRAG = /* glsl */ `
uniform sampler2D map;
uniform vec2 sizePx;
uniform float radiusPx;
varying vec2 vUv;

float roundedBox(vec2 p, vec2 halfSize, float r) {
  vec2 q = abs(p) - halfSize + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

void main() {
  vec2 p = (vUv - 0.5) * sizePx;
  float d = roundedBox(p, sizePx * 0.5, radiusPx);
  if (d > 0.5) discard;
  // Mirror image: flip horizontally
  vec3 scene = texture2D(map, vec2(1.0 - vUv.x, vUv.y)).rgb;
  // A thin dark bezel with a light inner edge, faded at the very rim for anti-aliasing
  float rim = smoothstep(-3.0, -1.5, d);
  float edge = smoothstep(-4.5, -3.0, d) * (1.0 - rim);
  vec3 col = mix(scene, vec3(0.006), rim);
  col = mix(col, vec3(0.6), edge * 0.25);
  gl_FragColor = vec4(col, 1.0 - smoothstep(-0.5, 0.5, d));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** The composite's values, shared by its GLSL and its WebGPU twin */
export interface VirtualMirrorUniforms {
  sizePx: { value: THREE.Vector2 };
  radiusPx: { value: number };
}

/**
 * The WebGPU side (the session's WebGPU kit, webgpu/mirrors.ts): the on-screen composite as a node material that does its
 * own GT7 tone mapping and sRGB, drawn with the renderer's output transform off
 */
export interface VirtualMirrorGpu {
  createComposite(map: THREE.Texture, uniforms: VirtualMirrorUniforms): THREE.Material;
}

export class VirtualMirror {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly rt: THREE.RenderTarget;
  private readonly cam: THREE.PerspectiveCamera;
  private readonly quadScene = new THREE.Scene();
  private readonly quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly material: THREE.Material;
  private readonly uniforms: VirtualMirrorUniforms = { sizePx: { value: new THREE.Vector2(1, 1) }, radiusPx: { value: 14 } };
  private readonly quad: THREE.Mesh;
  private active = false;
  private renderNext = false;
  private farM = VIRTUAL_MIRROR_FAR_M;
  private resScale = 1;

  private readonly pos = new THREE.Vector3();
  private readonly quat = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3();
  private readonly pitch = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), PITCH_RAD);
  private readonly prevViewport = new THREE.Vector4();
  private readonly prevScissor = new THREE.Vector4();
  private readonly size = new THREE.Vector2();
  private readonly shadows = new ShadowHold();
  /** WebGPU: the reflection probe's cull of the circuit's merged meshes (probe-reach.ts), see `setReach` */
  private reach: { hideOutside(camera: THREE.Camera): void; restore(): void } | null = null;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    /** On the WebGPU renderer: its composite (the session's WebGPU kit) */
    private readonly gpu?: VirtualMirrorGpu
  ) {
    this.renderer = renderer;
    this.scene = scene;
    const rtOptions = { type: THREE.HalfFloatType, samples: 0, depthBuffer: true };
    this.rt = gpu ? new THREE.RenderTarget(RT_W, RT_H, rtOptions) : new THREE.WebGLRenderTarget(RT_W, RT_H, rtOptions);
    this.cam = new THREE.PerspectiveCamera(V_FOV_DEG, ASPECT, 0.3, 300);
    this.material = gpu
      ? gpu.createComposite(this.rt.texture, this.uniforms)
      : new THREE.ShaderMaterial({
          uniforms: { map: { value: this.rt.texture }, ...this.uniforms },
          vertexShader: VERT,
          fragmentShader: FRAG,
          transparent: true,
          depthTest: false,
          depthWrite: false,
        });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
  }

  get shown(): boolean {
    return this.active;
  }

  /** Adjust rear-view far plane and render-target scale (auto-quality `mirrors` rung; no shader recompile) */
  setBudget(farM: number, resScale = 1): void {
    if (farM !== this.farM) {
      this.farM = farM;
      this.cam.far = farM;
      this.cam.updateProjectionMatrix();
    }
    if (resScale !== this.resScale) {
      this.resScale = resScale;
      this.rt.setSize(Math.max(160, Math.round(RT_W * resScale)), Math.max(40, Math.round(RT_H * resScale)));
      this.renderNext = true;
    }
  }

  /**
   * WebGPU: the rear view leaves out the circuit meshes with nothing inside its view (each merged mesh spans the lap and
   * passes the frustum test); the GPU would have clipped them, so the picture is the same
   */
  setReach(reach: { hideOutside(camera: THREE.Camera): void; restore(): void } | null): void {
    this.reach = reach;
  }

  /**
   * Before the main render: refresh the rear view when the mirror is on and `refresh` says this frame does
   * (`MirrorClock`). `hide` is the player's car, kept out of its own mirror.
   */
  update(refresh: boolean, enabled: boolean, chassis: THREE.Object3D, hide: THREE.Object3D): void {
    if (enabled !== this.active) {
      this.active = enabled;
      this.renderNext = enabled;
    }
    if (!enabled) return;
    if (!this.renderNext && !refresh) return;
    this.renderNext = false;

    chassis.updateWorldMatrix(true, false);
    chassis.matrixWorld.decompose(this.pos, this.quat, this.scale);
    // The chassis' +Z is the nose, so a camera with its orientation looks backwards (cameras look down -Z)
    this.cam.position.copy(EYE).applyMatrix4(chassis.matrixWorld);
    this.cam.quaternion.copy(this.quat).multiply(this.pitch);
    this.cam.updateMatrixWorld(true);

    const r = this.renderer;
    const prevTarget = r.getRenderTarget();
    const prevAutoMatrices = this.scene.matrixWorldAutoUpdate;
    const visible = hide.visible;
    hide.visible = false;
    const undark = darkenForOffscreen();
    this.shadows.hold(r, this.scene);
    // Restored even if the render throws, or the player's car would stay hidden
    try {
      // On WebGL, skip walking the scene graph a second time (main render updates matrices every frame, same as CarReflectionProbe)
      if (!this.gpu) this.scene.matrixWorldAutoUpdate = false;
      r.setRenderTarget(this.rt as THREE.WebGLRenderTarget);
      r.clear();
      this.reach?.hideOutside(this.cam);
      r.render(this.scene, this.cam);
    } finally {
      this.scene.matrixWorldAutoUpdate = prevAutoMatrices;
      this.reach?.restore();
      r.setRenderTarget(prevTarget);
      this.shadows.release(r);
      hide.visible = visible;
      undark();
    }
  }

  /**
   * After the main render: draw the mirror over the frame (default framebuffer), top centre of the canvas or of
   * `frame` (CSS px across the canvas: the centre screen of three)
   */
  draw(frame?: { x: number; w: number }): void {
    if (!this.active) return;
    const r = this.renderer;
    r.getSize(this.size);
    const rect = virtualMirrorRect(frame?.w ?? this.size.x, this.size.y);
    if (frame) rect.x += frame.x;
    this.uniforms.sizePx.value.set(rect.w, rect.h);
    r.getViewport(this.prevViewport);
    r.getScissor(this.prevScissor);
    const prevScissorTest = r.getScissorTest();
    const prevAutoClear = r.autoClear;
    const prevTarget = r.getRenderTarget();
    r.setRenderTarget(null);
    r.autoClear = false;
    // WebGLRenderer's viewport origin is the bottom-left corner; the WebGPU renderer's the top-left, on both its backends
    const topLeft = Boolean(this.gpu);
    const y = topLeft ? rect.y : this.size.y - rect.y - rect.h;
    r.setViewport(rect.x, y, rect.w, rect.h);
    r.setScissor(rect.x, y, rect.w, rect.h);
    r.setScissorTest(true);
    // WebGPU: the composite does its own GT7 tone mapping and sRGB. With the renderer's output transform on, three would draw it
    // through a target of its own and an output pass over the whole canvas
    const toneMapping = r.toneMapping;
    const outputColorSpace = r.outputColorSpace;
    if (this.gpu) {
      r.toneMapping = THREE.NoToneMapping;
      r.outputColorSpace = THREE.ColorManagement.workingColorSpace;
    }
    try {
      r.render(this.quadScene, this.quadCam);
    } finally {
      r.toneMapping = toneMapping;
      r.outputColorSpace = outputColorSpace;
    }
    r.setScissorTest(prevScissorTest);
    r.setScissor(this.prevScissor);
    r.setViewport(this.prevViewport);
    r.autoClear = prevAutoClear;
    r.setRenderTarget(prevTarget);
  }

  /**
   * WebGPU: queues the pipelines the rear view draws the scene with (its half-float target; the wing mirrors' and the
   * probe's targets share its formats, so this covers theirs too), and the composite's. WebGL: the composite's program
   * (drawn onto the canvas, with the renderer's output transform), which linked on the race's first frame otherwise; the
   * scene's programs for a half-float target are the main view's
   */
  prewarm(hooks?: { prepare?: () => void; restore?: () => void; hold?: boolean; skip?: () => boolean }, root?: THREE.Object3D): Promise<void> {
    if (!this.gpu) {
      const r = this.renderer;
      const prevTarget = r.getRenderTarget();
      r.setRenderTarget(null);
      try {
        r.compile(this.quadScene, this.quadCam);
      } finally {
        r.setRenderTarget(prevTarget);
      }
      return Promise.resolve();
    }
    const r = this.renderer;
    const toneMapping = r.toneMapping;
    const outputColorSpace = r.outputColorSpace;
    const jobs: Promise<unknown>[] = [
      // `root`: only that part of the scene (its lights and environment from the scene)
      root
        ? precompile(r, root, this.cam, this.rt, hooks, "precompile off-screen views (part)", this.scene as THREE.Scene)
        : precompile(r, this.scene, this.cam, this.rt, hooks, "precompile off-screen views"),
    ];
    if (!root) {
      jobs.push(
        precompile(r, this.quadScene, this.quadCam, null, {
          prepare: () => {
            r.toneMapping = THREE.NoToneMapping;
            r.outputColorSpace = THREE.ColorManagement.workingColorSpace;
          },
          restore: () => {
            r.toneMapping = toneMapping;
            r.outputColorSpace = outputColorSpace;
          },
          // (a job that lets the frames draw keeps them drawing: a holding one waiting behind it holds the picture)
          hold: hooks?.hold,
          skip: hooks?.skip,
        }, "precompile HUD mirror")
      );
    }
    return Promise.all(jobs).then(() => undefined);
  }

  dispose(): void {
    this.rt.dispose();
    this.material.dispose();
    this.quad.geometry.dispose();
    this.active = false;
  }
}
