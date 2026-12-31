// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendFence } from '../src/lib/world/cda-fence';

function build(rows:number[][]) {
  const p:number[] = [], c:number[] = [], ix:number[] = [];
  appendFence(rows,-3000,500,p,c,ix);
  return {p,c,ix};
}

test('Dr Tonpe fence shares posts across reversed, sloping spans and follows the verge', () => {
  const rows = Array.from({length:64}, (_,i) => {
    const a = [-2999+i*3.6,4+i*.1,532], b = [-2999+(i+1)*3.6,4+(i+1)*.1,532];
    return i%2 ? [...b,...a,i] : [...a,...b,i];
  });
  const {p,c,ix} = build(rows);
  assert.equal(c.length,p.length);
  assert.ok(c.every(v=>v>=0 && v<=255 && Number.isInteger(v)));
  assert.ok(ix.every(i=>i>=0 && i*3<p.length));
  assert.ok(ix.length/3/rows.length<20);
  let caps = 0, ribbons = 0;
  const levels = new Set<number>();
  for (let i=0;i<p.length;i+=3) {
    const x=p[i], z=p[i+2], h=p[i+1]-(4+(x-1)/36);
    assert.ok(Math.abs(z-32)<.062 && h>=-.183 && h<=1.585);
    if (Math.abs(z-32)<1e-6) levels.add(Math.round(h*1000));
  }
  for (let i=0;i<ix.length;i+=3) {
    const a=ix[i]*3, b=ix[i+1]*3, d=ix[i+2]*3;
    if (Math.max(Math.abs(p[a]-p[b]),Math.abs(p[a]-p[d]))>1) ribbons++;
    if (p[a+1]===p[b+1] && p[a+1]===p[d+1]) {
      assert.ok(c[a]>120);
      caps++;
    }
  }
  assert.equal(caps,2*(rows.length+1));
  assert.equal(ribbons,6*rows.length);
  assert.deepEqual([...levels].sort((a,b)=>a-b),[433,452,888,907,1343,1362]);
});

test('fence indices append after existing vertices and ignore zero-length spans', () => {
  const rows = [[-3000,4,501,-3003,5,505,91]];
  const expected = build(rows);
  const p=[1,2,3], c=[4,5,6], ix:number[]=[];
  appendFence([...rows,[-3003,5,505,-3003,5,505,0]],-3000,500,p,c,ix);
  assert.deepEqual(p.slice(3),expected.p);
  assert.deepEqual(c.slice(3),expected.c);
  assert.deepEqual(ix,expected.ix.map(i=>i+1));
});
