// Build the same garage, free roam and time trial without Next's native /play route.
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import './regions.mjs';
const out = 'dist',
  dir = out + '/_next/static';
mkdirSync(dir, { recursive: true });
const define = {
  'process.env.NODE_ENV': '"production"',
  'process.env.NEXT_PUBLIC_BASE_PATH': '""',
  'process.env.NEXT_PUBLIC_PORTABLE': '"1"',
  'process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY': '""',
};
const opts = {
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  format: 'esm',
  define,
  minify: true,
  legalComments: 'eof',
};
await build({ ...opts, entryPoints: ['src/lib/world/drive-worker.ts'], outfile: dir + '/drive.js' });
await build({
  ...opts,
  entryPoints: ['scripts/site/preview.tsx'],
  outfile: dir + '/sim.js',
  external: ['3d-tiles-renderer/*'],
});
const html =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#081314"><title>IndoLibre · Cuttack</title><link rel="stylesheet" href="/_next/static/sim.css"></head><body><div id="root"></div><script type="module" src="/_next/static/sim.js"></script></body></html>';
writeFileSync(out + '/index.html', html);
for (const file of ['world', 'cars', 'tracks', 'sw.js', 'source.zip']) {
  if (existsSync('public/' + file)) cpSync('public/' + file, out + '/' + file, { recursive: true });
}
const files = ['/', '/_next/static/drive.js', '/_next/static/sim.js', '/_next/static/sim.css'];
const hash = createHash('sha256');
for (const f of files) hash.update(readFileSync(out + (f === '/' ? '/index.html' : f)));
writeFileSync(out + '/offline-manifest.json', JSON.stringify({ build: hash.digest('hex').slice(0, 16), files }));
console.log('Built dist. Serve with python -m http.server 4173 --bind 127.0.0.1 --directory dist');
