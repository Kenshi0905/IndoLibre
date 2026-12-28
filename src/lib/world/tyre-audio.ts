// SPDX-License-Identifier: AGPL-3.0-or-later
// Broad rolling noise follows road speed independently of RPM or selected gear.
// Keep generation off the worker and use Web Audio ramps between control reports.
export function rollingMix(speedKmh: number) {
  const s = Number.isFinite(speedKmh) ? Math.max(0, Math.min(1, speedKmh / 145)) : 0;
  return { gain: .19 * Math.pow(s, .83), cutoff: 340 + 1220 * s, rate: .62 + s * .8 };
}

export function tyreAudio(context: AudioContext, master: GainNode) {
  if (!context.createBiquadFilter || !context.createBuffer) return;
  const buffer = context.createBuffer(1, context.sampleRate * 3, context.sampleRate);
  const pcm = buffer.getChannelData(0);
  let state = 0x7e12ea19;
  for (let i = 0; i < pcm.length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    pcm[i] = state / 2147483648 - 1;
  }
  const noise = context.createBufferSource();
  noise.buffer = buffer;
  noise.loop = true;
  const filter = context.createBiquadFilter(), gain = context.createGain();
  filter.type = 'lowpass';
  filter.Q.value = -.6;
  gain.gain.value = 0;
  noise.connect(filter).connect(gain).connect(master);
  noise.start();
  return {
    update(speedKmh: number) {
      const mix = rollingMix(speedKmh), t = context.currentTime;
      gain.gain.setTargetAtTime(mix.gain, t, .085);
      filter.frequency.setTargetAtTime(mix.cutoff, t, .09);
      noise.playbackRate.setTargetAtTime(mix.rate, t, .12);
    },
    dispose() {
      noise.stop();
      noise.disconnect();
      filter.disconnect();
      gain.disconnect();
    },
  };
}
