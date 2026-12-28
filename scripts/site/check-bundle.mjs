// SPDX-License-Identifier: AGPL-3.0-or-later
// Compare every embedded byte against the deployed counterpart, including the worker and source offer.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
const html = readFileSync(process.argv[2] || 'IndoLibre.html', 'utf8');
const left = '<script>window.indoLibreAssets=',
  middle = '</script><script type="module">';
const split = html.indexOf(middle);
assert(split > 0 && html.indexOf(left) > 0);
assert(!html.includes('<script src='));
const files = JSON.parse(html.slice(html.indexOf(left) + left.length, split));
const js = html.slice(split + middle.length, html.lastIndexOf('</script>'));
for (const code of [js, Buffer.from(files['@worker'], 'base64'), Buffer.from(files['@tiles'], 'base64')]) {
  const result = spawnSync(process.execPath, ['--input-type=module', '--check'], {
    input: code,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
}
function read(name) {
  assert(Object.hasOwn(files, name), 'Missing ' + name);
  return gunzipSync(Buffer.from(files[name], 'base64'));
}
function json(name) {
  return JSON.parse(read(name));
}
for (const [path, data] of Object.entries(files)) {
  if (path === '@worker') {
    assert(Buffer.from(data, 'base64').equals(readFileSync('dist/_next/static/drive.js')));
  } else if (path === '@tiles') {
    assert(Buffer.from(data, 'base64').equals(readFileSync('dist/_next/static/tile-worker.js')));
  } else if (!['/tracks/index.json', '/world/index.json'].includes(path)) {
    assert(read(path).equals(readFileSync('dist' + path)), path);
  }
}
for (const world of json('/world/index.json')) {
  const root = '/world/' + world.id + '/';
  const m = json(root + 'world_manifest.json');
  assert(json(root + 'road_graph.json').edges.length > 0);
  for (const tile of Object.values(m.tiles)) {
    for (const layer of ['lod0', 'lod1', 'collider'])
      assert.equal(read(root + tile[layer]).toString('ascii', 0, 4), 'glTF');
    if (tile.lod2) assert.equal(read(root + tile.lod2).toString('ascii', 0, 4), 'glTF');
    if (tile.metadata) assert(json(root + tile.metadata));
  }
}
for (const { id } of json('/tracks/index.json')) {
  assert(json('/tracks/' + id + '/track_data.json').samples.length > 1);
  assert(json('/tracks/' + id + '/rivals.json').gt3.lapMs > 0);
  assert.equal(read('/tracks/' + id + '/' + id + '.glb').toString('ascii', 0, 4), 'glTF');
}
for (const car of ['liana', 'lc-gt3']) {
  const root = '/cars/' + car + '/';
  assert.equal(read(root + 'model/' + car + '.glb').toString('ascii', 0, 4), 'glTF');
  for (const loop of json(root + 'audio/manifest.json').engine.ext)
    assert(read(root + 'audio/' + loop.file).length > 100);
}
assert.equal(read('/source.zip').toString('ascii', 0, 2), 'PK');
console.log('Verified', Object.keys(files).length, 'embedded resources and syntax of both modules.');
