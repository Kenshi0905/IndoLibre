// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendHomes } from '../src/lib/world/cda-homes';

function render(rows: number[][], ox = -3500, oz = 1500) {
  const p: number[] = [], c: number[] = [], ix: number[] = [];
  appendHomes(rows,ox,oz,p,c,ix);
  return {p,c,ix};
}

test('CDA houses fit the cleared strip on narrow lanes and wide avenues, including rotated walls', () => {
  const plots = [[2.7,2.55,.65], [3.8,5.2,.78], [5.3,6.3,1.5], [7,8.7,2.7], [10,15,4]];
  for (const sector of [6,7,9,13]) {
    let total = 0;
    for (let k=0;k<100;k++) {
      const [width,roof,depth] = plots[k%plots.length];
      const angle = k*.731;
      const nx = Math.sin(angle), nz = Math.cos(angle);
      const row = [-3000.1,5.6,1500.09,nx,nz,width,Math.imul(k,0xae33fa5b)>>>0,sector,roof,depth];
      const {p,c,ix} = render([row]);
      assert.equal(p.length,c.length);
      assert.ok(c.every(v => Number.isInteger(v) && v>=0 && v<=255));
      assert.ok(ix.length>0 && ix.length%3===0 && ix.length/3<=360);
      total += ix.length/3;
      let nearest = 0;
      for (let i=0;i<p.length;i+=3) {
        const dx = p[i]-499.9, h = p[i+1]-5.6, dz = p[i+2]-.09;
        const side = dx*nz-dz*nx, out = dx*nx+dz*nz;
        assert.ok(Math.abs(side)<=width/2+1e-6 && out>=-1e-6 && out<=depth+1e-6);
        assert.ok(h>=-.42 && h<=roof+1e-6);
        nearest = Math.max(nearest,out);
      }
      assert.ok(nearest>depth-.1);
      // Reject bad indices, collapsed corners and reversed street faces.
      for (let i=0;i<ix.length;i+=3) {
        const a=ix[i]*3, b=ix[i+1]*3, d=ix[i+2]*3;
        const bx=p[b]-p[a], by=p[b+1]-p[a+1], bz=p[b+2]-p[a+2];
        const dx=p[d]-p[a], dy=p[d+1]-p[a+1], dz=p[d+2]-p[a+2];
        const x=by*dz-bz*dy, y=bz*dx-bx*dz, z=bx*dy-by*dx;
        assert.ok(Math.hypot(x,y,z)>1e-7);
        if (i===0) assert.ok(y>0);
        if (i===6) assert.ok(x*nx+z*nz>0);
      }
    }
    assert.ok(total/100<=200, 'Sector '+sector+' averaged '+total/100+' triangles per house');
  }
});

test('home shapes and linear paint survive tile rebases and append after existing geometry', () => {
  const a = [-3490,2,1562,.6,.8,5.9,318,6,7,3];
  const b = [-3488,1,1566,-1,0,7.45,553,9,9.2,2.9];
  const first = render([a]), second = render([b]), batch = render([a,b]);
  assert.deepEqual(batch.p,first.p.concat(second.p));
  assert.deepEqual(batch.c,first.c.concat(second.c));
  assert.deepEqual(batch.ix,first.ix.concat(second.ix.map(i=>i+first.p.length/3)));
  const shifted = render([b],-3000,1000);
  assert.deepEqual(shifted.ix,second.ix);
  assert.deepEqual(shifted.c,second.c);
  for (let i=0;i<second.p.length;i++) {
    assert.ok(Math.abs(shifted.p[i]-second.p[i]-[-500,0,500][i%3])<1e-8);
  }
  const linear = (v:number) => Math.round(255*((v/255+.055)/1.055)**2.4);
  assert.deepEqual(first.c.slice(0,3),[0x88,0x7f,0x73].map(linear));
  const forms = new Set<number>(), finishes = new Set<string>();
  for (let seed=0;seed<48;seed++) {
    const {ix,c} = render([[...a.slice(0,6),seed,6+(seed%8),7,3]]);
    forms.add(ix.length);
    finishes.add(c.join(','));
  }
  assert.ok(forms.size>10 && finishes.size>30);
});
