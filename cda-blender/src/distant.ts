// SPDX-License-Identifier: AGPL-3.0-or-later
import * as T from 'three';
let map:T.Texture|null=null,users=0;
export function distant(kind:string){
  if(!map){
    map=new T.TextureLoader().load('/cda/horizon.webp');
    map.name='CDA • crown projections';
    map.colorSpace=T.SRGBColorSpace;
  }
  const p:number[]=[],uv:number[]=[],idx:number[]=[],n:number[]=[],colors:number[]=[];
  const row=kind==='canopy'?1:kind==='shrub'?2:0;
  for(let i=0;i<2;i++){
    for(const [x,y] of [[0,0],[1,0],[1,1],[0,1]]){
      const u=(x-.5)/.475,v=(y-.035)/.923;
      p.push(i===0?u:0,kind==='shrub'?(v-.37)*1.51:v,i===0?0:u);
      n.push(0,1,0);
      uv.push((x+i)*.5,(y+2-row)/3);
      const tint=y?1.12:.78;
      colors.push(tint,tint,tint);
    }
    idx.push(...[0,1,2,0,2,3].map(k=>k+4*i));
  }
  const geometry=new T.BufferGeometry();
  geometry.setAttribute('position',new T.Float32BufferAttribute(p,3));
  geometry.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
  geometry.setAttribute('normal',new T.Float32BufferAttribute(n,3));
  geometry.setAttribute('color',new T.Float32BufferAttribute(colors,3));
  geometry.setIndex(idx);
  const material=new T.MeshStandardMaterial({map,vertexColors:true,side:T.DoubleSide,alphaTest:.245,roughness:1});
  material.name='Foliage_'+kind;
  material.onBeforeCompile=s=>{
    s.fragmentShader=s.fragmentShader.replace('#include <normal_fragment_begin>',
      '#include <normal_fragment_begin>\n normal=mat3(viewMatrix)*vec3(0.,1.,0.);');
  };
  users++;
  material.addEventListener('dispose',()=>{if(!--users){map?.dispose();map=null;}});
  return {geometry,material,depth:undefined,users:0};
}
