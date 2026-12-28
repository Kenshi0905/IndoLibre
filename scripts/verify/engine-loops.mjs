// SPDX-License-Identifier: AGPL-3.0-or-later
// Browser decoder padding differs from standalone FFmpeg. Probe the game's
// own loop splice against the unmodified Vorbis decode at two device rates.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const executablePath = process.env.CHROME_PATH || [
  chromium.executablePath(), 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium', '/usr/bin/google-chrome',
].find(existsSync);
const clips = [];
for (const car of ['liana', 'lc-gt3']) {
  const folder = resolve(process.argv[2] ?? 'public/cars', car, 'audio');
  const bank = JSON.parse(readFileSync(resolve(folder, 'manifest.json'), 'utf8'));
  for (const { file, rpm } of bank.engine.ext) {
    const data = readFileSync(resolve(folder, file)).toString('base64');
    clips.push({ car, file, rpm, seconds: bank.loopSeconds, data });
  }
}
const { outputFiles } = await build({ entryPoints: ['src/lib/world/engine-loop.ts'], write: false,
  bundle: true, format: 'iife', globalName: 'engineLoop' });
const browser = await chromium.launch({ headless: true, executablePath });
try {
  const page = await browser.newPage();
  await page.addScriptTag({ content: outputFiles[0].text });
  const measurements = await page.evaluate(async sources => {
    function measure(buffer) {
      const pcm = buffer.getChannelData(0);
      let peak = 0, squares = 0, maxStep = 0;
      for (let i = 0; i < pcm.length; i++) {
        peak = Math.max(peak, Math.abs(pcm[i]));
        squares += pcm[i] ** 2;
        if (i) maxStep = Math.max(maxStep, Math.abs(pcm[i] - pcm[i - 1]));
      }
      const seam = Math.abs(pcm[0] - pcm.at(-1));
      return { samples: pcm.length, peak, rms: Math.sqrt(squares / pcm.length), maxStep, seam,
        seamOverMaxStep: seam / maxStep };
    }
    const results = [];
    for (const rate of [48000, 44100]) {
      const ctx = new OfflineAudioContext(1, rate * 2, rate);
      for (const { car, file, rpm, seconds, data } of sources) {
        const pcm = await ctx.decodeAudioData(Uint8Array.from(atob(data), v => v.charCodeAt(0)).buffer);
        const before = measure(pcm);
        const after = measure(engineLoop.restoreEngineLoop(ctx, pcm, rpm, seconds));
        const passed = after.samples === rate * seconds && after.peak < 1 &&
          after.seamOverMaxStep <= 1 && Math.abs(after.rms / before.rms - 1) < 0.01;
        results.push({ car, file, rpm, rate, before, after, passed });
      }
    }
    return results;
  }, clips);
  const passed = measurements.length > 0 && measurements.every(r => r.passed);
  console.log(JSON.stringify({ passed, browser: browser.version(), measurements }, null, 2));
  if (!passed) process.exitCode = 1;
} finally {
  await browser.close();
}
