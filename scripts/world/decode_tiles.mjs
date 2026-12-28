// SPDX-License-Identifier: AGPL-3.0-or-later
// Undo meshopt.mjs without changing primitive order or tightly packed accessor bytes.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import { MeshoptDecoder } from 'meshoptimizer';

const ext='EXT_meshopt_compression';
await MeshoptDecoder.ready;
for (const [file,out] of JSON.parse(readFileSync(0,'utf8'))) {
  const bytes=readFileSync(file), end=20+bytes.readUInt32LE(12);
  const doc=JSON.parse(bytes.toString('utf8',20,end));
  assert.equal(doc.asset.generator,'IndoLibre');
  assert.deepEqual(doc.extensionsRequired,[ext]);
  assert.deepEqual(doc.extensionsUsed,[ext]);
  assert.equal(doc.buffers.length,2);
  const compressed=bytes.subarray(end+8);
  const raw=Buffer.alloc(doc.buffers[1].byteLength);
  let offset=0;
  for(const view of doc.bufferViews) {
    offset=Math.ceil(offset/4)*4;
    const target=raw.subarray(offset,offset+view.byteLength);
    assert.equal(target.length,view.byteLength);
    const meta=view.extensions?.[ext];
    const source=meta??view;
    assert.equal(source.buffer,0);
    const chunk=compressed.subarray(source.byteOffset,source.byteOffset+source.byteLength);
    assert.equal(chunk.length,source.byteLength);
    if(meta){
      assert.equal(view.buffer,1);
      assert.equal(view.byteOffset,offset);
      assert.equal(target.length,meta.count*meta.byteStride);
      MeshoptDecoder.decodeGltfBuffer(target,meta.count,meta.byteStride,chunk,meta.mode,meta.filter??'NONE');
      delete view.extensions;
    } else chunk.copy(target);
    view.buffer=0;
    view.byteOffset=offset;
    offset+=view.byteLength;
  }
  assert.equal(raw.length,offset);
  delete doc.extensionsRequired;
  delete doc.extensionsUsed;
  doc.buffers=[{byteLength:raw.length}];
  const json=Buffer.from(JSON.stringify(doc));
  const head=Buffer.from(bytes.subarray(0,20));
  const body=Buffer.from(bytes.subarray(end,end+8));
  const jsonPad=Buffer.alloc((-json.length)&3,32), rawPad=Buffer.alloc((-raw.length)&3);
  head.writeUInt32LE(28+json.length+jsonPad.length+raw.length+rawPad.length,8);
  head.writeUInt32LE(json.length+jsonPad.length,12);
  body.writeUInt32LE(raw.length+rawPad.length,0);
  writeFileSync(out,Buffer.concat([head,json,jsonPad,body,raw,rawPad]),{flag:'wx'});
}
