// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import test from 'node:test';
import sharp from 'sharp';
import * as T from 'three';
import { hdMap, hdSurface, updateCityMaterials } from '../src/lib/world/hd-material';
import { dispose, surfaces } from '../src/lib/world/scene-assets';

const path = (name: string) => 'public/surface/cuttack/' + name + '.webp';

test('city WebP textures retain two wheel tracks, normal and roughness channels and lit glazing', async () => {
  let bytes = 0;
  for (const name of ['asphalt','grass','sand','gravel','concrete','water','plaster','brick','balcony']) {
    const facade = ['plaster','brick','balcony'].includes(name);
    const nr = path(name+'-nre');
    bytes += statSync(nr).size;
    const { data,info } = await sharp(nr).raw().toBuffer({resolveWithObject:true});
    assert.equal(info.channels,facade ? 4 : 3);
    assert.ok(info.width >= (facade ? 1024 : 512));
    const min = [255,255,255,255], max = [0,0,0,0];
    for (let i=0; i<data.length; i+=info.channels) {
      for (let c=0;c<info.channels;c++) {
        min[c] = Math.min(min[c],data[i+c]);
        max[c] = Math.max(max[c],data[i+c]);
      }
    }
    for (let c=0;c<3;c++) {
      assert.ok(max[c] - min[c] >= 12, name+' has a flat channel '+c);
    }
    if (facade) {
      assert.equal(min[3],128);
      assert.ok(max[3]>220);
      assert.ok(min[2]<65 && max[2]>185);
    }
    if (name==='water') continue;
    const file = path(name+'-albedo');
    bytes += statSync(file).size;
    const albedo = await sharp(file).raw().toBuffer({resolveWithObject:true});
    assert.equal(albedo.info.width,info.width);
    assert.equal(albedo.info.height,info.height);
    if (name==='asphalt') {
      function mean(line: number) {
        let sum=0;
        for(let j=0;j<info.height;++j) sum+=albedo.data[3*(j*info.width+Math.floor(info.width*line))+1];
        return sum/info.height;
      }
      assert.ok(mean(.267)+12 < mean(.50));
      assert.ok(mean(.733)+12 < mean(.50));
    }
  }
  const leaf = path('leaves');
  bytes += statSync(leaf).size;
  const {data,info} = await sharp(leaf).raw().toBuffer({resolveWithObject:true});
  assert.equal(info.channels,4);
  let holes=0,solid=0;
  for(let i=3;i<data.length;i+=4) {
    if(data[i]<20) holes++;
    if(data[i]>225) solid++;
  }
  assert.ok(solid>40000 && holes>40000);
  assert.equal(data[(Math.floor(.982*info.height)*info.width+Math.floor(.018*info.width))*4+3],255);
  assert.ok(bytes<2300000,'City surface data exceeds the WebP budget');
});

function compile(material: T.Material) {
  const shader = {
    fragmentShader:T.ShaderLib.standard.fragmentShader, vertexShader:T.ShaderLib.standard.vertexShader,
    uniforms:{} as Record<string,T.IUniform>,
  };
  material.onBeforeCompile(shader as Parameters<T.Material['onBeforeCompile']>[0],{} as T.WebGLRenderer);
  return shader;
}

test('instanced leaf cards and shadows use identical wind, alpha mask and low-power switch', () => {
  const world = new T.Group();
  world.userData.vegetation = [[3,0,7,10,2.5,'palm',9]];
  surfaces(world);
  const tree = world.children[0] as T.InstancedMesh<T.BufferGeometry,T.MeshStandardMaterial>;
  assert.ok(tree.geometry.hasAttribute('uv'));
  const depth = tree.customDepthMaterial as T.MeshDepthMaterial;
  assert.equal(depth.map,tree.material.map);
  assert.equal(depth.alphaTest,tree.material.alphaTest);
  assert.ok(depth.alphaTest>.25);
  const visual = compile(tree.material), shadow = compile(depth);
  assert.equal(visual.vertexShader,shadow.vertexShader);
  assert.match(visual.vertexShader,/transformed\.xz \/= max/);
  assert.equal(visual.uniforms.ilTime,shadow.uniforms.ilTime);
  updateCityMaterials(17,{quality:'low',lodBias:0,shortScenery:false});
  assert.equal(visual.uniforms.ilDetail.value,0);
  updateCityMaterials(20,{quality:'high',lodBias:0,shortScenery:false});
  assert.equal(shadow.uniforms.ilDetail.value,1);
  assert.equal(visual.uniforms.ilTime.value,20);
  let freed = 0;
  depth.addEventListener('dispose',()=>{freed++;});
  dispose(world);
  assert.equal(freed,1);
});

test('water, ground and emissive glazing retain Three lighting, use packed maps and release shared resources', () => {
  const near = new T.MeshStandardMaterial(), far = new T.MeshStandardMaterial();
  const river = new T.MeshStandardMaterial(), ground = new T.MeshStandardMaterial();
  hdSurface(near,'brick',false,true);
  hdSurface(far,'brick',true,true);
  hdSurface(river,'water',false);
  hdSurface(ground,'grass',false);
  const nr = near.normalMap!;
  assert.equal(near.map?.colorSpace,T.SRGBColorSpace);
  assert.equal(nr.colorSpace,T.NoColorSpace);
  assert.equal(nr,near.emissiveMap);
  assert.equal(far.normalMap,null);
  assert.equal(far.roughnessMap,nr);
  let releases=0;
  nr.addEventListener('dispose',()=>{releases++;});
  const waterShader=compile(river), landShader=compile(ground), wallShader=compile(near);
  assert.match(waterShader.fragmentShader,/riverUV = .+ilTime/);
  assert.match(waterShader.fragmentShader,/ilFresnel/);
  assert.match(waterShader.fragmentShader,/#include <lights_fragment_maps>/);
  assert.match(landShader.fragmentShader,/patchMask/);
  assert.match(wallShader.fragmentShader,/totalEmissiveRadiance \*= clamp/);
  assert.notEqual(near.customProgramCacheKey(),river.customProgramCacheKey());
  assert.ok(near.userData.nightEmissive.night>1.12);
  updateCityMaterials(130,{quality:'high',lodBias:1,shortScenery:true});
  assert.equal(waterShader.uniforms.ilTime.value,130);
  assert.equal(landShader.uniforms.ilDetail.value,0);
  near.dispose();
  assert.equal(releases,0);
  far.dispose();
  assert.equal(releases,1);
  river.dispose();
  ground.dispose();
});

test('evicting decoded WebP retains valid source pixels for old shader and shadow texture references', async t => {
  let closed = 0;
  class Pixel { width = 1; height = 1; }
  const decode = async () => ({
    width: 64, height: 64,
    close() { this.width = this.height = 0; closed++; },
  });
  const host = { window: { createImageBitmap: decode }, createImageBitmap: decode, ImageData: Pixel };
  for (const [name, value] of Object.entries(host)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  t.mock.method(globalThis, 'fetch', async () => new Response('image'));
  const a = new T.MeshStandardMaterial(), b = new T.MeshStandardMaterial();
  const old = hdMap('leaves', a), shadow = old.clone();
  assert.equal(hdMap('leaves', b), old);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal((shadow.image as ImageBitmap).width, 64);
  a.dispose();
  assert.equal((shadow.image as ImageBitmap).width, 64);
  assert.equal(closed, 0);
  b.dispose();
  assert.equal(closed, 1);
  assert.equal((shadow.image as ImageBitmap).width, 1);
  assert.equal((old.image as ImageBitmap).height, 1);
  const next = new T.MeshStandardMaterial(), fresh = hdMap('leaves', next);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.notEqual(fresh, old);
  assert.equal((fresh.image as ImageBitmap).width, 64);
  assert.equal((shadow.image as ImageBitmap).width, 1);
  next.dispose();
  assert.equal(closed, 2);
  shadow.dispose();
});

test('shared LOD1 positions use one window UV buffer and in-flight bitmap eviction leaves no live images', async t => {
  const images: { close: () => void }[] = [];
  let closed = 0;
  const decode = async () => {
    const image = { close: () => { ++closed; } };
    images.push(image);
    return image;
  };
  // Exercise the browser asset path without requiring a GPU or network.
  const host = { window: { createImageBitmap: decode }, createImageBitmap: decode, ImageData: class {} };
  for (const [name, value] of Object.entries(host)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  const requests = t.mock.method(globalThis, 'fetch', async () => new Response('image'));
  const positions = new T.Float32BufferAttribute([0,0,0, 12,0,0, 12,9,0], 3);
  const walls = [0,4].map(style => {
    const geo = new T.BufferGeometry().setAttribute('position', positions);
    const wall = new T.Mesh(geo, new T.MeshStandardMaterial());
    wall.name = 'Facade_' + style;
    surfaces(wall, 'night', true);
    return wall;
  });
  const [a,b] = walls;
  assert.equal(a.material.map?.name, 'Cuttack/plaster-albedo');
  assert.equal(a.material.map, b.material.map);
  assert.equal(a.material.normalMap, null);
  assert.ok(a.material.emissiveIntensity > 1);
  assert.equal(a.layers.isEnabled(13), false);
  assert.ok(a.geometry.hasAttribute('uv'));
  assert.equal(a.geometry.getAttribute('uv'), b.geometry.getAttribute('uv'));
  assert.equal(requests.mock.callCount(), 2);
  for (const [name, expected] of [
    ['Road_100', 'asphalt'], ['Road_96', 'concrete'], ['Road_85', 'concrete'],
    ['Gravel_67', 'sand'], ['Gravel_57', 'sand'], ['Gravel_81', 'gravel'],
  ]) {
    const geo = new T.BufferGeometry().setAttribute('position', positions);
    geo.setAttribute('uv', new T.Float32BufferAttribute([0,0,1,0,1,2], 2));
    const road = new T.Mesh(geo, new T.MeshStandardMaterial());
    road.name = 'Track_Surface_' + name;
    surfaces(road);
    assert.equal(road.material.userData.cuttackSurface, expected);
    dispose(road);
  }
  dispose(a);
  dispose(b);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(images.length, requests.mock.callCount());
  assert.equal(closed, images.length);
});
