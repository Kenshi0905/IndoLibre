// SPDX-License-Identifier: AGPL-3.0-or-later
import { existsSync, readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { Group, Mesh, MeshStandardMaterial } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'meshoptimizer';
import { DriveSession } from '../src/lib/world/drive-session';
import { extractCollider, surfaces } from '../src/lib/world/scene-assets';
import type { Manifest } from '../src/lib/world/tile-streamer';

test('city materials respect shadows, day/night windows, decal depth offsets and hidden walls', () => {
  const group = new Group();
  const standard = new MeshStandardMaterial();
  standard.userData.nightEmissive = {day: 0, night: 2.4};
  const decal = new MeshStandardMaterial();
  decal.userData.depthOffset = -2;
  const facade = new Mesh(undefined, [standard, decal]);
  facade.name = 'Facade_2';
  const roof = new Mesh();
  roof.name = 'Roof_Tile';
  const wall = new Mesh();
  wall.userData.collider = 'wall';
  group.add(facade, roof, wall);
  surfaces(group);
  assert.equal(wall.visible, false);
  assert.ok(facade.castShadow && roof.castShadow && facade.receiveShadow);
  assert.equal(standard.emissiveIntensity, 0);
  assert.equal(decal.polygonOffsetUnits, -2);
  assert.equal(decal.polygonOffset, true);
  surfaces(group, 'night');
  assert.equal(standard.emissiveIntensity, 2.4);
});

for (const region of ['barabati', 'cuttack_legacy']) test(`both cars launch on ${region} Ring Road`, async context => {
  const folder = 'public/world/' + region + '/';
  const path = folder + 'world_manifest.json';
  if (!existsSync(path)) return context.skip('Build the ' + region + ' preview first');
  const manifest: Manifest = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(manifest.synthetic, false);
  const { x, z } = manifest.spawn;
  const tiles = [];
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  for (const [id, tile] of Object.entries(manifest.tiles)) {
    if (Math.abs(tile.x-Math.floor(x/500)) > 1 || Math.abs(tile.z-Math.floor(z/500)) > 1) continue;
    const file = Uint8Array.from(readFileSync(folder+tile.collider));
    const { scene } = await loader.parseAsync(file.buffer, '');
    tiles.push(extractCollider(scene, id, tile.x*500, tile.z*500));
  }
  for (const car of ['road','gt3'] as const) {
    const session = new DriveSession();
    for (const tile of tiles) session.command({ type:'tile', ...tile });
    session.command({ type:'init', car, spawn:manifest.spawn });
    session.command({ type:'controls', throttle:1, steer:0, brake:0 });
    for (let i=0; i<300; i++) session.advance(20);
    const state = session.snapshot()!;
    assert.equal(state.tick, 3000);
    assert.ok(state.speedKmh > 40 && Math.hypot(state.x-x,state.z-z)>35, JSON.stringify(state));
    assert.ok(Math.abs(state.y-manifest.spawn.y)<1);
  }
});
