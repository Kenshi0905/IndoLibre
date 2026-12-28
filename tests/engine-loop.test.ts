// SPDX-License-Identifier: AGPL-3.0-or-later
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { restoreEngineLoop } from '../src/lib/world/engine-loop';

// Simulate decoded PCM, including the unequal trimming seen on the same two
// second Vorbis banks in Chromium at different hardware sample rates.
function createBuffer(numberOfChannels: number, length: number, sampleRate: number) {
  const channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  return { numberOfChannels, length, sampleRate, getChannelData: (n: number) => channels[n] } as AudioBuffer;
}
const context = { createBuffer } as BaseAudioContext;

test('restore declared engine period with continuous crank phase and unchanged interior PCM', () => {
  for (const [rpm, rate, trim] of [[840, 48000, 128], [1890, 44100, 118], [8010, 48000, -960]]) {
    const input = createBuffer(2, rate * 2 - trim, rate);
    const omega = 2 * Math.PI * rpm / (60 * rate);
    const sample = (i: number, channel: number) => 0.25 * Math.sin(omega * i + channel);
    for (let c = 0; c < 2; c++) {
      const pcm = input.getChannelData(c);
      for (let i = 0; i < pcm.length; i++) pcm[i] = sample(i, c);
    }
    const output = restoreEngineLoop(context, input, rpm, 2);
    assert.equal(output.length, rate * 2);
    for (let c = 0; c < 2; c++) {
      const pcm = output.getChannelData(c);
      assert.deepEqual(pcm.subarray(2000, -2000), input.getChannelData(c).subarray(2000, output.length - 2000));
      assert.ok(Math.abs(pcm[0] - pcm[pcm.length - 1]) <= 0.25 * omega + 1e-5);
      for (let i = -1800; i < 1800; i++) assert.ok(Math.abs(pcm.at(i)! - sample(i, c)) < 2e-5);
    }
  }
});

test('audio without an integral cycle count or with unknown duration is left untouched', () => {
  const input = createBuffer(1, 96000, 48000);
  for (const [rpm, seconds] of [[875, 2], [840, NaN], [840, 0], [840, 4], [0, 2]])
    assert.equal(restoreEngineLoop(context, input, rpm, seconds), input);
});
