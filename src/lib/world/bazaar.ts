// SPDX-License-Identifier: AGPL-3.0-or-later
import * as T from 'three';
import { CELL_W, CELL_H, COLUMNS, SIGN_ROW, type MarketGeometry } from './bazaar-geometry';
import { marketFittings } from './market-textures';
import { streetRange } from './street-range';

// Fictional supplements. Mapped POIs use their separate original sign atlas.
const names = ('Aroha|Taru|Nirva|Sarangi|Rituka|Indu|Nila|Bakul|Kesar|Suravi|Basanta|Saheli|Dhara|Banani|Seuli|Kalika|Kuhu|Navika|Praba|Ruma|Rini|Padma|Milan|Udaya|Chitra|Mahua|Koyel|Lipi|Rakhi|Swarna|Shila|Kiran|Gitali|Rupali|Pallab|Ananta|Sathi|Mitra|Rekha|Badal|Pratik|Kusum|Madhur|Nayan|Renu|Sukanti').split('|');
const stores = [
 ['Mobile','ମୋବାଇଲ','SERVICE  •  ACCESSORIES'],['Optics','ଚଷମା','EYE TEST  /  FRAMES'],
 ['Puja Bhandar','ପୂଜା ସାମଗ୍ରୀ','FLOWERS  •  INCENSE'],['Tiffin','ଜଳଖିଆ','BARA  •  GHUGUNI  •  CHA'],
 ['Sweets','ମିଠା','CHHENA  •  GAJA'],['Handloom','ଶାଢ଼ୀ','COTTON  /  SILK  /  SAMBALPURI'],
 ['Bazaar','ବଜାର','WHOLESALE  &  RETAIL'],['Tailors','ଦରଜୀ','ALTERATIONS  •  BLOUSES'],
 ['Silver','ରୂପା','TARAKASI  /  FILIGREE'],['Stores','ଭଣ୍ଡାର','GENERAL MERCHANTS'],
 ['Electricals','ଇଲେକ୍ଟ୍ରିକାଲ୍ସ','FANS  /  LIGHTS  /  REPAIRS'],['Footwear','ଜୋତା','SHOES  •  SANDALS'],
];
const inks=['#862628','#1a3562','#104d40','#56253c','#9a231c','#26313b','#aa5228','#336372','#43214f','#24417c','#b93528','#182522'];
function paint(ctx:CanvasRenderingContext2D, boards:number[][]) {
  ctx.drawImage(marketFittings(),0,0);
  ctx.textBaseline='middle';ctx.textAlign='center';
  for(const [i,[seed,type,district,stall]] of boards.entries()){
    const a=i%COLUMNS*CELL_W,b=(Math.floor(i/COLUMNS)+SIGN_ROW)*CELL_H;
    const [trade,local,line]=district>=20 && (seed&4) ? cdaTrades[type] : stores[type];
    const title=names[(seed>>>4)%names.length]+' '+trade;
    const ink=inks[(seed>>>7)%inks.length], ivory='#fff1d0', gold='#ffe08b';
    const light=seed%(district>=20?3:5)===0, narrow=seed%3===0;
    ctx.fillStyle=light?ivory:ink;ctx.fillRect(a,b,CELL_W,CELL_H);
    ctx.fillStyle=light?ink:gold;
    if(seed%2)ctx.fillRect(a+5,b+4,214,2);
    ctx.fillRect(a+5,b+57,214,2);
    ctx.fillStyle=light?ink:ivory;
    ctx.font=seed%2?'900 25px Arial':'bold 26px Georgia';
    ctx.fillText(seed%2?title.toUpperCase():title,a+112,b+(narrow?36:23),209);
    ctx.fillStyle=light?'#40312e':gold;
    ctx.font='bold '+(narrow?14:13)+'px "Nirmala UI","Noto Sans Oriya",Arial,sans-serif';
    ctx.fillText(narrow||stall?local:line,a+112,b+(narrow?14:46),208);
    // Inset bevel and dirt at the sheet's top edge.
    ctx.fillStyle='#140e0e40';ctx.fillRect(a,b,CELL_W,3);
    ctx.fillRect(a,b,3,CELL_H);
  }
}
const cdaTrades=[
  ['Digital','ଡିଜିଟାଲ','PRINTS  /  REPAIRS'],['Eye Studio','ଚଷମା','SPECTACLES  /  LENSES'],
  stores[2],['Kitchen','ଜଳଖିଆ','ROLLS  •  CHA  •  SNACKS'],['Bakery','ବେକେରୀ','CAKES  •  BREAD'],
  ['Home Decor','ସାଜସଜ୍ଜା','CURTAINS  /  LINENS'],['Stationery','ଖାତା','BOOKS  •  GIFTS'],
  ['Boutique','ପୋଷାକ','DESIGN  /  STITCHING'],['Jewels','ରୂପା','GOLD  /  SILVER'],
  ['Fresh Mart','ଭଣ୍ଡାର','GROCERIES  •  DAIRY'],['Hardware','ଯନ୍ତ୍ରପାତି','TOOLS  /  FITTINGS'],stores[11]
];
function signAtlas(data:MarketGeometry):T.Texture {
  if (!data.boards.length) {
    const white = new T.DataTexture(new Uint8Array([255,255,255,255]),1,1);
    white.needsUpdate=true;
    return white;
  }
  const canvas=document.createElement('canvas');
  canvas.width=CELL_W*COLUMNS;
  canvas.height=CELL_H*(Math.ceil(data.boards.length/COLUMNS)+SIGN_ROW);
  const ctx=canvas.getContext('2d',{alpha:false});
  if(!ctx)throw Error('No canvas for the bazaar facade atlas');
  paint(ctx,data.boards);
  const map=new T.CanvasTexture(canvas);
  map.name='Cuttack/Bazaar';
  map.colorSpace=T.SRGBColorSpace; map.flipY=false;map.anisotropy=4;
  return map;
}
export function mountBazaar(root:T.Group, data:MarketGeometry, atlas:(data:MarketGeometry)=>T.Texture=signAtlas) {
  if(!data.indices.length)return;
  const map=atlas(data);
  const geo=new T.BufferGeometry();
  geo.setAttribute('position',new T.BufferAttribute(data.positions,3));
  geo.setAttribute('color',new T.BufferAttribute(data.colors,3,true));
  geo.setAttribute('uv',new T.BufferAttribute(data.uv,2));
  geo.setIndex(new T.BufferAttribute(data.indices,1));
  if(data.cellEnds) {
    const index=geo.getIndex()!.setUsage(T.DynamicDrawUsage);
    root.userData.streetRange=streetRange(data.indices,data.cellEnds,count=>{
      geo.setDrawRange(0,count);
      if(count){
        index.clearUpdateRanges();
        index.addUpdateRange(0,count);
        index.needsUpdate=true;
      }
    });
  }
  const material=new T.MeshStandardMaterial({map,vertexColors:true,side:T.DoubleSide,flatShading:true,roughness:.83});
  // Only the sign cells glow. The neutral atlas swatch carries all other
  // geometry and must stay dark at night.
  material.emissive.setHex(0xffffff);material.emissiveIntensity=0;
  material.userData.nightEmissive={day:0,night:.85};
  material.onBeforeCompile=s=>{
    s.fragmentShader=s.fragmentShader.replace('#include <emissivemap_fragment>',
      'totalEmissiveRadiance *= diffuseColor.rgb * step('+SIGN_ROW+'.0, vMapUv.y * float(textureSize(map,0).y) / '+CELL_H+'.0);');
  };
  const mesh=new T.Mesh(geo,material);mesh.name='Bazaar_Fronts';
  mesh.userData.frontCount=data.boards.length;
  mesh.userData.marketProps=data.counts;
  mesh.userData.propStart=data.propStart;
  mesh.userData.frontEnd=data.frontEnd;
  mesh.userData.fenceStart=data.fenceStart;
  mesh.userData.homeStart=data.homeStart;
  mesh.userData.blockStart=data.blockStart;
  mesh.receiveShadow=true;
  mesh.castShadow=!data.far;
  root.add(mesh);
}
