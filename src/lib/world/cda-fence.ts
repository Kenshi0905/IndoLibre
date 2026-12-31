// SPDX-License-Identifier: AGPL-3.0-or-later
// Dr Tonpe Road. Taut wire and pale-tipped cement posts share the street
// batch's neutral swatch, flat shading and two-sided shadow pass.
const linear = Uint8Array.from({length:256}, (_,i) =>
  Math.round(255*(i<=10 ? i/3294.6 : ((i/255+.055)/1.055)**2.4)));
const cement = [0x809282,0x849688,0x768975,0x949e87];
const wire = [0x594237,0x55463c,0x684e41,0x4f443c];

/** Each row gives two ground points in world metres followed by a seed.
 * Adjacent spans share a post even when the survey direction reverses. */
export function appendFence(rows: number[][], ox: number, oz: number,
  positions: number[], colors: number[], indices: number[]): void {
  const posts = new Set<string>();
  function vertex(x:number, y:number, z:number, color:number) {
    const index = positions.length/3;
    positions.push(x-ox,y,z-oz);
    colors.push(linear[color>>16],linear[color>>8&255],linear[color&255]);
    return index;
  }
  function quad(a:number,b:number,c:number,d:number) {
    indices.push(a,b,c, a,c,d);
  }
  function post(x:number,y:number,z:number,dx:number,dz:number) {
    const u = Math.round(x*1000), v = Math.round(z*1000);
    const key = u+','+Math.round(y*1000)+','+v;
    if (posts.has(key)) return;
    posts.add(key);
    // Coordinate-based weathering also agrees at adjoining tile boundaries.
    const hash = Math.imul(u,0x45d9f3b)^Math.imul(v,0x27d4eb2d);
    const top = y+1.52+((hash>>>9)&63)*.001;
    const shade = cement[(hash>>>6)&3];
    const cap = hash&256 ? 0xdad7bc : 0xc6c7ad;
    const i = positions.length/3;
    function ring(h:number,r:number,color:number) {
      const a = r*dx, b = r*dz;
      vertex(x-a-b,h,z+a-b,color); vertex(x+a-b,h,z+a+b,color);
      vertex(x+a+b,h,z-a+b,color); vertex(x-a+b,h,z-a-b,color);
    }
    ring(y-.18,.061,0x4c5948);
    ring(top,.051,shade);
    // Some posts retain limewash on both broad faces. Give the unpainted
    // ones the same sun-bleached cap, with moss staining the buried foot.
    const washed = (hash&1024)!==0;
    if (washed) ring(top-.147,.051+.01*.147/(top-y+.18),shade);
    ring(top,.051,cap);
    const capIndex = i+(washed?12:8);
    for (let j=0;j<4;j++) {
      const k = (j+1)%4;
      if (washed && j%2===0) {
        quad(i+j,i+k,i+8+k,i+8+j);
        quad(i+8+j,i+8+k,capIndex+k,capIndex+j);
      } else quad(i+j,i+k,i+4+k,i+4+j);
    }
    quad(capIndex,capIndex+1,capIndex+2,capIndex+3);
  }
  for (const [x,y,z,u,h,v,seed] of rows) {
    const length = Math.hypot(u-x,v-z);
    if (!(length>.01)) continue;
    const dx = (u-x)/length, dz = (v-z)/length;
    post(x,y,z,dx,dz);
    post(u,h,v,dx,dz);
    // Three slender vertical ribbons follow the grade and terminate inside
    // the post. No duplicate back faces, cylinders or line draw calls.
    for (let j=0;j<3;j++) {
      const level = .433+j*.455, color = wire[(seed+j)&3];
      const i = vertex(x,y+level,z,color);
      vertex(u,h+level,v,color);
      vertex(u,h+level+.019,v,color);
      vertex(x,y+level+.019,z,color);
      quad(i,i+1,i+2,i+3);
    }
  }
}
