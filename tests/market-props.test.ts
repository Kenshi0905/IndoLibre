// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import { mountBazaar } from '../src/lib/world/bazaar';
import { type MarketSite } from '../src/lib/world/market-props';
import { dispose } from '../src/lib/world/scene-assets';
import { bazaarGeometry } from '../src/lib/world/bazaar-geometry';
import { transfers } from '../src/lib/world/tile-packets';

function site(seed:number): MarketSite {
  const theta = seed * 2.17;
  return { seed, district: seed%2 ? 'choudhury' : 'buxi', x:-1842.3, z:-1047.4,
    y:-6.227, width:1.9+(seed%10)*.1, nx:Math.sin(theta), nz:Math.cos(theta) };
}
function batch(sites:MarketSite[]) {
  const props=sites.map(({x,y,z,nx,nz,width,seed,district})=>[x,y,z,nx,nz,width,seed,Number(district==='choudhury')]);
  return bazaarGeometry({fronts:[],props},-2000,-1500);
}
function tile(sites:MarketSite[]) {
  const root=new T.Group();
  root.position.set(-2000,0,-1500);
  mountBazaar(root,batch(sites),()=>new T.Texture());
  return root;
}
const mesh = (root:T.Group) => root.children[0] as T.Mesh<T.BufferGeometry,T.MeshStandardMaterial>;

test('market dressing is deterministic, one indexed opaque draw per tile, and released on eviction', () => {
  assert.equal(tile([]).children.length,0);
  assert.equal(tile([{...site(1),x:NaN},{...site(2),nx:0,nz:0}]).children.length,0);
  const sites = Array.from({length:60}, (_,i) => ({...site(i),x:-1992+i*4}));
  const root=tile(sites), again=tile(sites), m=mesh(root), second=mesh(again);
  assert.equal(root.children.length,1);
  assert.equal(m.name,'Bazaar_Fronts');
  assert.ok(m.castShadow && m.receiveShadow);
  assert.equal(m.geometry.groups.length,0);
  assert.equal(m.material.transparent,false);
  assert.equal(m.material.vertexColors,true);
  assert.equal(m.geometry.getAttribute('color').normalized,true);
  assert.deepEqual(m.geometry.getAttribute('position').array,second.geometry.getAttribute('position').array);
  assert.deepEqual(m.geometry.getAttribute('color').array,second.geometry.getAttribute('color').array);
  assert.deepEqual(m.geometry.index?.array,second.geometry.index?.array);
  const { scooter, cart, tea, produce, cloth }=m.userData.marketProps;
  assert.equal(scooter+cart+tea+produce+cloth,sites.length);
  assert.ok(scooter>sites.length/2 && Math.min(cart,tea,produce,cloth)>0);
  assert.ok(m.geometry.index!.count<sites.length*450*3);
  let released=0;
  m.geometry.addEventListener('dispose',()=>released++);
  m.material.addEventListener('dispose',()=>released++);
  dispose(root);
  dispose(again);
  assert.equal(released,2);
});

test('transferred market geometry mounts without copying worker buffers', () => {
  const sites = Array.from({length:60}, (_,i) => site(i));
  const root = new T.Group();
  root.position.set(-2000,0,-1500);
  const market = batch(sites);
  const packet = {batches:[],extras:{},market};
  const data = structuredClone(packet,{transfer:transfers(packet)}).market;
  assert.equal(market.positions.byteLength + market.colors.byteLength + market.indices.byteLength + market.uv.byteLength,0);
  assert.deepEqual(data,batch(sites));
  const texture = new T.Texture();
  let destroyed = false;
  texture.addEventListener('dispose',()=>destroyed=true);
  mountBazaar(root,data,()=>texture);
  const a=mesh(root);
  assert.deepEqual(a.userData.marketProps,data.counts);
  assert.equal(a.geometry.index!.array,data.indices);
  assert.equal(a.geometry.getAttribute('position').array,data.positions);
  assert.equal(a.geometry.getAttribute('color').array,data.colors);
  dispose(root);
  assert.equal(destroyed,true);
});

test('all market silhouettes including wheels, umbrellas and mirrors fit the oriented pavement footprint', () => {
  for(let i=0;i<128;i++) {
    const input=site(i);
    if (i%12===0) input.width=.76;
    const root=tile([input]);
    const geo=mesh(root).geometry, p=geo.getAttribute('position');
    assert.equal(p.count,geo.getAttribute('color').count);
    let low=Infinity;
    for(let j=0;j<p.count;j++) {
      const dx=p.getX(j)+root.position.x-input.x, dz=p.getZ(j)+root.position.z-input.z;
      assert.ok(Math.abs(dx*input.nz-dz*input.nx)<input.width*.5);
      assert.ok(Math.abs(dx*input.nx+dz*input.nz)<.825);
      low=Math.min(low,p.getY(j));
    }
    assert.ok(Math.abs(low-input.y)<.0001);
    assert.ok(geo.index!.count/3<450);
    for(const vertex of geo.index!.array) assert.ok(vertex>=0 && vertex<p.count);
    dispose(root);
  }
});
