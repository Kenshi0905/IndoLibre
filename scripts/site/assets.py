"""One command for the synthetic course, a historical private preview or a fresh city build."""
import argparse
from pathlib import Path
import subprocess
import sys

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


if __name__ == '__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('target',choices=['fixture','legacy','city'])
    target=cli.parse_args().target
    if not (root/'node_modules/meshoptimizer').exists():
        cli.error('Install npm dependencies first')
    if not (root/'public/cars/liana/model/liana.glb').exists() or not (root/'public/cars/lc-gt3/model/lc-gt3.glb').exists():
        py('cars/build_indolibre','--meshopt')
    py('cars/register_indolibre')
    if target=='fixture':
        graph=world('test_district','--fixture')
        circuit('cuttack_ring',graph,'--id','cuttack_ring','--prompt','4.5 km high-speed Barabati Stadium Mahanadi Ring Road')
    elif target=='legacy':
        if not (root/'data/cuttack-roads.geojson').exists():
            py('world/fetch_osm_cuttack','--archived-roads')
        options=['--osm','data/cuttack-roads.geojson','--flat-preview']
        world('barabati',*options,'--region','barabati',infill=True)
        graph=world('cuttack_legacy',*options,infill=True)
        circuit('cuttack_city',graph,'--request','scripts/circuits/cuttack_city.json')
    else:
        if not (root/'data/cuttack.osm.json').exists():
            py('world/fetch_osm_cuttack')
        if not (root/'data/N20E085.hgt').exists():
            py('world/fetch_dem')
        world('cuttack','--osm','data/cuttack.osm.json','--dem','data/N20E085.hgt')
    run('node','scripts/site/regions.mjs')
