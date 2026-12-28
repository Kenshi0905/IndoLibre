// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import { RoadClearance, sceneryAudit } from '../scripts/world/audit_scenery.mjs';
import { plantVegetation, updatePlantRange } from '../src/lib/world/vegetation';
import { dispose, setPropDensity } from '../src/lib/world/scene-assets';

test('distance sorting preserves every active trunk across rebases and density changes', () => {
  const group=new T.Group();
  group.position.set(-1500,0,-2000);
  group.userData.vegetation=Array.from({length:24},(_,i)=>[10+i*20,0,22,12,4,'tree',i,'wc10',i===0?1:0]);
  plantVegetation(group,false,true);
  const [near,far]=group.children as T.InstancedMesh[];
  const props=new Map<T.Object3D,number>([[near,0]]);
  const centers=()=>{
    const matrix=new T.Matrix4(),centres:number[]=[];
    for (const mesh of [near,far]) for(let i=0;i<mesh.count;i++) {
      mesh.getMatrixAt(i,matrix);
      centres.push(matrix.elements[12]);
    }
    return centres.sort((a,b)=>a-b);
  };
  const original=centers();
  updatePlantRange(props,-1490,-1978);
  assert(near.count>0 && far.count>0 && near.castShadow && !far.castShadow);
  assert.deepEqual(centers(),original);
  setPropDensity(props,0);
  updatePlantRange(props,-1030,-1978);
  assert.deepEqual(centers(),[10]);
  assert(!near.visible && far.visible);
  setPropDensity(props,1);
  updatePlantRange(props,-1030,-1978);
  assert.deepEqual(centers(),original);
  dispose(group);
});

test('high crowns clear the highest decoded road across the tile seam and trunks clear shoulders', () => {
  const roads = new RoadClearance();
  roads.road([0,2,0,0,3,6,6,2,0], [0,1,2], 500, 0, false);
  roads.verify(496, 1, 7, 'crown', 8.5);
  assert.throws(() => roads.verify(496, 1, 7, 'crown', 8.49), /insufficient overhead/);
  assert.throws(() => roads.verify(498, 1, 7, 'trunk', 10), /road shoulder/);
  assert.throws(() => roads.verify(496, 1, 7, 'regular'), /road shoulder/);
});

test('WorldCover placements resolve to the nearest tree cover sample only', () => {
  const graph = { features: [], edges: [], landCover: { x: 0, z: 0, step: 20, cols: 2, classes: [10, 80] } };
  const audit = sceneryAudit(graph, { propPlacement: {}, tileSizeM: 500 }, new Map())!;
  const plant = (x: number) => audit.scene('stand', 'lod0', 0, 0, [[x,0,4,14,6,'canopy',33,'wc10']]);
  assert.equal(plant(9.99), 76);
  assert.throws(() => plant(10), /outside WorldCover/);
  assert.throws(() => plant(120), /outside WorldCover/);
});

test('low trunk plus wind stays inside the checked envelope and stands use compact prototypes', () => {
  for (const far of [false,true]) {
    const group = new T.Group();
    group.userData.vegetation = [[12,0,6,14,7,'canopy',12,'wc10'],[31,0,44,12,5,'tree',42,'wc10']];
    plantVegetation(group, far);
    const [canopy, grove] = group.children as T.InstancedMesh[];
    const pos = canopy.geometry.getAttribute('position');
    let spread = 0;
    for (let i=0;i<pos.count;i++) {
      const r = Math.hypot(pos.getX(i),pos.getZ(i));
      if (pos.getY(i)<.46) assert.ok(r+.037 < .14);
      assert.ok(r <= 1.00001);
      spread = Math.max(spread,r);
    }
    assert.ok(spread > .8);
    assert.ok(grove.geometry.getAttribute('position').count / 3 <= (far ? 28 : 76));
    dispose(group);
  }
});

test('each street tree keeps one instanced material and its original triangle budget', () => {
  const species=['canopy','tree','palm','shrub'];
  const budgets=[200,312,128,116];
  for(const far of [false,true]) {
    const root=new T.Group();
    root.userData.vegetation=species.flatMap(kind=>
      [18,42,64].map(seed=>[seed,0,45,14,5,kind,seed,'roadside']));
    plantVegetation(root,far);
    assert.equal(root.children.length,species.length);
    for(const [i,mesh] of (root.children as T.InstancedMesh[]).entries()) {
      assert.ok(mesh.isInstancedMesh && mesh.count===3 && !Array.isArray(mesh.material));
      const geo=mesh.geometry;
      const pos=geo.getAttribute('position'), norm=geo.getAttribute('normal');
      const triangles=(geo.index?.count ?? pos.count)/3;
      assert.ok(triangles<=(far ? 28 : budgets[i]));
      assert.equal(geo.hasAttribute('uv'),!far);
      assert.equal(!!mesh.customDepthMaterial,!far);
      let top=0;
      for(let j=0;j<pos.count;j++) {
        assert.ok(Math.hypot(pos.getX(j),pos.getZ(j))<=1.00001);
        assert.ok(Math.abs(Math.hypot(norm.getX(j),norm.getY(j),norm.getZ(j))-1)<1e-5);
        top=Math.max(top,pos.getY(j));
      }
      assert.ok(top>.84 && top<=1);
    }
    dispose(root);
  }
});
