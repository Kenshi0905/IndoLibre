// SPDX-License-Identifier: AGPL-3.0-or-later
// Blender corner streams are independent of the base city. Vertices use
// 2.5 mm signed displacements, byte normals/paint and UNORM16 UVs.
import {MeshoptEncoder as encoder,MeshoptDecoder as decoder} from 'meshoptimizer';
import {readFileSync as read,writeFileSync as write,mkdirSync,existsSync} from 'node:fs';
import {strict as assert} from 'node:assert';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
process.chdir(fileURLToPath(new URL('../',import.meta.url)));
const layout=JSON.parse(read('layout.json'));
const parts=Object.keys(layout.parts);
await Promise.all([encoder.ready,decoder.ready]);
mkdirSync('assets/cells',{recursive:true});
if(existsSync('cache/Amenities.json'))parts.push('Amenities');
const catalog=[];
let stats={objects:0,triangles:0,raw:0,bytes:0};
for(const part of parts){
  if(!existsSync('cache/'+part+'.json')&&process.argv.includes('--partial'))continue;
  const records=JSON.parse(read('cache/'+part+'.json'));
  for(const rec of records){
    const src=read('cache/'+rec.id+'.bin');
    const nv=src.readUInt32LE(0),ni=src.readUInt32LE(4);
    assert.ok(nv===rec.vertices && ni===rec.triangles*3 && nv && ni);
    const header=Buffer.alloc(32);
    header.write('CDA1');header.writeUInt32LE(nv,4);header.writeUInt32LE(ni,8);
    const streams=[header];
    let offset=8;
    for(let i=0;i<5;i++){
      const stride=i===0?8:4,count=i===4?ni:nv,mode=i===4?'INDICES':'ATTRIBUTES';
      const bytes=src.subarray(offset,offset+=stride*count);
      const packed=encoder.encodeGltfBuffer(bytes,count,stride,mode);
      const back=Buffer.alloc(bytes.length);
      decoder.decodeGltfBuffer(back,count,stride,packed,mode,'NONE');
      assert.ok(back.equals(bytes),'Meshopt reconstruction failed '+rec.id);
      header.writeUInt32LE(packed.length,12+4*i);
      streams.push(packed);
    }
    assert.equal(offset,src.length);
    const bytes=Buffer.concat(streams);
    write('assets/cells/'+rec.id+'.bin',bytes);
    rec.bytes=bytes.length;
    rec.bounds=rec.bounds.map(x=>+x.toFixed(4));
    catalog.push(rec);
    stats.raw+=src.length;stats.bytes+=bytes.length;
    stats.objects+=rec.objects;stats.triangles+=rec.triangles;
  }
}
const result={revision:layout.revision,parts:parts.length,stats,cells:catalog};
write('assets/index.json',JSON.stringify(result));
console.log('Verified',catalog.length,'batches',stats);
