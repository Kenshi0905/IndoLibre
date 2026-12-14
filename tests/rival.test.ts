// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { Scene } from 'three';
import { createRival, type RivalLap } from '../src/lib/world/rival';
import { TimeTrial } from '../src/lib/world/time-trial';

for (const id of ['cuttack_city', 'cuttack_ring']) {
  const folder = '/tracks/' + id + '/';
  test(id + ' recorded opponents cross every gate and follow the rebased scene clock', async t => {
    if (!existsSync('public' + folder + 'rivals.json')) return t.skip('Run scripts/circuits/build-rivals.ts first');
    const read = (name:string) => JSON.parse(readFileSync('public' + folder + name,'utf8'));
    const raw = read('track_data.json'), data = read('rivals.json');
    assert.equal(data.track,id);
    assert.equal(data.source,'LibreCorsa aiAutopilot');
    const previous = globalThis.fetch;
    globalThis.fetch = async path => {
      const url = String(path);
      assert.ok([folder+'rivals.json','/cars/liana/model/liana.glb','/cars/lc-gt3/model/lc-gt3.glb'].includes(url));
      return new Response(Uint8Array.from(readFileSync('public'+url)));
    };
    try {
      for (const car of ['road','gt3'] as const) {
        const lap: RivalLap = data[car], trial = new TimeTrial(raw);
        const [x,y,z] = raw.samples.at(-1).p;
        trial.update({x,y,z,tick:0,waiting:false});
        for (const [ms,px,py,pz] of lap.frames) {
          const r = trial.update({x:px/100,y:py/100,z:pz/100,tick:100 + ms/2,waiting:false});
          assert.notEqual(r.status,'invalid',r.reason + ' on ' + id + ' at ' + ms);
          if (ms === lap.lapMs) {
            assert.ok(r.lastMs !== null && Math.abs(r.lastMs-lap.lapMs) < 30, JSON.stringify(r));
          }
        }
        const scene = new Scene(), ctrl = new AbortController();
        const rival = await createRival(scene,folder,car,ctrl.signal);
        assert.equal(rival.lapMs,lap.lapMs);
        const rig = scene.children[0];
        assert.ok(!rig.visible);
        const a = lap.frames[10], b = lap.frames[11];
        rival.update((a[0]+b[0])/2,{x:2000,y:0,z:-500});
        assert.ok(rig.visible);
        assert.ok(Math.abs(rig.position.x - (a[1]+b[1])/200 + 2000)<1e-7);
        assert.ok(Math.abs(rig.position.z - (a[3]+b[3])/200 - 500)<1e-7);
        assert.ok(Math.abs(rig.quaternion.length()-1)<1e-6);
        rival.update(lap.lapMs+1,{x:0,y:0,z:0});
        assert.ok(!rig.visible);
        ctrl.abort();
        rival.dispose();
        assert.equal(scene.children.length,0);
      }
    } finally {
      globalThis.fetch = previous;
    }
  });
}
