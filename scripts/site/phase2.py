"""Build real Cuttack from a regional PBF, a DEM and a checksummed footprint crop.

Both regions must pass independent source, decoded tile, and 500 Hz worker
audits before any public world is moved. The old release is retained on disk.
"""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / 'data'
CROP = 'cuttack.buildings.geojsonl'
REGIONS = (('barabati', 'barabati_real'), ('cuttack', 'cuttack'))
GEOFABRIK = 'https://download.geofabrik.de/asia/india/eastern-zone/eastern-zone-latest.osm.pbf'


def run(*cmd, env=None):
    print('Running', *cmd, flush=True)
    subprocess.run(cmd, cwd=ROOT, check=True, env={**os.environ, 'PYTHONUTF8':'1', **(env or {})})


def py(script, *args):
    run(sys.executable, 'scripts/' + script + '.py', *args)


def metadata(file):
    return Path(str(file) + '.meta.json')


def input_file(path):
    # Windows can allow reading a file while denying GetFinalPathNameByHandle
    # on a parent directory. Source paths are read-only, so check the file itself.
    path = path.absolute()
    if not path.is_file():
        raise FileNotFoundError(f'Expected a readable input file: {path}')
    return path


def regional_extract(data):
    """Choose a dated snapshot across the SSD layout and the older flat layout."""
    files = (p for folder in (data/'osm', data) for p in folder.glob('eastern-zone-*.osm.pbf')
             if p.is_file() and p.stat().st_size)
    return max(files, key=lambda p: (p.name.removeprefix('eastern-zone-').removesuffix('.osm.pbf').isdigit(),
                                     p.name), default=None)


def obtain(args, stage):
    crop = stage / CROP
    if args.overture_dir:
        py('world/overture', 'crop', '--dir', args.overture_dir, '--out', crop)
    elif args.buildings:
        source = input_file(args.buildings)
        if metadata(source).is_file() and source.name.endswith('.geojsonl'):
            shutil.copyfile(source, crop)
            shutil.copyfile(metadata(source), metadata(crop))
        else:
            options = []
            for term in args.license:
                options.extend(['--license', term])
            if args.snapshot:
                options.extend(['--snapshot', args.snapshot])
            if args.building_url:
                options.extend(['--source-url', args.building_url])
            py('world/import_buildings','--input',source,'--provider',args.provider,'--out',crop,*options)
    elif not args.refresh and (DATA / CROP).is_file() and metadata(DATA / CROP).is_file():
        shutil.copyfile(DATA / CROP, crop)
        shutil.copyfile(metadata(DATA / CROP), metadata(crop))
    else:
        py('world/fetch_buildings','--out',crop, *(['--offline'] if args.offline else []))
    info = json.loads(metadata(crop).read_bytes())
    if info['count'] == 0:
        raise ValueError('No external footprints in crop')
    print('Source crop', info['source'], info['count'], info['sha256'], flush=True)
    return crop


def stage_region(stage, region, name, crop, pbf, source_url, overture_dir=None):
    osm = stage / f'{region}.osm.json'
    dem = DATA / 'N20E085.hgt'
    directory = stage / 'world' / name
    base = stage / f'{region}.base.json'
    graph = directory / 'road_graph.json'
    if pbf:
        py('world/fetch_osm_cuttack','--region',region,'--pbf',pbf,'--out',osm,
           *(['--source-url',source_url] if source_url else []))
    else:
        # Rebuilds from the release source package retain the inventoried regional
        # extracts and their digests. The entire Eastern Zone PBF is not redistributed.
        shutil.copyfile(DATA / osm.name, osm)
    py('world/road_graph','--region',region,'--osm',osm,'--dem',dem,'--out',base)
    if pbf and region == 'cuttack':
        py('world/audit_osm_coverage','--pbf',pbf,'--graph',base,'--out',stage/'osm-audit.json')
    if overture_dir:
        enriched = stage / f'{region}.overture.json'
        py('world/overture','enrich','--dir',overture_dir,'--graph',base,'--dem',dem,'--out',enriched)
        base = enriched
    py('world/merge_buildings','--graph',base,'--buildings',crop,'--dem',dem,'--out',graph)
    # Only the audited local snapshot has a reconciled ancillary crop.
    # Keep alternate data providers and custom OSM extracts usable.
    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))
    from scripts.world.cuttack_layers import PIN
    merged = json.loads(graph.read_bytes())
    if merged['buildingMerge']['provider'] == 'microsoft' and merged['sha256']['osm'] == PIN[region][1]:
        py('world/cuttack_layers','--region',region,'--graph',graph,'--out',graph)
    del merged
    flags = []
    if not overture_dir:
        from scripts.world.ground_truth import inventory, bind
        truth = inventory(osm,dem,region)
        graph.write_bytes(json.dumps(bind(json.loads(graph.read_bytes()),truth),separators=(",",":"),allow_nan=False).encode())
        if region == "cuttack":
            (stage/"cuttack-ground-truth.json").write_text(
                json.dumps(truth,ensure_ascii=False,separators=(",",":")),encoding="utf8")
            flags = ["--status", stage/"tile-build-status.json"]
    if region == 'cuttack':
        py('world/coverage_gate',graph)
    py('world/build_city_tiles','--graph',graph,'--out',directory,*flags)
    run('node','scripts/world/audit_tiles.mjs',directory,'--real','--json',stage/f'{region}.tiles.json')
    run('node','--import','tsx','--test','tests/cuttack-real.test.ts','tests/road-index.test.ts',
        env={'INDOLIBRE_WORLD_TEST':name, 'INDOLIBRE_WORLD_ROOT':str(directory.parent)})
    return json.loads((directory/'world_manifest.json').read_bytes())


def promote(stage, pairs, after):
    """Install candidates in one volume, rolling back on any verification error."""
    previous, failed = stage/'previous', stage/'failed'
    changes = []
    try:
        for source, target in pairs:
            rel = target.relative_to(ROOT)
            old = previous / rel
            if target.is_symlink() or target.resolve() != target or old.exists():
                raise ValueError(f'Unexpected release path {target}')
            if target.exists():
                old.parent.mkdir(exist_ok=True, parents=True)
                target.rename(old)
            changes.append((target, old))
            target.parent.mkdir(exist_ok=True, parents=True)
            if source:
                source.rename(target)
        after()
    except BaseException:
        for target, old in reversed(changes):
            if target.exists():
                dest = failed / target.relative_to(ROOT)
                dest.parent.mkdir(parents=True, exist_ok=True)
                target.rename(dest)
            if old.exists():
                old.rename(target)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--pbf', type=Path, help='Eastern Zone .osm.pbf, defaults to the installed dated extract')
    parser.add_argument('--source-url', help='Public source of a supplied PBF')
    parser.add_argument('--buildings', type=Path, help='Local footprint file or previously prepared .geojsonl with sidecar')
    parser.add_argument('--overture-dir', type=Path, help='Six-layer Cuttack snapshot from scripts/world/overture.py fetch')
    parser.add_argument('--provider', choices=('microsoft','overture'), default='microsoft')
    parser.add_argument('--snapshot')
    parser.add_argument('--license', action='append', default=[])
    parser.add_argument('--building-url')
    parser.add_argument('--offline', action='store_true', help='Use cached Microsoft downloads and the installed DEM')
    parser.add_argument('--refresh', action='store_true', help='Recreate crop from the pinned Microsoft tile')
    parser.add_argument('--assets-only', action='store_true', help='Stop after worlds, circuits and rivals')
    parser.add_argument('--local-files', action='store_true', help='Serve the built app through Playwright local routing')
    args = parser.parse_args()
    os.chdir(ROOT)
    if args.overture_dir and (args.buildings or args.refresh):
        parser.error('Supply a complete --overture-dir snapshot or an independent building crop')
    if args.provider != 'microsoft' and not (args.buildings or args.overture_dir):
        parser.error('Overture requires --buildings or --overture-dir')
    if args.offline and not (DATA/'N20E085.hgt').exists():
        parser.error('Offline build needs data/N20E085.hgt')
    if (ROOT/'.cache-geo/osmium').is_dir():
        os.environ['PYTHONPATH'] = os.pathsep.join(filter(None,[str(ROOT/'.cache-geo'),os.environ.get('PYTHONPATH')]))
    pbf = input_file(args.pbf) if args.pbf else regional_extract(DATA)
    if not pbf and not all((DATA/f'{region}.osm.json').exists() for region,_ in REGIONS):
        parser.error('Supply the Geofabrik Eastern Zone extract with --pbf')
    source_url = args.source_url or (GEOFABRIK if pbf and pbf.name.startswith('eastern-zone-') else None)
    runs = DATA/'phase2/runs'
    runs.mkdir(parents=True, exist_ok=True)
    stage = Path(tempfile.mkdtemp(prefix='build-',dir=runs))
    print('Build directory',stage,flush=True)
    crop = obtain(args,stage)
    py('world/fetch_dem', *(['--verify'] if (DATA/'N20E085.hgt').is_file() else []))
    if not all((ROOT/f'public/cars/{car}/model/{car}.glb').exists() for car in ('lc-gt3','liana')):
        py('cars/build_indolibre','--meshopt')
        py('cars/register_indolibre')
    # Keep the default Microsoft crop intact when an alternate six-layer
    # snapshot is used. Its prepared crop stays in the recorded build directory.
    pairs = [] if args.overture_dir else [(crop, DATA/CROP),(metadata(crop),metadata(DATA/CROP))]
    for region, name in REGIONS:
        manifest = stage_region(stage,region,name,crop,pbf,source_url,args.overture_dir)
        print('Verified',name,manifest['coverage'],flush=True)
        pairs.append((stage/'world'/name,ROOT/'public/world'/name))
        for suffix in ('osm','tiles'):
            file = f'{region}.{suffix}.json'
            pairs.append((stage/file,DATA/file))
    if not args.overture_dir:
        (ROOT/"manifest").mkdir(exist_ok=True)
        for key in ("cuttack-ground-truth.json","tile-build-status.json","osm-audit.json"):
            if (stage/key).is_file():
                pairs.append((stage/key,ROOT/"manifest"/key))
    # The native circuit compiler reads other catalogue entries and updates them
    # in place. Keep working copies of only the paths it can change.
    mutable = ['public/world/index.json','public/tracks/index.json','src/lib/hosted-content.ts',
               'public/tracks/cuttack_city','public/tracks/barabati_gp']
    for rel in mutable:
        live = ROOT/rel
        new = stage/'candidate'/rel
        if live.exists():
            new.parent.mkdir(parents=True, exist_ok=True)
            (shutil.copytree if live.is_dir() else shutil.copyfile)(live, new)
        pairs.append((new if live.exists() else None,live))
    if not args.assets_only:
        pairs.extend((None, ROOT/rel) for rel in ('dist','out','public/source.zip','data/verification'))

    def finish():
        run('node','scripts/site/regions.mjs')
        if manifest['sha256'].get('satellite'):
            run('node','--import','tsx','scripts/verify/fictional-storefronts.ts')
        for name in ('cuttack_city','barabati_gp'):
            py('circuits/generate_street_circuit','--graph','public/world/cuttack/road_graph.json',
               '--request',f'scripts/circuits/{name}.json','--light')
        run('node','--import','tsx','scripts/tracks/verify-tracks.ts','cuttack_city,barabati_gp')
        run('node','--import','tsx','scripts/circuits/build-rivals.ts','cuttack_city','barabati_gp')
        if not args.assets_only:
            py('site/phase1','--verify-only', *(['--local-files'] if args.local_files else []))
            if pbf and not args.overture_dir:
                run('node','--import','tsx','scripts/verify-cuttack-parity.ts','--browser')
                py('verify/parity_report')
            py('verify/district_report', '--release')

    promote(stage, pairs, finish)
    print('Previous release retained in',stage/'previous')


if __name__ == '__main__':
    main()
