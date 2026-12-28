// Build the same garage, free roam and time trial without Next's native /play route.
import { build } from 'esbuild';
import { mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { releaseAssets } from './release-assets.mjs';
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
await build({ ...opts, entryPoints: ['src/lib/world/tile-worker.ts'], outfile: dir + '/tile-worker.js' });
await build({
  ...opts,
  entryPoints: ['scripts/site/preview.tsx'],
  outfile: dir + '/sim.js',
  external: ['3d-tiles-renderer/*'],
});
const html =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#081314"><link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 32 32%22%3E%3Crect width=%2232%22 height=%2232%22 rx=%227%22 fill=%22%23081314%22/%3E%3Cpath d=%22M15 5h2l3 22h-8z%22 fill=%22%2351E4AD%22/%3E%3C/svg%3E"><title>IndoLibre · Cuttack</title><link rel="stylesheet" href="/_next/static/sim.css"></head><body><div id="root"></div><script type="module" src="/_next/static/sim.js"></script></body></html>';
writeFileSync(out + '/index.html', html);
releaseAssets(out);
const files = ['/', '/_next/static/drive.js', '/_next/static/tile-worker.js', '/_next/static/sim.js', '/_next/static/sim.css',
  '/world/index.json', '/tracks/index.json', '/sky/blue-noise-128.bin',
  ...readdirSync(out + '/surface/cuttack').filter(f => f.endsWith('.webp')).sort().map(f => '/surface/cuttack/' + f)];
const hash = createHash('sha256');
for (const f of files) hash.update(readFileSync(out + (f === '/' ? '/index.html' : f)));
writeFileSync(out + '/offline-manifest.json', JSON.stringify({ build: hash.digest('hex').slice(0, 16), files }));
console.log('Built dist. Serve with python -m http.server 4173 --bind 127.0.0.1 --directory dist');
