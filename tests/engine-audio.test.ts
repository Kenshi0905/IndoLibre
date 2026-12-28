// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import test from "node:test";
import { EngineAudio } from "../src/lib/world/engine-audio";
import { rollingMix } from "../src/lib/world/tyre-audio";

test("rolling sound is silent at rest and bounded at speed", () => {
  for (const speed of [NaN, -1, 0]) assert.equal(rollingMix(speed).gain, 0);
  assert(rollingMix(40).gain < rollingMix(90).gain);
  assert(rollingMix(40).cutoff < rollingMix(90).cutoff);
  assert.deepEqual(rollingMix(145), rollingMix(300));
});

test("bank paths, RPM and throttle crossfades, mute and cleanup", async () => {
  const original = globalThis.fetch;
  const saved = ["window", "AudioContext"].map(key => Object.getOwnPropertyDescriptor(globalThis,key));
  const paths: string[] = [];
  const gains: { value: number }[] = [];
  let stopped = 0, closed = 0;
  const param = () => ({ value: 0, setTargetAtTime(v: number) { this.value = v; } });
  class Context {
    currentTime = 0;
    state = "running";
    createGain() {
      const gain = param();
      gains.push(gain);
      return { gain, connect() {}, disconnect() {} };
    }
    createBufferSource() {
      return { playbackRate: param(), start() {}, stop() { stopped++; }, connect() {}, disconnect() {} };
    }
    decodeAudioData() { return {}; }
    async close() { closed++; }
  }
  const clips = ["on","off"].flatMap(layer => [1000,2000].map(rpm => ({ layer, rpm, file:layer+rpm+".ogg" })));
  const audio = new EngineAudio();
  try {
    Object.assign(globalThis, { window: new EventTarget(), AudioContext: Context });
    globalThis.fetch = async req => {
      paths.push(String(req));
      return new Response(JSON.stringify({ engine: { ext: clips } }));
    };
    await audio.start("/subpath/", "liana");
    assert.equal(paths[0], "/subpath/cars/liana/audio/manifest.json");
    assert.equal(paths.length, 5);
    audio.update(1500, .5);
    for (const gain of gains.slice(1)) assert(Math.abs(gain.value-.5) < 1e-8);
    audio.update(2400, 1);
    assert.deepEqual(gains.slice(1).map(g => g.value), [0,1,0,0]);
    audio.mute(true);
    assert.equal(gains[0].value, 0);
    audio.dispose();
    assert.equal(stopped,4);
    assert.equal(closed,1);
    globalThis.fetch = async () => new Response("", {status:404});
    await audio.start("", "lc-gt3");
    assert.equal(closed,2);
  } finally {
    audio.dispose();
    globalThis.fetch = original;
    ["window", "AudioContext"].forEach((key,i) => {
      const old = saved[i];
      if (old) Object.defineProperty(globalThis,key,old);
      else Reflect.deleteProperty(globalThis,key);
    });
  }
});
