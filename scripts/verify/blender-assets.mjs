// SPDX-License-Identifier: AGPL-3.0-or-later
// Offline CPU-only audit. Run from the repo after building both cars and Cuttack.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';

const assets = process.env.INDOLIBRE_ASSETS_DIR;
assert(assets && /^d:[\\/]/i.test(assets), 'Set INDOLIBRE_ASSETS_DIR to a D: asset folder');
const publicDir = resolve(process.argv[2] ?? join(assets, 'build/public'));
const temp = join(assets, 'cache/tmp'), qa = join(assets, 'qa');
for (const path of [temp, qa]) mkdirSync(path, {recursive:true});
const scratch = mkdtempSync(join(temp, 'blender-audit-'));
const env = {...process.env, TEMP:temp, TMP:temp, TMPDIR:temp,
  PYTHONDONTWRITEBYTECODE:'1', BLENDER_USER_RESOURCES:join(assets,'cache/blender'),
  PYTHONPYCACHEPREFIX:join(assets,'cache/blender/pycache'), XDG_CACHE_HOME:join(assets,'cache')};
for (const key of ['CONFIG','DATAFILES','SCRIPTS','EXTENSIONS']) {
  const path = join(env.BLENDER_USER_RESOURCES,key.toLowerCase());
  mkdirSync(path, {recursive:true});
  env['BLENDER_USER_'+key]=path;
}
const digest = data => createHash('sha256').update(data).digest('hex');
const manifest = readFileSync(join(publicDir,'world/cuttack/world_manifest.json'));
const map = JSON.parse(manifest);
assert(map.coverage.passed && !map.synthetic && !map.estimatedElevation && !map.estimatedScenery);
const job = {manifestSha256:digest(manifest), attribution:map.attribution, assets:[]};
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions([EXTMeshoptCompression])
  .registerDependencies({'meshopt.decoder':MeshoptDecoder});
const tile = (id,kind) => 'world/cuttack/'+map.tiles[id][kind];
const raw = a => Buffer.from(a.buffer,a.byteOffset,a.byteLength);
// Accessors can be reordered or interleaved when a GLB is written. Compare
// exact typed bytes by primitive and semantic, independent of buffer layout.
function fingerprint(doc) {
  const root=doc.getRoot();
  const attr = a => [a.getComponentType(),a.getType(),a.getNormalized(),digest(raw(a.getArray()))];
  return {
    nodes:root.listNodes().map(n=>[n.getName(),n.getMatrix(),n.getMesh()?.getName(),n.getParentNode()?.getName()]),
    meshes:root.listMeshes().map(m=>[m.getName(),m.listPrimitives().map(p=>[
      p.getMaterial()?.getName(),p.getMode(),attr(p.getIndices()),
      p.listSemantics().sort().map(k=>[k,attr(p.getAttribute(k))])])]),
    images:root.listTextures().map(t=>digest(t.getImage())),
    materials:root.listMaterials().map(m=>[m.getName(),m.getBaseColorFactor(),m.getMetallicFactor(),
      m.getRoughnessFactor(),m.getEmissiveFactor(),m.getAlphaMode(),m.getDoubleSided()]),
  };
}
for (const [id,file] of [
  ['stadium-near',tile('tile_-4_-5','lod0')], ['stadium-far',tile('tile_-4_-5','lod1')],
  ['stadium-contact',tile('tile_-4_-5','collider')], ['buxi-near',tile('tile_-2_-3','lod0')],
  ...['liana','lc-gt3'].map(id=>[id,'cars/'+id+'/model/'+id+'.glb']),
]) {
  const source=readFileSync(join(publicDir,file));
  const doc=await io.readBinary(source), root=doc.getRoot();
  const before=fingerprint(doc);
  for(const ext of root.listExtensionsUsed()) {
    assert.equal(ext.extensionName,'EXT_meshopt_compression');
    ext.dispose();
  }
  const bytes=await io.writeBinary(doc);
  assert.deepEqual(fingerprint(await io.readBinary(bytes)),before,file+' changed on decode');
  writeFileSync(join(scratch,id+'.glb'),bytes);
  job.assets.push({id,file,sha256:digest(source),decodedSha256:digest(bytes),losslessAttributes:true,
    meshes:before.meshes.length,images:before.images.length,materials:before.materials.length,
    triangles:root.listMeshes().flatMap(m=>m.listPrimitives()).reduce((n,p)=>n+p.getIndices().getCount()/3,0)});
}
writeFileSync(join(scratch,'job.json'),JSON.stringify(job));
if (!process.argv.includes('--decode-only')) {
  const exe=process.env.BLENDER_EXE || 'C:/Program Files/Blender Foundation/Blender 5.3/blender.exe';
  const worker=fileURLToPath(new URL('./blender_assets.py',import.meta.url));
  const proc=spawnSync(exe,['--background','--factory-startup','--disable-autoexec','--offline-mode',
    '--threads','1','--python-exit-code','1','--python',worker,'--',scratch],{env,stdio:'inherit',cwd:scratch});
  if(proc.error) throw proc.error;
  assert.equal(proc.status,0,'Blender audit failed');
  const report = JSON.parse(readFileSync(join(scratch,'results.json')));
  assert.equal(report.manifestSha256,job.manifestSha256);
  assert.equal(report.assets.length,job.assets.length);
  writeFileSync(join(qa,'blender-assets.json'),JSON.stringify(report,null,2)+'\n');
  assert(report.passed,'See Blender audit findings');
}
