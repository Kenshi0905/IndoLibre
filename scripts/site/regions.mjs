import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { cdaStarts } from './cda-starts.mjs';
const cda=JSON.parse(readFileSync(new URL('../../src/lib/world/cda-plan.json',import.meta.url),'utf8'));
const list = [];
const aliases = { green_corridor: 'Sector 6 · Park approach' };
for (const id of readdirSync('public/world').sort()) {
  const path = 'public/world/' + id + '/world_manifest.json';
  if (!existsSync(path)) continue;
  const m = JSON.parse(readFileSync(path, 'utf8'));
  const name = m.synthetic
    ? 'Test district'
    : id === 'barabati_real'
      ? 'Barabati · Stadium & Ring Road'
    : id === 'barabati'
      ? 'Barabati · Ring Road'
      : id === 'cuttack_legacy'
        ? 'Cuttack · historical roads'
        : id === 'cuttack'
          ? 'Cuttack city'
          : id;
  const starts = ['green_corridor', 'barabati_stadium', 'mahanadi_ring_road', 'badambadi',
    'buxi_bazaar', 'cda_residential', 'mahanadi_bridge', 'jobra_barrage', 'choudhury_bazaar', 'college_square', 'chandi_temple', 'netaji_museum', 'netaji_park', 'jaya_prakash_park', 'bridge']
    .filter(key => m.landmarks?.[key])
    .map(key => ({ key, name: aliases[key] ?? m.landmarks[key].name }));
  if (id === 'cuttack' && m.sha256?.satellite && m.geometry?.streetStudies) {
    // These are extra camera approaches on the pinned city snapshot. Select
    // the actual segment, including its elevation, at build time only.
    const {nodes,edges} = JSON.parse(readFileSync('public/world/'+id+'/road_graph.json','utf8'));
    for (const [key,title,node,reverse,way] of [
      ['market_approach','Tinikonia Bagicha Rd · Shops','sample:77355403:2:4',true],
      ['forest_lane','Woodland road','sample:322931822:57:1',false],
      ['buxi_market','Buxi Bazar Rd · Arcades','910575465',false],
      ['choudhury_market','Choudhury Bazaar · Stalls','sample:408905341:1:1',false],
      ...m.roadGraphSha256===cda.revision ? cdaStarts.map(([k,t,w,n])=>[k,t,n,false,w]) : [],
    ]) {
      const edge = edges.find(e => e.a===node && (!way || way===e.way) && !e.bridge && (!reverse || !e.oneway));
      if (!edge) continue;
      const {x,y,z}=nodes[node], b=nodes[edge.b];
      const direction = reverse ? -1 : 1;
      const heading=Math.atan2((b.x-x)*direction,(z-b.z)*direction);
      const at={market_approach:1,forest_lane:2,buxi_market:1,choudhury_market:2};
      const index=way ? 3+cdaStarts.findIndex(row=>row[0]===key) : at[key];
      starts.splice(index,0,{key,name:title,pose:{x,y,z,heading}});
    }
  }
  list.push({ id, name, synthetic: m.synthetic, estimated: !!(m.estimatedElevation || m.estimatedScenery),
    ...(m.sha256?.satellite ? { satellite: true } : {}),
    ...(m.buildingMerge ? { buildingProvider: m.buildingMerge.provider } : {}),
    ...(starts.length ? { starts } : {}) });
}
if (!list.length) throw Error('Build the world first (npm run fixture)');
list.sort((a, b) => Number(a.synthetic) - Number(b.synthetic) ||
  Number(a.estimated) - Number(b.estimated) || Number(b.id === 'cuttack') - Number(a.id === 'cuttack'));
writeFileSync('public/world/index.json', JSON.stringify(list, null, 2) + '\n');
