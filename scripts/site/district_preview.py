"""Build OSM-only inspection slices under data/phase2 without publishing city assets."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from scripts.world.road_graph import compile_graph
from scripts.world.projection import BOUNDS

DISTRICTS = {
    'barabati_real': ('Barabati', BOUNDS['barabati']),
    'badambadi': ('Badambadi', (20.446,85.870,20.472,85.896)),
    'park_approach': ('Jaya Prakash Park', (20.465,85.828,20.488,85.854)),
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--osm', type=Path, default=Path('data/phase2/cuttack.osm.json'))
    parser.add_argument('--dist', type=Path, default=Path('dist'))
    parser.add_argument('--reuse-barabati', action='store_true')
    parser.add_argument('--copy-shell-only', action='store_true')
    parser.add_argument('--rebuild', choices=DISTRICTS, help='Rebuild one already installed sample')
    args = parser.parse_args()
    site = ROOT/'data/phase2/diagnostic'
    site.mkdir(exist_ok=True, parents=True)
    for folder in ('_next','sky','surface','cars','tracks'):
        shutil.copytree(args.dist/folder,site/folder,dirs_exist_ok=True)
    for file in ('index.html','offline-manifest.json','sw.js','source.zip'):
        shutil.copyfile(args.dist/file,site/file)
    index = []
    for name,(label,bounds) in DISTRICTS.items():
        out = site/'world'/name
        out.mkdir(exist_ok=True, parents=True)
        if args.reuse_barabati and name == 'barabati_real':
            shutil.copytree(ROOT/'data/phase2/barabati_real',out,dirs_exist_ok=True)
        elif not args.copy_shell_only and (not args.rebuild or args.rebuild == name):
            graph = compile_graph(args.osm, ROOT/'data/N20E085.hgt',bounds)
            file = out/'road_graph.json'
            file.write_bytes(json.dumps(graph,separators=(',',':'),allow_nan=False).encode())
            del graph
            subprocess.run([sys.executable,'scripts/world/build_city_tiles.py','--graph',file,'--out',out],check=True)
        manifest = json.loads((out/'world_manifest.json').read_bytes())
        if tuple(manifest['bounds']) != bounds or any(manifest[k] is not False for k in
                                                      ('estimatedElevation','synthetic','estimatedScenery')):
            raise ValueError(f'Unverified district {name}')
        starts = [dict(key=k,name=v['name']) for k,v in manifest['landmarks'].items()]
        index.append(dict(id=name,name=label+' · OSM preview',synthetic=False,estimated=False,starts=starts))
    (site/'world/index.json').write_text(json.dumps(index,indent=2),encoding='utf8')
    (site/'world/NOTICE.txt').write_text('Diagnostic slices only. © OpenStreetMap contributors, ODbL 1.0. '
        'Elevation from Mapzen Terrain Tiles, USGS and NOAA. Each district includes its road_graph.json.\n',
        encoding='utf8')
    print('Inspection only',site)


if __name__ == '__main__':
    main()
