// SPDX-License-Identifier: AGPL-3.0-or-later
// node --import tsx scripts/verify/facade-staging.ts --world public/world/cuttack --json report.json
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { MeshoptDecoder } from 'meshoptimizer';
import { MeshStandardMaterial, type Mesh } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { facadeRanges } from '../../src/lib/world/building-spans';
import { styleFacades } from '../../src/lib/world/surface-detail';
import type { Manifest } from '../../src/lib/world/tile-streamer';

const { values } = parseArgs({ options: {
  world: { type: 'string', default: 'public/world/cuttack' },
  json: { type: 'string' },
} });
const file = (name: string) => readFileSync(join(values.world, name));
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const manifestBytes = file('world_manifest.json');
const manifest: Manifest & { roadGraphSha256: string; coverage: { buildings: number } } =
  JSON.parse(manifestBytes.toString('utf8'));
const source = file('road_graph.json');
assert.equal(sha256(source), manifest.roadGraphSha256, 'Stale road graph');
const features: { kind: string; estimated?: boolean }[] = JSON.parse(source.toString('utf8')).features;
const buildings = features.filter(f => f.kind === 'building' && !f.estimated).length;
assert.ok(buildings && buildings === manifest.coverage.buildings, 'Incorrect source inventory');

// Use the browser's actual meshopt loader and indexed geometry. Skip only the
// material stage, which would otherwise require DOM image decoding in Node.
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).register(() => ({
  name: 'geometry-only', loadMaterial: async () => new MeshStandardMaterial(),
}));
const seeds = new Map<number, number>();

async function check(level: 'lod0' | 'lod1') {
  const times: number[] = [];
  const ids = new Set<number>();
  const stats = {
    tiles: 0, facadeTiles: 0, batches: 0, splitBatches: 0, spans: 0,
    indexedCornersChecked: 0, conflicts: 0, seedBytes: 0,
  };
  for (const tile of Object.values(manifest.tiles)) {
    stats.tiles++;
    const path = tile[level];
    const { scene } = await loader.parseAsync(Uint8Array.from(file(path)).buffer, '');
    const walls: Mesh[] = [];
    scene.traverse(obj => {
      if ((obj as Mesh).isMesh && /^Facade_/.test(obj.name)) walls.push(obj as Mesh);
    });
    if (!walls.length) continue;
    stats.facadeTiles++;
    const original = walls.map(w => w.geometry);
    const start = performance.now();
    for (const wall of walls) assert.ok(styleFacades(wall), path + ' has unreferenced walls');
    times.push(performance.now() - start);

    // Check after staging the WHOLE tile. An adjacent building in a later
    // material batch can overwrite a shared corner in a preceding batch.
    const buffers = new Set<ArrayBufferLike>();
    for (const [i, mesh] of walls.entries()) {
      stats.batches++;
      const geometry = mesh.geometry;
      if (geometry !== original[i]) stats.splitBatches++;
      const seed = geometry.getAttribute('ilFacadeSeed');
      if (!buffers.has(seed.array.buffer)) {
        buffers.add(seed.array.buffer);
        stats.seedBytes += seed.array.byteLength;
      }
      const indices = geometry.index?.array;
      const count = indices?.length ?? geometry.getAttribute('position').count;
      assert.equal(count, original[i].index?.count ?? original[i].getAttribute('position').count);
      let previousEnd = 0;
      for (const { id, start, end } of facadeRanges(mesh.userData, count / 3)) {
        assert.ok(typeof id === 'number' && features[id]?.kind === 'building' && !features[id].estimated,
          path + ' has invalid source index ' + id);
        assert.equal(start, previousEnd, path + ' has a gap in its feature references');
        previousEnd = end;
        stats.spans++;
        ids.add(id);
        if (!seeds.has(id)) seeds.set(id, seed.getX(indices ? indices[start] : start));
        const expected = seeds.get(id);
        assert.ok(expected, path + ' has an unassigned vertex');
        for (let j = start; j < end; j++) {
          const vertex = indices ? indices[j] : j;
          if (seed.getX(vertex) !== expected) stats.conflicts++;
          stats.indexedCornersChecked++;
        }
      }
      assert.equal(previousEnd, count, path + ' has missing feature references');
    }
  }
  times.sort((a,b) => a-b);
  const stagingMs = Object.fromEntries([50,90,95,99,100].map(q =>
    ['p' + q, Number(times[Math.ceil(times.length*q/100)-1].toFixed(5))]));
  return { ...stats, buildings: ids.size, stagingMs };
}

async function main() {
  const lod0 = await check('lod0'), lod1 = await check('lod1');
  const passed = [lod0,lod1].every(row => row.conflicts === 0 && row.buildings === buildings);
  const result = {
    passed, node: process.version, manifestSha256: sha256(manifestBytes), graphSha256: manifest.roadGraphSha256,
    sourceBuildings: buildings, lod0, lod1,
    timing: 'CPU seed assignment per facade-bearing tile. Excludes GLB decode, scene traversal, images and rendering.',
  };
  const json = JSON.stringify(result,null,2);
  if (values.json) writeFileSync(values.json,json + '\n');
  console.log(json);
  assert.ok(passed, 'Missing buildings or conflicting facade seeds across visual tiles');
}
void main();
