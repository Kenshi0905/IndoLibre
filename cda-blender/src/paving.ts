// SPDX-License-Identifier: AGPL-3.0-or-later
// Existing LOD0 asphalt and trim only. No standalone mesh, additional pass,
// delta-time work, collision change or modifications to lane placement.
import * as T from 'three';

type Batch={name:string; spans:[string,number,number][]};
type Surface={map:T.Texture; users:number; bitmap?:ImageBitmap};
let active:Surface|undefined;

function acquire(mat:T.MeshStandardMaterial){
  if(!active){
    // RGB and alpha are independent data fields. Avoid HTML image decode
    // premultiplying the gravel by the district mask. Empty alpha leaves the
    // original city PBR materials unchanged while the file is being fetched.
    const map:T.Texture=new T.Texture(new ImageData(1,1));
    map.wrapS=map.wrapT=T.RepeatWrapping;
    map.anisotropy=2;
    map.flipY=false;
    map.name='CDA weathering';
    map.needsUpdate=true;
    const entry:Surface={map,users:0};
    active=entry;
    fetch('/cda/paving.webp').then(r=>{
      if(!r.ok)throw Error('HTTP '+r.status);
      return r.blob();
    }).then(file=>createImageBitmap(file,{premultiplyAlpha:'none',colorSpaceConversion:'none'})).then(image=>{
      if(!entry.users){image.close();return}
      map.dispose();
      map.image=entry.bitmap=image;
      map.needsUpdate=true;
    }).catch(e=>console.warn('CDA paving unavailable, retaining city surfaces',e));
  }
  const entry=active;
  entry.users++;
  function release(){
    mat.removeEventListener('dispose',release);
    if(--entry.users===0){
      entry.map.dispose();
      entry.bitmap?.close();
      active=undefined;
    }
  }
  mat.addEventListener('dispose',release);
  return entry.map;
}

// Rows of 500 m tiles intersecting AREA in scripts/world/cda_layout.py.
// The mask in paving.webp clips the exact irregular edge within each row.
const coverage=[
  [-8000,-8000],[-10500,-7500],[-11000,-6500],[-11000,-5000],
  [-8000,-3500],[-7000,-3500],[-5500,-3000]
];
const finish:Record<string,number>={
  Centre_Line:1,Lane_Dashes:1,Edge_Stripe:1,Zebra_Crossing:1,
  Track_Surface_Kerb:2,Kerb_Face:2,Sidewalk:3,Road_Shoulder:4,Roadbed:4,
  Land_residential:5,Land_urban:5,Land_commercial:5,Land_retail:5,
  Land_industrial:5,Land_service:5,Land_path:5,Building_Plinth:6
};

// Local 8-bit tree footprints. This follows the original sloped pavement,
// including crossings between land-use faces and raised sidewalk faces.
function rootBeds(root:T.Group){
  const n=1024,scale=n/500;
  const pixels=new Uint8Array(n*n);
  for(const [x,,z,,r,kind] of root.userData.vegetation??[]){
    const cx=x*scale-.5,cz=z*scale-.5;
    const bush=kind==='shrub';
    const bed=scale*(bush?Math.min(.85,.28+.62*r):Math.min(1.16,.57+.106*r));
    const reach=scale*(bush?1.4:Math.min(5,1.45+.66*r));
    for(let i=Math.max(0,Math.ceil(cz-reach));i<=Math.min(n-1,cz+reach);i++)
      for(let j=Math.max(0,Math.ceil(cx-reach));j<=Math.min(n-1,cx+reach);j++){
        const a=Math.abs(i-cz),b=Math.abs(j-cx),d=Math.hypot(a,b);
        const contact=72*Math.max(0,1-d/reach);
        const soil=244-160*Math.max(0,((bush?d:.64*Math.max(a,b)+.36*d)/bed-.52));
        const k=i*n+j;
        pixels[k]=Math.max(pixels[k],contact,soil);
      }
  }
  const texture=new T.DataTexture(pixels,n,n,T.RedFormat);
  texture.name='CDA planting beds';
  texture.magFilter=texture.minFilter=T.LinearFilter;
  texture.needsUpdate=true;
  return texture;
}

// Dressing anchors from cda_layout.py, plus the observed Bakery approach
// and the park gate. Blend in the GPU over the original pavement triangles.
// Warmth: negative for damp concrete, positive for loose ochre or sand.
// Deck abrasion: fresh blacktop -> weathered unmarked residential streets.
const looks=[
  [-3251,-807,.9,.26],[-3787,-1492,.87,.31],[-4456,-1560,.16,.15],
  [-4741,-1203,-1,.39],[-5820,-1517,.82,.43],[-5663,-1869,-1,.45],
  [-6642,-2331,.85,.41],[-6466,-2016,.87,.45],[-6712,-1916,-1,.44],
  [-7354,-2348,.43,.39],[-8220,-2560,.72,.95],[-9580,-2730,1,.39],
  [-10440,-2640,0,.08]
];

// Simplified horizontal tangents of way 459719033 around the Shelter Road
// reference. Use metres along the road for alternating 60 cm kerb paint.
const shelter=[[-10049.27,-2706.46],[-10104.41,-2681.89],[-10183.60,-2656.58],
  [-10199.28,-2648.85],[-10275.44,-2601.48],[-10308.07,-2580.24],
  [-10389.06,-2535.60],[-10413.91,-2517.36],[-10472.79,-2461.11],[-10500.28,-2430.09]];
function paint(x:number,z:number,out:Float32Array,k:number){
  let closest=Infinity,chain=0,where=0;
  for(let i=1;i<shelter.length;i++){
    const a=shelter[i-1],b=shelter[i],dx=b[0]-a[0],dz=b[1]-a[1];
    const u=x-a[0],v=z-a[1],n=dx*dx+dz*dz,len=Math.sqrt(n);
    const t=Math.max(0,Math.min(1,(u*dx+v*dz)/n));
    const r=(u-t*dx)**2+(v-t*dz)**2;
    if(r<closest){where=chain+t*len;closest=r}
    chain+=len;
  }
  out[k+1]=Math.min(1,Math.max(0,6.9-Math.sqrt(closest)));
  out[k+2]=where/1.2;
}

function classify(geo:T.BufferGeometry,ranges:Batch['spans'],deck:boolean,x:number,z:number){
  const p=geo.getAttribute('position');
  const tags=new Float32Array(p.count*3);
  let any=false;
  for(const [name,from,to] of ranges){
    const code=deck?1:finish[name];
    if(!code)continue;
    any=true;
    for(let i=from;i<to;i++){
      const X=p.getX(i)+x,Z=p.getZ(i)+z,k=i*3;
      tags[k]=code;
      if(!deck&&code===2){
        if(X<-10040)paint(X,Z,tags,k);
        continue;
      }
      let best=Infinity,look=looks[0];
      for(let j=0;j<looks.length;j++){
        const l=looks[j],d=(l[0]-X)**2+(l[1]-Z)**2;
        if(d<best){look=l;best=d}
      }
      tags[k+1]=look[2];
      if(deck)tags[k+2]=look[3];
      else if(code===3){
        const d=(X+7204.567)**2+(Z+2314.163)**2;
        tags[k+2]=Math.min(1,Math.max(0,(220**2-d)/(220**2-155**2)));
      }
    }
  }
  if(any)geo.setAttribute('cdaFinish',new T.BufferAttribute(tags,3));
  return any;
}

// Preserve the city's continuous lane UVs, polished wheel tracks, tangent
// normal, roughness and shadowing. Put repairs and grime in world space so
// they cut across lanes, junction fans, tiled geometry and floating origins.
const deckLook=`
  vec3 tar=grain*grain*(.64+.45*grain);
  float dry=smoothstep(.355,.67,sector+.32*(grain.r-.408));
  vec3 finish=mix(diffuseColor.rgb,tar,.49+.35*cdaDetail.y);
  finish*=vec3(.979,.971,.956)+dry*vec3(.36,.238,.142)*(.49+.73*cdaSite.w);
  if(cdaSite.w<0.){
    float wet=1.-smoothstep(.247,.384+dry*.036,grain.g);
    vec3 cement=vec3(.248,.232,.213)*(.49+1.23*grain.g)*(1.-.38*wet);
    finish=mix(finish,cement,-.72*cdaSite.w);
  }
  diffuseColor.rgb=mix(diffuseColor.rgb,finish,strength);
`;
const vergeLook=`
  vec3 old=diffuseColor.rgb;
  float grit=grain.g-.411;
  float age=smoothstep(.38,.78,sector);
  float contact=smoothstep(.58,.91,sector);
  float ochre=max(0.,cdaSite.w);
  vec3 dust=mix(vec3(.226,.215,.19),vec3(.38,.251,.137),ochre)*(1.+grit*2.43);
  vec3 finish;
  if(cdaSite.z<1.5){
    // Recesses in the emulsion show through worn thermoplastic paint.
    float coat=clamp(.808+grit*1.69-.18*age,.22,.95);
    finish=mix(grain*grain*.83,old,coat);
  }else if(cdaSite.z<3.5){
    float crown=cdaSite.z<2.5?.23:.40;
    vec3 concrete=old*(.827+1.31*grit);
    finish=mix(concrete,dust,crown+.23*age);
    if(cdaSite.z<2.5){
      float span=fwidth(cdaDetail.y);
      float stripe=abs(fract(cdaDetail.y)-.5);
      float light=mix(smoothstep(.225,.275,stripe),.5,smoothstep(.1,.51,span));
      vec3 enamel=mix(vec3(.033,.035,.037),vec3(.71,.704,.656),light);
      finish=mix(finish,enamel*(.96+.9*grit),.95*cdaSite.w);
    }else{
      finish*=1.+min(0.,cdaSite.w)*smoothstep(.0,.155,-grit)*.41;
      finish=mix(finish,vec3(.365,.115,.065)*(1.+grit*1.8),.84*cdaDetail.y);
    }
  }else if(cdaSite.z<5.5){
    // Sand around commercial and residential plots, deepening where
    // soil meets an actual building footprint. Do not tint green areas.
    finish=mix(old,dust,cdaSite.z<4.5?.74:.78);
    vec3 grit2=texture2D(cdaPaving,cdaSite.xy/6.13).rgb;
    finish*=.58+grit2;
  }else{
    finish=mix(old,dust*.51,.28);
  }
  if(cdaSite.z>2.5 && cdaSite.z<5.5){
    float root=texture2D(cdaBeds,(cdaSite.xy-cdaAnchor)/500.).r;
    vec3 soil=vec3(.151,.102,.055)*max(.24,.86+grit*4.2);
    finish=mix(finish,soil,smoothstep(.34,.55,root+.44*grit));
    finish*=1.-.42*root;
  }
  diffuseColor.rgb=mix(old,finish*(1.-contact*.395),strength);
`;

function weather(deck:boolean,tonpe:boolean){
  // applyRoad runs first. Keep its weathering intact wherever it handles
  // the deck, painted road markings, forest floor and contact shadows.
  const exclude=tonpe?`
    float bufferM=${deck?'5.7':'(cdaSite.z<1.5?7.5:47.)'};
    strength*=max(smoothstep(bufferM,bufferM+4.,abs(tpStation.x)),
      max(1.-smoothstep(-11.,10.,tpStation.y),smoothstep(1136.,1157.,tpStation.y)));
  `:'';
  return `
  if(cdaSite.z>.5 && vViewPosition.z<147.){
    float sector=texture2D(cdaPaving,cdaSite.xy/vec2(8192.,3328.)).a;
    float strength=smoothstep(.115,.237,sector)*(1.-smoothstep(113.,147.,vViewPosition.z));
    ${exclude}
    vec2 grid=mat2(.94438,-.32885,.32885,.94438)*cdaSite.xy;
    grid+=cdaDetail.x*vec2(.22,.68);
    vec3 grain=texture2D(cdaPaving,grid*${deck?'(1./38.)':'(1./17.3)'}).rgb;
    ${deck?deckLook:vergeLook}
  }
  `;
}

export function applyPaving(root:T.Group,x:number,z:number,batches:Batch[]){
  const row=coverage[(z+4000)/500];
  if(!row||x<row[0]||x>row[1])return;
  for(const mesh of root.children){
    if(!(mesh instanceof T.Mesh))continue;
    const deck=mesh.name==='Track_Surface_Road_100';
    if(!deck&&mesh.name!=='Blocks')continue;
    const mat=mesh.material;
    if(!(mat instanceof T.MeshStandardMaterial)||mat.userData.cdaPaving)continue;
    const batch=batches.find(b=>b.name===mesh.name);
    if(!batch||!classify(mesh.geometry,batch.spans,deck,x,z))continue;
    const map=acquire(mat);
    const beds=deck?null:rootBeds(root);
    if(beds)mat.addEventListener('dispose',()=>beds.dispose());
    mat.userData.detailMaps=[...(mat.userData.detailMaps??[]),map];
    mat.userData.cdaPaving=true;
    const prior=mat.onBeforeCompile;
    const key=mat.customProgramCacheKey()+'-cda-'+(deck?'deck':'trim');
    const look=weather(deck,!!mat.userData.tpRoad);
    mat.customProgramCacheKey=()=>key;
    mat.onBeforeCompile=(s,r)=>{
      prior.call(mat,s,r);
      s.uniforms.cdaAnchor={value:new T.Vector2(x+10900,z+3720)};
      s.uniforms.cdaPaving={value:map};
      if(beds)s.uniforms.cdaBeds={value:beds};
      s.vertexShader='uniform vec2 cdaAnchor; varying vec4 cdaSite; varying vec2 cdaDetail;\n'+
        'attribute vec3 cdaFinish;\n'+
        s.vertexShader.replace('#include <begin_vertex>',`
          #include <begin_vertex>
          cdaSite=vec4(position.xz+cdaAnchor,cdaFinish.xy);
          cdaDetail=vec2(0.,cdaFinish.z);
          ${deck?'':'if(cdaFinish.x==2.||cdaFinish.x==6.)cdaDetail.x=position.y;'}
        `);
      s.fragmentShader='uniform vec2 cdaAnchor; uniform sampler2D cdaBeds,cdaPaving; varying vec4 cdaSite; varying vec2 cdaDetail;\n'+
        s.fragmentShader.replace('#include <color_fragment>','#include <color_fragment>\n'+look);
    };
    mat.needsUpdate=true;
  }
}
