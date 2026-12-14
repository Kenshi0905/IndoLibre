/**
 * What the drive (drive-session.ts recordClip) hands a replay clip's encoder (clip-export.ts). With `sound`, the drive
 * first plays the stretch at its own pace, `CLIP_SOUND_PREROLL_S` early so the engines have settled by its start, the
 * replay timed by the sound's clock, and hands over the mix's samples from `startS` to `endS` (clip-tap.ts). Then (and
 * without sound, at once) it plays the replay from `startS` to `endS` at a fixed step of 1 / `fps` s a drawn frame,
 * whatever the screen's rate or the time each frame takes, and each drawn frame is given to `frame` while the canvas
 * still holds it (the same task). While `busy` says the encoder is behind, no frame is drawn and the replay waits. The
 * camera and the car followed stay as they were at the start for both passes.
 */
export interface ClipSink {
  startS: number;
  endS: number;
  fps: number;
  /** Frame `index` of the clip (0 at `startS`), on `canvas` until the task ends */
  frame(canvas: HTMLCanvasElement, index: number): void;
  /** The encoder is behind: the clip waits a frame */
  busy(): boolean;
  /** Every frame has been given */
  done(): void;
  /** Stopped before the end: the replay closed or the game went to the menus */
  aborted(): void;
  /** The clip's sound, taken before its picture */
  sound?: ClipSound;
}

/**
 * The clip's sound as the drive takes it. `begin` comes again if the sound starts over (the game paused or the page was
 * hidden under it: the mix went on without the replay): what was given before is dropped.
 */
export interface ClipSound {
  /** The sound starts (or starts over) at this rate */
  begin(sampleRate: number): void;
  /** The clip's next samples, stereo, in order from `startS` */
  pcm(left: Float32Array, right: Float32Array): void;
  /** Every sample has been given; the picture comes next */
  done(): void;
}

/** Seconds the sound pass plays before the clip (when the replay has them): the engines settle onto the replay */
export const CLIP_SOUND_PREROLL_S = 1;

/** Frames in a clip of `startS`..`endS` at `fps` */
export const clipFrameCount = (startS: number, endS: number, fps: number): number => Math.max(1, Math.round((endS - startS) * fps));

/** Samples in a clip's sound of `startS`..`endS` at `sampleRate` */
export const clipSampleCount = (startS: number, endS: number, sampleRate: number): number => Math.max(1, Math.round((endS - startS) * sampleRate));
