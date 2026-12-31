// SPDX-License-Identifier: AGPL-3.0-or-later
import {readFileSync as read,statSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {strict as assert} from 'node:assert';
import {getFile,dist,port} from '../cda.mjs';
process.chdir(fileURLToPath(new URL('../',import.meta.url)));
const json=f=>JSON.parse(read(f,'utf8').replace(/^\uFEFF/,''));
const routes=json('routes.json'),plan=json('layout.json'),catalog=json('assets/index.json');
const pilot=json('../tonpe-km/sites.json'),base=json('../src/lib/world/cda-plan.json');
const src=Object.values(base.tiles).map(s=>JSON.parse(s));
const expected=src.flatMap(t=>[...(t.homes||[]),...(t.fronts||[])]).map(t=>t[6]);
assert.equal(catalog.revision,base.revision);
assert.equal(catalog.revision,pilot.revision);
const rows=Object.values(plan.parts).flat().map(([r])=>r);
const frontages=rows.map(r=>r[6]).concat(pilot.replaced.homes,pilot.replaced.fronts);
assert.equal(new Set(frontages).size,frontages.length);
assert.deepEqual(new Set(frontages),new Set(expected));
assert.equal(new Set(catalog.cells.map(r=>r.id)).size,catalog.cells.length);
for(const [k,v] of Object.entries(plan.parts)){
  assert(statSync('zones/'+k+'.blend').size>1e5);
  assert.equal(v.length,catalog.cells.filter(c=>c.id.startsWith(k+'_')).reduce((s,r)=>s+r.objects,0));
}
const host='http://127.0.0.1:'+port;
const index=await (await fetch(host+'/world/index.json')).json();
const options=index.find(x=>x.id==='cuttack').starts;
const locations=await (await fetch(host+'/world/cuttack/world_manifest.json')).json();
for(const route of routes){
  const optionsHere=options.filter(s=>s.key===route.key);
  assert.equal(optionsHere.length,1);
  assert.deepEqual(optionsHere[0].pose,route.spawn);
  assert.deepEqual(locations.landmarks[route.key],route.spawn);
}
const ids=new Set(json('qa/references.json').map(r=>r.sector));
assert.deepEqual(ids,new Set(routes.map(r=>r.sector)));
for(const path of ['/cda/../layout.json','/../cda.mjs','/cda/cells/../atlas.webp'])assert(!getFile(dist,path));
for(const path of ['/','/_next/static/sim.js','/_next/static/geometry.js','/_next/static/tile-worker.js',
  '/cda/index.json','/cda/atlas.webp','/cda/horizon.webp','/cda/paving.webp','/tonpe/tonpe.glb']){
  assert.equal((await fetch(host+path,{method:'HEAD'})).status,200,path);
}
for(const r of catalog.cells){
  const path='/cda/cells/'+r.id+'.bin';
  assert.deepEqual(read(getFile(dist,path)),Buffer.from(await (await fetch(host+path)).arrayBuffer()));
}
console.log('Checked',expected.length,'source sites,',rows.length,'new facades,',routes.length,'spawns,',catalog.cells.length,'served meshes');
