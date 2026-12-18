// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DriveSession } from '../src/lib/world/drive-session';
import type { ColliderTile } from '../src/lib/world/drive-protocol';
import { SpatialChunkColliderRegistry } from '../src/lib/sim/f12026-car/SpatialChunkColliderRegistry';
import { createGroundHit, TrackColliderQuery } from '../src/lib/sim/f12026-car/TrackColliderQuery';
import { VehiclePhysics } from '../src/lib/sim/f12026-car/VehiclePhysics';
import { BufferGeometry, BufferAttribute, Mesh } from 'three';

function plane(h = 0) {
  return new Float32Array([0,h,0, 0,h,500, 500,h,500, 0,h,0, 500,h,500, 500,h,0]);
}
function tile(x = 0, z = 0, h = 0): ColliderTile {
  return {
    id: 'tile_' + x/500 + '_' + z/500, x, z,
    roads: [{ triangles: plane(h), surface: 'road', grip: 0.92 }],
    walls: new Float32Array([0,0,2, 7,0,2, 0,2,2, 0,2,2, 7,0,2, 7,2,2]),
  };
}
test('single-GLB query and a single chunk produce identical contact hits', () => {
  const m = new Mesh(new BufferGeometry().setAttribute('position', new BufferAttribute(plane(), 3)));
  m.name = 'Track_Collider_Road';
  m.userData = { surface: 'road', grip: 0.92 };
  const circuit = TrackColliderQuery.fromTrackRoot(m);
  const r = new SpatialChunkColliderRegistry();
  r.install(tile());
  const a = createGroundHit(), b = createGroundHit();
  for (const [x,z] of [[0,0],[0.01,4],[233,333],[499.999,499.9]]) {
    assert.equal(r.query(x,z,1,a), true);
    assert.equal(circuit.query(x,z,1,b), true);
    assert.deepEqual(a,b);
  }
  assert.equal(r.query(500,499.9,1,a), true);
});

test('probeY and layer tags distinguish elevated bridge, road paint, grass and walls', () => {
  const r = new SpatialChunkColliderRegistry(), t = tile(-500, -500, 1);
  t.roads.push({ surface:'road', grip:1, triangles:plane(7) },
    { surface:'pitlane', grip:0.74, triangles:plane(1.01), structural:false },
    { surface:'grass', grip:0.58, triangles:plane(-1) });
  r.install(t);
  const hit = createGroundHit();
  assert.ok(r.query(-1,-8,8,hit));
  assert.equal(hit.height,7);
  assert.ok(r.queryBase(-1,-8,2,hit));
  assert.equal(hit.grip,0.74);
  assert.equal(hit.surface,'pitlane');
  assert.ok(r.query(-1,-8,0,hit));
  assert.equal(hit.surface,'grass');
  assert.ok(!r.query(-1,-8,-2,hit));
  const ids = new Int32Array(4);
  assert.equal(r.near(-499,-497,2,ids),1);
  assert.deepEqual([...r.segments],[-500,-498,-493,-498,0,2]);
  r.unload(t.id);
  assert.equal(r.near(-499,-497,2,ids),0);
  assert.equal(r.segments.length,0);
});

test('seam patches, negative indices, atomic replacement and diagonal coverage', () => {
  const r = new SpatialChunkColliderRegistry();
  r.install(tile(-500,-500,1)); r.install(tile(0,-500,2)); r.install(tile(-500,0,3));
  assert.equal(r.covers(1,1),false);
  r.install(tile(0,0,4));
  assert.equal(r.covers(1,1),true);
  const hits = Array.from({length:5},createGroundHit);
  assert.equal(r.queryMany([-1,1,-1,1,0],[-1,-1,1,1,0],5,8,hits),31);
  assert.deepEqual(hits.map(h => h.height),[1,2,3,4,4]);
  assert.equal(r.queryMany([1,2],[1,2],2,8,hits),3);
  assert.deepEqual(hits.slice(0,2).map(h => h.height),[4,4]);
  assert.throws(() => r.install({...tile(), walls: new Float32Array([0])}));
  assert.ok(r.query(1,1,8,hits[0]));
  assert.equal(hits[0].height,4);
  r.install(tile(0,0,6));
  assert.ok(r.query(1,1,8,hits[0]));
  assert.equal(hits[0].height,6);
  r.unload('tile_0_0');
  assert.ok(!r.query(1,1,8,hits[0]));
  assert.ok(!r.covers(-1,-1));
});

test('both native rigid bodies run 500 ticks/s, four substeps each, independent of render rate', () => {
  assert.equal(VehiclePhysics.FIXED_DT,0.002);
  assert.equal(VehiclePhysics.SUBSTEPS,4);
  for (const car of ['road','gt3'] as const) {
    const runs = [30,60,90,120].map(fps => {
      const s = new DriveSession();
      s.command({type:'init',car,spawn:{x:200,y:0,z:250,heading:Math.PI / 2}});
      s.advance(50);
      assert.equal(s.snapshot()?.tick,0);
      s.command({type:'tile',...tile()});
      s.command({type:'controls',steer:0,throttle:1,brake:0});
      for (let i=0;i<2*fps;i++) s.advance(1000/fps);
      const state = s.snapshot()!;
      assert.equal(state.tick,1000);
      assert.equal(state.waiting,false);
      assert.ok(state.x > 202 && state.speedKmh > 5 && state.rpm > 0);
      assert.ok(Math.abs(state.z - 250) < 1);
      s.command({type:'pause',paused:true});
      s.advance(100);
      assert.deepEqual(s.snapshot(),state);
      return state;
    });
    for (const run of runs) assert.deepEqual(run,runs[0]);
  }
});

test('stopped car can reverse; reset selects the intended deck below a bridge', () => {
  const s = new DriveSession(), t = tile();
  t.roads.push({ surface:'road', triangles:plane(7) });
  s.command({type:'tile',...t});
  s.command({type:'init',car:'road',spawn:{x:200,y:0,z:200,heading:0}});
  s.command({type:'controls',steer:0,throttle:0,brake:1});
  for (let i=0;i<25;i++) s.advance(100);
  const state = s.snapshot()!;
  assert.equal(state.gear,-1);
  assert.ok(state.z>201 && Math.abs(state.y)<0.5);
  s.command({type:'reset',spawn:{x:200,y:7,z:200,heading:0}});
  s.advance(20);
  assert.ok(Math.abs(s.snapshot()!.y - 7)<0.5);
});

test('contact counters distinguish terrain fallback and a missed bridge deck between IPC samples', () => {
  const s = new DriveSession();
  const spawn = { x: 200, y: 0, z: 250, heading: Math.PI / 2 };
  s.command({ type: 'tile', ...tile() });
  s.command({ type: 'init', car: 'road', spawn });
  s.advance(20);
  const grass = tile();
  grass.roads[0].surface = 'grass';
  s.command({ type: 'tile', ...grass });
  s.advance(4);
  // A ray can still hit a road 15 m below the car, but the tyre has no load.
  s.command({ type: 'tile', ...tile(0, 0, -15) });
  s.advance(6);
  const state = s.snapshot()!;
  assert.equal(state.nonRoadTicks, 2);
  assert.equal(state.lostContactTicks, 3);
  assert.equal(state.groundedWheels, 0);
  s.command({ type: 'tile', ...tile() });
  s.command({ type: 'reset', spawn });
  s.advance(20);
  const reset = s.snapshot()!;
  assert.equal(reset.groundedWheels, 4);
  assert.equal(reset.nonRoadTicks, 0);
  assert.equal(reset.lostContactTicks, 0);
});

test('casual free roam launches faster without changing trial engines, and keyboard taps turn and release', () => {
  for (const car of ['road', 'gt3'] as const) {
    const run = (mode: 'trial' | 'roam', direction: number) => {
      const session = new DriveSession();
      session.command({type: 'tile', ...tile()});
      session.command({type: 'init', car, mode, assist: 'casual', spawn: {x: 200, y: 0, z: 250, heading: 0}});
      const drive = (steer: number) =>
        session.command({type: 'controls', source: 'keyboard', throttle: 1, brake: 0, steer});
      drive(0);
      for (let i = 0; i < 20; i++) session.advance(100);
      const speed = session.snapshot()!.speedKmh;
      for (let i = 0; i < 5; i++) session.advance(100);
      drive(direction);
      session.advance(100);
      const turn = session.snapshot()!.steer * direction;
      drive(0);
      for (let i = 0; i < 3; i++) session.advance(100);
      assert.ok(turn > (car === 'gt3' ? 0.06 : 0.1), 'short tap should register');
      assert.ok(Math.abs(session.snapshot()!.steer) < 0.04, 'released steering should centre');
      return speed;
    };
    const before = run('trial', 1);
    assert.ok(run('roam', -1) > before + 1);
    assert.equal(run('trial', 1), before);
  }
});

test('pausing clears a partial reverse request and holding S again selects reverse', () => {
  const session = new DriveSession();
  session.command({type: 'tile', ...tile()});
  session.command({type: 'init', car: 'road', spawn: {x: 200, y: 0, z: 250, heading: 0}});
  const brake = () => session.command({type: 'controls', source: 'keyboard', steer: 0, throttle: 0, brake: 1});
  brake();
  session.advance(100);
  session.command({type: 'pause', paused: true});
  session.command({type: 'pause', paused: false});
  brake();
  session.advance(100);
  session.advance(50);
  assert.equal(session.snapshot()!.gear, 1);
  session.advance(100);
  assert.equal(session.snapshot()!.gear, -1);
});
