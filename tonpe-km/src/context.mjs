// SPDX-License-Identifier: AGPL-3.0-or-later
// Decode the original near LOD, retaining exact XYZ for both sides of the road.
// This is an editing reference for the Blender file only. It must not be drawn
// on top of the same surveyed street a second time in the browser.
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
import {MeshoptDecoder} from 'meshoptimizer';

const root=fileURLToPath(new URL('../',import.meta.url));
const asset=join(root,'assets'),world=resolve(root,'../public/world/cuttack');
const readJson=p=>JSON.parse(readFileSync(p));
const sites=readJson(join(root,'sites.json')), manifest=readJson(join(world,'world_manifest.json'));
assert.equal(sites.revision,manifest.roadGraphSha256,'Rebuild sites for this city first');
await MeshoptDecoder.ready;
mkdirSync(asset,{recursive:true});
const [X,,Z]=sites.path[0],width=45;
const path=sites.path.map(([x,,z])=>project(x,z));
const end=path.at(-1)[0];
function project(x,z) {
  return [-.930489522*(x-X)-.366318509*(z-Z),-.366318509*(x-X)+.930489522*(z-Z)];
}
// Approximate the centreline within 1 cm, including the west junction.
const bands=[];
function split(i,j) {
  const [lo,a]=path[i],[hi,b]=path[j];
  assert(hi>lo);
  const cross=s=>a+(b-a)*(s-lo)/(hi-lo);
  let error=.01,mid;
  for(let k=i+1;k<j;k++){
    const e=Math.abs(cross(path[k][0])-path[k][1]);
    if(e>error){mid=k;error=e;}
  }
  if(mid){split(i,mid);split(mid,j);}
  else bands.push({lo,hi,cross});
}
split(0,path.length-1);
function inside(s,d){
  const band=bands.find(({lo,hi})=>s>=lo&&s<=hi);
  return band && Math.abs(d-band.cross(s))<=width;
}
// Cut triangles against all four edges in the station frame. Interpolate
// wall UV and height at new border vertices, including vertical polygons.
function clip(polygon,dist){
  if(!polygon.length)return polygon;
  const out=[];
  let a=polygon.at(-1),p=dist(a);
  for(const b of polygon){
    const q=dist(b);
    if((p<0)!==(q<0)){
      const t=p/(p-q);
      if(t>1e-9&&t<1-1e-9)out.push(a.map((v,i)=>v+t*(b[i]-v)));
    }
    if(q>=0)out.push(b);
    a=b;p=q;
  }
  return out;
}
function* pieces(tri){
  const ss=tri.map(p=>p[5]),lo=Math.min(...ss),hi=Math.max(...ss);
  if(hi<0||lo>end || tri.every(v=>v[6]>width+2)||tri.every(v=>v[6]<-width-2))return;
  for(const band of bands){
    if(hi<band.lo||lo>band.hi)continue;
    if(lo===hi && lo===band.hi && hi!==end)continue;
    let p=tri;
    if(lo<band.lo)p=clip(p,v=>v[5]-band.lo);
    if(hi>band.hi)p=clip(p,v=>band.hi-v[5]);
    p=clip(p,v=>width+v[6]-band.cross(v[5]));
    p=clip(p,v=>width-v[6]+band.cross(v[5]));
    if(p.length>=3)yield p;
  }
}
function decode(file){
  const bytes=readFileSync(file),last=20+bytes.readUInt32LE(12),doc=JSON.parse(bytes.subarray(20,last));
  assert.equal(doc.asset.generator,'IndoLibre');
  const bin=bytes.subarray(last+8),cache=new Map();
  function accessor(index){
    if(cache.has(index))return cache.get(index);
    const a=doc.accessors[index],view=doc.bufferViews[a.bufferView];
    const ext=view.extensions?.EXT_meshopt_compression,source=ext??view;
    const raw=new Uint8Array(view.byteLength);
    const buf=bin.subarray(source.byteOffset??0,(source.byteOffset??0)+source.byteLength);
    if(ext)MeshoptDecoder.decodeGltfBuffer(raw,ext.count,ext.byteStride,buf,ext.mode,ext.filter??'NONE');
    else raw.set(buf);
    const T={5126:Float32Array,5125:Uint32Array,5123:Uint16Array,5121:Uint8Array}[a.componentType];
    const data=new T(raw.buffer,a.byteOffset??0);
    assert.equal(data.length,a.count*({SCALAR:1,VEC3:3,VEC2:2}[a.type]));
    cache.set(index,data);
    return data;
  }
  return {doc,accessor};
}

const groups=new Map(),vegetation=[],tiles=[];
const common=(p,factor)=>p.map(x=>x*factor);
function batch(name,colour,s,d){
  const road=/^Track_Surface_Road/.test(name);
  const walk=/^(Sidewalk|Road_Shoulder|Track_Surface_Kerb|Kerb_Face)$/.test(name);
  let map='',tint=colour;
  if((road||walk) && Math.abs(d)<(road?4.55:7.45)){
    map='road';
    tint=road?[1,1,1]:s<322?[.77,.76,.71]:[1,.98,.94];
  }else if(road){
    map='asphalt';tint=[1,1,1];
  }else if(/^Facade_/.test(name)){
    const style=Number(name.slice(7));
    map=style===2?'brick':style===1||style===3?'balcony':'plaster';
  }else if(/^Green_|^Terrain$/.test(name)||(/^Land_/.test(name)&&s<307)){
    map='grass';tint=[.77,.79,.66];
  }else if(/^Road|^Land_/.test(name)){
    map='gravel';tint=common(colour,2.3);
  }else if(walk||/^Roof_|^Building_(Plinth|Parapet|Cornice|Balcony)$/.test(name)){
    map='concrete';tint=common(colour,1.51);
  }
  const key=name+'-'+map+'-'+tint.join(',');
  if(!groups.has(key))groups.set(key,{name,map,tint,points:[]});
  return groups.get(key);
}
function addPolygon(name,colour,p){
  const s=p.reduce((a,v)=>a+v[5],0)/p.length,d=p.reduce((a,v)=>a+v[6],0)/p.length;
  const group=batch(name,colour,s,d);
  const corners=p.map(([x,y,z,u,v,S,D])=>{
    if(group.map==='road'){
      // Same station projection, repeat distance and edging as road.ts.
      const edge=D-.008-.001405*Math.max(0,S-813);
      const bound=name.startsWith('Track_Surface_Road')?3.46:7.47;
      u=.5+Math.max(-bound,Math.min(bound,edge))/15;
      v=(S+3.4*Math.sin(.017*S)+1.1*Math.sin(.047*S))/96;
    }else if(group.map==='grass'){
      u=x/12.5;v=z/12.5;
    }else if(group.map==='concrete'||group.map==='gravel'){
      const scale=group.map==='concrete'?2.5:5;
      u=(x+.52*y)/scale;v=(z+.86*y)/scale;
    }
    return [x+5700,-(z+1600),y,u,1-v];
  });
  // Check degeneracy in 3D. Projected area alone loses vertical facades.
  for(let i=1;i<corners.length-1;i++){
    const a=corners[0],b=corners[i],c=corners[i+1];
    const x=b[0]-a[0],y=b[1]-a[1],z=b[2]-a[2],u=c[0]-a[0],v=c[1]-a[1],w=c[2]-a[2];
    if(Math.hypot(y*w-z*v,z*u-x*w,x*v-y*u)>1e-7)group.points.push(...a,...b,...c);
  }
}
for(const [id,tile] of Object.entries(manifest.tiles)){
  const x=tile.x*500,z=tile.z*500;
  const [s,d]=project(x+250,z+250);
  if(s< -355||s>end+355||Math.abs(d)>width+356)continue;
  const {doc,accessor}=decode(join(world,tile.lod0));
  tiles.push(id);
  for(const [u,y,v,h,r,kind,seed] of doc.scenes[doc.scene].extras?.vegetation??[]){
    if(inside(...project(x+u,z+v)))vegetation.push([x+u,y,z+v,h,r,kind,seed]);
  }
  for(const node of doc.nodes){
    if(node.mesh===undefined)continue;
    assert(!node.translation&&!node.scale&&!node.rotation&&!node.matrix);
    for(const part of doc.meshes[node.mesh].primitives){
      const pos=accessor(part.attributes.POSITION),ix=accessor(part.indices);
      const uv=part.attributes.TEXCOORD_0===undefined?null:accessor(part.attributes.TEXCOORD_0);
      const colour=doc.materials[part.material].pbrMetallicRoughness.baseColorFactor.slice(0,3);
      const points=Array.from({length:pos.length/3},(_,i)=>{
        const X=x+pos[i*3],Z=z+pos[i*3+2];
        return [X,pos[i*3+1],Z,uv?.[2*i]??0,uv?.[2*i+1]??0,...project(X,Z)];
      });
      for(let i=0;i<ix.length;i+=3){
        const tri=[points[ix[i]],points[ix[i+1]],points[ix[i+2]]];
        for(const polygon of pieces(tri))addPolygon(node.name,colour,polygon);
      }
    }
  }
}
const blobs=[],layers=[];
for(const {name,map,tint,points} of groups.values()){
  if(!points.length)continue;
  assert(points.every(Number.isFinite) && points.length%15===0);
  layers.push({name,map,tint,triangles:points.length/15});
  blobs.push(Buffer.from(Float32Array.from(points).buffer));
}
const binary=Buffer.concat(blobs);
assert(layers.some(l=>l.map==='road') && layers.some(l=>l.name.startsWith('Facade_')));
writeFileSync(join(asset,'context.bin'),binary);
writeFileSync(join(asset,'context.json'),JSON.stringify({
  revision:sites.revision,tiles,layers,vegetation,origin:[-5700,0,-1600],length:end,halfWidth:width
}));
console.log('Blender reference',tiles,Math.round(end)+' m',binary.length/60,'triangles,',
            vegetation.length,'original plants +',sites.trees.length,'CDA additions.');
