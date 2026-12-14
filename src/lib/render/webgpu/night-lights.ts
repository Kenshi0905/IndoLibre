import * as THREE from "three/webgpu";
import ClusteredLightsNode from "three/examples/jsm/tsl/lighting/ClusteredLightsNode.js";
import type { HeadlightBeam } from "../car-headlights";
import { HEADLIGHT_BEAM_DECAY } from "../car-headlights";
import type { NightLightsGpu } from "../night-lights-gpu";
import { BEAM_CULL_M, CONE_OUTER_RAD, CONE_PENUMBRA } from "../opponent-beams";
import { LAMP_MAP_FILL, type VenueLampLight } from "../venue-night-lighting";
import { markComputeUploaded } from "./static-draws";

/*
 * Ultra's night (night-lights-gpu.ts): the circuit's lamps and the other cars' headlights as real spot lights,
 * clustered (three's ClusteredLightsNode): a compute pass per scene render sorts the lights into screen tiles and depth
 * slices, and each lit fragment loops over its own cluster's lights only, so hundreds of lamps cost about what a few
 * do. Lights with a shadow or a projected map are not clustered (they stay ordinary lights on every material).
 *
 * three's ClusteredLighting (examples/jsm/lighting/ClusteredLighting.js), with one change: a shadow map's render (a
 * nested render with the shadow's override material) gets a plain lights node instead of a clustered one, so the
 * shadow atlases (8192 x 2048 with Ultra's cascades) never size a light grid of their own.
 */

type Clustered = ClusteredLightsNode & {
  isClusteredLightsNode: true;
  clusteredLights: THREE.Light[];
  _bufferSize: THREE.Vector2 | null;
  _lightIndexes: unknown;
  updateSize(): void;
  setSize(width: number, height: number): void;
  _renderer: unknown;
  _isWebGLBackend: boolean;
  _compute: unknown;
  _create(clusterCount: number): void;
};
const ClusteredNode = ClusteredLightsNode as unknown as new (maxLights: number, tileSize: number, zSlices: number, perCluster: number) => Clustered;

const MAX_LIGHTS = 1024;
const TILE = 32;
const Z_SLICES = 24;
const PER_CLUSTER = 64;

class NightLighting extends THREE.Lighting {
  private readonly active = new WeakMap<object, number>();
  private readonly nested = new WeakMap<object, THREE.LightsNode[]>();
  private readonly plain = new WeakMap<object, THREE.LightsNode>();

  createNode(lights: THREE.Light[] = []): THREE.LightsNode {
    const node = new ClusteredNode(MAX_LIGHTS, TILE, Z_SLICES, PER_CLUSTER);
    // Its compute uploads both textures every render, before the draws: a lit static draw needs no refresh for them
    const own = node as unknown as { _lightsTexture?: object; _zSliceRangesTexture?: object };
    markComputeUploaded(own._lightsTexture);
    markComputeUploaded(own._zSliceRangesTexture);
    // A grid that grows replaces its storage and moves the node's version, which is in every lit material's cache key:
    // each growth rebuilds every lit material on the draw path (presize below keeps the main view's from growing)
    const create = node._create.bind(node);
    node._create = (clusterCount: number) => {
      if (node._compute !== null) console.info(`[gpu] clustered light grid grew to ${clusterCount} clusters: every lit material builds again`);
      create(clusterCount);
    };
    reuseLastGrid(node);
    return (node as unknown as THREE.LightsNode).setLights(lights);
  }

  /**
   * Allocates `scene`'s light grid for the largest view it will draw, before anything lit is compiled. Sized on first
   * use otherwise (the precompile's target), it grew on the first frames drawn larger: every lit material was built
   * again on the draw path, twice after a switch to Ultra (seconds of frozen page; tens on a slower CPU)
   */
  presize(renderer: unknown, scene: THREE.Scene, width: number, height: number): void {
    const node = this.getNode(scene) as unknown as Partial<Clustered>;
    if (node.isClusteredLightsNode !== true) return;
    const n = node as Clustered;
    n._renderer = renderer;
    n._isWebGLBackend = (renderer as { backend?: { isWebGLBackend?: boolean } }).backend?.isWebGLBackend === true;
    n.setSize(width, height);
  }

  getNode(scene: THREE.Scene): THREE.LightsNode {
    const s = scene as THREE.Object3D & { isScene?: boolean; isGroup?: boolean; overrideMaterial?: THREE.Material | null };
    if (s.isScene !== true && s.isGroup !== true) return super.getNode(scene);
    // A shadow map's render draws depth only: no light grid for it
    if (s.overrideMaterial) {
      let node = this.plain.get(scene);
      if (!node) {
        node = new THREE.LightsNode();
        this.plain.set(scene, node);
        (this as unknown as { _track(n: THREE.LightsNode): void })._track(node);
      }
      return node;
    }
    const depth = (this.active.get(scene) ?? 0) - 1;
    if (depth <= 0) return super.getNode(scene);
    let nodes = this.nested.get(scene);
    if (!nodes) this.nested.set(scene, (nodes = []));
    let node = nodes[depth - 1];
    if (!node) {
      node = this.createNode();
      nodes[depth - 1] = node;
      (this as unknown as { _track(n: THREE.LightsNode): void })._track(node);
    }
    return node;
  }

  beginRender(scene: THREE.Scene): void {
    const s = scene as THREE.Object3D & { isScene?: boolean; isGroup?: boolean };
    if (s.isScene === true || s.isGroup === true) this.active.set(scene, (this.active.get(scene) ?? 0) + 1);
    super.beginRender(scene);
    const node = this.getNode(scene) as unknown as Partial<Clustered>;
    if (node.isClusteredLightsNode === true) node.updateSize!();
  }

  finishRender(scene: THREE.Scene): void {
    super.finishRender(scene);
    const s = scene as THREE.Object3D & { isScene?: boolean; isGroup?: boolean };
    if (s.isScene === true || s.isGroup === true) this.active.set(scene, (this.active.get(scene) ?? 1) - 1);
  }
}

/** `?profile`: renders that found the light grid as the compute before them left it, and computes run (A/B switch) */
export const lightGridReuse = { enabled: true, reused: 0, computed: 0 };

/**
 * A render whose light grid the node's last compute already made skips the sort and the compute (three runs both in
 * `updateBefore` of every lit render): same frame, same camera with the same matrices and planes, the same grid and
 * storage, the same lights. Ultra's OIT pass is the case: its see-through render follows the opaque one with the same
 * camera (~0.5 ms of sorting 167 lamps and a compute pass, a frame). The grid's buffer and the lights' textures hold
 * what that compute left (a render with this node and another camera in between would have computed again); the
 * uniforms point at the same camera's matrices.
 * three upgrade: check ClusteredLightsNode.updateBefore still reads only the camera, the grid and the lights.
 */
function reuseLastGrid(node: Clustered): void {
  type Frame = { frameId: number; camera: THREE.Camera | null };
  const own = node as unknown as { updateBefore(frame: Frame): void };
  const updateBefore = own.updateBefore.bind(node);
  const view = new Float64Array(16);
  const proj = new Float64Array(16);
  const lights: THREE.Light[] = [];
  let frameId = -1;
  let camera: THREE.Camera | null = null;
  let near = 0;
  let far = 0;
  let width = -1;
  let height = -1;
  let storage: unknown = null;
  let compute: unknown = null;
  const same = (a: Float64Array, b: ArrayLike<number>) => {
    for (let i = 0; i < 16; i++) if (a[i] !== b[i]) return false;
    return true;
  };
  own.updateBefore = (frame: Frame) => {
    const cam = frame.camera as THREE.PerspectiveCamera;
    const list = node.clusteredLights;
    const size = node._bufferSize;
    let hit =
      lightGridReuse.enabled &&
      frame.frameId === frameId &&
      cam === camera &&
      cam.near === near &&
      cam.far === far &&
      size !== null &&
      size.x === width &&
      size.y === height &&
      node._lightIndexes === storage &&
      node._compute === compute &&
      list.length === lights.length &&
      same(view, cam.matrixWorldInverse.elements) &&
      same(proj, cam.projectionMatrix.elements);
    if (hit) {
      for (let i = 0; i < list.length; i++) {
        if (list[i] !== lights[i]) {
          hit = false;
          break;
        }
      }
    }
    if (hit) {
      lightGridReuse.reused++;
      return;
    }
    updateBefore(frame);
    lightGridReuse.computed++;
    frameId = frame.frameId;
    camera = cam;
    near = cam.near;
    far = cam.far;
    width = node._bufferSize?.x ?? -1;
    height = node._bufferSize?.y ?? -1;
    storage = node._lightIndexes;
    compute = node._compute;
    view.set(cam.matrixWorldInverse.elements);
    proj.set(cam.projectionMatrix.elements);
    lights.length = list.length;
    for (let i = 0; i < list.length; i++) lights[i] = list[i];
  };
}

/**
 * Puts clustered lighting on the renderer (before anything lit is built: the materials' lighting is built with it),
 * its grid for `scene` allocated up front for the largest view `size` says the scene will be drawn at
 */
export function installClusteredLighting(renderer: unknown, scene?: THREE.Scene, size?: { width: number; height: number }): void {
  const lighting = new NightLighting();
  (renderer as unknown as { lighting: THREE.Lighting }).lighting = lighting;
  if (new URLSearchParams(window.location.search).has("profile")) (window as unknown as { __lcLightGrid?: unknown }).__lcLightGrid = lightGridReuse;
  if (!scene || !size || !(size.width > 0 && size.height > 0)) return;
  const buffer = new THREE.Vector2();
  (renderer as { getDrawingBufferSize?(v: THREE.Vector2): THREE.Vector2 }).getDrawingBufferSize?.(buffer);
  const w = Math.ceil(Math.max(buffer.x, size.width));
  const h = Math.ceil(Math.max(buffer.y, size.height));
  lighting.presize(renderer, scene, w, h);
  console.info(`[gpu] clustered light grid sized for ${w}x${h}`);
}

/** How many of the other cars' beams get a light (the nearest; the rest light nothing, as beyond the merged eight) */
const BEAM_LIGHTS = 24;
const BEAM_COLOR = 0xf6f9ff;

export function createNightLights(scene: THREE.Scene): NightLightsGpu {
  const group = new THREE.Group();
  group.name = "UltraNightLights";
  scene.add(group);
  const lamps: { light: THREE.SpotLight; intensity: number }[] = [];
  const beams: THREE.SpotLight[] = [];
  const order: number[] = [];
  const dist: number[] = [];
  let lit = 0;

  const spot = (): THREE.SpotLight => {
    const l = new THREE.SpotLight();
    l.castShadow = false;
    l.matrixAutoUpdate = true;
    group.add(l, l.target);
    return l;
  };

  const api: NightLightsGpu = {
    setLamps(list: readonly VenueLampLight[]) {
      for (const { light } of lamps) {
        group.remove(light, light.target);
        light.dispose();
      }
      lamps.length = 0;
      for (const v of list.slice(0, MAX_LIGHTS - BEAM_LIGHTS)) {
        const l = spot();
        l.position.set(v.x, v.y, v.z);
        l.target.position.set(v.targetX, v.targetY, v.targetZ);
        l.color.copy(v.color);
        l.distance = v.distance;
        l.angle = v.angle;
        l.penumbra = v.penumbra;
        l.decay = 2;
        l.intensity = 0;
        l.visible = false;
        // The map keeps a share of the pool as fill (LAMP_MAP_FILL): the light brings the rest
        lamps.push({ light: l, intensity: v.intensity * (1 - LAMP_MAP_FILL) });
      }
      console.info(`[gpu] night lights: ${lamps.length} lamps`);
    },
    update(night, list: readonly HeadlightBeam[], beamCount, camera, on) {
      lit = 0;
      const k = on ? Math.max(0, Math.min(1, night)) : 0;
      for (const { light, intensity } of lamps) {
        light.visible = k > 0.02;
        light.intensity = intensity * k;
        if (light.visible) lit++;
      }
      // the other cars' beams: the nearest first
      order.length = 0;
      if (on) {
        for (let i = 0; i < beamCount; i++) {
          const b = list[i];
          if (!(b.intensity > 0)) continue;
          const d = b.pos.distanceTo(camera);
          if (d > BEAM_CULL_M) continue;
          dist[i] = d;
          order.push(i);
        }
        order.sort((a, b) => dist[a] - dist[b]);
      }
      const n = Math.min(order.length, BEAM_LIGHTS);
      while (beams.length < n) {
        const l = spot();
        l.color.set(BEAM_COLOR);
        l.angle = CONE_OUTER_RAD;
        l.penumbra = CONE_PENUMBRA;
        l.decay = HEADLIGHT_BEAM_DECAY;
        beams.push(l);
      }
      for (let i = 0; i < beams.length; i++) {
        const l = beams[i];
        if (i >= n) {
          l.visible = false;
          continue;
        }
        const b = list[order[i]];
        l.visible = true;
        l.position.copy(b.pos);
        l.target.position.copy(b.pos).addScaledVector(b.dir, 10);
        l.intensity = b.intensity;
        l.distance = Math.max(1, b.range);
        lit++;
      }
    },
    get litCount() {
      return lit;
    },
    dispose() {
      group.removeFromParent();
      for (const { light } of lamps) light.dispose();
      for (const l of beams) l.dispose();
    },
  };
  return api;
}
