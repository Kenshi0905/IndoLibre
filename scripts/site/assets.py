"""One command for the synthetic course, a historical private preview or a fresh city build."""
import argparse
import os
import json
from pathlib import Path
import subprocess
import sys
from node_deps import has_package

root = Path(__file__).resolve().parents[2]


def run(*args):
    subprocess.run(args, cwd=root, check=True)


def py(module, *args):
    run(sys.executable, 'scripts/'+module+'.py', *args)


def world(name, *options, infill=False):
    directory = 'public/world/'+name
    graph = directory+'/road_graph.json'
    py('world/road_graph', *options, '--out', graph)
    py('world/build_city_tiles', '--graph', graph, '--out', directory, *(['--infill'] if infill else []))
    return graph


def circuit(name, graph, *flags):
    py('circuits/generate_street_circuit', '--graph', graph, '--light', *flags)
    run('node','--import','tsx','scripts/circuits/build-rivals.ts',name)


def surveyed(region, name, pbf=None, source_url=None):
    """Gate each stage on decoded tiles and launches on the exact generated map."""
    osm = f'data/{region}.osm.json'
    dem = 'data/N20E085.hgt'
    if not (root/dem).exists():
        py('world/fetch_dem')
    else:
        py('world/fetch_dem', '--verify')
    if pbf:
        py('world/fetch_osm_cuttack', '--region', region, '--pbf', pbf,
           *(['--source-url', source_url] if source_url else []))
    elif not (root/osm).exists():
        py('world/fetch_osm_cuttack', '--region', region)
    graph = world(name, '--osm', osm, '--dem', dem, '--region', region)
    run('node', 'scripts/world/audit_tiles.mjs', 'public/world/'+name,
        '--real', '--json', f'data/{region}.tiles.json')
    subprocess.run(['node', '--import', 'tsx', '--test', 'tests/cuttack-real.test.ts'],
                   env=dict(os.environ, INDOLIBRE_WORLD_TEST=name), cwd=root, check=True)
    return graph


if __name__ == '__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('target', choices=['fixture','legacy','city','barabati'])
    cli.add_argument('--pbf', help='Use a regional OSM snapshot for Cuttack')
    cli.add_argument('--source-url', help='Origin of --pbf for the provenance record')
    args=cli.parse_args()
    target=args.target
    if args.source_url and not args.pbf:
        cli.error('--source-url needs --pbf')
    if not has_package('meshoptimizer'):
        cli.error('Install npm dependencies first')
    if target == 'city':
        py('site/phase2', '--assets-only', *(['--pbf',args.pbf] if args.pbf else []),
           *(['--source-url',args.source_url] if args.source_url else []))
        sys.exit(0)
    if not (root/'public/cars/liana/model/liana.glb').exists() or not (root/'public/cars/lc-gt3/model/lc-gt3.glb').exists():
        py('cars/build_indolibre','--meshopt')
    py('cars/register_indolibre')
    if target=='fixture':
        graph=world('test_district','--fixture')
        circuit('cuttack_ring',graph,'--id','cuttack_ring','--prompt','4.5 km high-speed Barabati Stadium Mahanadi Ring Road')
    elif target=='legacy':
        existing = root/'public/tracks/cuttack_city/track_data.json'
        if existing.exists() and json.loads(existing.read_bytes())['metadata'].get('geodata', {}).get('estimatedElevation') is False:
            cli.error('Preserving the real Cuttack City circuit. Build the historical preview in another checkout.')
        if not (root/'data/cuttack-roads.geojson').exists():
            py('world/fetch_osm_cuttack','--archived-roads')
        options=['--osm','data/cuttack-roads.geojson','--flat-preview']
        world('barabati',*options,'--region','barabati',infill=True)
        graph=world('cuttack_legacy',*options,infill=True)
        circuit('cuttack_city',graph,'--request','scripts/circuits/cuttack_legacy.json')
    elif target=='barabati':
        surveyed('barabati', 'barabati_real', args.pbf, args.source_url)
    run('node','scripts/site/regions.mjs')
