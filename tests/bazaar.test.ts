// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { bazaarGeometry, COLUMNS, CELL_H, SIGN_ROW, type MarketLayout } from '../src/lib/world/bazaar-geometry';
import { transfers } from '../src/lib/world/tile-packets';

const plan = JSON.parse(readFileSync('src/lib/world/bazaar-plan.json','utf8')) as {
  revision:string;tiles:Record<string,MarketLayout>
};

test('The two market districts have complete, grounded and tile-local batches',()=>{
  assert.match(plan.revision,/^[a-f0-9]{64}$/);
  const districts=[0,0];
  let shops=0, stands=0, trees=0, props=0, wires=0;
  for(const [key,layout] of Object.entries(plan.tiles)) {
    const [,i,j]=key.split('_').map(Number);
    const {fronts,trees:plants=[],props:sites=[],wires:lines=[]}=layout;
    const batch=bazaarGeometry(layout,i*500,j*500);
    const {positions,indices,uv,colors,boards}=batch;
    for(const [x,y,z,nx,nz,width,seed,district,top,depth,stall,type] of fronts) {
      assert.equal(Math.floor(x/500),i);
      assert.equal(Math.floor(z/500),j);
      assert.ok(Math.abs(Math.hypot(nx,nz)-1)<.00001);
      assert.ok(width>=2.4 && top>=2.82 && depth>=.55 && Number.isFinite(y) && Number.isInteger(seed));
      assert.ok(Number.isInteger(type) && type>=0 && type<12);
      districts[district]++;
      if(stall)stands++;else shops++;
    }
    assert.equal(boards.length, fronts.length);
    assert.equal(positions.length,colors.length);
    assert.equal(uv.length*3,positions.length*2);
    assert.ok(positions.every(Number.isFinite));
    assert.ok(indices.length%3===0 && indices.every(n=>n*3<positions.length));
    assert.ok(uv.every(n=>n>=0 && n<=1));
    const H=CELL_H*(SIGN_ROW+Math.ceil(boards.length/COLUMNS));
    let signVertices=0;
    for(let k=1;k<uv.length;k+=2)if(uv[k]*H>SIGN_ROW*CELL_H)signVertices++;
    const blades=fronts.filter(([,,,,,,seed,,top,depth,stall])=>!stall && top>6.4 && depth>1 && seed%3===1);
    assert.ok(signVertices>=4*boards.length+8*blades.length);
    assert.equal(Object.values(batch.counts).reduce((n,v)=>n+v,0),sites.length);
    const buffers=transfers({batches:[],extras:{},market:batch});
    for(const a of [positions,indices,uv,colors])assert.ok(buffers.includes(a.buffer as ArrayBuffer));
    for(const [x,y,z,h,r,kind] of plants) {
      assert.ok([x,y,z,h,r].every(Number.isFinite));
      assert.ok((kind==='canopy'||kind==='palm') && Number(h)>10 && Number(r)>2.5);
    }
    trees+=plants.length; props+=sites.length; wires+=lines.length;
  }
  assert.ok(districts.every(n=>n>250));
  assert.ok(shops>300 && stands>350 && trees>200 && props>300 && wires>=10);
});

test('Revisiting an identical shopping street gives the same design and placement',()=>{
  const layout=plan.tiles['tile_-4_-1'];
  const excerpt={fronts:layout.fronts.slice(0,14),wires:layout.wires,props:layout.props};
  assert.deepEqual(bazaarGeometry(excerpt,-2000,-500),bazaarGeometry(excerpt,-2000,-500));
})
