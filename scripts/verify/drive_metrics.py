# SPDX-License-Identifier: AGPL-3.0-or-later
"""Summarise browser driving telemetry without launching a renderer or decoding video.

python scripts/verify/drive_metrics.py [--qa path/to/qa]
"""
import argparse
from collections import Counter, defaultdict
import json
import math
import os
from pathlib import Path


GROUPS = ('before', 'after', 'performance', 'endurance', 'no-ao', 'light-check', 'streaming-check',
          'shutter-warm', 'final-high', 'final-ring', 'river-warm')
LOAD_TIMES = ('queueMs', 'fetchMs', 'decodeMs', 'loadMs', 'mountMs')


def stats(values):
    """Nearest rank, with durations rounded only after computing the distribution."""
    seq = sorted(x for x in values if x is not None and math.isfinite(x))
    n = len(seq)
    if not n:
        return None
    return dict(n=n, min=seq[0], mean=math.fsum(seq) / n, max=seq[-1],
                **{f'p{q}': seq[(q*n-1)//100] for q in (50, 90, 95, 99)})


def rounded(value):
    if isinstance(value, dict):
        return {k: rounded(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [rounded(v) for v in value]
    return round(value, 5) if isinstance(value, float) else value


def texture_pack(qa):
    """The shared WebP pack's decoded size, separately from renderer counts."""
    from PIL import Image

    roots = [qa.parent / 'build/dist', qa.parent / 'build/public', Path(__file__).resolve().parents[2] / 'public']
    for root in roots:
        maps = sorted((root / 'surface/cuttack').glob('*.webp'))
        if not maps:
            continue
        base = total = 0
        sizes = Counter()
        for path in maps:
            with Image.open(path) as texture:
                w, h = texture.size
            sizes[f'{w}x{h}'] += 1
            base += 4*w*h
            while True:
                total += 4*w*h
                if w == h == 1:
                    break
                w, h = max(1, w//2), max(1, h//2)
        return dict(directory=str(maps[0].parent), maps=len(maps), dimensions=dict(sizes),
                    diskBytes=sum(p.stat().st_size for p in maps), rgba8BaseBytes=base,
                    rgba8WithMipsBytes=total)
    return None


def worker(first, last, duration):
    ticks = last['tick'] - first['tick']
    if ticks < 0:
        raise ValueError('Worker reset in measured interval')
    out = dict(ticks=ticks, ticksPerRenderSecond=ticks*1000/duration,
               lostContactTicks=last['lostContactTicks']-first['lostContactTicks'],
               nonRoadTicks=last['nonRoadTicks']-first['nonRoadTicks'], window=None, lifetime=None)
    a, b = first.get('timing'), last.get('timing')
    if not a or not b:
        return out
    keys = ('elapsedMs', 'ticks', 'wakes', 'missedDeadlines', 'missedWakes', 'droppedMs',
            'waitingMs', 'pauseRemainderMs', 'tileInstalls')
    delta = {key: b[key]-a[key] for key in keys}
    if any(delta[k] < -1e-6 for k in keys):
        raise ValueError('Non-monotonic worker profile')
    for metric, count in [('tickMeanMs', 'ticks'), ('jitterMeanMs', 'wakes')]:
        delta[metric] = ((b[metric]*b[count] - a[metric]*a[count])/delta[count]
                         if delta[count] else None)
    delta['hz'] = 1000*delta['ticks']/delta['elapsedMs'] if delta['elapsedMs'] else None
    delta['overBudgetPct'] = 100*delta['missedDeadlines']/delta['ticks'] if delta['ticks'] else None
    out['window'] = delta
    # A difference of p95 values is not a percentile of the measured window.
    out['lifetime'] = {k: b[k] for k in ('ticks', 'tickP95Ms', 'tickP99Ms', 'tickMaxMs',
                                         'jitterP95Ms', 'jitterMaxMs', 'tileMaxMs', 'placementMs')}
    return out


def worker_summary(runs):
    workers = [r['worker'] for r in runs]
    windows = [w['window'] for w in workers if w['window']]
    out = {k: sum(w[k] for w in workers) for k in ('ticks', 'lostContactTicks', 'nonRoadTicks')}
    out['profiledRuns'] = len(windows)
    out['window'] = None
    if windows:
        totals = {k: sum(w[k] for w in windows) for k in (
            'elapsedMs', 'ticks', 'wakes', 'missedDeadlines', 'missedWakes', 'droppedMs', 'waitingMs', 'tileInstalls')}
        for metric, count in [('tickMeanMs', 'ticks'), ('jitterMeanMs', 'wakes')]:
            totals[metric] = (sum((w[metric] or 0)*w[count] for w in windows)/totals[count]
                              if totals[count] else None)
        totals['hz'] = totals['ticks']*1000/totals['elapsedMs'] if totals['elapsedMs'] else None
        totals['overBudgetPct'] = (100*totals['missedDeadlines']/totals['ticks'] if totals['ticks'] else None)
        out['window'] = totals
    return out


def sample_streaming(data, samples):
    sizes = {}
    for job in data['loads']:
        if job['startMs'] > data['frames'][-1]['wallMs']:
            continue
        phase = 'launch' if job['startMs'] < data['startMs'] else 'drive'
        samples[phase + '.status'].append(job['status'])
        if job['status'] != 'mounted':
            continue
        for key in LOAD_TIMES + ('bytes',):
            samples[phase + '.' + key].append(job.get(key))
        samples[phase + '.totalMs'].append(job['queueMs'] + job['loadMs'] + job['mountMs'])
        if 'geometryBytes' in job:
            sizes[job['key']] = job['geometryBytes']
    previous = None
    changes = uncovered = 0
    for frame in data['frames']:
        keys = frozenset(frame['tiles'])
        if previous != keys:
            changes += int(previous is not None)
            previous = keys
            layers = Counter(k.rsplit('/', 1)[-1] for k in keys)
            if keys and keys.issubset(sizes):
                visual = sum(sizes[k] for k in keys if not k.endswith('/collider'))
                collider = sum(sizes[k] for k in keys if k.endswith('/collider'))
            else:
                visual = collider = None
        for layer in ('lod0', 'lod1', 'collider'):
            samples[layer].append(layers[layer])
        samples['pending'].append(frame['stream']['pending'])
        samples['visualBytes'].append(visual)
        samples['colliderBytes'].append(collider)
        pose = frame['pose']
        here = f"tile_{math.floor(pose['x']/500)}_{math.floor(pose['z']/500)}"
        uncovered += int(here+'/collider' not in keys or
                         (here+'/lod0' not in keys and here+'/lod1' not in keys))
    return dict(residencyChanges=changes, framesMissingCurrentTile=uncovered)


def streaming(samples):
    out = {k: stats(samples[k]) for k in ('lod0', 'lod1', 'collider', 'pending')}
    for phase in ('launch', 'drive'):
        values = {k: samples[phase+'.'+k] for k in LOAD_TIMES + ('bytes', 'status', 'totalMs')}
        out[phase] = (dict(status=dict(Counter(values['status'])),
                           bodyBytes=sum(v for v in values['bytes'] if v is not None),
                           **{k: stats(values[k]) for k in LOAD_TIMES + ('totalMs',)})
                      if any(samples[p+'.status'] for p in ('launch', 'drive')) else None)
    return out


def summarize(samples):
    intervals = samples['frameMs']
    duration = math.fsum(intervals)
    out = {key: stats(samples[key]) for key in ('frameMs', 'cpuMs', 'gpuMs', 'draws', 'triangles')}
    out.update(durationMs=duration, fps=len(intervals)*1000/duration,
               framesOver50Ms=sum(v > 50 for v in intervals),
               framesOver100Ms=sum(v > 100 for v in intervals),
               gpuSources=sorted(set(samples['gpuSource'])),
               gpuPassMs={k[5:]: stats(v) for k, v in sorted(samples.items()) if k.startswith('pass.')},
               streaming=streaming(samples))
    out['memory'] = {key: stats(samples[key]) for key in (
        'heapBytes', 'geometries', 'textures', 'visualBytes', 'colliderBytes')}
    out['longTasks'] = dict(count=len(samples['task']), perMinute=len(samples['task'])*60000/duration,
                            totalMs=sum(samples['task']), durationMs=stats(samples['task']))
    out['gc'] = (dict(tracedRuns=len(samples['traced']), events=dict(Counter(samples['gcKind'])),
                      durationMs=stats(samples['gc']), sumEventMs=sum(samples['gc']))
                 if samples['traced'] else None)
    return out


def analyze(path, data, recorded, pooled):
    frames = data['frames']
    if bool(data.get('mime') or data.get('rawMime') or data.get('media')) != recorded:
        raise ValueError('Mixed recording and non-recording inputs')
    if len(frames) < 2:
        raise ValueError('At least two driving frames required')
    first, last = frames[0], frames[-1]
    samples = defaultdict(list)
    samples['frameMs'] = [b['ms']-a['ms'] for a, b in zip(frames, frames[1:])]
    if min(samples['frameMs']) < 0 or last['ms'] <= first['ms']:
        raise ValueError('Invalid frame timeline')
    plans = []
    for frame in frames:
        samples['cpuMs'].append(frame.get('cpuMs'))
        if frame.get('gpuSource'):
            samples['gpuSource'].append(frame['gpuSource'])
        for gpu in frame.get('gpuFrames', []):
            samples['gpuMs'].append(gpu['totalMs'])
            for key, ms in gpu['passes'].items():
                samples['pass.' + key].append(ms)
        samples['draws'].append(frame['draws'])
        for key in ('triangles', 'textures', 'geometries'):
            samples[key].append(frame['memory'][key])
        samples['heapBytes'].append(frame.get('heap'))
        if not plans or plans[-1]['plan'] != frame['quality']:
            plans.append(dict(ms=frame['ms'], plan=frame['quality']))
    samples['task'] = [t['durationMs'] for t in data['longTasks']]
    if 'gc' in data:
        samples['traced'].append(True)
        for event in data['gc']:
            samples['gc'].append(event['durationMs'])
            samples['gcKind'].append(event['name'])
    stream_checks = sample_streaming(data, samples)
    out = summarize(samples)
    out['streaming'].update(stream_checks)
    out['memory'].update(heapStartBytes=first.get('heap'), heapEndBytes=last.get('heap'),
                         heapGrowthBytes=last['heap']-first['heap'] if 'heap' in first and 'heap' in last else None)
    out['worker'] = worker(first['pose'], last['pose'], out['durationMs'])
    poses = [f['pose'] for f in frames]
    out.update(file=path.name, route=data['route']['id'], car=data['car'], hour=data['hour'], view=data['view'],
               device=data['device'], browser=data['browser'], errors=data.get('errors', []),
               graphSha256=data['graphSha256'], scriptSha256=data['scriptSha256'],
               renderFrames=len(frames), initialLighting=data['light'], qualityChanges=plans,
               dimensions=dict(Counter(f"{f['width']}x{f['height']}" for f in frames)),
               peakKmh=max(p['speedKmh'] for p in poses), gears=sorted(set(p['gear'] for p in poses)),
               waitingFrames=sum(p['waiting'] for p in poses), minGroundedWheels=min(p['groundedWheels'] for p in poses),
               maxOriginErrorM=max(f['origin']['errorM'] for f in frames),
               travelM=sum(math.hypot(b['x']-a['x'], b['z']-a['z']) for a, b in zip(poses, poses[1:])))
    if recorded:
        out['encoded'] = data['media']
        out['targetFps'] = data.get('targetFps')
    for key, values in samples.items():
        pooled[key].extend(values)
    return out


def group(qa, name, errors):
    recorded = name == 'drives'
    pooled = defaultdict(list)
    runs = []
    for path in sorted((qa / name).glob('*.json')):
        try:
            data = json.loads(path.read_bytes())
            # Analysis and contact-sheet reports share the recording directory.
            if not isinstance(data, dict) or not isinstance(data.get('frames'), list):
                continue
            runs.append(analyze(path, data, recorded, pooled))
        except (KeyError, ValueError, TypeError, OSError) as error:
            errors.append(dict(file=f'{name}/{path.name}', error=str(error)))
    aggregate = None
    if runs:
        aggregate = summarize(pooled)
        aggregate['worker'] = worker_summary(runs)
        aggregate['memory']['heapGrowthBytesPerRun'] = stats(r['memory']['heapGrowthBytes'] for r in runs)
        aggregate['renderFrames'] = sum(r['renderFrames'] for r in runs)
        aggregate['waitingFrames'] = sum(r['waitingFrames'] for r in runs)
        aggregate['framesMissingCurrentTile'] = sum(r['streaming']['framesMissingCurrentTile'] for r in runs)
        if recorded:
            aggregate['encodedFps'] = stats(r['encoded']['averageFps'] for r in runs)
            aggregate['encodedFrames'] = sum(r['encoded']['frames'] for r in runs)
    return dict(recorded=recorded, count=len(runs), aggregate=aggregate, runs=runs)


def comparisons(groups):
    """Pair only the same camera, car, light, preset and route. Preserve repeat IDs."""
    pairs = []
    for source, target in [('before', 'after'), ('after', 'no-ao'), ('performance', 'no-ao'),
                           ('streaming-check', 'shutter-warm'), ('before', 'final-high'), ('after', 'final-high'),
                           ('final-ring', 'river-warm')]:
        for a in groups[source]['runs']:
            for b in groups[target]['runs']:
                if (any(a[key] != b[key] for key in ('route', 'car', 'hour', 'view', 'device'))
                        or a['initialLighting']['preset'] != b['initialLighting']['preset']):
                    continue
                pairs.append(dict(
                    source=source+'/'+a['file'], target=target+'/'+b['file'],
                    sameWorld=a['graphSha256'] == b['graphSha256'],
                    sameScript=a['scriptSha256'] == b['scriptSha256'],
                    durationDeltaMs=b['durationMs']-a['durationMs'], fpsDelta=b['fps']-a['fps'],
                    frameP95DeltaMs=b['frameMs']['p95']-a['frameMs']['p95'],
                    cpuP50DeltaMs=b['cpuMs']['p50']-a['cpuMs']['p50'] if a['cpuMs'] and b['cpuMs'] else None,
                    gpuP50DeltaMs=b['gpuMs']['p50']-a['gpuMs']['p50'] if a['gpuMs'] and b['gpuMs'] else None,
                    ao=[r['initialLighting'].get('ambientOcclusion') for r in (a, b)]))
    return pairs


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa', type=Path)
    qa = parser.parse_args().qa or Path(os.environ['INDOLIBRE_ASSETS_DIR']) / 'qa'
    if not qa.is_dir():
        parser.error('Expected the QA output directory')
    errors = []
    groups = {name: group(qa, name, errors) for name in GROUPS}
    recordings = group(qa, 'drives', errors)
    report = dict(
        schema=1, benchmarks=groups, recordings=recordings, comparisons=comparisons(groups),
        textures=texture_pack(qa), errors=errors,
        notes=[
            'Non-recording groups and recording results are disjoint. Missing instrumentation is null.',
            'Nearest-rank percentiles use pooled samples. FPS uses elapsed time from first to last render event in each run. Encoded FPS is separate.',
            'CPU is render-loop work. Asynchronous GPU timer query results can arrive on later frames. Pass timings only cover observations returned by the driver.',
            'GC events span the Chrome trace, potentially across threads. Summed durations do not equal main-thread stalls.',
            'Heap is used JS heap including telemetry retained by the observer. End minus start alone cannot establish a leak.',
            'visualBytes counts resident tile-owned typed arrays. colliderBytes counts resident worker transfer payloads. Neither measures actual GPU or worker allocation.',
            'Texture estimate assumes every surface WebP is decoded to RGBA8 with a complete mip chain. Renderer texture counts include other resources.',
            'Tile launch jobs start before the controls are released. Total time includes queue, load and mount. Successful jobs only contribute latencies.',
            'Worker window deltas exclude warm-up. Lifetime histogram percentiles include it. Missed deadlines count ticks over 2 ms. Missed wakes count whole extra 4 ms timer periods.',
            'Comparisons are target minus source for matching scenes. Different world hashes, controls, durations or adaptation can affect results.',
        ])
    destination = qa / 'drive-metrics.json'
    pending = destination.with_suffix('.tmp')
    pending.write_text(json.dumps(rounded(report), allow_nan=False, indent=2) + '\n', encoding='utf8')
    pending.replace(destination)
    for name, item in {**groups, 'drives': recordings}.items():
        summary = item['aggregate']
        print(name, item['count'], 'runs', f"{summary['fps']:.2f} fps, p95 {summary['frameMs']['p95']:.2f} ms"
              if summary else 'unavailable')
    print(destination)
    if errors or not (recordings['count'] or any(g['count'] for g in groups.values())):
        raise SystemExit(1)


if __name__ == '__main__':
    main()
