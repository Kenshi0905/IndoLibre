/**
 * A draw's render object found without three's lookup when the draw is the same as last time.
 *
 * three's `RenderObjects.get` (r187), run for every draw of every render, looks the render object up in a chain of four
 * or five WeakMaps (object, material, render context, lights, the override material), then checks it: the geometry's
 * attributes one by one (`needsGeometryUpdate`), and the dynamic cache key (`needsUpdate`: a hash of the scene's
 * environment/lights key, the object's receiveShadow, the array camera and the context node), which costs a WeakMap
 * lookup and a hash every draw although it only changes between renders. On Ultra that was ~1.2 ms of a loaded frame.
 *
 * Here each object keeps the last few render objects it was drawn with (by material, context, lights, pass and
 * override material), and a draw that matches one takes it after the same checks, made cheaper:
 *  - the render object is still the one three holds for those keys: it has not been disposed (three makes a new one
 *    only on a miss or a dispose, and a miss here is three's lookup);
 *  - the geometry: the same geometry, and the same attribute objects (and interleaved buffers) under the names the
 *    render object was built with, and the same per-object node attributes (instancing), as when three last found
 *    no change; anything else is left to three's check;
 *  - the material's version and the override material's (as three);
 *  - the dynamic cache key: three's own, computed once per render for each set of its inputs (three caches the scene
 *    part per render already; the rest is the object's receiveShadow, the shadow-pass material, the array camera and
 *    the context node, all in the memo's key);
 *  - the clipping context's key, read without taking it (three's getter records the new key as it reads it).
 * Any check that fails goes to three's `get` as it is, which also re-runs every check.
 *
 * `?roCache=0` leaves three's lookup; `?profile` exposes the switch as window.__lcRoCache; `?gateCheck` makes every
 * hit ask three as well and counts the draws where three answered otherwise (its answer is used).
 *
 * three upgrade: check RenderObjects.get's checks (above), RenderObject's needsGeometryUpdate / needsUpdate /
 * getDynamicCacheKey / clippingNeedsUpdate, and that `dispose()` is how a render object leaves three's chain map.
 */

type Loose = { [key: string]: unknown };

interface AttributeLike {
  id: number;
  isInterleavedBufferAttribute?: boolean;
  data?: { uuid: string };
}
interface GeometryLike {
  id: number;
  attributes: { [name: string]: AttributeLike | undefined };
}
interface MaterialLike {
  version: number;
  isShadowPassMaterial?: boolean;
}
interface RenderObjectLike extends Loose {
  object: { geometry: GeometryLike; receiveShadow: boolean };
  geometry: GeometryLike;
  material: MaterialLike;
  camera: unknown;
  version: number;
  sourceMaterialVersion: number;
  attributes: unknown[] | null;
  attributesId: { [name: string]: unknown } | null;
  clippingContext: { cacheKey: unknown } | null;
  clippingContextCacheKey: unknown;
  initialNodesCacheKey: number;
  needsGeometryUpdate: boolean;
  getDynamicCacheKey(): number;
  getNodeBuilderState(): { nodeAttributes: { node?: { attribute?: unknown; getObjectAttribute(object: unknown): unknown } | null }[] };
  updateClipping(context: unknown): void;
  dispose(): void;
}
interface RendererLike extends Loose {
  info: { calls: number };
  _currentSourceMaterial: MaterialLike | null;
  contextNode: { id: number; version: number };
  _objects: { get(...args: unknown[]): RenderObjectLike };
}

/** What a render object's geometry check last found unchanged */
interface GeometrySnap {
  geometry: GeometryLike;
  attributes: unknown[] | null;
  names: string[];
  /** Per name: the attribute object, and its interleaved buffer (or null) */
  values: (AttributeLike | undefined)[];
  datas: unknown[];
  /** Per node attribute: what `getObjectAttribute` gave */
  nodeAttrs: unknown[];
}

interface Slot {
  material: unknown;
  context: unknown;
  lights: unknown;
  passId: unknown;
  source: unknown;
  ro: RenderObjectLike;
  snap: GeometrySnap | null;
}

export interface RenderObjectCacheStats {
  enabled: boolean;
  hits: number;
  misses: number;
  /** (`?gateCheck`) hits checked against three's lookup, and how many differed */
  checked: number;
  mismatches: number;
  onMismatch?: (what: string, object: unknown) => void;
  reset(): void;
}

const SLOTS = 6;

/** Installs the cache on the renderer (once, after init); null when three's internals don't look as expected */
export function installRenderObjectCache(renderer: unknown): RenderObjectCacheStats | null {
  const r = renderer as RendererLike;
  const objects = r._objects;
  if (!objects || typeof objects.get !== "function" || !r.info || !r.contextNode) return null;
  const existing = (r as Loose).__lcRoCache as RenderObjectCacheStats | undefined;
  if (existing) return existing;
  const original = objects.get.bind(objects);
  const slots = new WeakMap<object, Slot[]>();
  const disposed = new WeakSet<object>();
  /** Render object classes whose dispose is marked */
  const marked = new WeakSet<object>();
  const check = typeof window !== "undefined" && new URLSearchParams(window.location.search).has("gateCheck");
  const stats: RenderObjectCacheStats = {
    enabled: true,
    hits: 0,
    misses: 0,
    checked: 0,
    mismatches: 0,
    reset() {
      this.hits = this.misses = this.checked = this.mismatches = 0;
    },
  };

  const markDispose = (ro: RenderObjectLike) => {
    const proto = Object.getPrototypeOf(ro) as { dispose(this: RenderObjectLike): void };
    if (marked.has(proto)) return;
    marked.add(proto);
    const dispose = proto.dispose;
    proto.dispose = function (this: RenderObjectLike) {
      disposed.add(this);
      return dispose.call(this);
    };
  };

  // The dynamic cache key, once per render for each set of inputs (see above)
  const memo = { rid: -1, keys: [] as unknown[][], values: [] as number[] };
  const dynamicKey = (ro: RenderObjectLike, scene: unknown, lights: unknown): number => {
    const rid = r.info.calls;
    if (memo.rid !== rid) {
      memo.rid = rid;
      memo.keys.length = 0;
      memo.values.length = 0;
    }
    const camera = ro.camera as { isArrayCamera?: boolean; cameras?: unknown[] };
    const arr = camera.isArrayCamera ? (camera.cameras?.length ?? 0) : 0;
    const shadow = ro.material.isShadowPassMaterial === true;
    const recv = ro.object.receiveShadow;
    const ctx = r.contextNode;
    const keys = memo.keys;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (k[0] === scene && k[1] === lights && k[2] === shadow && k[3] === arr && k[4] === recv && k[5] === ctx.id && k[6] === ctx.version) return memo.values[i];
    }
    const value = ro.getDynamicCacheKey();
    if (keys.length < 16) {
      keys.push([scene, lights, shadow, arr, recv, ctx.id, ctx.version]);
      memo.values.push(value);
    }
    return value;
  };

  /** The geometry check's answer is "no change" for certain (false: ask three) */
  const geometryHolds = (ro: RenderObjectLike, slot: Slot): boolean => {
    const snap = slot.snap;
    const object = ro.object;
    if (snap === null || ro.geometry !== snap.geometry || object.geometry !== snap.geometry || ro.attributes !== snap.attributes) return false;
    if (snap.attributes === null) return true;
    const attributes = snap.geometry.attributes;
    for (let i = 0; i < snap.names.length; i++) {
      const a = attributes[snap.names[i]];
      if (a !== snap.values[i] || (a !== undefined && a.isInterleavedBufferAttribute === true && a.data !== snap.datas[i])) return false;
    }
    const nodeAttributes = ro.getNodeBuilderState().nodeAttributes;
    if (nodeAttributes.length !== snap.nodeAttrs.length) return false;
    for (let i = 0; i < nodeAttributes.length; i++) {
      const node = nodeAttributes[i].node;
      if (node && node.attribute && node.getObjectAttribute(object) !== snap.nodeAttrs[i]) return false;
    }
    return true;
  };

  /** Taken after three found the geometry unchanged (or built the render object) */
  const snapGeometry = (ro: RenderObjectLike): GeometrySnap | null => {
    const g = ro.geometry;
    if (ro.object.geometry !== g) return null;
    const names = ro.attributesId ? Object.keys(ro.attributesId) : [];
    const values = names.map((n) => g.attributes[n]);
    const datas = values.map((a) => (a && a.isInterleavedBufferAttribute === true ? a.data : null));
    const nodeAttrs = ro.attributes === null ? [] : ro.getNodeBuilderState().nodeAttributes.map(({ node }) => (node && node.attribute ? node.getObjectAttribute(ro.object) : null));
    return { geometry: g, attributes: ro.attributes, names, values, datas, nodeAttrs };
  };

  objects.get = function (object: unknown, material: unknown, scene: unknown, camera: unknown, lightsNode: unknown, context: unknown, clippingContext: unknown, passId: unknown): RenderObjectLike {
    if (!stats.enabled || object === null || typeof object !== "object") return original(object, material, scene, camera, lightsNode, context, clippingContext, passId);
    const source = r._currentSourceMaterial;
    let list = slots.get(object);
    let slot: Slot | null = null;
    if (list !== undefined) {
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        if (s.material === material && s.context === context && s.lights === lightsNode && s.passId === passId && s.source === source) {
          slot = s;
          break;
        }
      }
    }
    if (slot !== null && !disposed.has(slot.ro)) {
      const ro = slot.ro;
      const m = material as MaterialLike;
      const clip = clippingContext as { cacheKey: unknown } | null;
      ro.camera = camera;
      if (
        geometryHolds(ro, slot) &&
        ro.version === m.version &&
        ro.sourceMaterialVersion === (source !== null ? source.version : 0) &&
        (clip === null || clip.cacheKey === ro.clippingContextCacheKey) &&
        ro.initialNodesCacheKey === dynamicKey(ro, scene, lightsNode)
      ) {
        ro.updateClipping(clippingContext);
        stats.hits++;
        if (!check) return ro;
        const answer = original(object, material, scene, camera, lightsNode, context, clippingContext, passId);
        stats.checked++;
        if (answer !== ro) {
          stats.mismatches++;
          stats.onMismatch?.("three gave another render object", object);
          slot.ro = answer;
          slot.snap = snapGeometry(answer);
        }
        return answer;
      }
    }
    stats.misses++;
    const ro = original(object, material, scene, camera, lightsNode, context, clippingContext, passId);
    markDispose(ro);
    if (slot !== null) {
      slot.ro = ro;
      slot.snap = snapGeometry(ro);
      return ro;
    }
    if (list === undefined) slots.set(object, (list = []));
    const s: Slot = { material, context, lights: lightsNode, passId, source, ro, snap: snapGeometry(ro) };
    if (list.length >= SLOTS) list.shift();
    list.push(s);
    return ro;
  };

  (r as Loose).__lcRoCache = stats;
  return stats;
}
