import { CustomBlending, DynamicDrawUsage, LessEqualDepth, Object3D } from "three/webgpu";
import { reachHidden } from "../probe-reach";

/**
 * The fixed opaque draws of a render recorded once into a GPURenderBundle and replayed while nothing they bind changes.
 *
 * A static circuit draw that skips its uniform refresh (static-draws.ts) still costs the main thread its render object
 * lookup, three's pipeline check and ~6-10 encoder calls, every render that draws it (the view, each probe face, the
 * mirrors). Here a render's eligible draws (below) are taken out of its opaque list while it is built, and drawn at the
 * start of the opaque draws as one bundle: before the moving ones (early depth), after any draw ordered before them.
 *
 * What a bundle bakes in is GPU handles: each draw's pipeline, bind groups, vertex and index buffers and draw range.
 * Uniform contents are read when the pass runs, so every bundled draw still goes through the renderer's refresh gate
 * each render (needsRefresh, and the refresh it asks for: per-object uniforms, the shared camera uniforms, updateBefore
 * work such as the clustered lights' compute, updateAfter). A handle that changes re-records the bundle in the same
 * render. What re-records:
 *  - the set of draws: a draw taken that the bundle lacks, one in it hidden or removed (it is left in the list from
 *    then on, as is one whose instance count or draw range changes), another material or geometry
 *    on one (a draw the camera culls stays in the bundle, drawn off-screen and not refreshed, until such draws are
 *    more than half the visible ones: the culled set changes every few frames as the camera moves);
 *  - anything that would give a draw another render object in three (its material's version, its geometry, the
 *    environment / lights / fog key of the scene, the context node, receiveShadow, clipping), checked as three's
 *    RenderObjects.get does and, on any doubt, by asking it;
 *  - a pipeline: the material's pipeline state (blending, depth, side, ... compared per draw) or a refresh that hands
 *    the draw another pipeline; a pipeline not ready yet (the draw is left out, as three skips it, and recorded again);
 *  - a bind group created again, a vertex, index or storage buffer created or destroyed, a texture a bind group holds
 *    destroyed (a render target resized), a render object disposed (hooks on the backend, for the handles a bundle
 *    holds); every draw is refreshed before a re-record, the culled ones too (their bindings may be out of date);
 *  - the pass's formats or sample count, the draw range or instance count.
 * A key that keeps changing (a camera reused for views of different places) stops bundling for that camera for a while.
 *
 * Eligible: a mesh with one material and fixed transforms (`matrixAutoUpdate === false`), not skinned or batched
 * (instanced is fine: its instance count is checked each render, its buffers refreshed as three does), in the opaque
 * list (not transparent or transmissive), depth test and write on with the default depth function, no custom blending
 * or stencil, group and render order 0, no onBeforeRender/onAfterRender hook, no occlusion test or clipping group; in a render of a scene (not a shadow map: no override material) whose draws go through three's
 * renderObject or OIT's opaque pass, with opaque draws on, not an array camera or XR.
 *
 * three upgrade: check Renderer `_renderScene` still calls `_renderBundles(renderList.bundles)` before
 * `_renderObjects(renderList.opaque)`, `_renderObjectDirect`'s steps (objects.get, needsRefresh and the refreshes,
 * pipelines.updateForRender / isReady, backend.draw, updateAfter), RenderObjects.get's rebuild conditions, the backend's
 * beginBundle / finishBundle / currentSets, and WebGPUBindingUtils.createBindings / WebGPUAttributeUtils
 * createAttribute / destroyAttribute as the places handles change. `?bundles=0` turns this off.
 */

const NONE = 0;
const FULL = 2;

type Loose = { [key: string]: unknown };

interface MaterialLike extends Loose {
  id: number;
  version: number;
  transparent: boolean;
  depthTest: boolean;
  depthWrite: boolean;
  depthFunc: number;
  blending: number;
  stencilWrite: boolean;
  wireframe?: boolean;
  transmission?: number;
}
interface GeometryLike {
  id: number;
  index: unknown;
  drawRange: { start: number; count: number };
  isInstancedBufferGeometry?: boolean;
  instanceCount?: number;
}
interface ObjectLike extends Loose {
  id: number;
  isMesh?: boolean;
  matrixAutoUpdate: boolean;
  renderOrder: number;
  receiveShadow: boolean;
  geometry: GeometryLike;
  material: unknown;
  onBeforeRender: unknown;
  onAfterRender: unknown;
}
interface RenderObjectLike extends Loose {
  object: ObjectLike;
  material: MaterialLike;
  geometry: GeometryLike;
  camera: unknown;
  version: number;
  pipeline: unknown;
  drawRange: unknown;
  group: unknown;
  clippingContext: { cacheKey?: unknown } | null;
  needsGeometryUpdate: boolean;
  onDispose: (() => void) | null;
  getBindings(): { bindings: unknown[] }[];
  getVertexBuffers(): unknown[];
  getIndex(): unknown;
  getDrawParameters(): { vertexCount: number; instanceCount: number } | null;
}
interface ContextLike extends Loose {
  id: number;
  clippingContext: unknown;
  depth: boolean;
  depthTexture: unknown;
  textures: unknown[] | null;
}
interface BackendLike extends Loose {
  isWebGPUBackend?: boolean;
  get(object: unknown): Loose;
  beginBundle(context: ContextLike): void;
  finishBundle(context: ContextLike, bundle: object): void;
  draw(renderObject: RenderObjectLike, info: unknown): void;
  utils: {
    getCurrentDepthStencilFormat(c: ContextLike): unknown;
    getCurrentColorFormats(c: ContextLike): unknown[];
    getSampleCountRenderContext(c: ContextLike): number;
    getCurrentColorSpace(c: ContextLike): unknown;
  };
  bindingUtils: { createBindings(bindGroup: unknown, ...rest: unknown[]): unknown; deleteBindGroupData?(bindGroup: unknown): unknown };
  attributeUtils: { createAttribute(attribute: unknown, usage: number): unknown; destroyAttribute(attribute: unknown): unknown };
  destroyTexture?(texture: unknown, ...rest: unknown[]): unknown;
}
interface BindingLike {
  isSampledTexture?: boolean;
  isStorageBuffer?: boolean;
  texture?: object | null;
  attribute?: object | null;
}
interface RendererLike extends Loose {
  backend: BackendLike;
  info: { update(object: unknown, count: number, instanceCount: number): void };
  opaque: boolean;
  _renderObjectFunction: unknown;
  _currentRenderObjectFunction: (...args: unknown[]) => void;
  _currentRenderContext: ContextLike | null;
  _currentRenderBundle: unknown;
  _renderBundles(bundles: unknown[], scene: unknown, lightsNode: unknown): void;
  getRenderTarget?(): unknown;
  _renderObjects(list: unknown[], camera: unknown, scene: unknown, lightsNode: unknown, passId?: string | null): void;
  _objects: { get(...args: unknown[]): RenderObjectLike };
  _nodes: {
    needsRefresh(ro: RenderObjectLike): number;
    updateBefore(ro: RenderObjectLike): void;
    updateForRender(ro: RenderObjectLike): void;
    updateAfter(ro: RenderObjectLike): void;
    getCacheKey(scene: unknown, lightsNode: unknown): number;
  };
  _geometries: { updateForRender(ro: RenderObjectLike): void };
  _bindings: { updateForRender(ro: RenderObjectLike): void; updateSharedForRender(ro: RenderObjectLike): void };
  _pipelines: { updateForRender(ro: RenderObjectLike): void; isReady(ro: RenderObjectLike): boolean };
  lighting: { enabled?: boolean };
  contextNode: { id: number; version: number };
  xr?: { isPresenting?: boolean };
}
interface ListItemLike {
  object: ObjectLike;
  geometry: GeometryLike;
  material: MaterialLike;
  group: unknown;
  clippingContext: unknown;
  groupOrder: number;
  renderOrder: number;
}

/** The material's fields a pipeline depends on (WebGPUBackend.needsRenderUpdate), in one fixed order */
const PIPELINE_FIELDS = [
  "transparent",
  "blending",
  "premultipliedAlpha",
  "blendSrc",
  "blendDst",
  "blendEquation",
  "blendSrcAlpha",
  "blendDstAlpha",
  "blendEquationAlpha",
  "colorWrite",
  "depthWrite",
  "depthTest",
  "depthFunc",
  "stencilWrite",
  "stencilFunc",
  "stencilFail",
  "stencilZFail",
  "stencilZPass",
  "stencilFuncMask",
  "stencilWriteMask",
  "polygonOffset",
  "polygonOffsetFactor",
  "polygonOffsetUnits",
  "side",
  "alphaToCoverage",
  "wireframe",
] as const;

/** One draw of a bundle */
interface Entry {
  object: ObjectLike;
  material: MaterialLike;
  geometry: GeometryLike;
  index: unknown;
  clippingContext: unknown;
  ro: RenderObjectLike | null;
  /** Its material's pipeline fields when recorded */
  fields: unknown[];
  receiveShadow: boolean;
  drawStart: number;
  drawCount: number;
  /** Instances drawn (the object's `count`, an instanced geometry's `instanceCount`) when recorded */
  objectCount: unknown;
  geometryCount: unknown;
  /** Counted into the renderer's info on a replay (what backend.draw counts when it encodes) */
  vertexCount: number;
  instanceCount: number;
  /** In the recorded bundle (false: its pipeline was not ready, or it has no instances) */
  drawn: boolean;
  /** Left out because its pipeline was not ready */
  waiting: boolean;
  refresh: number;
  /** Its z in the render it was taken from (the recorded order, front to back) */
  z: number;
  /** The list (its `tick`) that last took it: not taken in this render's list, it was culled (kept) or hidden */
  seen: number;
}

/** A render's bundle: one per render context and camera */
interface Bundle {
  context: ContextLike;
  camera: unknown;
  entries: Entry[];
  byObject: Map<ObjectLike, Entry>;
  /** The draws taken from the render being built (object, material, z, clipping), reused */
  taken: ListItemLike[];
  takenZ: number[];
  takenCount: number;
  /** The list being built for it (`ticks` when it began) */
  tick: number;
  /** Per object id: the list that culled it (a culled draw stays in the bundle, off-screen; a hidden one doesn't) */
  culledAt: Int32Array;
  key: { env: number; ctxId: number; ctxVersion: number; clip: unknown; formats: string; scene: unknown; lights: unknown };
  /** Its GPURenderBundle's DataMap key (the backend keeps `bundleGPU` on it) */
  handle: object;
  gpu: unknown;
  epoch: number;
  /** Renders it ran in and re-recorded in, over the current window */
  runs: number;
  records: number;
  offUntil: number;
  /** Since the stats' last reset (`?profile`) */
  totalRuns: number;
  totalRecords: number;
  why: { [reason: string]: number };
  /** The render list it was taken from in this render (and that list's opaque array) */
  list: unknown;
}

export interface StaticBundleStats {
  enabled: boolean;
  /** Renders into a cube target (the reflection probe's faces) bundle too (`?profile` A/B) */
  cubes: boolean;
  /** Renders that drew a bundle, re-recorded one, and draws replayed / recorded, since the last reset */
  runs: number;
  records: number;
  replayed: number;
  recorded: number;
  /** Why bundles were recorded again */
  reasons: { [reason: string]: number };
  /** Bundles stopped for a while (their key kept changing) */
  stopped: number;
  /** (`?profile`, when set to an object) draws of bundling renders left in their list, by reason */
  rejects: { [reason: string]: number } | null;
  /** Live bundles and their draws (`?profile`) */
  list(): { context: number; camera: string; draws: number; runs: number; records: number; why: { [reason: string]: number }; off: boolean }[];
  /** (`?profile`) called with each draw a bundling render left in its list, and why */
  onReject?: (reason: string, object: unknown, material: unknown) => void;
  reset(): void;
}

/** Object functions under which a render's opaque draws are drawn as three's renderObject draws them */
const plainOpaque = new WeakSet<object>();

/** `fn` (a render object function) draws every opaque draw with three's renderObject (OIT's opaque pass) */
export function markPlainOpaque(fn: object): void {
  plainOpaque.add(fn);
}

const baseBeforeRender = Object3D.prototype.onBeforeRender;
const baseAfterRender = Object3D.prototype.onAfterRender;

function fieldsOf(material: MaterialLike, into?: unknown[]): unknown[] {
  const out = into ?? new Array(PIPELINE_FIELDS.length);
  for (let i = 0; i < PIPELINE_FIELDS.length; i++) out[i] = material[PIPELINE_FIELDS[i]];
  return out;
}

function fieldsHold(material: MaterialLike, fields: unknown[]): boolean {
  for (let i = 0; i < PIPELINE_FIELDS.length; i++) if (material[PIPELINE_FIELDS[i]] !== fields[i]) return false;
  return true;
}

/** Why a draw can't live in a bundle ("": it can; the object and material side, the render's is checked per list) */
function ineligible(object: ObjectLike, geometry: GeometryLike, material: MaterialLike, group: unknown, groupOrder: number): string {
  if (group !== null) return "group";
  if (groupOrder !== 0 || object.renderOrder !== 0) return "order";
  if (object.isMesh !== true || object.isSkinnedMesh === true || object.isBatchedMesh === true || object.isQuadMesh === true) return "kind";
  if (object.matrixAutoUpdate !== false) return "moving";
  if (object.occlusionTest === true) return "occlusion";
  // Instances written as it goes (the AI pool, repacked scenery tiles): their count moves, the bundle would keep re-recording
  const instances = object.instanceMatrix as { usage?: number } | null | undefined;
  if ((instances && instances.usage === DynamicDrawUsage) || (object.userData as Loose | undefined)?.lcInstanceWriter === true) return "writer";
  if (object.onBeforeRender !== baseBeforeRender || object.onAfterRender !== baseAfterRender) return "hooks";
  if (
    material.transparent === true ||
    (material.transmission ?? 0) > 0 ||
    (material.transmissionNode as { isNode?: boolean } | null)?.isNode === true ||
    (material.backdropNode as { isNode?: boolean } | null)?.isNode === true
  ) {
    return "see-through";
  }
  if (material.depthTest !== true || material.depthWrite !== true || material.depthFunc !== LessEqualDepth) return "depth";
  if (material.blending === CustomBlending || material.stencilWrite === true || material.wireframe === true) return "state";
  return "";
}

export interface StaticBundler {
  stats: StaticBundleStats;
  /** A render's list is being built (after `begin`): whether its eligible draws go to a bundle */
  beginList(renderList: unknown, scene: unknown, camera: unknown, context: unknown): boolean;
  /** An object of the list being built was frustum-culled */
  culled(object: unknown): void;
  /** A draw of the list being built: true when the bundle took it */
  take(object: unknown, geometry: unknown, material: unknown, groupOrder: number, z: number, group: unknown, clippingContext: unknown): boolean;
  /** The list is built: its bundle goes into the list's bundles (drawn before its opaque draws) */
  finishList(renderList: unknown): void;
}

/**
 * How many runs a bundle's window spans, and how many of them may re-record before it stops (a re-record costs about
 * what drawing one by one does: a bundle pays while most runs replay)
 */
const WINDOW = 16;
const MAX_RECORDS = 12;
/** Lists begun (all renders) while a stopped bundle stays off (~10 s on Ultra) */
const STOP_RENDERS = 30000;

/** Installs bundling on the renderer (once, after init, WebGPU backend only); null when three's internals differ */
export function installStaticBundles(renderer: unknown): StaticBundler | null {
  const r = renderer as RendererLike;
  const backend = r.backend;
  if (!backend?.isWebGPUBackend || typeof backend.beginBundle !== "function" || typeof r._renderBundles !== "function" || typeof r._renderObjects !== "function") return null;
  if (!backend.bindingUtils?.createBindings || !backend.attributeUtils?.createAttribute || !r._objects || !r._nodes || !r._pipelines) return null;
  const existing = (r as Loose).__lcStaticBundles as StaticBundler | undefined;
  if (existing) return existing;

  /** Handles some bundle holds: a change to one re-records every bundle (rare: a resize, a new texture, a dispose) */
  const heldGroups = new WeakSet<object>();
  const heldBuffers = new WeakSet<object>();
  const heldTextures = new WeakSet<object>();
  let epoch = 0;
  const bindingUtils = backend.bindingUtils;
  const createBindings = bindingUtils.createBindings.bind(bindingUtils);
  bindingUtils.createBindings = (bindGroup: unknown, ...rest: unknown[]) => {
    if (bindGroup && heldGroups.has(bindGroup as object)) epoch++;
    return createBindings(bindGroup, ...rest);
  };
  if (typeof bindingUtils.deleteBindGroupData === "function") {
    const del = bindingUtils.deleteBindGroupData.bind(bindingUtils);
    bindingUtils.deleteBindGroupData = (bindGroup: unknown) => {
      if (bindGroup && heldGroups.has(bindGroup as object)) epoch++;
      return del(bindGroup);
    };
  }
  const attributeUtils = backend.attributeUtils;
  const createAttribute = attributeUtils.createAttribute.bind(attributeUtils);
  const destroyAttribute = attributeUtils.destroyAttribute.bind(attributeUtils);
  // (a vertex buffer is the attribute, or an interleaved attribute's buffer)
  const heldBuffer = (attribute: unknown): boolean =>
    attribute !== null && typeof attribute === "object" && (heldBuffers.has(attribute) || heldBuffers.has(((attribute as { data?: object }).data ?? attribute) as object));
  attributeUtils.createAttribute = (attribute: unknown, usage: number) => {
    if (heldBuffer(attribute)) epoch++;
    return createAttribute(attribute, usage);
  };
  attributeUtils.destroyAttribute = (attribute: unknown) => {
    if (heldBuffer(attribute)) epoch++;
    return destroyAttribute(attribute);
  };
  // A texture some bundle binds, destroyed (a render target resized, a texture disposed): its view in the bind groups
  // is dead until the bindings are refreshed
  if (typeof backend.destroyTexture === "function") {
    const destroyTexture = backend.destroyTexture.bind(backend);
    backend.destroyTexture = (texture: unknown, ...rest: unknown[]) => {
      if (texture && heldTextures.has(texture as object)) epoch++;
      return destroyTexture(texture, ...rest);
    };
  }
  /** Objects that changed their draw range or visibility while bundled: left in the list from then on */
  const volatile = new WeakSet<object>();
  /** Render objects some bundle holds, with their dispose hooked */
  const heldObjects = new WeakSet<object>();
  const hold = (ro: RenderObjectLike) => {
    if (heldObjects.has(ro)) return;
    heldObjects.add(ro);
    const own = ro.onDispose;
    ro.onDispose = () => {
      epoch++;
      own?.();
    };
  };

  // (by render context, then camera: a session's bundles go with its cameras; the renderer outlives sessions)
  const bundles = new WeakMap<ContextLike, WeakMap<object, Bundle>>();
  /** Lists begun (a stopped bundle's clock) */
  let ticks = 0;
  /** The bundle of the list being built, or null */
  let building: Bundle | null = null;
  /** Bundles waiting for their list's opaque draws (by the opaque array) */
  const pending = new Map<unknown, Bundle>();
  const sentinels = new WeakMap<Bundle, { lcBundle: Bundle }>();

  const stats: StaticBundleStats = {
    enabled: true,
    // (the probe's faces: their sets change as the probe follows the car, re-recording 20-45 % of runs for no gain on
    // the main thread, and the culled draws a bundle keeps cost the GPU)
    cubes: false,
    runs: 0,
    records: 0,
    replayed: 0,
    recorded: 0,
    reasons: {},
    stopped: 0,
    rejects: null,
    list() {
      const out: ReturnType<StaticBundleStats["list"]> = [];
      for (const b of live) {
        const c = b.camera as { type?: string; name?: string };
        out.push({ context: b.context.id, camera: `${c.type ?? "?"}${c.name ? ":" + c.name : ""}`, draws: b.entries.length, runs: b.totalRuns, records: b.totalRecords, why: b.why, off: b.offUntil > ticks });
      }
      return out;
    },
    reset() {
      this.runs = this.records = this.replayed = this.recorded = this.stopped = 0;
      this.reasons = {};
      for (const b of live) {
        b.totalRuns = b.totalRecords = 0;
        b.why = {};
      }
    },
  };
  /** Bundles made, for the `?profile` listing only (held weakly through their cameras otherwise) */
  const live = new Set<Bundle>();
  const listing = typeof window !== "undefined" && new URLSearchParams(window.location.search).has("profile");
  const because = (reason: string) => {
    stats.reasons[reason] = (stats.reasons[reason] ?? 0) + 1;
  };

  const bundleFor = (context: ContextLike, camera: object): Bundle => {
    let byCamera = bundles.get(context);
    if (!byCamera) bundles.set(context, (byCamera = new WeakMap()));
    let b = byCamera.get(camera);
    if (!b) {
      b = {
        context,
        camera,
        entries: [],
        byObject: new Map(),
        taken: [],
        takenZ: [],
        takenCount: 0,
        tick: 0,
        culledAt: new Int32Array(1024),
        key: { env: NaN, ctxId: -1, ctxVersion: -1, clip: undefined, formats: "", scene: null, lights: null },
        handle: {},
        gpu: null,
        epoch: -1,
        runs: 0,
        records: 0,
        offUntil: 0,
        totalRuns: 0,
        totalRecords: 0,
        why: {},
        list: null,
      };
      byCamera.set(camera, b);
      if (listing) {
        if (live.size > 64) live.clear();
        live.add(b);
      }
    }
    return b;
  };

  const bundler: StaticBundler = {
    stats,
    beginList(renderList, scene, camera, context) {
      building = null;
      ticks++;
      if (!stats.enabled || !scene || !camera || !context) return false;
      const fn = r._renderObjectFunction;
      if (fn && !(typeof fn === "function" && plainOpaque.has(fn))) return false;
      const s = scene as Loose;
      const cam = camera as Loose;
      if (s.isScene !== true || s.overrideMaterial != null || cam.isArrayCamera === true || r.opaque !== true || r.xr?.isPresenting === true || r._currentRenderBundle) return false;
      if (!stats.cubes && (r.getRenderTarget?.() as { isCubeRenderTarget?: boolean } | null)?.isCubeRenderTarget === true) return false;
      const b = bundleFor(context as ContextLike, camera as object);
      if (b.offUntil > ticks) return false;
      b.takenCount = 0;
      b.tick = ticks;
      b.list = renderList;
      building = b;
      return true;
    },
    culled(object) {
      const b = building;
      const o = object as ObjectLike;
      if (b === null || o.matrixAutoUpdate !== false) return;
      let at = b.culledAt;
      if (o.id >= at.length) {
        const grown = new Int32Array(Math.max(o.id + 1, at.length * 2));
        grown.set(at);
        b.culledAt = at = grown;
      }
      at[o.id] = b.tick;
    },
    take(object, geometry, material, groupOrder, z, group, clippingContext) {
      const b = building;
      if (b === null) return false;
      const o = object as ObjectLike;
      const m = material as MaterialLike;
      const why = clippingContext !== b.context.clippingContext ? "clipping" : volatile.has(o) ? "volatile" : ineligible(o, geometry as GeometryLike, m, group, groupOrder);
      if (why !== "") {
        if (stats.rejects !== null) stats.rejects[why] = (stats.rejects[why] ?? 0) + 1;
        stats.onReject?.(why, object, material);
        return false;
      }
      let item = b.taken[b.takenCount];
      if (!item) b.taken.push((item = { object: o, geometry: geometry as GeometryLike, material: m, group: null, clippingContext, groupOrder: 0, renderOrder: 0 }));
      item.object = o;
      item.geometry = geometry as GeometryLike;
      item.material = m;
      item.clippingContext = clippingContext;
      b.takenZ[b.takenCount] = z;
      b.takenCount++;
      return true;
    },
    finishList(renderList) {
      const b = building;
      building = null;
      if (b === null || b.takenCount === 0 || b.list !== renderList) return;
      let s = sentinels.get(b);
      if (!s) sentinels.set(b, (s = { lcBundle: b }));
      (renderList as { pushBundle(x: unknown): void }).pushBundle(s);
    },
  };

  // The list's bundles are drawn before its opaque draws: ours waits for them (after any draw ordered before it)
  const renderBundles = r._renderBundles;
  r._renderBundles = function (this: RendererLike, list: unknown[], scene: unknown, lightsNode: unknown): void {
    let others: unknown[] | null = null;
    let ours: Bundle | null = null;
    for (const x of list) {
      const b = (x as { lcBundle?: Bundle }).lcBundle;
      if (b) ours = b;
      else (others ??= []).push(x);
    }
    if (others) renderBundles.call(this, others, scene, lightsNode);
    if (!ours || this.opaque !== true) return;
    const opaque = (ours.list as { opaque?: unknown[] } | null)?.opaque;
    if (opaque && opaque.length > 0) pending.set(opaque, ours);
    else if (opaque) pending.delete(opaque);
    else run(ours, scene, lightsNode);
  };
  const renderObjects = r._renderObjects;
  r._renderObjects = function (this: RendererLike, list: unknown[], camera: unknown, scene: unknown, lightsNode: unknown, passId: string | null = null): void {
    const b = pending.size > 0 ? pending.get(list) : undefined;
    if (b === undefined) {
      renderObjects.call(this, list, camera, scene, lightsNode, passId);
      return;
    }
    pending.delete(list);
    const items = list as ListItemLike[];
    let split = 0;
    while (split < items.length && (items[split].groupOrder < 0 || (items[split].groupOrder === 0 && items[split].renderOrder < 0))) split++;
    const draw = this._currentRenderObjectFunction;
    for (let i = 0; i < split; i++) {
      const it = items[i];
      draw.call(this, it.object, scene, camera, it.geometry, it.material, it.group, lightsNode, it.clippingContext, passId);
    }
    run(b, scene, lightsNode);
    for (let i = split; i < items.length; i++) {
      const it = items[i];
      draw.call(this, it.object, scene, camera, it.geometry, it.material, it.group, lightsNode, it.clippingContext, passId);
    }
  };

  const formatsOf = (context: ContextLike): string => {
    const u = backend.utils;
    return `${String(u.getCurrentDepthStencilFormat(context))}|${u.getSampleCountRenderContext(context)}|${String(u.getCurrentColorSpace(context))}|${u.getCurrentColorFormats(context).join(",")}`;
  };

  /** objectFor asked three (RenderObjects.get) */
  let asked = false;
  /** The render object three would draw `e` with now: `e.ro` while nothing RenderObjects.get checks has changed */
  const objectFor = (e: Entry, scene: unknown, camera: unknown, lightsNode: unknown, context: ContextLike, sure: boolean): RenderObjectLike => {
    const ro = e.ro;
    if (sure && ro !== null && ro.version === e.material.version && ro.geometry === e.object.geometry && ro.object.receiveShadow === e.receiveShadow && !ro.needsGeometryUpdate) {
      ro.camera = camera;
      asked = false;
      return ro;
    }
    asked = true;
    return r._objects.get(e.object, e.material, scene, camera, lightsNode, context, e.clippingContext, null);
  };

  /** Draws the bundle of this render: refreshes, re-records when a handle changed, executes */
  function run(b: Bundle, scene: unknown, lightsNode: unknown): void {
    stats.runs++;
    const context = r._currentRenderContext;
    const camera = b.camera;
    if (context !== b.context) {
      // (not expected: drawn as the list would have drawn them)
      because("context");
      drawDirect(b, scene, camera, lightsNode);
      return;
    }
    let reason = "";
    if (b.gpu === null) reason = "new";
    else if (b.epoch !== epoch) reason = "handles";
    // The set of draws: every draw taken must be in the bundle; one in the bundle that wasn't taken must have been
    // culled (it stays, drawn off-screen, until there are too many of those), not hidden or removed
    const n = b.takenCount;
    const tick = b.tick;
    if (reason === "") {
      for (let i = 0; i < n; i++) {
        const it = b.taken[i];
        const e = b.byObject.get(it.object);
        if (e === undefined || e.material !== it.material || e.geometry !== it.geometry || e.clippingContext !== it.clippingContext) {
          reason = "set";
          break;
        }
        e.seen = tick;
      }
    }
    if (reason === "") {
      const at = b.culledAt;
      for (const e of b.entries) {
        // (a probe face's finer cull hides meshes with nothing inside the face: as culled)
        if (e.seen !== tick && at[e.object.id] !== tick && !reachHidden.has(e.object as never)) {
          reason = "hidden";
          // One that comes and goes (a level of detail, a lamp's halo) is drawn from the list from now on
          volatile.add(e.object);
          break;
        }
      }
      if (reason === "" && b.entries.length - n > Math.max(24, n >> 1)) reason = "shrink";
    }
    // What three keys render objects on, for the whole render
    const key = b.key;
    const env = r._nodes.getCacheKey(scene, lightsNode);
    const ctxNode = r.contextNode;
    const clip = (context.clippingContext as { cacheKey?: unknown } | null)?.cacheKey;
    let sure = key.env === env && key.ctxId === ctxNode.id && key.ctxVersion === ctxNode.version && key.clip === clip && key.scene === scene && key.lights === lightsNode;
    if (!sure) {
      key.env = env;
      key.ctxId = ctxNode.id;
      key.ctxVersion = ctxNode.version;
      key.clip = clip;
      key.scene = scene;
      key.lights = lightsNode;
    }
    const formats = formatsOf(context);
    if (key.formats !== formats) {
      key.formats = formats;
      if (reason === "") reason = "formats";
    }
    if (reason !== "") {
      // A new set: entries made again in this render's order (front to back), the culled ones kept unless too many
      rebuildEntries(b, reason !== "shrink");
      sure = false;
    }
    const nodes = r._nodes;
    const entries = b.entries;
    // Every draw's render object and refresh (as _renderObjectDirect does, before the bundle is encoded)
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      // Culled: off-screen, nothing of it shows (refreshed when it is taken again, or the bundle recorded)
      if (e.seen !== tick) {
        e.refresh = NONE;
        continue;
      }
      const why = refreshEntry(e, scene, camera, lightsNode, context, sure);
      if (reason === "") reason = why;
    }
    // A refresh can create handles (a new bind group, a buffer): seen here
    if (reason === "" && b.epoch !== epoch) reason = "handles";
    const data = backend.get(context);
    if (reason !== "") {
      // The culled draws are encoded too: their bindings brought up to date first (a texture or buffer they bind may
      // have been made again since they were last refreshed)
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        if (e.seen !== tick) refreshEntry(e, scene, camera, lightsNode, context, sure);
      }
      record(b, context);
      because(reason);
      b.records++;
      b.totalRecords++;
      b.why[reason] = (b.why[reason] ?? 0) + 1;
    } else {
      const info = r.info;
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        if (e.drawn) info.update(e.object, e.vertexCount, e.instanceCount);
      }
      stats.replayed += entries.length;
    }
    b.runs++;
    b.totalRuns++;
    if (b.gpu !== null) {
      const pass = data.currentPass as { executeBundles(list: unknown[]): void } | null;
      pass?.executeBundles([b.gpu]);
      // A pass's pipeline, bind groups and buffers are unset after its bundles run
      data.currentSets = { attributes: {}, bindingGroups: [], pipeline: null, index: null };
    }
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (e.refresh !== NONE && e.drawn) nodes.updateAfter(e.ro!);
    }
    // A key that keeps changing: drawn as three draws for a while
    if (b.runs >= WINDOW) {
      if (b.records > MAX_RECORDS) {
        b.offUntil = ticks + STOP_RENDERS;
        stats.stopped++;
        b.gpu = null;
      }
      b.runs = 0;
      b.records = 0;
    }
  }

  /**
   * A draw's render object (three's, when anything it is keyed on may have changed) and the refresh the gate asks for,
   * as _renderObjectDirect makes them; why the bundle must be recorded again for it ("": nothing)
   */
  function refreshEntry(e: Entry, scene: unknown, camera: unknown, lightsNode: unknown, context: ContextLike, sure: boolean): string {
    const nodes = r._nodes;
    let reason = "";
    const ro = objectFor(e, scene, camera, lightsNode, context, sure);
    // Asked of three (a first draw, or something it keys render objects on may have changed): encoded again
    if (asked) {
      if (e.ro !== null) reason = "object";
      e.ro = ro;
    }
    ro.drawRange = e.geometry.drawRange;
    ro.group = null;
    const refresh = nodes.needsRefresh(ro);
    e.refresh = refresh;
    if (refresh === FULL) {
      nodes.updateBefore(ro);
      r._geometries.updateForRender(ro);
      nodes.updateForRender(ro);
      r._bindings.updateForRender(ro);
      const pipeline = ro.pipeline;
      r._pipelines.updateForRender(ro);
      if (ro.pipeline !== pipeline && reason === "") reason = "pipeline";
    } else if (refresh !== NONE) {
      nodes.updateBefore(ro);
      nodes.updateForRender(ro);
      r._bindings.updateSharedForRender(ro);
    }
    if (reason !== "") return reason;
    if (!fieldsHold(e.material, e.fields)) return "material";
    if (
      e.geometry.index !== e.index ||
      e.geometry.drawRange.start !== e.drawStart ||
      e.geometry.drawRange.count !== e.drawCount ||
      e.object.count !== e.objectCount ||
      e.geometry.instanceCount !== e.geometryCount
    ) {
      // (instances repacked as it goes: drawn from the list from now on)
      volatile.add(e.object);
      return "range";
    }
    if (e.waiting && r._pipelines.isReady(ro)) return "pending";
    return "";
  }

  /** The bundle's entries made again from the draws taken in this render (front to back), and the culled ones kept */
  function rebuildEntries(b: Bundle, keepCulled: boolean): void {
    const old = b.byObject;
    const byObject = new Map<ObjectLike, Entry>();
    const entries: Entry[] = [];
    const tick = b.tick;
    if (keepCulled) {
      const at = b.culledAt;
      for (const e of b.entries) {
        if (e.seen !== tick && (at[e.object.id] === tick || reachHidden.has(e.object as never)) && e.ro !== null && e.object.material === e.material && e.object.geometry === e.geometry) {
          entries.push(e);
          byObject.set(e.object, e);
        }
      }
    }
    for (let i = 0; i < b.takenCount; i++) {
      const it = b.taken[i];
      let e = old.get(it.object);
      if (e === undefined || e.material !== it.material || e.geometry !== it.geometry) {
        e = {
          object: it.object,
          material: it.material,
          geometry: it.geometry,
          index: it.geometry.index,
          clippingContext: it.clippingContext,
          ro: null,
          fields: [],
          receiveShadow: it.object.receiveShadow,
          drawStart: 0,
          drawCount: 0,
          objectCount: undefined,
          geometryCount: undefined,
          vertexCount: 0,
          instanceCount: 0,
          drawn: false,
          waiting: false,
          refresh: NONE,
          z: 0,
          seen: tick,
        };
      }
      e.clippingContext = it.clippingContext;
      e.z = b.takenZ[i];
      e.seen = tick;
      entries.push(e);
      byObject.set(it.object, e);
    }
    entries.sort((x, y) => x.z - y.z || x.object.id - y.object.id);
    b.entries = entries;
    b.byObject = byObject;
  }

  /** Encodes the bundle again from its entries (render objects and refreshes are current) */
  function record(b: Bundle, context: ContextLike): void {
    backend.beginBundle(context);
    const info = r.info;
    let drawnCount = 0;
    for (const e of b.entries) {
      const ro = e.ro!;
      e.receiveShadow = e.object.receiveShadow;
      e.index = e.geometry.index;
      e.drawStart = e.geometry.drawRange.start;
      e.drawCount = e.geometry.drawRange.count;
      e.objectCount = e.object.count;
      e.geometryCount = e.geometry.instanceCount;
      fieldsOf(e.material, e.fields);
      hold(ro);
      // (refreshed above: this render's pipeline check, as three makes it after the refresh)
      if (e.refresh !== FULL) r._pipelines.updateForRender(ro);
      // (no instances: three draws nothing either)
      const params = ro.getDrawParameters();
      const ready = r._pipelines.isReady(ro);
      e.waiting = !ready;
      e.drawn = params !== null && ready;
      if (!e.drawn) continue;
      e.vertexCount = params!.vertexCount;
      e.instanceCount = params!.instanceCount;
      backend.draw(ro, info);
      drawnCount++;
      for (const group of ro.getBindings()) {
        heldGroups.add(group);
        for (const binding of group.bindings as BindingLike[]) {
          if (binding.isSampledTexture && binding.texture) heldTextures.add(binding.texture);
          else if (binding.isStorageBuffer && binding.attribute) heldBuffers.add(binding.attribute);
        }
      }
      for (const vb of ro.getVertexBuffers()) if (vb && typeof vb === "object") heldBuffers.add(vb as object);
      const index = ro.getIndex();
      if (index && typeof index === "object") heldBuffers.add(index as object);
    }
    backend.finishBundle(context, b.handle);
    b.gpu = backend.get(b.handle).bundleGPU ?? null;
    b.epoch = epoch;
    stats.records++;
    stats.recorded += drawnCount;
  }

  /** The bundle's draws drawn one by one (as the list would have) */
  function drawDirect(b: Bundle, scene: unknown, camera: unknown, lightsNode: unknown): void {
    const draw = r._currentRenderObjectFunction;
    for (let i = 0; i < b.takenCount; i++) {
      const it = b.taken[i];
      draw.call(r, it.object, scene, camera, it.geometry, it.material, null, lightsNode, it.clippingContext, null);
    }
  }

  (r as Loose).__lcStaticBundles = bundler;
  return bundler;
}
