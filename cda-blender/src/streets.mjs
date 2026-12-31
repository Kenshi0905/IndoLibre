// SPDX-License-Identifier: AGPL-3.0-or-later
// Rebuild with node src/streets.mjs. No internet, Blender or game startup.
// Audit the installed OSM geometry, road graph, decoded road triangles and
// driving colliders independently. Corrections affect only visual batches.
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {MeshoptDecoder} from 'meshoptimizer';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const root=fileURLToPath(new URL('../',import.meta.url));
process.chdir(root);
mkdirSync('cache',{recursive:true});
Object.assign(process.env,{TEMP:root+'cache',TMP:root+'cache',TMPDIR:root+'cache'});
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const sha=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
const base='../public/world/cuttack/',graph=read(base+'road_graph.json'),manifest=read(base+'world_manifest.json');
// Road audit extract. Retain geometry, source provenance and road attributes only.
const osm=JSON.parse(gunzipSync(readFileSync('data/highways.json.gz'))),
      dem=gunzipSync(readFileSync('data/N20E085.hgt.gz'));
const demHash=createHash('sha256').update(dem).digest('hex');
assert.equal(demHash,manifest.sha256.dem);
const revision=sha(base+'road_graph.json');
assert.equal(revision,manifest.roadGraphSha256);
assert.equal(osm.source.sha256,graph.osmSource.sha256);
assert.equal(dem.length,3601*3601*2);
const src=readFileSync('../scripts/world/cda_layout.py','utf8');
const area=JSON.parse(src.match(/^AREA = Polygon\((\[[\s\S]+?\])\)/m)[1].replaceAll('(','[').replaceAll(')',']'));
function inside(x,z){
  let prev=area.at(-1),yes=false;
  for(const cur of area){
    if((prev[1]>z)!==(cur[1]>z)&&x<(cur[0]-prev[0])*(z-prev[1])/(cur[1]-prev[1])+prev[0])yes=!yes;
    prev=cur;
  }
  return yes;
}
const tileId=(x,z)=>'tile_'+Math.floor(x/500)+'_'+Math.floor(z/500);
const xs=area.map(p=>p[0]),zs=area.map(p=>p[1]);
const xmin=Math.min(...xs)-100,xmax=Math.max(...xs)+100,zmin=Math.min(...zs)-100,zmax=Math.max(...zs)+100;
const nearby=(x,z)=>x>xmin&&x<xmax&&z>zmin&&z<zmax;
const fmt=x=>+x.toFixed(6);
function stats(vals){
  if(!vals.length)return {n:0};
  vals.sort((a,b)=>a-b);
  return {n:vals.length,medianM:fmt(vals[Math.floor(vals.length*.5)]),p95M:fmt(vals[Math.floor(vals.length*.95)]),
    maxM:fmt(vals.at(-1)),meanM:fmt(vals.reduce((a,b)=>a+b,0)/vals.length)};
}
function distance(x,z,a,b){
  const u=b.x-a.x,v=b.z-a.z,t=Math.max(0,Math.min(1,((x-a.x)*u+(z-a.z)*v)/(u*u+v*v||1)));
  return Math.hypot(x-a.x-u*t,z-a.z-v*t);
}

// Re-project the source lat/lon independently using the compiler's WGS84
// ellipsoid and B-spline DEM sampling convention. This measures consistency
// with the installed snapshot, not survey-grade positional accuracy.
const rad=Math.PI/180,phi=graph.origin.lat*rad,lam=graph.origin.lon*rad;
function ecef(lat,lon,h){
  const f=1/298.257223563,e=f*(2-f),a=lat*rad,b=lon*rad;
  const n=6378137/Math.sqrt(1-e*Math.sin(a)**2),r=(n+h)*Math.cos(a);
  return [r*Math.cos(b),r*Math.sin(b),(n*(1-e)+h)*Math.sin(a)];
}
const O=ecef(graph.origin.lat,graph.origin.lon,graph.origin.alt);
function weights(t){return [(1-t)**3,4-6*t*t+3*t**3,1+3*t+3*t*t-3*t**3,t**3]}
function project({lat,lon}){
  const u=(lon-85)*3600,v=(21-lat)*3600,i=Math.floor(u),j=Math.floor(v);
  const wx=weights(u-i),wz=weights(v-j);
  let h=0,m=0;
  for(let a=0;a<4;a++)for(let b=0;b<4;b++){
    const sample=dem.readInt16BE(((j+b-1)*3601+i+a-1)*2);
    if(sample!==-32768){h+=sample*wx[a]*wz[b];m+=wx[a]*wz[b]}
  }
  const q=ecef(lat,lon,h/m),dx=q[0]-O[0],dy=q[1]-O[1],dz=q[2]-O[2];
  return {x:-Math.sin(lam)*dx+Math.cos(lam)*dy,
    z:Math.sin(phi)*(Math.cos(lam)*dx+Math.sin(lam)*dy)-Math.cos(phi)*dz};
}
const ways=new Set(),segments=[],tiles=new Set(),nodeIds=new Set(),allRoads=new Map();
let km=0;
for(const e of graph.edges){
  const a=graph.nodes[e.a],b=graph.nodes[e.b],x=(a.x+b.x)/2,z=(a.z+b.z)/2;
  if(!nearby(x,z))continue;
  const L=Math.hypot(a.x-b.x,a.z-b.z);
  if(L<1e-5)continue;
  const segment={a,b,L,e};
  if(!allRoads.has(e.way))allRoads.set(e.way,[]);
  allRoads.get(e.way).push(segment);
  if(!inside(x,z))continue;
  ways.add(e.way);segments.push(segment);km+=L/1000;
  nodeIds.add(e.a);nodeIds.add(e.b);
  for(const p of [a,b,{x,z}])tiles.add(tileId(p.x,p.z));
}
const nodes=[],polylines=new Map(),notDriven=new Set(graph.nonDrivableWays.map(e=>e.way));
const excluded={privateOrRestricted:0,nonMotor:0,unrepresented:[]};
const mapped={lanes:0,explicitWidth:0,surface:0,oneway:0,signals:[],stops:[],crossings:[]};
for(const element of osm.elements){
  const id=String(element.id),t=element.tags??{};
  if(element.type==='node'&&nodeIds.has(id)){
    if(t.highway==='crossing')mapped.crossings.push(id);
    if(t.highway==='traffic_signals')mapped.signals.push(id);
    if(t.highway==='stop')mapped.stops.push(id);
  }
  if(element.type!=='way'||!t.highway||!element.geometry?.length)continue;
  const p=element.geometry.map(project);
  if(!ways.has(id)){
    if(!allRoads.has(id)&&p.some(v=>inside(v.x,v.z))){
      if(!notDriven.has(id))excluded.unrepresented.push(id);
      else if(['private','no'].includes(t.access))excluded.privateOrRestricted++;
      else excluded.nonMotor++;
    }
    continue;
  }
  polylines.set(id,p);
  if(t.lanes)mapped.lanes++;
  if(t.width||t['width:carriageway'])mapped.explicitWidth++;
  if(t.surface)mapped.surface++;
  if(t.oneway)mapped.oneway++;
  for(const [i,k] of element.nodes.entries()){
    const n=graph.nodes[k];if(!n||!inside(p[i].x,p[i].z))continue;
    nodes.push(Math.hypot(n.x-p[i].x,n.z-p[i].z));
  }
}
assert.equal(polylines.size,ways.size);
const offsets=[],widths=new Map();
for(const {a,b,e,L} of segments){
  const p=polylines.get(e.way),x=(a.x+b.x)/2,z=(a.z+b.z)/2;
  let err=Infinity;
  for(let i=1;i<p.length;i++)err=Math.min(err,distance(x,z,p[i-1],p[i]));
  offsets.push(err);
  widths.set(e.width,(widths.get(e.width)??0)+L);
}
console.log('Snapshot',ways.size,km,segments.length,tiles.size,mapped,excluded,stats(nodes),stats(offsets));
await MeshoptDecoder.ready;
function decode(file){
  const bytes=readFileSync(base+file),end=20+bytes.readUInt32LE(12);
  const doc=JSON.parse(bytes.subarray(20,end)),bin=bytes.subarray(end+8);
  function get(k){
    const a=doc.accessors[k],v=doc.bufferViews[a.bufferView],ext=v.extensions?.EXT_meshopt_compression;
    const b=ext??v,raw=new Uint8Array(v.byteLength);
    const src=bin.subarray(b.byteOffset??0,(b.byteOffset??0)+b.byteLength);
    if(ext)MeshoptDecoder.decodeGltfBuffer(raw,ext.count,ext.byteStride,src,b.mode,b.filter??'NONE');
    else raw.set(src);
    const A={5126:Float32Array,5123:Uint16Array,5125:Uint32Array}[a.componentType];
    return new A(raw.buffer,a.byteOffset??0);
  }
  const result=[];
  for(const node of doc.nodes){
    if(node.mesh===undefined||!/^(Track_Surface_(Road|Gravel)|Edge_Stripe|Lane_Dashes|Centre_Line|Zebra_Crossing)/.test(node.name))continue;
    assert(!node.translation&&!node.scale&&!node.rotation);
    for(const part of doc.meshes[node.mesh].primitives)result.push({name:node.name,pos:get(part.attributes.POSITION),ix:get(part.indices)});
  }
  return result;
}

// Catalogue exact triangles by tile and OSM way. Tiny tolerances allow
// single-precision coordinates on seams. Compare the actual physics mesh.
const grids=new Map(),marks=[],table={},concrete=[];
let deckTris=0,physicsTris=0,matching=0;
const cell=(x,z)=>Math.floor(x/10)*1024+Math.floor(z/10);
function insert(map,t){
  const {x,z,a,b,u,v}=t;
  for(let i=Math.floor(Math.min(x,a,u)/10);i<=Math.floor(Math.max(x,a,u)/10);i++)
    for(let j=Math.floor(Math.min(z,b,v)/10);j<=Math.floor(Math.max(z,b,v)/10);j++){
      const key=i*1024+j;
      if(!map.has(key))map.set(key,[]);
      map.get(key).push(t);
    }
}
function bary(t,x,z){
  const a=((x-t.x)*(t.v-t.z)-(z-t.z)*(t.u-t.x))/t.det;
  const b=((z-t.z)*(t.a-t.x)-(x-t.x)*(t.b-t.z))/t.det;
  return Math.min(a,b,1-a-b)>=-1e-5?t.y+a*(t.h-t.y)+b*(t.w-t.y):null;
}
for(const id of tiles){
  const src=manifest.tiles[id],ox=src.x*500,oz=src.z*500;
  const visual=decode(src.lod0),physics=decode(src.collider),features=read(base+src.metadata);
  for(const part of visual){
    const {name,pos:p,ix}=part;
    if(!name.startsWith('Track_Surface_')){marks.push({id,ox,oz,...part});continue}
    const physicsPart=physics.find(o=>o.name===name);
    assert.ok(physicsPart,id+' missing physics '+name);
    deckTris+=ix.length/3;physicsTris+=physicsPart.ix.length/3;
    const tags=Array(ix.length/3);
    for(const [way,band,start,count] of features.roads)if(band===name)tags.fill(way,start,start+count);
    const isConcrete=name==='Track_Surface_Road_96';
    const corrected=[];
    for(let i=0;i<ix.length;i+=3){
      const j=ix[i]*3,k=ix[i+1]*3,l=ix[i+2]*3;
      const x=p[j]+ox,z=p[j+2]+oz,a=p[k]+ox,b=p[k+2]+oz,u=p[l]+ox,v=p[l+2]+oz;
      const det=(a-x)*(v-z)-(b-z)*(u-x);
      if([i,i+1,i+2].every(o=>[0,1,2].every(c=>p[ix[o]*3+c]===physicsPart.pos[physicsPart.ix[o]*3+c])))matching++;
      if(Math.abs(det)<1e-8)continue;
      const way=tags[i/3],y=p[j+1],h=p[k+1],w=p[l+1];
      insert(grids,{way,x,z,a,b,u,v,y,h,w,det});
      if(isConcrete&&inside((x+a+u)/3,(z+b+v)/3)&&graph.roadWayTags[way]?.surface==='concrete')corrected.push(i/3);
    }
    if(corrected.length){
      concrete.push({id,name,triangles:corrected.length,total:ix.length/3});
      add(id,name,ix.length/3,'concrete',corrected);
    }
  }
}
const yGap=[],outside=[],edgeGap=[];
let samples=0,unmapped=0;
for(const {a,b,e,L} of segments){
  const count=Math.ceil(L/2),dx=b.x-a.x,dz=b.z-a.z;
  for(let n=0;n<count;n++){
    const t=(n+.5)/count,alt=a.y+(b.y-a.y)*t;
    for(const side of [0,-.46,.46]){
      const x=a.x+t*dx-dz*side*e.width/L,z=a.z+t*dz+dx*side*e.width/L;
      let gap=Infinity,hasWay=false;
      for(const s of grids.get(cell(x,z))??[]){
        const y=bary(s,x,z);
        if(y!==null){
          if(s.way===e.way)hasWay=true;
          gap=Math.min(gap,Math.abs(y-alt));
        }
      }
      if(side){
        if(!Number.isFinite(gap))edgeGap.push([x,z,e.way]);
      }else{
        samples++;
        if(!hasWay)unmapped++;
        if(Number.isFinite(gap))yGap.push(gap);else outside.push([x,z,e.way]);
      }
    }
  }
}
console.log('Decks',deckTris,physicsTris,matching,'matched triangles',samples,'missing',outside.length,unmapped,edgeGap.length,stats(yGap),concrete);

// Only retire full paint faces. Preserve the original clipped face at
// tile cuts, all positions, deck UVs, tangents and structural triangles.
const fixes={intersection:0,unsupportedNarrow:0,crossingOverlap:0},perName={},byWay={};
const removedWays=new Set(),crossings=[];
function spans(triangles){
  const out=[];
  for(const i of triangles){
    if(out.length&&out.at(-1)===i)out[out.length-1]=i+1;
    else out.push(i,i+1);
  }
  return out;
}
function add(id,name,n,kind,chosen){
  if(!chosen.length)return;
  (table[id]??={})[name]={n,kind,ranges:spans(chosen)};
};
for(const {id,name,ox,oz,pos:p,ix} of marks){
  const remove=[];
  for(let i=0;i<ix.length;){
    let n=3;
    // The GLB uses a fan anchored at the first corner of each paint strip.
    while(i+n<ix.length&&ix[i]===ix[i+n]&&(ix[i+n-1]===ix[i+n+1]||ix[i+n-2]===ix[i+n+2]))n+=3;
    const first=i;i+=n;
    const points=[...new Set(ix.slice(first,i))].map(k=>({x:p[k*3]+ox,y:p[k*3+1],z:p[k*3+2]+oz}));
    let x=0,y=0,z=0,dx=0,dz=0,L=0;
    let prev=points.at(-1);
    for(const cur of points){
      const d=Math.hypot(prev.x-cur.x,prev.z-cur.z);
      if(d>L){L=d;dx=(cur.x-prev.x)/d;dz=(cur.z-prev.z)/d}
      x+=cur.x/points.length;y+=cur.y/points.length;z+=cur.z/points.length;
      prev=cur;
    }
    if(!inside(x,z)||L<.01)continue;
    const stats=perName[name]??={originalTriangles:0,removedTriangles:0};
    stats.originalTriangles+=n/3;
    const roads=new Set();
    for(const s of grids.get(cell(x,z))??[]){
      const h=bary(s,x,z);
      if(s.way&&h!==null&&Math.abs(h-y)<.155)roads.add(s.way);
    }
    const choices=[];
    for(const way of roads){
      let near,dist=Infinity;
      for(const seg of allRoads.get(way)??[]){
        const d=distance(x,z,seg.a,seg.b);
        if(d<dist){dist=d;near=seg}
      }
      if(!near)continue;
      const {a,b,e,L:len}=near;
      const alignment=Math.abs((b.x-a.x)*dx+(b.z-a.z)*dz)/len;
      choices.push({alignment,way,dist,near});
    }
    choices.sort((a,b)=>b.alignment-a.alignment);
    const primary=choices[0];
    // End fragments at split graph edges can be shorter than their
    // 14 cm painted width. Accept these only when uniquely and exactly
    // centred on one two-lane road, independent of the long edge.
    const shortDash=name==='Lane_Dashes'&&L<.15&&choices.length===1&&
      primary.dist<.002&&primary.near.e.lanes===2;
    if(!primary||(!shortDash&&primary.alignment<.9))continue;
    const {way,near}=primary;
    const t=graph.roadWayTags[way];
    let reason;
    if(name==='Zebra_Crossing'){
      // The single mapped crossing is shared by a through carriageway and
      // a residential end node. Its terminal fan currently prints a second,
      // perpendicular half-zebra on top of the same through-road paint.
      const key=mapped.crossings.find(k=>Math.hypot(graph.nodes[k].x-x,graph.nodes[k].z-z)<4);
      if(!key)continue;
      const meet=segments.filter(({e})=>e.a===key||e.b===key);
      const count=w=>meet.filter(({e})=>e.way===w).length;
      const through=choices.find(c=>c.alignment<.3&&count(c.way)===2);
      const drop=through&&count(way)===1;
      crossings.push({key,way,drop:!!drop});
      if(drop)reason='crossingOverlap';
    }else{
      // An unclassified local street with no width or lane evidence was
      // receiving a full 2-lane marking kit solely from the 6 m fallback.
      // Match the renderer's unmarked narrow residential-road default.
      if(t.highway==='unclassified'&&near.e.width<=6&&!t.lanes&&!t.width&&!t.lane_markings)reason='unsupportedNarrow';
      // Suppress paint wholly inside the swept surface of a cross street,
      // never on adjacent parallel, merging, or different-height roads.
      else if(choices.some(c=>c.way!==way&&c.alignment<.61&&c.near.e.layer===near.e.layer&&
        points.every(p=>distance(p.x,p.z,c.near.a,c.near.b)<c.near.e.width*.5-.03)))reason='intersection';
    }
    if(!reason)continue;
    fixes[reason]+=n/3;
    stats.removedTriangles+=n/3;
    removedWays.add(way);
    byWay[way]=(byWay[way]??0)+n/3;
    for(let k=first;k<i;k+=3)remove.push(k/3);
  }
  add(id,name,ix.length/3,'cut',remove);
}

// Verify plan against both the browser's merged packet and the Blender
// exporter's raw primitive. The two decoders must remove the same faces.
assert.equal(outside.length,0,'Graph centreline off render deck');
assert.equal(edgeGap.length,0,'Graph near-edge sample off render deck');
assert.equal(unmapped,0,'Missing matching way under graph centreline');
assert.equal(deckTris,physicsTris);
assert.equal(deckTris,matching);
assert.equal(excluded.unrepresented.length,0);
const corrections=Object.values(fixes).reduce((a,b)=>a+b,0);
const plan=JSON.stringify({revision,tiles:table})+'\n';
const compiled=await build({
  stdin:{contents:"export {decodeTile} from '../src/lib/world/tile-packets.ts';export * from './src/streets.ts';",resolveDir:root,loader:'ts'},
  bundle:true,write:false,platform:'node',format:'esm',target:'node20',
  plugins:[{name:'verify-local-plan',setup(b){
    b.onResolve({filter:/assets[\/]streets\.json$/},()=>({path:'plan',namespace:'check'}));
    b.onLoad({filter:/.*/,namespace:'check'},()=>({contents:plan,loader:'json'}));
  }}]
});
const api=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].contents).toString('base64'));
let rawCuts=0,mergedCuts=0,tintedVertices=0;
for(const {id,name,ix} of marks)rawCuts+=(ix.length-api.streetPrimitive(id,name,ix).length)/3;
for(const id of Object.keys(table)){
  const bytes=new Uint8Array(readFileSync(base+manifest.tiles[id].lod0));
  const packet=await api.decodeTile({kind:'lod0',id},bytes.buffer);
  const b=packet.batches.find(b=>b.name==='Blocks');
  const orig=b.indices,originalColors=b.colors.slice();
  api.correctStreets(id,'unrelated',packet.batches);
  assert.equal(orig,b.indices);
  assert.deepEqual(originalColors,b.colors);
  api.correctStreets(id,revision,packet.batches);
  mergedCuts+=(orig.length-b.indices.length)/3;
  // Check every merged triangle independently against the selected runs.
  const removed=new Set();
  for(const [name,rule] of Object.entries(table[id])){
    const [,,end]=b.spans.find(s=>s[0]===name);
    const first=b.spans.find(s=>s[0]===name)[1];
    const start=orig.findIndex(v=>v>=first&&v<end);
    const endIndex=start+3*rule.n;
    assert.ok(start>=0&&endIndex<=orig.length);
    const marked=orig.subarray(start,endIndex);
    assert.ok(marked.every(v=>v>=first&&v<end));
    if(rule.kind==='cut'){
      for(let i=0;i<rule.ranges.length;i+=2){
        for(let j=rule.ranges[i];j<rule.ranges[i+1];j++)removed.add(start+3*j);
      }
    }else if(rule.kind==='concrete'){
      for(let i=0;i<rule.ranges.length;i+=2){
        for(let j=3*rule.ranges[i];j<3*rule.ranges[i+1];j++){
          const k=marked[j]*3;
          assert.ok(b.colors[k]===81&&b.colors[k+1]===78&&b.colors[k+2]===72);
        }
      }
    }
  }
  let cursor=0;
  for(let i=0;i<orig.length;i+=3){
    if(removed.has(i))continue;
    for(let j=0;j<3;j++)assert.equal(b.indices[cursor++],orig[i+j]);
  }
  assert.equal(cursor,b.indices.length);
  for(let i=0;i<b.colors.length;i+=3){
    if(b.colors[i]!==originalColors[i]||b.colors[i+1]!==originalColors[i+1]||b.colors[i+2]!==originalColors[i+2])tintedVertices++;
  }
}
assert.equal(rawCuts,corrections);
assert.equal(mergedCuts,corrections);
assert.ok(tintedVertices>0||!concrete.length);
const report={
  scope:'CDA polygon from cda_layout.py. Select drivable graph edges by midpoint. Surface comparison uses full tiles containing selected edges. Marking selection uses face centres.',
  source:{...osm.source,graphSha256:revision,demSha256:demHash,attribution:'© OpenStreetMap contributors, ODbL'},
  graph:{ways:ways.size,edges:segments.length,lengthKm:fmt(km),tiles:tiles.size,modelWidthKm:Object.fromEntries([...widths].map(([k,L])=>[k,fmt(L/1000)])),mapped,excluded},
  alignment:{method:'Source WGS84 projected with local DEM. Node checks include shared nodes once per way. Compare each graph edge midpoint against the nearest segment of its own OSM way, in the horizontal plane.',
    nodeOffset:stats(nodes),midpointOffset:stats(offsets)},
  deck:{method:'Graph samples at most 2 m apart on each edge, on the centreline and at ±46% of modelled width. Minimum absolute vertical difference from any overlapping deck triangle at each centre sample.',
    visualTriangles:deckTris,colliderTriangles:physicsTris,vertexExactTriangleMatches:matching,
    centreSamples:samples,uncoveredCentre:outside.length,missingOwnWay:unmapped,edgeSamples:2*samples,uncoveredEdge:edgeGap.length,centreHeightDifference:stats(yGap)},
  visualChanges:{policy:'Remove the superimposed terminal zebra at the mapped crossing and paint fully inside other cross-street decks. Use unmarked local-road styling as a heuristic on unclassified roads of model width ≤6 m without lane, width or marking tags. Use cement tint on explicitly mapped concrete.',
    tiles:Object.keys(table).length,paintWays:removedWays.size,removedPaintTriangles:fixes,perName,removedPerWay:byWay,
    crossingFaces:{removed:crossings.filter(c=>c.drop).length,retained:crossings.filter(c=>!c.drop).length},
    concrete,verifiedRawTriangleReduction:rawCuts,verifiedBrowserTriangleReduction:mergedCuts,browserTintedVertices:tintedVertices,
    bytes:Buffer.byteLength(plan)},
  limitations:'Tests measure internal consistency with the installed OSM snapshot and modelled widths. No independent survey or imagery measurement. Missing tags cannot establish real paint, precise width, grade or unseen roads.'
};
writeFileSync('assets/streets.json',plan);
writeFileSync('qa/roads.json',JSON.stringify(report,null,2)+'\n');
console.log('Verified',rawCuts,'raw /',mergedCuts,'browser cuts across',Object.keys(table).length,'tiles,',tintedVertices,'tinted vertices,',report.visualChanges.bytes,'B plan');
