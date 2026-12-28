// SPDX-License-Identifier: AGPL-3.0-or-later
// node --import tsx tests/physics-benchmark.ts [landmark ...] > physics.json
// Both cars run concurrently. The second pass deliberately blocks the parent
// and resends real collider tiles to test worker isolation from frame stalls.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { MeshoptDecoder } from 'meshoptimizer';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { ColliderTile, DriveEvent, DriveState, Spawn } from '../src/lib/world/drive-protocol';
import { DriveSession } from '../src/lib/world/drive-session';
import { TILE_SIZE } from '../src/lib/world/geo-projection';
import { dispose, extractCollider } from '../src/lib/world/scene-assets';
import { planTiles, type Manifest } from '../src/lib/world/tile-streamer';

const root = resolve(process.env.INDOLIBRE_WORLD_ROOT ?? 'public/world', 'cuttack');
const source = readFileSync(resolve(root, 'world_manifest.json'));
const manifest: Manifest & { landmarks: Record<string, Spawn> } = JSON.parse(source.toString('utf8'));
const bundle = process.env.INDOLIBRE_TEST_WORKER;
const cars = ['road', 'gt3'] as const;
type Car = typeof cars[number];
const controls = (car: Car) => ({
  type: 'controls', source: 'keyboard', steer: 0, brake: 0, throttle: car === 'road' ? 0.65 : 0.38,
} as const);

async function load(spawn: Spawn) {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const tiles: ColliderTile[] = [];
  for (const { kind, tile, id } of planTiles(manifest, spawn, 1)) {
    if (kind !== 'collider') continue;
    const bytes = Uint8Array.from(readFileSync(resolve(root, tile.collider)));
    const { scene } = await loader.parseAsync(bytes.buffer, '');
    try {
      tiles.push(extractCollider(scene, id, tile.x * TILE_SIZE, tile.z * TILE_SIZE));
    } finally {
      dispose(scene);
    }
  }
  assert.equal(tiles.length, 9);
  return tiles;
}

function send(worker: Worker, source: ColliderTile) {
  const tile = structuredClone(source);
  worker.postMessage({ type: 'tile', ...tile },
    [tile.walls.buffer, ...tile.roads.map(r => r.triangles.buffer)] as ArrayBuffer[]);
}

// Hold the centre tile until controls are present, so a slow worker start
// cannot introduce a variable number of neutral ticks.
function drive(worker: Worker, car: Car, spawn: Spawn, tiles: ColliderTile[]) {
  return new Promise<DriveState>((accept, reject) => {
    worker.once('error', reject);
    worker.once('messageerror', reject);
    worker.once('exit', code => reject(Error('Worker stopped with code ' + code)));
    worker.on('message', (p: DriveEvent) => {
      if (p.type === 'error') reject(Error(p.message));
      else if (p.tick >= 2600) accept(p);
    });
    for (const tile of tiles.slice(1)) send(worker, tile);
    worker.postMessage({ type: 'init', car, spawn, diagnostics: true });
    worker.postMessage(controls(car));
    send(worker, tiles[0]);
  });
}

function verify(car: Car, spawn: Spawn, tiles: ColliderTile[], state: DriveState) {
  const { timing, ...pose } = state;
  assert.ok(timing, 'Rebuild the worker with timing enabled');
  assert.equal(timing.ticks, pose.tick);
  assert.equal(pose.lostContactTicks, 0);
  assert.equal(pose.nonRoadTicks, 0);
  assert.ok(!pose.waiting && pose.speedKmh > 10 && pose.groundedWheels === 4);
  const active = timing.elapsedMs - timing.waitingMs;
  const budget = active - timing.droppedMs - pose.tick * 2;
  assert.ok(budget > -1e-6 && budget < 2.000001, 'Unaccounted simulation time ' + budget);
  // Reproduce every step offline with one 2 ms tick per call and no profiling.
  const direct = new DriveSession();
  for (const tile of tiles) direct.command({ type: 'tile', ...tile });
  direct.command({ type: 'init', car, spawn });
  direct.command(controls(car));
  for (let i = 0; i < pose.tick; ++i) direct.advance(2);
  assert.deepEqual(pose, direct.snapshot());
  return {
    car: car === 'road' ? 'liana' : 'lc-gt3', timing,
    observedHz: timing.ticks * 1000 / active, deterministicReplay: true, pose,
  };
}

async function run(landmark: string, spawn: Spawn, tiles: ColliderTile[], stress: boolean) {
  const workers = cars.map(() => new Worker(resolve('tests/helpers/drive-node-worker.cjs'), {
    workerData: { bundle: bundle && resolve(bundle) },
  }));
  let stalls = 0;
  const sleep = new Int32Array(new SharedArrayBuffer(4));
  let timer: NodeJS.Timeout | undefined;
  let pressure: NodeJS.Timeout | undefined;
  try {
    const drives = workers.map((w, i) => drive(w, cars[i], spawn, tiles));
    if (stress) pressure = setInterval(() => {
      for (const worker of workers) send(worker, tiles[1 + stalls % (tiles.length - 1)]);
      stalls++;
      Atomics.wait(sleep, 0, 0, 120);
    }, 400);
    const states = await Promise.race([
      Promise.all(drives),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error('Worker stalled at ' + landmark)), 30_000);
      }),
    ]);
    const results = states.map((s, i) => verify(cars[i], spawn, tiles, s));
    if (stress) assert.ok(results.every(r => r.timing.tileInstalls > 1));
    return { landmark, spawn, stress, parentStalls120ms: stalls, results };
  } finally {
    clearInterval(pressure);
    clearTimeout(timer);
    await Promise.all(workers.map(worker => worker.terminate()));
  }
}

async function main() {
  assert.equal(manifest.synthetic, false);
  const locations = process.argv.slice(2);
  if (!locations.length) locations.push('tile_seam', 'buxi_bazaar', 'cda_residential', 'mahanadi_bridge');
  const runs = [];
  // Load all measurements from the same staged build before it is promoted.
  const inputs = [];
  for (const landmark of locations) {
    const spawn = manifest.landmarks[landmark];
    assert.ok(spawn, 'Missing Cuttack start ' + landmark);
    inputs.push({ landmark, spawn, tiles: await load(spawn) });
  }
  for (const { landmark, spawn, tiles } of inputs) {
    for (const stress of [false, true]) runs.push(await run(landmark, spawn, tiles, stress));
  }
  console.log(JSON.stringify({
    node: process.version, worker: bundle ?? 'source',
    manifestSha256: createHash('sha256').update(source).digest('hex'), runs,
  }, null, 2));
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
