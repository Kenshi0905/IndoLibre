/**
 * Vendored from three.js r187 (examples/jsm/lights/SunLightShadow.js).
 * three.js, Copyright © 2010-2026 three.js authors, MIT License (https://github.com/mrdoob/three.js/blob/dev/LICENSE)
 *
 * Changes: the cascade count is a constructor parameter (three fixes it at 2, for its WebGL shader chunks; this class
 * is for the WebGPU renderer only, whose shadow node loops over the cascades it is given). Of those, the first
 * `activeCount` are fitted and drawn, side by side in one row of the atlas, which `setCascades` resizes; the rest are
 * never sampled (an empty depth range). `splitLambda` weights the split scheme between uniform (0) and logarithmic (1);
 * three's practical scheme is 0.5.
 */
import { Frustum, LightShadow, Matrix4, OrthographicCamera, Vector3, Vector4, WebGPUCoordinateSystem, type Camera, type Light } from "three";

const _lightOrientationMatrix = new Matrix4();
const _viewToLightMatrix = new Matrix4();
const _lightDirection = new Vector3();
const _up = new Vector3();
const _center = new Vector3();
const _nearCorners = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
const _farCorners = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
const _cascadeCorners = Array.from({ length: 8 }, () => new Vector3());

// fraction of each cascade's depth range that blends into the next cascade
const _cascadeFade = 0.1;

/** A depth range no fragment is in: a cascade left out */
const UNUSED = 1e10;

type ViewCamera = Camera & {
  near: number;
  far: number;
  reversedDepth?: boolean;
  isPerspectiveCamera?: boolean;
};

interface LightShadowInternals {
  _frameExtents: { set(x: number, y: number): void; x: number; y: number };
  _viewports: Vector4[];
  _viewportCount: number;
  _updateMatrix(camera: OrthographicCamera, matrix: Matrix4, frustum: Frustum, viewport: Vector4): void;
}

export class SunLightShadowN extends LightShadow<OrthographicCamera> {
  readonly isSunLightShadow = true;
  /** How many cascades the shaders loop over (fixed once a material is built) */
  readonly cascadeCount: number;
  /** How many of them are fitted and drawn now (1..cascadeCount) */
  activeCount: number;
  /** 0 uniform .. 1 logarithmic splits */
  splitLambda = 0.5;
  _cameras: OrthographicCamera[] = [];
  _matrices: Matrix4[] = [];
  _frustums: Frustum[] = [];
  _cascadeSplits: number[];
  /** Per cascade ( begin, end, fade start ) view depths, consumed by the shadow node */
  _cascadeData: Vector4[] = [];

  constructor(cascadeCount = 2) {
    super(new OrthographicCamera(-5, 5, 5, -5, 0.5, 500));
    this.cascadeCount = cascadeCount;
    this.activeCount = cascadeCount;
    this.mapSize.set(1024, 1024);
    this._cascadeSplits = new Array(cascadeCount + 1).fill(0);
    const self = this as unknown as LightShadowInternals;
    self._viewportCount = cascadeCount;
    self._frameExtents.set(cascadeCount, 1);
    for (let i = 0; i < cascadeCount; i++) {
      this._cameras.push(new OrthographicCamera());
      this._matrices.push(new Matrix4());
      this._frustums.push(new Frustum());
      this._cascadeData.push(new Vector4(UNUSED, UNUSED, UNUSED, 0));
    }
    while (self._viewports.length < cascadeCount) self._viewports.push(new Vector4());
  }

  /** Fits and draws the first `count` cascades over `reachM` from the camera, with this split weighting */
  setCascades(count: number, reachM: number, splitLambda: number): void {
    this.activeCount = Math.max(1, Math.min(this.cascadeCount, Math.round(count)));
    this.camera.far = reachM;
    this.splitLambda = splitLambda;
    (this as unknown as LightShadowInternals)._frameExtents.set(this.activeCount, 1);
    for (let i = this.activeCount; i < this.cascadeCount; i++) this._cascadeData[i].set(UNUSED, UNUSED, UNUSED, 0);
  }

  getCamera(cascadeIndex = 0): OrthographicCamera {
    return this._cameras[cascadeIndex];
  }

  getMatrix(cascadeIndex = 0): Matrix4 {
    return this._matrices[cascadeIndex];
  }

  getFrustum(cascadeIndex = 0): Frustum {
    return this._frustums[cascadeIndex];
  }

  updateMatrices(light: Light, viewCamera?: ViewCamera): void {
    if (viewCamera === undefined) return;
    const self = this as unknown as LightShadowInternals;
    const count = this.activeCount;

    // inset the cascade viewports so shadow filtering cannot read across atlas tiles
    const insetX = Math.min(0.25, (Math.ceil(this.radius) + 1) / this.mapSize.x);
    const insetY = Math.min(0.25, (Math.ceil(this.radius) + 1) / this.mapSize.y);
    for (let i = 0; i < count; i++) self._viewports[i].set(i + insetX, insetY, 1 - 2 * insetX, 1 - 2 * insetY);

    const resolutionX = this.mapSize.x * (1 - 2 * insetX);
    const resolutionY = this.mapSize.y * (1 - 2 * insetY);
    const resolution = Math.min(resolutionX, resolutionY);

    const camera = this.camera as OrthographicCamera & { reversedDepth?: boolean };
    const cameraNear = viewCamera.near;
    const cameraFar = Math.max(cameraNear + 1e-6, Math.min(camera.far, viewCamera.far));

    // split scheme: uniform and logarithmic splits weighted by splitLambda (three's practical scheme at 0.5)
    const splits = this._cascadeSplits;
    splits[0] = cameraNear;
    for (let i = 1; i < count; i++) {
      const amount = i / count;
      const uniform = cameraNear + (cameraFar - cameraNear) * amount;
      const logarithmic = cameraNear > 0 ? cameraNear * Math.pow(cameraFar / cameraNear, amount) : uniform;
      splits[i] = uniform + (logarithmic - uniform) * this.splitLambda;
    }
    splits[count] = cameraFar;

    _lightDirection.setFromMatrixPosition(light.matrixWorld).negate().normalize();
    _up.set(0, 1, 0);
    if (Math.abs(_up.dot(_lightDirection)) > 0.99) _up.set(0, 0, 1);
    _lightOrientationMatrix.lookAt(_center.set(0, 0, 0), _lightDirection, _up);
    _viewToLightMatrix.copy(_lightOrientationMatrix).transpose().multiply(viewCamera.matrixWorld);

    // view frustum corners in light space; the rotation preserves distances, so the cascades can be fitted and
    // snapped directly in this space
    const zNear = viewCamera.reversedDepth ? 1 : viewCamera.coordinateSystem === WebGPUCoordinateSystem ? 0 : -1;
    const inverseProjectionMatrix = viewCamera.projectionMatrixInverse;
    let globalMaxZ = -Infinity;
    for (let i = 0; i < 4; i++) {
      const x = i === 0 || i === 1 ? 1 : -1;
      const y = i === 0 || i === 3 ? 1 : -1;
      const nearCorner = _nearCorners[i].set(x, y, zNear).applyMatrix4(inverseProjectionMatrix);
      const farCorner = _farCorners[i];
      if (viewCamera.isPerspectiveCamera === true) farCorner.copy(nearCorner).multiplyScalar(cameraFar / cameraNear);
      else farCorner.set(nearCorner.x, nearCorner.y, -cameraFar);
      nearCorner.applyMatrix4(_viewToLightMatrix);
      farCorner.applyMatrix4(_viewToLightMatrix);
      globalMaxZ = Math.max(globalMaxZ, nearCorner.z, farCorner.z);
    }

    // raise the ceiling one shadow range towards the light so casters outside the view frustum still cast into it
    globalMaxZ += cameraFar;
    const shadowNear = camera.near;

    for (let i = 0; i < count; i++) {
      // each cascade covers the fade band of the previous one so both can be sampled while blending
      const cascadeNear = i === 0 ? splits[0] : this._cascadeData[i - 1].z;
      const cascadeFar = splits[i + 1];
      const fadeStart = cascadeFar - _cascadeFade * (cascadeFar - splits[i]);
      // the last cascade fades out at the reach instead of into a cascade behind it
      this._cascadeData[i].set(i === 0 ? -1e10 : cascadeNear, cascadeFar, fadeStart, 0);

      // bounding sphere of the cascade slice for a rotation-stable projection
      const nearAlpha = (cascadeNear - cameraNear) / (cameraFar - cameraNear);
      const farAlpha = (cascadeFar - cameraNear) / (cameraFar - cameraNear);
      _center.set(0, 0, 0);
      for (let j = 0; j < 4; j++) {
        _cascadeCorners[j * 2].lerpVectors(_nearCorners[j], _farCorners[j], nearAlpha);
        _cascadeCorners[j * 2 + 1].lerpVectors(_nearCorners[j], _farCorners[j], farAlpha);
        _center.add(_cascadeCorners[j * 2]).add(_cascadeCorners[j * 2 + 1]);
      }
      _center.multiplyScalar(1 / 8);
      let radiusSq = 0;
      let minZ = Infinity;
      for (let j = 0; j < 8; j++) {
        radiusSq = Math.max(radiusSq, _cascadeCorners[j].distanceToSquared(_center));
        minZ = Math.min(minZ, _cascadeCorners[j].z);
      }
      let radius = Math.sqrt(radiusSq);

      // snap to the texel grid to avoid shimmering when the view camera moves
      if (resolution > 1) {
        // pad by half a texel so snapping cannot clip a frustum corner
        radius /= 1 - 1 / resolution;
        const texelSizeX = (2 * radius) / resolutionX;
        const texelSizeY = (2 * radius) / resolutionY;
        _center.x = Math.round(_center.x / texelSizeX) * texelSizeX;
        _center.y = Math.round(_center.y / texelSizeY) * texelSizeY;
      }

      // place the near plane at the caster ceiling
      _center.z = globalMaxZ + shadowNear;
      _center.applyMatrix4(_lightOrientationMatrix);

      const cascadeCamera = this._cameras[i] as OrthographicCamera & { _reversedDepth?: boolean };
      cascadeCamera.position.copy(_center);
      cascadeCamera.quaternion.setFromRotationMatrix(_lightOrientationMatrix);
      cascadeCamera.left = -radius;
      cascadeCamera.right = radius;
      cascadeCamera.top = radius;
      cascadeCamera.bottom = -radius;
      cascadeCamera.near = shadowNear;
      cascadeCamera.far = globalMaxZ - minZ + 2 * shadowNear;
      cascadeCamera.coordinateSystem = camera.coordinateSystem;
      cascadeCamera._reversedDepth = camera.reversedDepth;
      cascadeCamera.updateProjectionMatrix();
      cascadeCamera.updateMatrixWorld();
      self._updateMatrix(cascadeCamera, this._matrices[i], this._frustums[i], self._viewports[i]);
    }
  }
}
