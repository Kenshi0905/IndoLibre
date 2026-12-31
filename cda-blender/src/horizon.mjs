// SPDX-License-Identifier: AGPL-3.0-or-later
// Orthographic colour and coverage from the Blender masters. Two azimuths
// per tree allow a quiet transition to the distant crossed planes.
import sharp from 'sharp';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('../',import.meta.url)));
const meshes=JSON.parse(readFileSync('../tonpe-km/assets/branches.json'));
const {data,info}=await sharp('../tonpe-km/assets/botany.webp').ensureAlpha().raw().toBuffer({resolveWithObject:true});
const S=512,W=S*2,H=S*3,image=Buffer.alloc(W*H*4);
const depth=new Float32Array(W*H).fill(-100);
for(const [row,kind] of ['tree','canopy','grove'].entries())for(let col=0;col<2;col++){
  const {p,uv,c}=meshes[kind];
  const vertex=i=>{
    let [x,y,z]=p.slice(i*3,i*3+3);
    if(col)[x,z]=[z,-x];
    return [(col+.5+x*.475)*S,(row+(.965-.923*y))*S,z,uv[i*2],uv[i*2+1],c[i],y];
  };
  function draw(a,b,c){
    const dx=b[0]-a[0],dy=b[1]-a[1],ex=c[0]-a[0],ey=c[1]-a[1],det=dx*ey-ex*dy;
    if(Math.abs(det)<1e-6)return;
    const bark=a[3]>.5&&a[4]<.5;
    const start=Math.floor(Math.min(a[0],b[0],c[0])),end=Math.ceil(Math.max(a[0],b[0],c[0]));
    for(let y=Math.floor(Math.min(a[1],b[1],c[1]));y<Math.ceil(Math.max(a[1],b[1],c[1]));y++){
      for(let x=start;x<end;x++){
        const X=x+.5-a[0],Y=y+.5-a[1],v=(X*ey-Y*ex)/det,w=(dx*Y-dy*X)/det,u=1-v-w;
        if(v<0||w<0||u<0)continue;
        const at=i=>u*a[i]+v*b[i]+w*c[i],z=at(2),i=y*W+x;
        if(z<depth[i])continue;
        const t=4*(Math.floor(at(3)*info.width)+Math.floor((1-at(4))*info.height)*info.width);
        if(data[t+3]<87)continue;
        const gain=Math.pow(at(5)*(bark?1.18:1.24)*(.68+.43*at(6)+.1*z),1/2.2);
        for(let k=0;k<3;k++)image[i*4+k]=Math.min(255,data[t+k]*gain);
        image[i*4+3]=255;
        depth[i]=z;
      }
    }
  }
  for(let i=0;i<c.length;i+=4){
    const a=vertex(i),b=vertex(i+1),d=vertex(i+2),e=vertex(i+3);
    draw(a,b,d);draw(a,d,e);
  }
}
await sharp(image,{raw:{width:W,height:H,channels:4}}).resize(W/2,H/2).webp({quality:93,alphaQuality:100}).toFile('assets/horizon.webp');
