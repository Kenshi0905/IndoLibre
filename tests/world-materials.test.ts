// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import { dispose, surfaces, setPropDensity, updateNightSurfaces } from '../src/lib/world/scene-assets';

function mesh(name: string) {
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute([0,0,0, 0,0,500, 500,0,0], 3));
  const result = new T.Mesh(geometry, new T.MeshStandardMaterial());
  result.name = name;
  return result;
}

test('street textures follow the lane, preserve world seams and outlive adjacent tile eviction', () => {
  const tile = new T.Group();
  const road = mesh('Track_Surface_Road_100');
  const uv = new T.Float32BufferAttribute([0,0, 0,500, 2,0], 2);
  road.geometry.setAttribute('uv', uv);
  const grass = mesh('Terrain'), park = mesh('Green_park'), water = mesh('Water');
  const sidewalk = mesh('Sidewalk'), gravel = mesh('Track_Surface_Gravel_73');
  tile.add(road, grass, park, water, sidewalk, gravel);
  surfaces(tile);
  assert.equal(road.geometry.getAttribute('uv'), uv);
  const wear = road.material.map;
  assert.ok(wear instanceof T.DataTexture);
  assert.equal(road.material.roughnessMap, wear);
  assert.equal(wear.wrapT, T.RepeatWrapping);
  const values = wear.image.data as Uint8Array;
  const average = (lane: number) => {
    let sum = 0;
    for (let i = 0; i < wear.image.height; i++)
      sum += values[4 * (i * wear.image.width + Math.floor(lane * wear.image.width))];
    return sum / wear.image.height;
  };
  assert.ok(average(0.265) + 10 < average(0.5));
  assert.ok(average(0.735) + 10 < average(0.5));
  assert.ok(water.material.normalMap instanceof T.DataTexture);
  assert.ok(water.material.roughness < 0.4);
  assert.notEqual(park.material.color.getHex(), grass.material.color.getHex());
  for (const surface of [grass, park, water, sidewalk, gravel]) {
    const planar = surface.geometry.getAttribute('uv');
    assert.ok(Number.isInteger(planar.getY(1)) && planar.getY(1) > 0);
    assert.ok(Number.isInteger(planar.getX(2)) && planar.getX(2) > 0);
  }
  const adjacent = mesh('Terrain');
  surfaces(adjacent);
  const texture = grass.material.map!;
  assert.equal(texture, adjacent.material.map);
  let released = 0;
  texture.addEventListener('dispose', () => { released++; });
  dispose(tile);
  assert.equal(released, 0);
  dispose(adjacent);
  assert.equal(released, 1);
});

const green = (far: boolean) => {
  const group = new T.Group();
  group.userData.vegetation = [
    [10, 1, 11, 7, 2, 'tree', 127, 'n12', 1],
    [25, 1, 30, 8, 3, 'tree', 21, 'g7', 0],
    [47, 1, 25, 8, 3, 'tree', 23, 'g7', 0],
    [51, 1, 20, 2, 1, 'shrub', 1, 'g7', 0],
    [60, 1, 25, 9, 3.5, 'palm', 5, 'g8', 0],
  ];
  surfaces(group, 'day', far);
  return group;
};
test('instanced plants preserve surveyed centres and stay inside approved clearance at both LODs', () => {
  const near = green(false), far = green(true);
  const matrix = new T.Matrix4(), point = new T.Vector3();
  for (const group of [near, far]) {
    assert.equal(group.children.length, 3);
    for (const batch of group.children) {
      assert.ok(batch instanceof T.InstancedMesh);
      assert.equal(batch.count, batch.userData.vegetationCount);
      const pos = batch.geometry.getAttribute('position');
      for (let j = 0; j < batch.count; j++) {
        batch.getMatrixAt(j, matrix);
        const center = new T.Vector3().setFromMatrixPosition(matrix);
        const radius = new T.Vector3().setFromMatrixScale(matrix).x;
        for (let i = 0; i < pos.count; ++i) {
          point.fromBufferAttribute(pos, i).applyMatrix4(matrix);
          assert.ok(Math.hypot(point.x - center.x, point.z - center.z) <= radius + 1e-5);
        }
      }
    }
    const tree = group.children[0] as T.InstancedMesh;
    const props = new Map<T.Object3D,number>(group.children.map(child => [child, 0]));
    setPropDensity(props, 0);
    assert.equal(tree.count, 1);
    tree.getMatrixAt(0, matrix);
    assert.deepEqual(new T.Vector3().setFromMatrixPosition(matrix).toArray(), [10,1,11]);
    assert.equal(group.children[1].visible, false);
    setPropDensity(props, 1);
    assert.equal(tree.count, 3);
    assert.equal(group.children[1].visible, true);
  }
  const nearTree = near.children[0] as T.InstancedMesh;
  const farTree = far.children[0] as T.InstancedMesh;
  assert.ok(nearTree.geometry.getAttribute('position').count > farTree.geometry.getAttribute('position').count);
  const next = green(false);
  assert.equal((next.children[0] as T.InstancedMesh).geometry, nearTree.geometry);
  let released = 0, buffers = 0;
  nearTree.geometry.addEventListener('dispose', () => { released++; });
  nearTree.addEventListener('dispose', () => { buffers++; });
  dispose(near);
  assert.equal(buffers, 1);
  assert.equal(released, 0);
  dispose(next);
  assert.equal(released, 1);
  dispose(far);
});

test('night updates lamps and windows without regenerating street materials', () => {
  const world = new T.Group();
  const lamp = mesh('Prop_0_Light'), windows = mesh('Facade_0'), road = mesh('Track_Surface_Road_96');
  lamp.material.userData.nightEmissive = { day: 0, night: 5 };
  windows.material.userData.nightEmissive = { day: 0, night: 1.6 };
  world.add(lamp, windows, road);
  surfaces(world);
  const asphalt = road.material.map;
  updateNightSurfaces(world, true);
  assert.equal(world.userData.night, true);
  assert.equal(lamp.material.emissiveIntensity, 5);
  assert.equal(windows.material.emissiveIntensity, 1.6);
  updateNightSurfaces(world, false);
  assert.equal(lamp.material.emissiveIntensity, 0);
  assert.equal(windows.material.emissiveIntensity, 0);
  assert.equal(road.material.map, asphalt);
  dispose(world);
});
