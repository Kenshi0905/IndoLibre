// SPDX-License-Identifier: AGPL-3.0-or-later
// Read the shipped GLB headers, including the special elevations rendered at
// load time. Source names remain available in the unmodified geographic data.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Vector3 } from 'three';
import { elevationGeometry, type StreetStudy } from '../../src/lib/world/storefronts';

const canonical = (value:string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const root = process.argv[2] ?? 'public/world';
const names = new Set<string>();
const regions = ['cuttack','barabati_real'];
for(const region of regions) {
  const graph = JSON.parse(readFileSync(join(root,region,'road_graph.json'),'utf8'));
  for (const group of ['features','pointsOfInterest','urbanParcels','exclusionZones']) {
    for (const f of graph[group] ?? []) {
      for (const label of [f.name,f.tags?.name,f.tags?.['name:en'],f.tags?.brand,f.tags?.operator]) {
        if (label) names.add(canonical(label));
      }
    }
  }
}
const results = [];
for (const region of regions) {
  const dir = join(root, region);
  const manifest = JSON.parse(readFileSync(join(dir,'world_manifest.json'),'utf8'));
  const signs: Parameters<typeof elevationGeometry>[2] = [];
  const studies: StreetStudy[] = [];
  for (const tile of Object.values(manifest.tiles) as {lod0:string}[]) {
    const b = readFileSync(join(dir,tile.lod0));
    assert.equal(b.toString('ascii',0,4),'glTF');
    const doc = JSON.parse(b.toString('utf8',20,20+b.readUInt32LE(12)));
    for(const node of doc.nodes) signs.push(...(node.extras?.shopSigns ?? []));
    for(const scene of doc.scenes) studies.push(...(scene.extras?.streetStudies ?? []));
  }
  const regular = signs.length;
  assert.equal(regular,manifest.geometry.architecture.fictionalSigns);
  elevationGeometry(studies,new Vector3(),signs).dispose();
  const positions = new Set<string>();
  for (const [x,y,z,nx,nz,width,label] of signs) {
    assert(Number.isFinite(x+y+z) && width>0 && Math.abs(Math.hypot(nx,nz)-1)<.00001);
    assert(label.trim() && !names.has(canonical(label)), 'Unexpected mapped shop label at '+x+', '+z);
    positions.add([x,y,z].join(','));
  }
  assert.equal(positions.size,signs.length);
  results.push({ region, regular, custom: signs.length-regular, buildingsWithCustomFacades: studies.length,
    distinctLabels: new Set(signs.map(s=>canonical(s[6]))).size });
}
console.log(JSON.stringify({passed:true,excludedNames:names.size,results}, null, 2));
