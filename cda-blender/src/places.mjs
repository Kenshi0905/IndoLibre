// SPDX-License-Identifier: AGPL-3.0-or-later
// Bind only manually reviewed premises to the existing local shop anchors.
// No network calls or geocoding are needed to rebuild the atlas.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const load=file=>JSON.parse(readFileSync(new URL(file,import.meta.url),'utf8').replace(/^\uFEFF/,''));
const reviewed=load('../data/places.json');
const cells=load('../data/sign-cells.json');
const storeTypes={
  Menswear:['ବସ୍ତ୍ର','fabric'], Bakery:['ମିଠା','sweets'], 'Food & drinks':['ଜଳଖିଆ','drinks'],
  Groceries:['ଭଣ୍ଡାର','produce'], Restaurant:['ଭୋଜନ','snacks'], Electronics:['ଇଲେକ୍ଟ୍ରୋନିକ୍ସ','phones'],
  Pizza:['ପିଜ୍ଜା','snacks'], Hotel:['ହୋଟେଲ','glass2'], Salon:['ସେଲୁନ','glass3'],
  Fitness:['ବ୍ୟାୟାମ','glass2'], Catering:['ଭୋଜନ','shelves'], Physiotherapy:['ଚିକିତ୍ସା','glass'],
  Jewellery:['ଅଳଙ୍କାର','shelves'], Pharmacy:['ଔଷଧ','boxes'], Books:['ବହି','books'],
  Clothing:['ବସ୍ତ୍ର','fabric'], Hardware:['ଯନ୍ତ୍ରପାତି','metal'], Footwear:['ଜୋତା','boxes'],
};
const labels=[
  ['Mobile Phones','Phone Repairs','Mobiles','Phone Accessories'],
  ['Optical Shop','Eyewear','Spectacles','Optical Lenses'],
  ['Flowers','Puja Items','Incense','Garlands'],
  ['Tea & Snacks','Tiffin','Breakfast','Tea Stall','Snacks'],
  ['Sweets','Bakery','Sweets & Snacks','Sweet Shop','Cakes'],
  ['Handloom','Fabrics','Cotton Sarees','Textiles','Cloth Store'],
  ['Books','Stationery','Books & Gifts','Printing','Book Stall'],
  ['Tailoring','Alterations','Dressmaking','Tailors','Stitching'],
  ['Silver Jewellery','Jewellery','Silver Filigree','Ornaments'],
  ['Groceries','Food Grains','General Store','Groceries & Rice','Vegetables'],
  ['Electricals','Hardware','Tools','Electrical Goods','Tools & Fittings'],
  ['Footwear','Shoes','Sandals','Shoes & Sandals']
];
// Same WGS84 tangent plane as scripts/world/projection.py, axes east and south.
function project(lat,lon) {
  assert(Number.isFinite(lat)&&Number.isFinite(lon));
  const rad=Math.PI/180,f=1/298.257223563,e=f*(2-f);
  function xyz(phi,lambda){
    const p=phi*rad,l=lambda*rad,s=Math.sin(p),n=6378137/Math.sqrt(1-e*s*s),r=(n+36)*Math.cos(p);
    return [r*Math.cos(l),r*Math.sin(l),(n*(1-e)+36)*s];
  }
  const origin=xyz(20.4625,85.883),p=20.4625*rad,l=85.883*rad;
  const [dx,dy,dz]=xyz(lat,lon).map((v,i)=>v-origin[i]);
  return [-Math.sin(l)*dx+Math.cos(l)*dy,Math.sin(p)*(Math.cos(l)*dx+Math.sin(l)*dy)-Math.cos(p)*dz];
}
// Keep attribution and the original POI point separate from a displaced
// display. The base game already has dedicated geometry for these records.
const region=[[-10730,-2440],[-10260,-2990],[-9480,-3240],[-8100,-3490],
  [-7540,-3520],[-6860,-2700],[-6090,-2490],[-6000,-2360],[-5720,-2160],
  [-5450,-2220],[-4820,-2170],[-4160,-1820],[-3830,-1630],[-3390,-1540],
  [-3210,-1280],[-2910,-570],[-3720,-740],[-4200,-920],[-4800,-930],
  [-5720,-1190],[-6440,-1410],[-7400,-1960],[-8700,-2200],[-9380,-2410]];
function inside(x,z){
  let yes=false;
  for(let i=0;i<region.length;i++){
    const [a,b]=region[i],[c,d]=region[(i+1)%region.length];
    if((b>z)!==(d>z)&&x<(c-a)*(z-b)/(d-b)+a)yes=!yes;
  }
  return yes;
}
const contact=/(?:\d[\s()-]*){6}|@|https?:|\b(?:dr|doctor|residence|private)\b|[\r\n]/iu;
function baseAudit(graph) {
  const known=new Map(graph.mappedPois.map(r=>[r.id,r]));
  const records=[];
  let legacy=0, personal=0;
  for(let x=-22;x<=-6;x++)for(let z=-8;z<=-2;z++){
    const f=new URL('../../public/world/cuttack/tile_'+x+'_'+z+'/visual_lod0.glb',import.meta.url);
    let b;
    try { b=readFileSync(f); } catch(e){ if(e.code==='ENOENT') continue; throw e; }
    const glb=JSON.parse(b.subarray(20,20+b.readUInt32LE(12)));
    for(const node of [...glb.nodes,...glb.meshes]){
      const ex=node.extras??{};
      for(const [sx,,sz] of ex.shopSigns??[])if(inside(sx,sz))legacy++;
      for(const p of ex.mappedPois??[]){
        const q=known.get(p.id);
        assert(q,'Unrecognized base POI '+p.id);
        const [px,,pz]=q.point;
        if(!inside(px,pz))continue;
        const name=q.tags.name??q.tags['name:en']??q.tags.brand;
        if(q.tags.amenity==='doctors'||contact.test(name??'')){ personal++; continue; }
        if(!name||name.trim()!==p.label)continue;
        records.push({name,category:p.category,mode:p.mode,point:[px,pz],offsetM:p.offsetM,
          source:'https://www.openstreetmap.org/'+p.id});
      }
    }
  }
  assert.equal(new Set(records.map(r=>r.source)).size,records.length);
  return {known:records.length,legacyGenericSigns:legacy,personalExcluded:personal,records};
}
const round=v=>Number(v.toFixed(3));
function crossRoad(x,z,u,v,graph){
  const side=(x,z,u,v,a,b)=>(u-x)*(b-z)-(v-z)*(a-x);
  return graph.edges.some(e=>{
    const a=graph.nodes[e.a],b=graph.nodes[e.b];
    if(e.bridge||Math.abs(a.x-x)>25||Math.abs(a.z-z)>25)return false;
    return side(x,z,u,v,a.x,a.z)*side(x,z,u,v,b.x,b.z)<0 &&
      side(a.x,a.z,b.x,b.z,x,z)*side(a.x,a.z,b.x,b.z,u,v)<0;
  });
}
function validate(p,rows,graph,parts){
  assert(parts.has(p.seed),'Missing or separately owned seed '+p.seed);
  assert(typeof p.name==='string'&&p.name.trim()===p.name&&p.name.length>1&&p.name.length<=38&&!contact.test(p.name),'Unsafe label');
  assert(Object.hasOwn(storeTypes,p.category),'Provide a category in storeTypes for '+p.name);
  const independent=new URL(p.evidence);
  assert(independent.protocol==='https:'&&p.note?.length>2,'Supply corroboration for '+p.name);
  if(p.overture) {
    const r=p.overture;
    assert(r.id&&r.confidence>=.55&&Object.values(r.sources).every(v=>['CDLA-Permissive-2.0','CC0-1.0'].includes(v)));
  } else {
    const source=new URL(p.source);
    assert(source.protocol==='https:'&&source.hostname!==independent.hostname,'Provide an independent point source');
  }
  const [x,z]=p.x===undefined?project(p.lat,p.lon):[p.x,p.z];
  assert(Number.isFinite(x)&&Number.isFinite(z));
  const nearest=rows.map(r=>({r,d:Math.hypot(r[0]-x,r[2]-z)})).sort((a,b)=>a.d-b.d);
  const [{r,d},{d:second}]=nearest;
  const [u,,v,nx,nz,width]=r,depth=(x-u)*nx+(z-v)*nz,across=(x-u)*nz-(z-v)*nx;
  assert.equal(r[6],p.seed,p.name+' is closer to another frontage');
  assert(d<6&&second-d>1.2&&Math.abs(across)<=width/2+1.55&&depth<4.5,'Ambiguous placement '+p.name);
  assert(!crossRoad(x,z,u,v,graph),'Opposite side of road: '+p.name);
  assert(!graph.mappedPois.some(q=>Math.hypot(x-q.point[0],z-q.point[2])<=8),'Existing OSM sign nearby');
  return {...p,point:[round(x),round(z)],wall:[u,v],part:parts.get(p.seed),offsetM:round(d),
    nextM:round(second),acrossM:round(across),depthM:round(depth),sectorStyle:r[7]-20};
}
export function catalogue(plan){
  const rows=Object.values(plan.tiles).flatMap(s=>JSON.parse(s).fronts??[]);
  const bySeed=new Map(rows.map(r=>[r[6],r]));
  const layout=load('../layout.json');
  const parts=new Map(Object.entries(layout.parts).flatMap(([part,rs])=>rs.filter(([r])=>r[7]>20).map(([r])=>[r[6],part])));
  const bytes=readFileSync(new URL('../../public/world/cuttack/road_graph.json',import.meta.url));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),plan.revision);
  assert.equal(layout.revision,plan.revision);
  const graph=JSON.parse(bytes);
  const named=reviewed.map(r=>validate(r,rows,graph,parts));
  const unique=new Set(named.map(v=>v.seed));
  assert.equal(unique.size,named.length,'Duplicate storefront');
  assert.equal(new Set(named.map(p=>p.overture?.id??p.source)).size,named.length,'Duplicate place point');
  assert.equal(bySeed.size,cells.flat().length);
  assert.equal(new Set(cells.flat()).size,rows.length);
  assert(cells.length===264);
  const all=cells.map((ids,slot)=>{
    const before=ids.map(id=>bySeed.get(id)),k=before[0][11];
    assert(before.every(r=>r[11]===k));
    return {slot,k,name:labels[k][slot%labels[k].length],entries:before.filter(r=>!unique.has(r[6]))};
  });
  // Reserve the four common road plates in 264..267. Use the eight spare
  // rectangles first, then reclaim the least-used generic cells of each trade.
  const spare=[268,269,270,271,272,273,274,275];
  const rank=[...all].sort((a,b)=>a.entries.length-b.entries.length||a.slot-b.slot);
  const released=new Set(),moved=new Set(unique);
  for(const sign of rank){
    if(spare.length>=named.length)break;
    if(all.filter(s=>s.k===sign.k&&!released.has(s)).length<2)continue;
    released.add(sign);spare.push(sign.slot);
  }
  assert(spare.length>=named.length,'Not enough sign cells');
  for(const sign of released)for(const r of sign.entries){
    const choices=all.filter(s=>s.k===sign.k&&!released.has(s));
    const score=s=>Math.min(2000,...s.entries.map(t=>Math.hypot(t[0]-r[0],t[2]-r[2])))-75*s.entries.length;
    choices.sort((a,b)=>score(b)-score(a));
    choices[0].entries.push(r);moved.add(r[6]);
  }
  const designs=all.filter(s=>!released.has(s)&&s.entries.length);
  const merchandise={};
  for(const [i,p] of named.entries()){
    const row=bySeed.get(p.seed),[local,texture]=storeTypes[p.category];
    p.cell=spare[i];
    designs.push({slot:p.cell,k:row[11],name:p.name,entries:[row],local,tag:p.category.toUpperCase(),verified:true});
    merchandise[p.seed]=texture;
  }
  assert.equal(new Set(designs.map(s=>s.slot)).size,designs.length);
  assert.equal(designs.flatMap(s=>s.entries).length,rows.length);
  const audit={revision:plan.revision,source:'Overture Maps Foundation 2026-12-16.0, verified against public listings',
    activeShops:parts.size,sharedWithTonpe:rows.length-parts.size,named:unique.size,
    categoryOnly:parts.size-unique.size,affectedParts:[...new Set([...moved].map(id=>parts.get(id)).filter(Boolean))].sort(),
    baseOsm:baseAudit(graph),matches:named};
  const save=(f,d)=>writeFileSync(new URL(f,import.meta.url),JSON.stringify(d,null,2)+'\n');
  save('../qa/places.json',audit);
  save('../assets/shop-stock.json',merchandise);
  console.log('Existing OSM place boards',audit.baseOsm.known,'legacy signs',audit.baseOsm.legacyGenericSigns);
  console.log('Matched commercial fronts',unique.size,'of',parts.size,'affected parts',audit.affectedParts.join(' '));
  return designs.sort((a,b)=>a.slot-b.slot);
}
