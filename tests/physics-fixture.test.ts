// SPDX-License-Identifier: AGPL-3.0-or-later
import { readFileSync, existsSync } from 'node:fs';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshBasicMaterial } from 'three';
import { MeshoptDecoder } from 'meshoptimizer';
import { DriveSession } from '../src/lib/world/drive-session';
import type { ColliderTile, DriveEvent, DriveState } from '../src/lib/world/drive-protocol';
import { createGroundHit } from '../src/lib/sim/f12026-car/TrackColliderQuery';
import { SpatialChunkColliderRegistry } from '../src/lib/sim/f12026-car/SpatialChunkColliderRegistry';
import { TimeTrial } from '../src/lib/world/time-trial';
import { extractCollider } from '../src/lib/world/scene-assets';
import { circuitChunks } from '../src/lib/world/circuit-chunks';
import type { Manifest } from '../src/lib/world/tile-streamer';

const course = 'public/tracks/cuttack_ring/';
const city = 'public/world/test_district/';
const read = (p: string) => JSON.parse(readFileSync(p, 'utf8'));

async function load(path: string) {
  // Test native meshopt geometry without depending on DOM image decoding.
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).register(() => ({
    name: 'test_materials',
    loadMaterial: () => Promise.resolve(new MeshBasicMaterial()),
  }));
  return (await loader.parseAsync(Uint8Array.from(readFileSync(path)).buffer, '')).scene;
}

test('generated GLB and track_data work together from the grid through the timing line', async t => {
  const json = course + 'track_data.json';
  if (!existsSync(json) || !read(json).metadata.synthetic) return t.skip('Build synthetic circuit first');
  const track = read(json);
  const tiles = circuitChunks(await load(course + 'cuttack_ring.glb'));
  const {position:[x,y,z],yawRad} = track.spawnGrid[0];
  for (const car of ['road','gt3'] as const) {
    const s = new DriveSession(), trial = new TimeTrial(track);
    for (const tile of tiles) s.command({type:'tile',...tile});
    s.command({type:'init',car,spawn:{x,y,z,heading:Math.PI-yawRad}});
    s.command({type:'controls',steer:0,throttle:1,brake:0});
    for (let i=0; i<400; i++) {
      s.advance(20);
      trial.update(s.snapshot()!);
    }
    const state = s.snapshot()!;
    assert.equal(state.tick,4000);
    assert.ok(state.speedKmh > 50);
    assert.equal(trial.update(state).status,'running');
  }

  // Exercise the complete checkpoint sequence with a deterministic centreline
  // replay, separate from the two full-physics launches above.
  const trial = new TimeTrial(track);
  for (let i=0; i<=track.samples.length; i++) {
    const [x,y,z] = track.samples[i % track.samples.length].p;
    const result = trial.update({x,y,z,tick:i*75,waiting:false});
    if (i === track.samples.length) assert.equal(result.bestMs,track.samples.length*150);
  }
});

test('generated world GLBs hold the Liana on the four-way origin seam', async t => {
  const path = city+'world_manifest.json';
  if (!existsSync(path) || !read(path).synthetic) return t.skip('Build synthetic world first');
  const m: Manifest = read(path);
  const s = new DriveSession();
  for (const [id,def] of Object.entries(m.tiles)) {
    if (Math.abs(def.x)>1 || Math.abs(def.z)>1) continue;
    const scene = await load(city + def.collider);
    s.command({type:'tile', ...extractCollider(scene,id,def.x*500,def.z*500)});
  }
  s.command({type:'init',car:'road',spawn:m.spawn});
  s.command({type:'controls',steer:0,throttle:1,brake:0});
  for (let i=0; i<400; i++) s.advance(20);
  const state = s.snapshot()!;
  assert.equal(state.tick,4000);
  assert.ok(state.speedKmh > 50 && state.x > 50 && Math.abs(state.z)<1);
});

test('Barabati worker IPC transfers nine collider chunks and starts both cars on Ring Road', async t => {
  const folder = 'public/world/barabati/';
  const path = folder + 'world_manifest.json';
  if (!existsSync(path)) return t.skip('Build the Barabati region first');
  const m: Manifest = read(path), tiles: ColliderTile[] = [];
  const {x,y,z} = m.spawn;
  for (const [id,def] of Object.entries(m.tiles)) {
    if (Math.abs(def.x-Math.floor(x/500))>1 || Math.abs(def.z-Math.floor(z/500))>1) continue;
    tiles.push(extractCollider(await load(folder + def.collider),id,def.x*500,def.z*500));
  }
  assert.equal(tiles.length,9);
  const registry = new SpatialChunkColliderRegistry();
  for (const tile of tiles) registry.install(tile);
  const hit = createGroundHit();
  assert.ok(registry.query(x,z,y+1,hit));
  assert.equal(hit.surface,'road');
  assert.ok(Math.abs(hit.height-y)<0.1);

  // Optional path exercises the exact portable worker bundle after building it.
  const bundle = process.env.INDOLIBRE_TEST_WORKER;
  const launch = async (car: 'road' | 'gt3') => {
    const worker = new Worker(resolve('tests/helpers/drive-node-worker.cjs'), {
      workerData: {bundle:bundle && resolve(bundle)},
    });
    try {
      const sample = await new Promise<DriveState>((accept,reject) => {
        const timer = setTimeout(() => reject(new Error('Worker launch timeout')),20000);
        timer.unref();
        worker.once('error',reject);
        worker.on('message',(message:DriveEvent) => {
          if (message.type === 'error') reject(new Error(message.message));
          else if (message.tick >= 1000) {
            clearTimeout(timer);
            accept(message);
          }
        });
        worker.postMessage({type:'init',car,spawn:m.spawn});
        for (const source of tiles) {
          const tile = structuredClone(source);
          const buffers = [tile.walls.buffer,...tile.roads.map(r => r.triangles.buffer)] as ArrayBuffer[];
          worker.postMessage({type:'tile',...tile},buffers);
          assert.ok(buffers.every(b => b.byteLength === 0));
        }
        worker.postMessage({type:'controls',source:'keyboard',steer:0,throttle:1,brake:0});
      });
      assert.ok(!sample.waiting && sample.speedKmh>10 && Math.hypot(sample.x-x,sample.z-z)>3);
      assert.ok(registry.query(sample.x,sample.z,sample.y+1,hit));
      assert.equal(hit.surface,'road');
      assert.ok(Math.abs(hit.height-sample.y)<0.3);
    } finally {
      await worker.terminate();
    }
  };
  await Promise.all([launch('road'),launch('gt3')]);
});
