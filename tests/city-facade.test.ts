// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import { facadeRelief } from '../src/lib/render/facade-relief';
import { hdSurface, updateCityMaterials } from '../src/lib/world/hd-material';
import { addBatch } from '../src/lib/world/tile-materials';

function compile(material: T.MeshStandardMaterial) {
  const shader = { ...T.ShaderLib.standard, uniforms: {} } as T.WebGLProgramParametersWithUniforms;
  material.onBeforeCompile(shader, {} as T.WebGLRenderer);
  return shader;
}

test('merged plaster, balcony and brick use one wall draw and the original packed night channels', () => {
  const root = new T.Group();
  const pos = Float32Array.from([0,1,2].flatMap(x => [x,0,1, x+1,0,1, x,3,1]));
  const uv = Float32Array.from([0,1,2].flatMap(() => [0,.25, .25,.25, 0,0]));
  addBatch(root, {
    name: 'Facade_Batch', pos, uv, indices: Uint16Array.from([0,1,2,3,4,5,6,7,8]),
    seed: Uint8Array.from([94,94,94, 25,25,25, 106,106,106]),
    pattern: Uint8Array.from([0,0,0, 1,1,1, 2,2,2]), extras: {}, spans: [],
  }, false);
  assert.equal(root.children.length, 1);
  const { material, geometry } = root.children[0] as T.Mesh<T.BufferGeometry,T.MeshStandardMaterial>;
  const { vertexShader: vertex, fragmentShader: fragment, uniforms } = compile(material);
  assert.equal(geometry.getAttribute('uv').array, uv);
  assert.equal(geometry.getAttribute('position').array, pos);
  assert.equal(material.emissiveMap, material.normalMap);
  assert.equal(material.roughnessMap, material.normalMap);
  assert.ok(vertex.indexOf('ilAddress = vec3(vMapUv') >= 0);
  assert.ok(vertex.indexOf('ilAddress = vec3(vMapUv') < vertex.indexOf('vMapUv += shift'));
  const steps = ['vec4 ilPacked = ilStyle', 'float roughnessFactor =', 'ilFinishWall(diffuseColor.rgb',
    'vec2 ilXY = ilPacked.xy', 'totalEmissiveRadiance *= clamp((ilPacked.a', '#include <lights_fragment_begin>'];
  let previous = -1;
  for (const step of steps) {
    const here = fragment.indexOf(step);
    assert.ok(here > previous, 'Missing or misordered shader stage ' + step);
    previous = here;
  }
  assert.doesNotMatch(facadeRelief, /texture\w*\s*\(|sampler2D|discard|gl_FragDepth/);
  assert.match(facadeRelief, /emission \*= 1\.-cover/);
  const key = material.customProgramCacheKey();
  updateCityMaterials(0, { quality: 'low', lodBias: 0, shortScenery: false });
  assert.equal(uniforms.ilDetail.value, 0);
  updateCityMaterials(1, { quality: 'high', lodBias: 0, shortScenery: false });
  assert.equal(uniforms.ilDetail.value, 1);
  assert.equal(material.customProgramCacheKey(), key);
  geometry.dispose();
  material.dispose();
});

test('standalone walls keep near relief independent of batch attributes and far tint free of detail work', () => {
  for (const far of [false, true]) {
    const wall = new T.MeshStandardMaterial();
    hdSurface(wall, 'plaster', far, true, true);
    const { vertexShader, fragmentShader } = compile(wall);
    assert.doesNotMatch(fragmentShader, /ilStyle/);
    assert.match(fragmentShader, /ilPaint\.rgb/);
    assert.match(fragmentShader, /ilPacked\.a/);
    assert.equal(vertexShader.includes('ilAddress'), !far);
    assert.equal(fragmentShader.includes(facadeRelief), !far);
    if (far) {
      assert.doesNotMatch(vertexShader, /shift/);
      assert.doesNotMatch(fragmentShader, /ilFinishWall|ilBars|ilRunoff/);
    }
    wall.dispose();
  }
});
