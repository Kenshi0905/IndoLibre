// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TimeTrial } from '../src/lib/world/time-trial';

const points = [[0,0,0],[100,0,0],[100,0,100],[0,0,100]];
const track = {
  metadata:{lengthMeters:400}, checkpoints:[{s:0},{s:96},{s:199},{s:304}],
  samples:points.map((p,i)=>({p,s:i*100,w:12})),
};

function pose(s:number, tick:number) {
  const d=(s+400)%400, i=Math.floor(d/100), f=d/100-i;
  const a=points[i], b=points[(i+1)%4];
  return { x:a[0]+(b[0]-a[0])*f, y:0, z:a[2]+(b[2]-a[2])*f, tick, waiting:false };
}

test('interpolates ordered gates across the seam and keeps only valid lap times', () => {
  const t=new TimeTrial(track);
  t.update(pose(-5,0));
  let r=t.update(pose(5,100));
  assert.equal(r.status,'running');
  assert.equal(r.elapsedMs,100);
  for(let i=2;i<=41;i++) r=t.update(pose(10*i-5,i*100));
  assert.equal(r.bestMs,8000);
  assert.equal(r.lastMs,8000);
  assert.equal(r.elapsedMs,100);
  assert.equal(r.lap,2);
  assert.equal(r.total,3);
  assert.equal(r.checkpoints,0);
  r=t.update({...pose(15,4200),z:8});
  assert.equal(r.status,'invalid');
  for(let i=43;i<=81;i++) r=t.update(pose(10*i-5,i*100));
  assert.equal(r.status,'running');
  assert.equal(r.bestMs,8000);
  t.reset();
  r=t.update(pose(120,0));
  assert.equal(r.status,'ready');
  assert.equal(r.bestMs,8000);
});

test('start at rest, wait, roll backwards, jump and vertical shortcuts', () => {
  for (const next of [pose(5,300),pose(120,201),{...pose(25,300),y:5}]) {
    const t=new TimeTrial(track);
    t.update(pose(0,0));
    t.update(pose(10,100));
    const r=t.update(pose(20,200));
    assert.equal(r.elapsedMs,400);
    assert.deepEqual(t.update({...pose(20,200),waiting:true}),r);
    const bad=t.update(next);
    assert.equal(bad.status,'invalid');
    assert.ok(bad.reason);
    assert.equal(bad.bestMs,null);
  }
});

test('rejects reversed checkpoint metadata, unordered samples and sprints', () => {
  assert.throws(()=>new TimeTrial({...track,checkpoints:[{s:80},{s:20}]}));
  assert.throws(()=>new TimeTrial({...track,samples:track.samples.slice().reverse()}));
  assert.throws(()=>new TimeTrial({...track,metadata:{lengthMeters:400,pointToPoint:{}}}));
});
