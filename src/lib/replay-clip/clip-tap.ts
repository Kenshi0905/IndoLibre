/**
 * A replay clip's sound: the drive's mix (CarAudio `mix`, before the player's volume and mute) copied off the audio
 * thread as it plays. An AudioWorklet beside the speakers' path keeps every block the context renders and posts them
 * to the page in runs of `TAP_FRAMES`, each with the number of its first frame on the context's clock, so the drive
 * can cut the clip's samples out to the frame (drive-session.ts recordClip). The worklet writes no sound of its own.
 */

/** Frames a run carries (85 ms at 48 kHz): few messages, little held back */
export const TAP_FRAMES = 4096;
const PROCESSOR = "lc-clip-tap";

const WORKLET_SOURCE = `
class ClipTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.live = true;
    this.fill = 0;
    this.first = 0;
    this.left = new Float32Array(${TAP_FRAMES});
    this.right = new Float32Array(${TAP_FRAMES});
    this.port.onmessage = () => {
      this.live = false;
    };
  }
  flush() {
    if (this.fill === 0) return;
    this.port.postMessage({ first: this.first, frames: this.fill, left: this.left, right: this.right }, [this.left.buffer, this.right.buffer]);
    this.left = new Float32Array(${TAP_FRAMES});
    this.right = new Float32Array(${TAP_FRAMES});
    this.fill = 0;
  }
  process(inputs) {
    if (!this.live) return false;
    const input = inputs[0];
    const l = input && input.length > 0 ? input[0] : null;
    const r = input && input.length > 1 ? input[1] : l;
    const n = l ? l.length : 128;
    if (this.fill + n > this.left.length) this.flush();
    if (this.fill === 0) this.first = currentFrame;
    if (l) {
      this.left.set(l, this.fill);
      this.right.set(r, this.fill);
    } else {
      this.left.fill(0, this.fill, this.fill + n);
      this.right.fill(0, this.fill, this.fill + n);
    }
    this.fill += n;
    if (this.fill >= this.left.length) this.flush();
    return true;
  }
}
registerProcessor("${PROCESSOR}", ClipTap);
`;

/** Contexts the worklet's module is loaded into (once each) */
const loaded = new WeakMap<BaseAudioContext, Promise<void>>();

export interface MixTap {
  readonly sampleRate: number;
  /** Stops taking the sound; the run under way is dropped */
  stop(): void;
}

/** The browser runs AudioWorklets (every current one; not an insecure page) */
export const mixTapAvailable = (): boolean => typeof window !== "undefined" && typeof window.AudioWorkletNode === "function";

/**
 * Starts taking `mix`'s sound: `onRun(firstFrame, left, right)` for each run, in the order rendered and without gaps
 * (the context's frame count stands still while it is suspended). Null where the browser has no AudioWorklet or the
 * module can't load.
 */
export async function startMixTap(
  ctx: BaseAudioContext,
  mix: AudioNode,
  onRun: (firstFrame: number, left: Float32Array, right: Float32Array) => void
): Promise<MixTap | null> {
  if (!mixTapAvailable() || !ctx.audioWorklet) return null;
  let ready = loaded.get(ctx);
  if (!ready) {
    const url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: "text/javascript" }));
    ready = ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
    loaded.set(ctx, ready);
  }
  try {
    await ready;
  } catch {
    loaded.delete(ctx);
    return null;
  }
  const node = new AudioWorkletNode(ctx, PROCESSOR, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [1],
    channelCount: 2,
    channelCountMode: "explicit",
    channelInterpretation: "speakers",
  });
  let live = true;
  node.port.onmessage = (e: MessageEvent<{ first: number; frames: number; left: Float32Array; right: Float32Array }>) => {
    if (!live) return;
    const { first, frames, left, right } = e.data;
    onRun(first, left.subarray(0, frames), right.subarray(0, frames));
  };
  mix.connect(node);
  // Silent: connected only so the context keeps pulling it
  node.connect(ctx.destination);
  return {
    sampleRate: ctx.sampleRate,
    stop: () => {
      if (!live) return;
      live = false;
      node.port.postMessage("stop");
      node.port.onmessage = null;
      try {
        mix.disconnect(node);
      } catch {
        // Gone with its context
      }
      try {
        node.disconnect();
      } catch {
        // Gone with its context
      }
    },
  };
}

/**
 * Cuts a clip's samples out of the tap's runs. The clip starts at frame `startFrame` of the context's clock and is
 * `needed` frames long; `take` gives each run and hands back the part of it inside the clip (a gap before a run, which
 * the tap never leaves, is filled with silence so the sound keeps its place against the picture).
 */
export class ClipSampleWindow {
  /** Frames of the clip given so far */
  given = 0;

  constructor(
    readonly startFrame: number,
    readonly needed: number
  ) {}

  get complete(): boolean {
    return this.given >= this.needed;
  }

  take(first: number, left: Float32Array, right: Float32Array, out: (left: Float32Array, right: Float32Array) => void): void {
    if (this.complete) return;
    const at = this.startFrame + this.given;
    const end = first + left.length;
    if (end <= at) return;
    if (first > at) {
      const gap = Math.min(first - at, this.needed - this.given);
      const silence = new Float32Array(gap);
      out(silence, silence);
      this.given += gap;
      if (this.complete) return;
    }
    const from = Math.max(0, this.startFrame + this.given - first);
    const count = Math.min(left.length - from, this.needed - this.given);
    if (count <= 0) return;
    out(left.subarray(from, from + count), right.subarray(from, from + count));
    this.given += count;
  }
}
