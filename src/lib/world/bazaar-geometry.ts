// SPDX-License-Identifier: AGPL-3.0-or-later
// Procedural market kit. The worker builds one indexed surface per near tile.
// Distances and rooflines come from market_layout.py, never the camera.
import { buildMarketProps, type MarketSite, type MarketBuffers } from './market-props';
import { appendHomes } from './cda-homes';
import { appendBlocks } from './cda-blocks';
import { appendFence } from './cda-fence';

export interface MarketLayout {
  fronts:number[][];
  props?:number[][];
  wires?:number[][];
  homes?:number[][];
  blocks?:number[][];
  fences?:number[][];
  trees?:(number|string)[][];
}
export interface MarketGeometry {
  cellEnds?:Uint32Array;
  positions:Float32Array; colors:Uint8Array; indices:Uint32Array; uv:Float32Array;
  boards:number[][]; frontEnd:number; fenceStart:number; homeStart:number; blockStart:number; propStart:number;
  counts:MarketBuffers['counts']; far:boolean;
}
export const CELL_W=224, CELL_H=64, COLUMNS=8, SIGN_ROW=7;
const paints=[0x3a8584,0x2f6793,0x497452,0x645343,0x1c6470,0xaa402a,0x418183,0x796760];
const fabric=[0xce8d28,0x8c2146,0xd44527,0x257778,0x4e8ba0,0xe0b74b,0x885b94,0xc86634];
const sheet=[0x9f9483,0x647076,0x766e59,0x837665,0x5c7978,0x95422f];
const dark=0x211f20, metal=0x5b5450, pale=0xcabca2, wood=0x71513a;
const linear=Uint8Array.from({length:256},(_,i)=>Math.round(255*(i<=10?i/3294.6:((i/255+.055)/1.055)**2.4)));
export function bazaarGeometry(layout:MarketLayout, ox:number, oz:number, far=false):MarketGeometry {
  const p:number[]=[], c:number[]=[], uv:number[]=[], ix:number[]=[], boards:number[][]=[];
  const W=CELL_W*COLUMNS, H=CELL_H*(Math.ceil(layout.fronts.length/COLUMNS)+SIGN_ROW);
  const plainX=32/W,plainY=32/H;
  let x=0,y=0,z=0,nx=0,nz=0;
  function vertex(a:number,b:number,d:number,col:number,u=plainX,v=plainY) {
    p.push(x+a*nz+d*nx,y+b,z-a*nx+d*nz);
    c.push(linear[(col>>16)&255],linear[(col>>8)&255],linear[col&255]);
    uv.push(u,v);
  }
  function quad() {
    const n=p.length/3;
    ix.push(n,n+1,n+2,n,n+2,n+3);
  }
  // Coordinates are in wall space. The extrusion is positive towards the road.
  function front(a:number,b:number,l:number,h:number,d:number,col:number) {
    quad();vertex(a,l,d,col);vertex(b,l,d,col);vertex(b,h,d,col);vertex(a,h,d,col);
  }
  function roof(a:number,b:number,back:number,tip:number,h:number,fall:number,col:number) {
    quad();vertex(a,h-fall,tip,col);vertex(b,h-fall,tip,col);vertex(b,h,back,col);vertex(a,h,back,col);
  }
  function side(a:number,l:number,h:number,back:number,tip:number,col:number) {
    quad();vertex(a,l,back,col);vertex(a,l,tip,col);vertex(a,h,tip,col);vertex(a,h,back,col);
  }
  // Replace the neutral swatch of the last panel with a fitted atlas cell.
  function finish(id:number,flip=false) {
    const a=id%COLUMNS*CELL_W;
    const b=CELL_H*(1+Math.floor(id/COLUMNS)*3);
    for(let i=0;i<4;i++) {
      const right=(i===1||i===2)!==flip;
      uv[uv.length-8+i*2]=(a+(right?CELL_W-2:2))/W;
      uv[uv.length-7+i*2]=(b+(i<2?3*CELL_H-2:2))/H;
    }
  }
  function slab(a:number,b:number,l:number,h:number,back:number,tip:number,col:number) {
    front(a,b,l,h,tip,col);roof(a,b,back,tip,h,0,col);
    side(a,l,h,back,tip,col);side(b,l,h,back,tip,col);
  }
  for (const [X,Y,Z,NX,NZ,width,seed,district,top,depth,stall,type] of layout.fronts) {
    x=X-ox;y=Y;z=Z-oz;nx=NX;nz=NZ;
    let state=seed;
    const random=()=>((state=Math.imul(state,1664525)+1013904223|0)>>>0)/4294967296;
    const pick=(a:number[])=>a[Math.floor(a.length*random())];
    const tint=pick(paints), tin=pick(sheet), w=width/2-.014;
    const close=seed%9===0;
    const cda=district>=20;
    const formal=!stall && (type===0||type===1||type>=8||(cda && seed%4!==2));
    const h=Math.min(top-.06,stall? 2.97+random()*.38 : 3.22+random()*.58);
    const fascia=Math.min(formal?.89:.64,h*.227), head=h-fascia;
    const lip=depth*(formal?.76:.98), cover=pick(fabric);
    if(stall) {
      // Low neighbouring workshops have folded sheet side returns, a
      // sloping metal roof, timber ridge and recessed concrete plinth.
      for(const s of [-1,1]) {
        const a=w*s;
        side(a,-.57,h,-1.71,.06,seed%3?tint:pale);finish(seed%3?12:14);
        side(a+s*.008,-.51,.27,-1.71,.06,0x695b50);
        side(a+s*.012,h-.165,h+.025,-1.71,.06,metal);
        if(seed%4) {
          side(a+s*.015,.8,1.95,-1.5,-.46,0xf7edd6);finish(13,s===-1);
        } else {
          side(a+s*.014,1.31,2.21,-1.5,-.35,0x293b3b);
          for(let v=-1.5;v<-.32;v+=.17)side(a+s*.023,1.31,2.21,v,v+.022,0x918c7f);
        }
        side(a+s*.024,.15,h,-.218,-.171,wood);
      }
      front(-w,w,-.57,h,-1.71,tint);finish(12);
      roof(-w,w,-1.71,.04,h+.11,.11,tin);
      front(-w,w,h-.09,h+.02,.05,metal);
    }
    front(-w,w,-.5,h,.04,metal);
    slab(-w,w,-.54,.14,.025,lip*.49,0x857768);
    slab(-w+.12,w-.12,-.18,.05,.17,lip*.74,0xb7a38a);
    if(cda && formal && depth>1.2 && seed%3!==2) {
      // Black-and-cream parking posts at the ends of a shop's forecourt.
      for(const a of [-w+.17,w-.17]) {
        slab(a-.048,a+.048,-.23,.71,depth-.158,depth-.06,0x2f3436);
        slab(a-.05,a+.05,.59,.64,depth-.16,depth-.054,0xe4d8c2);
      }
    }
    front(-w+.07,w-.07,.14,head,.084,formal?0x26353a:0x2b2321);
    for (const a of [-w,w-.105]) slab(a,a+.105,.08,head,.03,.237,formal?pale:tint);
    if(close) {
      // Different folded doors and corrugated roll-down shutters.
      front(-w+.1,w-.1,.14,head,.139,tint);
      if(seed%2) {
        for(let i=.23;i<head;i+=.129) front(-w+.1,w-.1,i,i+.021,.15,metal);
      } else {
        for(let i=-w+.57;i<w-.11;i+=.48) front(i,i+.026,.14,head,.15,dark);
      }
      front(-.27,.27,1.09,1.155,.17,metal); front(-.04,.04,1.01,1.13,.18,pale);
    } else {
      // A shadowed entry between a glazed counter and stacks of goods.
      const left=random()>.5, a=left?-w+.16:.44,b=left?-.44:w-.16;
      const inner=left?.44:-w+.16, outer=left?w-.16:-.44;
      for (const [l,r] of [[a,b],[inner,outer]]) {
        if(r-l<.36)continue;
        front(l,r,.18,head-.07,.131,0xfff7e8);finish(type,l<0);
        front(l,r,.13,.34,.167,formal?metal:tint);
        for(let k=1;k<=2;k++) {
          const sy=.18+k*(head-.25)/3;
          slab(l,r,sy-.047,sy,.114,.179,formal?0x788785:wood);
        }
        if (formal) {
          front(l,r,head-.16,head,.16,0x4b595e);
          for(let i=l;i<r;i+=.95)front(i,i+.035,.12,head,.18,pale);
        }
      }
      if (formal) {
        front(-.43,.43,.17,head,.151,0x374b51);
        front(-.018,.018,.16,head,.166,0x9a9a90);
        front(-.09,-.067,.95,1.53,.19,0xf7e2b3);
        front(.067,.09,.95,1.53,.19,0xf7e2b3);
        roof(-w+.18,w-.18,.17,.25,head-.12,0,0xffe9b3);
      } else {
        // Recessed door, metal jambs and a short rolled-up shutter.
        for(const u of [-.45,.405]) slab(u,u+.045,.14,head,.075,.235,wood);
        if(seed%4===1) {
          front(-.41,.41,head-.45,head,.192,tint);
          for(let i=head-.43;i<head;i+=.073)front(-.41,.41,i,i+.018,.208,metal);
        } else if(seed%4===2) {
          front(-.415,-.12,.15,head-.08,.142,tint);
          front(-.178,-.144,.93,1.27,.158,pale);
        }
        const out=lip*.88;
        slab(a,b,.12,.82,.12,out,seed%4?wood:tint);
        front(a+.02,b-.02,.19,.79,out+.009,seed%4?0xe3c09c:tint);finish(seed%4?15:12);
        if(type===3||type===4) {
          front(a+.09,b-.09,.34,.79,out+.014,0xebfcff);finish(3);
          for(let k=a+.14;k<b-.1;k+=.46) front(k,k+.019,.34,.8,out+.018,pale);
        }
        slab(a-.024,b+.024,.82,.88,.095,out+.025,pale);
        if(type===2 || type===4 || type===6) {
          // Red and saffron hanging festival packets with peaked tops.
          for(let i=a+.13;i<b-.1;i+=.29) {
            const low=head-.39-random()*.49;
            const d=lip*(.59+.27*random());
            front(i-.009,i+.009,low+.28,head,d,wood);
            const col=pick([0xeeb331,0xc8341c,0xe0831f,0xad263a]);
            front(i-.113,i+.113,low,low+.26,d,col);
            front(i-.087,i+.087,low+.037,low+.067,d+.009,0xf6d16a);
            const n=p.length/3;
            vertex(i-.113,low+.26,d,col);vertex(i+.113,low+.26,d,col);vertex(i,low+.405,d,col);ix.push(n,n+1,n+2);
          }
        } else {
          for(let i=a+.024;i<b-.21;i+=.27){
            const size=.1+.21*random();
            slab(i,i+.21,.88,.88+size,.18,out-.014,pick(fabric));
            front(i,i+.21,.9,.926,out-.007,0xe3c897);
          }
        }
      }
    }
    // Corrugated metal sheets and canvas with a folded contrasting edge.
    const canvas=!formal&&seed%(cda?6:3)===0;
    const fall=formal?.056:.16+random()*.23;
    roof(-w,w,.08,lip,head,fall,canvas?cover:tin);
    if(!formal) {
      const band=canvas?.41:.18;
      for(let a=-w+.015;a<w-.1;a+=band) {
        if(canvas && Math.floor((a+w)/band)%2) continue;
        roof(a,Math.min(w,a+(canvas?band:.024)),.08,lip,head+.014,fall,canvas?0xe5d6b2:0xa0967e);
      }
      for(const a of [-w+.05,w-.072]) {
        side(a,head-.59,head-.08,.16,lip-.06,metal);
        if(stall && seed%2)front(a-.021,a+.021,-.22,head-fall,lip-.08,wood);
      }
    }
    front(-w,w,head-fall-(canvas?.135:.062),head-fall+.016,lip,canvas?cover:metal);
    const idx=boards.length; boards.push([seed,type,district,stall]);
    const u0=idx%COLUMNS*CELL_W,v0=(Math.floor(idx/COLUMNS)+SIGN_ROW)*CELL_H;
    const end=upperLip(width,stall,seed), height=head+.049;
    slab(-end,end,height-.026,h,.05,.248,dark);
    quad();
    for(const [s,t] of [[0,0],[1,0],[1,1],[0,1]]) {
      vertex((2*s-1)*end,height+(h-height-.018)*t,.257,0xffffff,
             (u0+1+s*(CELL_W-2))/W,(v0+1+(1-t)*(CELL_H-2))/H);
    }
    if(!stall && top>h+2.6) {
      // Cantilevered chajjas, brackets and service conduits. Keep
      // upper-floor windows and the original roof profile exposed.
      const reach=Math.min(depth,.66+random()*.34);
      slab(-w,w,h+.025,h+.142,.03,reach,seed%3?pale:tin);
      roof(-w,w,.03,reach,h+.025,0,0x6c6049);
      front(-w+.05,-w+.105,h+.14,Math.min(h+6,top),.13,metal);
      if(depth>1 && seed%3===1) {
        // Projecting shop board with the same printing on both faces.
        const a=w-.26, lo=h+.36, hi=lo+.51;
        slab(a-.035,a+.035,lo-.035,hi+.035,.12,depth-.04,dark);
        for(const s of [-1,1]) {
          quad();
          for(const [q,t] of [[0,0],[1,0],[1,1],[0,1]]) {
            vertex(a+s*.043,lo+(hi-lo)*t,.15+q*(depth-.22),0xffffff,
              (u0+1+(s>0?1-q:q)*(CELL_W-2))/W,(v0+1+(1-t)*(CELL_H-2))/H);
          }
        }
      }
      if(seed%3===0) {
        const q=w-.98;
        slab(q,q+.82,h+.36,h+.98,.1,.46,0xbfbba8);
        for(let i=0;i<7;i++)front(q+.12,q+.69,h+.43+.064*i,h+.46+.064*i,.47,0x504e4a);
        roof(q-.025,q+.84,.08,.53,h+.315,0,metal);
      }
    }
  }
  const frontEnd=p.length/3;
  for(const [X,Y,Z,U,V,seed] of layout.wires??[]) {
    x=X-ox;y=Y;z=Z-oz;
    const l=Math.hypot(U-X,V-Z);
    nz=(U-X)/l;nx=(Z-V)/l;
    for(let i=0;i<24;i++){
      const t=i/24,s=(i+1)/24;
      for(let k=0;k<3;k++){
        const a=(-1.5-k*.96)*t*(1-t),b=(-1.5-k*.96)*s*(1-s);
        quad();vertex(t*l,a,k*.09,dark);vertex(s*l,b,k*.09,dark);
        vertex(s*l,b+.027,k*.09,dark);vertex(t*l,a+.027,k*.09,dark);
        if(k===0&&seed%3){
          const n=p.length/3;
          vertex(t*l,a,0,0xe4894a);vertex(s*l,b,0,0xd07242);vertex((t+s)*.5*l,(a+b)*.5-.36,.052,0xd36330);
          ix.push(n,n+1,n+2);
        }
      }
    }
  }
  const fenceStart=p.length/3;
  appendFence(layout.fences??[],ox,oz,p,c,ix);
  const homeStart=p.length/3;
  appendHomes(layout.homes??[],ox,oz,p,c,ix);
  const blockStart=p.length/3;
  appendBlocks(layout.blocks??[],ox,oz,p,c,ix,far);
  const sites=(layout.props??[]).map(([x,y,z,nx,nz,width,seed,district]):MarketSite=>
    ({x,y,z,nx,nz,width,seed,district:district===3?'lane':district===2?'cda':district?'choudhury':'buxi'}));
  // The neutral swatch is shared with the pavement props. Pack these into
  // the same draw, including the shadow pass, while still in the worker.
  const props=buildMarketProps(sites,{x:ox,y:0,z:oz}), propStart=p.length/3;
  const positions=new Float32Array(p.length+props.positions.length);
  const colors=new Uint8Array(positions.length);
  const indices=new Uint32Array(ix.length+props.indices.length);
  const coords=new Float32Array(positions.length/3*2);
  positions.set(p); positions.set(props.positions,p.length);
  colors.set(c); colors.set(props.colors,c.length);
  indices.set(ix); coords.set(uv);
  for(let i=0;i<props.indices.length;i++)indices[ix.length+i]=propStart+props.indices[i];
  for(let i=uv.length;i<coords.length;i+=2){coords[i]=plainX;coords[i+1]=plainY;}
  return {positions,colors,indices,uv:coords,boards,frontEnd,fenceStart,homeStart,blockStart,propStart,counts:props.counts,far};
}
function upperLip(width:number,stall:number,seed:number) {
  return width*.5*(stall&&seed%4===0?.76:.99)-.015;
}
