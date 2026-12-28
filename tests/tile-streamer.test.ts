// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import { CUTTACK_ORIGIN } from '../src/lib/world/geo-projection';
import { extractCollider, glb, loadTile } from '../src/lib/world/scene-assets';
import { TileStreamer, type Manifest } from '../src/lib/world/tile-streamer';

const point = { x: 250, y: 0, z: 250 };
const tile = { x: 0, z: 0, collider: 'collider.glb', lod0: 'near.glb', lod1: 'far.glb' };
const manifest: Manifest = {
  version: 1, synthetic: true, origin: CUTTACK_ORIGIN, tileSizeM: 500, attribution: '',
  tiles: { tile_0_0: tile }, spawn: { ...point, heading: 0 },
};
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const positions = new Float32Array([0, 0, 2, 3, 0, 0, 0, 0, 0]);

// One triangle in memory exercises the actual network body, glTF parser,
// scene mount and worker transfer without requiring a World installation.
function glbFixture() {
  const json = JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, extras: { collider: 'road' } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: positions.byteLength }],
    bufferViews: [{ buffer: 0, byteLength: positions.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [3, 0, 2] }],
  });
  const jsonSize = Math.ceil(json.length / 4) * 4;
  const bytes = new ArrayBuffer(28 + jsonSize + positions.byteLength);
  new Uint32Array(bytes, 0, 5).set([0x46546c67, 2, bytes.byteLength, jsonSize, 0x4e4f534a]);
  new Uint8Array(bytes, 20, jsonSize).set(new TextEncoder().encode(json.padEnd(jsonSize)));
  new Uint32Array(bytes, 20 + jsonSize, 2).set([positions.byteLength, 0x004e4942]);
  new Float32Array(bytes, 28 + jsonSize).set(positions);
  return bytes;
}

test('GLB telemetry separates queue, fetch, decode and mount and counts transferred arrays before detachment', async t => {
  const fixture = glbFixture();
  t.mock.method(globalThis, 'fetch', async () => new Response(fixture));
  const messages: string[] = [];
  const worker = {
    postMessage(message: { type: string }, transfer: Transferable[] = []) {
      messages.push(structuredClone(message, { transfer }).type);
    },
  } as unknown as Worker;
  const world = new T.Group();
  const stream = new TileStreamer(manifest, loadTile(worker, world, new Map()), e => assert.fail(String(e)), 1, true);
  stream.update(point);
  await stream.waitForSpawn(new AbortController().signal);
  const timings = stream.takeTimings();
  assert.deepEqual(timings.map(s => s.key), ['tile_0_0/collider', 'tile_0_0/lod0']);
  for (const s of timings) {
    assert.equal(s.status, 'mounted');
    assert.equal(s.bytes, fixture.byteLength);
    assert.equal(s.geometryBytes, positions.byteLength);
    assert.ok(s.fetchMs! >= 0 && s.decodeMs! >= 0 && s.mountMs >= 0);
    assert.ok(s.loadMs + 1e-6 >= s.fetchMs! + s.decodeMs!);
  }
  assert.ok(timings[1].queueMs >= timings[0].loadMs);
  assert.deepEqual(stream.takeTimings(), []);
  assert.equal(world.children.length, 1);
  stream.dispose();
  assert.equal(world.children.length, 0);
  assert.deepEqual(messages, ['tile', 'unload']);
});

test('aborted response body never starts a stale GLB parse', async t => {
  const control = new AbortController();
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    async arrayBuffer() {
      control.abort();
      return new ArrayBuffer(0);
    },
  }));
  await assert.rejects(glb('unused', control.signal), { name: 'AbortError' });
});

test('failure backs off without rebuilding the plan on each frame and retries at expiry', async t => {
  let now = 100, attempts = 0, lookups = 0;
  t.mock.method(Date, 'now', () => now);
  const tiles = new Proxy(manifest.tiles, {
    get(target, property) {
      lookups++;
      return Reflect.get(target, property);
    },
  });
  const errors: unknown[] = [];
  const stream = new TileStreamer({ ...manifest, tiles }, async (job, _, metrics) => {
    assert.equal(metrics, undefined);
    if (job.kind === 'lod0' && ++attempts === 1) throw Error('network');
    return { mount() {}, dispose() {} };
  }, e => errors.push(e));
  stream.update(point);
  await flush();
  assert.equal(errors.length, 1);
  assert.equal(stream.progress().retry, 1);
  const before = lookups;
  for (now = 101; now < 3100; ++now) stream.update(point);
  assert.equal(lookups, before);
  stream.update(point);
  await flush();
  assert.equal(attempts, 2);
  assert.equal(stream.progress().pending, 0);
  assert.deepEqual(stream.takeTimings(), []);
  stream.dispose();
});

test('cancelled decodes and failed mounts are reported once and disposed without appearing resident', async () => {
  let complete!: () => void;
  const pending = new Promise<void>(resolve => { complete = resolve; });
  let disposed = 0;
  const errors: unknown[] = [];
  const stream = new TileStreamer(manifest, async job => {
    if (job.kind === 'lod0') await pending;
    return {
      mount() { throw Error(job.kind); },
      dispose() { disposed++; },
    };
  }, (e) => errors.push(e), 2, true);
  stream.update(point);
  await flush();
  const first = stream.takeTimings();
  assert.deepEqual(first.map(s => s.status), ['error']);
  stream.update({ ...point, x: 5000 });
  complete();
  await flush();
  assert.deepEqual(stream.takeTimings().map(s => s.status), ['cancelled']);
  assert.equal(first.length, 1);
  assert.equal(errors.length, 1);
  assert.equal(disposed, 2);
  assert.deepEqual(stream.mounted(), []);
  assert.equal(stream.progress().retry, 0);
  stream.dispose();
});

test('collider extraction preserves winding, transfer ownership, parent transforms and interleaved coordinates', () => {
  const root = new T.Group();
  const road = new T.Mesh(new T.BufferGeometry());
  road.userData.collider = 'road';
  road.geometry.setAttribute('position', new T.BufferAttribute(positions, 3));
  road.geometry.setIndex([1, 0, 2]);
  const wall = new T.Mesh(new T.BufferGeometry());
  wall.userData.collider = 'wall';
  const layout = new T.InterleavedBuffer(new Float32Array([5, 0, 0, 2, 5, 3, 0, 0, 5, 0, 0, 0]), 4);
  wall.geometry.setAttribute('position', new T.InterleavedBufferAttribute(layout, 3, 1));
  const translated = new T.Group();
  translated.position.y = 10;
  translated.add(wall);
  root.add(road, translated);
  const data = extractCollider(root, 'tile_0_0', 0, 0);
  assert.deepEqual([...data.roads[0].triangles], [3, 0, 0, 0, 0, 2, 0, 0, 0]);
  assert.notEqual(data.roads[0].triangles.buffer, positions.buffer);
  assert.deepEqual([...data.walls], [0, 10, 2, 3, 10, 0, 0, 10, 0]);
  root.position.x = 1;
  assert.deepEqual([...extractCollider(root, 'tile_0_0', 0, 0).roads[0].triangles], [4, 0, 0, 1, 0, 2, 1, 0, 0]);
});
