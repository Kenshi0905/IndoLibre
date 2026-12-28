// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { decodeRoadIndex, loadRoadIndex, type RoadIndex } from '../src/lib/world/road-index';

const meta: RoadIndex = { file: 'navigation.bin', nodes: 2, edges: 2, bytes: 60, sha256: '' };
function sample() {
  const data = Buffer.alloc(meta.bytes);
  data.write('ILN1');
  data.writeUInt32LE(2, 4);
  data.writeUInt32LE(2, 8);
  [999.95, -32, 0, 999.98, -31.97, 10].forEach((v, i) => data.writeFloatLE(v, 12 + 4 * i));
  data.writeUInt32LE(1, 40);
  data.writeFloatLE(-8.5, 44);
  data.writeUInt32LE(1, 48);
  data.writeFloatLE(3.5, 56);
  return data;
}
test('runtime road index keeps one-way links, sign, width and millimetre accuracy', () => {
  const graph = decodeRoadIndex(sample().buffer, meta);
  assert(Math.abs(graph.nodes[0].x - 999.95) < 0.001);
  assert(Math.abs(graph.nodes[1].y + 31.97) < 0.001);
  assert.deepEqual(graph.edges, [
    { a: '0', b: '1', width: 8.5, oneway: true, name: '' },
    { a: '1', b: '0', width: 3.5, oneway: false, name: '' },
  ]);
});
test('runtime road index rejects truncation, corrupt links and non-finite coordinates', () => {
  const data = sample();
  assert.throws(() => decodeRoadIndex(data.buffer.slice(0, -1), meta), /Truncated/);
  assert.throws(() => decodeRoadIndex(data.buffer, { ...meta, edges: 3 }), /stale/);
  data.writeUInt32LE(2, 40);
  assert.throws(() => decodeRoadIndex(data.buffer, meta), /Invalid link/);
  data.writeFloatLE(Infinity, 12);
  assert.throws(() => decodeRoadIndex(data.buffer, meta), /Non-finite/);
  data.write('ILN0');
  assert.throws(() => decodeRoadIndex(data.buffer, meta), /Unknown/);
});
test('a mismatched index digest is rejected before routing through stale roads', async (t) => {
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response(sample())));
  const signal = new AbortController().signal;
  await assert.rejects(loadRoadIndex('/', meta, signal), /does not match/);
  const sha256 = createHash('sha256').update(sample()).digest('hex');
  const graph = await loadRoadIndex('/', { ...meta, sha256 }, signal);
  assert.equal(graph.edges.length, 2);
});
test('published navigation index matches its city manifest', (t) => {
  const region = process.env.INDOLIBRE_WORLD_TEST ?? 'cuttack';
  const root = (process.env.INDOLIBRE_WORLD_ROOT ?? 'public/world') + '/' + region + '/';
  let info: RoadIndex;
  try {
    const manifest = JSON.parse(readFileSync(root + 'world_manifest.json', 'utf8'));
    if (manifest.coverage) assert(manifest.navigation, 'Missing navigation index');
    info = manifest.navigation;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    return t.skip(region + ' is not installed');
  }
  if (!info) return t.skip('Legacy city without navigation index');
  const bytes = readFileSync(root + info.file);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), info.sha256);
  const graph = decodeRoadIndex(Uint8Array.from(bytes).buffer, info);
  assert.equal(graph.edges.length, info.edges);
  assert.equal(Object.keys(graph.nodes).length, info.nodes);
});
