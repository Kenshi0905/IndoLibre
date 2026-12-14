// SPDX-License-Identifier: AGPL-3.0-or-later
import { strict as assert } from 'node:assert';
import test from 'node:test';
import { BufferGeometry, Float32BufferAttribute, Group, Mesh } from 'three';
import { circuitChunks } from '../src/lib/world/circuit-chunks';

function mesh(coords: number[], name: string, data = {}) {
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(coords, 3));
  const node = new Mesh(geo);
  node.name = name;
  node.userData = data;
  return node;
}

test('indexed road is clipped across negative tiles with conserved area and interpolated height', () => {
  const parent = new Group(), root = new Group();
  parent.position.set(-500, 3, 0);
  root.position.set(-5, 0, -5);
  const road = mesh([0,0,0, 10,1,0, 0,0,10, 10,1,10], 'Track_Surface_Road', {surface:'road',grip:.86});
  road.geometry.setIndex([0,2,1, 2,3,1]);
  parent.add(root);
  root.add(road);
  const before = root.matrixWorld.clone();
  const chunks = circuitChunks(root);
  assert.deepEqual(root.matrixWorld, before);
  assert.equal(road.geometry.index!.count, 6);
  assert.equal(chunks.length, 4);
  for (const tile of chunks) {
    assert.equal(tile.roads.length, 1);
    const {triangles: v, surface, grip, structural} = tile.roads[0];
    assert.equal(surface, 'road');
    assert.equal(grip, .86);
    assert.equal(structural, false);
    let area = 0;
    for (let i = 0; i < v.length; i += 3) {
      assert.ok(v[i] >= 0 && v[i] <= 500 && v[i+2] >= 0 && v[i+2] <= 500);
      assert.equal(v[i+1], 3 + (v[i] + tile.x + 505) / 10);
    }
    for (let i = 0; i < v.length; i += 9)
      area += ((v[i+5]-v[i+2])*(v[i+6]-v[i]) - (v[i+8]-v[i+2])*(v[i+3]-v[i])) / 2;
    assert.equal(area, 25);
  }
});

test('nonindexed road, wall on seam, empty footprint neighbours, ignored visual mesh', () => {
  const root = new Group();
  root.add(mesh([498,0,1, 498,0,8, 499,0,1], 'Track_Collider_Road'));
  root.add(mesh([500,0,1, 500,1,1, 500,0,8], 'Track_Collider_Wall_Left'));
  root.add(mesh([0,0,0, 0,0,10, 1,0,1], 'Barrier_Left'));
  const chunks = circuitChunks(root);
  assert.equal(chunks.length, 4);
  assert.equal(chunks.find(t => t.id === 'tile_0_0')!.roads[0].structural, true);
  assert.deepEqual([...chunks.find(t => t.id === 'tile_1_0')!.walls], [0,0,1, 0,1,1, 0,0,8]);
  assert.equal(chunks.reduce((n,t) => n+t.walls.length, 0), 9);
  assert.equal(chunks.filter(t => !t.roads.length && !t.walls.length).length, 2);
});

test('surface metadata on a multi-primitive parent survives nested transforms', () => {
  const group = new Group();
  group.position.set(100,0,100);
  group.userData = {surface:'kerb',grip:.96};
  const kerb = mesh([0,0,0, 1,0,0, 0,0,1], 'kerb_0');
  kerb.position.y = 1;
  group.add(kerb);
  const layer = circuitChunks(group)[0].roads[0];
  assert.equal(layer.grip, .96);
  assert.equal(layer.surface, 'kerb');
  assert.deepEqual([...layer.triangles], [100,1,100, 101,1,100, 100,1,101]);
});

test('clipping drops faces that collapse at tile-local Float32 precision, preserving vertical walls', () => {
  const root = new Group();
  // These x values remain distinct in the GLB but round to the same
  // coordinate at x = 499 after subtracting the negative tile corner.
  root.add(mesh([-1,0,10, -1,0,12, -1.000001,0,10], 'Track_Collider_Road'));
  root.add(mesh([-1,0,10, -1,1,10, -1.000001,0,10], 'Track_Collider_Wall_Left'));
  root.add(mesh([-1,0,10, -1,1,10, -1,0,11], 'Track_Collider_Wall_Right'));
  const tile = circuitChunks(root).find((t) => t.id === 'tile_-1_0')!;
  assert.equal(tile.roads.length, 0);
  assert.deepEqual([...tile.walls], [499,0,10, 499,1,10, 499,0,11]);
});
