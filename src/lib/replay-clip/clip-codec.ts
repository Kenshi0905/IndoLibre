/**
 * What a replay clip is encoded as (WebCodecs): H.264 with AAC sound in MP4 where the browser encodes both (the format
 * every phone, chat app and editor plays), else VP9 or AV1 with Opus sound in WebM, else the picture alone in the
 * first of those it encodes. Each is asked of `VideoEncoder.isConfigSupported` / `AudioEncoder.isConfigSupported` for
 * the clip's size, rate and the sound's sample rate, so a browser with WebCodecs but no video encoder for these (or
 * none at that size) shows no export button. Small and free of the muxers: the replay bar asks it before anything
 * else is loaded (clip-export.ts is).
 */

export type ClipContainer = "mp4" | "webm";
export type ClipMuxCodec = "avc" | "vp9" | "av1";
export type ClipAudioMux = "aac" | "opus";

/** The clip's sound track */
export interface ClipAudio {
  /** The WebCodecs codec string ("mp4a.40.2", "opus") */
  codec: string;
  mux: ClipAudioMux;
  sampleRate: number;
  channels: 2;
  bitrate: number;
}

export interface ClipFormat {
  /** The WebCodecs codec string the encoder was configured with */
  codec: string;
  mux: ClipMuxCodec;
  container: ClipContainer;
  width: number;
  height: number;
  fps: number;
  bitrate: number;
  /** The file's MIME type and extension */
  mime: string;
  ext: string;
  /** The sound track, or null for the picture alone (no sound running, or no sound encoder for the container) */
  audio: ClipAudio | null;
}

/** The sound's bits a second: 160 kbit/s stereo, about 1.2 MB a minute */
export const CLIP_AUDIO_BITRATE = 160_000;

/** The clip's height: 1080 on a desktop, 720 on a phone or tablet (and never more than the canvas draws) */
export const CLIP_HEIGHT = { desktop: 1080, touch: 720 } as const;
/** Frames a second: 60 on a desktop, 30 on a phone or tablet (half the frames to draw and encode) */
export const CLIP_FPS = { desktop: 60, touch: 30 } as const;

/**
 * The clip's size: 16:9 at `targetHeight`, or at the canvas's own height when that is lower (an upscale adds nothing),
 * even on both sides (the encoders' chroma needs it) and at least 360 high
 */
export function clipSize(canvasHeight: number, targetHeight: number): { width: number; height: number } {
  const height = Math.max(360, Math.min(targetHeight, Math.floor(canvasHeight / 2) * 2));
  const width = Math.round((height * 16) / 9 / 2) * 2;
  return { width, height };
}

/**
 * Bits a second: 0.08 bits a pixel a frame, 10 Mbit/s at 1080p60 (about what a video site asks for it) and 2.2 at
 * 720p30, so a 20 s clip is about 25 MB on a desktop and 6 MB on a phone; at most 16 Mbit/s
 */
export const clipBitrate = (width: number, height: number, fps: number): number => Math.min(16_000_000, Math.round(width * height * fps * 0.08));

/** H.264 levels as [level_idc, max macroblocks a frame, max macroblocks a second] */
const AVC_LEVELS: readonly [number, number, number][] = [
  [0x1f, 3600, 108_000],
  [0x20, 5120, 216_000],
  [0x28, 8192, 245_760],
  [0x2a, 8704, 522_240],
  [0x32, 22_080, 589_824],
  [0x33, 36_864, 983_040],
  [0x34, 36_864, 2_073_600],
];

/** The lowest H.264 level that holds `width` x `height` at `fps`, as two hex digits ("2A" for 1080p60) */
export function avcLevel(width: number, height: number, fps: number): string {
  const frameMbs = Math.ceil(width / 16) * Math.ceil(height / 16);
  const level = AVC_LEVELS.find(([, fs, mbps]) => frameMbs <= fs && frameMbs * fps <= mbps)?.[0] ?? 0x34;
  return level.toString(16).toUpperCase().padStart(2, "0");
}

/** The codec strings to try, best first: H.264 High, Main, Constrained Baseline at the level needed; VP9; AV1 */
export function clipCodecCandidates(width: number, height: number, fps: number): { codec: string; mux: ClipMuxCodec }[] {
  const lvl = avcLevel(width, height, fps);
  return [
    { codec: `avc1.6400${lvl}`, mux: "avc" },
    { codec: `avc1.4D40${lvl}`, mux: "avc" },
    { codec: `avc1.42E0${lvl}`, mux: "avc" },
    { codec: "vp09.00.41.08", mux: "vp9" },
    { codec: "vp09.00.40.08", mux: "vp9" },
    { codec: "av01.0.09M.08", mux: "av1" },
    { codec: "av01.0.08M.08", mux: "av1" },
  ];
}

/** The encoder's settings for a candidate */
export function clipEncoderConfig(f: Pick<ClipFormat, "codec" | "mux" | "width" | "height" | "fps" | "bitrate">): VideoEncoderConfig {
  return {
    codec: f.codec,
    width: f.width,
    height: f.height,
    framerate: f.fps,
    bitrate: f.bitrate,
    latencyMode: "quality",
    ...(f.mux === "avc" ? { avc: { format: "avc" as const } } : {}),
  };
}

/** The sound encoder's settings: AAC (raw, with its description for the MP4) or Opus */
export function clipAudioEncoderConfig(a: Pick<ClipAudio, "codec" | "mux" | "sampleRate" | "channels" | "bitrate">): AudioEncoderConfig {
  return {
    codec: a.codec,
    sampleRate: a.sampleRate,
    numberOfChannels: a.channels,
    bitrate: a.bitrate,
    ...(a.mux === "aac" ? { aac: { format: "aac" as const } } : {}),
  };
}

/** The sound each container takes: AAC in MP4 (Opus in MP4 is refused by phones' players), Opus in WebM */
export const clipAudioCandidate = (container: ClipContainer, sampleRate: number): ClipAudio =>
  container === "mp4"
    ? { codec: "mp4a.40.2", mux: "aac", sampleRate, channels: 2, bitrate: CLIP_AUDIO_BITRATE }
    : { codec: "opus", mux: "opus", sampleRate, channels: 2, bitrate: CLIP_AUDIO_BITRATE };

/** The browser encodes sound (WebCodecs' AudioEncoder and AudioData) */
export const clipAudioAvailable = (): boolean => typeof window !== "undefined" && typeof window.AudioEncoder === "function" && typeof window.AudioData === "function";

/** The browser has what a clip needs: WebCodecs' encoder and frames, and a 2D canvas off the page to scale into */
export function clipExportAvailable(): boolean {
  return typeof window !== "undefined" && typeof window.VideoEncoder === "function" && typeof window.VideoFrame === "function" && typeof window.OffscreenCanvas === "function";
}

/** The container's sound at `sampleRate` if the browser encodes it, else null */
async function supportedAudio(container: ClipContainer, sampleRate: number): Promise<ClipAudio | null> {
  if (!clipAudioAvailable()) return null;
  const audio = clipAudioCandidate(container, sampleRate);
  try {
    const { supported } = await AudioEncoder.isConfigSupported(clipAudioEncoderConfig(audio));
    return supported ? audio : null;
  } catch {
    return null;
  }
}

/**
 * The format for a clip at this size and rate, or null (no export then). With `sampleRate` (the drive's sound runs),
 * the first video codec whose container's sound the browser also encodes: H.264 + AAC in MP4, else VP9 / AV1 + Opus
 * in WebM. Without sound (or no sound encoder anywhere), the first video codec alone.
 */
export async function chooseClipFormat(width: number, height: number, fps: number, sampleRate: number | null = null): Promise<ClipFormat | null> {
  if (!clipExportAvailable()) return null;
  const bitrate = clipBitrate(width, height, fps);
  const videos: Omit<ClipFormat, "audio">[] = [];
  for (const { codec, mux } of clipCodecCandidates(width, height, fps)) {
    try {
      const { supported } = await VideoEncoder.isConfigSupported(clipEncoderConfig({ codec, mux, width, height, fps, bitrate }));
      if (!supported) continue;
      const container: ClipContainer = mux === "avc" ? "mp4" : "webm";
      videos.push({ codec, mux, container, width, height, fps, bitrate, mime: container === "mp4" ? "video/mp4" : "video/webm", ext: container });
    } catch {
      // A codec string this browser can't parse: the next one
    }
  }
  if (!videos.length) return null;
  if (sampleRate !== null && sampleRate > 0) {
    const asked = new Map<ClipContainer, ClipAudio | null>();
    for (const v of videos) {
      if (!asked.has(v.container)) asked.set(v.container, await supportedAudio(v.container, sampleRate));
      const audio = asked.get(v.container) ?? null;
      if (audio) return { ...v, audio };
    }
  }
  return { ...videos[0], audio: null };
}

/** A clip's file size, about (bytes): its picture's and sound's bit rates over its length */
export const clipBytes = (format: Pick<ClipFormat, "bitrate" | "audio">, seconds: number): number => ((format.bitrate + (format.audio?.bitrate ?? 0)) * seconds) / 8;

/** Clip lengths offered (s), each ending at the playhead, besides the whole replay up to it */
export const CLIP_LENGTHS_S = [15, 30, 60, 120, 300, 600] as const;
/** The longest clip: the whole replay buffer (20 min) */
export const CLIP_MAX_S = 1200;
/** A clip built in memory (no private file storage) is kept under this (bytes): a desktop's, a phone's */
export const CLIP_MEMORY_BYTES = { desktop: 256 * 1024 * 1024, touch: 96 * 1024 * 1024 } as const;
/** Of the private storage's free room, a clip may take this share */
export const CLIP_DISK_SHARE = 0.8;

/**
 * The longest clip here (s): the free room of the page's private storage (`diskRoom` bytes) when the file is written
 * there, else the memory budget, at the format's bit rates; never over `CLIP_MAX_S`
 */
export function clipMaxSeconds(format: Pick<ClipFormat, "bitrate" | "audio">, diskRoom: number | null, touch: boolean): number {
  const budget = diskRoom !== null ? diskRoom * CLIP_DISK_SHARE : touch ? CLIP_MEMORY_BYTES.touch : CLIP_MEMORY_BYTES.desktop;
  return Math.max(1, Math.min(CLIP_MAX_S, Math.floor(budget / clipBytes(format, 1))));
}

/** A length the dialog offers: `s` seconds; `whole` for the whole replay up to the playhead */
export interface ClipLengthOption {
  s: number;
  whole: boolean;
}

/**
 * The lengths offered with `availableS` of replay before the playhead and clips up to `maxS`: each preset that fits,
 * then the whole replay when it fits and isn't one of them (within half a second); with too little replay for any
 * preset, the replay there is (at least 1 s)
 */
export function clipLengthOptions(availableS: number, maxS: number): ClipLengthOption[] {
  const limit = Math.min(availableS + 0.5, maxS);
  const options: ClipLengthOption[] = CLIP_LENGTHS_S.filter((s) => s <= limit).map((s) => ({ s, whole: false }));
  const wholeS = Math.floor(availableS);
  if (wholeS >= 1 && wholeS <= maxS && !options.some((o) => Math.abs(o.s - availableS) <= 0.5)) options.push({ s: wholeS, whole: true });
  if (!options.length) options.push({ s: Math.max(1, Math.min(wholeS, Math.floor(maxS))), whole: wholeS <= maxS });
  return options;
}
