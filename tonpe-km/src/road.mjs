// SPDX-License-Identifier: AGPL-3.0-or-later
// A 15 m cross-section and 96 m run of weathered asphalt, in metre units.
// The two ends wrap seamlessly. Paint, lighting, normals and the low-frequency
// tonal changes that break repetition are handled in the runtime material.
import sharp from 'sharp';
import {fileURLToPath} from 'node:url';
let seed=0x785dde7a;
function random(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed*2.3283064365386963e-10}
const W=768,H=4096,rx=W/15,ry=H/96;
const image=Buffer.alloc(W*H*3);
const clamp=v=>Math.max(0,Math.min(1,v));
const curve=t=>t*t*(3-2*t);
const smooth=(a,b,v)=>curve(clamp((v-a)/(b-a)));
const mix=(a,b,t)=>a+(b-a)*t;
const byte=v=>Math.max(0,Math.min(255,v+.5))|0;
const table=Float32Array.from({length:512*512},()=>random()*2-1);
function n(x,y,mask=511){
  x+=1024;y+=1024;
  let a=curve(x-(x|0)),b=curve(y-(y|0));
  let i=x&511,j=(y&mask)*512,k=((y+1)&mask)*512,r=(i+1)&511;
  return mix(mix(table[j+i],table[j+r],a),mix(table[k+i],table[k+r],a),b);
}
const repairs=[];
for(let j=0;j<28;j++){
  const cx=random()*6.2-3.1,cy=random()*96;
  repairs.push([cx,cy,.16+random()**2*1.05,.15+.87*random()**1.4,random()*.17-.085,random()*35-24]);
}
for(let j=0;j<H;j++){
  const y=j/ry;
  const relevant=repairs.map(([cx,cy,w,h,r,c])=>[cx,(y-cy+144)%96-48,w,h,r,c]).filter(q=>Math.abs(q[1])<1.45);
  for(let i=0;i<W;i++){
    const x=(i-W/2)/rx,d=Math.abs(x);
    const cloud=n(x/2.2,j/128,31),stone=n(x*6,j/8),silt=n(x*2.3,j/16,255);
    const crumb=(random()+random()+random()-1.5)*26;
    const scatter=(random()>.966?(random()-.54)*85:0);
    let lum=112 + 7*cloud + 7*silt + 5*stone + crumb + scatter;
    // Travelling in both directions gradually polishes four irregular bands.
    const step= d + .092*n(x,j/512,7)+.053*n(x*2,j/128,31)+.033*silt;
    const rut=1-smooth(.04,.495,Math.min(Math.abs(step-.995),Math.abs(step-2.45)));
    lum-=(13+4*cloud)*rut;
    lum+=n(x*9,j/128,31)*3;
    // Oxidized paving joins and occasional loose, broken repair margins.
    for(const [cx,dy,w,h,r,c] of relevant){
      const u=(x-cx)+r*dy, v=dy-(x-cx)*r;
      const wv=Math.abs(u)-w,hv=Math.abs(v)-h;
      const e=Math.max(wv,hv)+.039*stone+.038*silt+crumb*.0008;
      if(e<.025)lum+=c*(1-smooth(-.04,.025,e)) - 22*(1-smooth(.001,.039,Math.abs(e+.02)));
    }
    const edges=d+.072*stone+.126*silt+.105*cloud+.003*crumb;
    const dust=smooth(2.67,3.58,edges);
    const shoulder=smooth(3.47,3.82,d);
    lum+=dust*(26+8*cloud)-11*smooth(3.385,3.53,d);
    // Brown compacted earth, sandy aggregate and runoff darkening.
    const bank=142+12*cloud+11*silt+11*stone+crumb*1.65+scatter*1.35
      +8*n(x*16,j/128,31)+12*n(x/2,j/512,7)-19*smooth(4.68,5.4,d);
    lum=mix(lum,bank,shoulder);
    const warmth=.37*dust+.63*shoulder;
    const k=3*(W*j+i);
    image[k]=byte(lum+18*warmth);
    image[k+1]=byte(lum+1.3-2*warmth);
    image[k+2]=byte(lum+1.1-31*warmth);
  }
}
function stamp(x,y,c,alpha){
  if(x<0||x>=W)return;
  const k=3*((x|0)+W*((y|0)&4095));
  for(let i=0;i<3;i++)image[k+i]=byte(mix(image[k+i],c[i],alpha));
}
function scratch(x,y,u,v,r,c,opacity){
  const steps=Math.ceil(Math.hypot(u-x,v-y)*1.7);
  for(let t=0;t<=steps;t++){
    const px=mix(x,u,t/(steps||1)),py=mix(y,v,t/(steps||1));
    const ix=Math.floor(px),iy=Math.floor(py);
    for(let i=ix-1;i<=ix+1;i++) for(let j=iy-1;j<=iy+1;j++) {
      stamp(i,j,c,opacity*clamp(r+.53-Math.hypot(i-px,j-py)));
    }
  }
}
function split(x,y,dx,dy,m,r,branch){
  let angle=Math.atan2(dy,dx);
  for(let t=0;t<m;t++){
    angle+=(random()-.5)*1.46;
    const l=2+random()*7;
    const u=x+l*Math.cos(angle),v=y+l*Math.sin(angle);
    const rad=r*(1-.72*t/m);
    scratch(x+.6,y+.9,u+.6,v+.9,rad+.63,[167,158,135],.19);
    scratch(x,y,u,v,rad,[33,33,31],.7);
    if(branch&&random()>.83)split(x,y,-dy*(random()>.5?1:-1),dx,Math.floor(random()*8+3),rad*.71,false);
    x=u;y=v;
  }
}
for(let i=0;i<41;i++)split((random()*6.3-3.15)*rx+W/2,random()*H,random()-.52,.7,3+random()*20,.36+random()*.77,true);
for(let i=0;i<6;i++){
  let x=W/2+rx*(random()-.5)*3,y=random()*H;
  for(let j=0;j<50;j++){
    const u=x+random()*2-1,v=y+random()*4;
    scratch(x,y,u,v,.76,[49,49,47],.51);
    x=u;y=v;
  }
}
// Individual broad leaves and windrows backed by contact shadows.
for(let i=0;i<5400;i++){
  const side=random()>.5?1:-1, x=W/2+side*rx*(3.34+random()**1.6*2.9-(random()>.938?random()*1.3:0));
  const y=random()*H;
  if(n(x/72,y/64,63)<-.12&&random()<.86)continue;
  const a=random()*Math.PI*2,r=random()**1.5*5.1+1.4;
  const u=x+r*Math.cos(a),v=y+r*Math.sin(a);
  const colors=[[183,143,57],[107,74,30],[136,93,36],[136,80,40],[107,106,27],[170,109,48],[196,162,91],[78,86,31]];
  const col=colors[(random()*colors.length)|0];
  scratch(x+.6,y+1.2,u+.6,v+1.2,r*.2+.5,[31,28,24],.59);
  scratch(x,y,u,v,r*.19,col,.91);
  scratch(x,y,u,v,r*.06,[225,183,97],.49);
}
const src=sharp(image,{raw:{width:W,height:H,channels:3}});
await src.webp({quality:84,effort:4,smartSubsample:true}).toFile(fileURLToPath(new URL('../assets/road.webp',import.meta.url)));
