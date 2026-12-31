// SPDX-License-Identifier: AGPL-3.0-or-later
// Lossless Meshopt pass for Blender chunks with a WebP atlas. Embedded
// images stay in the primary buffer. Check each reconstruction byte-for-byte.
import {MeshoptEncoder as enc,MeshoptDecoder as dec} from 'meshoptimizer';
import fs from 'node:fs';
import assert from 'node:assert/strict';
await Promise.all([enc.ready,dec.ready]);
const bytes=fs.readFileSync('raw.glb');
const start=20+bytes.readUInt32LE(12);
const doc=JSON.parse(bytes.subarray(20,start));
assert.equal(doc.buffers.length,1);
assert.ok(doc.meshes.length>=9);
for(const m of doc.meshes)assert.equal(m.primitives.length,1);
const ext='EXT_meshopt_compression';
const pad=n=>(4-n%4)%4;
let offset=0;
const chunks=[];
for (const [i,b] of doc.bufferViews.entries()){
  const a=doc.accessors.find(x=>x.bufferView===i);
  const raw=bytes.subarray(start+8+b.byteOffset,start+8+b.byteOffset+b.byteLength);
  let data=raw;
  if(a){
    const mode=b.target===34963?'INDICES':'ATTRIBUTES';
    const stride=b.byteLength/a.count;
    data=enc.encodeGltfBuffer(raw,a.count,stride,mode);
    const test=Buffer.alloc(raw.length);
    dec.decodeGltfBuffer(test,a.count,stride,data,mode,'NONE');
    assert.ok(test.equals(raw));
    b.buffer=1;
    b.extensions={[ext]:{buffer:0,byteOffset:offset,byteLength:data.length,byteStride:stride,count:a.count,mode}};
  } else b.byteOffset=offset;
  chunks.push(data,Buffer.alloc(pad(data.length)));
  offset+=data.length+pad(data.length);
}
doc.extensionsUsed.push(ext);doc.extensionsRequired.push(ext);
doc.buffers=[{byteLength:offset},{byteLength:doc.buffers[0].byteLength,extensions:{[ext]:{fallback:true}}}];
const json=Buffer.from(JSON.stringify(doc)), n=json.length+pad(json.length);
const head=Buffer.alloc(20); head.write('glTF');head.writeUInt32LE(2,4);head.writeUInt32LE(28+n+offset,8);head.writeUInt32LE(n,12);head.write('JSON',16);
const bin=Buffer.alloc(8);bin.writeUInt32LE(offset);bin.write('BIN',4);
fs.writeFileSync('assets/tonpe.glb',Buffer.concat([head,json,Buffer.alloc(pad(json.length),32),bin,...chunks]));
console.log('Round trip verified. Raw',bytes.length,'packed',28+n+offset);
