// SPDX-License-Identifier: AGPL-3.0-or-later
// Reuse the city PBR passes and the original physical decks. Positions in
// each visual tile are local, so world rebases never move the road finish.
import * as T from 'three';
type Batch = {name:string; spans:[string,number,number][]};
type Strip = {
  shade:T.Texture;soil:T.Texture;
  users:number; map:T.Texture; ready:{value:number}; placeholder:ImageData; bitmap?:ImageBitmap;
};
let shared:Strip|undefined;

function acquire(owner:T.MeshStandardMaterial) {
  if(!shared) {
    const placeholder=new ImageData(new Uint8ClampedArray([110,108,104,255]),1,1);
    const map=new T.Texture(placeholder);
    map.name='Tonpe/road';
    map.flipY=false;
    map.colorSpace=T.SRGBColorSpace;
    map.wrapS=T.ClampToEdgeWrapping;
    map.wrapT=T.RepeatWrapping;
    map.anisotropy=4;
    map.needsUpdate=true;
    const loader=new T.TextureLoader();
    const shade=loader.load('/tonpe/shade.webp');
    const soil=loader.load('/tonpe/soil.webp');
    shade.flipY=false;
    soil.colorSpace=T.SRGBColorSpace;
    soil.anisotropy=2;
    soil.wrapS=soil.wrapT=T.RepeatWrapping;
    const strip:Strip={map,soil,shade,users:0,ready:{value:0},placeholder};
    shared=strip;
    fetch('/tonpe/road.webp').then(r=>{
      if(!r.ok)throw Error('Road image HTTP '+r.status);
      return r.blob();
    }).then(b=>createImageBitmap(b,{colorSpaceConversion:'none',premultiplyAlpha:'none'})).then(bitmap=>{
      if(!strip.users){bitmap.close();return}
      if(map.version) map.dispose();
      strip.bitmap=bitmap;
      map.image=bitmap;
      map.needsUpdate=true;
      strip.ready.value=1;
    }).catch(e=>console.warn('Tonpe surface unavailable, using base PBR material',e));
  }
  const strip=shared;
  strip.users++;
  function release(){
    owner.removeEventListener('dispose',release);
    if(--strip.users===0){
      strip.map.image=strip.placeholder;
      strip.map.dispose();
      strip.soil.dispose();
      strip.shade.dispose();
      strip.bitmap?.close();
      shared=undefined;
    }
  }
  owner.addEventListener('dispose',release);
  return strip;
}

const trim:Record<string,number>={
  Lane_Dashes:1, Centre_Line:1, Zebra_Crossing:1, Edge_Stripe:1,
  Track_Surface_Kerb:2, Kerb_Face:2,
  Sidewalk:3, Road_Shoulder:3,
  Land_residential:4, Land_urban:4, Land_commercial:4, Land_retail:4
};

const vertexCode=`
  vec2 tpWorld=position.xz+tpAnchor;
  float tpS=dot(tpWorld,vec2(-.930489522,-.366318509));
  // Way 90613690 changes course slightly at station 813.
  float tpD=dot(tpWorld,vec2(-.366318509,.930489522))-.008-.001405*max(0.,tpS-813.);
  tpStation=vec2(tpD,tpS);
`;
const declarations=`
  varying vec2 tpStation;
  uniform sampler2D tpFinish;
  uniform sampler2D tpContact;
  uniform sampler2D tpLitter;
  uniform float tpStrength;
`;
// In fragment space all station values remain in metres. A slow variation
// in the along-road scale prevents identical seams under the lane dashes.
const coords=`
  float d=tpStation.x, s=tpStation.y, widthM=abs(d);
  float phase=s*.037+d*.24;
  float rng=sin(phase)*.76+sin(.111*s-.17*d)*.36;
  float lengthM=s+3.4*sin(.017*s)+1.1*sin(.047*s);
  vec2 deckUV=vec2(.5+d/15.,lengthM/96.);
  float weight=tpStrength*smoothstep(10.,60.,s)*(1.-smoothstep(1075.,1136.,s));
`;
const asphalt=`
  if(abs(tpStation.x)<5.7 && tpStation.y>10. && tpStation.y<1136.){
    ${coords}
    vec2 wornUV=vec2(.5+clamp(d,-3.46,3.46)/15.,deckUV.y);
    vec3 tar=texture2D(tpFinish,wornUV).rgb;
    float chips=dot(diffuseColor.rgb,vec3(.25,.55,.20));
    float blend=weight*(1.-smoothstep(3.52,5.66,widthM));
    float exposure=1.+.071*rng+.08*sin(1.07*s+d*.62);
    vec3 matTone=tar*exposure*clamp(.87+1.18*chips,.82,1.35);
    diffuseColor.rgb=mix(diffuseColor.rgb,matTone,.86*blend);
    vec3 patches=texture2D(tpContact,vec2(.5+d/96.,s/1152.)).rgb;
    float fleck=texture2D(tpLitter,vec2(s,d)/11.).g;
    float penumbra=patches.b*(.26+clamp(fleck*2.1,0.,.58))+.17*patches.g;
    diffuseColor.rgb*=vec3(1.09,1.025,.957)-vec3(.43,.39,.31)*penumbra*blend;
  }
`;
const ground=`
  if(tpType>1.5 && abs(tpStation.x)<47. && tpStation.y>10. && tpStation.y<1136.){
    float d=tpStation.x, s=tpStation.y;
    vec3 patchMask=texture2D(tpContact,vec2(.5+d/96.,s/1152.)).rgb;
    vec3 litter=texture2D(tpLitter,vec2(-d,s)/14.).rgb;
    float grove=(1.-smoothstep(300.,342.,s))*smoothstep(22.,51.,s);
    float lawn=smoothstep(4.2,6.7,abs(d))*(1.-smoothstep(31.,47.,abs(d)));
    float mottling=texture2D(tpLitter,vec2(.73*s-.68*d,.68*s+.73*d)/39.).g;
    vec3 aged=litter*clamp(.68+2.8*mottling,.68,1.38);
    diffuseColor.rgb=mix(diffuseColor.rgb,aged,grove*lawn*.96);
    if(s>327. && tpType>3.5){
      float dust=.25*(1.-smoothstep(9.,15.,abs(d)));
      diffuseColor.rgb=mix(diffuseColor.rgb,litter*vec3(1.55,1.31,1.24),dust);
    }
    diffuseColor.rgb*=max(vec3(.17),1.-vec3(.6,.55,.47)*patchMask.r-.32*patchMask.g-.16*patchMask.b);
  }
  if(tpType>.5 && abs(tpStation.x)<7.49 && tpStation.y>10. && tpStation.y<1136.){
    ${coords}
    vec3 dust=texture2D(tpFinish,deckUV).rgb*(1.+.073*rng);
    float shade=1.-smoothstep(278.,382.,s);
    float age=dot(dust,vec3(.31,.52,.17));
    float contrast=dot(diffuseColor.rgb,vec3(.31,.52,.17));
    if(tpType<1.5){
      // Paint retains visible sharp edges, while traffic abrasion and
      // windborne dust let small pieces of the asphalt show through.
      float pigment=clamp(.52+age*.82+contrast*.14+.097*rng,.36,.91);
      float wear=1.-smoothstep(3.48,4.94,widthM);
      diffuseColor.rgb=mix(diffuseColor.rgb,mix(dust,diffuseColor.rgb,pigment),weight*wear);
    }else if(tpType<2.5){
      float t=abs(fract(s/1.21+.22*sign(d))-.50);
      float joint=1.-smoothstep(.002,.014+fwidth(s)*.35,t);
      vec3 concrete=mix(diffuseColor.rgb,dust,.35);
      concrete*=.79-.16*shade-.39*joint;
      diffuseColor.rgb=mix(diffuseColor.rgb,concrete,weight*(1.-smoothstep(5.15,6.,widthM)));
    }else{
      // Pavers give way to compacted ochre earth along the plantation.
      float outer=1.-smoothstep(5.15,7.44,widthM);
      float edgeAO=smoothstep(3.71,4.,widthM);
      float bank=tpType>3.5?.48:1.;
      float stain=bank*weight*outer*(.68+.29*shade);
      vec3 soil=dust*(.79+.2*edgeAO-.10*shade);
      vec3 mask=texture2D(tpContact,vec2(.5+d/96.,s/1152.)).rgb;
      soil=mix(soil,texture2D(tpLitter,vec2(d,s)/14.).rgb,shade*.34);
      soil*=max(.28,1.-dot(mask,vec3(.64,.27,.15)));
      diffuseColor.rgb=mix(diffuseColor.rgb,soil,stain);
    }
  }
`;

export function applyRoad(root:T.Group,x:number,z:number,batches:Batch[]){
  // Reject the other parts of the city before obtaining the shared texture.
  const cx=x+250+5195.793, cz=z+250+1421.473;
  const s=-.930489522*cx-.366318509*cz, d=-.366318509*cx+.930489522*cz;
  if(s< -317 || s>1464 || Math.abs(d)>335)return;
  for(const mesh of root.children){
    if(!(mesh instanceof T.Mesh))continue;
    const deck=mesh.name==='Track_Surface_Road_100';
    if(!deck && mesh.name!=='Blocks')continue;
    const mat=mesh.material;
    if(!(mat instanceof T.MeshStandardMaterial)||mat.userData.tpRoad)continue;
    if(!deck){
      const b=batches.find(v=>v.name==='Blocks');
      if(!b) continue;
      const categories=new Uint8Array(mesh.geometry.getAttribute('position').count);
      for(const [label,start,stop] of b.spans)if(trim[label])categories.fill(trim[label],start,stop);
      mesh.geometry.setAttribute('tpSurface',new T.BufferAttribute(categories,1));
    }
    const strip=acquire(mat);
    mat.userData.detailMaps=[...(mat.userData.detailMaps??[]),strip.map,strip.soil,strip.shade];
    mat.userData.tpRoad=true;
    const prior=mat.onBeforeCompile;
    const key=mat.customProgramCacheKey()+'-tonpe-'+(deck?'deck':'ground');
    mat.customProgramCacheKey=()=>key;
    mat.onBeforeCompile=(shader,renderer)=>{
      prior.call(mat,shader,renderer);
      shader.uniforms.tpAnchor={value:new T.Vector2(x+5195.793,z+1421.473)};
      shader.uniforms.tpFinish={value:strip.map};
      shader.uniforms.tpContact={value:strip.shade};
      shader.uniforms.tpLitter={value:strip.soil};
      shader.uniforms.tpStrength=strip.ready;
      shader.vertexShader='uniform vec2 tpAnchor;varying vec2 tpStation;\n'+
        (deck?'':'attribute float tpSurface;varying float tpType;\n')+
        shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\n'+
          vertexCode+(deck?'':'tpType=tpSurface;\n'));
      shader.fragmentShader=declarations+(deck?'':'varying float tpType;\n')+
        shader.fragmentShader.replace('#include <color_fragment>','#include <color_fragment>\n'+(deck?asphalt:ground));
    };
    mat.needsUpdate=true;
  }
}
