/**
 * One `writeBuffer` per uniform buffer update instead of one per changed range.
 *
 * three (r187) uploads a uniform buffer's changed uniforms as ranges, merging only ranges that touch: a camera's
 * render-group buffer whose view matrix, projection and position changed is three or more writes, an object's
 * matrices two or three. Measured at RISE on Ultra: ~1,980 `queue.writeBuffer` calls a frame for ~890 buffer updates,
 * and `writeBuffer` was the largest single item in the main thread's profile (each call crosses into the GPU process).
 * Uniform buffers are small, so writing from the first changed byte to the last in one call costs a few hundred bytes
 * more and saves the calls; the bytes between are the buffer's current values, which the GPU copy holds already.
 *
 * This replaces three's WebGPUBindingUtils.updateBinding (r187); a three upgrade must check it is still called per
 * buffer binding with `binding.updateRanges` (sorted, in elements of `binding.buffer`) and `backend.get(binding).buffer`.
 * `?uploads=ranges` keeps three's own, to compare.
 */

/** A span this large or larger is left to three's per-range writes (bytes) */
const MAX_SPAN_BYTES = 16384;

interface BufferBinding {
  buffer: ArrayBufferView | ArrayBuffer;
  updateRanges: readonly { start: number; count: number }[];
  isNodeUniformBuffer?: boolean;
}

/**
 * A uniform array's buffer (three's NodeUniformBuffer: `uniformArray(...)`) has no change tracking in r187: its
 * `update()` is always true, so every bind group holding one rewrites the whole array each time its group refreshes
 * (once per render). The other cars' beams' two 32-entry arrays did so ~166 times a frame at RISE on Ultra, unchanged
 * in a solo drive. The last bytes written to each GPU buffer are kept here and an identical upload is skipped (a new
 * GPU buffer for the binding has no entry, so its first upload always goes).
 */
const lastArrayUpload = new WeakMap<object, Uint32Array>();

function sameAsLastUpload(gpuBuffer: object, array: ArrayBufferView): boolean {
  const words = new Uint32Array(array.buffer, array.byteOffset, array.byteLength >> 2);
  const last = lastArrayUpload.get(gpuBuffer);
  if (last && last.length === words.length) {
    let same = true;
    for (let i = 0; i < words.length; i++) {
      if (last[i] !== words[i]) {
        same = false;
        break;
      }
    }
    if (same) return true;
    last.set(words);
    return false;
  }
  lastArrayUpload.set(gpuBuffer, words.slice());
  return false;
}

interface BackendLike {
  device?: { queue: { writeBuffer(buffer: unknown, offset: number, data: ArrayBufferView, dataOffset?: number, size?: number): void } };
  get(binding: unknown): { buffer?: unknown };
  bindingUtils?: { updateBinding(binding: BufferBinding): void };
}

/** Installs the merged writes on the renderer's WebGPU backend (once, after init); false where it can't */
export function mergeUniformUploads(renderer: unknown): boolean {
  const backend = (renderer as { backend?: BackendLike }).backend;
  const utils = backend?.bindingUtils;
  const device = backend?.device;
  if (!backend || !utils || !device || typeof utils.updateBinding !== "function") return false;
  const original = utils.updateBinding;
  if ((original as { merged?: boolean }).merged) return true;
  const merged = function (this: unknown, binding: BufferBinding): void {
    const ranges = binding.updateRanges;
    const array = binding.buffer;
    if (ranges.length === 0 && binding.isNodeUniformBuffer === true && ArrayBuffer.isView(array) && array.byteLength % 4 === 0) {
      const gpuBuffer = backend.get(binding).buffer as object | undefined;
      if (gpuBuffer && sameAsLastUpload(gpuBuffer, array)) return;
      original.call(this, binding);
      return;
    }
    if (ranges.length < 2 || !ArrayBuffer.isView(array) || (array as Float32Array).BYTES_PER_ELEMENT !== 4) {
      original.call(this, binding);
      return;
    }
    let start = ranges[0].start;
    let end = start + ranges[0].count;
    for (let i = 1; i < ranges.length; i++) {
      const r = ranges[i];
      if (r.start < start) start = r.start;
      if (r.start + r.count > end) end = r.start + r.count;
    }
    const gpuBuffer = backend.get(binding).buffer;
    if ((end - start) * 4 >= MAX_SPAN_BYTES || !gpuBuffer) {
      original.call(this, binding);
      return;
    }
    device.queue.writeBuffer(gpuBuffer, start * 4, array, start, end - start);
  };
  (merged as { merged?: boolean }).merged = true;
  utils.updateBinding = merged;
  return true;
}

/** three's DynamicDrawUsage (constants.js; three/webgpu is not imported here) */
const DYNAMIC_DRAW_USAGE = 35048;

interface AttributesLike {
  get(attribute: object): { version?: number; __lcUploadFrame?: number };
  update(attribute: { usage?: number; version: number }, type: number): void;
}

export interface DynamicUploadStats {
  /** Off: three's (every render re-uploads a dynamic buffer) */
  enabled: boolean;
  /** Uploads skipped since the last reset (`?profile`) */
  skipped: number;
}

/**
 * A dynamic-usage vertex buffer goes up once a frame, plus whenever its version moves, instead of once per render.
 *
 * three (r187) re-uploads every DynamicDrawUsage buffer on each render that draws it, whether its version moved or not
 * (Attributes.update): the opponent cars' instance pool, the crowds, the grass clumps, the debris and flags went up
 * again for the view, every shadow cascade, the reflection face and the see-through pass, ~5 times a frame. Every
 * writer bumps the version when it writes (`needsUpdate`), so a version change uploads at once in any render; the one
 * upload a frame without a change keeps three's guarantee for a write made between frames.
 *
 * three upgrade: check `Attributes.update(attribute, type)` still uploads on `data.version < attribute.version ||
 * usage === DynamicDrawUsage`, with `data.version` undefined before the buffer exists. `?uploads=ranges` keeps three's.
 */
export function dedupeDynamicUploads(renderer: unknown): DynamicUploadStats | null {
  const r = renderer as { _attributes?: AttributesLike & { __lcDynamic?: DynamicUploadStats }; _nodes?: { nodeFrame?: { frameId: number } } };
  const attributes = r._attributes;
  if (!attributes || typeof attributes.update !== "function" || typeof attributes.get !== "function") return null;
  if (attributes.__lcDynamic) return attributes.__lcDynamic;
  const stats: DynamicUploadStats = { enabled: true, skipped: 0 };
  const original = attributes.update.bind(attributes);
  attributes.update = (attribute, type) => {
    if (attribute.usage !== DYNAMIC_DRAW_USAGE || !stats.enabled) {
      original(attribute, type);
      return;
    }
    const data = attributes.get(attribute);
    const frame = r._nodes?.nodeFrame?.frameId ?? -1;
    if (data.version !== undefined && data.version >= attribute.version && data.__lcUploadFrame === frame) {
      stats.skipped++;
      return;
    }
    original(attribute, type);
    data.__lcUploadFrame = frame;
  };
  attributes.__lcDynamic = stats;
  return stats;
}
