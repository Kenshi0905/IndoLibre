// SPDX-License-Identifier: AGPL-3.0-or-later
/** Bake one clean, non-contact reference lap from each native LibreCorsa driver. */
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { Group, Quaternion, Vector3 } from 'three';
import { loadTrackGeometry } from '../lib/glb-geometry';
import { setActiveTrack, getActiveTrackData, type BuiltTrackData, type RawTrackJson } from '../../src/lib/track-data';
import { createLcGt3Sim } from '../../src/lib/sim/gt3/LcGt3Sim';
import { createSuzukiLianaSim } from '../../src/lib/sim/road/SuzukiLianaSim';
import { TimeTrial } from '../../src/lib/world/time-trial';
import type { RivalFrame, RivalLap } from '../../src/lib/world/rival';

function lap(track: BuiltTrackData, raw: RawTrackJson, root: Group, car: 'road'|'gt3', pace: number): RivalLap {
  const trial = new TimeTrial(raw);
  const sim = car === 'road' ? createSuzukiLianaSim(track, root) : createLcGt3Sim(track, root);
  sim.assistPreset = 'assisted';
  sim.aiAutopilot = true;
  sim.aiAssistedAids = true;
  sim.aiSelfRecovery = false;
  sim.aiPaceScale = pace;
  sim.teleportToDistance(track.totalLengthM - 11.6, 0);
  const centre = (sim.cgToFrontAxleM - sim.cgToRearAxleM) / 2;
  const p = new Vector3(), f = new Vector3(), q = new Quaternion(), halfTurn = new Quaternion(0,1,0,0);
  const frames: RivalFrame[] = [];
  let previous = 0, spin = 0;
  const round = Math.round;
  // Centimetre rounding can put a finish a millimetre before the line. Keep
  // the two boundary poses at full precision for reliable checkpoint replay.
  const save = (ms:number, boundary=false) => {
    const cm = (v:number) => boundary ? v*100 : round(v*100);
    frames.push([ms,cm(p.x),cm(p.y),cm(p.z),
    round(q.x*10000),round(q.y*10000),round(q.z*10000),round(q.w*10000),
    round(sim.steerAngleNorm*1000),round(spin*100),round(sim.telemetry.brake*100)]);
  };
  const timeout = 30 + track.totalLengthM / 8;
  while (sim.simTimeS < timeout) {
    sim.step(0.01, {});
    p.copy(sim.worldPosition).addScaledVector(f.set(0,0,1).applyQuaternion(sim.worldQuaternion), centre);
    q.copy(sim.worldQuaternion).multiply(halfTurn);
    const d = sim.wheelRotationRad - previous;
    spin += Math.atan2(Math.sin(d),Math.cos(d));
    previous = sim.wheelRotationRad;
    const state = trial.update({ x:p.x, y:p.y, z:p.z, tick:round(sim.simTimeS*500), waiting:false });
    if (state.status === 'invalid' || sim.vehicle.telemetry.wallContact || !sim.vehicle.stateIsSane())
      throw new Error((state.reason || 'Wall contact or unstable car') + ' near ' + round(sim.sMeters) + ' m');
    if (state.lastMs !== null) {
      if (frames.length < 2) throw new Error('No complete lap');
      if (frames.at(-1)![0] >= state.lastMs) frames.pop();
      save(state.lastMs,true);
      return { lapMs: state.lastMs, pace, frames };
    }
    if (state.status === 'running' && (!frames.length || state.elapsedMs >= frames[frames.length-1][0] + 80)) {
      save(frames.length ? state.elapsedMs : 0,!frames.length);
    }
  }
  throw new Error('Lap timed out at ' + round(sim.sMeters) + ' m');
}

function build(id: string) {
  if (!/^[a-z0-9_]{1,64}$/.test(id)) throw new Error('Invalid track ID');
  const path = 'public/tracks/' + id + '/';
  const raw = JSON.parse(readFileSync(path + 'track_data.json','utf8')) as RawTrackJson;
  setActiveTrack(id,raw);
  const track = getActiveTrackData();
  const root = loadTrackGeometry(track);
  function run(car:'road'|'gt3') {
    for (const pace of [0.78,0.68,0.58]) {
      try {
        const replay = lap(track,raw,root,car,pace);
        console.log(id,car,pace,replay.lapMs+' ms',replay.frames.length+' frames');
        return replay;
      } catch (error) {
        console.warn(id,car,pace,error instanceof Error ? error.message : error);
      }
    }
    throw new Error(id + ' needs a clean native ' + car + ' lap');
  }
  const data = { version:1, track:id, source:'LibreCorsa aiAutopilot', gt3:run('gt3'), road:run('road') };
  const file = path + 'rivals.json';
  const temporary = file + '.' + process.pid + '.tmp';
  writeFileSync(temporary,JSON.stringify(data)+'\n');
  renameSync(temporary,file);
}
const ids = process.argv.slice(2);
for (const id of ids.length ? ids : ['cuttack_ring','cuttack_city']) build(id);
