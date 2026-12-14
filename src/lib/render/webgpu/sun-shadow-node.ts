/**
 * Vendored from three.js r187 (examples/jsm/lights/SunShadowNode.js and SunLightNode.js).
 * three.js, Copyright © 2010-2026 three.js authors, MIT License (https://github.com/mrdoob/three.js/blob/dev/LICENSE)
 *
 * Changes: draws only the cascades a SunLightShadowN has active (`activeCount`, sun-light-shadow.ts), so Ultra's four
 * cascades can step back to two without a shader rebuild; the shaders loop over every cascade the shadow has
 * (`getViewportCount`), and the ones left out have a depth range no fragment is in; and the cascades' renders skip the
 * scene graph's matrix update the scene's own render has just done; and the static casters are cached (below). With
 * three's own two-cascade SunLightShadow and the cache off it otherwise does exactly what three's node does. VSM is
 * left out (PCF only, as three falls back to).
 *
 * The cache (WebGL's twin: static-shadow-cache.ts). For the pass armed for its view (`staticShadowFrame`), each
 * cascade keeps a held fit with a guard band (static-shadow-fit.ts); the static casters (`staticShadowRoots`: the
 * circuit) are drawn into a depth-only copy of the atlas only when a cascade is refitted, and each frame a cascade
 * tile the movers drew into (or that was refitted) gets the copy back by a full-tile draw that writes its depth
 * (which also stands for the tile's clear: a render pass's clear ignores the viewport), then the movers are drawn
 * over it. The player's car draws only into the cascades its shadow reaches. Any other pass draws every cascade whole.
 */
import {
  AlwaysDepth,
  AnalyticLightNode,
  Compatibility,
  DepthTexture,
  FloatType,
  Matrix4 as Matrix4N,
  Mesh,
  MeshBasicNodeMaterial,
  OrthographicCamera,
  PlaneGeometry,
  RedFormat,
  RenderTarget as RenderTargetN,
  GreaterEqualCompare,
  LessEqualCompare,
  LinearFilter,
  NearestFilter,
  PCFShadowMap,
  ShadowNode,
  VSMShadowMap,
  Vector2,
  type LightShadow,
  type Light,
  type RenderTarget,
} from "three/webgpu";
import { carShadowCasterFor, type CarShadowCaster } from "./car-shadow-caster";
import {
  Fn,
  If,
  cameraViewMatrix,
  clamp,
  float,
  interleavedGradientNoise,
  ivec2,
  lightPosition,
  positionGeometry,
  mix,
  normalWorld,
  positionView,
  reference,
  renderGroup,
  screenCoordinate,
  shadowPositionWorld,
  smoothstep,
  texture,
  textureLoad,
  uniform,
  vec2,
  vec4,
  vogelDiskSample,
} from "three/tsl";
import { SOFT_SHADOW } from "../lighting-look";
import { staticShadowFrame, staticShadowRoots } from "../static-shadow-epoch";
import { StaticShadowFits, type FitShadow } from "../static-shadow-fit";
import type { Matrix4, Object3D, Vector4 } from "three";

type AnyNode = any; // eslint-disable-line @typescript-eslint/no-explicit-any

interface CascadedShadow extends LightShadow {
  getViewportCount(): number;
  getViewport(i: number): Vector4;
  getCamera(i: number): THREE_Camera;
  getMatrix(i: number): Matrix4;
  getFrameExtents(): Vector2;
  _cascadeData: Vector4[];
  /** SunLightShadowN: how many cascades are drawn now */
  activeCount?: number;
  filterNode?: unknown;
}
type THREE_Camera = Parameters<import("three/webgpu").WebGPURenderer["render"]>[1];

interface ShadowNodeInternals {
  shadow: CascadedShadow;
  light: Light;
  shadowMap: RenderTarget & { depthTexture: DepthTexture };
  depthLayer: unknown;
  setupShadowCoord(builder: unknown, position: AnyNode): AnyNode;
  setupShadowFilter(builder: unknown, params: Record<string, unknown>): AnyNode;
  getShadowFilterFn(type: number): unknown;
}

class SunShadowNodeN extends ShadowNode {
  static get type(): string {
    return "SunShadowNodeN";
  }

  private readonly _atlasSize = new Vector2();
  private readonly _filterShadow: { mapSize: Vector2; readonly radius: number };

  constructor(light: Light, shadow: LightShadow | null = null) {
    super(light as never, shadow as never);
    const lightShadow = (this as unknown as ShadowNodeInternals).shadow;
    this._filterShadow = {
      mapSize: this._atlasSize,
      get radius() {
        return lightShadow.radius;
      },
    };
  }

  setupRenderTarget(shadow: CascadedShadow, builder: { renderer: { reversedDepthBuffer: boolean }; createRenderTarget(w: number, h: number): RenderTarget }) {
    const frameExtents = shadow.getFrameExtents();
    const width = shadow.mapSize.width * frameExtents.x;
    const height = shadow.mapSize.height * frameExtents.y;
    const depthTexture = new DepthTexture(width, height);
    depthTexture.name = "SunShadowDepthTexture";
    depthTexture.compareFunction = builder.renderer.reversedDepthBuffer ? GreaterEqualCompare : LessEqualCompare;
    const shadowMap = builder.createRenderTarget(width, height);
    shadowMap.texture.name = "SunShadowMap";
    shadowMap.texture.type = shadow.mapType;
    shadowMap.depthTexture = depthTexture;
    return { shadowMap, depthTexture };
  }

  _setupCascades(builder: { observer: { hasNode: boolean } }, filterFn: unknown): AnyNode {
    // Full node updates refresh resized atlas bindings, even for stationary objects.
    builder.observer.hasNode = true;
    const self = this as unknown as ShadowNodeInternals;
    const { shadow, shadowMap } = self;
    const depthTexture = shadowMap.depthTexture;
    const shadowIntensity = reference("intensity", "float", shadow).setGroup(renderGroup);
    const normalBias = reference("normalBias", "float", shadow).setGroup(renderGroup);
    // evaluated outside the cascade branches so nodes shared with the rest of the shader, like the world normal, are
    // not trapped in a branch scope
    const shadowPosition = vec4((shadowPositionWorld as AnyNode).add((normalWorld as AnyNode).mul(normalBias)), 1).toVar();
    const viewDepth = (positionView as AnyNode).z.negate().toVar();
    const shadowValue = float(1).toVar("shadowValue");
    const radiusNode = reference("radius", "float", this._filterShadow).setGroup(renderGroup);
    const mapSizeNode = reference("mapSize", "vec2", this._filterShadow).setGroup(renderGroup);
    const reversed = (builder as unknown as { renderer: { reversedDepthBuffer: boolean } }).renderer.reversedDepthBuffer === true;
    // walk the cascades back to front so each fade band can blend with the shadow behind it
    for (let i = shadow.getViewportCount() - 1; i >= 0; i--) {
      const shadowMatrix = (uniform as AnyNode)("mat4").setGroup(renderGroup).onRenderUpdate(() => shadow.getMatrix(i));
      // ( begin, end, fade start ) view depths of the cascade
      const cascade = (uniform as AnyNode)("vec4").setGroup(renderGroup).onRenderUpdate(() => shadow._cascadeData[i]);
      If(viewDepth.greaterThanEqual(cascade.x).and(viewDepth.lessThan(cascade.y)), () => {
        const shadowCoord = self.setupShadowCoord(builder, shadowMatrix.mul(shadowPosition));
        // High's distance-softened edge (soft-sun-shadow.ts, the same estimate as WebGL's): the radius carries the mode
        const scaleValue = new Vector2();
        const scale = (uniform as AnyNode)(scaleValue).setGroup(renderGroup).onRenderUpdate(() => {
          const e = shadow.getMatrix(i).elements;
          return scaleValue.set(Math.hypot(e[0], e[4], e[8]), Math.hypot(e[2], e[6], e[10]));
        });
        const cascadeShadow = float(1).toVar();
        If(radiusNode.greaterThan(SOFT_RADIUS_GATE), () => {
          cascadeShadow.assign(softSunShadow(depthTexture, shadowCoord, scale, mapSizeNode, radiusNode, reversed));
        }).Else(() => {
          cascadeShadow.assign(
            self.setupShadowFilter(builder, {
              filterFn,
              shadowTexture: shadowMap.texture,
              depthTexture,
              shadowCoord,
              shadow: this._filterShadow,
              depthLayer: self.depthLayer,
            })
          );
        });
        shadowValue.assign(mix(cascadeShadow, shadowValue, smoothstep(cascade.z, cascade.y, viewDepth)));
      });
    }
    return mix(1, shadowValue, shadowIntensity);
  }

  setupShadow(builder: AnyNode): AnyNode {
    const { renderer, camera } = builder;
    const self = this as unknown as ShadowNodeInternals;
    const { light, shadow } = self;
    // PCF (three falls back to it from VSM: the cascade atlas cannot be blurred as one map)
    const shadowMapType = renderer.shadowMap.type === VSMShadowMap ? PCFShadowMap : renderer.shadowMap.type;
    const filterFn = shadow.filterNode || self.getShadowFilterFn(shadowMapType) || null;
    if (filterFn === null) throw new Error("SunShadowNodeN: Shadow map type not supported.");
    const { depthTexture, shadowMap } = this.setupRenderTarget(shadow, builder);
    const hasTextureCompare = renderer.hasCompatibility(Compatibility.TEXTURE_COMPARE);
    if (shadowMapType === PCFShadowMap && hasTextureCompare) {
      depthTexture.minFilter = LinearFilter;
      depthTexture.magFilter = LinearFilter;
    } else {
      depthTexture.minFilter = NearestFilter;
      depthTexture.magFilter = NearestFilter;
    }
    self.shadowMap = shadowMap as ShadowNodeInternals["shadowMap"];
    (shadow as unknown as { map: RenderTarget }).map = shadowMap;
    this._atlasSize.set(shadowMap.width, shadowMap.height);
    // the cascade cameras inherit the coordinate system and depth mode from the shadow camera
    const shadowCamera = shadow.camera as unknown as { coordinateSystem: number; _reversedDepth: boolean };
    shadowCamera.coordinateSystem = camera.coordinateSystem;
    shadowCamera._reversedDepth = renderer.reversedDepthBuffer;
    // rebuild the cascade statements for each shader so their variables and branches belong to that shader's scope
    const node = (Fn as AnyNode)((b: AnyNode) => this._setupCascades(b, filterFn))().toVar();
    const inspectName = `${light.type} Shadow [ ${light.name || "ID: " + light.id} ]`;
    // the cascade cameras are orthographic, so the stored depth is linear already
    return node.toInspector(`${inspectName} / Depth`, () => (texture(depthTexture) as AnyNode).r.oneMinus());
  }

  /** The static casters' cache (made on the first armed pass) */
  private staticCache: SunShadowCache | null = null;

  renderShadow(frame: { renderer: AnyNode; scene: AnyNode; camera: AnyNode }): void {
    const self = this as unknown as ShadowNodeInternals;
    const { shadow, shadowMap, light } = self;
    const { renderer, scene, camera } = frame;
    (shadow as unknown as { updateMatrices(l: Light, c: unknown): void }).updateMatrices(light, camera);
    const tileWidth = shadow.mapSize.width;
    const tileHeight = shadow.mapSize.height;
    const frameExtents = shadow.getFrameExtents();
    const width = tileWidth * frameExtents.x;
    const height = tileHeight * frameExtents.y;
    shadowMap.setSize(width, height);
    this._atlasSize.set(width, height);
    const currentSceneName = scene.name;
    scene.name = `Shadow Map [ ${light.name || "ID: " + light.id} ]`;
    renderer.autoClear = false;
    const cascadeCount = shadow.activeCount ?? shadow.getViewportCount();
    // (LibreCorsa) The shadow is drawn inside the scene's own render, which has brought the world matrices up to date
    // this frame: each cascade's render would walk the whole scene graph again for nothing
    const autoMatrices = scene.matrixWorldAutoUpdate;
    scene.matrixWorldAutoUpdate = false;
    const armed = staticShadowFrame.enabled && camera === staticShadowFrame.armedFor && staticShadowRoots.size > 0 && Array.isArray((shadow as unknown as FitShadow)._viewports);
    if (camera === staticShadowFrame.armedFor) staticShadowFrame.armedFor = null;
    try {
      if (armed) {
        this.staticCache ??= new SunShadowCache(renderer.reversedDepthBuffer === true);
        this.staticCache.render(renderer, scene, camera, light, shadow, shadowMap as RenderTarget & { depthTexture: DepthTexture }, cascadeCount);
      } else {
        if (this.staticCache) {
          this.staticCache.fits.invalidate();
          this.staticCache.counts.plain++;
        }
        // clear once, the cascades share the atlas
        renderer.clear();
        for (let i = 0; i < cascadeCount; i++) {
          setTileViewport(shadowMap, shadow, i);
          renderer.render(scene, shadow.getCamera(i));
        }
      }
    } finally {
      scene.matrixWorldAutoUpdate = autoMatrices;
    }
    scene.name = currentSceneName;
  }

  dispose(): void {
    this.staticCache?.dispose();
    this.staticCache = null;
    super.dispose();
  }

  vsmPass(): void {}
}

/** Cascade `i`'s viewport in the atlas (viewports are measured from the top: the rows flipped, as the matrices bake them) */
function setTileViewport(target: RenderTarget, shadow: CascadedShadow, i: number): void {
  const viewport = shadow.getViewport(i);
  const w = shadow.mapSize.width;
  const h = shadow.mapSize.height;
  target.viewport.set(w * viewport.x, target.height - h * (viewport.y + viewport.w), w * viewport.z, h * viewport.w);
}

/** Cascade `i`'s whole tile (the atlas is one row) */
function setTileRect(target: RenderTarget, shadow: CascadedShadow, i: number): void {
  const w = shadow.mapSize.width;
  const h = shadow.mapSize.height;
  target.viewport.set(w * i, target.height - h, w, h);
}

/** The last cache's counters (the perf harness reads them under `?profile`) */
let lastCache: SunShadowCache | null = null;

export function sunShadowStats(): Record<string, unknown> | null {
  return lastCache ? { ...lastCache.fits.stats(), ...lastCache.counts } : null;
}

/** The sun's static casters cached (see the header) */
class SunShadowCache {
  readonly fits = new StaticShadowFits(4);
  readonly counts = { plain: 0, restores: 0, saves: 0, staticDraws: 0, moverDraws: 0 };
  /**
   * The static casters' depth, as large as the atlas: a 32-bit float colour target (the static casters draw into the
   * atlas itself, with the pipelines they have there, and a full-tile draw saves the tile's depth into this)
   */
  private readonly copy: RenderTarget;
  private readonly quadCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  /** Full-tile draws: the atlas's depth into the copy, the copy back into the atlas's depth, the far plane (a tile's clear) */
  private save: Mesh | null = null;
  private readonly restore: Mesh;
  private readonly clear: Mesh;
  private readonly hidden: Object3D[] = [];
  private readonly viewInverse = new Matrix4N();

  constructor(reversed: boolean) {
    const copy = new RenderTargetN(1, 1, { type: FloatType, format: RedFormat, depthBuffer: false, generateMipmaps: false }) as unknown as RenderTarget;
    copy.texture.name = "SunShadowStaticCopy";
    copy.texture.minFilter = NearestFilter;
    copy.texture.magFilter = NearestFilter;
    this.copy = copy;
    const pixel = ivec2((screenCoordinate as AnyNode).xy);
    this.restore = tileMesh(depthWriter((textureLoad(copy.texture as never, pixel) as AnyNode).x), "static copy");
    this.clear = tileMesh(depthWriter(float(reversed ? 0 : 1)), "tile clear");
    lastCache = this;
  }

  render(renderer: AnyNode, scene: AnyNode, camera: AnyNode, light: Light, shadow: CascadedShadow, atlas: RenderTarget & { depthTexture: DepthTexture }, count: number): void {
    const fitShadow = shadow as unknown as FitShadow;
    const fits = this.fits;
    fits.update(fitShadow, light as never, atlas.width, atlas.height, count);
    this.copy.setSize(atlas.width, atlas.height);
    if (!this.save) {
      // (reads the atlas's own depth texture, which is made with the node)
      const material = new MeshBasicNodeMaterial();
      (material as AnyNode).vertexNode = vec4((positionGeometry as AnyNode).xy, 0.5, 1);
      (material as AnyNode).colorNode = vec4((textureLoad(atlas.depthTexture as never, ivec2((screenCoordinate as AnyNode).xy)) as AnyNode).x, 0, 0, 1);
      material.depthTest = false;
      material.depthWrite = false;
      this.save = tileMesh(material, "static save");
    }
    const info = renderer.info.render;
    const draws = () => (info.drawCalls ?? 0) as number;
    camera.updateMatrixWorld();
    this.viewInverse.copy(camera.matrixWorld).invert();
    const mover = staticShadowFrame.mover;
    const moverShown = mover?.visible ?? false;
    let caster: CarShadowCaster | null = null;
    try {
      // Refitted cascades: the tile cleared, the static casters alone, saved into the copy
      if (fits.held.some((h, c) => c < count && h.refit)) {
        this.hideAllBut(scene);
        for (let c = 0; c < count; c++) {
          const h = fits.held[c];
          if (!h.refit) continue;
          setTileRect(atlas, shadow, c);
          renderer.render(this.clear, this.quadCamera);
          setTileViewport(atlas, shadow, c);
          const d0 = draws();
          renderer.render(scene, h.camera);
          this.counts.staticDraws += draws() - d0;
          renderer.setRenderTarget(this.copy);
          setTileRect(this.copy, shadow, c);
          renderer.render(this.save, this.quadCamera);
          renderer.setRenderTarget(atlas);
          this.counts.saves++;
          h.dirty = false;
        }
        this.showAll();
      }
      // Every cascade: the copy back where the movers drew last frame, then the movers (the player's car as one
      // merged caster: car-shadow-caster.ts)
      for (const root of staticShadowRoots) this.hide(root);
      caster = mover && moverShown && count > 0 ? carShadowCasterFor(mover, fits.held[0].camera.layers) : null;
      caster?.swap(true, fits.held[0].camera);
      for (let c = 0; c < count; c++) {
        const h = fits.held[c];
        if (h.dirty) {
          setTileRect(atlas, shadow, c);
          renderer.render(this.restore, this.quadCamera);
          this.counts.restores++;
        }
        if (mover) mover.visible = moverShown && fits.reaches(mover, this.viewInverse, fitShadow._cascadeData[c], c);
        setTileViewport(atlas, shadow, c);
        const d0 = draws();
        renderer.render(scene, h.camera);
        const drawn = draws() - d0;
        this.counts.moverDraws += drawn;
        h.dirty = drawn > 0;
      }
    } finally {
      caster?.swap(false, fits.held[0].camera);
      if (mover) mover.visible = moverShown;
      this.showAll();
    }
  }

  private hide(o: Object3D): void {
    if (!o.visible) return;
    o.visible = false;
    this.hidden.push(o);
  }

  /** Everything in the scene but the static roots (and what holds them) */
  private hideAllBut(scene: Object3D): void {
    const keep = new Set<Object3D>();
    for (const root of staticShadowRoots) for (let p: Object3D | null = root; p && p !== scene; p = p.parent) keep.add(p);
    for (const child of scene.children) if (!keep.has(child)) this.hide(child);
  }

  private showAll(): void {
    for (const o of this.hidden) o.visible = true;
    this.hidden.length = 0;
  }

  dispose(): void {
    this.copy.dispose();
    for (const mesh of [this.restore, this.clear, this.save]) {
      if (!mesh) continue;
      mesh.geometry.dispose();
      (mesh.material as MeshBasicNodeMaterial).dispose();
    }
    if (lastCache === this) lastCache = null;
  }
}

/** A material writing `depthNode` over a whole tile, whatever is there */
function depthWriter(depthNode: AnyNode): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial();
  (material as AnyNode).vertexNode = vec4((positionGeometry as AnyNode).xy, 0.5, 1);
  (material as AnyNode).depthNode = depthNode;
  material.depthFunc = AlwaysDepth;
  material.depthTest = true;
  material.depthWrite = true;
  material.colorWrite = false;
  return material;
}

/** A full-tile draw (its vertices in clip space, so any camera draws it whole) */
function tileMesh(material: MeshBasicNodeMaterial, name: string): Mesh {
  const mesh = new Mesh(new PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  // (drawn while three's shadow pass draws only shadow casters; named so the meters count it with the shadows)
  mesh.castShadow = true;
  mesh.name = `Shadow Map [ ${name} ]`;
  return mesh;
}

/** The sun's light node (three's SunLightNode) with the shadow node above */
export class SunLightNodeN extends AnalyticLightNode<Light> {
  static get type(): string {
    return "SunLightNodeN";
  }

  setupShadowNode(): AnyNode {
    return new SunShadowNodeN((this as unknown as { light: Light }).light);
  }

  setupDirect(): AnyNode {
    const lightColor = (this as unknown as { colorNode: AnyNode }).colorNode;
    const lightDirection = (cameraViewMatrix as AnyNode).transformDirection(lightPosition((this as unknown as { light: Light }).light as never));
    return { lightDirection, lightColor };
  }
}

/** soft-sun-shadow.ts SOFT_SHADOW_RADIUS_GATE: a radius over it is the soft mode */
const SOFT_RADIUS_GATE = 6;

/**
 * soft-sun-shadow.ts's soft sun shadow in TSL: blockers estimated by depth-offset comparisons, then a Vogel PCF whose
 * radius follows their distance. `scale`: the cascade's atlas uv and depth per metre
 */
function softSunShadow(depthTexture: unknown, coord: AnyNode, scale: AnyNode, mapSize: AnyNode, maxRadius: AnyNode, reversed: boolean): AnyNode {
  const cmp = (at: AnyNode, z: AnyNode) => (texture(depthTexture as never, at) as AnyNode).compare(z);
  const [p0, p1, p2] = SOFT_SHADOW.probeM;
  const [b0, b1, b2, b3] = SOFT_SHADOW.bandM;
  const tanSun = Math.tan(((SOFT_SHADOW.sunDiameterDeg * SOFT_SHADOW.softness) * Math.PI) / 180);
  const toSun = reversed ? 1 : -1;
  const texel = (vec2(1) as AnyNode).div(mapSize).toVar();
  const phi = (interleavedGradientNoise(screenCoordinate.xy) as AnyNode).mul(6.28318530718).toVar();
  const search = texel.mul(SOFT_SHADOW.searchTexels).toVar();
  const z = coord.z.toVar();
  const occ = (vec4(0) as AnyNode).toVar();
  for (let i = 0; i < 4; i++) {
    const at = coord.xy.add(((vogelDiskSample as AnyNode)(i, 4, phi) as AnyNode).mul(search)).toVar();
    occ.addAssign(
      (vec4(1) as AnyNode).sub(
        vec4(cmp(at, z), cmp(at, z.add(scale.y.mul(toSun * p0))), cmp(at, z.add(scale.y.mul(toSun * p1))), cmp(at, z.add(scale.y.mul(toSun * p2))))
      )
    );
  }
  const out = float(1).toVar();
  If(occ.x.greaterThan(1e-3), () => {
    const blockerM = occ.x
      .sub(occ.y)
      .mul(b0)
      .add(occ.y.sub(occ.z).mul(b1))
      .add(occ.z.sub(occ.w).mul(b2))
      .add(occ.w.mul(b3))
      .div(occ.x);
    const radius = clamp(blockerM.mul(0.5 * tanSun).mul(scale.x).mul(mapSize.x), SOFT_SHADOW.minTexels, maxRadius);
    const r = texel.mul(radius).toVar();
    let sum: AnyNode = float(0);
    for (let i = 0; i < 8; i++) sum = sum.add(cmp(coord.xy.add(((vogelDiskSample as AnyNode)(i, 8, phi) as AnyNode).mul(r)), z));
    out.assign(sum.mul(0.125));
  });
  return out;
}
