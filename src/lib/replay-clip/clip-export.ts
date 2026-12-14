/**
 * A replay clip's encoders: loaded only when a clip is exported (`import("./clip-export")`), with the two muxers it
 * needs (vendor/, MIT). The sound comes first (drive-session.ts recordClip's sound pass): the mix's samples are encoded
 * as they come (WebCodecs AudioEncoder: AAC for an MP4, Opus for a WebM) and the encoded chunks kept, about 1.2 MB a
 * minute. Then each frame the drive draws is cropped to 16:9 from the middle of the canvas and scaled to the clip's
 * size on a 2D canvas off the page, encoded (VideoEncoder) and written, with the sound's chunks laid in by time between
 * the frames, into an MP4 (H.264, the index at the front so a player can start before the end) or a WebM (VP9 / AV1).
 *
 * The file is written to the page's private storage as it is made (the origin private file system), so a clip of
 * many minutes never sits in memory; where the browser can't write there, it is built in memory and kept short
 * (ClipExport.tsx).
 *
 * Timestamps come from the frame's or the sample's index, never the clock: the clip runs at its exact rate however
 * long each frame took to draw and encode, and the sound keeps its place against the picture.
 */
import { Muxer as Mp4Muxer, ArrayBufferTarget as Mp4Memory, StreamTarget as Mp4Stream } from "./vendor/mp4-muxer.mjs";
import { Muxer as WebmMuxer, ArrayBufferTarget as WebmMemory, StreamTarget as WebmStream } from "./vendor/webm-muxer.mjs";
import { clipAudioEncoderConfig, clipEncoderConfig, type ClipAudio, type ClipFormat } from "./clip-codec";

/** Frames waiting in the encoder before the drive holds the next one back */
const MAX_QUEUED_FRAMES = 3;
/** A key frame every this many seconds (a player can seek, a chat app can cut) */
const KEY_FRAME_EVERY_S = 2;
/** The file is written in pieces this large */
const WRITE_CHUNK_BYTES = 8 * 1024 * 1024;
/** The folder of the page's private storage the clips are written into (emptied before each clip) */
const CLIP_FOLDER = "replay-clips";

const WEBM_CODEC = { vp9: "V_VP9", av1: "V_AV1", avc: "V_MPEG4/ISO/AVC" } as const;
const WEBM_AUDIO_CODEC = { opus: "A_OPUS", aac: "A_AAC" } as const;

const asError = (err: unknown): Error => (err instanceof Error ? err : new Error(String(err)));

function safeClose(resource: { close(): void; state?: string } | null | undefined): void {
  if (!resource || resource.state === "closed") return;
  try {
    resource.close();
  } catch {
    // Closed already
  }
}

/** A sound track's encoded chunks, in order */
export interface ClipSoundTrack {
  audio: ClipAudio;
  chunks: { chunk: EncodedAudioChunk; meta?: EncodedAudioChunkMetadata }[];
}

/**
 * Samples an encoder puts before the sound it is given (AAC's priming: 2112 from Apple's encoder), measured by encoding
 * a burst of noise and decoding it again (WebCodecs) and finding where it lands. An MP4 here has no edit list to say
 * so, and a player would play the sound that late; Opus says it in its own header, and that header's decoder drops
 * it (0 then). 0 where it can't be measured.
 */
export async function measureEncoderDelay(audio: ClipAudio): Promise<number> {
  if (typeof AudioEncoder !== "function" || typeof AudioDecoder !== "function") return 0;
  const rate = audio.sampleRate;
  const n = Math.round(rate * 0.3);
  const burstAt = Math.round(rate * 0.05);
  const burstLen = Math.round(rate * 0.1);
  // Noise, smoothed so the encoder's low-pass keeps most of it, in a burst with a sharp start
  const source = new Float32Array(n);
  let seed = 12345;
  let prev = 0;
  for (let i = burstAt; i < burstAt + burstLen; i++) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    const white = (seed / 0xffffffff) * 2 - 1;
    prev = prev * 0.5 + white * 0.5;
    source[i] = prev * 0.8;
  }
  try {
    const encoded: { chunk: EncodedAudioChunk; meta?: EncodedAudioChunkMetadata }[] = [];
    let failed = false;
    const encoder = new AudioEncoder({ output: (chunk, meta) => encoded.push(meta ? { chunk, meta } : { chunk }), error: () => (failed = true) });
    try {
      encoder.configure(clipAudioEncoderConfig(audio));
      const planar = new Float32Array(n * 2);
      planar.set(source, 0);
      planar.set(source, n);
      const pcm = new AudioData({ format: "f32-planar", sampleRate: rate, numberOfFrames: n, numberOfChannels: 2, timestamp: 0, data: planar });
      try {
        encoder.encode(pcm);
      } finally {
        safeClose(pcm);
      }
      await encoder.flush();
    } finally {
      safeClose(encoder);
    }
    if (failed || !encoded.length) return 0;
    const decoded: Float32Array[] = [];
    const decoder = new AudioDecoder({
      output: (data) => {
        try {
          const out = new Float32Array(data.numberOfFrames);
          data.copyTo(out, { planeIndex: 0, format: "f32-planar" });
          decoded.push(out);
        } finally {
          safeClose(data);
        }
      },
      error: () => (failed = true),
    });
    try {
      const config = encoded.find((e) => e.meta?.decoderConfig)?.meta?.decoderConfig;
      decoder.configure(config ?? { codec: audio.codec, sampleRate: rate, numberOfChannels: 2 });
      for (const { chunk } of encoded) decoder.decode(chunk);
      await decoder.flush();
    } finally {
      safeClose(decoder);
    }
    if (failed) return 0;
    const out = new Float32Array(decoded.reduce((sum, d) => sum + d.length, 0));
    let at = 0;
    for (const d of decoded) {
      out.set(d, at);
      at += d.length;
    }
    return bestLag(source, out, Math.min(8192, Math.round(rate * 0.1)));
  } catch {
    return 0;
  }
}

/** The shift (0..`maxLag` samples) at which `out` best matches `source` (cross-correlation) */
export function bestLag(source: Float32Array, out: Float32Array, maxLag: number): number {
  let best = 0;
  let bestScore = -Infinity;
  for (let lag = 0; lag <= maxLag; lag++) {
    let score = 0;
    const end = Math.min(source.length, out.length - lag);
    for (let i = 0; i < end; i++) score += source[i] * out[i + lag];
    if (score > bestScore) {
      bestScore = score;
      best = lag;
    }
  }
  return best;
}

/**
 * Encodes the clip's sound as the drive hands it over (ClipSound `pcm`). The first `delaySamples` given are dropped
 * (`measureEncoderDelay`): the encoder's own lead-in takes their place, so the sound plays at its time against the
 * picture.
 */
export class ClipSoundEncoder {
  private readonly encoder: AudioEncoder;
  private readonly chunks: ClipSoundTrack["chunks"] = [];
  private failure: Error | null = null;
  /** Samples given to the encoder */
  private samples = 0;
  /** Samples handed over (the ones dropped too) */
  private handed = 0;
  private skip: number;
  private closed = false;

  constructor(
    readonly audio: ClipAudio,
    delaySamples = 0
  ) {
    this.skip = Math.max(0, Math.round(delaySamples));
    this.encoder = new AudioEncoder({
      output: (chunk, meta) => {
        this.chunks.push(meta ? { chunk, meta } : { chunk });
      },
      error: (err) => {
        this.failure ??= asError(err);
      },
    });
    try {
      this.encoder.configure(clipAudioEncoderConfig(audio));
    } catch (err) {
      safeClose(this.encoder);
      throw err;
    }
  }

  get error(): Error | null {
    return this.failure;
  }

  /** Samples handed over so far */
  get given(): number {
    return this.handed;
  }

  /** The next samples (stereo) */
  add(left: Float32Array, right: Float32Array): void {
    if (this.closed) return;
    if (this.failure) throw this.failure;
    this.handed += left.length;
    if (this.skip > 0) {
      const drop = Math.min(this.skip, left.length);
      this.skip -= drop;
      left = left.subarray(drop);
      right = right.subarray(drop);
    }
    const frames = left.length;
    if (frames === 0) return;
    const data = new Float32Array(frames * 2);
    data.set(left, 0);
    data.set(right, frames);
    const pcm = new AudioData({
      format: "f32-planar",
      sampleRate: this.audio.sampleRate,
      numberOfFrames: frames,
      numberOfChannels: 2,
      timestamp: Math.round((this.samples * 1_000_000) / this.audio.sampleRate),
      data,
    });
    try {
      this.encoder.encode(pcm);
    } finally {
      pcm.close();
    }
    this.samples += frames;
  }

  /** Every sample given: the encoded track */
  async finish(): Promise<ClipSoundTrack> {
    if (this.closed) throw new Error("sound closed");
    try {
      await this.encoder.flush();
      if (this.failure) throw this.failure;
      return { audio: this.audio, chunks: this.chunks };
    } finally {
      this.closed = true;
      safeClose(this.encoder);
    }
  }

  cancel(): void {
    if (this.closed) return;
    this.closed = true;
    safeClose(this.encoder);
  }
}

/**
 * Where a clip's file is written: the page's private storage (under a name of its own, `storageName`), or memory.
 * `name` is the file's name as saved or shared.
 */
export type ClipOutput =
  | { kind: "disk"; folder: FileSystemDirectoryHandle; handle: FileSystemFileHandle; writable: FileSystemWritableFileStream; name: string; storageName: string }
  | { kind: "memory"; name: string };

/** Clips of this page in the private storage, being made or kept for a save (never cleared) */
const inUse = new Set<string>();
/** A clip file older than this that isn't this page's was left by a closed tab or a crash (ms) */
const STALE_CLIP_MS = 45 * 60 * 1000;

/** The clips' folder of the page's private storage, or null where the browser has none */
async function clipFolder(): Promise<FileSystemDirectoryHandle | null> {
  try {
    if (typeof navigator === "undefined" || typeof navigator.storage?.getDirectory !== "function") return null;
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(CLIP_FOLDER, { create: true });
  } catch {
    return null;
  }
}

/**
 * Clips left in the page's private storage by a closed tab or a crash: deleted. Never this page's own, nor a file
 * written in the last `STALE_CLIP_MS` (another tab may be making it: a long clip's sound pass writes nothing)
 */
export async function clearClipFiles(): Promise<void> {
  const folder = await clipFolder();
  if (!folder) return;
  try {
    const now = Date.now();
    const entries = (folder as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries();
    for await (const [name, handle] of entries) {
      if (inUse.has(name) || handle.kind !== "file") continue;
      const file = await (handle as FileSystemFileHandle).getFile();
      if (now - file.lastModified > STALE_CLIP_MS) await folder.removeEntry(name).catch(() => {});
    }
  } catch {
    // The browser can't list the folder: left as it is
  }
}

/**
 * Space the page's private storage can still take (bytes), or null where the browser can't write files there (no
 * private file system, or no writable file streams on the page: the clip is built in memory then)
 */
export async function clipDiskRoom(): Promise<number | null> {
  try {
    if (typeof navigator === "undefined" || typeof navigator.storage?.estimate !== "function") return null;
    if (typeof FileSystemFileHandle === "undefined" || typeof FileSystemFileHandle.prototype.createWritable !== "function") return null;
    const { quota, usage } = await navigator.storage.estimate();
    if (quota === undefined) return null;
    return Math.max(0, quota - (usage ?? 0));
  } catch {
    return null;
  }
}

/** Opens the clip's file in the page's private storage, or memory where it can't be */
export async function openClipOutput(name: string, preferDisk: boolean): Promise<ClipOutput> {
  if (preferDisk) {
    const folder = await clipFolder();
    if (folder) {
      // Unique, so a second clip in the same minute never shares (or deletes) the first one's file
      const storageName = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${name}`;
      try {
        const handle = await folder.getFileHandle(storageName, { create: true });
        inUse.add(storageName);
        const writable = await handle.createWritable();
        return { kind: "disk", folder, handle, writable, name, storageName };
      } catch {
        inUse.delete(storageName);
        await folder.removeEntry(storageName).catch(() => {});
        // No writable stream here: memory
      }
    }
  }
  return { kind: "memory", name };
}

/** Deletes the clip's file (stopped, or saved and closed) */
export async function discardClipOutput(output: ClipOutput): Promise<void> {
  if (output.kind !== "disk") return;
  try {
    await output.writable.abort();
  } catch {
    // Closed already
  }
  try {
    await output.folder.removeEntry(output.storageName);
  } catch {
    // Gone already
  }
  inUse.delete(output.storageName);
}

interface MuxWriter {
  addVideo(chunk: EncodedVideoChunk, meta?: EncodedVideoChunkMetadata): void;
  addAudio(chunk: EncodedAudioChunk, meta?: EncodedAudioChunkMetadata): void;
  /** The file is complete: its bytes, when it was built in memory */
  finalize(): ArrayBuffer | null;
}

export class ClipEncoder {
  private readonly encoder: VideoEncoder;
  private readonly mux: MuxWriter;
  private readonly canvas: OffscreenCanvas;
  private readonly ctx: OffscreenCanvasRenderingContext2D;
  /** The sound's chunks not yet in the file */
  private readonly sound: ClipSoundTrack["chunks"];
  private nextSound = 0;
  /** Writes to the file under way, in order */
  private writes: Promise<void> = Promise.resolve();
  private failure: Error | null = null;
  private closed = false;

  constructor(
    readonly format: ClipFormat,
    private readonly output: ClipOutput,
    expectedFrames: number,
    track: ClipSoundTrack | null
  ) {
    const { width, height, fps } = format;
    this.sound = track ? track.chunks : [];
    const audio = track?.audio ?? null;
    const onData = (data: Uint8Array, position: number) => this.write(data, position);
    if (format.container === "mp4") {
      const memory = output.kind === "memory" ? new Mp4Memory() : null;
      const muxer = new Mp4Muxer({
        target: memory ?? new Mp4Stream({ onData, chunked: true, chunkSize: WRITE_CHUNK_BYTES }),
        video: { codec: "avc", width, height, frameRate: fps },
        ...(audio ? { audio: { codec: audio.mux === "aac" ? "aac" : "opus", numberOfChannels: audio.channels, sampleRate: audio.sampleRate } } : {}),
        // In memory the index is moved to the front at the end; on disk room for it is kept at the front
        fastStart: memory ? "in-memory" : { expectedVideoChunks: expectedFrames, ...(audio ? { expectedAudioChunks: this.sound.length } : {}) },
        firstTimestampBehavior: "offset",
      });
      this.mux = {
        addVideo: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
        addAudio: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
        finalize: () => (muxer.finalize(), memory ? memory.buffer : null),
      };
    } else {
      const memory = output.kind === "memory" ? new WebmMemory() : null;
      const muxer = new WebmMuxer({
        target: memory ?? new WebmStream({ onData, chunked: true, chunkSize: WRITE_CHUNK_BYTES }),
        video: { codec: WEBM_CODEC[format.mux], width, height, frameRate: fps },
        ...(audio ? { audio: { codec: WEBM_AUDIO_CODEC[audio.mux], numberOfChannels: audio.channels, sampleRate: audio.sampleRate } } : {}),
        firstTimestampBehavior: "offset",
      });
      this.mux = {
        addVideo: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
        addAudio: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
        finalize: () => (muxer.finalize(), memory ? memory.buffer : null),
      };
    }
    this.encoder = new VideoEncoder({
      output: (chunk, meta) => {
        try {
          // The sound up to this frame goes in first: the file's tracks interleave
          this.addSound(chunk.timestamp);
          this.mux.addVideo(chunk, meta);
        } catch (err) {
          this.failure ??= asError(err);
        }
      },
      error: (err) => {
        this.failure ??= asError(err);
      },
    });
    try {
      this.encoder.configure(clipEncoderConfig(format));
      this.canvas = new OffscreenCanvas(width, height);
      const ctx = this.canvas.getContext("2d", { alpha: false });
      if (!ctx) throw new Error("no 2D canvas for the clip");
      this.ctx = ctx;
      this.ctx.imageSmoothingQuality = "high";
    } catch (err) {
      safeClose(this.encoder);
      throw err;
    }
  }

  /** A piece of the file, written after the ones before it */
  private write(data: Uint8Array, position: number): void {
    if (this.output.kind !== "disk") return;
    const writable = this.output.writable;
    const bytes = data.slice();
    this.writes = this.writes.then(
      () => writable.write({ type: "write", position, data: bytes }),
      () => undefined
    );
    this.writes.catch((err: unknown) => {
      this.failure ??= asError(err);
    });
  }

  /** The sound's chunks up to `untilUs` (all of them with no argument) */
  private addSound(untilUs = Infinity): void {
    const end = indexPast(this.sound, this.nextSound, untilUs, (c) => c.chunk.timestamp);
    while (this.nextSound < end) {
      const { chunk, meta } = this.sound[this.nextSound++];
      this.mux.addAudio(chunk, meta);
    }
  }

  /** Set when the encoder, the muxer or the file failed: the clip can't be finished */
  get error(): Error | null {
    return this.failure;
  }

  /** The encoder is behind: the drive waits a frame */
  busy(): boolean {
    return !this.closed && this.encoder.encodeQueueSize > MAX_QUEUED_FRAMES;
  }

  /** Frame `index` from the drive's canvas, read now (the canvas holds it only until this task ends) */
  frame(source: HTMLCanvasElement, index: number): void {
    if (this.closed) return;
    if (this.failure) throw this.failure;
    const { width, height, fps } = this.format;
    // The middle 16:9 of the canvas, whatever its shape (a phone, an ultrawide, three screens)
    const sw = source.width;
    const sh = source.height;
    const aspect = width / height;
    const cropW = Math.min(sw, sh * aspect);
    const cropH = cropW / aspect;
    this.ctx.drawImage(source, (sw - cropW) / 2, (sh - cropH) / 2, cropW, cropH, 0, 0, width, height);
    const usPerFrame = 1_000_000 / fps;
    const frame = new VideoFrame(this.canvas, { timestamp: Math.round(index * usPerFrame), duration: Math.round(usPerFrame) });
    try {
      this.encoder.encode(frame, { keyFrame: index % Math.round(fps * KEY_FRAME_EVERY_S) === 0 });
    } finally {
      frame.close();
    }
  }

  /** Every frame given: the file */
  async finish(): Promise<File> {
    if (this.closed) throw new Error("clip closed");
    try {
      await this.encoder.flush();
      if (this.failure) throw this.failure;
    } finally {
      this.closed = true;
      safeClose(this.encoder);
    }
    this.addSound();
    const bytes = this.mux.finalize();
    const { format, output } = this;
    if (output.kind === "memory") return new File([bytes ?? new ArrayBuffer(0)], output.name, { type: format.mime });
    await this.writes;
    if (this.failure) throw this.failure;
    await output.writable.close();
    // Handed on under its own name and type (the storage keeps neither); still read from the storage, not memory
    return new File([await output.handle.getFile()], output.name, { type: format.mime });
  }

  /** Stopped: the encoder's work is dropped (the file is deleted with `discardClipOutput`) */
  cancel(): void {
    if (this.closed) return;
    this.closed = true;
    safeClose(this.encoder);
  }
}

/** The clip's file name: "librecorsa-<circuit>-<yyyy-mm-dd-hhmm>.<ext>" */
export function clipFileName(trackId: string, ext: string, at: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}`;
  const circuit = trackId.replace(/[^a-z0-9_-]+/gi, "").slice(0, 40) || "replay";
  return `librecorsa-${circuit}-${stamp}.${ext}`;
}

/** The index past the last of `items` from `from` on whose time is at most `untilUs` (they are in time order) */
export function indexPast<T>(items: readonly T[], from: number, untilUs: number, timeOf: (item: T) => number): number {
  let i = from;
  while (i < items.length && timeOf(items[i]) <= untilUs) i++;
  return i;
}
