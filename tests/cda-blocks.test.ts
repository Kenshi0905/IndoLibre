// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { appendBlocks, blockWalls } from '../src/lib/world/cda-blocks';

const ox=-4500,oz=-1500;
function row(i:number) {
  const r=i*1.67;
  return [ox+119.3, -4.051, oz+422.9, Math.sin(r), Math.cos(r),
    6+i%6,i,6+i%5,3.2*(2+Math.floor(i/6)%3),7+(i*5)%6];
}
function generate(rows:number[][],far=false) {
  const p:number[]=[],c:number[]=[],ix:number[]=[];
  appendBlocks(rows,ox,oz,p,c,ix,far);
  return {p,c,ix};
}
test('sector blocks stay within the surveyed envelope at both detail levels',()=>{
  for (const far of [false,true]) {
    const palette = new Set<number>();
    let budget=0;
    for(let i=0;i<144;i++) {
      const input=row(i);
      const [x,y,z,nx,nz,width,,,roof,depth]=input;
      const {p,c,ix}=generate([input],far);
      assert.equal(c.length,p.length);
      for(const channel of c) {
        assert.ok(Number.isInteger(channel) && channel>=0 && channel<256);
        palette.add(channel);
      }
      let ymin=Infinity,ymax=-Infinity;
      for(let j=0;j<p.length;j+=3) {
        const dx=p[j]+ox-x,dz=p[j+2]+oz-z,h=p[j+1]-y;
        const along=dx*nz-dz*nx, out=dx*nx+dz*nz;
        assert.ok(Math.abs(along)<=width*.5+1e-6 && out<=1e-6 && out>=-depth-1e-6);
        ymin=Math.min(ymin,h); ymax=Math.max(ymax,h);
      }
      assert.ok(Math.abs(ymin+.52)<1e-6 && Math.abs(ymax-roof)<1e-6);
      assert.ok(ix.length>0 && ix.length%3===0);
      for(const k of ix) assert.ok(k>=0 && k<p.length/3);
      if(far) assert.ok(ix.length/3<26);
      budget+=ix.length/3;
    }
    assert.ok(palette.size>30);
    assert.ok(budget/144<160);
  }
});

test('deterministic additions preserve the previous street batch and its indices',()=>{
  const {p,c,ix}=generate([row(11)]);
  const initial=p.length/3;
  appendBlocks([row(12)],ox,oz,p,c,ix);
  assert.deepEqual({p,c,ix},generate([row(11),row(12)]));
  const next=generate([row(12)]);
  assert.deepEqual(ix.slice(-next.ix.length),next.ix.map(i=>i+initial));
  assert.deepEqual(generate([[],[0,0,0,0,0,9,1,1,10,10]]),generate([]));
});

test('CDA wall triangles retain prior bytes and face out on all four sides',()=>{
  const rows=Array.from({length:18},(_,i)=>row(i));
  const old=new Float32Array([0,-0,3,4,5,6,7,8,9]);
  const bytes=new Uint8Array(old.buffer).slice();
  assert.equal(blockWalls([],ox,oz,old),old);
  const full=blockWalls(rows,ox,oz,old);
  assert.deepEqual(new Uint8Array(full.buffer,0,old.byteLength),bytes);
  assert.deepEqual(new Uint8Array(old.buffer),bytes);
  assert.equal(full.length,old.length+rows.length*72);
  let at=old.length;
  for(const [x,y,z,nx,nz,width,,,roof,depth] of rows) {
    for(const [ux,uz,r] of [[nx,nz,depth/2],[nz,-nx,width/2],[-nx,-nz,depth/2],[-nz,nx,width/2]]) {
      for(let j=0;j<2;j++,at+=9) {
        const [ax,ay,az,bx,by,bz,cx,cy,cz]=full.subarray(at,at+9);
        const rx=(by-ay)*(cz-az)-(bz-az)*(cy-ay);
        const rz=(bx-ax)*(cy-ay)-(by-ay)*(cx-ax);
        assert.ok((rx*ux+rz*uz)/Math.hypot(rx,rz)>.99999);
        assert.ok(Math.abs((ax+ox-x+nx*depth/2)*ux+(az+oz-z+nz*depth/2)*uz-r)<.0001);
        assert.ok(Math.abs(ay-y+.52)<.0001 && Math.abs(cy-y-roof)<.0001);
      }
    }
  }
});
