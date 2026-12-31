// SPDX-License-Identifier: AGPL-3.0-or-later
import { MeshoptDecoder as decoder } from 'meshoptimizer';

self.onmessage=async({data:{id}})=>{
  try{
    const [res]=await Promise.all([fetch('/cda/cells/'+id+'.bin'),decoder.ready]);
    if(!res.ok)throw Error(id+' HTTP '+res.status);
    const bytes=new Uint8Array(await res.arrayBuffer());
    const header=new DataView(bytes.buffer);
    const u32=(i:number)=>header.getUint32(i*4,true);
    if(u32(0)!==0x31414443 || u32(1)>1500000 || u32(2)>2500000)throw Error('Invalid geometry '+id);
    const buffers:ArrayBuffer[]=[];
    let offset=32;
    for(let i=0;i<5;i++){
      const count=i===4?u32(2):u32(1),stride=i?4:8;
      const dst=new Uint8Array(count*stride);
      decoder.decodeGltfBuffer(dst,count,stride,bytes.subarray(offset,offset+=u32(i+3)),i===4?'INDICES':'ATTRIBUTES','NONE');
      buffers.push(dst.buffer);
    }
    if(offset!==bytes.byteLength)throw Error('Truncated geometry '+id);
    self.postMessage({id,buffers},buffers);
  }catch(error){
    self.postMessage({id,error:String(error)});
  }
};
