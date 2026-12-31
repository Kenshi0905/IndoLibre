// SPDX-License-Identifier: AGPL-3.0-or-later
// CDA sector houses. The worker appends these directly to the street batch.
// Each surveyed frontage supplies a cleared rectangle in front of its wall.
const linear = Float32Array.from({length: 256}, (_, i) =>
  255 * (i <= 10 ? i / 3294.6 : ((i / 255 + .055) / 1.055) ** 2.4));

// Limewash, accent paint, gate enamel, slats. Keep a household's colours
// consistent from the entrance piers to the parapet and sunshades.
const schemes = [
  [0xf8dfb2, 0xc16a48, 0x35403c, 0x9b6243],
  [0xe4f0e6, 0x51a59e, 0x234948, 0x5e8886],
  [0xf0e5d9, 0x657a91, 0x303947, 0x9ba7ad],
  [0xf3cfca, 0xa95665, 0x392d30, 0x76473a],
  [0xc8deef, 0x4475a5, 0x293544, 0x5d7b9c],
  [0xf7edda, 0xa99675, 0x33302c, 0x965530],
  [0xdee4af, 0x658559, 0x253b35, 0x7b9862],
  [0xffe79f, 0xd5933e, 0x44382f, 0x854b36],
];
// Observed combinations are common within a sector, not an address-level
// claim. Adjacent houses still have different setbacks, colours and gates.
const sectorPaint: Record<number, number[]> = {
  6:  [0xf4ebda, 0xb57453, 0x204538, 0x387357],
  9:  [0xf4d8a7, 0xe2ad46, 0x4f252a, 0x84333b],
  13: [0xf2bd9b, 0xa09b96, 0x45474d, 0x797672],
};
const cotton = [0xce3732, 0xf6e7ca, 0x1e7f9a, 0xda9826, 0x942d62, 0x50598a];
const cream = 0xf7eedc, shadow = 0x24282b, brass = 0xdab270, stone = 0x887f73;
const circle = Array.from({length: 8}, (_, i) => [Math.cos(i*Math.PI/4), Math.sin(i*Math.PI/4)]);

export function appendHomes(rows: number[][], ox: number, oz: number,
  positions: number[], colors: number[], indices: number[]): void {
  let x = 0, y = 0, z = 0, nx = 0, nz = 0, scale = 1, state = 0;
  function random() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  }
  // a along the wall, h up, d towards the street. Never rotate about a
  // tile centre or use a camera-relative bearing. Normals come from winding.
  function point(a: number, h: number, d: number, color: number, shade = 1) {
    const i = positions.length/3;
    positions.push(x + a*nz + d*nx, y + (h < 0 ? h : h*scale), z - a*nx + d*nz);
    colors.push(Math.round(linear[color >> 16]*shade), Math.round(linear[color >> 8 & 255]*shade),
      Math.round(linear[color & 255]*shade));
    return i;
  }
  function quad(a: number, b = a+1, c = a+2, d = a+3) {
    indices.push(a,b,c, a,c,d);
  }
  function front(a: number, b: number, low: number, high: number, d: number, color: number, shade = .84) {
    const i = point(a,low,d,color,shade);
    point(b,low,d,color,shade); point(b,high,d,color); point(a,high,d,color);
    quad(i);
  }
  function side(a: number, low: number, high: number, back: number, tip: number, color: number) {
    const i = point(a,low,back,color,.68);
    point(a,low,tip,color,.83); point(a,high,tip,color); point(a,high,back,color,.85);
    quad(i);
  }
  function deck(a: number, b: number, back: number, tip: number, high: number, color: number, drop = 0) {
    const i = point(a,high-drop,tip,color);
    point(b,high-drop,tip,color); point(b,high,back,color,.72); point(a,high,back,color,.72);
    quad(i);
  }
  // Eight shared corners. Leave out surfaces facing back into the house
  // or buried below the paving.
  function block(a: number, b: number, low: number, high: number, back: number, tip: number,
    color: number, underside = false) {
    const i = point(a,low,tip,color,.72);
    point(b,low,tip,color,.72); point(b,high,tip,color); point(a,high,tip,color);
    point(a,low,back,color,.59); point(b,low,back,color,.59);
    point(b,high,back,color,.87); point(a,high,back,color,.87);
    quad(i); quad(i+3,i+2,i+6,i+7);
    quad(i+4,i,i+3,i+7); quad(i+1,i+5,i+6,i+2);
    if (underside) quad(i+4,i+5,i+1,i);
  }

  function palm(a: number, base: number, d: number, radius: number, hanging: boolean) {
    const lip = base + radius*.68;
    const pot = hanging ? 0x816442 : 0xb05436;
    // Tapered earthen jar, with the fronds rising from its centre.
    const i = positions.length/3;
    for (let k=1; k<8; k+=2) {
      const [u,v] = circle[k];
      point(a+u*radius*.32,base,d+v*radius*.32,pot,.48);
      point(a+u*radius*.51,lip,d+v*radius*.51,pot);
    }
    for (let j=0;j<8;j+=2) {
      const next = (j+2)%8;
      quad(i+j,i+j+1,i+next+1,i+next);
    }
    const stem = point(a,lip-.04,d,0x38582d);
    for (let j=0;j<8;j++) {
      const [u,v] = circle[j], r = radius*(.71+.29*random());
      const mid = lip + radius*(hanging ? .37 : 1.05+random()*.65);
      const green = j%2 ? 0x497b36 : 0x79a746;
      const l = point(a+.57*r*u-.13*r*v,mid,d+.57*r*v+.13*r*u,green);
      const t = point(a+r*u,mid-r*.63,d+r*v,green,.68);
      const rgt = point(a+.57*r*u+.13*r*v,mid,d+.57*r*v-.13*r*u,green,.82);
      indices.push(stem,l,rgt,l,t,rgt);
    }
  }

  function condenser(a: number, tip: number) {
    block(a-.408,a+.408,1.98,2.49,.038,tip,0xe1dfd5,true);
    const first = positions.length/3;
    for (const [u,v] of circle) point(a-.111+u*.206,2.24+v*.206,tip+.009,0x41494b);
    for (let i=2;i<8;i++) indices.push(first,first+i-1,first+i);
    for (const h of [2.14,2.23,2.32]) front(a-.3,a+.08,h,h+.017,tip+.018,0x999e99);
    front(a+.17,a+.351,2.353,2.423,tip+.009,0x557f99);
  }

  for (const [X,Y,Z,NX,NZ,width,seed,sector,roof,depth] of rows) {
    const norm = Math.hypot(NX,NZ);
    if (!(norm > 0 && roof > 0 && width >= 2.7 && depth >= .65)) continue;
    x = X-ox; y = Y; z = Z-oz; nx = NX/norm; nz = NZ/norm;
    scale = Math.min(1,roof/2.94);
    state = Math.imul(seed ^ (seed >>> 16) ^ Math.imul(sector+1,0x9e3779b1),0x85ebca6b) >>> 0;
    const local = sectorPaint[sector] && random() < .68 ? sector : 0;
    const [wall, accent, iron, slat] = sectorPaint[local] ?? schemes[Math.floor(random()*schemes.length)];
    const style = Math.floor(random()*4);
    const w = width/2-.021;
    const post = (local===9 ? .283 : .19)+random()*.055;
    const gate = Math.min(2.55+random()*.89,2*w-2*post-.44);
    const spare = w-gate/2-post;
    const hand = random() < .5 ? -1 : 1;
    const centre = spare > .69 && style !== 2 ? hand*(spare-.22) : 0;
    const left = centre-gate/2, right = centre+gate/2;
    const fence = depth-.093, gateZ = depth-.163;
    const base = .72+random()*.39, rail = base+.32+random()*.21;
    const gateTop = rail+.093+random()*.19;
    const awning = Math.min(depth*.57,1.08+random()*.52);
    const ceiling = 2.57+random()*.19, floor = ceiling+.146;

    // Raised forecourt, low compound walls with stone skirting, a coping,
    // and open horizontal or vertical grille sections above the plaster.
    deck(-w,w,.015,fence,.098,stone,.078);
    front(-w,w,-.415,.02,fence,stone,.53);
    if (local===6 && depth>1.31) {
      // Follow the crossfall exactly so the tiles stay on the driveway.
      const pitch = gate/4;
      for (let i=0;i<4;i++) {
        const k = left+pitch*i+.014;
        deck(k,k+pitch-.028,.015,fence,.107,i%2?0xc79a79:0xe0c6a5,.078);
      }
    }
    for (const sign of [-1,1]) {
      const a = sign < 0 ? -w : right+post, b = sign < 0 ? left-post : w;
      front(a,b,-.41,base,fence+.009,wall,.57);
      front(a,b,-.033,.214,fence+.017,local===6 && style===0 ? 0xa65c3b : accent);
      side(sign*w,-.41,base,.023,fence+.009,wall);
      deck(a,b,fence-.13,fence+.036,base,cream);
      front(a,b,base-.077,base+.006,fence+.036,accent);
      if (b-a>.32) {
        const count = Math.min(local===6 ? 4 : 6,Math.ceil((b-a)/.36));
        front(a,b,rail-.045,rail,fence,iron);
        if (style%2 || local===6) front(a,b,(rail+base)/2,(rail+base)/2+.037,fence,iron);
        for (let j=1;j<=count;j+=style%2 && local!==6 ? 3 : 1) {
          const k = a+(b-a)*j/(count+1);
          front(k-.022,k+.022,base,rail,fence+.011,iron);
        }
        if (local===9 && b-a>.83) {
          // A vine comes over the coping with uneven trails down the face.
          const mid = (a+b)/2;
          front(mid-.36,mid+.36,base-.061,base+.168,fence+.049,0x47763b);
          for (let j=-2;j<=2;j++) {
            const q = mid+j*.132;
            const n = point(q-.101,base+.107,fence+.054,0x83ad4e);
            point(q+.018,base-.109-.361*random(),fence+.083,0x355b2a);
            point(q+.11,base+.09,fence+.054,0x608f42);
            indices.push(n,n+1,n+2);
          }
        }
      }
      const p = sign < 0 ? left-post : right;
      block(p,p+post,-.41,gateTop+.121,fence-.172,fence+.063,style===2?accent:wall);
      front(p,p+post,gateTop+.03,gateTop+.103,fence+.071,style===2?wall:accent);
    }

    // Paired gates share a dark centre stile. Leave real gaps between the
    // slats so the porch and plants remain visible from a moving car.
    front(left,right,.048,.258,gateZ,iron);
    front(left,right,gateTop-.067,gateTop,gateZ,iron);
    if (local===9 || (local!==6 && (style===0 || style===3))) {
      const step = (gateTop-.30)/8;
      for (let i=0;i<8;i++) {
        const h = .26+i*step;
        front(left,right,h,h+step*.80,gateZ+.007,style===0 || local===9 ? slat : iron);
      }
    } else {
      const count = local===6 ? 8 : 10;
      const pitch = gate/count;
      for (let i=0;i<count;i++) {
        const a = left+pitch*(i+.14);
        front(a,a+pitch*(style===2 ? .72 : .28),.216,gateTop-.05,gateZ+.008,style===2?slat:iron);
      }
      front(left,right,.681,.773,gateZ+.021,style===2?iron:slat);
      if (local===6) for (const k of [centre-gate/4,centre+gate/4]) {
        const n = point(k-.252,.805,gateZ+.034,iron);
        point(k,.49,gateZ+.034,slat); point(k+.252,.805,gateZ+.034,iron);
        point(k,1.12,gateZ+.034,slat); quad(n);
        front(k-.063,k+.063,.747,.866,gateZ+.043,brass);
      }
    }
    front(centre-.041,centre+.041,.058,gateTop,gateZ+.032,iron);
    front(centre-.127,centre+.127,.856,.913,gateZ+.044,brass);

    // Pulled-back entry between two porch piers. The lower step always
    // stops short of the gate even on shallow residential lanes.
    const reach = Math.min(1.54,gate*.45+.12);
    const a = centre-reach, b = centre+reach;
    const step = Math.min(.82,depth*.52);
    deck(a,b,.017,step,.235,cream);
    front(a,b,.043,.235,step,accent);
    front(a,b,.22,ceiling,.027,wall,.52);
    front(centre-.633,centre+.633,.232,ceiling-.146,.048,shadow);
    front(centre-.546,centre+.546,.233,ceiling-.41,.067,slat,.56);
    front(centre-.024,centre+.024,.233,ceiling-.41,.08,iron);
    front(centre-.091,centre-.058,1.03,1.37,.09,brass);
    for (const start of [a,b-.147]) {
      front(start,start+.147,.048,ceiling,awning-.068,style===0?accent:wall,.62);
      side(start,.048,ceiling,awning-.187,awning-.068,wall);
      side(start+.147,.048,ceiling,awning-.187,awning-.068,wall);
    }

    // Offset a projecting gallery on some lots. The balcony slab doubles
    // as the porch roof. Solid, banded and open steel parapets share it.
    const upper = roof > floor+1.97;
    const glass = upper && local===6 && style!==1;
    const lo = (style===0 && upper) || glass ? -w : Math.max(-w,a-.13);
    const hi = (style===3 && upper) || glass ? w : Math.min(w,b+.13);
    block(lo,hi,ceiling,floor,.014,awning,accent,true);
    front(lo,hi,floor-.044,floor,awning+.012,cream);
    if (upper) {
      const lip = floor+.94, solid = floor+(glass ? .18 : local===9 ? .82 : [.22,.61,.34,.81][style]);
      front(lo,hi,floor,solid,awning-.019,wall,.73);
      front(lo,hi,lip-.055,lip,awning,iron);
      for (const edge of [lo,hi]) {
        side(edge,floor,solid,.052,awning-.019,wall);
        side(edge,lip-.055,lip,.052,awning,iron);
      }
      if (glass) {
        // Opaque blue-grey gradient and steel mullions in the same batch.
        front(lo,hi,solid,lip-.049,awning-.023,0x71999e,.34);
        const n = Math.ceil((hi-lo)/1.56);
        for (let j=0;j<=n;j++) {
          const k = lo+.021+(hi-lo-.042)*j/n;
          front(k-.021,k+.021,solid,lip,awning-.008,iron);
        }
      } else if (local!==9 && (style===0 || style===2)) {
        const n = Math.min(10,Math.ceil((hi-lo)/.289));
        for (let j=0;j<n;j++) {
          const s = lo+(hi-lo)*(j+.5)/n;
          front(s-.022,s+.022,solid,lip,awning-.008,iron);
        }
      } else {
        front(lo,hi,solid-.075,solid,awning-.008,accent);
        for (const s of [lo,hi-.074]) front(s,s+.074,solid,lip,awning-.008,iron);
      }
      const shade = Math.min(roof-.058,floor+2.23);
      deck(a,b,.013,awning*.79,shade,style===3 && local!==13?slat:cream,.141);
      front(a,b,shade-.21,shade-.141,awning*.79,accent);
      if (random()<.39) {
        const cloth = cotton[Math.floor(random()*cotton.length)];
        const start = centre-.74+random()*.66, hem = lip-.49-random()*.33;
        deck(start,start+.768,awning-.07,awning+.035,lip+.015,cloth);
        front(start,start+.768,hem,lip+.015,awning+.035,cloth,.57);
        front(start,start+.768,hem+.045,hem+.084,awning+.044,cream);
      }
    }

    const gap = Math.max(w+a,w-b), sign = w+a > w-b ? -1 : 1;
    if (gap>.32) {
      const pipe = sign*(w-.141);
      front(pipe-.038,pipe+.038,.04,roof-.048,.104,0xb7b2a4);
      side(pipe+.038,.04,roof-.048,.037,.104,0x8e877c);
      if (gap>1.1 && random()<.48) condenser(sign*(w-.659),Math.min(.407,depth*.42));
    }
    if (depth>1.28 && gap>1.05 && random()<.52) {
      palm(sign*(w-.513),.078,Math.min(.8,depth*.44),.431,false);
    } else if (random()<.27) {
      const s = centre + hand*(reach-.384), d = awning-.087;
      const radius = Math.min(.251,d*.85);
      front(s-.011,s+.011,ceiling-.54,ceiling,d,iron);
      palm(s,ceiling-.59,d,radius,true);
    }
  }
}
