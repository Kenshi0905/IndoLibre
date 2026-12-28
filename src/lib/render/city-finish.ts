// SPDX-License-Identifier: AGPL-3.0-or-later
import type { IUniform, MeshStandardMaterial, WebGLProgramParametersWithUniforms } from 'three';
import { facadeRelief } from './facade-relief';

/** A phase shift is an integer number of bays/storeys in the 4x4 atlas.
 * Move every sampled channel together. Shared distant corners can belong to
 * two buildings, so the distant projection gets tint only, never shifted UVs. */
export function varyFacades(shader: WebGLProgramParametersWithUniforms, far: boolean) {
  shader.vertexShader = `
    attribute float ilFacadeSeed;
    varying vec4 ilPaint;
    ${far ? '' : 'varying vec3 ilAddress;'}
  ` + shader.vertexShader.replace('#include <uv_vertex>', `
    #include <uv_vertex>
    float ilSeed = ilFacadeSeed;
    // Lime white, lemon, saffron, pistachio, sky blue and faded rose.
    // These are linear multipliers on the compiler's original wall colour.
    float pigment = fract(ilSeed*.1347);
    vec3 dye = vec3(1.05,1.06,1.12);
    if (pigment > .23) dye = vec3(1.15,1.01,.55);
    if (pigment > .36) dye = vec3(1.14,.63,.35);
    if (pigment > .49) dye = vec3(.68,1.09,.72);
    if (pigment > .66) dye = vec3(.51,.94,1.36);
    if (pigment > .84) dye = vec3(1.12,.70,.71);
    ilPaint = vec4(dye * (.74 + .28*fract(ilSeed*.8317)), fract(ilSeed*.7283));
    ${far ? '' : `
      // Keep the roof datum and room numbers independent of atlas phase.
      ilAddress = vec3(vMapUv * 4., ilSeed);
      vec2 shift = .25 * mod(vec2(ilSeed, floor(ilSeed*.25)), 4.);
      vMapUv += shift;
      vRoughnessMapUv += shift;
      vNormalMapUv += shift;
    `}
  `);
  shader.fragmentShader = 'varying vec4 ilPaint;\n' + (far ? '' : facadeRelief) + shader.fragmentShader
    .replace('#include <metalnessmap_fragment>', `
      #include <metalnessmap_fragment>
      // Leave the reflective glass unpainted.
      diffuseColor.rgb *= mix(vec3(1.), ilPaint.rgb, smoothstep(.27,.7,roughnessFactor));
      ${far ? '' : `
      ilFinishWall(diffuseColor.rgb, ilPacked, roughnessFactor, metalnessFactor, totalEmissiveRadiance);
      `}
    `)
    .replace('#include <emissivemap_fragment>', `
      #include <emissivemap_fragment>
      // Curtains and different bulbs vary between properties. Luminance
      // stays tied to the existing window mask and time-of-day control.
      totalEmissiveRadiance *= mix(vec3(.36,.26,.18),vec3(1.,1.13,1.35),ilPaint.a);
    `);
}

/** Project a rolled steel profile by height in metres so the slats stay
 * horizontal on any street bearing. Fade below two pixels per rib to
 * avoid moire in motion. The depth and shadow silhouettes stay planar. */
export function rollingShutter(material: MeshStandardMaterial, detail: IUniform<number>) {
  material.roughness = .44;
  material.metalness = .61;
  material.customProgramCacheKey = () => 'cuttack-rolled-steel';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.ilDetail = detail;
    shader.vertexShader = 'varying float ilHeight;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
      #include <begin_vertex>
      ilHeight = position.y;
    `);
    shader.fragmentShader = 'varying float ilHeight; uniform float ilDetail;\n' +
      shader.fragmentShader.replace('#include <normal_fragment_maps>', `
        #include <normal_fragment_maps>
        float slat = ilHeight / .078;
        float amount = ilDetail * (1. - smoothstep(.19, .5, fwidth(slat)));
        float phase = slat * 6.2831853;
        vec3 up = viewMatrix[1].xyz;
        normal = normalize(normal + up * (.38 * sin(phase) * amount));
        diffuseColor.rgb *= 1. - .39 * amount * smoothstep(.56,1.,cos(phase));
        roughnessFactor += .09 * amount * cos(phase);
      `);
  };
  material.needsUpdate = true;
}
