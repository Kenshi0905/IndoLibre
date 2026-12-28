"""Build and verify the real Barabati and Cuttack worlds, native circuits and both web exports."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
REPORTS = ROOT / 'data' / 'verification'


def main():
    # npm redirects Windows stdout through the active code page. Node test
    # progress includes Unicode glyphs. Keep the log lossless on every host.
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8', errors='backslashreplace')
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--pbf', type=Path, help='Local Cuttack or eastern India .osm.pbf instead of Overpass')
    cli.add_argument('--source-url', help='Provenance URL for the --pbf snapshot')
    cli.add_argument('--verify-only', action='store_true', help='Keep existing public assets and recheck both exports')
    cli.add_argument('--local-files', action='store_true', help='Serve built bytes via Playwright on hosts without TCP loopback')
    args = cli.parse_args()
    if args.source_url and not args.pbf:
        cli.error('--source-url requires --pbf')
    if args.pbf and args.verify_only:
        cli.error('Do not supply new inputs in verification-only mode')
    os.chdir(ROOT)
    npm = shutil.which('npm.cmd' if os.name == 'nt' else 'npm')
    if not npm:
        cli.error('Install Node.js and npm first')
    REPORTS.mkdir(parents=True, exist_ok=True)
    history = {'started': datetime.now(timezone.utc).isoformat(), 'passed': False, 'steps': []}

    def record():
        (REPORTS / 'status.json').write_text(json.dumps(history, indent=2) + '\n', encoding='utf8')

    def run(label, *command, env=None):
        print('Checking', label, flush=True)
        step = {'name': label, 'passed': False}
        history['steps'].append(step)
        record()
        with (REPORTS / (label + '.log')).open('w', encoding='utf8') as out:
            process = subprocess.Popen(command, env={**os.environ, 'PYTHONUTF8': '1', **(env or {})},
                                       stdout=subprocess.PIPE, stderr=subprocess.STDOUT, encoding='utf8',
                                       errors='replace')
            for line in process.stdout:
                out.write(line)
                print(line.rstrip(), flush=True)
            if process.wait():
                raise SystemExit(f'{label} failed. See {out.name}')
        step['passed'] = True
        record()

    py = sys.executable
    node = ['node', '--import', 'tsx']
    real = {'INDOLIBRE_WORLD_TEST': 'cuttack'}
    if not args.verify_only:
        flags = ['--pbf', str(args.pbf)] if args.pbf else []
        if args.source_url:
            flags.extend(['--source-url', args.source_url])
        # Each stage includes a strict decoded geometry audit and real-world worker tests.
        run('both-regions', py, 'scripts/site/assets.py', 'city', *flags)
    for region, name in [('barabati', 'barabati_real'), ('cuttack', 'cuttack')]:
        if args.verify_only:
            run(region + '-audit', 'node', 'scripts/world/audit_tiles.mjs', 'public/world/' + name,
                '--real', '--json', f'data/{region}.tiles.json')
            if name == 'barabati_real':
                run('barabati-worker', *node, '--test', 'tests/cuttack-real.test.ts',
                    env={'INDOLIBRE_WORLD_TEST': name})
        report = json.loads(Path(f'data/{region}.tiles.json').read_bytes())
        inputs = [('dem', 'N20E085.hgt'), ('osm', region + '.osm.json')]
        if 'buildings' in report['sources']:
            inputs.append(('buildings','cuttack.buildings.geojsonl'))
        for source, path in inputs:
            file = Path('data') / path
            if hashlib.sha256(file.read_bytes()).hexdigest() != report['sources'][source]:
                raise SystemExit(f'{file} differs from the source used to generate {region}')
        history[region] = report['manifestSha256']
    run('native', *node, 'scripts/tracks/verify-tracks.ts', 'cuttack_city,barabati_gp')
    if not args.verify_only:
        run('rivals', npm, 'run', 'rivals', '--', 'cuttack_city', 'barabati_gp')
    run('python', py, 'scripts/site/tests.py')
    run('cars', *node, 'scripts/cars/verify_indolibre.ts')
    run('service-worker', *node, 'scripts/verify/verify-asset-cache.ts')
    run('node', *node, '--test', *sorted(str(p) for p in Path('tests').glob('*.test.ts')), env=real)
    run('bootstrap', py, 'scripts/site/upstream.py')
    run('typecheck', npm, 'run', 'typecheck')
    for folder, task in [('dist', 'build:portable'), ('out', 'build:next')]:
        # Windows can report EPERM when two webpack writes create the same
        # new directory concurrently. Serialize libuv file I/O for this build.
        build_env = {'UV_THREADPOOL_SIZE': '1'} if os.name == 'nt' and folder == 'out' else {}
        run(task.replace(':', '-'), npm, 'run', task, env=build_env)
        if folder == 'dist':
            run('bundled-worker', *node, '--test', 'tests/cuttack-real.test.ts',
                env={**real, 'INDOLIBRE_TEST_WORKER': 'dist/_next/static/drive.js'})
        run(folder + '-browser', 'node', 'scripts/verify/browser.mjs', '--dist', folder,
            '--report', REPORTS / (folder + '.json'), '--screenshots', REPORTS / folder,
            *(['--local-files'] if args.local_files else []))
    history.update(passed=True, finished=datetime.now(timezone.utc).isoformat())
    record()


if __name__ == '__main__':
    main()
