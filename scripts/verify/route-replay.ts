// SPDX-License-Identifier: AGPL-3.0-or-later
// Deterministic offline regression. This exercises DriveSession, not the browser scheduler.
// node --import tsx scripts/verify/route-replay.ts --world public/world/cuttack --record inputs.json
// Repeat using --replay inputs.json. Add --stress to both commands for the urban suspension runs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'meshoptimizer';
import { DriveSession } from '../../src/lib/world/drive-session';
import { dispose, extractCollider } from '../../src/lib/world/scene-assets';
import { planTiles, type Manifest } from '../../src/lib/world/tile-streamer';
import { routes, control } from './routes.mjs';

type Route = ReturnType<typeof routes>[number];
type Input = [tick: number, steer: number, throttle: number, brake: number];
type Recording = { version: number; stress: boolean; commands: Record<string, Input[]> };
const seconds = 21, hz = 500, cadence = 45;
const { values } = parseArgs({ options: {
  world: { type: 'string', default: 'public/world/cuttack' },
  record: { type: 'string' }, replay: { type: 'string' },
  stress: { type: 'boolean', default: false },
}});
const file = (name: string) => readFileSync(join(values.world, name));
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);

async function load(manifest: Manifest, route: Route) {
  const chunks = [];
  for (const { id, tile, kind } of planTiles(manifest, route.spawn, 1)) {
    if (kind !== 'collider') continue;
    const { scene } = await loader.parseAsync(Uint8Array.from(file(tile.collider)).buffer, '');
    try {
      chunks.push(extractCollider(scene, id, 500 * tile.x, 500 * tile.z));
    } finally {
      dispose(scene);
    }
  }
  return chunks;
}

function distance(points: number[][], x: number, z: number) {
  let nearest = Infinity;
  for (let i = 1; i < points.length; i++) {
    const [ax, az] = points[i - 1], dx = points[i][0] - ax, dz = points[i][1] - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
    nearest = Math.min(nearest, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  return nearest;
}

function drive(route: Route, car: 'road' | 'gt3', chunks: Awaited<ReturnType<typeof load>>, log: Recording) {
  const session = new DriveSession();
  for (const chunk of chunks) session.command({ type: 'tile', ...chunk });
  session.command({ type: 'init', spawn: route.spawn, car, assist: 'standard' });
  const key = route.id + '/' + car;
  const commands = values.replay ? log.commands[key] : (log.commands[key] = []);
  if (values.replay) assert.equal(commands?.length, seconds * cadence, 'Incomplete replay ' + key);
  const hash = createHash('sha256'), gears: number[] = [];
  const unloads = [];
  let pose = session.snapshot()!;
  let metres = 0, peakKmh = 0, offsetM = 0, brakeTicks = 0;
  for (let i = 0; i < seconds * cadence; i++) {
    const tick = Math.floor(i * hz / cadence);
    const count = Math.floor((i + 1) * hz / cadence) - tick;
    assert.equal(pose.tick, tick, 'DriveSession did not advance to the scheduled input tick');
    if (!values.replay) {
      const { steer, throttle, brake } = control(route, pose, i / cadence);
      commands.push([tick, steer, i ? throttle : 0.86, brake]);
    }
    const [scheduled, axis, throttle, brake] = commands[i];
    assert.equal(scheduled, tick, 'Unexpected input timestamp');
    assert.ok(Math.abs(axis) <= 1 && throttle >= 0 && throttle <= 1 && brake >= 0 && brake <= 1);
    const steer = Math.abs(axis) > 0.09 ? axis : 0;
    session.command({ type: 'controls', source: steer ? 'pad' : 'keyboard', steer, throttle, brake });
    if (brake > 0) brakeTicks += count;
    session.advance(count * 2);
    const next = session.snapshot()!;
    assert.ok(!next.waiting && [next.x, next.y, next.z, next.speedKmh, next.rpm].every(Number.isFinite));
    if (next.lostContactTicks > pose.lostContactTicks)
      unloads.push({ fromTick: tick, toTick: next.tick, x: next.x, z: next.z,
        unloadedTicks: next.lostContactTicks - pose.lostContactTicks });
    if (gears.at(-1) !== next.gear) gears.push(next.gear);
    metres += Math.hypot(next.x - pose.x, next.z - pose.z);
    peakKmh = Math.max(peakKmh, next.speedKmh);
    offsetM = Math.max(offsetM, distance(route.points, next.x, next.z));
    hash.update(JSON.stringify(next));
    pose = next;
  }
  const { tick, lostContactTicks, nonRoadTicks } = pose;
  const passed = tick === seconds * hz && !lostContactTicks && !nonRoadTicks &&
    offsetM < 2 && metres > 90 && brakeTicks > 0;
  return { route: route.id, way: route.way, car: car === 'road' ? 'liana' : 'lc-gt3', passed,
    tick, metres, peakKmh, offsetM, gears, brakeTicks, lostContactTicks, nonRoadTicks, unloads,
    stateSha256: hash.digest('hex'),
    inputsSha256: createHash('sha256').update(JSON.stringify(commands)).digest('hex') };
}

async function main() {
  assert.ok(!(values.record && values.replay), 'Choose either --record or --replay');
  const manifest: Manifest & { roadGraphSha256?: string } = JSON.parse(file('world_manifest.json').toString());
  const graph = file('road_graph.json');
  const graphSha256 = createHash('sha256').update(graph).digest('hex');
  assert.equal(manifest.roadGraphSha256, graphSha256, 'Mismatched city graph');
  assert.equal(manifest.synthetic, false);
  const log: Recording = values.replay ? JSON.parse(readFileSync(values.replay, 'utf8'))
    : { version: 1, stress: values.stress, commands: {} };
  assert.equal(log.version, 1);
  assert.equal(log.stress, values.stress);
  const drives = [];
  for (const route of routes(JSON.parse(graph.toString()))) {
    if (values.stress) {
      if (route.id !== 'cda' && route.id !== 'buxi') continue;
      route.speedKmh = route.id === 'cda' ? 51 : 41;
    }
    const chunks = await load(manifest, route);
    for (const car of ['road', 'gt3'] as const) drives.push(drive(route, car, chunks, log));
  }
  if (values.record) writeFileSync(values.record, JSON.stringify(log), { flag: 'wx' });
  const passed = drives.every(d => d.passed);
  console.log(JSON.stringify({ passed, graphSha256, seconds, hz, inputHz: cadence, stress: values.stress,
    mode: values.replay ? 'fixed-input replay' : 'waypoint control', drives }, null, 2));
  if (!passed) process.exitCode = 1;
}

main().catch(error => { console.error(error); process.exitCode = 1; });
