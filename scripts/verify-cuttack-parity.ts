// SPDX-License-Identifier: AGPL-3.0-or-later
// Run from a prepared checkout. Match identities and measured geometry, never just totals.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { assess, limits, pins, pathFor } from './verify/city-browser.mjs';

type Row = Record<string, any>;
const args = new Set(process.argv.slice(2));
const assets = process.env.INDOLIBRE_ASSETS_DIR ?? resolve('IndoLibre-Assets');
if (!existsSync('manifest/cuttack-ground-truth.json') && existsSync(join(assets,'build/manifest/cuttack-ground-truth.json')))
  process.chdir(join(assets,'build'));
const city = 'dist/world/cuttack';
const proof = 'manifest';
const sha = (file:string) => createHash('sha256').update(readFileSync(file)).digest('hex');
const json = (file:string) => JSON.parse(readFileSync(file,'utf8'));
function check(script:string, ...params:string[]) {
  const result=spawnSync(process.execPath,[script,...params],{encoding:'utf8',maxBuffer:12<<20});
  if (result.error) throw result.error;
  assert.equal(result.status,0,script+' rejected the release\n'+result.stderr.slice(-1800));
}
function match(label:string,expected:string[],actual:string[]) {
  const want=new Set(expected), found=new Set(actual);
  const missing=expected.filter(k=>!found.has(k)), extra=actual.filter(k=>!want.has(k));
  const total = want.size+extra.length;
  const n = want.size-missing.length;
  const valid=missing.length===0 && extra.length===0 && actual.length===found.size;
  const value = valid?100:Math.min(99.99,Math.floor(n*10000/Math.max(1,total))/100);
  assert.ok(valid,label+' '+value.toFixed(2)+'%  missing '+missing.slice(0,12)+' extra '+extra.slice(0,12));
  return {matched:n,total,percent:value};
}
function browser(m:Row,graph:Row) {
  const capture=json(proof+'/browser.json');
  const failures = capture.runs.filter((run:Row)=>!run.passed)
    .map((run:Row)=>run.id+' '+run.errors.join(', '));
  assert.ok(capture.passed && capture.full && capture.traffic && capture.runs.length===pins.length && pins.length>=10,
    'Expected every route to pass in one complete run. '+failures.join(' | '));
  assert.deepEqual(capture.errors,[]);
  assert.deepEqual(capture.limits,limits);
  assert.equal(capture.quality,'medium');
  assert.deepEqual(capture.viewport,{width:1280,height:720});
  assert.equal(capture.graphSha256,m.roadGraphSha256);
  assert.equal(capture.manifestSha256,sha(city+'/world_manifest.json'));
  for (const [key,file] of [['script','sim'],['worker','drive'],['tileWorker','tile-worker']]) {
    assert.equal(capture[key+'Sha256'],sha('dist/_next/static/'+file+'.js'),'Stale '+file+' capture');
  }
  return pins.map(([id,name,way],index)=>{
    const row=capture.runs[index];
    assert.ok(row.passed && row.id===id && row.name===name && row.way===way);
    assert.deepEqual(row.errors,[]);
    const rawPath=proof+'/browser/'+id+'.json';
    assert.equal(sha(rawPath),row.telemetrySha256);
    assert.equal(sha(proof+'/browser/'+id+'.png'),row.screenshotSha256);
    assert.ok(row.blackRatio<.08 && row.whiteRatio<.8 && row.contrast>12);
    const raw=json(rawPath);
    assert.deepEqual(raw.route,pathFor(graph,pins[index] as [string,string,string,number,number,number],index));
    assert.equal(raw.route.id,id);
    assert.equal(raw.route.way,way);
    assert.deepEqual(raw.errors,[]);
    assert.ok(raw.mounted.length>0);
    for(const key of raw.mounted) {
      const [tile,kind]=key.split('/');
      const path=m.tiles[tile]?.[kind];
      assert.ok(path && raw.fetchedAssets.includes('/world/cuttack/'+path),id+' missing '+key);
    }
    const result:Row={errors:[]};
    assess(result,raw);
    assert.deepEqual(result.errors,[],String(id));
    assert.ok(result.durationMs>=limits.durationMs);
    for(const key of ['frames','fps','peakDraws','peakTriangles','physicsHz','peakHeapBytes','p95Ms'])
      assert.equal(result[key],row[key]);
    return {id, fps:result.fps, p95Ms:result.p95Ms, draws:result.peakDraws,
      triangles:result.peakTriangles, heapBytes:result.peakHeapBytes, physicsHz:result.physicsHz};
  });
}
function verify() {
  const truth=json(proof+'/cuttack-ground-truth.json'), independent=json(proof+'/osm-audit.json');
  const m=json(city+'/world_manifest.json'), g=json(city+'/road_graph.json');
  const status=json(proof+'/tile-build-status.json');
  assert.ok(truth.tiles.length && truth.tileSizeM===500 && truth.counts.roads && truth.counts.pois);
  assert.equal(truth.source.sha256,sha('data/'+truth.source.file));
  assert.equal(truth.cropSha256,sha('data/cuttack.osm.json'));
  assert.equal(truth.demSha256,sha('data/N20E085.hgt'));
  assert.equal(m.sha256.osm,truth.cropSha256);
  assert.equal(m.sha256.dem,truth.demSha256);
  assert.equal(m.roadGraphSha256,sha(city+'/road_graph.json'));
  assert.equal(status.graphSha256,m.roadGraphSha256);
  assert.equal(independent.pbfSha256,truth.source.sha256);
  assert.deepEqual(independent.problems,{});
  assert.deepEqual(independent.bounds,truth.bounds);
  assert.equal(independent.highwayWays,truth.counts.roads);
  assert.equal(independent.buildingWays+independent.buildingRelations,truth.counts.buildings);
  assert.equal(independent.greenAreas,truth.counts.green);
  assert.equal(independent.treeNodes+independent.treeRows,truth.counts.trees);
  assert.deepEqual(g.inventoryCounts,truth.counts);
  assert.deepEqual(g.mappedPois,Object.values(truth.pois));
  const buildings:Row[]=g.features.filter((a:Row)=>a.kind==='building');
  const osm=buildings.filter(f=>!f.source||f.source==='osm');
  const roads=new Map<string,Row>(Object.entries(g.roadWayTags));
  for(const row of g.nonDrivableWays) roads.set(row.way,row.tags);
  match('graph road IDs',Object.keys(truth.roads),[...roads.keys()]);
  for(const [id,tags] of roads) assert.deepEqual(tags,truth.roads[id].tags,id);
  const buildingParity=match('building IDs',Object.keys(truth.buildings),osm.map(f=>f.id));
  for(const building of osm) {
    const source=truth.buildings[building.id];
    assert.deepEqual(building.tags,source.tags);
    const h=Number(source.tags.height), levels=Number(source.tags['building:levels']);
    if(h>0 || levels>0) assert.ok(Math.abs(building.height-(h>0?h:3.2*levels))<.006,building.id+' height');
  }
  match('tile status',truth.tiles,Object.keys(status.tiles));
  for(const key of truth.tiles) assert.equal(status.tiles[key],'compiled',key);
  const coverage=match('tiles',truth.tiles,Object.keys(m.tiles));
  // Always decode the shipped files, including every meshopt stream and
  // collider, before accepting a previous browser recording.
  const out=proof+'/decoded.json';
  check('scripts/world/audit_tiles.mjs',city,'--real','--json',out);
  const audit=json(out);
  assert.equal(audit.glbs,4*truth.tiles.length);
  assert.equal(audit.extraGlbs,0);
  assert.equal(audit.diskBytes,audit.totalBytes);
  assert.equal(audit.scenery.buildings.checked,buildings.length);
  assert.equal(audit.scenery.buildings.grounded,buildings.filter(f=>f.buildingType!=='roof'||f.roofShape!=='flat').length);
  assert.equal(audit.checkedProbes.roadMidpoints+audit.checkedProbes.bridgeMidpoints,g.edges.length);
  const data=audit.entityIds;
  const road=match('road meshes',Object.keys(truth.roads),data.roads);
  const poi=match('POI meshes',Object.keys(truth.pois),data.pois);
  const water=match('water meshes',Object.keys(truth.water),data.water);
  const green=match('green meshes',Object.keys(truth.green),data.green);
  for(const key of ['Landmark_Fort','Landmark_Stadium','Landmark_Netaji','Landmark_SCB','Landmark_Ravenshaw',
                    'Landmark_HighCourt','Landmark_Badambadi','Barrage_Gantry','Landmark_Chandi'])
    assert.ok(Object.keys(audit.lod0TileCounts).some(k=>k.startsWith(key)),key+' geometry missing');
  const results={road,building:buildingParity,poi,coverage,water,green,
    otherFootprints:buildings.length-osm.length,source:truth.source,graphSha256:m.roadGraphSha256,
    glbsSha256:audit.glbsSha256,drives:[] as Row[],passed:false};
  for(const [label,value] of Object.entries({ROAD_PARITY:road,BUILDING_PARITY:buildingParity,SHOP_AND_POI_PARITY:poi,TILE_COVERAGE:coverage}))
    console.log(label+': '+value.percent.toFixed(2)+'%');
  console.log('Tiles verified: '+coverage.total+' (0 failed, 0 empty, 0 uncompiled)');
  if(args.has('--browser')) check('scripts/verify/city-browser.mjs','--dist','dist','--report',proof+'/browser.json');
  results.drives=browser(m,g);
  results.passed=true;
  writeFileSync(proof+'/parity.json',JSON.stringify(results,null,2)+'\n');
  console.log('BROWSER_BUDGET_PASS: TRUE');
}
try { verify(); }
catch(error) {
  console.error(error);
  writeFileSync(proof+'/parity.json', JSON.stringify({passed:false,error:String(error)},null,2)+'\n');
  console.log('BROWSER_BUDGET_PASS: FALSE');
  process.exitCode=1;
}
