// SPDX-License-Identifier: AGPL-3.0-or-later
// node --import tsx tests/helpers/benchmark-streaming.ts public/world/cuttack
// Independent reference for the original general-purpose worker buffer expansion.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'meshoptimizer';
import type { ColliderTile, RoadLayer } from '../../src/lib/world/drive-protocol';
import { dispose, extractCollider } from '../../src/lib/world/scene-assets';
import type { Manifest } from '../../src/lib/world/tile-streamer';

function reference(root: T.Object3D, id: string, x: number, z: number): ColliderTile {
  root.updateMatrixWorld(true);
  const roads: RoadLayer[] = [], walls: Float32Array[] = [];
  const v = new T.Vector3();
  root.traverse(mesh => {
    if (!(mesh instanceof T.Mesh)) return;
    const { collider, surface, grip } = mesh.userData;
    if (collider !== 'wall' && collider !== 'road' && !surface) return;
    const pos = mesh.geometry.getAttribute('position'), idx = mesh.geometry.index;
    const count = idx?.count ?? pos.count, triangles = new Float32Array(count * 3);
    for (let i = 0; i < count; ++i)
      v.fromBufferAttribute(pos, idx ? idx.getX(i) : i).applyMatrix4(mesh.matrixWorld).toArray(triangles, 3 * i);
    if (collider === 'wall') walls.push(triangles);
    else roads.push({ triangles, surface: surface || 'road', grip, structural: collider === 'road' });
  });
  const wall = new Float32Array(walls.reduce((n, m) => n + m.length, 0));
  let offset = 0;
  for (const a of walls) {
    wall.set(a, offset);
    offset += a.length;
  }
  return { id, x, z, roads, walls: wall };
}

function percentiles(ms: number[]) {
  const sorted = ms.slice().sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.ceil(sorted.length * p) - 1];
  return { p50: at(.5), p90: at(.9), p95: at(.95), p99: at(.99), observations: ms };
}

async function main() {
  const folder = process.argv[2];
  assert(folder, 'Specify a world folder containing world_manifest.json');
  const raw = readFileSync(join(folder, 'world_manifest.json'));
  const manifest: Manifest = JSON.parse(raw.toString('utf8'));
  const files = Object.entries(manifest.tiles).map(([id, tile]) => ({
    id, tile, size: statSync(join(folder, tile.collider)).size,
  })).sort((a, b) => b.size - a.size || a.id.localeCompare(b.id));
  assert(files.length);
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const sample: Parameters<typeof extractCollider>[] = [];
  let triangles = 0, meshes = 0;
  for (const { id, tile } of files) {
    const bytes = Uint8Array.from(readFileSync(join(folder, tile.collider)));
    const { scene } = await loader.parseAsync(bytes.buffer, '');
    const args: Parameters<typeof extractCollider> = [
      scene, id, tile.x * manifest.tileSizeM, tile.z * manifest.tileSizeM,
    ];
    const expanded = extractCollider(...args);
    assert.deepStrictEqual(expanded, reference(...args), 'Transfer payload mismatch for ' + id);
    triangles += expanded.roads.reduce((n, road) => n + road.triangles.length, expanded.walls.length) / 9;
    scene.traverse(node => { if (node instanceof T.Mesh) meshes++; });
    if (sample.length < 8) sample.push(args);
    else dispose(scene);
  }
  const before: number[] = [], after: number[] = [];
  let checksum = 0;
  function run(expand: typeof extractCollider) {
    const start = performance.now();
    for (const args of sample) {
      const payload = expand(...args);
      checksum += payload.roads.length + payload.walls.length;
    }
    return performance.now() - start;
  }
  const warmups = 6, repetitions = 60;
  for (let i = 0; i < warmups + repetitions; ++i) {
    const reversed = i % 2 !== 0;
    const first = run(reversed ? extractCollider : reference);
    const second = run(reversed ? reference : extractCollider);
    if (i < warmups) continue;
    before.push(reversed ? second : first);
    after.push(reversed ? first : second);
  }
  for (const [scene] of sample) dispose(scene);
  assert(checksum > 0);
  console.log(JSON.stringify({
    task: 'Node CPU collider extraction on the largest already-decoded tiles by GLB file size',
    excludes: 'disk I/O, GLB decoding, worker transfer, physics and rendering',
    node: process.version, three: T.REVISION, platform: process.platform,
    manifestSha256: createHash('sha256').update(raw).digest('hex'),
    exactTransferPayloadMatches: files.length, meshes, triangles,
    timedTiles: sample.map(([, id]) => id), warmups, alternatingRepetitions: repetitions,
    referenceMs: percentiles(before), optimizedMs: percentiles(after),
  }, null, 2));
}
void main();
