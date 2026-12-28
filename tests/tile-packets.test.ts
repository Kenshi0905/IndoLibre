// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { MeshoptEncoder } from 'meshoptimizer';
import { Group, InstancedMesh, Matrix4, Vector3 } from 'three';
import { decodeTile, transfers } from '../src/lib/world/tile-packets';
import { addStreetPanels } from '../src/lib/world/tile-materials';
import { dispose } from '../src/lib/world/scene-assets';
import type { Job } from '../src/lib/world/tile-streamer';

const pos = new Float32Array([3,0,2, 7,0,3, 6,1,3, 4,1,2]);
const indices = new Uint16Array([0,1,2, 0,2,3]);
const job: Job = {
  kind: 'lod0', priority: 2, id: 'tile_-2_1',
  tile: { x: -2, z: 1, collider: 'collider.glb', lod0: 'near.glb', lod1: 'far.glb' },
};

async function fixture() {
  await MeshoptEncoder.ready;
  const types = [
    ['VEC3', 4, pos], ['SCALAR', 6, indices],
    ['VEC2', 4, new Float32Array([0,0, 1,0, 1,1, 0,1])],
    ['VEC3', 4, Float32Array.from({length:12}, (_,i) => [1,.5,0][i%3])],
  ] as const;
  const payload: number[] = [];
  const bufferViews = types.map(([,count,array]) => {
    const byteStride = array.byteLength / count;
    const mode = byteStride === 2 ? 'INDICES' : 'ATTRIBUTES';
    const data = MeshoptEncoder.encodeGltfBuffer(new Uint8Array(array.buffer), count, byteStride, mode);
    const byteOffset = payload.length;
    payload.push(...data);
    while (payload.length % 4) payload.push(0);
    return { buffer: 1, byteLength: array.byteLength,
      extensions: { EXT_meshopt_compression: { buffer: 0, byteOffset, byteLength: data.length, count, byteStride, mode } } };
  });
  const nodes = [
    {name:'Prop_PowerPole',mesh:0},
    {name:'Building_Sign_Trim',mesh:0,extras:{shopSigns:[[0,0,0,0,1,2,'Shop']]}},
    {name:'Mapped_POI',mesh:1,extras:{mappedPois:['source-id'],atlas:[1,1]}},
    {name:'Terrain',mesh:2,extras:{collider:'road',surface:'road',grip:.94}},
  ];
  const doc = {
    scene: 0, scenes: [{nodes:[0,1,2,3],extras:{vegetation:[[1,2,3]],streetStudies:['terrace']}}],
    nodes, bufferViews,
    accessors: types.map(([type,count,array],bufferView) =>
      ({bufferView, componentType: array instanceof Uint16Array ? 5123 : 5126, type, count})),
    materials: [{pbrMetallicRoughness:{baseColorFactor:[.6,.3,.1,1]}}],
    meshes: [{ POSITION:0 }, { POSITION:0, TEXCOORD_0:2 }, { POSITION:0, COLOR_0:3 }].map(attributes =>
      ({primitives:[{attributes,indices:1,material:0}]})),
  };
  const text = JSON.stringify(doc), jsonSize = Math.ceil(text.length/4)*4;
  const bytes = new ArrayBuffer(28+jsonSize+payload.length);
  new Uint32Array(bytes,0,5).set([0x46546c67,2,bytes.byteLength,jsonSize,0x4e4f534a]);
  new Uint8Array(bytes,20,jsonSize).set(new TextEncoder().encode(text.padEnd(jsonSize)));
  new Uint32Array(bytes,20+jsonSize,2).set([payload.length,0x004e4942]);
  new Uint8Array(bytes,28+jsonSize).set(payload);
  return bytes;
}

test('worker preserves UVs and POI identifiers, transfers street panels and keeps all four tapered corners', async () => {
  const packet = await decodeTile(job, await fixture());
  const result = structuredClone(packet, {transfer:transfers(packet)});
  assert.ok('batches' in result && result.panels && 'batches' in packet);
  assert.equal(packet.batches[0].pos.byteLength, 0);
  const poi = result.batches.find(b => b.name === 'Mapped_POI')!;
  assert.deepEqual(poi.extras.mappedPois, ['source-id']);
  assert.deepEqual(poi.extras.atlas,[1,1]);
  assert.deepEqual([...poi.uv!],[0,0,1,0,1,1,0,1]);
  assert.deepEqual(result.extras.streetStudies,['terrace']);
  assert.equal(result.extras.shopSigns?.length,1);
  const root = new Group();
  addStreetPanels(root,result.panels);
  const mesh = root.children[0] as InstancedMesh;
  assert.equal(mesh.count,2);
  const matrix = new Matrix4();
  mesh.getMatrixAt(0,matrix);
  for (let i = 0; i < 4; i++) {
    const p = new Vector3().fromBufferAttribute(mesh.geometry.getAttribute('position'),i).applyMatrix4(matrix);
    assert.deepEqual(p.toArray(),[...pos.slice(3*i,3*i+3)]);
  }
  dispose(root);
  assert.equal(root.parent,null);
});

test('worker uses one skyline draw and converts RGB floats to normalized bytes', async () => {
  const result = await decodeTile({...job,kind:'lod2'}, await fixture());
  assert.ok('batches' in result);
  assert.equal(result.batches.length,1);
  assert.equal(result.batches[0].name,'Skyline');
  assert.equal(result.extras.vegetation,undefined);
  assert.deepEqual([...result.batches[0].colors!.slice(-3)], [255,128,0]);
});

test('worker expands indexed colliders in winding order with exact origin, surface and grip', async () => {
  const result = await decodeTile({...job,kind:'collider'}, await fixture());
  assert.ok('roads' in result);
  assert.deepEqual([result.x,result.z],[-1000,500]);
  assert.equal(result.roads.length,1);
  assert.deepEqual(result.roads[0],{surface:'road',grip:.94,structural:true,
    triangles:Float32Array.from([...indices].flatMap(i=>[...pos.slice(i*3,i*3+3)]))});
  await assert.rejects(decodeTile(job,new ArrayBuffer(20)),/Invalid city GLB header/);
});
