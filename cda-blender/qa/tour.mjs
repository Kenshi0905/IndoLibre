// SPDX-License-Identifier: AGPL-3.0-or-later
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
process.chdir(fileURLToPath(new URL('../',import.meta.url)));
const read=f=>JSON.parse(readFileSync(f,'utf8').replace(/^\uFEFF/,''));
const g=read('../public/world/cuttack/road_graph.json');
const report=read('qa/city/report.json'),long=read('qa/smooth/report.json');
const routes=read('routes.json'),refs=read('qa/references.json'),layout=read('layout.json');
const palette=['#b3beb0','#839b85'];
for(const doc of [report,long]){
  assert(doc.finished);
  for(const [path,sha] of Object.entries(doc.files)){
    assert.equal(createHash('sha256').update(readFileSync(path)).digest('hex'),sha,path);
  }
}
const point=node=>[Math.round((node.x+10900)*.2),Math.round((node.z+3690)*.2)];
let roads=['',''];
for(const edge of g.edges){
  const a=g.nodes[edge.a],b=g.nodes[edge.b];
  if(a.x>-2600||a.x<-11000||a.z>-300||a.z<-3850)continue;
  const p=point(a).join(' '),q=point(b).join(' ');
  if(p!==q)roads[+(edge.width>=6)]+='M'+p+'L'+q;
}
const data=routes.map(({sector,spawn,key,name})=>{
  const row=report.runs.find(r=>r.key===key);
  const img='qa/city/'+row.screenshot;
  assert.equal(createHash('sha256').update(readFileSync(img)).digest('hex'),row.screenshotSha256);
  const still='qa/blender-'+key+'.png';
  const c=layout.counts[sector]??{homes:39,fronts:47};
  return {...refs.find(r=>r.sector===sector),key,name,img,still:existsSync(still)?still:null,point:point(spawn),
    homes:c.homes,shops:c.fronts??0,fps:row.fps.toFixed(2),p95:row.p95Ms.toFixed(1),metres:row.longitudinalM.toFixed(0),draws:row.peakDraws};
});
const area=readFileSync('../scripts/world/cda_layout.py','utf8').split('AREA = Polygon(')[1].split('])')[0];
const perimeter=[...area.matchAll(/\((-?\d+),(-?\d+)\)/g)].map(([,x,z])=>point({x:+x,z:+z}).join(',')).join(' ');
assert(perimeter.split(' ').length>16);
const region='<polygon points="'+perimeter+'" fill="#f5f4e4" stroke="#be8c51" stroke-dasharray="8 5" stroke-width="2.5"/>';
const kilometre=routes.find(r=>r.key==='cda18').points.map(([x,z])=>point({x,z}).join(',')).join(' ');
const corridor='<polyline fill="none" points="'+kilometre+'" stroke-width="6" stroke-linecap="round" stroke="#c36530"/>';
const map=region+roads.map((d,i)=>'<path fill="none" stroke="'+palette[i]+'" stroke-width="'+(i?2.7:1.5)+'" d="'+d+'"/>').join('')+corridor;
const html=readFileSync('qa/tour.html','utf8')
 .replace('<!--ROAD_NETWORK-->',()=>map)
 .replace('/*ROUTES*/',()=>JSON.stringify(data))
 .replace('$TOTAL',report.fps.toFixed(2))
 .replace('$KM',long.fps.toFixed(2));
writeFileSync('CDA.html',html);
console.log('Gallery built from',data.length,'drives and',data.filter(d=>d.still).length,'Cycles studies');
