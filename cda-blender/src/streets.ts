// SPDX-License-Identifier: AGPL-3.0-or-later
// Generated per-source triangle runs. Applied once during visual LOD0
// decoding, before the loader creates any GPU buffers. No physics changes.
import plans from '../assets/streets.json';

type Index=Uint16Array|Uint32Array;
type Batch={name:string;spans:[string,number,number][];indices:Index;colors?:Uint8Array};
type Rule={kind:string;n:number;ranges:number[]};
const table:Record<string,Record<string,Rule>>=plans.tiles;

function omit(ix:Index,runs:number[]):Index{
  if(!runs.length)return ix;
  // Source buffers may be shared by the offline decoder. Copy only the
  // surviving indices, without mutating those buffers or renumbering vertices.
  let length=ix.length;
  for(let i=0;i<runs.length;i+=2)length-=runs[i+1]-runs[i];
  const out=ix instanceof Uint16Array?new Uint16Array(length):new Uint32Array(length);
  let dst=0,src=0;
  for(let i=0;i<runs.length;i+=2){
    out.set(ix.subarray(src,runs[i]),dst);
    dst+=runs[i]-src;
    src=runs[i+1];
  }
  out.set(ix.subarray(src),dst);
  return out;
}

// Blender's offline decoder consumes unmerged GLB primitives.
export function streetPrimitive(id:string,name:string,indices:Index):Index{
  const rule=table[id]?.[name];
  if(!rule||rule.kind!=='cut'||indices.length!==rule.n*3)return indices;
  return omit(indices,rule.ranges.map(i=>3*i));
}

// Browser decoder packs detail into Blocks. Vertex intervals match the
// source spans, but their internal index order is not necessarily monotone.
export function correctStreets(id:string,revision:string|undefined,batches:Batch[]){
  if(revision!==plans.revision)return;
  const rules=table[id];
  if(!rules)return;
  const blocks=batches.find(b=>b.name==='Blocks');
  if(!blocks)return;
  const {indices:ix,colors}=blocks,runs:number[]=[];
  let cur=0;
  for(const [name,from,to] of blocks.spans){
    const rule=rules[name];
    if(!rule)continue;
    while(cur<ix.length&&ix[cur]<from)cur+=3;
    const start=cur;
    while(cur<ix.length&&ix[cur]<to)cur+=3;
    if(cur-start!==rule.n*3)continue;
    const {ranges:r}=rule;
    for(let i=0;i<r.length;i+=2){
      const lo=start+3*r[i],hi=start+3*r[i+1];
      if(rule.kind==='cut')runs.push(lo,hi);
      else if(rule.kind==='concrete'&&colors){
        // Mapped concrete is in Blocks with an asphalt base tint. Use
        // weathered cement on the existing rough detail material.
        for(let j=lo;j<hi;j++){
          const k=ix[j]*3;
          colors[k]=81;colors[k+1]=78;colors[k+2]=72;
        }
      }
    }
  }
  blocks.indices=omit(ix,runs);
}
