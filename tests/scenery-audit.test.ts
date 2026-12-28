// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { RoadClearance, sceneryAudit } from '../scripts/world/audit_scenery.mjs';

const tri = [0, 1, 2];
const quad = [0, 1, 2, 0, 2, 3];
const square = (a: number, b: number) => [[a, 0, a], [a, 0, b], [b, 0, b], [b, 0, a]];
const empty = { treeNodes: 0, treeRows: 0, polygonTrees: 0, shrubs: 0, totalVegetation: 0 };

test('decoded clearance checks both shoulder and collider, including crowns across a tile boundary', () => {
  const roads = new RoadClearance();
  const patch = [0, 0, 0, 0, 0, 6, 6, 0, 0];
  roads.road(patch, tri, -1, 0, true);
  roads.road(patch, tri, 500, 0, false);
  roads.junction(40, 60, 3.5);
  assert.throws(() => roads.verify(-0.5, 1, 0, 'pole vertex'), /Track_Collider_Road/);
  assert.throws(() => roads.verify(-2, 1, 1.2, 'tree'), /Track_Collider_Road/);
  assert.throws(() => roads.verify(498.51, 1, 0, 'pole'), /1.5 m road shoulder/);
  assert.throws(() => roads.verify(497.5, 1, 2, 'crown'), /1.5 m road shoulder/);
  assert.throws(() => roads.verify(44.99, 60, 0, 'lamp'), /junction/);
  roads.verify(498.49, 1, 0, 'clear pole');
  roads.verify(47.01, 60, 2, 'clear canopy');
});

test('decoded storefronts, barriers and venue ornaments cannot intrude on a neighbouring collider', () => {
  for (const name of ['Prop_MappedBarrier', 'Prop_Bollard', 'Landmark_Fort_Gate', 'Landmark_Stadium_Mast',
    'Landmark_Stadium_Flood', 'Building_Awning_1', 'Building_Balcony_Rail', 'Building_Shutter',
    'Building_Sign_Trim', 'Building_Tank']) {
    const audit = sceneryAudit({ features: [], edges: [] }, { propPlacement: empty, tileSizeM: 500 }, new Map())!;
    audit.mesh('west', 'lod0', 0, 0, name, {}, [500, 4, 1, 499, 4, 1, 499, 3, 1], tri);
    audit.mesh('east', 'collider', 500, 0, 'Track_Collider_Road', {}, [0, 0, 0, 0, 0, 6, 6, 0, 0], tri);
    assert.throws(() => audit.finish(), new RegExp(name + ' intersects Track_Collider_Road'));
  }
});

test('a green area excludes holes and overhanging crowns and a tree row stays on its surveyed line', () => {
  const green = { id: 'park', kind: 'park', points: square(0, 40), holes: [square(12, 18)] };
  const row = { id: 'alley:0', kind: 'tree_row', points: [[0, 0, 3], [30, 0, 3]] };
  const node = { id: 'tree-1', kind: 'tree', points: [[8, 0, 7]] };
  const audit = sceneryAudit({ features: [green, row, node], edges: [] },
    { propPlacement: empty, tileSizeM: 500 }, new Map())!;
  const tree = (x: number, z: number, src: string) =>
    audit.scene('test', 'lod0', 0, 0, [[x, 1, z, 6, 2, 'tree', 127, src]]);
  assert.throws(() => tree(15, 15, 'park'), /hole/);
  assert.throws(() => tree(11, 15, 'park'), /crown crosses/);
  assert.throws(() => tree(39, 30, 'park'), /crown crosses/);
  assert.throws(() => tree(2, 3.02, 'alley:0'), /displaced tree row/);
  assert.throws(() => tree(8.1, 7, 'tree-1'), /displaced tree/);
  assert.equal(tree(11, 3, 'alley:0'), 76);
  assert.equal(tree(8, 7, 'tree-1'), 76);
  assert.equal(tree(21, 27, 'park'), 76);
});

test('a building requires source metadata, its complete roof at both LODs and a collider perimeter', () => {
  const f = { kind: 'building', id: 'r42-0', name: 'Courthouse', height: 5, roofShape: 'flat', points: square(1, 5) };
  const audit = sceneryAudit({ features: [f], edges: [] }, { propPlacement: empty, tileSizeM: 500 }, new Map())!;
  const range = { id: f.id, name: f.name, height: 5, roofShape: 'flat', firstTriangle: 0, triangleCount: 2 };
  const roof = f.points.flatMap(([x, , z]) => [x, 5, z]);
  const walls: number[] = [], ids: number[] = [];
  for (const [i, [x, , z]] of f.points.entries()) {
    const [u, , v] = f.points[(i + 1) % 4];
    walls.push(x, 0, z, u, 0, v, u, 5, v, x, 5, z);
    ids.push(...quad.map((k) => 4 * i + k));
  }
  const wallRanges = { buildingRanges: [{ ...range, triangleCount: 8 }] };
  assert.throws(() => audit.mesh('test', 'lod0', 0, 0, 'Roof_Slab',
    { buildingRanges: [{ ...range, name: 'Incorrect' }] }, roof, quad), /name/);
  audit.mesh('test', 'lod0', 0, 0, 'Roof_Slab', { buildingRanges: [range] }, roof, quad);
  audit.mesh('test', 'lod0', 0, 0, 'Facade_0', wallRanges, walls, ids);
  assert.throws(() => audit.finish(), /lod1 roof area/);
  audit.mesh('test', 'lod1', 0, 0, 'Roof_Slab', { buildingRanges: [range] }, roof, quad);
  audit.mesh('test', 'lod1', 0, 0, 'Facade_0', wallRanges, walls, ids);
  assert.throws(() => audit.finish(), /collider wall perimeter/);
  audit.mesh('test', 'collider', 0, 0, 'Track_Collider_Wall', wallRanges, walls, ids);
  assert.equal(audit.finish().buildings.checked, 1);
});
