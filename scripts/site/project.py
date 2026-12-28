"""Package the portable game and sources, with audited inputs for a real Cuttack build."""
import hashlib
import json
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
from zipfile import ZIP_DEFLATED, ZipFile

if __package__:
    from .source import ROOT, paths
else:
    from source import ROOT, paths


def read(path):
    return json.loads(path.read_bytes())


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def ids(index):
    names = [row['id'] for row in read(index)]
    if len(set(names)) != len(names) or any(not re.fullmatch('[a-z0-9_-]+', name) for name in names):
        raise ValueError(f'Invalid asset identifiers in {index}')
    return names


def is_phase1(dist):
    return 'cuttack' in ids(dist / 'world/index.json')


def assets(dist):
    """Yield the two cars, indexed worlds and circuits. Publish indices last on restore."""
    worlds = ids(dist / 'world/index.json')
    tracks = ids(dist / 'tracks/index.json')
    real = 'cuttack' in worlds
    if real:
        if set(worlds) != {'cuttack', 'barabati_real'} or set(tracks) != {'cuttack_city', 'barabati_gp'}:
            raise ValueError('Expected the two real regions and both Cuttack circuits')
        yield dist / 'world/NOTICE.txt'
        if (dist / 'world/CDLA-Permissive-2.0.txt').is_file():
            yield dist / 'world/CDLA-Permissive-2.0.txt'
    yield from sorted((dist / 'surface/cuttack').glob('*.webp'))
    for name in worlds:
        folder = dist / 'world' / name
        manifest = read(folder / 'world_manifest.json')
        if real and any(manifest.get(flag) is not False
                        for flag in ('synthetic', 'estimatedElevation', 'estimatedScenery')):
            raise ValueError(f'Not a surveyed region: {name}')
        yield folder / 'world_manifest.json'
        yield folder / 'road_graph.json'
        if manifest.get('navigation'):
            yield folder / 'navigation.bin'
        for tile in manifest['tiles'].values():
            for key in ('collider', 'lod0', 'lod1', 'lod2', 'metadata'):
                if key in ('lod2', 'metadata') and key not in tile:
                    continue
                filename = tile[key]
                extension = 'json' if key == 'metadata' else 'glb'
                if not re.fullmatch(r'[a-zA-Z0-9_-]+/[a-zA-Z0-9_-]+[.]' + extension, filename):
                    raise ValueError(f'Unsafe tile path: {filename}')
                yield folder / filename
    for name in tracks:
        folder = dist / 'tracks' / name
        for filename in ('track_data.json', 'circuit.json', f'{name}.glb', 'rivals.json'):
            if real or (folder / filename).is_file():
                yield folder / filename
    for car in ('liana', 'lc-gt3'):
        folder = dist / 'cars' / car
        if not folder.is_dir():
            raise FileNotFoundError(folder)
        for file in sorted(folder.rglob('*')):
            if file.is_file() and file.suffix in {'.ogg', '.wav', '.webp', '.json', '.glb', '.txt'}:
                yield file
    yield dist / 'world/index.json'
    yield dist / 'tracks/index.json'


def phase1_data(dist):
    # Never walk data/ generally. It can contain regional PBFs and local execution logs.
    data = ROOT / 'data'
    dem = data / 'N20E085.hgt'
    dem_hash = digest(dem)
    yield dem
    hashes = {}
    added = set()
    for region, name in [('barabati', 'barabati_real'), ('cuttack', 'cuttack')]:
        osm = data / f'{region}.osm.json'
        audit = data / f'{region}.tiles.json'
        report = read(audit)
        hashes[region] = digest(dist / 'world' / name / 'world_manifest.json')
        if (report['manifestSha256'] != hashes[region] or report['sources']['dem'] != dem_hash
                or report['sources']['osm'] != digest(osm)):
            raise ValueError(f'Stale geodata or audit for {name}')
        yield osm
        yield audit
        if report['sources'].get('buildings'):
            crop = data / 'cuttack.buildings.geojsonl'
            meta = crop.with_suffix('.geojsonl.meta.json')
            if digest(crop) != report['sources']['buildings'] or read(meta)['sha256'] != report['sources']['buildings']:
                raise ValueError(f'Stale building crop for {name}')
            if crop not in added:
                added.add(crop)
                yield crop
                yield meta

    proof = data / 'verification'
    status = proof / 'status.json'
    if status.is_file():
        run = read(status)
        if run.get('passed') is True and all(run.get(k) == v for k, v in hashes.items()):
            yield status
            if (proof / 'Cuttack.html').is_file() and 'buildings' in report['sources']:
                yield proof / 'Cuttack.html'
    city_sources = read(data / 'cuttack.tiles.json')['sources']
    for folder in ('dist', 'out'):
        path = proof / f'{folder}.json'
        if path.is_file():
            check = read(path)
            if (check.get('passed') is True and check.get('world') == 'cuttack'
                    and check.get('sources') == city_sources):
                yield path
                yield from sorted((proof / folder).glob('*.png'))


def project_files(dist, real):
    yield from paths()
    for name in ('index.html', 'sw.js', 'offline-manifest.json', 'source.zip', 'sky/blue-noise-128.bin', '_next/static/sim.js',
                 '_next/static/sim.css', '_next/static/drive.js', '_next/static/tile-worker.js'):
        yield dist / name
    yield from assets(dist)
    if real:
        yield from phase1_data(dist)


def checked_files(files):
    for path in files:
        if path.suffix.lower() in {'.pbf', '.log'}:
            continue
        if not path.is_file() or path.resolve() != path:
            raise ValueError(f'Missing or linked project file: {path}')
        yield path


def main():
    dist = ROOT / 'dist'
    real = is_phase1(dist)
    if not real and any((base / 'world/cuttack/world_manifest.json').exists() for base in (ROOT / 'public', dist)):
        raise ValueError('Rebuild the real portable release before packaging')
    polished = real and 'propPlacement' in read(dist / 'world/cuttack/world_manifest.json')
    output = ROOT / ('IndoLibre-Cuttack.zip' if polished else 'IndoLibre-Phase1.zip' if real else 'IndoLibre-Project.zip')
    if real and (dist / 'surface/cuttack').exists():
        coverage = read(dist / 'world/cuttack/world_manifest.json').get('coverage', {})
        if not coverage.get('passed') or coverage.get('buildings', 0) < 40000 or coverage.get('roadKm', 0) < 500:
            raise ValueError('Phase 2 release requires a complete Cuttack merge. Diagnostic builds cannot be packaged.')
        output = ROOT / 'IndoLibre-Phase2.zip'
    with NamedTemporaryFile(dir=ROOT, delete=False) as temp:
        staging = Path(temp.name)
    try:
        with ZipFile(staging, 'w', compression=ZIP_DEFLATED, compresslevel=6) as archive:
            for file in checked_files(project_files(dist, real)):
                archive.write(file, file.relative_to(ROOT).as_posix())
        with ZipFile(staging) as archive:
            bad = archive.testzip()
            if bad:
                raise ValueError(f'Bad project archive member: {bad}')
            count = len(archive.namelist())
        staging.replace(output)
        print(output.name, output.stat().st_size, 'bytes,', count, 'files')
    finally:
        staging.unlink(missing_ok=True)


if __name__ == '__main__':
    main()
