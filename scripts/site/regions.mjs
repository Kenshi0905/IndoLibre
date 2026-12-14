import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
const list = [];
for (const id of readdirSync('public/world').sort()) {
  const path = 'public/world/' + id + '/world_manifest.json';
  if (!existsSync(path)) continue;
  const m = JSON.parse(readFileSync(path, 'utf8'));
  const name = m.synthetic
    ? 'Test district'
    : id === 'barabati'
      ? 'Barabati · Ring Road'
      : id === 'cuttack_legacy'
        ? 'Cuttack · historical roads'
        : id === 'cuttack'
          ? 'Cuttack city'
          : id;
  list.push({ id, name, synthetic: m.synthetic, estimated: !!(m.estimatedElevation || m.estimatedScenery) });
}
if (!list.length) throw Error('Build the world first (npm run fixture)');
list.sort((a, b) => Number(a.synthetic) - Number(b.synthetic) || Number(a.estimated) - Number(b.estimated));
writeFileSync('public/world/index.json', JSON.stringify(list, null, 2) + '\n');
