// SPDX-License-Identifier: AGPL-3.0-or-later
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';

const privateMap = process.argv.includes('--local-map');
const get = (p) => readFileSync(join('dist', p));
// The production export deliberately omits fixture worlds and tracks.
const catalogue = (kind) => JSON.parse(readFileSync(join('public', kind, 'index.json'), 'utf8'));
const assets = {};
function put(p, b) {
  assets[p] = gzipSync(b, { level: 7 }).toString('base64');
}
function tree(p) {
  for (const e of readdirSync('public' + p, { withFileTypes: true })) {
    const path = p + '/' + e.name;
    if (e.isDirectory()) tree(path);
    else if (e.isFile()) put(path, readFileSync(join('public', path)));
  }
}
const worlds = catalogue('world').filter(
  (w) => (w.synthetic && w.id === 'test_district') || (privateMap && w.id === 'barabati'),
);
const tracks = catalogue('tracks').filter(
  (t) => t.id === 'cuttack_ring' || (privateMap && t.id === 'cuttack_city' && /estimated/i.test(t.name)),
);
if (!worlds.length || !tracks.length) throw Error('Build the fixture first.');
for (const w of worlds) tree('/world/' + w.id);
for (const t of tracks) tree('/tracks/' + t.id);
for (const id of ['liana', 'lc-gt3']) tree('/cars/' + id);
tree('/surface/cuttack');
put('/sky/blue-noise-128.bin', get('/sky/blue-noise-128.bin'));
put('/tracks/index.json', JSON.stringify(tracks));
put('/world/index.json', JSON.stringify(worlds));
put('/source.zip', get('/source.zip'));
assets['@worker'] = get('/_next/static/drive.js').toString('base64');
assets['@tiles'] = get('/_next/static/tile-worker.js').toString('base64');
const css = get('/_next/static/sim.css').toString();
const js = get('/_next/static/sim.js')
  .toString()
  .replace(/<\/script/gi, '<\\/script');
const html = get('/index.html')
  .toString()
  .replace(/<link rel="stylesheet"[^>]+>/, () => '<style>' + css + '</style>')
  .replace(
    /<script type="module"[^>]+><\/script>/,
    () =>
      '<script>window.indoLibreAssets=' +
      JSON.stringify(assets) +
      '</script><script type="module">' +
      js +
      '\n</script>',
  );
const dest = privateMap ? 'IndoLibre-Local.html' : 'IndoLibre.html';
writeFileSync(dest, html);
console.log(dest, html.length, 'characters,', Object.keys(assets).length, 'embedded resources');
