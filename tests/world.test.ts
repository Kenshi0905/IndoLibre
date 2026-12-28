// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  project,
  unproject,
  tileIndex,
  tileId,
  FloatingOrigin,
  CUTTACK_ORIGIN,
} from '../src/lib/world/geo-projection';
import { TileStreamer, planTiles, type Manifest, type Loaded } from '../src/lib/world/tile-streamer';
import { NavigatorMap, type Graph } from '../src/lib/world/navigation';
import { WorldQuality } from '../src/lib/world/quality';
import { buildingSpans, facadeRanges } from '../src/lib/world/building-spans';
import { circuitRequest } from '../src/lib/circuits/ai-circuit-builder';

const origin = { x: 0, y: 0, z: 0 };
const m: Manifest = {
  version: 1,
  tileSizeM: 500,
  synthetic: true,
  spawn: { ...origin, heading: 0 },
  origin: CUTTACK_ORIGIN,
  tiles: {},
  attribution: '',
};
for (let z = -5; z <= 5; z++)
  for (let x = -5; x <= 5; x++) m.tiles[tileId(x, z)] = { x, z, lod0: '0', lod1: '1', collider: '2' };
test('projection is reversible across both cities, -Z points north', () => {
  for (const [lat, lon, alt] of [
    [20.4625, 85.883, 36],
    [20.23, 85.75, 50],
    [20.515, 85.945, 25],
  ]) {
    const point = project(lat, lon, alt);
    const p = unproject(point);
    assert.ok(Math.abs(p.lat - lat) < 1e-9 && Math.abs(p.lon - lon) < 1e-9 && Math.abs(p.alt - alt) < 0.0001);
    if (lat > 20.47) assert.ok(point.z < 0);
    if (lat < 20.25) assert.ok(point.z > 25000);
  }
  assert.equal(tileIndex(-0.001), -1);
  assert.equal(tileIndex(-500), -1);
  assert.equal(tileIndex(-500.001), -2);
});
test('render-origin changes on a radial threshold, absolute pose remains identical', () => {
  const origin = new FloatingOrigin(),
    p = { x: -1600, y: 25, z: 1200 };
  assert.equal(origin.update({ ...p, x: -1599 }), false);
  assert.equal(origin.update(p), true);
  assert.deepEqual(origin.offset, { x: -1500, y: 0, z: 1000 });
  assert.equal(origin.update(p), false);
  assert.deepEqual(p, { x: -1600, y: 25, z: 1200 });
});
test('exact 3×3 physical ring is invariant when quality reduces the 7×7 visual ring', () => {
  const center = { x: 250, y: 0, z: 250 };
  const full = planTiles(m, center),
    low = planTiles(m, center, 1, 1);
  assert.deepEqual(
    full.filter((j) => j.kind === 'collider'),
    low.filter((j) => j.kind === 'collider'),
  );
  assert.equal(full.filter((j) => j.kind === 'lod1').length, 40);
  assert.equal(full.filter((j) => j.kind === 'lod0').length, 9);
  assert.equal(low.filter((j) => j.kind === 'collider').length, 9);
  assert.equal(low.filter((j) => j.kind === 'lod0').length, 1);
  assert.equal(low.length, 18);
});
const flush = () => new Promise<void>((r) => setImmediate(r));
test('surveyed tiles choose three distance bands from the nearest footprint, including corners', () => {
  const city = { ...m, synthetic: false };
  const target = (x: number, z = 250) =>
    planTiles(city, { x, y: 0, z }).find(j => j.id === 'tile_0_0' && j.kind !== 'collider')?.kind;
  assert.equal(target(-150), 'lod0');
  assert.equal(target(-151), 'lod1');
  assert.equal(target(-500), 'lod1');
  assert.equal(target(-501), 'lod2');
  assert.equal(target(-1500), 'lod2');
  assert.equal(target(-1501), undefined);
  assert.equal(target(-110, -110), 'lod1');
  assert.equal(target(-100, -100), 'lod0');
  const jobs = planTiles(city, { x: -10, y: 0, z: 10 });
  assert.equal(jobs.filter(j => j.kind === 'collider').length, 9);
  const visual = jobs.filter(j => j.kind !== 'collider');
  assert.equal(new Set(visual.map(j => j.id)).size, visual.length);
});

test('hold a resident skyline until its closer textured replacement mounts', async () => {
  const log: string[] = [];
  let resolve!: () => void;
  const wait = new Promise<void>(done => { resolve = done; });
  const stream = new TileStreamer({ ...m, synthetic: false }, async ({kind,id}) => {
    if (id === 'tile_0_0' && kind === 'lod1') await wait;
    return {
      mount() { if (id === 'tile_0_0') log.push('+' + kind); },
      dispose() { if (id === 'tile_0_0') log.push('-' + kind); },
    };
  }, e => assert.fail(String(e)));
  stream.update({ x: -600, y: 0, z: 250 });
  await flush();
  stream.update({ x: -470, y: 0, z: 250 });
  await flush();
  assert.ok(stream.mounted().includes('tile_0_0/lod2'));
  resolve();
  await flush();
  assert.deepEqual(log.filter(x => !x.includes('collider')), ['+lod2', '+lod1', '-lod2']);
  stream.dispose();
});
test('at the quality floor a nearby corner keeps all four streets detailed across the seam', async () => {
  const expected = ['tile_-1_-1', 'tile_-1_0', 'tile_0_-1', 'tile_0_0'];
  for (const x of [-100, -0.001, 0, 0.001, 100]) {
    const jobs = planTiles(m, { ...origin, x }, 1, 1);
    assert.deepEqual(jobs.filter(j => j.kind === 'lod0').map(j => j.id).sort(), expected);
    assert.equal(jobs.filter(j => j.kind === 'collider').length, 9);
  }
  const stream = new TileStreamer(m, async () => ({ mount() {}, dispose() {} }), (e) => assert.fail(String(e)));
  stream.update({ x: 250, y: 0, z: 250 }, 1, 1);
  await flush();
  assert(stream.mounted().includes('tile_1_0/lod1'));
  stream.update({ x: 410, y: 0, z: 250 }, 1, 1);
  await flush();
  assert(stream.mounted().includes('tile_1_0/lod0'));
  assert(!stream.mounted().includes('tile_1_0/lod1'));
  stream.dispose();
});
test('spawn waits for inner visuals and collisions, distant scenery streams independently', async () => {
  const loading = new AbortController();
  let mount!: () => void;
  let finish!: () => void;
  const near = new Promise<void>(resolve => { mount = resolve; });
  const far = new Promise<void>(resolve => { finish = resolve; });
  const stream = new TileStreamer(m, async (job) => {
    if (job.kind === 'lod1') await far;
    if (job.kind === 'lod0' && job.id === 'tile_0_0') await near;
    return { mount() {}, dispose() {} };
  }, (err) => assert.fail(String(err)), 6);
  stream.update(origin);
  let ready = false;
  const waiting = stream.waitForSpawn(loading.signal).then(() => { ready = true; });
  await flush();
  assert(!ready);
  assert.equal(stream.mounted().length, 17);
  mount();
  await waiting;
  await flush();
  assert.equal(stream.mounted().length, 18);
  assert.deepEqual(stream.progress(), { wanted: 58, pending: 40, active: 3, retry: 0 });
  finish();
  await flush();
  assert.equal(stream.mounted().length, 58);
  assert.equal(stream.progress().pending, 0);
  stream.dispose();
});
test('spawn rejects an absent center tile or a cancelled stream without a stuck loading screen', async () => {
  const controller = new AbortController();
  const stream = new TileStreamer(m, async () => ({ mount() {}, dispose() {} }), (err) => assert.fail(String(err)));
  stream.update({ x: 3020, y: 0, z: 0 });
  await assert.rejects(stream.waitForSpawn(controller.signal), /No tiles/);
  stream.update(origin);
  const launch = stream.waitForSpawn(controller.signal);
  stream.dispose();
  await assert.rejects(launch, { name: 'AbortError' });
  await flush();
  assert.deepEqual(stream.mounted(), []);
});
test('WebGL Ultra sheds effects before running out of draw distance', () => {
  const quality = new WorldQuality({ touch: false, weakGpu: false, quality: 'ultra',
    effects: ['reflections', 'msaa', 'shadows'] });
  assert.equal(quality.plan.quality, 'high');
  assert(quality.plan.msaa && quality.plan.reflections && quality.plan.bloom && quality.plan.ultra);
  for (let t = 0; t < 2000; t += 16) quality.frame(t, false);
  for (let t = 2000; t < 100000; t += 40) quality.frame(t, true, 36);
  assert(!quality.plan.msaa && !quality.plan.reflections && !quality.plan.bloom && !quality.plan.ultra);
  assert.equal(quality.plan.shadows, 'off');
  assert.equal(quality.plan.tileRadius, 1);
  for (let t = 100000; t < 600000; t += 16) quality.frame(t, true, 2);
  assert(quality.plan.ultra);
  assert.equal(quality.plan.tileRadius, 3);
});
test('the visual probe decodes signed building id deltas, gaps and indexed spans', () => {
  const encode = (...bytes: number[]) => Buffer.from(bytes).toString('base64');
  assert.deepEqual([...buildingSpans(encode(200, 1, 2, 5, 3, 1, 4), 12)], [
    { id: 100, start: 6, end: 21 }, { id: 98, start: 24, end: 36 },
  ]);
  assert.throws(() => [...buildingSpans(encode(2, 1, 128), 10)], /varint/);
  assert.throws(() => [...buildingSpans(encode(2, 1, 10), 10)], /range/);
  const legacy = { buildingRanges: [{ id: 'osm:42', firstTriangle: 4, triangleCount: 2 }] };
  assert.deepEqual([...facadeRanges(legacy, 6)], [{ id: 'osm:42', start: 12, end: 18 }]);
});
test('late assets cannot mount after a teleport, and every mounted asset is released', async () => {
  const calls: string[] = [];
  let release!: (asset: Loaded) => void;
  const s = new TileStreamer(
    m,
    async (j) => {
      if (j.id === 'tile_0_0')
        return new Promise<Loaded>((r) => {
          release = r;
        });
      return {
        mount() {
          calls.push('+' + j.id);
        },
        dispose() {
          calls.push('-' + j.id);
        },
      };
    },
    (e) => assert.fail(String(e)),
    1,
  );
  s.update(origin, 1);
  s.update({ x: 2100, z: 0, y: 0 }, 1);
  release({
    mount() {
      assert.fail('stale decode mounted');
    },
    dispose() {
      calls.push('discard');
    },
  });
  await flush();
  assert.equal(calls[0], 'discard');
  assert.equal(calls.length, 19);
  s.dispose();
  assert.equal(calls.length, 37);
});
test('distant mesh stays in scene until the detailed replacement arrives', async () => {
  const log: string[] = [];
  const s = new TileStreamer(
    m,
    async (j) => ({
      mount() {
        if (j.id === 'tile_2_0') log.push('+' + j.kind);
      },
      dispose() {
        if (j.id === 'tile_2_0') log.push('-' + j.kind);
      },
    }),
    (e) => assert.fail(String(e)),
  );
  s.update(origin);
  await flush();
  s.update({ ...origin, x: 500 });
  assert.deepEqual(log, ['+lod1']);
  await flush();
  assert.deepEqual(log, ['+lod1', '+collider', '+lod0', '-lod1']);
  s.dispose();
});
test('route selection respects one-way streets and rejects invalid circuit requests', () => {
  const ctx = new Proxy({}, { get: () => () => {} });
  const canvas = { getContext: () => ctx };
  const graph: Graph = {
    nodes: { a: origin, b: { ...origin, x: 100 } },
    edges: [{ a: 'a', b: 'b', oneway: true, name: 'Test', width: 10 }],
  };
  Object.assign(globalThis, { document: { createElement: () => canvas } });
  try {
    const map = new NavigatorMap(canvas as unknown as HTMLCanvasElement, graph);
    assert.equal(map.setTarget(0.99, 0.5, origin), true);
    assert.equal(map.setTarget(0.01, 0.5, graph.nodes.b), false);
    assert.throws(() => circuitRequest({ id: '../unsafe', prompt: 'fast' }));
    assert.throws(() => circuitRequest({ id: 'test', sprint: true, prompt: 'fast' }));
    assert.equal(circuitRequest({ id: 'test', prompt: '4 km' }).minWidthM, 8.5);
  } finally {
    Reflect.deleteProperty(globalThis, 'document');
  }
});
