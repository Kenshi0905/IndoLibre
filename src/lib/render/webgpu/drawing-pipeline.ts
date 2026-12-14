import { StandardDrawingPipeline } from "three/webgpu";
import { casterSwapFor } from "./headlight-casters";
import type { StaticBundler } from "./static-bundles";

/**
 * The renderer's drawing pipeline (three r187's `Renderer.drawingPipeline`: builds each render's list of draws) with
 * one addition: a render can reuse the list the render just before it built for the same scene and camera instead of
 * walking the whole scene again.
 *
 * Ultra's OIT pass (three's OITPassNode) renders the scene twice with the same camera: the opaque surfaces, then the
 * see-through ones into its accumulation targets. Each render walked and frustum-tested every object of the scene
 * (~3,900 at RISE) for the second's ~17 draws: ~1.6 ms of the main thread a frame here. The second render now draws
 * from the first's list (`reuseListFor(renderObjectFunction)` names the render, by the object function it sets), and
 * leaves the scene's world matrices as the first render updated them (~600 moving objects walked again otherwise).
 *
 * Only from the render immediately before it under the same parent render (renders nest: a pass node's renders inside
 * the post chain's, shadow maps inside the scene's). Being of the same frame is not enough: the loading's warm-up
 * renders the scene many times in one frame, showing and hiding parts between renders (the parked opponents, the
 * hidden blur discs), and a see-through render that drew an earlier render's list compiled none of what was shown
 * since: those pipelines were built in the race instead.
 *
 * A render's fixed opaque draws can go to a bundle instead of its list (static-bundles.ts): `bundler` decides per list
 * (when it begins) and per draw (when it is pushed); a reused list keeps what its first render took.
 *
 * The headlight's shadow (headlight-casters.ts) draws the circuit's merged stand-ins in place of its static casters: a
 * list built for that camera skips the meshes they stand for and takes the stand-ins (on no layer, so no other camera
 * draws them). The swap is looked up once per list, by its camera.
 *
 * three upgrade: check `Renderer._renderScene` still calls `drawingPipeline.beginRenderList` / `project` /
 * `finishRenderList` once each on `_renderLists.get(scene, camera, lighting)`, that a render list keeps its items,
 * `lightsArray` and `scene` until the next `begin()`, that `RenderList.finish()` still only sets `lightsNode`'s lights
 * besides clearing unused items, and that every render of a scene goes through `_renderScene` (without it nothing is
 * reused).
 */

interface RendererLike {
  _renderObjectFunction?: unknown;
  _nodes?: { nodeFrame?: { frameId: number } };
}
interface RenderListLike {
  begin(): unknown;
  finish(): unknown;
  scene?: unknown;
  camera?: unknown;
}

interface ObjectLike {
  visible: boolean;
  children: unknown[];
  geometry: unknown;
  material: unknown;
}
interface PipelineHooks {
  isCulled(object: unknown, camera: unknown): boolean;
  pushRenderItem(renderList: unknown, object: unknown, geometry: unknown, material: unknown, groupOrder: number, z: number, group: unknown, clippingContext: unknown): void;
}

export class LcDrawingPipeline extends StandardDrawingPipeline {
  /** Object functions whose renders reuse the list the render before them built for the same scene and camera */
  private readonly reusers = new WeakSet<object>();
  /** The render each list was last built in: its frame, its parent render (0: none) and its own number */
  private readonly builtBy = new WeakMap<RenderListLike, { frame: number; parent: number; ord: number }>();
  /** The list being reused by the render in progress (its walk and finish are skipped) */
  private reusing: RenderListLike | null = null;
  /** The caster swap of the list being built (headlight-casters.ts), or null */
  private swap: ReturnType<typeof casterSwapFor> = null;
  /** Renders that reused a list (`?profile`) */
  reused = 0;
  /** Off: every render walks the scene, as three does (`?profile` A/B) */
  enabled = true;
  /** Takes a render's fixed opaque draws into a bundle (static-bundles.ts), or null */
  bundler: StaticBundler | null = null;
  /** The list being built gives its eligible draws to the bundler */
  private bundling = false;
  /** The render context of the render in progress (set in `begin`) */
  private context: unknown = null;

  /** The renders in progress (`_renderScene` calls), outermost first */
  private readonly stack: number[] = [];
  private seq = 0;
  /** Each parent render's (0: none) latest child render */
  private readonly lastChild = new Map<number, number>();
  /** Each render in progress: its parent and the render before it under that parent (-1: none) */
  private readonly prevOf = new Map<number, { parent: number; prev: number }>();
  /** Each parent render's (0: none) latest child render that built a list, and the list */
  private readonly builtUnder = new Map<number, { ord: number; list: RenderListLike }>();

  /** A render of a scene begins (installDrawingPipeline wraps `_renderScene`) */
  enterRender(): void {
    const ord = ++this.seq;
    const parent = this.stack.length ? this.stack[this.stack.length - 1] : 0;
    this.prevOf.set(ord, { parent, prev: this.lastChild.get(parent) ?? -1 });
    this.lastChild.set(parent, ord);
    this.stack.push(ord);
  }

  /** The render begun last ends; what its children left goes with it */
  exitRender(): void {
    const ord = this.stack.pop();
    if (ord === undefined) return;
    this.prevOf.delete(ord);
    this.lastChild.delete(ord);
    this.builtUnder.delete(ord);
  }

  reuseListFor(renderObjectFunction: object, scene?: { updateMatrixWorld(force?: boolean): void }): void {
    this.reusers.add(renderObjectFunction);
    if (!scene || (scene as { __lcMatrixSkip?: boolean }).__lcMatrixSkip) return;
    (scene as { __lcMatrixSkip?: boolean }).__lcMatrixSkip = true;
    const own = scene.updateMatrixWorld;
    const reusing = (s: unknown) => this.reusingCall(s);
    scene.updateMatrixWorld = function (this: unknown, force?: boolean): void {
      if (force !== true && reusing(this)) return;
      own.call(this, force);
    };
  }

  private frameId(): number {
    const r = (this as unknown as { renderer: RendererLike | null }).renderer;
    return r?._nodes?.nodeFrame?.frameId ?? -1;
  }

  /** The render in progress names a reusing object function, or none */
  private reuserNow(): boolean {
    const r = (this as unknown as { renderer: RendererLike | null }).renderer;
    const fn = r?._renderObjectFunction;
    return Boolean(this.enabled && fn && typeof fn === "function" && this.reusers.has(fn));
  }

  /** The render in progress: its parent and the render before it, if it went through `_renderScene` */
  private placeNow(): { parent: number; prev: number } | undefined {
    const ord = this.stack[this.stack.length - 1];
    return ord === undefined ? undefined : this.prevOf.get(ord);
  }

  /** The render in progress will reuse the list the render before it built for `scene` (its matrices are current) */
  private reusingCall(scene: unknown): boolean {
    if (!this.reuserNow()) return false;
    const place = this.placeNow();
    const last = place && this.builtUnder.get(place.parent);
    return Boolean(last && last.ord === place.prev && last.list.scene === scene && this.builtBy.get(last.list)?.frame === this.frameId());
  }

  begin(...args: Parameters<StandardDrawingPipeline["begin"]>): void {
    this.context = args[1];
    super.begin(...args);
  }

  beginRenderList(renderList: RenderListLike): void {
    this.bundling = false;
    const frameId = this.frameId();
    const place = this.placeNow();
    const built = this.builtBy.get(renderList);
    if (this.reuserNow() && place && built && built.frame === frameId && built.parent === place.parent && built.ord === place.prev) {
      this.reusing = renderList;
      this.reused++;
      return;
    }
    this.reusing = null;
    this.swap = renderList.camera ? casterSwapFor(renderList.camera as never, frameId) : null;
    const ord = this.stack[this.stack.length - 1];
    if (place && ord !== undefined) {
      this.builtBy.set(renderList, { frame: frameId, parent: place.parent, ord });
      this.builtUnder.set(place.parent, { ord, list: renderList });
    } else {
      // Built outside a render (compileAsync): never reused
      this.builtBy.delete(renderList);
    }
    super.beginRenderList(renderList as never);
    // Only in a render (a compile must see every draw), never for the headlight's shadow
    if (this.bundler !== null && place !== undefined && this.swap === null) {
      this.bundling = this.bundler.beginList(renderList, renderList.scene, renderList.camera, this.context);
    }
  }

  isCulled(object: unknown, camera: unknown): boolean {
    const culled = (StandardDrawingPipeline.prototype as unknown as PipelineHooks).isCulled.call(this, object, camera);
    if (culled && this.bundling) this.bundler!.culled(object);
    return culled;
  }

  pushRenderItem(renderList: unknown, object: unknown, geometry: unknown, material: unknown, groupOrder: number, z: number, group: unknown, clippingContext: unknown): void {
    if (this.bundling && this.bundler!.take(object, geometry, material, groupOrder, z, group, clippingContext)) return;
    (StandardDrawingPipeline.prototype as unknown as PipelineHooks).pushRenderItem.call(this, renderList, object, geometry, material, groupOrder, z, group, clippingContext);
  }

  project(...args: Parameters<StandardDrawingPipeline["project"]>): void {
    if (this.reusing !== null) return;
    const swap = this.swap;
    if (swap !== null) {
      const [object, camera, groupOrder, renderList, clippingContext] = args as unknown as [ObjectLike, unknown, number, unknown, unknown];
      if (swap.replaced.has(object as never)) {
        // Drawn by a stand-in; what hangs under it is still walked
        if (object.visible === false) return;
        for (const child of object.children) this.project(child as never, camera as never, groupOrder, renderList as never, clippingContext as never);
        return;
      }
      if (swap.proxies.has(object as never)) {
        const self = this as unknown as PipelineHooks;
        if (object.visible !== false && self.isCulled(object, camera) === false) self.pushRenderItem(renderList, object, object.geometry, object.material, groupOrder, 0, null, clippingContext);
        return;
      }
    }
    super.project(...args);
  }

  finishRenderList(renderList: RenderListLike): void {
    this.swap = null;
    if (this.bundling) {
      this.bundling = false;
      this.bundler!.finishList(renderList);
    }
    if (this.reusing === renderList) {
      this.reusing = null;
      // Its lights still go on, as its finish() does: the lights' node is one per scene (three's Lighting.getNode),
      // shared by every list of it and put back as it was after each render. Left alone, the see-through render drew
      // with whatever lights the render before had set (a mirror's or the probe's, without the player's headlight
      // spots): its surfaces lit wrong, and each a pipeline of its own built in the race
      const list = renderList as RenderListLike & { lightsNode?: { setLights(lights: unknown[]): unknown }; lightsArray?: unknown[]; lighting?: { enabled?: boolean } };
      list.lightsNode?.setLights(list.lighting?.enabled === false ? [] : (list.lightsArray ?? []));
      return;
    }
    super.finishRenderList(renderList as never);
  }
}

/** Puts the pipeline on the renderer (once, after init); the installed one if there is one already */
export function installDrawingPipeline(renderer: unknown): LcDrawingPipeline | null {
  const r = renderer as { drawingPipeline?: unknown; _renderScene?: (...args: unknown[]) => unknown };
  if (r.drawingPipeline instanceof LcDrawingPipeline) return r.drawingPipeline;
  if (!(r.drawingPipeline instanceof StandardDrawingPipeline)) return null;
  const pipeline = new LcDrawingPipeline();
  r.drawingPipeline = pipeline;
  // Each render of a scene counted, nested ones under their parent (a list is reused only from the render just before)
  const renderScene = r._renderScene;
  if (typeof renderScene === "function") {
    r._renderScene = function (this: unknown, ...args: unknown[]): unknown {
      pipeline.enterRender();
      try {
        return renderScene.apply(this, args);
      } finally {
        pipeline.exitRender();
      }
    };
  }
  return pipeline;
}
