import * as THREE from "three";
import type { PadLike } from "@/lib/input/device-input";
import { HeadsetShaderPrep } from "./headset-shaders";
import { reverseXrDepth } from "./reversed-depth";
import { preparingModel, VrHud, type VrHudModel } from "./vr-hud";
import { HeadsetButtons, type VrPauseInput, XrPadMapper } from "./xr-pad";

/**
 * The headset: its session, the seat it puts the player in, the HUD panel, the hand controllers as a pad, and the frame.
 *
 * - Seat: a rig at the driver's eye point of the car (the cockpit camera, without the shake or the model's pitch), with
 *   the headset's own pose on top. The reference space is "local", the seated one; the head is put on the eye point
 *   and facing the car's nose when the session starts, when the headset recentres itself, and when the player asks.
 *   Only the heading is taken from the head: the horizon stays level whatever the head's tilt was (osgXR's recentre).
 * - Frame: drawn straight into the headset's eye buffers. The post-processing composer cannot draw per eye (pmndrs
 *   postprocessing has no XR support), so the headset gets the scene with three's CustomToneMapping (GT7).
 * - Rate and load on standalone headsets: 72 Hz where offered (Quest 2 starts at 90), medium foveation (three's
 *   default is the strongest), and the player's render resolution as the eye buffers' scale.
 * - First frames: the scene's programs for the eye buffers compile in the background while the headset shows only the
 *   HUD's "getting ready" panel (headset-shaders.ts); the headset's buttons do not drive on meanwhile.
 * - Eye buffers on a PC: an XRWebGLLayer (see withoutProjectionLayers); a standalone headset's browser keeps three's
 *   choice, a WebXR Layers projection layer.
 */

export type VrUnavailable = "unsupported" | "refused";

export interface VrPresenterOptions {
  /** A standalone headset's browser (headset.ts): the lighter rate and foveation */
  standalone: boolean;
  /** Layers the view camera draws besides the default one (the cockpit detail, the driving aids) */
  viewLayers: readonly number[];
  /** The layer of the HUD panel: only this camera draws it */
  hudLayer: number;
  onPresenting(on: boolean): void;
  /** The headset was taken off, its system menu opened or the session ended: the drive should wait */
  onInterrupted(): void;
}

/** How long the HUD says how to pause after the headset goes on (ms) */
const PAUSE_HINT_MS = 10_000;
/** The headset's own refresh on a standalone headset, when it offers it */
const STANDALONE_RATE_HZ = 72;
/** Foveation 0..1 on a standalone headset: Meta notes the strongest is visible, three defaults to it */
const STANDALONE_FOVEATION = 0.5;

/**
 * Runs `setUp` with three seeing no WebXR Layers, so that it draws into an XRWebGLLayer.
 *
 * three r187 draws into a projection layer wherever XRWebGLBinding has createProjectionLayer, without asking the
 * session for the "layers" feature. Chrome has had the method since 147 (and behind #webxr-projection-layers before),
 * and its projection layers on the PC's OpenXR runtimes (SteamVR, the headsets' PC apps) are newer than its
 * XRWebGLLayer, which every PC runtime has driven since WebXR shipped. The game uses nothing layers add. three decides
 * once, in setSession, after makeXRCompatible: the method is hidden from the prototype for that call and put back after.
 */
export async function withoutProjectionLayers<T>(setUp: () => Promise<T>): Promise<T> {
  const proto = (globalThis as { XRWebGLBinding?: { prototype: object } }).XRWebGLBinding?.prototype;
  const method = proto ? Object.getOwnPropertyDescriptor(proto, "createProjectionLayer") : undefined;
  if (!proto || !method?.configurable) return setUp();
  delete (proto as { createProjectionLayer?: unknown }).createProjectionLayer;
  try {
    return await setUp();
  } finally {
    Object.defineProperty(proto, "createProjectionLayer", method);
  }
}

export class VrPresenter {
  readonly rig = new THREE.Group();
  readonly camera = new THREE.PerspectiveCamera(70, 1, 0.05, 5500);
  private hud: VrHud | null = null;
  private readonly padMapper = new XrPadMapper();
  private session: XRSession | null = null;
  private baseSpace: XRReferenceSpace | null = null;
  private recenterPending = false;
  private requesting = false;
  private disposed = false;
  private endTimer: ReturnType<typeof setTimeout> | null = null;
  private pad: PadLike | null = null;
  private readonly buttons = new HeadsetButtons();
  /** When the headset first showed the scene (performance.now()): the HUD says how to pause for a while after */
  private startedAtMs = -Infinity;
  /**
   * The scene's programs for the eye buffers while they compile (headset-shaders.ts), null once the scene shows. The
   * first headset frame draws the panel alone ("first": its own program the only one compiled while the page waits)
   */
  private shaders: HeadsetShaderPrep | "first" | null = null;
  /** When the session was set up (performance.now()), for the log */
  private requestedAtMs = 0;
  /** The layers the headset camera draws once the scene is ready (the panel's alone before) */
  private readonly viewLayersMask: number;
  private readonly onReset = () => {
    this.recenterPending = true;
  };
  private readonly onVisibility = () => {
    if (this.session && this.session.visibilityState !== "visible") this.options.onInterrupted();
  };
  private readonly onEnd = () => {
    this.session?.removeEventListener("visibilitychange", this.onVisibility);
    this.baseSpace?.removeEventListener("reset", this.onReset);
    this.session = null;
    this.baseSpace = null;
    this.pad = null;
    this.shaders = null;
    if (this.hud) this.hud.visible = false;
    if (this.disposed) return;
    if (this.endTimer !== null) clearTimeout(this.endTimer);
    // After three's own handler of the same event, which gives the page its renderer state back
    this.endTimer = setTimeout(() => {
      this.endTimer = null;
      if (this.disposed) return;
      this.options.onPresenting(false);
      this.options.onInterrupted();
    }, 0);
  };

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly options: VrPresenterOptions
  ) {
    for (const layer of options.viewLayers) this.camera.layers.enable(layer);
    this.camera.layers.enable(options.hudLayer);
    this.viewLayersMask = this.camera.layers.mask;
    this.rig.add(this.camera);
    // The frame loop places the rig first, then updates the headset camera from it and reverses its depth
    renderer.xr.cameraAutoUpdate = false;
  }

  private ensureHud(): VrHud {
    if (!this.hud) {
      this.hud = new VrHud(this.options.hudLayer);
      this.hud.visible = false;
      this.rig.add(this.hud.root);
    }
    return this.hud;
  }

  get presenting(): boolean {
    return this.session !== null && this.renderer.xr.isPresenting;
  }

  get busy(): boolean {
    return this.requesting || this.session !== null;
  }

  /** Asks the headset for a session (from a click: browsers refuse one without the player's gesture) */
  async enter(renderScale: number): Promise<VrUnavailable | null> {
    if (this.disposed) return "refused";
    const xr = (navigator as Navigator & { xr?: XRSystem }).xr;
    if (!xr) return "unsupported";
    if (this.busy) return null;
    this.requesting = true;
    let session: XRSession | null = null;
    try {
      session = await xr.requestSession("immersive-vr");
      if (this.disposed) {
        void session.end().catch(() => {});
        return "refused";
      }
      const s = session;
      this.renderer.xr.setReferenceSpaceType("local");
      this.renderer.xr.setFramebufferScaleFactor(THREE.MathUtils.clamp(renderScale, 0.5, 1));
      s.addEventListener("end", this.onEnd, { once: true });
      const setUp = () => this.renderer.xr.setSession(s);
      try {
        await (this.options.standalone ? setUp() : withoutProjectionLayers(setUp));
      } catch (reason) {
        // The eye buffers could not be set up (a projection layer refused, say): once more on an XRWebGLLayer, in the
        // same session (three adds its listeners once, and makes the context XR compatible once)
        if (this.disposed || !this.options.standalone || this.renderer.xr.getSession() !== s) throw reason;
        console.warn("[vr] the headset's projection layer did not start: trying its WebGL layer", reason);
        await withoutProjectionLayers(setUp);
      }
      if (this.disposed) {
        s.removeEventListener("end", this.onEnd);
        void s.end().catch(() => {});
        return "refused";
      }
      // Ended while it was being set up
      if (!this.renderer.xr.isPresenting) return "refused";
      this.session = s;
      this.baseSpace = this.renderer.xr.getReferenceSpace();
      this.baseSpace?.addEventListener("reset", this.onReset);
      s.addEventListener("visibilitychange", this.onVisibility);
      this.recenterPending = true;
      this.startedAtMs = Infinity;
      this.shaders = "first";
      this.requestedAtMs = performance.now();
      this.buttons.reset();
      if (this.options.standalone) {
        this.renderer.xr.setFoveation(STANDALONE_FOVEATION);
        const rates = s.supportedFrameRates;
        if (rates && Array.from(rates).includes(STANDALONE_RATE_HZ)) {
          void s.updateTargetFrameRate?.(STANDALONE_RATE_HZ).catch(() => {});
        }
      }
      const hud = this.ensureHud();
      hud.visible = true;
      this.options.onPresenting(true);
      return null;
    } catch (reason) {
      if (!this.disposed) console.warn("[vr] the headset session did not start", reason);
      if (session && !this.session) {
        session.removeEventListener("end", this.onEnd);
        void session.end().catch(() => {});
      }
      return "refused";
    } finally {
      this.requesting = false;
    }
  }

  /** The first seconds in the headset, when the HUD says how to pause */
  showingPauseHint(nowMs: number): boolean {
    return nowMs >= this.startedAtMs && nowMs - this.startedAtMs < PAUSE_HINT_MS;
  }

  /** The headset shows its "getting ready" panel while the scene's programs compile */
  get preparing(): boolean {
    return this.session !== null && this.shaders !== null;
  }

  exit(): void {
    void this.session?.end().catch(() => {});
  }

  /** Puts the head back on the driver's eye point, facing the nose (done in the next headset frame) */
  recenter(): void {
    if (this.session) this.recenterPending = true;
  }

  /**
   * The controllers as a standard pad for this frame, read once at the top of the frame (null outside the headset or
   * with no controller). The drive reads it with the other pads.
   */
  readPad(): PadLike | null {
    this.pad = this.session && this.presenting ? this.padMapper.read(this.session.inputSources) : null;
    return this.pad;
  }

  /**
   * The headset's own buttons this frame: the long B that pauses, and the paused panel's A / B / Y, which a pad
   * plugged in (`pads`, the controllers' own left out) can press too
   */
  pauseInput(nowMs: number, paused: boolean, pads: readonly PadLike[] = []): VrPauseInput {
    const input = this.buttons.read(this.pad, nowMs, paused, pads);
    // Nothing of the circuit shows yet: the car is not handed back until it does
    return this.preparing ? { ...input, resume: false } : input;
  }

  /**
   * One headset frame: the rig on the eye point, the HUD's page, then the scene for both eyes. Runs inside the
   * headset's frame callback (renderer.setAnimationLoop), where the session's pose for this frame is known.
   */
  render(scene: THREE.Scene, eyePosition: THREE.Vector3, eyeQuaternion: THREE.Quaternion, hud: VrHudModel, nowMs: number): void {
    const xr = this.renderer.xr;
    this.rig.position.copy(eyePosition);
    this.rig.quaternion.copy(eyeQuaternion);
    this.rig.updateMatrixWorld(true);
    if (this.recenterPending) this.tryRecenter();
    const preparing = this.prepareShaders(scene, nowMs);
    const shaders = this.shaders;
    this.hud?.update(preparing ? preparingModel(shaders instanceof HeadsetShaderPrep ? shaders.progress : null) : hud, nowMs);
    // Until the scene's programs are ready the eyes see the panel alone (and nothing that casts a shadow)
    this.camera.layers.mask = preparing ? 1 << this.options.hudLayer : this.viewLayersMask;
    xr.updateCamera(this.camera);
    const eyes = xr.getCamera();
    // The eyes have no parent: three sets their world matrices from the rig itself, and anything that asks one for its
    // world position (the physical sky's material does, per draw) would rebuild it without the rig, at the world's
    // origin, for every draw after. Kept as three set them for the frame
    eyes.matrixWorldAutoUpdate = false;
    for (const eye of eyes.cameras) eye.matrixWorldAutoUpdate = false;
    const reversedDepth =
      (this.renderer as { reversedDepthBuffer?: boolean }).reversedDepthBuffer ??
      this.renderer.state?.buffers.depth.getReversed() ??
      false;
    if (reversedDepth) reverseXrDepth(eyes, this.camera.far);
    // The composer turns the renderer's own clear off (it clears its targets itself): the eye buffers keep last frame's
    // depth otherwise, and under the reversed depth buffer nothing passes the test against it
    const autoClear = this.renderer.autoClear;
    this.renderer.autoClear = true;
    try {
      this.renderer.render(scene, this.camera);
    } finally {
      this.renderer.autoClear = autoClear;
      this.camera.layers.mask = this.viewLayersMask;
    }
  }

  /** The scene's programs for the eye buffers, a step a frame: true while the panel shows alone */
  private prepareShaders(scene: THREE.Scene, nowMs: number): boolean {
    const shaders = this.shaders;
    if (shaders === null) return false;
    if (shaders === "first") {
      this.shaders = new HeadsetShaderPrep(this.renderer, scene);
      return true;
    }
    // Inside the headset frame the eye buffers are the render target: compile() picks their variants. The camera draws
    // the scene's layers here (the panel alone is set after), so the lights and shadows are the scene's
    this.camera.layers.mask = this.viewLayersMask;
    try {
      if (!shaders.step(this.camera, nowMs)) return true;
      const { made, ready } = shaders.programs;
      console.info(`[vr] ${ready}/${made} programs ready for the headset in ${(nowMs - this.requestedAtMs).toFixed(0)} ms`);
    } catch (reason) {
      console.warn("[vr] the headset's programs could not be compiled ahead (the first frames compile them)", reason);
    }
    this.shaders = null;
    this.startedAtMs = nowMs;
    return false;
  }

  private tryRecenter(): void {
    const frame = this.renderer.xr.getFrame();
    const base = this.baseSpace;
    if (!frame || !base) return;
    const pose = frame.getViewerPose(base);
    if (!pose) return;
    const p = pose.transform.position;
    const o = pose.transform.orientation;
    // The heading alone: the direction the head looks, flattened, as a turn about the vertical
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion(o.x, o.y, o.z, o.w));
    const yaw = Math.hypot(forward.x, forward.z) > 1e-4 ? Math.atan2(-forward.x, -forward.z) : 0;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    // The new space's origin at the head: the head is then on the rig's origin, the eye point, looking ahead
    const offset = base.getOffsetReferenceSpace(new XRRigidTransform({ x: p.x, y: p.y, z: p.z }, { x: q.x, y: q.y, z: q.z, w: q.w }));
    this.renderer.xr.setReferenceSpace(offset);
    this.recenterPending = false;
  }

  dispose(): void {
    this.disposed = true;
    if (this.endTimer !== null) {
      clearTimeout(this.endTimer);
      this.endTimer = null;
    }
    const session = this.session;
    session?.removeEventListener("end", this.onEnd);
    session?.removeEventListener("visibilitychange", this.onVisibility);
    this.baseSpace?.removeEventListener("reset", this.onReset);
    this.session = null;
    this.baseSpace = null;
    this.pad = null;
    this.shaders = null;
    if (session) void session.end().catch(() => {});
    this.rig.removeFromParent();
    this.hud?.dispose();
    this.hud = null;
  }
}
