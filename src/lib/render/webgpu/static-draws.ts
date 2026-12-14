import { DynamicDrawUsage } from "three/webgpu";
import { modelNormalMatrix, modelWorldMatrixInverse, velocity } from "three/tsl";

/**
 * Static draws skip three's per-draw uniform refresh when nothing they read has changed.
 *
 * three (r187) refreshes a draw in full (every node's update, every uniform of the object's buffer compared and
 * uploaded) whenever its material holds a node (`NodeMaterialObserver.hasNode`) or the pass writes velocity (Ultra's
 * TAA): every material the node patches touch, so nearly every draw on Ultra. At RISE that was ~65 % of the main
 * thread's per-draw cost, for circuit and scenery draws whose uniforms never change. three's own static path
 * (`object.static`) is gated behind the same `hasNode` and skips the material check besides.
 *
 * This replaces the renderer's refresh gate (`NodeManager.needsRefresh`, an instance override) for draws of objects
 * whose transforms are fixed (`matrixAutoUpdate === false`, as `freezeStaticTransforms` leaves the circuit; and the post
 * chain's full-screen quads, ~45 draws a frame on Ultra): such a
 * draw is refreshed in full only when something its object buffer or textures hold has changed. What decides it:
 *  - three's own checks (`NodeMaterialObserver.equals`): world matrix, the material's properties three tracks, output
 *    target, geometry and attribute versions, instancing, lights' shadow maps, environment;
 *  - every other uniform in the object's buffer, read again and compared with the value it last uploaded (references
 *    to shared state, uniforms the code writes, per-object callbacks: run through the node frame as three would),
 *    except the ones that depend on the world matrix alone (model matrices, normal matrix, velocity's previous matrix);
 *  - every texture and sampler binding of the object: the node's texture and its version.
 * A draw whose object moved, or whose instance buffers changed, is refreshed for two frames (velocity's previous
 * matrix, or three's previous-instance buffer, catches up). A draw that passes
 * takes three's static split: the first draw of its shader per render updates the shared (camera, frame) uniforms,
 * the others draw as they are. Under an override material (a shadow pass: one material for every draw, given each
 * draw's alpha test and maps without a version) the material's uniforms are watched too. Skinned meshes, buffers
 * with dynamic usage (three uploads those on every full refresh, version or not, and writers rely on it: the pools,
 * crowds, grass, tree batches), storage buffers the CPU writes or per-object updates of an unknown kind keep three's
 * path. A storage buffer only a compute pass writes (Ultra's night: the clustered lights' `lightIndexes`, bound to
 * every lit draw) is watched as the buffer it is and its version: the GPU fills it each frame, a skipped refresh keeps
 * the same buffer bound, and a new or re-uploaded one refreshes in full. The textures that compute pass reads (the
 * lights' data, sorted again for every render's camera) are uploaded by the compute's own bindings before any draw of
 * the render (markComputeUploaded): a new version of one alone does not refresh a draw.
 *
 * Instance writers (`userData.lcInstanceWriter`: the AI pool's parts, opponent-instanced-pool.ts) are fixed objects
 * whose instance buffers are written again for every render (dynamic usage). Everything else they read is checked as
 * a static draw's is (three's observer is told of the buffers' new versions first, so its other checks still run);
 * when it all holds, the draw uploads its buffers and takes the shared refresh instead of a full one (each draw of
 * a writer is at least a shared refresh: its previous-instance buffer is copied after the draw).
 *
 * three upgrade: check `NodeManager.needsRefresh` / `NodeMaterialObserver.needsRefresh` / `equals` still have these
 * names and meanings, that `ReferenceNode.node`, `Object3DNode.uniformNode` / `.scope` hold, and `RenderObjectRefreshType`
 * is still NONE 0 / SHARED 1 / FULL 2. `?staticDraws=0` keeps three's gate, to compare.
 */

const NONE = 0;
const SHARED = 1;
const FULL = 2;

/** Object3DNode scopes that depend on the object's world matrix alone (not the camera) */
const MATRIX_SCOPES = new Set(["worldMatrix", "position", "scale", "direction", "radius"]);

interface InstancedLike {
  instanceMatrix?: { version: number } | null;
  instanceColor?: { version: number } | null;
}
interface Loose {
  [key: string]: unknown;
}
type NodeLike = Loose & {
  id: number;
  updateType: string;
  value?: unknown;
  update?(frame: unknown): unknown;
  getUpdateType(frame: unknown): string;
  updateReference(frame: unknown): object;
};
interface UniformEntry {
  nodeUniform?: { node?: NodeLike };
}
interface BindingLike extends Loose {
  groupNode?: { shared?: boolean };
  uniforms?: UniformEntry[];
  isSampledTexture?: boolean;
  isSampler?: boolean;
  isStorageBuffer?: boolean;
  isNodeUniformsGroup?: boolean;
  isNodeUniformBuffer?: boolean;
  isUniformBuffer?: boolean;
  textureNode?: { value?: { version?: number } };
  texture?: { version?: number } | null;
  version?: number;
  /** (storage) its attribute: the node's value */
  attribute?: { version: number; usage?: number } | null;
}
interface BindGroupLike {
  bindings: BindingLike[];
}
interface BuilderStateLike {
  updateNodes: NodeLike[];
  updateBeforeNodes: NodeLike[];
  updateAfterNodes: NodeLike[];
}
interface MonitorLike {
  renderId: number;
  hasAnimation: boolean;
  refreshUniforms: string[];
  firstInitialization(ro: RenderObjectLike): boolean;
  hasDynamicInstancing(object: unknown): boolean;
  getRenderObjectData(ro: RenderObjectLike): Loose & { outputTarget: unknown; attributesDisposeVersion: number; worldMatrix: { equals(m: unknown): boolean } };
  getOutputTarget(renderer: unknown): unknown;
  hasDisposedAttributes(ro: RenderObjectLike, data: unknown): boolean;
  getLights(lightsNode: unknown, renderId: number): unknown;
  equals(ro: RenderObjectLike, lights: unknown, renderId: number): boolean;
  getGeometryData(geometry: unknown): { attributes?: { [name: string]: { id: unknown; version: number } } };
}
interface AttributeLike {
  id?: number;
  version?: number;
  isInterleavedBufferAttribute?: boolean;
  data?: { uuid: string; version: number };
}
interface RenderObjectLike {
  object: Loose & { matrixAutoUpdate: boolean; matrixWorld: unknown; isSkinnedMesh?: boolean; isBatchedMesh?: boolean; isQuadMesh?: boolean };
  lightsNode: unknown;
  geometry: { attributes: { [name: string]: AttributeLike } };
  _geometries: { attributes: { disposeVersion: number } };
  getMonitor(): MonitorLike;
  getNodeBuilderState(): BuilderStateLike;
  getBindings(): BindGroupLike[];
  getAttributes(): { usage?: number }[];
}
interface NodeFrameLike {
  renderId: number;
  frameId: number;
  renderer: unknown;
  updateMap: WeakMap<object, { renderId: number; frameId: number }>;
  updateNode(node: NodeLike): void;
}
interface NodeManagerLike {
  needsRefresh(ro: RenderObjectLike): number;
  updateGroup(binding: BindingLike): boolean;
  updateForRender(ro: RenderObjectLike): void;
  getNodeFrameForRender(ro: RenderObjectLike): NodeFrameLike;
}

/**
 * One watched uniform: `src` is updated through the node frame (unless it has no update), `node.value` compared. A
 * reference to a fixed object reads the same for every draw: it is read once per render and versioned (`global`).
 */
interface Watch {
  src: NodeLike | null;
  node: NodeLike;
  global: boolean;
  /** (global) its state, one per node for every plan that reads it */
  g: GlobalWatch | null;
  /** (global, or a uniform the code sets: the same for every draw) its state as a hoisted watch */
  h: GlobalWatch | null;
}
/** A global watch's node: the render it was last read in, its value then, and how many times it changed */
interface GlobalWatch {
  rid: number;
  snap: unknown;
  ver: number;
}
/** What a shader's object buffer holds, worked out once per node builder state; null: not eligible */
interface Plan {
  watches: Watch[];
  /** Per-object updates to run before the texture checks (texture nodes picking their texture per object) */
  preRun: NodeLike[];
  /**
   * The updates a shared refresh needs: three's static split refreshes the shared (camera, frame) uniforms of the
   * first draw of a shader per render, so the updates that only feed the object's own buffer are left out
   */
  sharedNodes: NodeLike[];
  /**
   * The watches whose value is the same for every draw (global references, and uniforms the code sets): read once a
   * render for the plan and matched against its last few sets of values (`sigs`, most recent first: a value set per
   * render, as a mirror's or a probe face's, comes back to an earlier set), whose id the draw compares (`sum`, for
   * render `rid`); the others are read per draw (`locals`)
   */
  hoisted: Watch[];
  locals: number[];
  rid: number;
  sum: number;
  sigs: { id: number; vals: unknown[] }[];
}
interface Record {
  plan: Plan;
  /** The plan's hoisted-watch version sum its buffers hold (−1: none yet) */
  sum: number;
  /** (`?gateCheck`) the hoisted watches' values its buffers hold */
  vals: unknown[] | null;
  /**
   * (made at its first light refresh) its object buffers and, in each, the uniforms of watched nodes: a light refresh
   * compares and uploads those alone (every other one holds this object's own value since its last full refresh, while
   * the node behind it, shared by every object, may hold another object's)
   */
  light: { binding: BindingLike; uniforms: unknown[] }[] | null;
  snaps: unknown[];
  textures: BindingLike[];
  /** Storage bindings, and the attribute and version each had at the last check */
  storages: { binding: BindingLike; attribute: unknown; version: number }[];
  movedFrame: number;
  /** The world matrix the last check saw (tells a move from other changes when three's check fails) */
  matrix: Float64Array;
  /** (instanced) the instance buffers' versions the last check saw */
  instanceVersion: number;
  colorVersion: number;
  /** Frame of the last full refresh this gate asked for (−1: none yet) */
  fullFrame: number;
}

export interface StaticDrawStats {
  enabled: boolean;
  /** Draws that bind a compute-written storage buffer go through this gate (off: three's path, `?profile` A/B) */
  storage: boolean;
  /** Instance writers go through this gate (off: three's path, `?profile` A/B) */
  writers: boolean;
  /**
   * A draw whose only change is in its own uniform values takes the shared refresh and has its object buffers compared
   * and uploaded, instead of a full refresh (off: full, `?profile` A/B)
   */
  light: boolean;
  /** Watches whose value every draw shares are read once a render for a plan (off: per draw, A/B) */
  hoist: boolean;
  /** A shared refresh skips render and frame updates the node frame already ran in this render (off: three's, A/B) */
  dedupe: boolean;
  /** Under an override material, a change of three's material version alone is left to the watches (off: full, A/B) */
  overrideMaterial: boolean;
  /** `?gateCheck`: every shortcut here is checked against three's own path, differences counted and logged */
  check: boolean;
  /** Draws decided here, by outcome, since the last reset (`lights`: light refreshes, counted apart from `shared`) */
  full: number;
  shared: number;
  none: number;
  lights: number;
  /** Draws whose material check under an override material was left to the watches */
  kept: number;
  /** (`?gateCheck`) decisions checked, and how many differed */
  checked: number;
  mismatches: number;
  /** (`?gateCheck`) called with what differed */
  onMismatch?: (what: string, renderObject: unknown) => void;
  /** Draws left to three's gate (not static, or not eligible) */
  passed: number;
  reasons: Record2;
  /** `?profile` diagnostics: called with the texture binding behind a refresh */
  onTexture?: (binding: unknown, renderObject: unknown) => void;
  /** `?profile` diagnostics: called with the first watched node that changed */
  onUniform?: (node: unknown, frame: unknown) => void;
  /** `?profile` diagnostics: called with a global watch (a reference to a fixed object) whose value changed, and the value */
  onGlobal?: (node: unknown, src: unknown, value: unknown) => void;
  /** `?profile` diagnostics: what a draw's check reads (null: left to three) */
  planOf(renderObject: unknown): { watches: { global: boolean; kind: string }[]; preRun: string[]; sharedNodes: number } | null;
  reset(): void;
}
type Record2 = { [reason: string]: number };

const plans = new WeakMap<BuilderStateLike, Plan | null>();
/** Global watches' state by node: read once a render whichever plan reads it first */
const globalWatches = new WeakMap<NodeLike, GlobalWatch>();
function globalWatchOf(node: NodeLike): GlobalWatch {
  let g = globalWatches.get(node);
  if (!g) globalWatches.set(node, (g = { rid: -1, snap: undefined, ver: 0 }));
  return g;
}

/** Textures a compute pass of every render reads, and so uploads before the render's draws (their versions not watched) */
const computeUploaded = new WeakSet<object>();

/**
 * `texture` is read by a compute pass that runs in every render that draws with it, before its draws (a lights node's
 * `updateBefore`): the compute's bindings upload each new version, so a draw needs no refresh of its own for one.
 * three upgrade: check ClusteredLightsNode's compute still reads its lights texture (`_getBoundingSphere`) and the
 * z-slice ranges, and that `updateBefore` runs it every render.
 */
export function markComputeUploaded(texture: object | null | undefined): void {
  if (texture) computeUploaded.add(texture);
}

function ownersOf(state: BuilderStateLike): Map<NodeLike, NodeLike> {
  const owners = new Map<NodeLike, NodeLike>();
  for (const n of state.updateNodes) {
    const inner = (n.node ?? n.uniformNode) as NodeLike | undefined;
    if (inner && typeof inner === "object" && "id" in inner) owners.set(inner, n);
  }
  return owners;
}

function planFor(ro: RenderObjectLike, monitor: MonitorLike, override: boolean): Plan | null {
  const state = ro.getNodeBuilderState();
  if (plans.has(state)) return plans.get(state) ?? null;
  const plan = buildPlan(ro, state, monitor, override);
  plans.set(state, plan);
  return plan;
}

function buildPlan(ro: RenderObjectLike, state: BuilderStateLike, monitor: MonitorLike, override: boolean): Plan | null {
  const plan: Plan = { watches: [], preRun: [], sharedNodes: [], hoisted: [], locals: [], rid: -1, sum: 0, sigs: [] };
  const owners = ownersOf(state);
  const intrinsic = new Set<unknown>([modelNormalMatrix, modelWorldMatrixInverse, (velocity as unknown as Loose).previousModelWorldMatrix]);
  const refreshed = new Set(monitor.refreshUniforms);
  const seen = new Set<NodeLike>();
  // Per-object work before or after the draw that a skipped refresh would miss: not eligible
  for (const n of [...state.updateBeforeNodes, ...state.updateAfterNodes]) {
    if (n.updateType === "object" && n !== (velocity as unknown)) return null;
  }
  for (const group of ro.getBindings()) {
    for (const b of group.bindings) {
      if (b.groupNode?.shared === true) continue;
      // A storage buffer the CPU writes every frame (dynamic usage) keeps three's path; one written on the GPU is watched
      if (b.isStorageBuffer) {
        if (!b.attribute || b.attribute.usage === DynamicDrawUsage) return null;
        continue;
      }
      // A texture a reference picks (the material's map, a texture property): the reference runs before the check
      if ((b.isSampledTexture || b.isSampler) && b.textureNode) {
        const owner = owners.get(b.textureNode as unknown as NodeLike);
        if (owner && !plan.preRun.includes(owner)) plan.preRun.push(owner);
        continue;
      }
      if (!b.uniforms) continue;
      for (const u of b.uniforms) {
        const node = u.nodeUniform?.node;
        if (!node) return null;
        if (seen.has(node)) continue;
        seen.add(node);
        if (intrinsic.has(node)) continue;
        const owner = owners.get(node) ?? null;
        if (owner && owner.uniformNode === node && MATRIX_SCOPES.has(owner.scope as string)) continue;
        // The material's own properties three tracks in `equals` (the draw's material, not a fixed one)
        // (not under an override material, a shadow pass's: it takes each draw's alpha test and maps, unversioned)
        if (!override && owner && owner.isMaterialReferenceNode === true && owner.material == null && refreshed.has(owner.property as string)) continue;
        if (Array.isArray(node.value) || (node as Loose).isUniformArrayNode === true) return null;
        const global = owner !== null && owner.type === "ReferenceNode" && owner.object != null;
        const src = owner ?? (node.updateType !== "none" ? node : null);
        const g = global ? globalWatchOf(node) : null;
        plan.watches.push({ src, node, global, g, h: g ?? (src === null ? globalWatchOf(node) : null) });
      }
    }
  }
  for (let i = 0; i < plan.watches.length; i++) {
    const w = plan.watches[i];
    if (w.h !== null) plan.hoisted.push(w);
    else plan.locals.push(i);
  }
  // Every per-object update must be one of the above (a watched uniform, its owner, a model matrix) or a texture node
  // picking its texture per object (run before the texture checks); anything else keeps three's path
  const ownerNodes = new Set(owners.values());
  for (const n of state.updateNodes) {
    // (the object uniform group's own update only marks it changed: three uploads object groups whenever it refreshes)
    if (n.updateType !== "object" || n === (velocity as unknown) || ownerNodes.has(n) || seen.has(n) || n.isUniformGroup === true) continue;
    if (n.isTextureNode !== true) return null;
    if (!plan.preRun.includes(n)) plan.preRun.push(n);
  }
  // Per-object updates that only write the object's buffer (its uniforms and their owners) are left out of a shared
  // refresh; everything else (render and frame updates, velocity, texture nodes, owners of shared uniforms) runs
  for (const n of state.updateNodes) {
    if (n.updateType === "object" && n.isUniformGroup !== true) {
      if (seen.has(n)) continue;
      const inner = (n.node ?? n.uniformNode) as NodeLike | undefined;
      if (inner && seen.has(inner)) continue;
    }
    plan.sharedNodes.push(n);
  }
  return plan;
}

function recordFor(records: WeakMap<RenderObjectLike, Record | null>, ro: RenderObjectLike, monitor: MonitorLike, override: boolean, writer: boolean): Record | null {
  let rec = records.get(ro);
  if (rec !== undefined) return rec;
  const plan = planFor(ro, monitor, override);
  rec = null;
  // Dynamic-usage buffers are re-uploaded on every full refresh whether their version moved or not (Attributes.update)
  const dynamic = ro.getAttributes().some((a) => a.usage === DynamicDrawUsage);
  if (plan && (!dynamic || writer)) {
    const textures: BindingLike[] = [];
    const storages: Record["storages"] = [];
    for (const group of ro.getBindings()) {
      for (const b of group.bindings) {
        if (b.groupNode?.shared === true) continue;
        if (b.isSampledTexture || b.isSampler) textures.push(b);
        else if (b.isStorageBuffer) storages.push({ binding: b, attribute: b.attribute ?? null, version: b.attribute?.version ?? -1 });
      }
    }
    const matrix = Float64Array.from((ro.object.matrixWorld as { elements: number[] }).elements);
    const inst = ro.object as unknown as InstancedLike;
    rec = {
      plan,
      light: null,
      sum: -1,
      vals: null,
      snaps: new Array(plan.watches.length).fill(undefined),
      textures,
      storages,
      movedFrame: -10,
      matrix,
      fullFrame: -1,
      instanceVersion: inst.instanceMatrix?.version ?? 0,
      colorVersion: inst.instanceColor?.version ?? 0,
    };
  }
  records.set(ro, rec);
  return rec;
}

type Snap = { equals(v: unknown): boolean; copy(v: unknown): unknown } | number | boolean | null | undefined | object;

function same(snap: unknown, value: unknown): boolean {
  if (snap === value) return typeof value !== "object" || value === null;
  if (snap !== null && typeof snap === "object" && value !== null && typeof value === "object") {
    const s = snap as { equals?(v: unknown): boolean; __ref?: unknown };
    return typeof s.equals === "function" && s.equals(value);
  }
  return false;
}

function snapOf(prev: unknown, value: unknown): Snap {
  if (value === null || typeof value !== "object") return value as Snap;
  const v = value as { clone?(): unknown; isTexture?: boolean };
  // Textures and other objects without a value copy: compared by identity (a snapshot that never equals: refresh)
  if (v.isTexture === true || typeof v.clone !== "function") return { equals: (x: unknown) => x === value } as Snap;
  const p = prev as { copy?(x: unknown): unknown; constructor?: unknown } | null;
  if (p && typeof p === "object" && typeof p.copy === "function" && p.constructor === (value as { constructor?: unknown }).constructor) {
    p.copy(value);
    return p as Snap;
  }
  return v.clone() as Snap;
}

const NO_NODES: NodeLike[] = [];
/** Sets of hoisted values a plan keeps, and the last id given to one */
const SIGNATURES = 4;
let signatures = 0;

/**
 * An instance writer's buffers are new this render: three's observer takes their versions as seen, so its check
 * (`equals`) answers for everything else (the draw uploads the buffers itself)
 */
function syncWriter(monitor: MonitorLike, ro: RenderObjectLike, data: Loose): void {
  const geometry = ro.geometry;
  const stored = monitor.getGeometryData(geometry).attributes;
  if (stored) {
    for (const name in stored) {
      const a = geometry.attributes[name];
      const s = stored[name];
      if (!a || !s) continue;
      const inter = a.isInterleavedBufferAttribute === true && a.data !== undefined;
      if (s.id === (inter ? a.data!.uuid : a.id)) s.version = inter ? a.data!.version : (a.version ?? 0);
    }
  }
  const inst = ro.object as unknown as InstancedLike;
  if (inst.instanceMatrix && data.instanceMatrix === inst.instanceMatrix) data.instanceMatrixVersion = inst.instanceMatrix.version;
  if (inst.instanceColor && data.instanceColor === inst.instanceColor) data.instanceColorVersion = inst.instanceColor.version;
}

/** Installs the gate on the renderer (once, after init); null when three's internals don't look as expected */
export function installStaticDraws(renderer: unknown): StaticDrawStats | null {
  const r = renderer as { _nodes?: NodeManagerLike & { __lcStaticDraws?: StaticDrawStats }; _currentSourceMaterial?: unknown };
  const nodes = r._nodes;
  if (!nodes || typeof nodes.needsRefresh !== "function" || typeof nodes.getNodeFrameForRender !== "function") return null;
  if (nodes.__lcStaticDraws) return nodes.__lcStaticDraws;
  const original = nodes.needsRefresh.bind(nodes);
  const records = new WeakMap<RenderObjectLike, Record | null>();
  // Draws given a shared refresh, with the updates it runs (consumed by the update that follows in the same draw)
  const pendingShared = new Map<RenderObjectLike, NodeLike[]>();
  // Instance writers given a shared refresh: their buffers go up first
  const pendingBuffers = new Set<RenderObjectLike>();
  // Draws given a light refresh: their object buffers go up in the update that follows
  const pendingObject = new Map<RenderObjectLike, Record>();
  const backend = (renderer as { backend: { updateBinding(b: unknown): void; updateBindings(...a: unknown[]): void } }).backend;
  const geometries = (renderer as { _geometries?: { updateForRender(ro: RenderObjectLike): void } })._geometries;
  const originalUpdate = nodes.updateForRender.bind(nodes);
  nodes.updateForRender = function (ro: RenderObjectLike): void {
    const list = pendingShared.get(ro);
    if (list === undefined) {
      originalUpdate(ro);
      return;
    }
    pendingShared.delete(ro);
    if (pendingBuffers.delete(ro)) geometries!.updateForRender(ro);
    const frame = nodes.getNodeFrameForRender(ro);
    if (!stats.dedupe) {
      for (let i = 0; i < list.length; i++) frame.updateNode(list[i]);
    } else {
      // A render or frame update that already ran in this render is a no-op in the node frame (its own stamp): skipped
      // without the frame's lookup. Nodes go in the set only once the frame has stamped them (as their own reference)
      if (done.rid !== frame.renderId) {
        done.rid = frame.renderId;
        done.nodes.clear();
      }
      for (let i = 0; i < list.length; i++) {
        const node = list[i];
        if (done.nodes.has(node)) {
          if (stats.check) checkDone(node, frame);
          continue;
        }
        frame.updateNode(node);
        const type = node.getUpdateType(frame);
        if (type !== "render" && type !== "frame") continue;
        // (a node stamped by another reference, an object or material, runs again for the next one)
        if (node.updateReference(frame) !== node) continue;
        const maps = frame.updateMap.get(node);
        if (maps !== undefined && (type === "render" ? maps.renderId === frame.renderId : maps.frameId === frame.frameId)) done.nodes.add(node);
      }
    }
    if (pendingObject.size > 0) {
      const rec = pendingObject.get(ro);
      if (rec !== undefined) {
        pendingObject.delete(ro);
        updateObjectBuffers(ro, rec);
      }
    }
  };
  /** Render and frame updates the node frame has stamped in this render (the shared refreshes' updates) */
  const done = { rid: -1, nodes: new Set<NodeLike>() };
  /** (`?gateCheck`) a skipped update: the node frame must have it stamped for this render or frame */
  function checkDone(node: NodeLike, frame: NodeFrameLike): void {
    stats.checked++;
    const type = node.getUpdateType(frame);
    const maps = frame.updateMap.get(node.updateReference(frame));
    const ok = maps !== undefined && (type === "render" ? maps.renderId === frame.renderId : type === "frame" && maps.frameId === frame.frameId);
    if (!ok) {
      stats.mismatches++;
      stats.onMismatch?.(`a skipped ${String(type)} update (${String(node.type)}) was not stamped for this render`, node);
      frame.updateNode(node);
    }
  }
  /**
   * The watched uniforms of the object's own buffers compared with what they hold and the changes uploaded (the uniform
   * buffer step of Bindings._update, for those uniforms alone); textures, samplers and storage are unchanged (checked)
   */
  function updateObjectBuffers(ro: RenderObjectLike, rec: Record): void {
    let light = rec.light;
    if (light === null) {
      const watched = new Set<unknown>(rec.plan.watches.map((w) => w.node));
      light = [];
      for (const group of ro.getBindings()) {
        for (const b of group.bindings) {
          if (b.isUniformBuffer !== true || b.groupNode?.shared === true || !b.uniforms) continue;
          const uniforms = b.uniforms.filter((u) => watched.has(u.nodeUniform?.node));
          if (uniforms.length > 0) light.push({ binding: b, uniforms });
        }
      }
      rec.light = light;
    }
    const nm = nodes!;
    for (let i = 0; i < light.length; i++) {
      const { binding, uniforms } = light[i];
      if (nm.updateGroup(binding) === false) continue;
      const group = binding as unknown as { updateByType(u: unknown): boolean; updateRanges?: unknown[]; clearUpdateRanges(): void };
      let updated = false;
      for (let k = 0; k < uniforms.length; k++) if (group.updateByType(uniforms[k])) updated = true;
      if (updated) backend.updateBinding(binding);
      if (group.updateRanges && group.updateRanges.length > 0) group.clearUpdateRanges();
    }
  }
  // `?gateCheck`: a light refresh is followed by three's full one (every node, every binding); anything that full
  // refresh still uploads or binds anew is a difference, logged (and the full refresh's result kept)
  const pendingCheck = new Map<RenderObjectLike, string>();
  /** Three's full refresh of `ro` right after one of the shortcuts here (`label`): anything it uploads is a difference */
  function oracle(ro: RenderObjectLike, label: string): void {
    const bindings = (renderer as { _bindings?: { updateForRender(ro: RenderObjectLike): void } })._bindings;
    if (!bindings) return;
    let uploads = 0;
    const what: string[] = [];
    const ub = backend.updateBinding;
    const ubs = backend.updateBindings;
    // (the uniform buffers' contents before, to name what changed)
    const before = new Map<unknown, Float32Array>();
    for (const group of ro.getBindings()) for (const b of group.bindings) if (b.isUniformBuffer) before.set(b, Float32Array.from((b as unknown as { buffer: Float32Array }).buffer));
    backend.updateBinding = (b: unknown) => {
      uploads++;
      const old = before.get(b);
      const bb = b as { name?: string; buffer: Float32Array; uniforms?: { name?: string; offset: number; itemSize?: number; nodeUniform?: { node?: { name?: string; type?: string } } }[] };
      const changed: string[] = [];
      if (old && bb.uniforms) {
        for (const u of bb.uniforms) {
          const n = Math.max(1, u.itemSize ?? 1);
          for (let k = 0; k < n; k++) {
            if (old[u.offset + k] !== bb.buffer[u.offset + k]) {
              changed.push(`${u.name ?? u.nodeUniform?.node?.name ?? "?"}(${u.nodeUniform?.node?.type ?? ""})`);
              break;
            }
          }
        }
      }
      const gn = (b as { groupNode?: { name?: string; shared?: boolean; updateType?: string } }).groupNode;
      what.push(`${bb.name ?? "?"} [${gn?.name ?? "?"}${gn?.shared ? " shared" : ""} ${gn?.updateType ?? ""}]: ${changed.join(",") || "no value changed"}`);
      return ub.call(backend, b);
    };
    backend.updateBindings = (...a: unknown[]) => {
      uploads++;
      what.push("bind group made again");
      return ubs.apply(backend, a);
    };
    try {
      originalUpdate(ro);
      bindings.updateForRender(ro);
    } finally {
      backend.updateBinding = ub;
      backend.updateBindings = ubs;
    }
    stats.checked++;
    if (uploads > 0) {
      stats.mismatches++;
      const o = ro.object as unknown as { name?: string; type?: string };
      stats.onMismatch?.(label + " left " + uploads + " upload(s) to a full refresh: " + what.join("; ") + ` (${o.name || o.type})`, ro);
    }
  }
  const bindings = (renderer as { _bindings?: { updateForRender(ro: RenderObjectLike): void; updateSharedForRender(ro: RenderObjectLike): void } })._bindings;
  if (bindings) {
    const shared = bindings.updateSharedForRender.bind(bindings);
    bindings.updateSharedForRender = (ro: RenderObjectLike) => {
      shared(ro);
      const label = pendingCheck.size > 0 ? pendingCheck.get(ro) : undefined;
      if (label === undefined) return;
      pendingCheck.delete(ro);
      oracle(ro, label);
    };
  }
  const stats: StaticDrawStats = {
    enabled: true,
    storage: true,
    writers: true,
    light: true,
    overrideMaterial: true,
    dedupe: true,
    hoist: true,
    check: typeof window !== "undefined" && new URLSearchParams(window.location.search).has("gateCheck"),
    full: 0,
    shared: 0,
    none: 0,
    lights: 0,
    kept: 0,
    passed: 0,
    checked: 0,
    mismatches: 0,
    reasons: {},
    reset() {
      this.full = this.shared = this.none = this.passed = this.lights = this.kept = this.checked = this.mismatches = 0;
      this.reasons = {};
    },
    planOf(ro) {
      const rec = records.get(ro as RenderObjectLike);
      if (!rec) return null;
      const { watches, preRun, sharedNodes } = rec.plan;
      const kind = (n: NodeLike | null) => (n ? `${String(n.type)}/${n.updateType}` : "plain");
      return { watches: watches.map((w) => ({ global: w.global, kind: kind(w.src) })), preRun: preRun.map((n) => kind(n)), sharedNodes: sharedNodes.length };
    },
  };
  const why = (reason: string): number => {
    stats.full++;
    stats.reasons[reason] = (stats.reasons[reason] ?? 0) + 1;
    return FULL;
  };

  const pass = (reason: string, ro: RenderObjectLike): number => {
    stats.passed++;
    stats.reasons["three: " + reason] = (stats.reasons["three: " + reason] ?? 0) + 1;
    return original(ro);
  };

  nodes.needsRefresh = function (ro: RenderObjectLike): number {
    const object = ro.object;
    const fixed = object.matrixAutoUpdate === false || object.isQuadMesh === true;
    if (!stats.enabled || !fixed || object.isSkinnedMesh === true || object.isBatchedMesh === true) return pass(!fixed ? "moving" : "other", ro);
    const writer = stats.writers && geometries !== undefined && (object.userData as Loose | undefined)?.lcInstanceWriter === true;
    const monitor = ro.getMonitor();
    const override = r._currentSourceMaterial != null;
    const rec = recordFor(records, ro, monitor, override, writer);
    if (!rec || monitor.hasAnimation || (!writer && monitor.hasDynamicInstancing(object))) return pass(!rec ? "ineligible" : "dynamic", ro);
    if (rec.storages.length > 0 && !stats.storage) return pass("storage off", ro);
    const frame = nodes.getNodeFrameForRender(ro);
    if (monitor.firstInitialization(ro)) return refresh(rec, ro, frame, "first");
    const data = monitor.getRenderObjectData(ro);
    // Another target of the same kind (the mirrors' views share one render context, so one draw each): three refreshes
    // in full on it, but nothing in the object's buffer or bindings depends on the target that the checks below miss
    const output = monitor.getOutputTarget(frame.renderer);
    if (data.outputTarget !== output) data.outputTarget = output;
    if (data.attributesDisposeVersion !== ro._geometries.attributes.disposeVersion && monitor.hasDisposedAttributes(ro, data)) {
      return refresh(rec, ro, frame, "attributes");
    }
    if (writer) syncWriter(monitor, ro, data);
    const lights = monitor.getLights(ro.lightsNode, frame.renderId);
    const materialVersion = data.materialVersion;
    let shortcut = false;
    // Under an override material (a shadow pass: one material for every draw, given each draw's alpha test and maps)
    // three's material check sees the previous draw's: its version moves although this draw's own values did not.
    // What the draw takes from it is in its watched uniforms and textures (below): the other checks are made again
    if (!monitor.equals(ro, lights, frame.renderId) && !(shortcut = override && stats.overrideMaterial && data.materialVersion !== materialVersion && monitor.equals(ro, lights, frame.renderId))) {
      const el = (object.matrixWorld as { elements: number[] }).elements;
      let moved = false;
      for (let i = 0; i < 16; i++) {
        if (rec.matrix[i] !== el[i]) {
          moved = true;
          rec.matrix[i] = el[i];
        }
      }
      // New instance data (a pooled batch repacked) is a move too: three copies it into the previous-instance buffer after
      // the draw, and only the next full refresh uploads that copy (the velocity pass would keep the old slots)
      const inst = object as unknown as InstancedLike;
      const iv = inst.instanceMatrix?.version ?? 0;
      const cv = inst.instanceColor?.version ?? 0;
      if (!writer && (iv !== rec.instanceVersion || cv !== rec.colorVersion)) {
        rec.instanceVersion = iv;
        rec.colorVersion = cv;
        moved = true;
      }
      if (moved) rec.movedFrame = frame.frameId;
      return refresh(rec, ro, frame, moved ? "moved" : "equals");
    }
    if (shortcut) stats.kept++;
    // Velocity's previous matrix catches up the frame after a move
    if (frame.frameId - rec.movedFrame <= 1 && rec.fullFrame !== frame.frameId) return refresh(rec, ro, frame, "moved");
    if (rec.fullFrame === -1) return refresh(rec, ro, frame, "first");
    // (the snapshots are taken as it compares: a refresh below needs no second pass)
    const watched = watchesHold(rec, frame);
    for (const b of rec.textures) {
      const tex = b.textureNode?.value;
      if (b.texture !== tex || (tex && b.version !== tex.version && !computeUploaded.has(tex))) {
        stats.onTexture?.(b, ro);
        return refresh(rec, ro, frame, "texture", true);
      }
    }
    for (const st of rec.storages) {
      const attr = st.binding.attribute ?? null;
      if (attr !== st.attribute || (attr && attr.version !== st.version)) return refresh(rec, ro, frame, "storage", true);
    }
    if (!watched) {
      if (!stats.light) return refresh(rec, ro, frame, "uniform", true);
      // Only uniform values of its own buffer changed (the nodes that write them have just run): the shared refresh,
      // and its object buffers compared and uploaded (what a full refresh would change; the rest of it is a no-op)
      const first = monitor.renderId !== frame.renderId;
      monitor.renderId = frame.renderId;
      stats.lights++;
      pendingShared.set(ro, first ? rec.plan.sharedNodes : NO_NODES);
      pendingObject.set(ro, rec);
      if (writer) pendingBuffers.add(ro);
      if (stats.check) pendingCheck.set(ro, shortcut ? "light refresh (override material)" : "light refresh");
      return SHARED;
    }
    if (writer) {
      // Its buffers go up, and the shared uniforms with them for the first draw of its shader in this render
      const first = monitor.renderId !== frame.renderId;
      monitor.renderId = frame.renderId;
      stats.shared++;
      pendingShared.set(ro, first ? rec.plan.sharedNodes : NO_NODES);
      pendingBuffers.add(ro);
      if (stats.check && shortcut) pendingCheck.set(ro, "shared refresh (override material)");
      return SHARED;
    }
    if (monitor.renderId !== frame.renderId) {
      monitor.renderId = frame.renderId;
      stats.shared++;
      pendingShared.set(ro, rec.plan.sharedNodes);
      if (stats.check && shortcut) pendingCheck.set(ro, "shared refresh (override material)");
      return SHARED;
    }
    stats.none++;
    if (stats.check && shortcut) oracle(ro, "no refresh (override material)");
    return NONE;
  };

  /** A hoisted watch read for this render (once, whichever plan reads it first): its version */
  function readHoisted(w: Watch, frame: NodeFrameLike): number {
    const g = w.h!;
    if (g.rid !== frame.renderId) {
      g.rid = frame.renderId;
      if (w.src) frame.updateNode(w.src);
      if (!same(g.snap, w.node.value)) {
        stats.onGlobal?.(w.node, w.src, w.node.value);
        g.snap = snapOf(g.snap, w.node.value);
        g.ver++;
      }
    }
    return g.ver;
  }

  /** The id of the plan's hoisted values in this render: one of its last few sets when they match, else a new one */
  function signatureOf(plan: Plan, frame: NodeFrameLike): number {
    const hoisted = plan.hoisted;
    for (let i = 0; i < hoisted.length; i++) readHoisted(hoisted[i], frame);
    const sigs = plan.sigs;
    for (let k = 0; k < sigs.length; k++) {
      const vals = sigs[k].vals;
      let match = true;
      for (let i = 0; i < hoisted.length; i++) {
        if (!same(vals[i], hoisted[i].node.value)) {
          match = false;
          break;
        }
      }
      if (match) {
        const sig = sigs[k];
        if (k > 0) {
          sigs.splice(k, 1);
          sigs.unshift(sig);
        }
        return sig.id;
      }
    }
    const sig = sigs.length >= SIGNATURES ? sigs.pop()! : { id: 0, vals: new Array(hoisted.length).fill(undefined) };
    sig.id = ++signatures;
    for (let i = 0; i < hoisted.length; i++) sig.vals[i] = snapOf(sig.vals[i], hoisted[i].node.value);
    sigs.unshift(sig);
    return sig.id;
  }

  /** Reads every watched value again (through the node frame) and compares it with the one last uploaded */
  function watchesHold(rec: Record, frame: NodeFrameLike): boolean {
    const plan = rec.plan;
    const { watches, preRun } = plan;
    for (const n of preRun) frame.updateNode(n);
    const snaps = rec.snaps;
    let hold = true;
    if (stats.hoist) {
      // The values every draw shares: once a render for the plan, then one number per draw
      if (plan.rid !== frame.renderId) {
        plan.rid = frame.renderId;
        plan.sum = signatureOf(plan, frame);
      }
      if (rec.sum !== plan.sum) {
        rec.sum = plan.sum;
        hold = false;
      }
      if (stats.check) hold = checkHoisted(rec, hold);
      const locals = plan.locals;
      for (let k = 0; k < locals.length; k++) {
        const i = locals[k];
        const w = watches[i];
        if (w.src) frame.updateNode(w.src);
        const value = w.node.value;
        if (!same(snaps[i], value)) {
          if (hold) stats.onUniform?.(w.src ?? w.node, frame);
          snaps[i] = snapOf(snaps[i], value);
          hold = false;
        }
      }
      return hold;
    }
    rec.sum = -1;
    for (let i = 0; i < watches.length; i++) {
      const w = watches[i];
      const g = w.g;
      if (g !== null) {
        const ver = readHoisted(w, frame);
        if (snaps[i] !== ver) {
          snaps[i] = ver;
          hold = false;
        }
        continue;
      }
      if (w.src) frame.updateNode(w.src);
      const value = w.node.value;
      if (!same(snaps[i], value)) {
        if (hold) stats.onUniform?.(w.src ?? w.node, frame);
        snaps[i] = snapOf(snaps[i], value);
        hold = false;
      }
    }
    return hold;
  }

  /**
   * (`?gateCheck`) the hoisted watches against the values this draw's buffers hold: a "hold" with one of them changed
   * is a difference (logged, and the draw refreshed). Their values are taken again whenever the draw's buffers are
   */
  function checkHoisted(rec: Record, hold: boolean): boolean {
    const hoisted = rec.plan.hoisted;
    let vals = rec.vals;
    if (vals === null) {
      rec.vals = vals = new Array(hoisted.length).fill(undefined);
      hold = false;
    }
    let differs = false;
    for (let i = 0; i < hoisted.length; i++) {
      const value = hoisted[i].node.value;
      if (!same(vals[i], value)) {
        differs = true;
        vals[i] = snapOf(vals[i], value);
      }
    }
    if (hold) {
      stats.checked++;
      if (differs) {
        stats.mismatches++;
        stats.onMismatch?.("a hoisted watch changed with the plan's versions the same", null);
        return false;
      }
    }
    return hold;
  }


  /** A full refresh: the values it uploads become the snapshots (`watched`: already taken in this check) */
  function refresh(rec: Record, _ro: RenderObjectLike, frame: NodeFrameLike, reason: string, watched = false): number {
    if (!watched) watchesHold(rec, frame);
    for (const st of rec.storages) {
      st.attribute = st.binding.attribute ?? null;
      st.version = st.binding.attribute?.version ?? -1;
    }
    rec.fullFrame = frame.frameId;
    return why(reason);
  }

  nodes.__lcStaticDraws = stats;
  return stats;
}
