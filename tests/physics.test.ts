// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DriveSession } from '../src/lib/world/drive-session';
import { DriveInput } from '../src/lib/world/drive-input';
import { DriveProfile } from '../src/lib/world/drive-profile';
import type { ColliderTile } from '../src/lib/world/drive-protocol';
import { SpatialChunkColliderRegistry } from '../src/lib/sim/f12026-car/SpatialChunkColliderRegistry';
import { createGroundHit, TrackColliderQuery } from '../src/lib/sim/f12026-car/TrackColliderQuery';
import { VehiclePhysics } from '../src/lib/sim/f12026-car/VehiclePhysics';
import { BufferGeometry, BufferAttribute, Mesh, Quaternion, Vector3 } from 'three';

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

test('worker diagnostics distinguish tick overruns, scheduling delays, coverage and pauses', () => {
  const p = new DriveProfile();
  for (let i = 1; i <= 100; ++i) p.tick(i / 100, 2);
  p.tick(2, 2);
  p.tick(2.01, 2);
  p.wake(4, 0);
  p.wake(12.25, 0);
  const timing = p.snapshot();
  assert.equal(timing.tickP95Ms, 0.97);
  assert.equal(timing.tickP99Ms, 2);
  assert.equal(timing.missedDeadlines, 1);
  assert.equal(timing.missedWakes, 2);
  assert.equal(timing.jitterMeanMs, 4.125);
  assert.equal(timing.jitterP95Ms, 8.25);
  assert.equal(timing.droppedMs, 0);

  const s = new DriveSession();
  const spawn = { x: 200, y: 0, z: 250, heading: Math.PI / 2 };
  s.command({ type: 'init', car: 'road', spawn, diagnostics: true });
  s.advance(6);
  s.command({ type: 'tile', ...tile() });
  s.advance(3);
  s.advance(120);
  s.advance(1.5);
  s.command({ type: 'pause', paused: true });
  s.advance(500);
  const state = s.snapshot()!;
  const profile = state.timing!;
  assert.equal(profile.ticks, 51);
  assert.equal(profile.ticks, state.tick);
  assert.equal(profile.wakes, 4);
  assert.equal(profile.tileInstalls, 1);
  assert.equal(profile.elapsedMs, 130.5);
  assert.equal(profile.waitingMs, 6);
  assert.equal(profile.droppedMs, 21);
  assert.equal(profile.pauseRemainderMs, 1.5);
  assert.ok(Object.values(profile).every(n => Number.isFinite(n) && n >= 0));
  s.command({ type: 'reset' });
  assert.ok(Object.values(s.snapshot()!.timing!).every(n => n === 0));
  s.command({ type: 'init', car: 'gt3', spawn });
  assert.ok(!('timing' in s.snapshot()!));
});

test('profiling leaves both cars identical through acceleration, steering and braking', () => {
  for (const car of ['road', 'gt3'] as const) {
    const replays = [false, true].map(diagnostics => {
      const session = new DriveSession();
      session.command({ type: 'tile', ...tile() });
      session.command({ type: 'init', car, diagnostics, spawn: { x: 200, y: 0, z: 250, heading: 0 } });
      return [[1, 0, 0], [0.7, 0, 0.05], [0, 0.4, -0.025]].map(([throttle, brake, steer]) => {
        session.command({ type: 'controls', throttle, brake, steer });
        for (let i = 0; i < 40; i++) {
          for (const ms of (diagnostics ? [2, 6, 3, 14] : [25])) session.advance(ms);
        }
        const { timing, ...pose } = session.snapshot()!;
        if (diagnostics) assert.equal(timing?.ticks, pose.tick);
        else assert.equal(timing, undefined);
        assert.equal(pose.lostContactTicks, 0);
        return pose;
      });
    });
    assert.deepEqual(replays[0], replays[1]);
  }
});

test('cold worker placement waits for coverage and never consumes the first live tick', () => {
  const session = new DriveSession();
  const spawn = { x: 200, y: 0, z: 250, heading: 0 };
  session.command({ type: 'init', car: 'road', spawn, diagnostics: true });
  assert.ok(!session.prepare());
  session.advance(1);
  session.command({ type: 'tile', ...tile() });
  assert.ok(session.prepare());
  assert.ok(!session.prepare());
  const ready = session.snapshot()!;
  assert.equal(ready.tick, 0);
  assert.equal(ready.timing?.waitingMs, 1);
  assert.equal(ready.timing?.droppedMs, 0);
  session.advance(4);
  assert.equal(session.snapshot()!.tick, 2);
  session.command({ type: 'pause', paused: true });
  session.command({ type: 'reset' });
  assert.ok(!session.prepare());
  session.command({ type: 'pause', paused: false });
  assert.ok(session.prepare());
  session.advance(120);
  assert.equal(session.snapshot()!.timing?.droppedMs, 20);
});

test('priming the drivetrain leaves the initial state and subsequent inputs untouched', () => {
  for (const car of ['gt3','road'] as const) {
    const states = [false,true].map(prime => {
      const session = new DriveSession();
      session.command({ type:'init', car, mode:'roam', spawn:{x:200,y:0,z:250,heading:0} });
      session.command({ type:'tile', ...tile() });
      assert.ok(session.prepare(prime));
      const first = session.snapshot();
      session.command({type:'controls', source:'pad', throttle:.48, steer:-.03, brake:0});
      session.advance(100);
      return [first, session.snapshot()];
    });
    assert.deepEqual(states[0], states[1]);
  }
});

test('touch and keyboard releases are independent and unchanged frames send no messages', () => {
  const messages: number[][] = [];
  const input = new DriveInput(c => messages.push([c.throttle, c.brake, c.steer]));
  input.press('KeyW', true, true);
  input.update(0);
  input.press('KeyW', true);
  input.press('KeyW', false, true);
  for (let i = 0; i < 120; i++) input.update(0);
  assert.deepEqual(messages, [[1, 0, 0]]);
  input.steer(-.65);
  input.update(0);
  input.press('KeyW', false);
  input.press('KeyS', true, true);
  input.update(0);
  input.clear();
  input.update(0);
  assert.deepEqual(messages.slice(1), [[1, 0, -.65], [0, 1, -.65], [0, 0, 0]]);
});

test('only casual roam gains launch torque and short steering taps turn and centre both cars', () => {
  for (const car of ['road', 'gt3'] as const) {
    const start = (mode: 'trial' | 'roam' | undefined, assist: 'casual' | 'standard') => {
      const session = new DriveSession();
      session.command({ type: 'tile', ...tile() });
      session.command({ type: 'init', car, mode, assist, spawn: { x: 200, y: 0, z: 250, heading: 0 } });
      const drive = (steer: number) =>
        session.command({ type: 'controls', source: 'keyboard', throttle: 1, brake: 0, steer });
      drive(0);
      for (let i = 0; i < 20; i++) session.advance(100);
      const speed = session.snapshot()!.speedKmh;
      if (mode === 'roam' && assist === 'casual') {
        for (let i = 0; i < 5; i++) session.advance(100);
        drive(1);
        session.advance(100);
        const p = session.snapshot()!;
        assert.ok(p.steer > (car === 'gt3' ? .06 : .1));
        const [rf, lf, rr] = p.wheels!;
        assert.ok(rf[1] < lf[1] && lf[1] < 0, 'the inside wheel turns more');
        assert.notEqual(rf[0], rr[0], 'front and rear wheels spin independently');
        // Transform the tyre bottoms back into world space using the two
        // GLBs' actual axle centres. All four must still meet the flat road.
        const q = new Quaternion().fromArray(p.quaternion);
        const halfTracks = car === 'road' ? [.714, .716] : [.850, .845];
        const halfBase = car === 'road' ? 1.23 : 1.35;
        p.wheels!.forEach(([, , y], i) => {
          const x = halfTracks[i >> 1] * (i % 2 ? -1 : 1);
          const contact = new Vector3(x, y, i < 2 ? -halfBase : halfBase).applyQuaternion(q);
          assert.ok(Math.abs(contact.y + p.y) < .0001, 'tyre stays seated during pitch and roll');
        });
        drive(0);
        for (let i = 0; i < 3; i++) session.advance(100);
        assert.ok(Math.abs(session.snapshot()!.steer) < .04);
      }
      return speed;
    };
    const baseline = start(undefined, 'casual');
    assert.ok(start('roam', 'casual') > baseline + 1);
    assert.equal(start('trial', 'casual'), baseline);
    assert.equal(start('roam', 'standard'), start('trial', 'standard'));
  }
});

test('free-roam spawn and stationary handbrake hold a 4% hill, releasing for a normal launch', () => {
  for (const car of ['gt3', 'road'] as const) {
    const session = new DriveSession();
    const slope = tile();
    const vertices = slope.roads[0].triangles;
    for (let i = 0; i < vertices.length; i += 3) vertices[i + 1] = (250 - vertices[i + 2]) * .04;
    session.command({ type: 'tile', ...slope });
    session.command({ type: 'init', mode: 'roam', car, assist: 'casual', spawn: { x: 250, y: 0, z: 250, heading: 0 } });
    const run = (steps: number) => {
      for (let i = 0; i < steps; i++) session.advance(100);
      return session.snapshot()!;
    };
    const initial = run(1);
    const parked = (steps: number) => {
      const p = run(steps);
      assert.equal(p.groundedWheels, 4);
      assert.equal(p.lostContactTicks, 0);
      assert.equal(p.gear, 1);
      assert.ok(Math.hypot(p.x - initial.x, p.z - initial.z) < .01 && p.speedKmh < .01);
    };
    session.command({ type: 'pause', paused: true });
    session.command({ type: 'pause', paused: false });
    parked(49);
    // A brief brake tap releases the spawn hold without selecting reverse.
    session.command({ type: 'controls', throttle: 0, brake: .5, steer: 0 });
    run(1);
    session.command({ type: 'controls', throttle: 0, brake: 0, steer: 0, handbrake: 1 });
    parked(20);
    if (car === 'gt3') {
      // The GT3 has no native parking brake. Pressing W before releasing
      // Space must clear the extra service brake even on an incline.
      session.command({ type: 'controls', throttle: 1, brake: 0, steer: 0, handbrake: 1 });
      assert.ok(run(10).speedKmh > 5);
    }
    session.command({ type: 'controls', throttle: 1, brake: 0, steer: 0 });
    assert.ok(run(20).z < initial.z - 5);
    session.command({ type: 'reset' });
    parked(15);
  }
});

test('reverse requires a continuous stop and clears on pause, including stale controls', () => {
  for (const car of ['road', 'gt3'] as const) {
    const session = new DriveSession();
    session.command({ type: 'tile', ...tile() });
    session.command({ type: 'init', car, mode: 'roam', spawn: { x: 200, y: 0, z: 250, heading: 0 } });
    const brake = () => session.command({ type: 'controls', source: 'keyboard', steer: 0, throttle: 0, brake: 1 });
    brake();
    session.advance(100);
    session.command({ type: 'pause', paused: true });
    brake();
    session.command({ type: 'pause', paused: false });
    session.advance(100);
    brake();
    session.advance(100);
    session.advance(98);
    assert.equal(session.snapshot()!.gear, 1);
    session.advance(2);
    assert.equal(session.snapshot()!.gear, -1);
    for (let i = 0; i < 15; i++) session.advance(100);
    assert.ok(session.snapshot()!.z > 250.1);
    session.command({ type: 'controls', steer: 0, throttle: 1, brake: 0 });
    for (let i = 0; i < 20; i++) session.advance(100);
    assert.ok(session.snapshot()!.gear > 0);
  }
});
