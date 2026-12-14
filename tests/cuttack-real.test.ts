// SPDX-License-Identifier: AGPL-3.0-or-later
// INDOLIBRE_WORLD_TEST=cuttack requires the real map. Only an implicit test-suite
// run may skip missing assets. The dry runs never stand in for real verification.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'meshoptimizer';
import { createGroundHit } from '../src/lib/sim/f12026-car/TrackColliderQuery';
import { SpatialChunkColliderRegistry } from '../src/lib/sim/f12026-car/SpatialChunkColliderRegistry';
import type { ColliderTile, DriveEvent, DriveState, Spawn } from '../src/lib/world/drive-protocol';
import { FloatingOrigin, TILE_SIZE, tileIndex, type XYZ } from '../src/lib/world/geo-projection';
import { dispose, extractCollider } from '../src/lib/world/scene-assets';
import { planTiles, type Manifest } from '../src/lib/world/tile-streamer';

type World = Manifest & {
  estimatedElevation: boolean;
  estimatedScenery: boolean;
  landmarks: Record<string, Spawn>;
};
const selected = process.env.INDOLIBRE_WORLD_TEST;
const region = selected ?? 'cuttack';
// A fresh build can be exercised before replacing a live world's files.
const folder = (process.env.INDOLIBRE_WORLD_ROOT ?? 'public/world') + '/' + region + '/';
const fixture = region === 'test_district' || region === 'cuttack_legacy';
const tileKey = (p: XYZ) => tileIndex(p.x) + '/' + tileIndex(p.z);

async function colliders(world: World, spawn: Spawn) {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const tiles: ColliderTile[] = [];
  const registry = new SpatialChunkColliderRegistry();
  for (const { id, tile, kind } of planTiles(world, spawn, 1)) {
    if (kind !== 'collider') continue;
    const bytes = Uint8Array.from(readFileSync(folder + tile.collider));
    const { scene } = await loader.parseAsync(bytes.buffer, '');
    try {
      const chunk = extractCollider(scene, id, tile.x * TILE_SIZE, tile.z * TILE_SIZE);
      registry.install(chunk);
      tiles.push(chunk);
    } finally {
      dispose(scene);
    }
  }
  assert.ok(registry.covers(spawn.x, spawn.z), 'Spawn is missing adjacent tiles');
  const hit = createGroundHit();
  const checkRoad = (p: XYZ) => {
    assert.ok(registry.query(p.x, p.z, p.y + 0.5, hit), 'Missing road contact');
    assert.equal(hit.surface, 'road', 'Terrain cannot substitute for a road');
    assert.ok(Math.abs(hit.height - p.y) < 0.25, 'Pose left its deck at ' + JSON.stringify(p));
  };
  checkRoad(spawn);
  return { tiles, checkRoad, registry };
}

// A centreline probe missed an overlapping side road that dropped one tyre
// 51 mm just beyond the Barabati seam. Scan both cars' approximate wheel paths
// every 20 mm, from the spawn through the junction on the far side of the seam.
function checkSeamHeight(registry: SpatialChunkColliderRegistry, spawn: Spawn) {
  const dx = Math.sin(spawn.heading), dz = -Math.cos(spawn.heading);
  const hit = createGroundHit();
  let peak = 0;
  for (const side of [-0.85, -0.75, 0.75, 0.85]) {
    let last = spawn.y;
    for (let i = 0; i <= 1200; i++) {
      const x = spawn.x + dx * i / 50 + dz * side;
      const z = spawn.z + dz * i / 50 - dx * side;
      assert.ok(registry.query(x, z, last + 0.5, hit), 'Missing seam ground at ' + [x, z]);
      assert.equal(hit.surface, 'road', 'Missing seam road at ' + [x, z]);
      if (i) {
        const step = Math.abs(hit.height - last);
        assert.ok(step < 0.01, 'Vertical step of ' + (1000 * step).toFixed(2) + ' mm at ' + [x, z]);
        peak = Math.max(peak, step);
      }
      last = hit.height;
    }
  }
  return 'Peak height change over 20 mm was ' + (1000 * peak).toFixed(3) + ' mm';
}

// The renderer shifts its origin at 2 km. Begin the seam case with a valid
// previous 500 m grid origin behind the car so the threshold falls inside the
// drive. Neither the worker nor the colliders ever receive a relative pose.
function seamOrigin(spawn: Spawn) {
  const origin = new FloatingOrigin();
  const axis = Math.abs(Math.sin(spawn.heading)) > Math.abs(Math.cos(spawn.heading)) ? 'x' : 'z';
  const direction = axis === 'x' ? Math.sin(spawn.heading) : -Math.cos(spawn.heading);
  const x = Math.round(spawn.x / TILE_SIZE) * TILE_SIZE;
  const z = Math.round(spawn.z / TILE_SIZE) * TILE_SIZE;
  origin.offset = { x, y: 0, z };
  origin.offset[axis] -= Math.sign(direction) * 2000;
  return origin;
}

async function drive(
  car: 'road' | 'gt3', spawn: Spawn, seam: boolean,
  { tiles, checkRoad }: Awaited<ReturnType<typeof colliders>>,
) {
  const origin = seam ? seamOrigin(spawn) : new FloatingOrigin();
  const bundle = process.env.INDOLIBRE_TEST_WORKER;
  const worker = new Worker(resolve('tests/helpers/drive-node-worker.cjs'), {
    workerData: { bundle: bundle && resolve(bundle) },
  });
  let previous: DriveState | undefined;
  let shifts = 0, movingShifts = 0;
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise<string>((accept, reject) => {
      timer = setTimeout(() => reject(new Error('DriveSession worker stalled at tick ' + previous?.tick)), 45_000);
      worker.once('error', reject);
      worker.once('messageerror', reject);
      worker.once('exit', code => reject(new Error('Worker exited early with code ' + code)));
      worker.on('message', (p: DriveEvent) => {
        try {
          if (p.type === 'error') throw Error(p.message);
          if (!p.tick && p.waiting && !previous) return;
          const at = ' at tick ' + p.tick + ' near ' + [p.x, p.y, p.z].map(v => v.toFixed(3));
          assert.ok(!p.waiting, 'Lost collider coverage' + at);
          assert.equal(p.groundedWheels, 4, 'A wheel lost contact' + at);
          assert.equal(p.lostContactTicks, 0, 'Lost tyre load or ground between worker samples' + at);
          assert.equal(p.nonRoadTicks, 0, 'Tyre left the road collider' + at);
          assert.ok([p.x, p.y, p.z, p.speedKmh, p.rpm, p.heading, ...p.quaternion].every(Number.isFinite));
          checkRoad(p);
          const { x, z } = p;
          if (origin.update(p)) {
            shifts++;
            if (previous) movingShifts++;
            assert.deepEqual([p.x, p.z], [x, z], 'Render rebase changed the absolute worker pose');
            assert.ok(Math.hypot(x - origin.offset.x, z - origin.offset.z) <= TILE_SIZE / Math.SQRT2);
          }
          // Reconstruct the rendered pose at GPU precision, across shifts.
          const rx = Math.fround(x - origin.offset.x) + origin.offset.x;
          const rz = Math.fround(z - origin.offset.z) + origin.offset.z;
          assert.ok(Math.hypot(rx - x, rz - z) < 0.0002, 'Render precision loss');
          if (previous) {
            const dt = (p.tick - previous.tick) / 500;
            const maxTravel = (Math.max(p.speedKmh, previous.speedKmh) / 3.6 + 1) * dt + 0.015;
            assert.ok(dt >= 0 && Math.hypot(rx - previous.x, p.y - previous.y, rz - previous.z) <= maxTravel,
              'Discontinuous worker pose at tick ' + p.tick);
          }
          previous = p;
          if (p.tick < 2600) return; // 5.2 s of simulation, independent of host speed.
          const distance = (x - spawn.x) * Math.sin(spawn.heading) - (z - spawn.z) * Math.cos(spawn.heading);
          assert.ok(distance > 10 && p.speedKmh > 10 && p.rpm > 0, 'Car did not drive forward');
          if (seam) {
            assert.notEqual(tileKey(p), tileKey(spawn), 'Never crossed a tile boundary');
            assert.equal(movingShifts, 1, 'Expected an in-motion origin shift at the seam');
          } else if (Math.hypot(spawn.x, spawn.z) >= 2000) {
            assert.equal(shifts, 1, 'Expected a render rebase at a distant landmark');
          }
          accept([p.tick + ' ticks', distance.toFixed(1) + ' m', 'rebases ' + shifts].join(', '));
        } catch (error) {
          reject(error);
        }
      });
      for (const tile of tiles) {
        const copy = structuredClone(tile);
        const buffers = [copy.walls.buffer, ...copy.roads.map(r => r.triangles.buffer)] as ArrayBuffer[];
        worker.postMessage({ type: 'tile', ...copy }, buffers);
        assert.ok(buffers.every(buffer => buffer.byteLength === 0));
      }
      worker.postMessage({ type: 'init', car, spawn });
      // Both cars travel roughly 25 m on the straight at these pedal positions.
      worker.postMessage({ type: 'controls', source: 'keyboard', steer: 0, brake: 0,
        throttle: car === 'road' ? 0.65 : 0.38 });
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

test((fixture ? 'Fixture only' : 'Real OSM + DEM') + ' worker launches on ' + region, async t => {
  assert.ok(fixture || region === 'cuttack' || region === 'barabati_real', 'Unknown INDOLIBRE_WORLD_TEST');
  const path = folder + 'world_manifest.json';
  if (selected === undefined && !existsSync(path)) return t.skip('Build the real Cuttack world first');
  assert.ok(existsSync(path), 'Build ' + path + ' before requesting this verification');
  const world: World = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(world.synthetic, region === 'test_district');
  assert.equal(world.estimatedElevation, region === 'cuttack_legacy');
  assert.equal(world.estimatedScenery, region === 'cuttack_legacy');
  if (region === 'cuttack_legacy' && !world.landmarks) {
    // Pre-Phase-1 archives have a graph but no landmark table. Run the same
    // launch selector without writing to the archived manifest.
    world.landmarks = JSON.parse(execFileSync('python', ['-c', [
      'import json,sys',
      'from scripts.world.landmarks import landmark_starts',
      'with open(sys.argv[1], encoding="utf-8") as f: print(json.dumps(landmark_starts(json.load(f))))',
    ].join('\n'), folder + 'road_graph.json'], { encoding: 'utf8' }));
  }
  let locations = ['barabati_stadium', 'mahanadi_ring_road', 'tile_seam'];
  if (region === 'test_district') {
    locations = ['tile_seam'];
    world.landmarks = { tile_seam: { ...world.spawn, x: -12 } };
  } else if (region !== 'barabati_real') {
    locations.push('badambadi', 'bridge');
    if (region === 'cuttack' && 'propPlacement' in world) {
      locations.push('green_corridor', 'netaji_park', 'jaya_prakash_park');
    }
  }
  for (const key of locations) {
    const spawn = world.landmarks?.[key];
    assert.ok(spawn, 'Missing landmark ' + key + ' in ' + path);
    const chunks = await colliders(world, spawn);
    await t.test(key, { concurrency: 2 }, async location => {
      if (key === 'tile_seam') await location.test('continuous road under all tyre paths', scan => {
        scan.diagnostic(checkSeamHeight(chunks.registry, spawn));
      });
      await Promise.all((['road', 'gt3'] as const).map(car =>
        location.test(car === 'road' ? 'liana' : 'lc-gt3', async run => {
          run.diagnostic(await drive(car, spawn, key === 'tile_seam', chunks));
        })));
    });
  }
});
