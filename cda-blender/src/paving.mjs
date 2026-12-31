// SPDX-License-Identifier: AGPL-3.0-or-later
// node src/paving.mjs [--preview] from cda-blender. One repeatable 38 m
// surface in RGB, a second independent map of the whole district in alpha.
// All aerial coordinates are metres in the existing Cuttack tangent frame.
import sharp from 'sharp';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const file=p=>fileURLToPath(new URL('../'+p,import.meta.url));
const N=2048, mask=N-1, pitch=N/38;
const rgba=Buffer.alloc(N*N*4);
const raw={width:N,height:N,channels:4};
const index=(x,y)=>4*((x&mask)+N*(y&mask));
let seed=90613699;
function rand(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296}
const smooth=t=>t<=0?0:t>=1?1:t*t*(3-2*t);
const mix=(x,y,a)=>x+a*(y-x);
const byte=x=>Math.round(Math.max(0,Math.min(255,x)));
const noiseTable=Float32Array.from({length:512*512},()=>2*rand()-1);
function noise(x,y,n){
  const u=x*n/N,v=y*n/N,i=Math.floor(u),j=Math.floor(v),m=n-1;
  const a=smooth(u-i),b=smooth(v-j);
  const l=i&m,r=(i+1)&m,t=(j&m)*512,s=((j+1)&m)*512;
  return mix(mix(noiseTable[t+l],noiseTable[t+r],a),mix(noiseTable[s+l],noiseTable[s+r],a),b);
}

function base(){
  for(let y=0;y<N;y++)for(let x=0;x<N;x++){
    const coarse=noise(x,y,8), fine=noise(x,y,128), frost=noise(x,y,512);
    const dust=noise(x,y,32)+.35*fine;
    const grain=(rand()+rand()+rand()-1.5)*26;
    const flint=rand()<.047?(rand()-.48)*92:0;
    const stain=12*smooth((coarse+.61*dust-.45)*3);
    const value=106+9*coarse+6*dust+7*fine+4*frost+grain+flint-stain;
    const warm=smooth(.24+.49*dust+.32*fine);
    const k=index(x,y);
    rgba[k]=byte(value+warm*11-2);
    rgba[k+1]=byte(value+warm*3);
    rgba[k+2]=byte(value-warm*8+2);
    // A nonzero floor keeps RGB intact throughout WebP compression.
    rgba[k+3]=24;
  }
}

function tint(x,y,v,a,warm=0){
  const k=index(x,y);
  rgba[k]=byte(mix(rgba[k],v+warm,a));
  rgba[k+1]=byte(mix(rgba[k+1],v,a));
  rgba[k+2]=byte(mix(rgba[k+2],v-warm,a));
}

function repairs(){
  // Different vintages of rolled tar with chipped rectangular edges and
  // aggregate repairs. Most align loosely with the two principal road axes.
  for(let j=0;j<86;j++){
    const cx=rand()*N,cy=rand()*N;
    const round=j%5===0;
    let w=(.18+.74*rand()**2)*pitch, h=(.27+1.37*rand()**1.7)*pitch;
    if(j<5){w=.17*pitch;h=(1.82+rand()*2)*pitch}
    const angle=(j%2)*Math.PI/2+(rand()-.5)*.36;
    const c=Math.cos(angle),s=Math.sin(angle),r=Math.ceil(w+h)+10;
    const tone=rand()<.75?67+rand()*19:115+rand()*22;
    for(let y=Math.floor(cy-r);y<=cy+r;y++)for(let x=Math.floor(cx-r);x<=cx+r;x++){
      const u=Math.abs((x-cx)*c+(y-cy)*s),v=Math.abs((y-cy)*c-(x-cx)*s);
      const d=round?(Math.hypot(u/w,v/h)-1)*Math.min(w,h):Math.max(u-w,v-h);
      if(d>7)continue;
      const e=d+noise(x,y,128)*2.7+noise(x,y,512)*1.59+(rand()-.5)*1.9;
      const seal=smooth(1.6-Math.abs(e+.64))*(.45+rand()*.38);
      if(e<2)tint(x,y,tone+(rand()+rand()-1)*31,.72*smooth(.5-e*.41));
      if(seal)tint(x,y,41,seal);
      if(e>0&&e<2.1&&rand()>.75)tint(x,y,173,.32,11);
    }
  }
}

function nick(x,y,u,v,r,opacity){
  const n=Math.max(1,Math.ceil(Math.hypot(u-x,v-y)));
  for(let i=0;i<=n;i++){
    const a=mix(x,u,i/n),b=mix(y,v,i/n);
    for(let j=Math.floor(b-1);j<=b+2;j++)for(let k=Math.floor(a-1);k<=a+2;k++){
      const d=Math.hypot(k-a,j-b);
      if(d<r+1.1)tint(k,j,153,.25*opacity*smooth((r+1.1-d)*1.1),9);
      if(d<r+.5)tint(k,j,30,opacity*smooth(r+.5-d));
    }
  }
}

function split(x,y,heading,n,width,branch=true){
  const start=heading;
  for(let i=0;i<n;i++){
    heading=mix(heading,start,.21)+(rand()-.5)*1.65;
    const l=1.5+rand()*6;
    const u=x+l*Math.cos(heading),v=y+l*Math.sin(heading);
    const r=width*(1-.68*i/n);
    nick(x,y,u,v,r,.77);
    if(branch&&rand()>.76)split(x,y,heading+(rand()>.5?1.22:-1.22),3+rand()*7,r*.72,false);
    x=u;y=v;
  }
}
base();
repairs();
for(let i=0;i<138;i++)split(rand()*N,rand()*N,2*Math.PI*rand(),7+rand()**2*26,.46+rand()*.73);
for(let i=0;i<18;i++){
  const x=rand()*N,y=rand()*N;
  for(let j=0;j<9;j++)split(x,y,j*.7,4+rand()*9,.78,true);
}

function district(){
  const layout=readFileSync(file('../scripts/world/cda_layout.py'),'utf8');
  const literal=layout.match(/^AREA = Polygon\((\[[\s\S]*?\])\)/m)?.[1];
  if(!literal)throw Error('CDA scenery boundary missing');
  const poly=JSON.parse(literal.replaceAll('(','[').replaceAll(')',']'));
  const graph=JSON.parse(readFileSync(file('../public/world/cuttack/road_graph.json'),'utf8'));
  const left=-10900,top=-3720,hx=8192/N,hz=3328/N;
  if(poly.some(([x,z])=>x<left||z<top||x>left+hx*N||z>top+hz*N))throw Error('Reframe the district atlas');
  const ground=new Float32Array(N*N), house=new Float32Array(N*N);
  const outside=(x,z)=>x<left-30||x>left+hx*N+30||z<top-30||z>top+hz*N+30;
  function stroke(x,z,X,Z,r,wall,age){
    const dx=X-x,dz=Z-z,den=dx*dx+dz*dz||1;
    const l=Math.max(0,Math.floor((Math.min(x,X)-r-left)/hx));
    const u=Math.min(N-1,Math.floor((Math.max(x,X)+r-left)/hx));
    const t=Math.max(0,Math.floor((Math.min(z,Z)-r-top)/hz));
    const b=Math.min(N-1,Math.floor((Math.max(z,Z)+r-top)/hz));
    for(let j=t;j<=b;j++)for(let i=l;i<=u;i++){
      const a=left+(i+.5)*hx-x,c=top+(j+.5)*hz-z;
      const f=Math.min(1,Math.max(0,(a*dx+c*dz)/den));
      const d=Math.hypot(a-f*dx,c-f*dz);
      if(d>=r)continue;
      const k=j*N+i;
      if(wall){
        // Damp earth and shadow at contact with existing building outlines.
        house[k]=Math.max(house[k],age*(1-smooth((d-.53)/(r-.53))));
      }else{
        // Denser, darker asphalt at street centres. A graded dusty edge along
        // both sides of each street follows the mapped width through bends.
        const level=age*(1-smooth((d-r+5.4)/5.4));
        ground[k]=Math.max(level,ground[k]);
      }
    }
  }
  let roads=0,walls=0;
  for(const e of graph.edges){
    if(e.bridge)continue;
    const a=graph.nodes[e.a],b=graph.nodes[e.b];
    if(outside(a.x,a.z)&&outside(b.x,b.z))continue;
    const main=/^(primary|secondary|tertiary)/.test(e.highway);
    stroke(a.x,a.z,b.x,b.z,e.width*.5+2.8,false,(main?1:.78)-.1*((Number(e.way)%29)||0)/29);
    roads++;
  }
  for(const f of graph.features){
    if(f.kind!=='building'||!f.points.length||outside(f.points[0][0],f.points[0][2]))continue;
    let a=f.points.at(-1);
    const age=.72+.26*((Number(f.id)%37)||0)/37;
    for(const p of f.points){
      stroke(a[0],a[2],p[0],p[2],6,true,age);
      a=p;
    }
    walls++;
  }
  let active=0;
  for(let y=0;y<N;y++){
    const z=top+(y+.5)*hz,cut=[];
    let a=poly.at(-1);
    for(const p of poly){
      if((p[1]>z)!==(a[1]>z))cut.push(p[0]+(z-p[1])*(a[0]-p[0])/(a[1]-p[1]));
      a=p;
    }
    cut.sort((a,b)=>a-b);
    for(let j=1;j<cut.length;j+=2){
      for(let x=Math.ceil((cut[j-1]-left)/hx-.5);x<(cut[j]-left)/hx-.5;x++){
        const k=y*N+x;
        const variation=13*noise(x,y,128)+7*noise(x,y,32)+6*noise(x,y,512);
        rgba[4*k+3]=byte(151+variation-64*ground[k]+92*house[k]*(1-ground[k]));
        active++;
      }
    }
  }
  console.log('Survey bounds:',roads,'segments,',walls,'building outlines,',active,'CDA texels');
}
district();
const path=file('assets/paving.webp');
const result=await sharp(rgba,{raw}).webp({quality:84,alphaQuality:100,effort:4,smartSubsample:true}).toFile(path);
const pixels=await sharp(path).ensureAlpha().raw().toBuffer();
for(let k=3;k<rgba.length;k+=4)if(rgba[k]!==pixels[k])throw Error('District mask changed');
console.log('Paving:',result.size,'bytes, district mask round-trip exact');
if(process.argv.includes('--preview')){
  await sharp(pixels,{raw}).removeAlpha().extract({left:380,top:455,width:1024,height:780}).png().toFile(file('qa/paving-tar.png'));
  await sharp(pixels,{raw}).extractChannel(3).resize(N,832,{fit:'fill'}).png().toFile(file('qa/paving-area.png'));
}
