// SPDX-License-Identifier: AGPL-3.0-or-later
import * as T from 'three';
import { hdMap, hdSurface } from './hd-material';
import { detailSurface } from './surface-detail';
import type { StreetPanels, TileBatch } from './tile-packets';

export function addStreetPanels(root: T.Group, { matrices, colors }: StreetPanels) {
  const geo = new T.BufferGeometry();
  // A, B, C, D. Only C picks up the taper encoded in the third column.
  geo.setAttribute('position', new T.Float32BufferAttribute([0,0,0, 1,0,0, 1,1,1, 0,1,0], 3));
  geo.setIndex([0,1,2, 0,2,3]);
  const mat = new T.MeshStandardMaterial({ flatShading: true, side: T.DoubleSide, roughness: .74 });
  const panels = new T.InstancedMesh(geo, mat, matrices.length / 16);
  panels.name = 'Street_Panels';
  panels.instanceMatrix.array.set(matrices);
  panels.instanceColor = new T.InstancedBufferAttribute(colors, 3, true);
  panels.castShadow = panels.receiveShadow = true;
  root.add(panels);
}

// One program per family and a byte per vertex select the original PBR
// finishes. Keep all channels in phase with seeded windows and night masks.
function facade(mat: T.MeshStandardMaterial, far: boolean) {
  hdSurface(mat, 'plaster', far, true, true);
  const apply = mat.onBeforeCompile;
  const maps = {
    balconyColor: hdMap('balcony-albedo', mat), balconyNRE: hdMap('balcony-nre', mat),
    brickColor: hdMap('brick-albedo', mat), brickNRE: hdMap('brick-nre', mat),
  };
  mat.userData.detailMaps = Object.values(maps);
  mat.customProgramCacheKey = () => 'city-wall-' + far;
  mat.onBeforeCompile = (shader, renderer) => {
    apply.call(mat, shader, renderer);
    for (const [name, value] of Object.entries(maps)) shader.uniforms[name] = { value };
    shader.vertexShader = 'attribute float ilPattern; varying float ilStyle;\n' +
      shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n ilStyle = ilPattern;');
    shader.fragmentShader = 'uniform sampler2D balconyColor, balconyNRE, brickColor, brickNRE; varying float ilStyle;\n' +
      shader.fragmentShader.replace('#include <map_fragment>', `
        diffuseColor *= ilStyle > 1.5 ? texture2D(brickColor,vMapUv) :
          ilStyle > .5 ? texture2D(balconyColor,vMapUv) : texture2D(map,vMapUv);
      `).replace('vec4 ilPacked = texture2D(roughnessMap,vRoughnessMapUv);', `
        vec4 ilPacked = ilStyle > 1.5 ? texture2D(brickNRE,vRoughnessMapUv) :
          ilStyle > .5 ? texture2D(balconyNRE,vRoughnessMapUv) : texture2D(roughnessMap,vRoughnessMapUv);
      `);
  };
}

function details(mat: T.MeshStandardMaterial) {
  mat.map = hdMap('concrete-albedo', mat);
  const gravel = hdMap('gravel-albedo', mat), sand = hdMap('sand-albedo', mat);
  mat.userData.detailMaps = [gravel, sand];
  mat.customProgramCacheKey = () => 'city-trim';
  mat.onBeforeCompile = shader => {
    shader.uniforms.ilGravel = { value: gravel };
    shader.uniforms.ilSand = { value: sand };
    shader.vertexShader = 'attribute float ilPattern; varying vec2 ilType;\n' +
      shader.vertexShader.replace('#include <project_vertex>', `
        #include <project_vertex>
        ilType = vec2(mod(ilPattern,4.),position.y/.078);
        // Forward bias is confined to the original trim and stripe faces.
        if (ilPattern >= 4.) gl_Position.z -= .000003*gl_Position.w;
      `);
    shader.fragmentShader = 'uniform sampler2D ilGravel, ilSand; varying vec2 ilType;\n' +
      shader.fragmentShader.replace('#include <map_fragment>', `
        if (ilType.x < .5) diffuseColor.rgb *= texture2D(map, vMapUv).rgb*1.57;
        else if (ilType.x < 1.5) {
          float ribs = 1.-smoothstep(.19,.5,fwidth(ilType.y));
          diffuseColor.rgb *= 1.-.39*ribs*smoothstep(.56,1.,cos(ilType.y*6.2831853));
        } else if (ilType.x < 2.5) diffuseColor.rgb *= texture2D(ilGravel,vMapUv*.5).rgb*3.2;
        else diffuseColor.rgb *= texture2D(ilSand,vMapUv*.25).rgb*1.7;
      `);
  };
}

export function addBatch(root: T.Group, batch: TileBatch, far: boolean) {
  const { name, pos, indices, uv, colors, seed, pattern, extras, spans } = batch;
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.BufferAttribute(pos, 3));
  geo.setIndex(new T.BufferAttribute(indices, 1));
  if (colors) geo.setAttribute('color', new T.BufferAttribute(colors, 3, true));
  if (uv) geo.setAttribute('uv', new T.BufferAttribute(uv, 2));
  if (seed) geo.setAttribute('ilFacadeSeed', new T.BufferAttribute(seed, 1));
  if (pattern) geo.setAttribute('ilPattern', new T.BufferAttribute(pattern, 1));
  const mat = new T.MeshStandardMaterial({
    flatShading: true, side: T.DoubleSide, vertexColors: !!colors, roughness: .87,
  });
  mat.name = name;
  const mesh = new T.Mesh(geo, mat);
  mesh.name = name;
  mesh.userData = { ...extras, sourceRanges: spans };
  mesh.castShadow = !far && (name === 'Blocks' || name === 'Facade_Batch');
  mesh.receiveShadow = !far;
  root.add(mesh);
  if (name === 'Facade_Batch') facade(mat, far);
  else if (name === 'Blocks' && !far) details(mat);
  else if (name === 'Mapped_POI') mat.roughness = .73;
  else if (name === 'Landmark_Flood' || name === 'Prop_0_Light') {
    mat.emissive.setRGB(1, .78, .46);
    mat.userData.nightEmissive = { day: 0, night: 5 };
  } else if (name === 'Track_Surface_Road_100' || name === 'Water' || name === 'Terrain') {
    detailSurface(mesh, mat, false);
    if (name === 'Terrain') mat.color.setRGB(1/.22, 1/.29, 1/.061);
  }
  if (!far && mat.userData.nightEmissive) mesh.layers.enable(13);
}
