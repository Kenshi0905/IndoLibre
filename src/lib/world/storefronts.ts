// SPDX-License-Identifier: AGPL-3.0-or-later
// Near-tile storefronts. Mapped premises use their original OSM identity.
// Procedural elevations fill streets where no business is mapped.
// The feature's original edge, not its clipped triangle, anchors the design.
import * as T from 'three';

type Sign = [number,number,number,number,number,number,string,number?,string?];
type Point = [number,number];
export interface StreetStudy {
  id: string;
  edge: [Point, Point];
  style: 'showroom'|'bazaar'|'bank'|'communication'|'sector6';
  base: number;
  top: number;
}

const palette = ['#076062','#b12b1c','#243e6b','#795128','#225c39','#412444','#99234a','#222932'];
const stone = 0xe0cdb3, glass = 0x284655, frame = 0x373738, chalk = 0xf1e6ce;

// Merge the strips, returns, grilles and steps of every special shop in
// this tile in one static buffer. No per-shop updates or texture requests.
export function elevationGeometry(studies: StreetStudy[], origin: T.Vector3, signs: Sign[]) {
  const xyz: number[] = [], colours: number[] = [], indices: number[] = [];
  const colour = new T.Color();
  for (const {edge:[[x,z],[u,w]],style,top,base} of studies) {
    const length = Math.hypot(u-x,w-z);
    if (length < 3) continue;
    const direction = style === 'showroom' ? 1 : -1;
    const nx = direction*(z-w)/length, nz = direction*(u-x)/length;
    const cx = (x+u)*.5, cz = (z+w)*.5;
    const floor = Math.max(base, style === 'sector6' ? -7.08 : -3.36);
    const high = top-floor, half = length/2-.04;
    function vertex(a:number, y:number, d:number) {
      xyz.push(cx+a*nz+d*nx-origin.x, y+floor, cz-a*nx+d*nz-origin.z);
      colours.push(colour.r,colour.g,colour.b);
    }
    function panel(a:number,b:number,y:number,h:number,d:number,tint:number,depth=0) {
      if (h<=y || b<=a) return;
      colour.setHex(tint);
      const n = xyz.length/3;
      vertex(a,y,d); vertex(b,y,d); vertex(b,h,d); vertex(a,h,d);
      indices.push(n,n+1,n+2,n,n+2,n+3);
      if (depth>0) {
        colour.multiplyScalar(.79);
        vertex(a,y,d-depth); vertex(b,y,d-depth); vertex(b,h,d-depth); vertex(a,h,d-depth);
        for (let i=0;i<4;i++) {
          const j = (i+1)%4;
          indices.push(n+i,n+i+4,n+j+4,n+i,n+j+4,n+j);
        }
      }
    }
    function label(a:number,b:number,y:number,h:number,text:string,ink:string) {
      const m=(a+b)/2;
      panel(a,b,y,y+h,.41,frame,.22);
      signs.push([cx+nz*m+nx*.445,floor+y+h/2,cz-nx*m+nz*.445,nx,nz,b-a-.08,text,h-.065,ink]);
    }
    function windows(a:number,b:number,y:number,h:number,bays:number) {
      panel(a,b,y,h,.125,glass);
      panel(a,b,y+.08,(y+h)/2,.133,0x162d36);
      panel(a,b,h-.16,h,.14,0x67818b);
      for(let j=0;j<=bays;j++) {
        const p=a+(b-a)*j/bays;
        panel(p-.035,p+.035,y,h,.18,frame,.09);
      }
      panel(a,b,y-.075,y,.18,stone,.09);
    }
    function display(a:number,b:number) {
      windows(a+.14,b-.14,.19,2.68,Math.max(2,Math.round((b-a)/1.25)));
      for (const p of [a,b-.14]) panel(p,p+.14,0,2.75,.34,frame,.3);
      // Glazed entry, paired handles, display racks and small product boxes.
      const centre=(a+b)/2;
      panel(centre-.85,centre+.85,.21,2.58,.19,0x527582);
      for (const p of [centre-.85,centre,centre+.81]) panel(p,p+.046,.19,2.68,.225,0xa2aaab,.04);
      for (const p of [centre-.135,centre+.105]) panel(p,p+.03,.87,1.42,.27,chalk,.045);
      for(const [left,right] of [[a+.23,centre-.98],[centre+.98,b-.23]]) {
        if(right-left<.5) continue;
        if(style==='bank') {
          // Frosted privacy strip with a red rule and a counter behind it.
          panel(left,right,.28,.85,.194,0x604939);
          panel(left,right,.85,.91,.21,0xbdab8f);
          panel(left,right,1.10,1.58,.193,0x92adaf);
          panel(left,right,1.38,1.46,.197,0xba3824);
          continue;
        }
        const n=Math.floor((right-left)/.43);
        for (let r=0;r<3;r++) {
          const y=.52+r*.44;
          panel(left,right,y-.04,y,.21,0xb0aa96);
          for(let j=0;j<n;j++) {
            const t=left+(right-left)*j/n+.045;
            const variant=(j*7+r*11+Math.abs(Math.floor(cx+left)))%5;
            panel(t,t+.31,y,y+.175+.028*variant,.205,
              [0xc66b41,0x6c9391,0x9d9762,0x718caa,0xb1a696][variant]);
          }
        }
      }
      // Buildings on sloping terrain sit on a full plinth. The recessed
      // risers descend to the street even where the DEM falls away behind it.
      panel(a,b,base-floor-.42,.01,.41,0xa59680,.38);
      for(let j=1;j<=4;j++) panel(centre-1.17,centre+1.17,-.16-j*.145,.005-j*.145,
        .79+j*.20,j%2 ? 0xb9af9a : stone,.28+j*.20);
      panel(a,b,-.16,.09,.79,stone,.77);
      panel(a,b,.09,.19,.48,chalk,.46);
    }
    panel(-half,half,base-floor-.42,high,.04,style==='showroom'?0xc3c8cf:stone);
    if(style==='showroom') {
      // Silver rain screen, recessed display ribbon and tall portal.
      for(let i=-half+.5;i<half;i+=1.12) panel(i,i+.02,0,high,.06,0x858688);
      const m=half*.85;
      windows(-m,m,.1,3.18,10);
      for (const side of [-1,1]) {
        const mid=side*m*.61;
        panel(mid-2.13,mid+2.13,.25,.39,.143,0x151d22);
        panel(mid-2.04,mid+2.04,.39,.84,.149,side<0?0x803b32:0x8f9ba2);
        panel(mid-1.91,mid+1.9,.84,.98,.148,side<0?0xa55342:0xabb8bb);
        panel(mid-1.18,mid+1.17,.98,1.44,.147,0x435760);
        panel(mid-1.02,mid+1.01,1.44,1.51,.145,0x8f9da0);
        panel(mid-.03,mid+.03,.98,1.45,.15,0x18242c);
        for(const offset of [-1.35,1.35]) {
          const wheel=mid+offset;
          for(let k=0;k<12;k++) {
            const angle=k*Math.PI/6;
            colour.setHex(0x15191e);
            const start=xyz.length/3;
            vertex(wheel,.49,.159);
            for(const a of [angle,angle+Math.PI/6]) vertex(wheel+.328*Math.cos(a),.49+.328*Math.sin(a),.159);
            indices.push(start,start+1,start+2);
          }
          panel(wheel-.115,wheel+.115,.375,.605,.162,0x829197);
        }
        panel(mid-1.7,mid+1.7,2.64,2.74,.15,0xa0bcbc);
      }
      windows(-m,m,4.35,6.12,9);
      for(const p of [-m-.35,m]) panel(p,p+.35,0,6.7,.58,0x967d68,.52);
      panel(-m,m,3.17,4.34,.29,0xae9c8b,.21);
      label(-m,m,6.22,1.26,'N A V I R A   •   MOTORS','#594940');
      panel(-3,3,2.85,3.11,1.01,0xe7d9bc,.98);
      for (const p of [-3,2.68]) panel(p,p+.32,-.2,2.95,.94,0x796456,.3);
      panel(-half,half,high-.2,high,.21,0x496578,.17);
      continue;
    }
    if (style === 'bazaar') {
      const a=-half,b=half*.05,c=half;
      display(a,b);
      label(a,b,2.72,.94,'TARU  TRAVEL','#803924');
      panel(a,b,3.7,high,.09,0x313238);
      windows(a+.4,b-.4,5.9,high-.63,4);
      label(a,b,3.79,1.04,'TALAVI TRAILS','#253957');
      label(a,b,4.94,.72,'PACKS   /   CASES   /   GEAR','#166459');
      for(let i=0;i<=4;i++) {
        const t=a+(b-a-.16)*i/4;
        panel(t,t+.16,5.8,high,.25,0xac392f,.14);
      }
      // Warm lattice balconies next door, with a pair of closed grilles.
      panel(b+.12,c-.1,.02,2.8,.11,0x58575a);
      for(let t=.12;t<2.8;t+=.115) panel(b+.12,c-.1,t,t+.018,.13,0x33313a);
      for (let y=3;y+2<high;y+=3.1) {
        windows(b+.35,c-.35,y+.22,Math.min(y+2.5,high-.12),5);
        panel(b,c,y-.2,y+.12,.88,0xa27d5d,.83);
        for(let i=0;i<30;i++) {
          const p=b+(c-b-.06)*i/29;
          panel(p,p+.055,y,y+1.08,.86,0xd5b98c,.06);
          const offset = i%2 ? .21 : .57;
          panel(p-.065,p+.12,y+offset,y+offset+.25,.87,0xd5b98c);
        }
        panel(b,c,y+1.05,y+1.14,.91,0x8d6645,.14);
      }
      continue;
    }
    const bank = style==='bank', sector=style==='sector6', split=sector ? 2 : 1;
    for (let i=0;i<split;i++) {
      const a=-half+i*length/split,b=Math.min(half,a+length/split-.08);
      display(a,b);
      label(a,b,2.69,.88,bank ? 'KALINDA  BANK' : sector ?
        (i ? 'NIRA DIGITAL' : 'PALASH WORKS') : 'DHWANI  MOBILE',bank ? '#bb361d' : i ? '#34373c' : '#126158');
    }
    for(let y=3.74;y+1<high;y+=3.08) {
      windows(-half+.32,half-.32,y+.15,Math.min(y+2.18,high-.14),6);
      panel(-half,half,y-.14,y+.1,.71,chalk,.65);
      panel(-half,half,y+.16,y+.84,.67,sector ? 0x8d9481 : 0xcdb499,.12);
      for(let a=-half+.24;a<half-.1;a+=.33) panel(a,a+.036,y+.82,y+1.18,.67,frame);
      panel(-half,half,y+1.15,y+1.21,.72,frame,.07);
    }
    panel(-half,half,high-.2,high,.37,0x988568,.33);
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position',new T.Float32BufferAttribute(xyz,3));
  geometry.setAttribute('color',new T.Float32BufferAttribute(colours,3));
  geometry.setIndex(indices);
  return geometry;
}

interface PoiDisplay {
  id: string;
  label: string;
  category: string;
  tags: Record<string,string>;
}

// Choose a word boundary near the middle of a long name. Never abbreviate a
// mapped business or silently substitute the fallback fictional name.
export function poiLines({label,category}: Pick<PoiDisplay,'label'|'category'>) {
  if (label.length>25) {
    const middle = label.length/2;
    const split = [...label.matchAll(/\s+/g)].reduce((best,match) =>
      Math.abs(match.index-middle) < Math.abs(best-middle) ? match.index : best,0);
    if (split) return [label.slice(0,split), label.slice(split).trimStart()];
  }
  return label.toLocaleLowerCase()===category.toLocaleLowerCase() ? [label] : [label,category];
}

/** UV cells are specified in scripts/world/poi_frontage.py. Each 384×112
 * cell holds one sign and eight paint swatches for the same shop's mesh. */
export function paintPoiAtlas(ctx:CanvasRenderingContext2D, list:PoiDisplay[], cols:number) {
  const font = 'Arial, "Nirmala UI", "Noto Sans Oriya", sans-serif';
  ctx.textBaseline='middle';
  ctx.textAlign='center';
  for (const [i,poi] of list.entries()) {
    const x = i%cols*384, y = Math.floor(i/cols)*112;
    const seed = [...poi.id].reduce((n,c)=>Math.imul(31,n)+c.charCodeAt(0)|0,0)>>>0;
    const type = poi.tags.amenity ?? poi.tags.shop;
    const medical = /^(hospital|clinic|pharmacy|dentist|doctors|blood_bank)$/.test(type);
    const civic = poi.tags.historic || poi.tags.tourism;
    const ink = medical ? '#00645c' : civic ? '#783826' : palette[seed%palette.length];
    const accent = medical ? '#168c85' : ['#ba4231','#184c80','#bb6723','#30725f'][seed%4];
    ctx.fillStyle=ink;
    ctx.fillRect(x,y,384,80);
    ctx.fillStyle='#f4cc7a';
    ctx.fillRect(x+8,y+71,368,2);
    if (medical) {
      ctx.fillStyle='#eef6e7';
      ctx.fillRect(x+16,y+32,34,11);
      ctx.fillRect(x+27.5,y+20,11,35);
    }
    const [line1,line2] = poiLines(poi);
    const width = medical ? 305 : 356, cx=x+(medical ? 215 : 192);
    ctx.font='bold '+(line2 ? 31 : 39)+'px '+font;
    ctx.fillStyle='#fff9ef';
    ctx.fillText(line1,cx,y+(line2 ? 26 : 39),width);
    if (line2) {
      const description = line2===poi.category;
      ctx.font='bold '+(description ? 19 : 28)+'px '+font;
      ctx.fillStyle=description ? '#ffdb93' : '#fff9ef';
      ctx.fillText(description ? line2.toUpperCase() : line2,cx,y+55,width);
    }
    const colours = ['#252627','#c3b497','#214655',accent,'#f1debc','#737679','#916541','#c2e5ed'];
    for (let j=0;j<colours.length;j++) {
      ctx.fillStyle=colours[j];
      ctx.fillRect(x+j*48,y+80,48,32);
    }
  }
}

function mountMappedPoi(node:T.Mesh, night:boolean) {
  const {mappedPois:list,atlas:[cols,rows]} = node.userData;
  const material = node.material;
  if (!(material instanceof T.MeshStandardMaterial) || material.map) return;
  const canvas = document.createElement('canvas');
  canvas.width = cols*384;
  canvas.height = rows*112;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  paintPoiAtlas(ctx,list,cols);
  const map = new T.CanvasTexture(canvas);
  map.flipY=false;
  map.anisotropy=4;
  map.colorSpace=T.SRGBColorSpace;
  // Reuse the decoded GLB's merged mesh, including all shutters, displays
  // and painted hardware. Tile disposal owns the single atlas and material.
  material.map=material.emissiveMap=map;
  material.color.setHex(0xffffff);
  material.emissive.setHex(0xffffff);
  material.userData.nightEmissive={day:0,night:.68};
  material.emissiveIntensity=night ? .68 : 0;
  material.needsUpdate=true;
  node.castShadow=node.receiveShadow=true;
}

export function mountShopfronts(root:T.Object3D) {
  if (typeof document==='undefined') return;
  const signs:Sign[] = [];
  root.traverse(node => {
    if (node instanceof T.Mesh && node.userData.mappedPois) mountMappedPoi(node,!!root.userData.night);
    if (node.userData.shopSigns) signs.push(...node.userData.shopSigns);
  });
  const studies:StreetStudy[] = root.userData.streetStudies ?? [];
  if (studies.length) {
    const geometry=elevationGeometry(studies,root.position,signs);
    const details = new T.Mesh(geometry,new T.MeshStandardMaterial({
      side:T.DoubleSide,vertexColors:true,flatShading:true,roughness:.7,
    }));
    details.name='Street_Elevations';
    details.castShadow=details.receiveShadow=true;
    root.add(details);
  }
  if (!signs.length) return;
  // A single atlas and a single draw per occupied tile, released by dispose(root).
  const canvas = document.createElement('canvas');
  const cols = Math.min(4,Math.ceil(Math.sqrt(signs.length/6)));
  canvas.width=cols*384;
  canvas.height=Math.ceil(signs.length/cols)*64;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const pos:number[]=[],uv:number[]=[],indices:number[]=[];
  for (const [i,[x,y,z,nx,nz,width,text,h=.48,ink]] of signs.entries()) {
    const a=(i%cols)*384,b=Math.floor(i/cols)*64;
    const seed=Math.abs(Math.round(x*187+z*631));
    ctx.fillStyle=ink ?? palette[seed%palette.length];
    ctx.fillRect(a,b,384,64);
    ctx.fillStyle=seed%3 && !ink ? '#ffd696' : '#fff6df';
    ctx.fillRect(a+6,b+55,372,1.5);
    ctx.font=(seed%2 && !ink ? 'bold 41px Georgia' : '800 39px Arial') ;
    ctx.textAlign='center';
    ctx.textBaseline='middle';
    ctx.fillText(text,a+192,b+32,356);
    for (const [s,t] of [[0,0],[1,0],[1,1],[0,1]]) {
      const d=(s-.5)*width;
      pos.push(x-root.position.x+nz*d,y+(t-.5)*h,z-root.position.z-nx*d);
      uv.push((a+2+s*380)/canvas.width,1-(b+2+(1-t)*60)/canvas.height);
    }
    const j=i*4;
    indices.push(j,j+1,j+2,j,j+2,j+3);
  }
  const map = new T.CanvasTexture(canvas);
  map.colorSpace=T.SRGBColorSpace;
  map.anisotropy=4;
  const material = new T.MeshStandardMaterial({map,emissiveMap:map,emissive:0xffffff,emissiveIntensity:0,roughness:.66});
  material.userData.nightEmissive={day:0,night:1.24};
  const geometry=new T.BufferGeometry();
  geometry.setAttribute('position',new T.Float32BufferAttribute(pos,3));
  geometry.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const labels=new T.Mesh(geometry,material);
  labels.name='Street_Signs';
  labels.receiveShadow=true;
  root.add(labels);
}
