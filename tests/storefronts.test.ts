// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { BufferGeometry, Group, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import { elevationGeometry, mountShopfronts, poiLines, type StreetStudy } from '../src/lib/world/storefronts';

test('street studies stay tile-local and use separate fictional signs', () => {
  const styles: StreetStudy['style'][] = ['showroom','bazaar','bank','communication','sector6'];
  const labels = new Set<string>();
  for (const style of styles) {
    const signs: Parameters<typeof elevationGeometry>[2] = [];
    const geometry = elevationGeometry([{
      id:'test', edge:[[-1510,-1295],[-1506,-1305]], style, base:-6,top:7,
    }],new Vector3(-1500,0,-1500),signs);
    const pos = geometry.getAttribute('position');
    assert.equal(pos.count,geometry.getAttribute('color').count);
    assert(pos.count>20 && geometry.index!.count>30);
    assert(signs.length>0);
    for (let i=0; i<pos.count; i++) {
      assert(Math.abs(pos.getX(i))<25 && Math.abs(pos.getZ(i)-200)<25);
      assert(pos.getY(i)<=7.001 && pos.getY(i)>-8);
    }
    for(const [x,y,z,nx,nz,width,label] of signs) {
      assert(Number.isFinite(x+y+z) && width>2);
      assert(Math.abs(nx*nx+nz*nz-1)<1e-6);
      assert(style==='showroom'?nx>0:nx<0);
      assert(!labels.has(label));
      labels.add(label);
    }
    geometry.dispose();
  }
});

test('mapped signage preserves source text including long and local-script names', () => {
  const label='Kalinga Institute of Medical Sciences';
  const lines=poiLines({label,category:'Hospital'});
  assert.equal(lines.length,2);
  assert.equal(lines.join(' '),label);
  assert.deepEqual(poiLines({label:'ଚା',category:'Tea'}),['ଚା','Tea']);
  assert.deepEqual(poiLines({label:'ATM',category:'ATM'}),['ATM']);
});

test('one mapped display atlas per tile reuses geometry and paints every tenant', () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis,'document');
  const text:string[]=[];
  let canvases=0;
  const canvas={width:0,height:0,getContext:()=>({
    fillRect(){}, fillText(s:string){text.push(s);},
  })};
  Object.defineProperty(globalThis,'document',{configurable:true,value:{
    createElement(tag:string){assert.equal(tag,'canvas');canvases++;return canvas;},
  }});
  try {
    const root=new Group(), material=new MeshStandardMaterial();
    const mesh=new Mesh(new BufferGeometry(),material);
    mesh.userData={atlas:[1,2],mappedPois:[
      {id:'node/2',label:'Tea Room',category:'Cafe',tags:{amenity:'cafe'}},
      {id:'way/6',label:'Hospital',category:'Hospital',tags:{amenity:'hospital'}},
    ]};
    root.add(mesh);
    root.userData.night=true;
    mountShopfronts(root);
    mountShopfronts(root);
    assert.equal(root.children.length,1);
    assert.equal(canvases,1);
    assert.equal(canvas.width,384);
    assert.equal(canvas.height,224);
    assert.deepEqual(text,['Tea Room','CAFE','Hospital']);
    assert.ok(material.map && !material.map.flipY);
    assert.equal(material.map,material.emissiveMap);
    assert.ok(material.emissiveIntensity>0);
    material.map.dispose();
    material.dispose();
    mesh.geometry.dispose();
  } finally {
    if (saved) Object.defineProperty(globalThis,'document',saved);
    else Reflect.deleteProperty(globalThis,'document');
  }
});
