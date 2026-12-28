"""Build an isolated copy under INDOLIBRE_ASSETS_DIR where NTFS junctions are unavailable."""
import argparse
import filecmp
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import mkdtemp

from source import ROOT, paths


def sync_file(source, target):
    if source.is_symlink() or source.resolve() != source or target.resolve() != target:
        raise ValueError(f'Unexpected link in build tree: {source} -> {target}')
    if target.exists() and filecmp.cmp(source, target, shallow=False):
        return
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source, target)


def seed(source, target):
    if not target.exists() and source.is_dir():
        for file in source.rglob('*'):
            if file.is_file():
                sync_file(file, target / file.relative_to(source))


def prepare(base, work, *, refresh_inputs=True):
    # All relative-path consumers, including upstream Next, native circuits
    # and tests, run in this tree. Never package the outer checkout or caches.
    for path in paths():
        sync_file(path, work / path.relative_to(ROOT))
    for path in (ROOT / 'public').rglob('*'):
        rel = path.relative_to(ROOT)
        if rel.parts[1] not in ('world', 'tracks', 'cars', 'source.zip') and path.is_file():
            sync_file(path, work / rel)
    for marker in (ROOT / '.upstream').glob('?' * 40):
        if marker.is_file():
            sync_file(marker, work / '.upstream' / marker.name)
    for part in ('data', 'public-world', 'public-tracks', 'public-cars', 'qa'):
        (base / part).mkdir(exist_ok=True)
    data = base / 'data'
    for folder in ('osm', 'overture'):
        (data / folder).mkdir(exist_ok=True)
    for pattern in ('*.osm.pbf', 'N20E085.hgt', '*.buildings.geojsonl*', '*.osm.json', 'buildings/**/*'):
        for source in (ROOT / 'data').glob(pattern):
            if source.is_file():
                target = data / source.relative_to(ROOT / 'data')
                if source.name.endswith('.osm.pbf'):
                    target = data / 'osm' / source.name
                if not target.exists():
                    sync_file(source, target)
    for source in data.rglob('*') if refresh_inputs else ():
        rel = source.relative_to(data)
        if rel.parts[0] not in ('phase2','verification','overture') and source.is_file():
            sync_file(source, work / 'data' / rel)
    seed(ROOT / 'public/cars', work / 'public/cars')
    seed(ROOT / 'public/tracks', work / 'public/tracks')
    # Standalone asset roots may live outside the Node module resolution tree.
    if ROOT not in work.parents:
        seed(ROOT / 'node_modules', work / 'node_modules')
    else:
        seed(ROOT / 'node_modules/tsx', work / 'node_modules/tsx')


def snapshot(base, work):
    # Publish only validated data. Keep old folders available for recovery.
    previous = Path(mkdtemp(prefix='assets-', dir=base / 'cache'))
    for kind in ('world', 'tracks', 'cars'):
        current = base / ('public-' + kind)
        staged = previous / ('new-' + kind)
        seed(work / 'public' / kind, staged)
        old = previous / kind
        current.rename(old)
        try:
            staged.rename(current)
        except OSError:
            old.rename(current)
            raise
    for file in (work / 'data').glob('*'):
        if file.is_file() and (file.name.endswith('.osm.json') or file.name.endswith('.tiles.json')
                              or '.buildings.geojsonl' in file.name):
            sync_file(file, base / 'data' / file.name)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('task', choices=['prepare','phase2','verify','portable','snapshot','start'])
    cli.add_argument('arguments', nargs=argparse.REMAINDER)
    args = cli.parse_args()
    base = Path(os.environ.get('INDOLIBRE_ASSETS_DIR', ROOT / 'IndoLibre-Assets')).absolute()
    work = base / 'build'
    if args.task == 'start':
        # Serving an existing export needs no cache directories or writes.
        site = work / 'dist'
        if not (site / 'world/cuttack/world_manifest.json').is_file():
            site = ROOT / 'dist'
        if not (site / 'index.html').is_file():
            cli.error('Build the portable city first.')
        print('Serving', site, 'on http://127.0.0.1:4173/', flush=True)
        subprocess.run([sys.executable, '-B', '-m', 'http.server', '4173', '--bind',
                        '127.0.0.1', '--directory', str(site), *args.arguments], cwd=ROOT, check=True)
        return
    if base.resolve() != base or base == ROOT or (os.name == 'nt' and base.drive.upper() != 'D:'):
        cli.error('Choose a separate, unlinked asset directory on D:')
    for directory in ('tmp','uv','npm','pip','playwright'):
        (base / 'cache' / directory).mkdir(parents=True, exist_ok=True)
    temp = str(base / 'cache/tmp')
    os.environ.update(INDOLIBRE_ASSETS_DIR=str(base), PYTHONDONTWRITEBYTECODE='1', PYTHONUTF8='1',
                      NEXT_TELEMETRY_DISABLED='1', TEMP=temp, TMP=temp, TMPDIR=temp,
                      UV_CACHE_DIR=str(base / 'cache/uv'), npm_config_cache=str(base / 'cache/npm'),
                      PIP_CACHE_DIR=str(base / 'cache/pip'), TSX_DISABLE_CACHE='1',
                      PLAYWRIGHT_BROWSERS_PATH=str(base / 'cache/playwright'))
    os.environ['PYTHONPATH'] = os.pathsep.join(filter(None, [str(ROOT / '.cache-geo'), os.getenv('PYTHONPATH')]))
    os.environ['PATH'] = str(ROOT / 'node_modules/.bin') + os.pathsep + os.environ['PATH']
    if args.task != 'snapshot':
        prepare(base, work, refresh_inputs=args.task in ('prepare', 'phase2'))
    npm = 'npm.cmd' if os.name == 'nt' else 'npm'
    commands = {'phase2': [sys.executable, 'scripts/site/phase2.py'],
                'verify': [sys.executable, 'scripts/site/phase1.py', '--verify-only'],
                'portable': [npm, 'run', 'build:portable']}
    print('Asset workspace', work, flush=True)
    if args.task in commands:
        subprocess.run([*commands[args.task], *args.arguments], cwd=work, check=True)
    if args.task in ('phase2','verify','snapshot'):
        snapshot(base, work)


if __name__ == '__main__':
    main()
