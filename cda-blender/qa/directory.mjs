// SPDX-License-Identifier: AGPL-3.0-or-later
// Offline wayfinding for contributors. Keep the full precision graph for
// routing and round only the display path. Distances stop at a road node.
import {readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
process.chdir(fileURLToPath(new URL('../',import.meta.url)));
const read=p=>readFileSync(p,'utf8').replace(/^\uFEFF/,'');
const json=p=>JSON.parse(read(p));
const base='../';
const {nodes,edges,features}=json(base+'public/world/cuttack/road_graph.json');
const refs=json('qa/references.json'), report=json('qa/places.json');
const pilot=json('../tonpe-km/sites.json'), faces=json('../tonpe-km/src/frontages.json');
const uv=json('assets/uv.json'), starts=json('routes.json');
assert.equal(report.revision,pilot.revision);
const marks=report.baseOsm.records.map(({name,category,point,source,mode})=>
  ({name,point,source,type:'OpenStreetMap',detail:category+' · Mapped '+mode}));
for(const {name,wall,seed,evidence,part,category,offsetM} of report.matches){
  assert(uv['sign'+seed]);
  marks.push({name,point:wall,source:evidence,type:'Listed branch',crop:uv['sign'+seed],
    detail:category+' · '+part+' / '+seed+' · '+offsetM.toFixed(1)+' m from listing. Estimated façade.'});
}
for(const [seed,{name,line,basis,source}] of Object.entries(faces)){
  const [x,,z]=pilot.fronts.find(r=>r[6]===Number(seed));
  marks.push({name:name==='airtel'?'airtel · Xerox':name,point:[x,z],source,
    type:source.includes('map_action=pano')?'Street View':'Listed branch',detail:basis+' · Tonpe / '+seed});
}
const campus=features.find(f=>f.id==='575913553');
const [x,,z]=campus.points[6];
marks.push({name:'Piloo Mody College of Architecture',point:[x,z],type:'Street View',
  detail:'OSM 575913553 · Three levels. Stepped campus frontage and modelled entry canopy.',source:refs.find(r=>r.sector===1).url},
  {name:'Biju Patnaik Park · shelter',point:[-7211.258,-2314.871],type:'Street View',
    detail:'Shelter near the park. Roof, benches and paving interpreted from the reference.',source:refs.find(r=>r.sector===12).url},
  {name:'Dr Tonpe Road · plantation',point:pilot.path[Math.floor(pilot.path.length*.36)].filter((_,i)=>i===0||i===2),
    type:'Street View',detail:'Plantation corridor near sectors 9 and 18. Canopy extent is approximate.',source:refs.find(r=>r.sector===18).url});
const xy=k=>[nodes[k].x,nodes[k].z];
const dist=([a,b],[c,d])=>Math.hypot(a-c,b-d);
const round=([x,z])=>[Math.round(x*10)/10,Math.round(z*10)/10];
const roads=new Map(),adj=new Map();
function connect(a,b,w){
  if(!adj.has(a))adj.set(a,[]);
  adj.get(a).push([b,w]);
}
for(const {a,b,way,width,oneway,surface} of edges){
  const [u,v]=xy(a);
  if(u< -11200||u> -2600||v< -3900||v> -200||surface!=='road')continue;
  const d=dist(xy(a),xy(b));
  if(!d)continue;
  connect(a,b,d);if(!oneway)connect(b,a,d);
  if(!roads.has(width))roads.set(width,[]);
  const line=roads.get(width);
  if(line.at(-1)!==a)line.push(null,a);
  line.push(b);
}
const paths=Array.from(roads,([w,line])=>[w,line.map(k=>k===null?'M':round(xy(k)).join(',')).join(' ')]);
const footprint=JSON.parse(read(base+'scripts/world/cda_layout.py')
  .match(/^AREA = Polygon\((\[[\s\S]+?\])\)/m)[1].replaceAll('(','[').replaceAll(')',']'));
// Multi-source shortest paths with the directed edges used by the simulator.
const best=new Map(),todo=[];
function relax(k,d,prev,start){
  if(best.has(k)&&best.get(k).d<=d)return;
  best.set(k,{d,prev,start});
  const j=todo.findIndex(([cost])=>cost<d);
  todo.splice(j===-1?todo.length:j,0,[d,k]);
}
const nearest=(p,choices)=>{
  let result,score=Infinity;
  for(const k of choices){
    const d=dist(p,xy(k));
    if(d<score){result=k;score=d}
  }
  return result;
};
for(const {key,spawn,name} of starts){
  const k=nearest([spawn.x,spawn.z],adj.keys());
  assert(dist(xy(k),[spawn.x,spawn.z])<7);
  relax(k,0,null,{key,name});
}
while(todo.length){
  const [cost,k]=todo.pop();
  const {d,start}=best.get(k);
  if(cost!==d)continue;
  for(const [q,w] of adj.get(k)??[])relax(q,d+w,k,start);
}
for(const m of marks){
  assert(/^https?:\/\//.test(m.source));
  const k=nearest(m.point,best.keys()), path=[];
  for(let t=k;t!==null;t=best.get(t).prev)path.push(round(xy(t)));
  m.route=path.reverse();
  m.start=best.get(k).start;
  m.distance=Math.round(best.get(k).d);
  m.gap=Math.round(dist(m.point,xy(k)));
  m.point=round(m.point);
}
const payload=JSON.stringify({marks,paths,footprint}).replaceAll('<','\\u003c');
writeFileSync('Street-Index.html',read('qa/directory.html').replace('/*STREETS*/',()=>payload));
console.log('Indexed',marks.length,'places,',best.size,'reachable graph nodes. Largest road offset',Math.max(...marks.map(m=>m.gap)),'m');
