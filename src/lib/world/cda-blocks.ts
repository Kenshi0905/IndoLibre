// SPDX-License-Identifier: AGPL-3.0-or-later
// Residential infill. The frontage lies on d=0. Positive d belongs to the
// independent porch and gate mesh, including its projecting first-floor slab.
const linear = Float32Array.from({length:256}, (_,i) =>
  255*(i<=10 ? i/3294.6 : ((i/255+.055)/1.055)**2.4));
const paints = [
  [0xf3c6ab,0xb55337], [0xffefd8,0xcf714d], [0xf6f2ea,0x9b563f],
  [0xe8e8dc,0x648a87], [0xf1d8c0,0xb87957], [0xe6b99d,0xa35433],
  [0xdbe5e5,0x647686], [0xf6ebd1,0xb18c52], [0xaaa294,0x79756f],
];
const panes = [0x293437,0x2b3b49,0x34494b,0x57423a,0x414f59];
const ring = Array.from({length:8},(_,i) => [Math.cos(i*Math.PI/4),Math.sin(i*Math.PI/4)]);

function valid(row:number[]) {
  return row.length>=10 && row.every(Number.isFinite) && Math.hypot(row[3],row[4])>0 &&
    row[5]>=3 && row[8]>=5 && row[9]>=3;
}

export function appendBlocks(rows:number[][],ox:number,oz:number,
  positions:number[],colors:number[],indices:number[],far=false):void {
  let x=0,y=0,z=0,nx=0,nz=0;
  function point(a:number,h:number,d:number,rgb:number,shade=1) {
    positions.push(x+a*nz+d*nx, y+h, z-a*nx+d*nz);
    colors.push(Math.round(linear[rgb>>16]*shade),Math.round(linear[rgb>>8&255]*shade),
      Math.round(linear[rgb&255]*shade));
  }
  function quad(i:number) { indices.push(i,i+1,i+2,i,i+2,i+3); }
  // A vertical face from (a,d) to (b,e), ordered around the +Y roof.
  function wall(a:number,d:number,b:number,e:number,low:number,high:number,c:number,base=.73) {
    const i=positions.length/3;
    point(a,low,d,c,base); point(b,low,e,c,base);
    point(b,high,e,c); point(a,high,d,c);
    quad(i);
  }
  function front(a:number,b:number,d:number,low:number,high:number,c:number,base=.73) {
    wall(a,d,b,d,low,high,c,base);
  }
  function deck(a:number,b:number,back:number,tip:number,h:number,c:number) {
    const i=positions.length/3;
    point(a,h,tip,c); point(b,h,tip,c);
    point(b,h,back,c,.87); point(a,h,back,c,.87);
    quad(i);
  }
  function tank(a:number,d:number,h:number,top:number,tint:number) {
    const i=positions.length/3;
    for (const [u,v] of ring) {
      point(a+u*.62,h,d+v*.62,tint,.46);
      point(a+u*.57,top,d+v*.57,tint);
    }
    for(let j=0;j<8;j++) {
      const p=i+2*j, q=i+2*((j+1)%8);
      indices.push(p,p+1,q+1,p,q+1,q);
      if (j>=2) indices.push(i+1,p+1,p-1);
    }
  }

  for(const row of rows) {
    if (!valid(row)) continue;
    const [X,Y,Z,NX,NZ,width,seed,sector,roof,depth]=row;
    const n=Math.hypot(NX,NZ);
    x=X-ox; y=Y; z=Z-oz; nx=NX/n; nz=NZ/n;
    let state=Math.imul(seed ^ (seed>>>16) ^ Math.imul(sector+1,0x9e3779b1),0x85ebca6b)>>>0;
    const rand=() => (state=(Math.imul(state,1664525)+1013904223)>>>0)/4294967296;
    const style=Math.floor(rand()*paints.length), raw=style===paints.length-1;
    const [lime,trim]=paints[style], tanked=rand()<.61;
    const iron=raw ? 0x696761 : rand()<.47 ? 0x988779 : 0xb2b6ae;
    const floors=Math.round(roof/3.2), bays=width>8.45 ? 3 : 2;
    const w=width*.5, side=w-.066, rear=-depth+.059;
    const terrace=roof-(tanked ? 1.035 : 0), step=terrace/floors;
    const inset=-.324-.094*rand(), lip=rand()<.42 ? trim : lime;
    // Small offsets on side and rear walls leave room for shutters and
    // drip mouldings without extending into the next lot.
    wall(side,inset,side,rear,-.52,terrace,lime,.58);
    wall(-side,rear,-side,inset,-.52,terrace,lime,.58);
    wall(side,rear,-side,rear,-.52,terrace,lime,.58);
    deck(-w,w,-depth,inset+.073,terrace,raw ? 0x928a80 : 0xc4b4a0);
    const edge=rand()<.5 ? -1 : 1;
    const tankX=edge*w*.45, tankD=-depth*(.28+.41*rand());
    const tankColor=rand()<.83 ? 0x393f40 : 0x66848b;
    if (far) {
      front(-side,side,inset,-.52,terrace,lime,.58);
      front(-w,w,inset+.073,terrace-.176,terrace,trim);
      for (const a of [-.55*w,.55*w]) for (const level of [0,floors-1])
        front(a-.65,a+.65,inset+.065,(level+.29)*step,(level+.74)*step,panes[2]);
      if(tanked) {
        // Crossed silhouettes use the same tank centre as the near cylinder.
        front(tankX-.6,tankX+.6,tankD,terrace,roof,tankColor,.46);
        wall(tankX,tankD+.6,tankX,tankD-.6,terrace,roof,tankColor,.46);
      }
      continue;
    }

    // Bring the ground storey out flush to the porch. Its top is also the
    // projecting balcony threshold, below the upstairs window sills.
    const plinth=Math.min(step,2.72);
    front(-side,side,0,-.52,plinth,lime,.51);
    wall(side,0,side,inset,-.52,plinth,lime);
    wall(-side,inset,-side,0,-.52,plinth,lime);
    deck(-side,side,inset,0,plinth,trim);
    front(-side,side,inset,plinth,terrace,lime);
    const pier=edge*(side-.23);
    front(pier-.182,pier+.182,inset+.022,plinth,terrace,trim);
    const opening=Math.min(1.78,width/bays*(.47+.12*rand()));
    const pitch=(width-.82)/bays;
    const shade=rand()<.5 ? trim : 0xf2e4cd;
    for(let floor=0;floor<floors;floor++) {
      const sill=(floor+.264)*step, head=(floor+.758)*step;
      const glass=raw ? 0x2d2927 : panes[Math.floor(rand()*panes.length)];
      // Side elevations matter particularly on the open plots and corners.
      for(const sign of [-1,1]) {
        const p=sign*(side+.025);
        for(const d of [-depth*.27,-depth*.72])
          wall(p,d+sign*.628,p,d-sign*.628,sill,head,glass,.49);
      }
      for (const a of [-w*.52,w*.52])
        wall(a+.615,rear-.024,a-.615,rear-.024,sill,head,glass);
      if(!floor) continue;

      const hi=head+.157, lo=hi-.122;
      // Projecting concrete sunshade with a contrasting fascia and soffit.
      front(-side,side,0,lo,hi,shade);
      deck(-side,side,inset,0,hi,lime);
      deck(-side,side,0,inset,lo,0xb5a08b);
      wall(-side,inset,-side,0,lo,hi,shade);
      wall(side,0,side,inset,lo,hi,shade);
      for(let k=0;k<bays;k++) {
        const a=(k+.5-bays*.5)*pitch-edge*.125;
        const l=a-opening*.5, r=a+opening*.5;
        front(l,r,inset+.041,sill,head,glass,.44);
        if (!raw) {
          front(a-.031,a+.031,inset+.072,sill,head,iron);
          front(l-.073,r+.073,inset+.08,sill-.088,sill,lip);
          if(floor===1) for(const h of [.22,.51,.8]) {
            const rail=sill+(head-sill)*h;
            front(l,r,inset+.096,rail,rail+.034,iron);
          }
        } else {
          // Exposed brick infill behind the raw concrete frame.
          front(l,r,inset+.034,sill-.45,sill,0xa66546);
        }
      }
    }
    front(-w,w,inset+.073,terrace-.176,terrace,trim);
    wall(w,inset+.073,w,-depth,terrace-.176,terrace,trim);
    wall(-w,-depth,-w,inset+.073,terrace-.176,terrace,trim);
    if(tanked) tank(tankX,tankD,terrace,roof,tankColor);
  }
}

/** As in build_city_tiles.py, walk the +Y roof perimeter and put two
 * outward triangles on each side. Collider vertices are tile-local xyz. */
export function blockWalls(rows:number[][],ox:number,oz:number,original:Float32Array):Float32Array {
  const count=rows.reduce((n,row)=>n+Number(valid(row)),0);
  if(!count) return original;
  const result=new Float32Array(original.length+count*72);
  result.set(original);
  let at=original.length;
  for(const row of rows) {
    if(!valid(row)) continue;
    const [X,Y,Z,NX,NZ,width,,,roof,depth]=row;
    const n=Math.hypot(NX,NZ), nx=NX/n, nz=NZ/n, w=width/2;
    const x=X-ox, z=Z-oz;
    const low=Y-.52, high=Y+roof;
    const corners=[[-w,0],[w,0],[w,-depth],[-w,-depth]];
    for(let i=0;i<4;i++) {
      const [a,d]=corners[i], [b,e]=corners[(i+1)%4];
      const x1=x+a*nz+d*nx,z1=z-a*nx+d*nz,x2=x+b*nz+e*nx,z2=z-b*nx+e*nz;
      // Clip each original wall independently. Clipping the whole polygon
      // would create a false interior wall at the edge of the physics tile.
      let lo=0,hi=1;
      const dx=x2-x1,dz=z2-z1;
      for(const [p,v] of [[x1,dx],[z1,dz]]) {
        if(Math.abs(v)<1e-10) {
          if(p<0 || p>=500) hi=-1;
        } else {
          const s=-p/v,t=(500-p)/v;
          lo=Math.max(lo,Math.min(s,t));hi=Math.min(hi,Math.max(s,t));
        }
      }
      if(hi-lo<1e-7)continue;
      const u=x1+dx*lo,v=z1+dz*lo,r=x1+dx*hi,s=z1+dz*hi;
      result.set([u,low,v,r,low,s,r,high,s,u,low,v,r,high,s,u,high,v],at);
      at+=18;
    }
  }
  return at===original.length?original:at===result.length?result:result.slice(0,at);
}
