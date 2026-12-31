// SPDX-License-Identifier: AGPL-3.0-or-later
import type { TileBatch } from './tile-packets';

// A large residential land-use polygon runs under the actual plantation.
// Tint only its terrain vertices. Preserve every road, path, park and kerb.
export function forestFloor(batches:TileBatch[], field:string) {
  const cover=Float32Array.from(Array.from(field,c=>parseInt(c,17)/16));
  for(const {pos,colors,pattern,spans} of batches) {
    if(!colors)continue;
    for(const [name,start,end] of spans) {
      if(name!=='Land_residential') continue;
      for(let i=start;i<end;i++) {
        const x=Math.max(0,Math.min(25,pos[3*i]/20)), z=Math.max(0,Math.min(25,pos[3*i+2]/20));
        const a=Math.min(24,Math.floor(x)), b=Math.min(24,Math.floor(z));
        const k=a+b*26, u=x-a, v=z-b;
        const f=(cover[k]*(1-u)+cover[k+1]*u)*(1-v)+(cover[k+26]*(1-u)+cover[k+27]*u)*v;
        const shade=Math.min(1,f*1.6);
        const warmth=Math.sin(x*18*Math.PI/25)*Math.cos(z*12*Math.PI/25);
        const tint=[34+warmth*10,41+warmth*3,12+warmth*4];
        for(let c=0;c<3;c++) colors[3*i+c]=Math.round(colors[3*i+c]*(1-shade)+shade*tint[c]);
        // Gravel grain uses the existing material and retains the depth offset.
        if(pattern)pattern[i]=(pattern[i]&4)|2;
      }
    }
  }
}
