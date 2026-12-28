// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { assess, limits, pins } from '../scripts/verify/city-browser.mjs';

// Synthetic inputs to the pure validator only. The release checker consumes
// real recordings and rechecks every frame against the active export.
function recording() {
  const frames = Array.from({ length: 301 }, (_, i) => {
    const at = i * 1000 / 60;
    return {
      at, ms: at, dt: at - Math.max(i - 1, 0) * 1000 / 60,
      heap: 1024, draws: 149, calls: 149, subdraws: 0, tri: 2400, triangles: 2400,
      tick: Math.floor(i * 500 / 60), x: i / 10, y: 0, z: 0, speed: 21.6,
      originError: 0, quality: 'medium', pixelRatio: 1, cpuMs: 4, geometries: 20,
      textures: 10, active: 0, loaded: 18, pending: 0, wanted: 18, missing: false,
    };
  });
  const pose = (tick: number) => ({
    tick, x: tick * .012, z: 0, timing: { elapsedMs: tick * 2, ticks: tick, droppedMs: 0, waitingMs: 0 },
    lostContactTicks: 0, nonRoadTicks: 0,
  });
  return {
    frames, first: pose(0), start: pose(0), end: pose(2500), preRollFrames: 120,
    initialQuality: { quality: 'medium' }, width: 1280, height: 720,
    geometry: { roads: 2, buildings: 7, bridgeParts: 0, trees: 0 },
    loads: [{ status: 'mounted' }], tiles: ['tile_0_0'],
    before: { checked: 5, black: [] as string[], missing: [] as string[] },
    after: { checked: 5, black: [] as string[], missing: [] as string[] },
    route: { id: 'buxi', spawn: pose(0), car: 'lc-gt3' }, car: 'lc-gt3', errors: [] as string[],
  };
}
function errors(raw: ReturnType<typeof recording>) {
  const result = { errors: [] as string[] };
  assess(result,raw);
  return result.errors;
}

test('all route and frame budgets are enforced independently', () => {
  assert(new Set(pins.map(row => row[0])).size >= 10);
  assert.equal(limits.maxDrawsExclusive,150);
  assert.deepEqual(errors(recording()),[]);
  const bad = recording();
  bad.frames[140].draws = bad.frames[140].calls = 150;
  bad.frames[220].triangles = bad.frames[220].tri = limits.maxTriangles + 1;
  bad.frames[99].heap = limits.maxHeapBytes + 1;
  bad.frames[4].missing = true;
  bad.end.timing.droppedMs = 2;
  bad.end.timing.elapsedMs += 70;
  const problems = errors(bad).join(' ');
  for (const reason of ['Draw budget','Triangle budget','heap','failed tiles','Lost physics','Worker clocks'])
    assert.ok(problems.includes(reason),reason);
});

test('incomplete or contradictory diagnostics fail even at high FPS', () => {
  const bad = recording();
  bad.frames[12].dt = 0;
  bad.frames[25].draws = 60;
  bad.frames[40].at = NaN;
  bad.frames[50].tick = 0;
  bad.errors.push('WebGL context lost');
  bad.before.checked = 0;
  bad.after.missing.push('Facade');
  bad.geometry.buildings = 0;
  const problems = errors(bad).join(' ');
  for (const reason of ['Frame and worker','Three counters','Missing frame','Non-monotonic',
    'WebGL diagnostics','Material diagnostics','missing textures','bazaar buildings'])
    assert.ok(problems.includes(reason),reason);
});
