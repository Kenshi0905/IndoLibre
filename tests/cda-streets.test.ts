// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { bazaarGeometry,type MarketLayout } from '../src/lib/world/bazaar-geometry';
import { blockWalls } from '../src/lib/world/cda-blocks';
import { packStreetCells,streetRange } from '../src/lib/world/street-range';
import { forestFloor } from '../src/lib/world/cda-floor';
import { transfers } from '../src/lib/world/tile-packets';
import { cdaStarts } from '../scripts/site/cda-starts.mjs';
import { pins } from '../scripts/verify/city-browser.mjs';

const plan = JSON.parse(readFileSync('src/lib/world/cda-plan.json','utf8')) as {
  revision:string; counts:Record<string,number>; tiles:Record<string,string>;crossings:Record<string,number[][]>;floor:Record<string,string>
};
const markets=JSON.parse(readFileSync('src/lib/world/bazaar-plan.json','utf8'));

test('CDA extends the same graph without replacing any of the two old market tiles',()=>{
  assert.equal(plan.revision,markets.revision);
  const total:Record<string,number>={};
  const regions=new Set<number>();
  for (const [id,data] of Object.entries(plan.tiles)) {
    assert.ok(!markets.tiles[id]);
    const layout=JSON.parse(data) as MarketLayout;
    for (const [kind,rows] of Object.entries(layout)) {
      total[kind]=(total[kind]??0)+rows.length;
      for (const [x,y,z,dx,dz] of rows) {
        assert.ok([x,y,z,dx,dz].every(Number.isFinite));
        assert.equal(id,'tile_'+Math.floor(x/500)+'_'+Math.floor(z/500));
        if(!['trees','wires','fences'].includes(kind)) assert.ok(Math.abs(Math.hypot(dx,dz)-1)<.0001);
      }
    }
    const gates=new Set(layout.homes?.map(r=>r[6]));
    for(const row of layout.blocks??[])assert.ok(gates.has(row[6]));
    for(const row of layout.homes??[]) {
      assert.ok(row[5]>=2.7 && row[8]>=2.85 && row[9]>=.65);
      regions.add(row[7]);
    }
  }
  assert.deepEqual(total,plan.counts);
  assert.ok(total.trees>4000 && total.fronts>900 && total.homes>2300 && total.blocks>150);
  for(const region of [1,2,6,7,8,9,10,11,12,13])assert.ok(regions.has(region));
});

test('Dense CDA tiles send a single indexed batch and keep the western walls in tile space',()=>{
  for(const [id,packed] of Object.entries(plan.tiles)) {
    const layout=JSON.parse(packed) as MarketLayout;
    const [,x,z]=id.split('_').map(Number);
    const geo=bazaarGeometry(layout,x*500,z*500);
    assert.equal(geo.colors.length,geo.positions.length);
    assert.equal(geo.uv.length*3,geo.positions.length*2);
    assert.ok(geo.frontEnd<=geo.homeStart&&geo.homeStart<=geo.blockStart&&geo.blockStart<=geo.propStart);
    assert.equal(geo.boards.length,layout.fronts.length);
    assert.equal(geo.indices.length%3,0);
    assert.ok(geo.indices.length/3<170000);
    assert.ok(geo.positions.every(Number.isFinite));
    assert.ok(geo.indices.every(i=>i<geo.positions.length/3));
    assert.ok(geo.uv.every(t=>t>=0&&t<=1));
    assert.equal(transfers({batches:[],extras:{},market:geo}).length,4);
    if (!layout.blocks)continue;
    const far=bazaarGeometry({fronts:[],blocks:layout.blocks},x*500,z*500,true);
    assert.ok(far.far && far.indices.length<=layout.blocks.length*24*3 && far.indices.length>0);
  }
});

test('Clipped walls cover every real edge exactly once across the western tile seams',()=>{
  let expected=0,actual=0;
  for(const id of new Set([...Object.keys(plan.tiles),...Object.keys(plan.crossings)])){
    const [,x,z]=id.split('_').map(Number);
    const owner:number[][]=JSON.parse(plan.tiles[id]??'{}').blocks??[];
    for(const row of owner)expected+=2*(row[5]+row[9]);
    const walls=blockWalls([...owner,...(plan.crossings[id]??[])],x*500,z*500,new Float32Array());
    for(let i=0;i<walls.length;i+=18) {
      actual+=Math.hypot(walls[i]-walls[i+3],walls[i+2]-walls[i+5]);
    }
    assert.ok(walls.every((v,i)=>Number.isFinite(v)&&(i%3===1||(v>=-1e-5 && v<=500.00001))));
  }
  assert.ok(expected>0 && Math.abs(expected-actual)<.01);
});

test('Every CDA garage destination has its own browser route in a populated tile',()=>{
  assert.equal(new Set(cdaStarts.map(r=>r[0])).size,11);
  for(const [id,name,way,node,x,z,speed] of cdaStarts) {
    assert.ok(node);
    assert.deepEqual(pins.find(r=>r[0]===id),[id,name,way,x,z,speed]);
    assert.ok(plan.tiles['tile_'+Math.floor(Number(x)/500)+'_'+Math.floor(Number(z)/500)]);
  }
});

test('Dr Tonpe woodland has a continuous floor and clear fenced road edges',()=>{
  let forest=0,spans=0,length=0;
  for(const [id,field] of Object.entries(plan.floor)){
    const [,x,z]=id.split('_').map(Number);
    const east=plan.floor['tile_'+(x+1)+'_'+z],south=plan.floor['tile_'+x+'_'+(z+1)];
    assert.match(field,/^[0-9a-g]{676}$/);
    for(let i=0;i<26;i++){
      if(east)assert.equal(field[26*i+25],east[26*i]);
      if(south)assert.equal(field[650+i],south[i]);
    }
    const layout=JSON.parse(plan.tiles[id]) as MarketLayout;
    forest+=layout.trees?.filter(t=>t[5]==='tree').length??0;
    for(const [a,y,b,u,h,v] of layout.fences??[]) {
      for(const [l,r] of [[a,b],[u,v]]){
        const dist=Math.abs((l+5290.5)*.3939-(r+1458.7))/Math.hypot(1,.3939);
        assert.ok(dist>5&&dist<7);
      }
      assert.ok(Math.abs(y-h)<.3);
      length+=Math.hypot(a-u,b-v);spans++;
    }
  }
  assert.ok(forest>2400 && spans>=100 && length>450);
  const colors=new Uint8Array(6).fill(128);
  forestFloor([{name:'Blocks',pos:new Float32Array([4,0,9,4,0,9]),indices:new Uint16Array(),colors,
    spans:[['Land_residential',0,1],['Sidewalk',1,2]],extras:{}}],'g'.repeat(676));
  assert.ok(colors[1]<60 && colors[4]===128);
});

test('CDA distance filtering always preserves complete western blocks and can revisit a street',()=>{
  const packed=Object.values(plan.tiles).map(v=>JSON.parse(v) as MarketLayout)
    .sort((a,b)=>(b.blocks?.length??0)-(a.blocks?.length??0))[0];
  const [x,,z]=packed.blocks![0];
  const geo=bazaarGeometry(packed,Math.floor(x/500)*500,Math.floor(z/500)*500);
  const block=geo.indices.filter(v=>v>=geo.blockStart&&v<geo.propStart);
  assert.ok(block.length>0);
  packStreetCells(geo);
  assert.equal(geo.cellEnds?.[64],geo.indices.length);
  let count=0;
  const visit=streetRange(geo.indices,geo.cellEnds!,n=>{count=n;});
  visit(-900,-900);
  assert.deepEqual(geo.indices.slice(0,count),block);
  visit(250,250);
  assert.ok(count>block.length);
  visit(-900,-900);
  assert.deepEqual(geo.indices.slice(0,count),block);
});
