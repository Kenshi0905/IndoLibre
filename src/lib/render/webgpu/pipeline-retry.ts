/**
 * A render pipeline whose creation failed is made again, rather than leaving what it draws undrawn for the session.
 *
 * three r187 marks a pipeline whose (async) creation failed with an error and keeps it in its cache: the draw skips it
 * and the render object never asks again, so the object stays invisible for good. Firefox 161 on Windows failed most of
 * a scene's precompiled pipelines that way ("Missing required 'format' member of GPUDepthStencilState": its depth
 * target was rebuilt under the precompile), and the circuit and cars drew with holes. Here a failed one is dropped from
 * the cache when its render object next asks whether it is ready: the draw after makes it anew, with the state of
 * then. A pipeline that keeps failing (the same key, `MAX_RETRIES` times) is left failed, and said so once.
 *
 * Patches `isReady` of three's Pipelines (r187): it is called once per draw, before the draw; `get(renderObject)`
 * holds the render object's pipeline, `backend.get(pipeline).error` marks a failure, and getForRender makes a new one
 * when the render object's `pipeline` is undefined.
 */

interface PipelineLike {
  cacheKey: string;
  usedTimes: number;
  vertexProgram?: { usedTimes: number };
  fragmentProgram?: { usedTimes: number };
}

interface PipelinesLike {
  caches: Map<string, PipelineLike>;
  backend: { get(o: object): { error?: boolean } };
  get(renderObject: object): { pipeline?: PipelineLike };
  isReady(renderObject: object): boolean;
}

const MAX_RETRIES = 2;

export function retryFailedPipelines(renderer: unknown): boolean {
  const pipelines = (renderer as { _pipelines?: PipelinesLike })._pipelines;
  if (!pipelines || typeof pipelines.isReady !== "function" || typeof pipelines.get !== "function" || !(pipelines.caches instanceof Map)) return false;
  const isReady = pipelines.isReady.bind(pipelines);
  /** Failures per pipeline key (each failed pipeline counted once, however many render objects shared it) */
  const failures = new Map<string, number>();
  /** Failed pipelines already counted: another render object still holding one is let go of it without a count */
  const counted = new WeakSet<object>();
  pipelines.isReady = (renderObject: object) => {
    const data = pipelines.get(renderObject);
    const pipeline = data.pipeline;
    if (pipeline && pipelines.backend.get(pipeline as object).error === true) {
      let n = failures.get(pipeline.cacheKey) ?? 0;
      if (!counted.has(pipeline)) {
        counted.add(pipeline);
        n++;
        failures.set(pipeline.cacheKey, n);
        if (n <= MAX_RETRIES) console.warn(`[gpu] a render pipeline failed to build: made again at its next draw (${n}/${MAX_RETRIES})`);
        else if (n === MAX_RETRIES + 1) console.warn("[gpu] a render pipeline keeps failing to build: what it draws is left out");
      }
      if (n <= MAX_RETRIES) {
        if (pipelines.caches.get(pipeline.cacheKey) === pipeline) pipelines.caches.delete(pipeline.cacheKey);
        pipeline.usedTimes = Math.max(0, pipeline.usedTimes - 1);
        data.pipeline = undefined;
        (renderObject as { pipeline?: unknown }).pipeline = undefined;
        return false;
      }
    }
    return isReady(renderObject);
  };
  return true;
}
