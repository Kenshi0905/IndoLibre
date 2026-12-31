// SPDX-License-Identifier: AGPL-3.0-or-later
// Tileable diffuse earth for a 14 m square in the Dr Tonpe Road plantation.
// Noise fields and object painting both wrap in the same texture coordinates.
import sharp from 'sharp';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const n=2048,mask=n-1,area=n*n,tau=Math.PI*2;
const rgb=new Float32Array(3*area);
const green=new Float32Array(area),litter=new Float32Array(area);
let seed=0xda68e02;
function rand(){
  seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;
  return (seed>>>0)/4294967296;
}
const pick=arr=>arr[(rand()*arr.length)|0];
const index=(x,y)=>(y&mask)*n+(x&mask);
const clip=x=>Math.max(0,Math.min(1,x));
const smooth=x=>x*x*(3-2*x);
function noise(cells){
  const v=Float32Array.from({length:cells*cells},()=>2*rand()-1);
  return (x,y)=>{
    const u=x*cells/n+cells,vv=y*cells/n+cells;
    const i=u|0,j=vv|0,t=smooth(u-i),s=smooth(vv-j);
    const a=i%cells,b=(i+1)%cells,p=(j%cells)*cells,q=((j+1)%cells)*cells;
    return (1-s)*(v[p+a]*(1-t)+v[p+b]*t)+s*(v[q+a]*(1-t)+v[q+b]*t);
  };
}
const broad=noise(4),soil=noise(8),shade=noise(11),moss=noise(7);
const warp=noise(19),detail=noise(43),clumps=noise(107),bits=noise(270),fines=noise(828);
for(let y=0;y<n;y++)for(let x=0;x<n;x++){
  const j=index(x,y),k=j*3;
  const x1=x+33*warp(x,y)+11*detail(x,y),y1=y+41*warp(x+38,y+94)+14*detail(x-42,y);
  const a=broad(x1,y1),b=soil(x1,y1),c=shade(x1,y1);
  const d=detail(x1,y1),g=clumps(x,y),h=bits(x,y),f=fines(x,y);
  const grit=(rand()+rand()+rand()-1.5);
  const blade=clip(.06+.69*moss(x1,y1)+.42*c+.31*d+.216*g+.24*h);
  green[j]=blade;
  const flakes=clip(.41+.37*b+.3*a+.23*d+.21*g-.29*blade);
  litter[j]=flakes;
  const ochre=17*b+15*c+9*d;
  const value=15*a+8*b+6*c+5*d+9*g+13*h+18*f+grit*23-12*flakes;
  // Vary the soil colour at several scales beneath the mineral grit.
  rgb[k]=127+value+ochre*.4-40*blade;
  rgb[k+1]=104+value*.89+ochre*.15-8*blade;
  rgb[k+2]=75+value*.78-ochre*.14-33*blade;
}

function paint(j,c,light,alpha){
  const i=3*j;
  for(let q=0;q<3;q++)rgb[i+q]+=(c[q]*light-rgb[i+q])*alpha;
}
function dim(j,value){
  const i=3*j;
  rgb[i]*=value;rgb[i+1]*=value;rgb[i+2]*=value;
}

const rocks=[[148,127,100],[160,136,103],[118,113,101],[108,86,72],[176,162,127],[105,95,77],[84,74,62]];
for(let i=0;i<57000;i++){
  const x=rand()*n,y=rand()*n;
  const r=.46+3.91*rand()**5,aspect=.46+.53*rand();
  const turn=rand()*tau,c=Math.cos(turn),s=Math.sin(turn);
  const base=pick(rocks),edge=rand()*tau;
  for(let v=Math.floor(y-r-1);v<y+r+2;v++)for(let u=Math.floor(x-r-1);u<x+r+2;u++){
    const dx=u-x,dy=v-y,t=c*dx+s*dy,b=(s*dx-c*dy)/aspect;
    const q=Math.sqrt(t*t+b*b)/r;
    const j=index(u,v);
    if(q<1.42)dim(j,1-.51*clip(1.46-q));
    if(q>1.18)continue;
    const outer=1+.125*Math.cos(4*Math.atan2(t,b)+edge)+.083*Math.sin(t+3*b);
    const light=1.06-.19*q-.265*(dy+dx*.54)/r+rand()*.18;
    paint(j,base,light,clip((outer-q)*r+.37));
  }
}

// Segment with a shaded lower edge and a soft contact shadow. Subpixel
// widths keep fine dry grass and branch tips from breaking into dots.
function twig(x,y,a,b,r,c){
  const dx=a-x,dy=b-y,len2=dx*dx+dy*dy;
  if(len2<.01)return;
  const steps=Math.ceil(Math.sqrt(len2));
  for(let i=0;i<steps;i++){
    const t=i/steps,xx=x+t*dx,yy=y+t*dy,rad=r*(1-.68*t);
    const outer=rad+1.52;
    for(let v=Math.floor(yy-outer);v<=yy+outer;v++)for(let u=Math.floor(xx-outer);u<=xx+outer;u++){
      const d=Math.hypot(u-xx,v-yy);
      const j=index(u,v);
      if(d>=outer)continue;
      if(d>rad+.2)dim(j,1-.133*clip(outer-d));
      else paint(j,c,1.17-.24*(v-yy)/rad+.16*rand(),clip(rad+.49-d));
    }
  }
}

for(let i=0;i<1250;i++){
  let x=n*rand(),y=n*rand(),theta=tau*rand();
  const stick=pick([[84,57,34],[130,91,59],[66,51,36],[114,81,45],[145,122,91]]);
  const len=6+89*rand()**4;
  const rad=.59+len*.016;
  for(let j=0;j<4;j++){
    theta+=rand()*.76-.38;
    const a=x+Math.cos(theta)*len/4,b=y+Math.sin(theta)*len/4;
    twig(x,y,a,b,rad*(1-.18*j),stick);
    if(rand()<.31&&len>29){
      const dir=theta+pick([-.71,.87]);
      twig(x,y,x+.2*len*Math.cos(dir),y+.2*len*Math.sin(dir),rad*.67,stick);
    }
    x=a;y=b;
  }
}

const straw=[[160,146,80],[174,155,108],[111,104,52],[135,128,71],[172,159,94]];
const grass=[[87,99,41],[108,121,39],[102,127,53],[132,146,64],[75,89,33],[93,110,42],[92,103,48]];
for(let i=0;i<52000;i++){
  const x=n*rand(),y=n*rand(),j=index(x,y);
  const g=green[j];
  if(rand()>.031+g*1.62)continue;
  const dir=rand()*tau;
  const wet=rand()<.33+g;
  const count=4+7*rand();
  for(let k=0;k<count;k++){
    const turn=dir+(rand()-.5)*4.72;
    const len=2.5+rand()*(wet?10:14);
    twig(x+rand()*5,y+rand()*5,x+len*Math.cos(turn),y+len*Math.sin(turn),
      .46+rand()*.83,pick(wet?grass:straw));
  }
}

// A leaf is shaded across its bent central vein. Vary edge damage, fold,
// taper and pigmentation independently so the litter breaks up at eye level.
const dry=[[162,105,47],[143,88,36],[182,124,59],[174,109,33],[146,111,64],
           [174,122,52],[121,79,34],[105,67,37],[122,86,47],[192,145,64],
           [184,142,83],[100,79,48],[165,132,77],[147,104,52],[141,82,36]];
function leaf(x,y,theta,length,width,base){
  const dx=Math.cos(theta),dy=Math.sin(theta),elbow=(rand()-.5)*width*.96;
  const radius=.5*length+Math.abs(elbow)+width*.5;
  const tint=.82+rand()*.36,phase=rand()*tau,fold=(rand()>.5?1:-1)*(.16+.26*rand());
  const chew=.1+rand()*.8,scar=rand()>.65?1:0;
  for(let v=Math.floor(y-radius);v<y+radius+1;v++)for(let u=Math.floor(x-radius);u<x+radius+1;u++){
    const along=(dx*(u-x)+dy*(v-y))/length+.5;
    if(along<0||along>1)continue;
    const middle=4*along*(1-along);
    const across=-dy*(u-x)+dx*(v-y)-elbow*middle;
    let side=width*.5*middle*(1.29-along*.58);
    if(scar&&across>0)side-=width*.31*Math.max(0,1-22*Math.abs(along-chew));
    const j=index(u,v);
    const outer=Math.abs(across)-side;
    if(outer>2.2)continue;
    if(outer>.33){
      dim(j,1-.33*clip((2.22-outer)*.5));
      continue;
    }
    const q=across/(side+.11);
    const veins=Math.max(0,Math.cos(38*along-3*Math.abs(q)+phase))**6;
    const spot=rand();
    const key=1+Math.sign(q)*fold-.17*Math.abs(q)+.13*veins+.21*clip(.76-Math.abs(across));
    const depth=(.94+.17*Math.sin(4.35*along+phase))*key*tint+spot*.21-(spot<.048?.42:0);
    paint(j,base,depth,clip(.46-outer));
  }
}
for(let i=0;i<40500;i++){
  const x=rand()*n,y=rand()*n,j=index(x,y);
  if(rand()>.18+litter[j]*1.01)continue;
  const len=5+rand()**1.32*20;
  leaf(x,y,tau*rand(),len,len*(.18+.41*rand()),pick(rand()<.085?grass:dry));
}
// Sparse broadleaf volunteers in the greener patches.
for(let i=0;i<890;i++){
  const x=rand()*n,y=rand()*n,j=index(x,y);
  if(rand()>.058+green[j])continue;
  const count=4+Math.floor(5*rand()),angle=rand()*tau;
  for(let k=0;k<count;k++){
    const turn=angle+tau*(k+.2*rand())/count;
    const len=7+rand()*16;
    leaf(x+len*.446*Math.cos(turn),y+len*.446*Math.sin(turn),turn,len,len*.42,pick(grass));
  }
}
const bytes=Buffer.alloc(rgb.length);
const total=[0,0,0],target=[121,105,71];
for(let i=0;i<rgb.length;i++)total[i%3]+=rgb[i];
const correction=total.map((v,c)=>target[c]-v/area);
total.fill(0);
for(let i=0;i<rgb.length;i++){
  const c=i%3;
  bytes[i]=Math.min(255,Math.max(0,Math.round(rgb[i]+correction[c])));
  total[c]+=bytes[i];
}
const file=path.join(root,'assets/soil.webp');
const result=await sharp(bytes,{raw:{width:n,height:n,channels:3}})
  .webp({quality:93,effort:4,smartSubsample:true}).toFile(file);
console.log('Dr Tonpe Road 14 m soil',result.size,'bytes. sRGB mean',total.map(v=>Math.round(v/area)));
