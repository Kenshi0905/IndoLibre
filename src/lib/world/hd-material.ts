// SPDX-License-Identifier: AGPL-3.0-or-later
import * as T from 'three';
import { rollingShutter, varyFacades } from '../render/city-finish';
import { asset } from './bundled';
import type { WorldPlan } from './quality';

const folder = (process.env.NEXT_PUBLIC_BASE_PATH || '').replace(/\/$/, '') + '/surface/cuttack/';
type Entry = { texture: T.Texture; users: number; bitmap?: ImageBitmap; placeholder: T.Texture['image'] };
const maps = new Map<string, Entry>();
const managed = new WeakSet<T.Texture>();
export const isHDMap = (tx: T.Texture) => managed.has(tx);
export const webSurfacesAvailable = () => typeof window !== 'undefined' && !!window.createImageBitmap;

// Uniforms are shared across the streaming window. Quality changes don't
// traverse the scene, alter physics, evict textures or recompile programs.
const clock = { value: 0 }, detail = { value: 1 };
export function updateCityMaterials(seconds: number, plan: Pick<WorldPlan, 'quality'|'shortScenery'|'lodBias'>) {
  clock.value = seconds;
  detail.value = plan.quality === 'low' || plan.lodBias ? 0 : plan.shortScenery ? .45 :
    plan.quality === 'medium' ? .8 : 1;
}

async function decode(name: string, entry: Entry) {
  const path = folder + name + '.webp';
  try {
    const res = await asset(path);
    if (!res.ok) throw Error(path + ' returned ' + res.status);
    const bitmap = await createImageBitmap(await res.blob(), {
      premultiplyAlpha: 'none', colorSpaceConversion: 'none', imageOrientation: 'none',
    });
    // A driver may have left the region while the bitmap was decoding.
    if (!entry.users || maps.get(name) !== entry) return bitmap.close();
    entry.bitmap = bitmap;
    const tx = entry.texture;
    const image = tx.image;
    if (image instanceof ImageData && tx.version > 0) tx.dispose();
    tx.image = bitmap;
    tx.needsUpdate = true;
  } catch (e) {
    if (entry.users) console.warn('Could not decode Cuttack surface', name, e);
  }
}

/** The same decoded bitmap and texture object serve every tile and LOD.
 * The opaque neutral pixel also lets the first frame draw while streaming. */
export function hdMap(name: string, owner: T.Material) {
  let entry = maps.get(name);
  if (!entry) {
    const linear = name.endsWith('-nre');
    const color = linear ? [128,128,211,128] : name === 'asphalt-albedo' ? [91,94,97,255] :
      name === 'grass-albedo' ? [114,135,63,255] : [222,212,192,255];
    const bytes = new Uint8ClampedArray(color);
    const tx = webSurfacesAvailable() ? new T.Texture(new ImageData(bytes,1,1))
      : new T.DataTexture(new Uint8Array(bytes.buffer),1,1);
    tx.name = 'Cuttack/' + name;
    tx.flipY = false;
    tx.colorSpace = linear ? T.NoColorSpace : T.SRGBColorSpace;
    tx.wrapS = tx.wrapT = T.RepeatWrapping;
    if (name.startsWith('asphalt-')) tx.repeat.set(1,1/6.25);
    tx.anisotropy = name.startsWith('asphalt-') ? 4 : 2;
    tx.generateMipmaps = true;
    tx.magFilter = T.LinearFilter;
    tx.minFilter = T.LinearMipmapLinearFilter;
    tx.needsUpdate = true;
    entry = { texture: tx, users: 0, placeholder: tx.image };
    maps.set(name, entry);
    managed.add(tx);
    if (webSurfacesAvailable()) void decode(name,entry);
  }
  entry.users++;
  function release() {
    owner.removeEventListener('dispose', release);
    if (entry && --entry.users === 0) {
      maps.delete(name);
      // dispose() releases GPU storage, but Three's cloned texture views,
      // shadow materials and shader uniforms may still share the Source.
      // Detach it from the bitmap before close() zeroes its dimensions.
      // A late bind during a tile/garage handoff must see valid pixels.
      if (entry.bitmap) {
        entry.texture.image = entry.placeholder;
        entry.texture.needsUpdate = true;
      }
      entry.texture.dispose();
      entry.bitmap?.close();
      entry.bitmap = undefined;
    }
  }
  owner.addEventListener('dispose', release);
  return entry.texture;
}

type Surface = 'asphalt'|'concrete'|'grass'|'gravel'|'sand'|'water'|'plaster'|'balcony'|'brick';
const normalAmount: Record<Surface,number> = {
  asphalt:.56, concrete:.74, grass:.66, gravel:1.06, sand:.6,
  plaster:.83, balcony:.83, brick:.8, water:.89,
};

/** Keep Three's BRDF, env-map, directional shadows and fog. One packed
 * texture sample supplies normal, roughness and the night emissive mask. */
export function hdSurface(material: T.MeshStandardMaterial, kind: Surface | 'shutter', far: boolean,
  windows = false, varied = false) {
  material.userData.cuttackSurface = kind;
  if (kind === 'shutter') return rollingShutter(material, detail);
  const water = kind === 'water', ground = kind === 'grass';
  if (!water) material.map = hdMap(kind+'-albedo',material);
  material.roughness = water ? .24 : .87;
  material.needsUpdate = true;
  if (far && !windows && !water) return;
  const packed = hdMap(kind+'-nre',material);
  material.roughnessMap = packed;
  if (!far || water) {
    material.normalMap = packed;
    material.normalScale.setScalar(normalAmount[kind]);
  }
  if (windows) {
    material.emissiveMap = packed;
    material.emissive.setRGB(1,.69,.38);
    material.userData.nightEmissive ??= { day:0, night:1.8 };
  }
  const soil = ground ? hdMap('sand-albedo', material) : null;
  const variant = water ? 'river' : ground ? 'ground' : windows ? 'facade' : 'solid';
  material.customProgramCacheKey = () => 'cuttack-pbr-' + variant + (varied ? '-varied' : '');
  material.onBeforeCompile = (shader) => {
    if (windows && varied) varyFacades(shader, far);
    shader.uniforms.ilTime = clock;
    shader.uniforms.ilDetail = detail;
    if (soil) shader.uniforms.ilSoil = { value: soil };
    const declarations = 'uniform float ilTime, ilDetail;\n' + (soil ? 'uniform sampler2D ilSoil;\n' : '');
    let fragment = shader.fragmentShader;
    // Fetch another octave only when the governor permits it. Both wave
    // vectors repeat an integral number of times per 500 m tile.
    const sample = water ? `
      vec2 riverUV = vRoughnessMapUv + ilTime*vec2(.029,.016);
      vec4 ilPacked = texture2D(roughnessMap,riverUV);
      if (ilDetail > .25) {
        vec2 chop = texture2D(roughnessMap,2.0*vRoughnessMapUv.yx+ilTime*vec2(-.022,.037)).gr;
        ilPacked.xy += (chop-vec2(.5))*.46*ilDetail;
      }
      // A lower frequency component survives in the middle distance,
      // where the wind chop has already dissolved into its mip chain.
      if (ilDetail > .75) {
        vec2 swell = texture2D(roughnessMap,.25*vRoughnessMapUv+ilTime*vec2(.009,.004)).rg;
        ilPacked.xy += (swell-vec2(.5))*.42*ilDetail;
      }
    ` : windows ? 'vec4 ilPacked = texture2D(roughnessMap,vRoughnessMapUv);' : `
      vec4 ilPacked = vec4(.5,.5,roughness,0.);
      if (ilDetail > .01) ilPacked = texture2D(roughnessMap,vRoughnessMapUv);
    `;
    fragment = fragment.replace('#include <roughnessmap_fragment>', sample + '\n float roughnessFactor = clamp(ilPacked.b,.12,1.);')
      .replace('#include <normal_fragment_maps>', `
        #ifdef USE_NORMALMAP_TANGENTSPACE
          vec2 ilXY = ilPacked.xy*2.0-1.0;
          vec3 ilNormal = vec3(ilXY * normalScale, sqrt(max(.05,1.0-dot(ilXY,ilXY))));
          normal = normalize(tbn*ilNormal);
        #endif
      `);
    if (windows) fragment = fragment
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance *= clamp((ilPacked.a-.505)*2.,0.,1.);')
      .replace('#include <metalnessmap_fragment>', `
        #include <metalnessmap_fragment>
        metalnessFactor += .21*(1.-smoothstep(.17,.33,roughnessFactor));
      `);
    if (soil) fragment = fragment.replace('#include <map_fragment>', `
      #include <map_fragment>
      if (ilDetail>.25) {
        vec3 sand = texture2D(ilSoil, vMapUv*vec2(2.,3.)).rgb;
        vec3 dry = texture2D(map,vMapUv*.25).rgb;
        float patchMask = smoothstep(.75,1.27,dry.r/max(dry.g,.002));
        diffuseColor.rgb = mix(diffuseColor.rgb,sand*.7,patchMask*.33*ilDetail);
      }
    `);
    if (water) fragment = fragment.replace('#include <opaque_fragment>', `
      // Increase sky response at grazing angles, retaining the PMREM
      // specular lobe from MeshStandardMaterial and matching the horizon.
      float ilFresnel = pow(1.0-clamp(dot(normal,normalize(vViewPosition)),0.,1.),5.);
      #ifdef USE_FOG
        outgoingLight = mix(outgoingLight, totalSpecular*1.2 + fogColor*.27, ilFresnel*.84);
      #else
        outgoingLight += totalSpecular*ilFresnel*.2;
      #endif
      #include <opaque_fragment>
    `);
    shader.fragmentShader = declarations + fragment;
  };
}

/** The same displacement runs in the shadow pass. The compiler validates
 * the entire crown disk, so sway is clamped before instance scaling. */
export function wind(material: T.Material) {
  material.customProgramCacheKey = () => 'cuttack-leaf-wind';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.ilTime = clock;
    shader.uniforms.ilDetail = detail;
    shader.vertexShader = 'uniform float ilTime, ilDetail;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
      #include <begin_vertex>
      #ifdef USE_INSTANCING
        if (ilDetail>.1) {
          float phase = dot(instanceMatrix[3].xz,vec2(.093,.031));
          float ripple = sin(ilTime*1.94 + phase + position.y*2.6) + .33*sin(ilTime*4.2 + position.z*4.8 + phase);
          transformed.xz += vec2(.024,.013) * ripple * smoothstep(.24,1.,position.y) * ilDetail;
          transformed.xz /= max(1.,length(transformed.xz));
        }
      #endif
    `);
  };
}
