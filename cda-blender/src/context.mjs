// SPDX-License-Identifier: AGPL-3.0-or-later
// Blender's reference library uses the same indexed geometry and street
// generators as the near browser tiles. It is never part of the web export.
import {readFileSync,writeFileSync,mkdirSync,openSync,writeSync,closeSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {MeshoptDecoder} from 'meshoptimizer';

const root=fileURLToPath(new URL('../',import.meta.url));
const cache=join(root,'cache/context'),src=resolve(root,'../src/lib/world');
const world=resolve(root,'../public/world/cuttack'),tonpe=resolve(root,'../tonpe-km');
const readJson=path=>JSON.parse(readFileSync(path,'utf8'));
const cda=readJson(join(src,'cda-plan.json')),manifest=readJson(join(world,'world_manifest.json'));
const sites=readJson(join(tonpe,'sites.json')),removed=new Set(sites.replaced.fences);
assert.equal(cda.revision,manifest.roadGraphSha256);
assert.equal(cda.revision,sites.revision);
const bundle=await build({
  stdin:{contents:"export {bazaarGeometry} from './bazaar-geometry';export {forestFloor} from './cda-floor';export {streetPrimitive} from "+JSON.stringify(join(root,'src/streets.ts'))+";",
         resolveDir:src,loader:'ts'},
  bundle:true,write:false,platform:'node',format:'esm',
});
const {bazaarGeometry,forestFloor,streetPrimitive}=await import('data:text/javascript;base64,'+
  Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
await MeshoptDecoder.ready;

function decode(file){
  const bytes=readFileSync(file),last=20+bytes.readUInt32LE(12);
  assert.equal(bytes.readUInt32LE(0),0x46546c67);
  const doc=JSON.parse(bytes.subarray(20,last)),bin=bytes.subarray(last+8);
  assert.equal(doc.asset.generator,'IndoLibre');
  function accessor(index){
    const a=doc.accessors[index],view=doc.bufferViews[a.bufferView];
    const ext=view.extensions?.EXT_meshopt_compression,source=ext??view;
    const raw=new Uint8Array(view.byteLength);
    const buf=bin.subarray(source.byteOffset??0,(source.byteOffset??0)+source.byteLength);
    if(ext)MeshoptDecoder.decodeGltfBuffer(raw,ext.count,ext.byteStride,buf,ext.mode,ext.filter??'NONE');
    else raw.set(buf);
    const T={5126:Float32Array,5125:Uint32Array,5123:Uint16Array,5121:Uint8Array}[a.componentType];
    const data=new T(raw.buffer,a.byteOffset??0);
    assert.equal(data.length,a.count*({SCALAR:1,VEC3:3,VEC2:2}[a.type]));
    return data;
  }
  return {doc,accessor};
}

// Native UVs wrap facade bays and asphalt. Generate continuous projected
// coordinates on concrete, land and crowns of the road shoulders.
function finish(name,tint) {
  const paint=(map='',gain=1)=>({map,tint:tint.map(c=>c*gain)});
  if(/^Track_Surface_Road/.test(name))return {map:'asphalt',tint:[1,1,1]};
  if(/^Facade_/.test(name)){
    const style=Number(name.slice(7));
    return paint(style===2?'brick':style===1||style===3?'balcony':'plaster');
  }
  if(/^(Green_|Terrain)/.test(name))return {map:'grass',tint:[.95,1,.87]};
  if(/^(Land_|Road|Track_Surface_Gravel)/.test(name))return paint('gravel',2.3);
  if(/^(Roof_|Building_(Plinth|Parapet|Cornice|Balcony)$|Sidewalk|Track_Surface_Kerb|Kerb_Face)/.test(name))
    return paint('concrete',1.51);
  if(name==='Mapped_POI')return {map:'plaster',tint:[.82,.76,.68]};
  return paint();
}

mkdirSync(cache,{recursive:true});
const file=openSync(join(cache,'geometry.bin'),'w');
const stats={tiles:0,blocks:0,fences:0,props:0,wires:0,trees:0,originalTrees:0,verge:0,cdaVerge:0,
             vertices:0,triangles:0,utilities:0,bytes:0};
const tiles={};
function binary(array){
  const length=writeSync(file,array);
  assert.equal(length,array.byteLength);
  stats.bytes+=length;
}
function surface(tile,name,positions,indices,look,uv,colors,lift=0){
  if(!indices.length)return;
  const vertices=positions.length/3, triangles=indices.length/3;
  assert(Number.isInteger(vertices)&&Number.isInteger(triangles));
  assert(positions.every(Number.isFinite)&&indices.every(i=>i<vertices));
  if(uv)assert(uv.length===2*vertices&&uv.every(Number.isFinite));
  if(colors)assert(colors.length===positions.length&&colors instanceof Uint8Array);
  binary(positions);
  binary(Uint32Array.from(indices));
  if(uv)binary(uv);
  if(colors)binary(colors);
  tile.parts.push({name,...look,vertices,triangles,uv:!!uv,colors:!!colors,lift});
  stats.vertices+=vertices;
  stats.triangles+=triangles;
  if(/PowerPole|PowerWire|Transmission/.test(name))stats.utilities+=triangles;
}
try{
  for(const [id,text] of Object.entries(cda.tiles)){
    const field=cda.floor?.[id],layout=JSON.parse(text),source=manifest.tiles[id];
    const x=source.x*500,z=source.z*500;
    const {doc,accessor}=decode(join(world,source.lod0));
    const tile=tiles[id]={x,z,parts:[],trees:[]};
    stats.tiles++;
    for(const [u,y,v,h,r,kind,seed,dataset] of doc.scenes[doc.scene].extras?.vegetation??[]){
      tile.trees.push([x+u,y,z+v,h,r,kind,seed,dataset==='wc10'?1:0]);
      stats.originalTrees++;
    }
    for(const row of layout.trees??[]){
      tile.trees.push([...row.slice(0,7),1]);
      stats.trees++;
    }
    for(const node of doc.nodes){
      if(node.mesh===undefined)continue;
      assert(!node.translation&&!node.rotation&&!node.matrix&&!node.scale);
      for(const prim of doc.meshes[node.mesh].primitives){
        const name=node.name,mat=doc.materials[prim.material];
        const colour=mat.pbrMetallicRoughness.baseColorFactor.slice(0,3);
        const pos=accessor(prim.attributes.POSITION),ix=streetPrimitive(id,name,accessor(prim.indices));
        if(!ix.length)continue;
        const uv=prim.attributes.TEXCOORD_0===undefined?null:accessor(prim.attributes.TEXCOORD_0);
        const look=finish(name,colour);
        let colors=null;
        if(field&&name==='Land_residential'){
          colors=Uint8Array.from(pos,(_,i)=>Math.round(255*colour[i%3]));
          forestFloor([{pos,colors,spans:[[name,0,pos.length/3]]}],field);
          look.tint=[2.3,2.3,2.3];
        }
        // The browser applies clip-space bias to trim and markings. Lift
        // only these faces by millimetres to keep Cycles from z-fighting.
        const lift=/^(Edge_Stripe|Centre_Line|Lane_Dashes|Zebra_Crossing)$/.test(name)?.009:0;
        surface(tile,name,pos,ix,look,uv,colors,lift);
      }
    }
    // Keep the 221 complete residential shells in their authored basis.
    // Blender supplies the attached homes, shops and replaced Tonpe fence.
    const fences=(layout.fences??[]).filter(row=>!removed.has(row[6]));
    for(const key of ['blocks','wires','props','fences']){
      const rows=key==='fences'?fences:layout[key];
      if(!rows?.length)continue;
      const {positions,colors,indices}=bazaarGeometry({fronts:[],[key]:rows},x,z);
      surface(tile,'CDA '+key,positions,indices,{map:'',tint:[1,1,1]},null,colors);
      stats[key]+=rows.length;
    }
  }
} finally { closeSync(file); }
for(const [path,key] of [[join(tonpe,'assets/verge.json'),'verge'],[join(root,'assets/verges.json'),'cdaVerge']]){
  for(const row of readJson(path)){
    const id='tile_'+Math.floor(row[0]/500)+'_'+Math.floor(row[2]/500);
    assert(tiles[id],'Verge outside CDA: '+id);
    assert(row.length>=7 && row.slice(0,5).every(Number.isFinite));
    tiles[id].trees.push([...row.slice(0,7),1]);
    stats[key]++;
  }
}
assert.equal(stats.tiles,50);
assert.equal(stats.blocks,221);
assert(stats.utilities>0);
writeFileSync(join(cache,'layout.json'),JSON.stringify({
  revision:cda.revision,origin:[-5700,0,-1600],stats,tiles
}));
console.log('Blender context',stats);
