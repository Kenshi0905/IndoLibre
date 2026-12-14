import * as THREE from "three";
import { staticRootsSignature, staticShadowEpoch, takeChangedBoxes } from "./static-shadow-epoch";

/*
 * The held cascade fits behind the sun's cached static shadows, on either renderer (static-shadow-cache.ts on WebGL,
 * webgpu/sun-shadow-node.ts on WebGPU).
 *
 * For a cascade's static casters to be drawn once and kept over many frames, each cascade is fitted with a guard
 * band: its square is a few per cent wider than the view slice needs (`GUARD`: texels that much larger) and reaches
 * further along the light, and it stays where it is, snapped to its texel grid, until the view slice leaves the band.
 * Then it is refitted with the same size on the same grid, so the static shadows never swim. A cascade is also
 * refitted when the sun has moved enough to shift a 15 m caster's shadow by a texel, when the map, its filter or the
 * cascade's size changes, when the static casters change (static-shadow-epoch.ts) and at least every `MAX_AGE_MS`
 * as a net for anything missed (a texture arriving late).
 */

/** Per cascade: how much wider than the view slice its square is (the texels grow by as much) */
const GUARD = [0.06, 0.1, 0.1, 0.1];
/** Extra reach of a cascade's depth range below the lowest point of its view slice (m), plus GUARD x radius */
const DEPTH_PAD_M = 6;
/** Above the highest point the camera can see: the fit already reaches one shadow range above it */
const CEILING_PAD_M = 40;
/** The fit's ceiling may sink by this much before casters above the view could be cut off (m) */
const CEILING_SLACK_M = 120;
/** The view slice's radius may change by this share before the cascade is resized (the guard band absorbs it) */
const RADIUS_TOLERANCE = 0.03;
/** Redraw the static casters at least this often (ms); each further cascade a little later, so they don't all at once */
const MAX_AGE_MS = 500;
const AGE_STAGGER = 0.17;
/** The sun moved far enough to shift this tall a caster's shadow by `SUN_SHIFT_TEXELS` of a cascade */
const SUN_REF_HEIGHT_M = 15;
const SUN_SHIFT_TEXELS = 1;
const MIN_SIN_ELEVATION = Math.sin(THREE.MathUtils.degToRad(3));
/** A car's shadow reaches (its height + its radius) / tan(sun elevation) from its centre, up to the cap */
const MOVER_HEIGHT_M = 1.4;
const MOVER_RADIUS_M = 3;
const MOVER_MIN_TAN = Math.tan(THREE.MathUtils.degToRad(4));
const MOVER_MAX_REACH_M = 150;

/** The cascaded shadow's parts the fits read and write (three's SunLightShadow, WebGPU's SunLightShadowN) */
export interface FitShadow {
  mapSize: THREE.Vector2;
  _updateMatrix(camera: THREE.Camera, matrix: THREE.Matrix4, frustum: THREE.Frustum, viewport: THREE.Vector4): void;
  _cascadeData: THREE.Vector4[];
  _matrices: THREE.Matrix4[];
  _frustums: THREE.Frustum[];
  _cameras: THREE.OrthographicCamera[];
  _viewports: THREE.Vector4[];
}

/** A cascade's fit as last drawn, with what it was drawn under */
export class HeldFit {
  valid = false;
  /** Refitted this frame: its static casters are drawn again */
  refit = false;
  readonly camera = new THREE.OrthographicCamera();
  readonly matrix = new THREE.Matrix4();
  readonly frustum = new THREE.Frustum();
  readonly viewport = new THREE.Vector4();
  readonly dir = new THREE.Vector3();
  /** Light-space centre of the square, its ceiling and floor */
  x = 0;
  y = 0;
  ceil = 0;
  floor = 0;
  /** The view slice's radius it was fitted to, and its own (wider) */
  r = 0;
  R = 0;
  at = 0;
  epoch = -1;
  mapW = 0;
  mapH = 0;
  /** The atlas tile holds movers drawn over the static depth (restore it before the next draw) */
  dirty = false;
  /** Static casters it covers changed shape */
  changed = false;
}

const _q = new THREE.Quaternion();
const _ls = new THREE.Vector3();
const _pos = new THREE.Vector3();

export class StaticShadowFits {
  readonly held: HeldFit[] = [];
  /** Toward the sun, as last fitted */
  readonly dir = new THREE.Vector3();
  private signature = "";
  readonly counts = { frames: 0, refits: [] as number[], why: {} as Record<string, number> };

  constructor(capacity: number) {
    for (let i = 0; i < capacity; i++) {
      this.held.push(new HeldFit());
      this.counts.refits.push(0);
    }
  }

  invalidate(): void {
    for (const h of this.held) h.valid = false;
  }

  /**
   * After the shadow fitted its first `count` cascades to the view: each keeps its held fit or is refitted (`refit`),
   * and the shadow's matrices and frusta become the held ones (what the shaders sample)
   */
  update(shadow: FitShadow, light: THREE.Light, mapW: number, mapH: number, count: number): void {
    const now = performance.now();
    const epoch = staticShadowEpoch.value;
    const signature = staticRootsSignature();
    if (signature !== this.signature) {
      this.signature = signature;
      this.invalidate();
    }
    // Scenery that changed its level of detail: the cascades it is in
    takeChangedBoxes((box) => {
      for (const h of this.held) if (h.valid && h.frustum.intersectsBox(box)) h.changed = true;
    });
    const dir = this.dir.setFromMatrixPosition(light.matrixWorld).normalize();
    const sinElevation = Math.max(MIN_SIN_ELEVATION, dir.y);
    for (let c = 0; c < this.held.length; c++) {
      const h = this.held[c];
      h.refit = false;
      if (c >= count) {
        h.valid = false;
        continue;
      }
      const exact = shadow._cameras[c];
      const vp = shadow._viewports[c];
      _q.copy(exact.quaternion).invert();
      _ls.copy(exact.position).applyQuaternion(_q);
      const r = exact.right;
      const ceil = _ls.z;
      const floor = ceil - exact.far;
      const resX = shadow.mapSize.x * vp.z;
      const resY = shadow.mapSize.y * vp.w;
      const texel = (2 * r) / Math.min(resX, resY);
      const sunCos = Math.cos((SUN_SHIFT_TEXELS * texel * sinElevation * sinElevation) / SUN_REF_HEIGHT_M);
      const sameSize = h.mapW === mapW && h.mapH === mapH && h.viewport.equals(vp) && Math.abs(r - h.r) <= r * RADIUS_TOLERANCE;
      const why = !h.valid
        ? "new"
        : h.epoch !== epoch || h.changed
          ? "changed"
          : now - h.at > MAX_AGE_MS * (1 + AGE_STAGGER * c)
            ? "age"
            : !sameSize
              ? "size"
              : h.dir.dot(dir) < sunCos
                ? "sun"
                : Math.hypot(_ls.x - h.x, _ls.y - h.y) + r > h.R
                  ? "slide"
                  : floor < h.floor || ceil > h.ceil + CEILING_SLACK_M
                    ? "depth"
                    : null;
      if (why) {
        this.counts.why[why] = (this.counts.why[why] ?? 0) + 1;
        // Wider by the guard band, on that size's texel grid: the same size and grid every refit while the view's slice
        // keeps its radius (it wavers by millimetres from frame to frame)
        const R = h.valid && sameSize ? h.R : r * (1 + GUARD[Math.min(c, GUARD.length - 1)]);
        const tx = (2 * R) / resX;
        const ty = (2 * R) / resY;
        h.x = Math.round(_ls.x / tx) * tx;
        h.y = Math.round(_ls.y / ty) * ty;
        h.ceil = ceil + CEILING_PAD_M;
        h.floor = floor - DEPTH_PAD_M - (R - r);
        const cam = h.camera;
        cam.position.set(h.x, h.y, h.ceil).applyQuaternion(exact.quaternion);
        cam.quaternion.copy(exact.quaternion);
        cam.left = -R;
        cam.right = R;
        cam.top = R;
        cam.bottom = -R;
        cam.near = exact.near;
        cam.far = h.ceil - h.floor + exact.near;
        cam.coordinateSystem = exact.coordinateSystem;
        (cam as unknown as { _reversedDepth: boolean })._reversedDepth = (exact as unknown as { reversedDepth: boolean }).reversedDepth;
        cam.layers.mask = exact.layers.mask;
        cam.updateProjectionMatrix();
        cam.updateMatrixWorld();
        shadow._updateMatrix(cam, h.matrix, h.frustum, vp);
        if (!(h.valid && sameSize)) h.r = r;
        h.R = R;
        h.dir.copy(dir);
        h.at = now;
        h.epoch = epoch;
        h.mapW = mapW;
        h.mapH = mapH;
        h.viewport.copy(vp);
        h.valid = true;
        h.changed = false;
        h.refit = true;
        this.counts.refits[c]++;
      }
    }
    this.apply(shadow);
    this.counts.frames++;
  }

  /** The shaders sample the held fits */
  apply(shadow: FitShadow): void {
    for (let c = 0; c < this.held.length; c++) {
      const h = this.held[c];
      if (!h.valid) continue;
      shadow._matrices[c].copy(h.matrix);
      shadow._frustums[c].copy(h.frustum);
    }
  }

  /**
   * Whether a car at `root` casts a shadow that can fall in the view depths cascade `c` is sampled over
   * (`viewInverse`: the view camera's inverse world matrix)
   */
  reaches(root: THREE.Object3D, viewInverse: THREE.Matrix4, cascadeData: THREE.Vector4, c: number): boolean {
    const depth = -_pos.setFromMatrixPosition(root.matrixWorld).applyMatrix4(viewInverse).z;
    const d = this.dir;
    const tanElevation = Math.max(MOVER_MIN_TAN, d.y / Math.max(1e-3, Math.hypot(d.x, d.z)));
    const reach = MOVER_RADIUS_M + Math.min(MOVER_MAX_REACH_M, (MOVER_HEIGHT_M + MOVER_RADIUS_M) / tanElevation);
    const begin = c === 0 ? -Infinity : cascadeData.x;
    return depth + reach >= begin && depth - reach <= cascadeData.y;
  }

  stats(): Record<string, unknown> {
    return { frames: this.counts.frames, refits: [...this.counts.refits], why: { ...this.counts.why } };
  }
}
