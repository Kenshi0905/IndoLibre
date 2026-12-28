// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The procedural banks contain an integer number of crank revolutions.
 * Vorbis priming and end trimming can remove different numbers of samples
 * from a pair of on/off clips. Recover the declared period and phase-match
 * the seam using neighbouring revolutions of the same decoded take.
 */
export function restoreEngineLoop(ctx: BaseAudioContext, clip: AudioBuffer, rpm: number, seconds: number) {
  const rate = clip.sampleRate, count = Math.round(seconds * rate);
  const turns = seconds * rpm / 60;
  if (!(count > 0 && turns >= 4) || Math.abs(turns - Math.round(turns)) > 1e-6 ||
      Math.abs(count - clip.length) > rate * 0.025) return clip;
  const radius = Math.round(rate * 0.008) + Math.abs(count - clip.length);
  const cycle = count / Math.round(turns);
  const shift = cycle * Math.ceil(2 * radius / cycle);
  if (shift + radius + 1 >= Math.min(count, clip.length)) return clip;
  const output = ctx.createBuffer(clip.numberOfChannels, count, rate);
  for (let channel = 0; channel < clip.numberOfChannels; channel++) {
    const src = clip.getChannelData(channel), dst = output.getChannelData(channel);
    dst.set(src.subarray(0, count));
    const sample = (i: number) => {
      const j = Math.floor(i);
      return src[j] + (src[j + 1] - src[j]) * (i - j);
    };
    for (let i = -radius; i < radius; i++) {
      const j = i < 0 ? count + i : i;
      const mix = 0.5 + 0.5 * Math.sin(Math.PI * i / (2 * radius));
      const fill = sample(count + i - shift) * (1 - mix) + sample(i + shift) * mix;
      // Keep decoder ringing and the missing end samples out of the splice.
      const edge = Math.min(1, (radius - Math.abs(i)) / (rate * 0.006));
      const weight = 0.5 - 0.5 * Math.cos(Math.PI * edge);
      dst[j] += (fill - dst[j]) * weight;
    }
  }
  return output;
}
