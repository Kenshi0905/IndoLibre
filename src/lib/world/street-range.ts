// SPDX-License-Identifier: AGPL-3.0-or-later
import type { MarketGeometry } from './bazaar-geometry';

// Bucket the dense street details once in the worker. Bucket 64 contains
// complete buildings and must remain visible out to the normal tile LOD.
const step=500/8;
const cell=(p:number)=>Math.max(0,Math.min(7,Math.floor(p/step)));
export function packStreetCells(data:MarketGeometry) {
  const {positions:p,indices:ix,blockStart,propStart}=data;
  if(data.far||ix.length<30000)return;
  const tags=new Uint8Array(ix.length/3), ends=new Uint32Array(65);
  for(let i=0;i<ix.length;i+=3) {
    const j=ix[i];
    const id=j>=blockStart&&j<propStart ? 64 : cell(p[j*3])+8*cell(p[j*3+2]);
    tags[i/3]=id;
    ends[id]+=3;
  }
  let offset=0;
  for(let i=0;i<ends.length;i++){
    const n=ends[i];
    ends[i]=offset;
    offset+=n;
  }
  const out=new Uint32Array(ix.length);
  for(let i=0;i<ix.length;i+=3){
    const id=tags[i/3], k=ends[id];
    out[k]=ix[i];out[k+1]=ix[i+1];out[k+2]=ix[i+2];
    ends[id]+=3;
  }
  data.indices=out;
  data.cellEnds=ends;
}

// Keep a single indexed draw. Repack only after a nonempty cell enters or
// leaves range. No vertex or texture upload, layout generation or sorting.
export function streetRange(ix:Uint32Array,ends:Uint32Array,commit:(n:number)=>void) {
  const original=ix.slice(),mask=new Uint8Array(65);
  let prevX=Infinity,prevZ=Infinity;
  return (x:number,z:number)=>{
    if((x-prevX)**2+(z-prevZ)**2<12**2)return;
    prevX=x;prevZ=z;
    let changed=false;
    for(let i=0;i<ends.length;i++) {
      if(ends[i]===(ends[i-1]??0))continue;
      const dx=Math.max(0,Math.abs(x-(i%8+.5)*step)-step/2);
      const dz=Math.max(0,Math.abs(z-(Math.floor(i/8)+.5)*step)-step/2);
      const on=Number(i===64 || dx*dx+dz*dz<(mask[i]?265:240)**2);
      if(on!==mask[i]){mask[i]=on;changed=true;}
    }
    if(!changed)return;
    let n=0;
    for(let i=0;i<ends.length;i++)if(mask[i]){
      const start=ends[i-1]??0;
      ix.set(original.subarray(start,ends[i]),n);
      n+=ends[i]-start;
    }
    commit(n);
  };
}
