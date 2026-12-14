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
  const full = planTiles(m, origin),
    low = planTiles(m, origin, 1, 1);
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
