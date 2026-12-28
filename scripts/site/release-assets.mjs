// SPDX-License-Identifier: AGPL-3.0-or-later
// One asset policy for the static Next.js and portable builds.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import './regions.mjs';

const json = (p) => JSON.parse(readFileSync('public/' + p, 'utf8'));
const sha256 = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const here = resolve('.');

export function releaseAssets(directory) {
  const out = resolve(directory);
  if (![resolve('dist'), resolve('out'), resolve('.cache-next-city/out')].includes(out))
    throw Error('Expected a project build directory');
  if (!existsSync(join(out, 'index.html')) || lstatSync(out).isSymbolicLink())
    throw Error('Build the application shell before the assets');
  let worlds = json('world/index.json');
  let tracks = json('tracks/index.json');
  const real = worlds.some(w => w.id === 'cuttack');
  if (real) {
    worlds = worlds.filter(w => ['cuttack', 'barabati_real'].includes(w.id));
    const city = json('world/cuttack/world_manifest.json');
    if (!city.buildingMerge && process.env.INDOLIBRE_VISUAL_PREVIEW !== '1')
      throw Error('Missing external buildings. Run npm run phase2 before releasing Cuttack.');
    if (city.buildingMerge && (!city.coverage?.passed || !(city.coverage.roadKm >= 500) ||
        !(city.coverage.buildings >= 40000) || city.coverage.buildings !== city.buildingMerge.mergedFootprints ||
        !city.sha256.buildings || city.buildingMerge.sha256 !== city.sha256.buildings))
      throw Error('Insufficient Cuttack road or footprint coverage');
    if (worlds.some(w => w.synthetic || w.estimated)) throw Error('Unverified region in real build');
    tracks = tracks.filter(t => ['cuttack_city', 'barabati_gp'].includes(t.id));
    if (new Set(tracks.map(t => t.id)).size !== 2) throw Error('Compile both real circuits first');
    for (const t of tracks) {
      const file = 'tracks/' + t.id + '/track_data.json';
      const { metadata: m } = json(file);
      const g = m.geodata;
      const laps = json('tracks/' + t.id + '/rivals.json');
      if (m.id !== t.id || m.synthetic !== false || m.indoLibre?.draft !== false ||
          g?.estimatedScenery !== false || g.estimatedElevation !== false || g.estimatedNodeIds !== false ||
          !['osm','dem','buildings','satellite','power'].every(k => g.sha256[k] === city.sha256[k]) ||
          laps.trackSha256 !== sha256('public/' + file) || !(laps.road?.lapMs > 0 && laps.gt3?.lapMs > 0))
        throw Error('Missing or stale surveyed circuit or opponents: ' + t.id);
    }
    for (const w of worlds) {
      const m = json('world/' + w.id + '/world_manifest.json');
      if (m.estimatedElevation !== false || m.estimatedScenery !== false || m.synthetic !== false ||
          m.demAudit?.emptyNeighborhoods !== 0 || m.roadGraphSha256 !== sha256('public/world/' + w.id + '/road_graph.json'))
        throw Error('Unverified graph: ' + w.id);
    }
  }
  // A prior development build may contain historical assets with no redistribution grant.
  // Preserve those outside the web root, including any user-supplied files in their folders.
  for (const [kind, entries] of [['world', worlds], ['tracks', tracks]]) {
    const dest = join(out, kind);
    mkdirSync(dest, { recursive: true });
    if (lstatSync(dest).isSymbolicLink()) throw Error('Refusing an output symlink');
    if (real) {
      for (const id of kind === 'world' ? ['barabati','cuttack_legacy','test_district'] : ['cuttack_ring']) {
        const prior = join(dest, id);
        if (!existsSync(prior)) continue;
        if (lstatSync(prior).isSymbolicLink()) throw Error('Refusing a linked preview folder');
        const archive = mkdtempSync(join(here, '.cache-preview-'));
        renameSync(prior, join(archive, id));
      }
    }
    for (const { id } of entries) {
      if (!/^[a-z0-9_-]+$/.test(id)) throw Error('Unsafe asset identifier');
      cpSync(join('public', kind, id), join(dest, id), { recursive: true });
    }
    writeFileSync(join(dest, 'index.json'), JSON.stringify(entries, null, 2) + '\n');
  }
  for (const name of ['cars', 'sw.js', 'source.zip', 'sky/blue-noise-128.bin', 'surface/cuttack']) {
    cpSync(join('public', name), join(out, name), { recursive: true });
  }
  if (real) {
    if (worlds.some(w => w.buildingProvider === 'microsoft' ||
          json('world/' + w.id + '/world_manifest.json').buildingMerge?.license.includes('CDLA-Permissive-2.0')))
      cpSync('docs/CDLA-Permissive-2.0.txt', join(out, 'world/CDLA-Permissive-2.0.txt'));
    const notice = [
      'IndoLibre Cuttack map data', '',
      ...(!worlds.find(w => w.id === 'cuttack')?.buildingProvider ?
        ['Diagnostic preview using earlier OSM-only tiles. Incomplete footprint coverage.', ''] : []),
      '© OpenStreetMap contributors. OpenStreetMap data and the derived regional road and feature',
      'databases are available under the Open Database License 1.0.',
      'https://www.openstreetmap.org/copyright',
      'https://opendatacommons.org/licenses/odbl/1-0/', '',
      'The links below are relative to this notice. Each road_graph.json is the machine-readable',
      'database used by the application. The source archive contains the transformation code.',
      'The Cuttack City and Barabati GP layouts use the Cuttack database.', '',
      ...worlds.flatMap(({ id }) => {
        const m = json('world/' + id + '/world_manifest.json');
        return [id + '/road_graph.json', 'OSM snapshot ' + m.osmSource.timestamp,
          'Graph SHA-256 ' + m.roadGraphSha256, 'OSM SHA-256 ' + m.sha256.osm, 'DEM SHA-256 ' + m.sha256.dem,
          ...(m.buildingMerge ? [
            m.buildingMerge.source + ' ' + m.buildingMerge.snapshot, m.buildingMerge.url,
            m.buildingMerge.license + ' ' + m.buildingMerge.licenseUrl,
            ...(m.buildingMerge.licenses ?? []).map(l => l.license + ' ' + l.url),
            ...(m.buildingMerge.contributors ?? []).map(c => 'Source dataset ' + c),
            ...(m.buildingMerge.satellite ? [
              m.buildingMerge.satellite.credit, m.buildingMerge.satellite.url,
              m.buildingMerge.satellite.licenseUrl, m.buildingMerge.satellite.coverUrl,
              m.buildingMerge.satellite.coverLicenseUrl, 'Regional layer SHA-256 ' + m.sha256.satellite,
              'Land cover resampled to 20 m. Tree locations, storefront geometry and utility spurs are illustrative. Mapped signs use OpenStreetMap names or categories. Additional procedural signs use invented names.',
            ] : []),
            'Footprint crop SHA-256 ' + m.sha256.buildings,
            'Imagery-derived footprints were clipped, repaired and deduplicated against OSM.',
            ...(m.buildingMerge.license.includes('CDLA-Permissive-2.0') ? ['See CDLA-Permissive-2.0.txt'] : []),
          ] : []), ''];
      }),
      'Elevation from Mapzen Terrain Tiles (Skadi). SRTM and GMTED2010 data courtesy of USGS.',
      'ETOPO1 by NOAA. https://github.com/tilezen/joerd/blob/master/docs/attribution.md',
      'Lane widths, roof heights and bridge clearance can be inferred. For simulation only.', '',
    ];
    writeFileSync(join(out, 'world/NOTICE.txt'), notice.join('\n'));
  }
  console.log('Exported', worlds.map(w => w.id), tracks.map(t => t.id));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) releaseAssets(process.argv[2]);
