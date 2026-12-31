// SPDX-License-Identifier: AGPL-3.0-or-later
// Additional road-edge planting for CDA. Generate only offline with
// node src/verges.mjs. The browser receives seven plain values per plant.
import {readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {MeshoptDecoder} from 'meshoptimizer';
import assert from 'node:assert/strict';
const root=fileURLToPath(new URL('../',import.meta.url));
process.chdir(root);
const tmp=root+'cache';
Object.assign(process.env,{TMP:tmp,TEMP:tmp,TMPDIR:tmp,PYTHONDONTWRITEBYTECODE:'1'});
const json=file=>JSON.parse(readFileSync(file,'utf8'));
const base='../',world=base+'public/world/cuttack/';
const graph=json(world+'road_graph.json'),manifest=json(world+'world_manifest.json');
const cda=json(base+'src/lib/world/cda-plan.json'),layout=json('layout.json');
const routes=json('routes.json').filter(r=>r.sector!==18);
const source=readFileSync(base+'scripts/world/cda_layout.py','utf8');
const area=JSON.parse(source.match(/^AREA = Polygon\((\[[\s\S]+?\])\)/m)[1].replaceAll('(','[').replaceAll(')',']'));
assert.equal(layout.revision,cda.revision);
assert.equal(manifest.roadGraphSha256,cda.revision);
const centres=[...source.match(/^CENTRES = \{([\s\S]+?)\}/m)[1].matchAll(/(\d+):\((-\d+),(-\d+)\)/g)].map(a=>a.slice(1).map(Number));
assert.equal(centres.length,12);
const extras=JSON.parse(execFileSync('python',['-B','-c','from src.amenities import rows; import json; print(json.dumps(rows()))'],{encoding:'utf8'}));

let seed=80691043;
function rand(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296}
function inside(x,z,pts){
  let yes=false,a=pts.at(-1);
  for(const b of pts){
    if((a[1]>z)!==(b[1]>z)&&x<(b[0]-a[0])*(z-a[1])/(b[1]-a[1])+a[0])yes=!yes;
    a=b;
  }
  return yes;
}
function dist(x,z,X,Z,u,v){
  const a=u-X,b=v-Z;
  const t=Math.max(0,Math.min(1,((x-X)*a+(z-Z)*b)/(a*a+b*b||1)));
  return Math.hypot(x-X-t*a,z-Z-t*b);
}
// Candidate grid keeps all geometry tests local. Never accept a height
// from a nearby node when the actual pavement is missing.
const cells=new Map(),all=[],id=(i,j)=>i*4096+j;
function visit(a,b,c,d,fn){
  for(let i=Math.floor(a/9);i<=Math.floor(c/9);i++)for(let j=Math.floor(b/9);j<=Math.floor(d/9);j++){
    const list=cells.get(id(i,j));
    if(list)for(const q of list)if(!q.no&&q.x>=a&&q.x<=c&&q.z>=b&&q.z<=d)fn(q);
  }
}
const roads=[];
for(const e of graph.edges){
  const a=graph.nodes[e.a],b=graph.nodes[e.b],r=e.width*.5;
  if(a.x< -10800||a.x> -2850||a.z< -3600||a.z> -500)continue;
  roads.push([a.x,a.z,b.x,b.z,r]);
  const dx=b.x-a.x,dz=b.z-a.z,L=Math.hypot(dx,dz);
  if(L<2.9||r<1.8||e.bridge||e.surface!=='road'||e.way==='90613690')continue;
  const main=/^(tertiary|primary|secondary)/.test(e.highway);
  for(const sign of [-1,1])for(let i=0;i<4;i++){
    const t=i===0?.45+rand()*.14:.14+rand()*.72;
    const d=sign*(r+(i===0?.81+.54*rand():i===1?1.99+rand()*1.8:1.98+rand()*3.14));
    const x=+(a.x+t*dx+d*dz/L).toFixed(4),z=+(a.z+t*dz-d*dx/L).toFixed(4);
    if(!cda.tiles['tile_'+Math.floor(x/500)+'_'+Math.floor(z/500)]||!inside(x,z,area))continue;
    const s=(-5195.793-x)*.93049+(-1421.473-z)*.36632;
    const lateral=(x+5195.793)*(-.36632)+(z+1421.473)*.93049;
    if(s>=0&&s<1175&&Math.abs(lateral)<24)continue;
    let sector=0,near=Infinity;
    for(const [k,X,Z] of centres){
      const D=(x-X)**2+(z-Z)**2;
      if(D<near){near=D;sector=k}
    }
    let launch=false;
    for(const route of routes){
      const [u,v]=route.points[0],[U,V]=route.points.at(-1);
      if(Math.abs(x-u)<160&&Math.abs(z-v)<160&&dist(x,z,u,v,U,V)<14){sector=route.sector;launch=true;break}
    }
    const q={x,z,grade:a.y+t*(b.y-a.y),floor:-Infinity,tree:i<2,launch,sector,main,score:rand(),room:20,space:22,edge:20,no:false};
    const key=id(Math.floor(x/9),Math.floor(z/9));
    if(!cells.has(key))cells.set(key,[]);
    cells.get(key).push(q);all.push(q);
  }
}
function line(a,b,c,d,r,fn){
  visit(Math.min(a,c)-r,Math.min(b,d)-r,Math.max(a,c)+r,Math.max(b,d)+r,
    q=>fn(q,dist(q.x,q.z,a,b,c,d)));
}
for(const [a,b,c,d,r] of roads)line(a,b,c,d,r+2,(q,gap)=>{
  q.edge=Math.min(q.edge,gap-r);
  if(q.edge<.57)q.no=true;
});
function avoid(x,z,r){
  visit(x-r-5,z-r-5,x+r+5,z+r+5,q=>{
    const gap=Math.hypot(q.x-x,q.z-z)-r;
    if(gap<.61)q.no=true;
    q.room=Math.min(q.room,gap);
  });
}
function rectangle(row,front,back,entry=false){
  const [x,,z,nx,nz,w]=row,R=w*.5+Math.max(front,back)+6;
  visit(x-R,z-R,x+R,z+R,q=>{
    const u=Math.abs((q.x-x)*nz-(q.z-z)*nx),v=(q.x-x)*nx+(q.z-z)*nz;
    const gap=Math.hypot(Math.max(0,u-w/2),Math.max(0,v-front,-back-v));
    if(gap<.68||entry&&v>=0&&v<front+6.1&&u<1.23)q.no=true;
    q.room=Math.min(q.room,gap);
  });
}
for(const part of Object.values(layout.parts))for(const [row,grade] of part)
  rectangle(row,Math.max(row[9],grade[1],grade[2]),row[10]?1.3:.2,true);
for(const row of extras){
  const [f,b]={college:[11,14],bus:[1.86,1.86],tower:[6,6],shelter:[2.4,1.7],guard:[.49,.49],wall:[.6,.6]}[row[8]];
  rectangle(row,f,b,row[8]==='college');
}
function vegetation(x,z,r,shrub){
  visit(x-16,z-16,x+16,z+16,q=>{
    const d=Math.hypot(x-q.x,z-q.z);
    if(d<(q.tree?(shrub?1.21:6.3):shrub?r+.37:1.19))q.no=true;
    if(shrub===!q.tree)q.space=Math.min(q.space,d-r);
  });
}
for(const packed of Object.values(cda.tiles)){
  const tile=JSON.parse(packed);
  for(const [x,,z,,r,s] of tile.trees??[])vegetation(x,z,r,s==='shrub');
  for(const row of tile.props??[])rectangle(row,1.14,1.14);
  for(const row of tile.blocks??[])rectangle(row,1.85,row[9],true);
  for(const [x,,z,X,,Z] of tile.fences??[])line(x,z,X,Z,1.15,(q,d)=>{if(d<.91)q.no=true});
  for(const [x,,z,X,Z] of tile.wires??[])line(x,z,X,Z,4,(q,d)=>{if(q.tree&&d<3.91)q.no=true});
}
for(const row of json('../tonpe-km/assets/verge.json'))vegetation(row[0],row[2],row[4],row[5]==='shrub');
for(const f of graph.features){
  if(!['building','water'].includes(f.kind)||f.points.length<3)continue;
  const p=f.points.map(([x,,z])=>[x,z]);
  const xs=p.map(k=>k[0]),zs=p.map(k=>k[1]);
  const x=Math.min(...xs),z=Math.min(...zs),X=Math.max(...xs),Z=Math.max(...zs);
  if(x> -2840||X< -10800||z> -500||Z< -3600)continue;
  visit(x-1,z-1,X+1,Z+1,q=>{if(inside(q.x,q.z,p))q.no=true});
  let a=p.at(-1);
  for(const b of p){
    line(...a,...b,5,(q,d)=>{
      if(d<.82)q.no=true;
      q.room=Math.min(q.room,d);
    });
    a=b;
  }
}

// Check rendered road and kerb triangles as well as graph clearances.
// Interpolate the highest support surface across each clipped tile.
await MeshoptDecoder.ready;
for(const key of Object.keys(cda.tiles)){
  const tile=manifest.tiles[key],X=tile.x*500,Z=tile.z*500;
  const bytes=readFileSync(world+tile.lod0),end=20+bytes.readUInt32LE(12);
  const doc=JSON.parse(bytes.subarray(20,end)),bin=bytes.subarray(end+8);
  function read(k){
    const a=doc.accessors[k],v=doc.bufferViews[a.bufferView];
    const ext=v.extensions?.EXT_meshopt_compression,b=ext??v,raw=new Uint8Array(v.byteLength);
    const src=bin.subarray(b.byteOffset??0,(b.byteOffset??0)+b.byteLength);
    if(ext)MeshoptDecoder.decodeGltfBuffer(raw,b.count,b.byteStride,src,b.mode,b.filter??'NONE');
    else raw.set(src);
    const A={5126:Float32Array,5123:Uint16Array,5125:Uint32Array}[a.componentType];
    return new A(raw.buffer,a.byteOffset??0);
  }
  for(const [x,,z,,r,s] of doc.scenes[doc.scene].extras?.vegetation??[])vegetation(X+x,Z+z,r,s==='shrub');
  for(const node of doc.nodes){
    const prop=/^(Prop_|Mapped_POI|Building_(Awning|Shutter))/.test(node.name);
    const denied=/^(Track_Surface_|Water)/.test(node.name);
    const support=/^(Sidewalk|Land_|Terrain|Road_Shoulder|Green_)/.test(node.name);
    if(node.mesh===undefined||!(prop||denied||support))continue;
    for(const primitive of doc.meshes[node.mesh].primitives){
      const p=read(primitive.attributes.POSITION),ix=read(primitive.indices);
      if(prop){
        const unique=new Set();
        for(let j=0;j<ix.length;j++){
          const i=ix[j]*3;
          if(unique.has(i))continue;
          unique.add(i);
          avoid(X+p[i],Z+p[i+2],.37);
        }
        continue;
      }
      for(let j=0;j<ix.length;j+=3){
        const i=ix[j]*3,k=ix[j+1]*3,o=ix[j+2]*3;
        const x=X+p[i],z=Z+p[i+2],a=X+p[k],b=Z+p[k+2],u=X+p[o],v=Z+p[o+2];
        const det=(a-x)*(v-z)-(b-z)*(u-x);
        if(Math.abs(det)<1e-8)continue;
        visit(Math.min(a,x,u),Math.min(b,z,v),Math.max(a,x,u),Math.max(b,z,v),q=>{
          const t=((q.x-x)*(v-z)-(q.z-z)*(u-x))/det,s=((q.z-z)*(a-x)-(q.x-x)*(b-z))/det;
          if(Math.min(t,s,1-t-s)<-1e-6)return;
          if(denied){q.no=true;return}
          q.floor=Math.max(q.floor,p[i+1]*(1-t-s)+p[k+1]*t+p[o+1]*s);
        });
      }
    }
  }
}

const plants=[],summary={};
for(const [k] of centres)summary[k]={canopies:0,bushes:0,routeTrees:0,routeBushes:0};
const quotas={1:33,2:45,6:89,7:82,8:53,9:64,10:61,11:76,12:60,13:114,14:67,15:56};
for(const tree of [true,false]){
  const candidates=all.filter(q=>q.tree===tree&&!q.no&&Math.abs(q.floor-q.grade)<1.02);
  for(const q of candidates)q.score+=Number(q.launch)*5+Number(q.main)*.38+Math.min(q.space,11)*.042;
  candidates.sort((a,b)=>b.score-a.score);
  for(const q of candidates){
    if(q.no)continue;
    const stats=summary[q.sector],limit=quotas[q.sector];
    if(tree?stats.canopies>=limit:stats.bushes>=limit*1.36)continue;
    const mature=q.room>3.75&&q.space>4;
    const r=tree?Math.min(q.room-.13,q.space-.15,mature?3.41+rand()*1.14:2.81+rand()*.71)
                :Math.min(q.edge-.28,q.space-.12,q.room-.17,.38+rand()*.43);
    if(r<(tree?2.16:.312))continue;
    const h=tree?6.81+r*1.27+rand()*1.64:r*(1.07+.67*rand());
    plants.push([q.x,+q.floor.toFixed(4),q.z,+h.toFixed(3),+r.toFixed(3),tree?'canopy':'shrub',4400000+plants.length]);
    stats[tree?'canopies':'bushes']++;
    if(q.launch)stats[tree?'routeTrees':'routeBushes']++;
    vegetation(q.x,q.z,r,!tree);
    const spacing=tree?(q.launch?10.6:16.8):q.launch?3.8:7.24;
    visit(q.x-spacing,q.z-spacing,q.x+spacing,q.z+spacing,p=>{
      if(p.tree===tree&&Math.hypot(p.x-q.x,p.z-q.z)<spacing)p.no=true;
    });
  }
}
assert.ok(plants.every(r=>r.slice(0,5).every(Number.isFinite)));
console.table(summary);
console.log('CDA additional plantings',plants.length,'mature',plants.filter(r=>r[5]==='canopy').length);
writeFileSync('assets/verges.json',JSON.stringify(plants));
