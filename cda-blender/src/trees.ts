// SPDX-License-Identifier: AGPL-3.0-or-later
import * as T from 'three';
import library from '../../tonpe-km/assets/branches.json';
// The master meshes are authored in Blender, then shared by every instance.
// Only the unit transform and tint change. Release the cutout with the last user.
let map:T.Texture|null=null, clients=0;
export function botanical(kind:string,wind:(m:T.Material)=>void){
  const bush=kind==='shrub';
  const src=library[bush?'grove':kind as keyof typeof library];
  const geometry=new T.BufferGeometry();
  const p=new Float32Array(src.p), rgb=new Float32Array(p.length), index=[];
  for(let i=0;i<src.c.length;i+=4){
    const bark=src.uv[i*2]>.5 && src.uv[i*2+1]<.5;
    if(bush && bark)continue;
    index.push(i,i+1,i+2,i,i+2,i+3);
    for(let j=i;j<i+4;j++) {
      if(bush)p[j*3+1]=(p[j*3+1]-.39)*1.45;
      const v=src.c[j]*(bark?1.11:bush?.9:1.18);
      rgb.set([v,v,v],j*3);
    }
  }
  geometry.setAttribute('position',new T.BufferAttribute(p,3));
  geometry.setAttribute('color',new T.BufferAttribute(rgb,3));
  geometry.setAttribute('uv',new T.Float32BufferAttribute(src.uv,2));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  if(!map) {
    map=new T.TextureLoader().load('/tonpe/botany.webp');
    map.colorSpace=T.SRGBColorSpace;
    map.name='Tonpe foliage and bark';
  }
  clients++;
  const material=new T.MeshStandardMaterial({map,vertexColors:true,roughness:.92,alphaTest:.32,side:T.DoubleSide});
  material.name='Foliage_'+kind;
  material.shadowSide=T.DoubleSide;
  const depth=new T.MeshDepthMaterial({depthPacking:T.RGBADepthPacking,side:T.DoubleSide,map,alphaTest:.39});
  wind(material);wind(depth);
  // Bend each local trunk differently. Warp every vertex at the same height
  // together so that split limbs stay attached, including in the depth pass.
  function lean(m:T.Material){
    const base=m.onBeforeCompile;
    m.customProgramCacheKey=()=> 'TonpeTreeBend';
    m.onBeforeCompile=(shader,renderer)=>{
      base.call(m,shader,renderer);
      shader.vertexShader=shader.vertexShader.replace('#include <begin_vertex>',`
        #include <begin_vertex>
        #ifdef USE_INSTANCING
          vec2 f=fract(instanceMatrix[3].xz*vec2(.334,.473))-.5;
          transformed.xz+=f*min(.32,max(0.,position.y*.67))*(1.-.61*position.y);
          transformed.y+=smoothstep(.13,.52,position.y)*(.96-position.y)*dot(f,position.xz)*.32;
          transformed.xz/=max(1.,length(transformed.xz));
        #endif
      `);
    };
  }
  lean(material);lean(depth);
  const original=material.onBeforeCompile;
  material.customProgramCacheKey=()=> 'TonpeBotany';
  material.onBeforeCompile=(shader,renderer)=>{
    original.call(material,shader,renderer);
    // Blend normals on leaf faces towards sky for translucent bounced light
    // independent of which side of the card faces the observer.
    shader.fragmentShader=shader.fragmentShader.replace('#include <normal_fragment_begin>',`
      #include <normal_fragment_begin>
      if(vMapUv.x<.5 || vMapUv.y>.5){
        normal=normalize(normal*.58+mat3(viewMatrix)*vec3(0.,.68,0.));
      }
    `);
  };
  material.addEventListener('dispose',()=>{if(--clients===0){map?.dispose();map=null;}});
  return {geometry,material,depth,users:0};
}
