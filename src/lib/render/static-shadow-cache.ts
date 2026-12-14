import * as THREE from "three";
import type { SunLight } from "three/examples/jsm/lights/SunLight.js";
import { shownInScene, staticShadowFrame, staticShadowRoots } from "./static-shadow-epoch";
import { StaticShadowFits, type FitShadow } from "./static-shadow-fit";

/*
 * The sun's shadow with its static casters cached (WebGL; webgpu/sun-shadow-node.ts does the same on WebGPU).
 *
 * three draws every caster into both cascades of the sun's shadow atlas every frame. Most of them are the circuit:
 * grandstands, barriers, trees, merged per type across the whole circuit, so nearly all of them fall in both cascades.
 * They never move, so this draws them into a cascade only when its fit has to change (static-shadow-fit.ts: a guard
 * band on a fixed texel grid), keeps a copy of that static depth, and each frame restores the copy and draws only the
 * casters that move (the cars) on top of it, with the depth test: the atlas the shaders sample holds the same nearest
 * depth as before, under the held matrices.
 *
 * Which casters are static: the roots in `staticShadowRoots` (the circuit, the flag panels' frames). Every other
 * caster draws every frame. The player's car (`staticShadowFrame.mover`) draws only into the cascades its shadow can
 * reach.
 *
 * The copy lives in a depth renderbuffer the size of the atlas (DEPTH_COMPONENT24: 4 bytes a texel, 32 MB for the
 * 4096 x 2048 atlas, 8 MB at half size), restored by a depth blit per cascade the movers drew into last frame.
 *
 * Only for the pass armed for its camera (`staticShadowFrame.armedFor`: one view, not the mirrors, the probe, a headset
 * or triple screens): any other shadow pass is three's own, after which the next armed one redraws everything.
 */

interface CascadedShadow extends FitShadow {
  map: THREE.WebGLRenderTarget | null;
  getViewportCount(): number;
  getViewport(i: number): THREE.Vector4;
  getCamera(i: number): THREE.OrthographicCamera;
  getFrustum(i: number): THREE.Frustum;
  updateMatrices(light: THREE.Light, viewCamera: THREE.Camera): void;
}

type Face = { cascade: number; static: boolean };

const _rect = new THREE.Vector4();

export class StaticShadowCache {
  private readonly shadow: CascadedShadow;
  private readonly restore: () => void;
  private readonly fits: StaticShadowFits;
  private readonly faces: Face[] = [];
  private readonly staticShown: THREE.Object3D[] = [];
  private readonly proxy = new THREE.Object3D();
  private active = false;
  /** This pass's view camera, and whether its cascades have been fitted yet */
  private passCamera: THREE.Camera | null = null;
  private fitted = false;
  private sceneChildren: THREE.Object3D[] = [];
  private mover: THREE.Object3D | null = null;
  private moverWasVisible = true;
  private moverTouched = false;
  private readonly viewInverse = new THREE.Matrix4();
  private readonly gl: WebGL2RenderingContext;
  private cacheFb: WebGLFramebuffer | null = null;
  private cacheRb: WebGLRenderbuffer | null = null;
  private cacheW = 0;
  private cacheH = 0;
  private lastCalls = 0;
  private faceIndex = -1;
  /** Counters (the perf harness reads them under `?profile`) */
  readonly counts = { plain: 0, restores: 0, saves: 0, staticDraws: 0, moverDraws: 0 };

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly light: SunLight
  ) {
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    const shadow = light.shadow as unknown as CascadedShadow;
    this.shadow = shadow;
    this.fits = new StaticShadowFits(shadow._cameras.length);

    const shadowMap = renderer.shadowMap;
    const ownRender = shadowMap.render;
    const ownClear = renderer.clear;
    const own = {
      count: shadow.getViewportCount.bind(shadow),
      viewport: shadow.getViewport.bind(shadow),
      camera: shadow.getCamera.bind(shadow),
      frustum: shadow.getFrustum.bind(shadow),
      update: shadow.updateMatrices.bind(shadow),
    };
    const cached: typeof ownRender = (lights, scene, camera) => {
      const draws = shadowMap.enabled && (shadowMap.autoUpdate || shadowMap.needsUpdate) && lights.length > 0;
      if (!draws) return ownRender.call(shadowMap, lights, scene, camera);
      const armed = staticShadowFrame.enabled && camera === staticShadowFrame.armedFor && this.light.castShadow && lights.includes(this.light);
      staticShadowFrame.armedFor = null;
      if (!armed) {
        // three's own pass, fitted to this camera: the next cached pass starts over
        this.fits.invalidate();
        this.counts.plain++;
        return ownRender.call(shadowMap, lights, scene, camera);
      }
      this.active = true;
      this.faceIndex = -1;
      this.fitted = false;
      this.passCamera = camera;
      this.mover = staticShadowFrame.mover;
      this.moverTouched = false;
      camera.updateMatrixWorld();
      this.viewInverse.copy(camera.matrixWorld).invert();
      this.sceneChildren = scene.children;
      this.proxy.children = scene.children;
      // The atlas is cleared tile by tile here (three clears the whole of it before the first cascade)
      renderer.clear = function (this: THREE.WebGLRenderer, ...args: Parameters<typeof ownClear>) {
        const shadowRt = (light.shadow as unknown as CascadedShadow).map;
        if (shadowRt && this.getRenderTarget() === shadowRt) return;
        ownClear.apply(this, args);
      };
      try {
        ownRender.call(shadowMap, lights, this.proxy as unknown as THREE.Scene, camera);
        this.endFaces();
      } finally {
        renderer.clear = ownClear;
        this.active = false;
        this.passCamera = null;
        this.proxy.children = [];
        this.sceneChildren = [];
        this.showStatic(true);
        if (this.mover && this.moverTouched) this.mover.visible = this.moverWasVisible;
        this.mover = null;
      }
    };
    shadowMap.render = cached;
    // three reads the cascade count before it fits them (and the lights read it for the shaders: two, outside the pass)
    shadow.getViewportCount = () => {
      if (!this.active) return own.count();
      if (!this.fitted && this.passCamera) {
        own.update(this.light, this.passCamera);
        this.fit();
      }
      return this.faces.length;
    };
    shadow.getViewport = (i: number) => own.viewport(this.active ? this.faces[i].cascade : i);
    shadow.getCamera = (i: number) => (this.active ? this.fits.held[this.faces[i].cascade].camera : own.camera(i));
    shadow.getFrustum = (i: number) => {
      if (!this.active) return own.frustum(i);
      this.beginFace(i);
      return this.fits.held[this.faces[i].cascade].frustum;
    };
    shadow.updateMatrices = (l: THREE.Light, camera: THREE.Camera) => {
      own.update(l, camera);
      if (!this.active) return;
      if (this.fitted) this.fits.apply(shadow);
      else this.fit();
    };
    this.restore = () => {
      if (shadowMap.render === cached) shadowMap.render = ownRender;
      for (const k of ["getViewportCount", "getViewport", "getCamera", "getFrustum", "updateMatrices"]) delete (shadow as unknown as Record<string, unknown>)[k];
    };
  }

  /** Redraw every cascade's static casters on the next cached pass */
  invalidate(): void {
    this.fits.invalidate();
  }

  stats(): Record<string, unknown> {
    return { ...this.fits.stats(), ...this.counts };
  }

  /** The passes this frame: the refitted cascades' static casters, then every cascade's movers */
  private fit(): void {
    this.fitted = true;
    this.faces.length = 0;
    const map = this.shadow.map;
    if (!map) return;
    const count = this.fits.held.length;
    this.fits.update(this.shadow, this.light, map.width, map.height, count);
    for (let c = 0; c < count; c++) if (this.fits.held[c].refit) this.faces.push({ cascade: c, static: true });
    for (let c = 0; c < count; c++) this.faces.push({ cascade: c, static: false });
  }

  private showStatic(show: boolean): void {
    if (show) {
      for (const root of this.staticShown) root.visible = true;
      this.staticShown.length = 0;
      return;
    }
    for (const root of staticShadowRoots) {
      if (!root.visible) continue;
      root.visible = false;
      this.staticShown.push(root);
    }
  }

  /** Before cascade face `i` is drawn (the atlas is bound and its viewport set) */
  private beginFace(i: number): void {
    const calls = this.renderer.info.render.calls;
    if (this.faceIndex >= 0) this.closeFace(calls);
    this.faceIndex = i;
    this.lastCalls = calls;
    const face = this.faces[i];
    if (i === 0) this.prepareTiles();
    if (face.static) {
      this.proxy.children = this.staticList();
      return;
    }
    // The first movers' face: the static depth just drawn is saved, the static casters leave the pass
    if (i === 0 || this.faces[i - 1].static) {
      for (let c = 0; c < this.fits.held.length; c++) if (this.fits.held[c].refit) this.copyTile(c, false);
      this.proxy.children = this.sceneChildren;
      this.showStatic(false);
    }
    const mover = this.mover;
    if (mover) {
      if (!this.moverTouched) {
        this.moverWasVisible = mover.visible;
        this.moverTouched = true;
      }
      mover.visible = this.moverWasVisible && this.fits.reaches(mover, this.viewInverse, this.shadow._cascadeData[face.cascade], face.cascade);
    }
  }

  private closeFace(calls: number): void {
    const face = this.faces[this.faceIndex];
    const drawn = calls - this.lastCalls;
    if (face.static) this.counts.staticDraws += drawn;
    else {
      this.counts.moverDraws += drawn;
      this.fits.held[face.cascade].dirty = drawn > 0;
    }
  }

  private endFaces(): void {
    if (this.faceIndex >= 0) this.closeFace(this.renderer.info.render.calls);
    this.faceIndex = -1;
  }

  /** The static roots to draw (shown, with every parent shown) */
  private staticList(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    for (const root of staticShadowRoots) if (shownInScene(root)) out.push(root);
    return out;
  }

  /** Before the first face: refitted tiles cleared, tiles the movers drew into restored from the copy */
  private prepareTiles(): void {
    this.ensureCache();
    const state = this.renderer.state;
    for (let c = 0; c < this.fits.held.length; c++) {
      const h = this.fits.held[c];
      if (h.refit) {
        this.tileRect(c, _rect);
        state.setScissorTest(true);
        state.scissor(_rect);
        // (the far plane: three turns it round for a reversed depth buffer)
        state.buffers.depth.setClear(1);
        state.buffers.depth.setMask(true);
        this.gl.clear(this.gl.DEPTH_BUFFER_BIT);
        state.setScissorTest(false);
        h.dirty = false;
      } else if (h.dirty) {
        this.copyTile(c, true);
        h.dirty = false;
      }
    }
  }

  /** The copy, as large as the atlas (allocated again with it; the fits refit every cascade when the map changes size) */
  private ensureCache(): void {
    const map = this.shadow.map!;
    if (this.cacheFb && this.cacheW === map.width && this.cacheH === map.height) return;
    const gl = this.gl;
    this.freeCache();
    this.cacheRb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.cacheRb);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, map.width, map.height);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    this.cacheFb = gl.createFramebuffer();
    const state = this.renderer.state;
    state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.cacheFb);
    gl.framebufferRenderbuffer(gl.DRAW_FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.cacheRb);
    state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.atlasFb());
    this.cacheW = map.width;
    this.cacheH = map.height;
  }

  private atlasFb(): WebGLFramebuffer | null {
    const props = (this.renderer as unknown as { properties: { get(o: object): { __webglFramebuffer?: WebGLFramebuffer } } }).properties;
    return props.get(this.shadow.map!).__webglFramebuffer ?? null;
  }

  /** One cascade's tile: copy -> atlas (`restore`) or atlas -> copy */
  private copyTile(c: number, restore: boolean): void {
    const gl = this.gl;
    const state = this.renderer.state;
    const atlas = this.atlasFb();
    if (!atlas || !this.cacheFb) return;
    this.tileRect(c, _rect);
    const x0 = _rect.x;
    const y0 = _rect.y;
    const x1 = x0 + _rect.z;
    const y1 = y0 + _rect.w;
    state.setScissorTest(false);
    state.bindFramebuffer(gl.READ_FRAMEBUFFER, restore ? this.cacheFb : atlas);
    state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, restore ? atlas : this.cacheFb);
    gl.blitFramebuffer(x0, y0, x1, y1, x0, y0, x1, y1, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    state.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, atlas);
    if (restore) this.counts.restores++;
    else this.counts.saves++;
  }

  /** Cascade `c`'s tile of the atlas, in texels */
  private tileRect(c: number, out: THREE.Vector4): THREE.Vector4 {
    const w = this.shadow.mapSize.x;
    const h = this.shadow.mapSize.y;
    return out.set(c * w, 0, w, h);
  }

  private freeCache(): void {
    const gl = this.gl;
    if (this.cacheFb) gl.deleteFramebuffer(this.cacheFb);
    if (this.cacheRb) gl.deleteRenderbuffer(this.cacheRb);
    this.cacheFb = null;
    this.cacheRb = null;
    this.cacheW = 0;
    this.cacheH = 0;
    this.fits.invalidate();
  }

  dispose(): void {
    this.restore();
    this.freeCache();
  }
}
