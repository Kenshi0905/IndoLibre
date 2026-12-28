# SPDX-License-Identifier: AGPL-3.0-or-later
"""Consolidate the local Cuttack release evidence. Run after the two media reviews and drive_metrics."""
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
from zipfile import ZipFile

ASSETS = Path(os.environ['INDOLIBRE_ASSETS_DIR'])
QA = ASSETS / 'qa'
BUILD = ASSETS / 'build'
VERIFY = BUILD / 'data' / 'verification'
DEST = QA / 'phase2-report.json'


def digest(file):
    with file.open('rb') as src:
        return hashlib.file_digest(src, 'sha256').hexdigest()


def read(file):
    return json.loads((QA / file).read_bytes())


def log(file):
    data = (QA / file).read_bytes()
    return data.decode('utf-16' if data.startswith(b'\xff\xfe') else 'utf-8-sig', errors='replace')


def tree_bytes(path):
    return sum((Path(root) / f).stat().st_size for root, dirs, files in os.walk(path, followlinks=False)
               for f in files if (Path(root) / f).is_file() and not (Path(root) / f).is_symlink())


def storage():
    volumes = {p.drive: shutil.disk_usage(p.anchor).free for p in (Path('C:/'), ASSETS) if p.drive and p.anchor}
    return dict(assetRoot=str(ASSETS), startFreeBytes={'C:': 3429269504, 'D:': 180061995008},
                resumedFreeBytes={'C:': 2735497216, 'D:': 177652633600}, freeBytesAtReport=volumes,
                directoryBytes={p.name: tree_bytes(p) for p in ASSETS.iterdir() if p.is_dir()},
                exportBytes={k: tree_bytes(BUILD / k) for k in ('dist', 'out')},
                method='Logical file sizes, including retained stages and recordings. Exports are subsets of build. '
                       'Free volume readings include other processes and cannot establish which process wrote to a drive. '
                       'The approved nested directory contains the project caches, temp files, build and recordings.')


def worker(file):
    test = read(file)
    runs = [i for r in test['runs'] for i in r['results']]
    times = [r['timing'] for r in runs]
    return dict(path=file, manifestSha256=test['manifestSha256'], cases=len(runs),
                deterministicReplays=sum(bool(r.get('deterministicReplay')) for r in runs),
                parentStalls120ms=sum(r['parentStalls120ms'] for r in test['runs']),
                observedHzRange=[fn(r['observedHz'] for r in runs) for fn in (min,max)],
                totals={k:sum(t[k] for t in times) for k in ('ticks','droppedMs','waitingMs','missedDeadlines',
                                                            'missedWakes','wakes','tileInstalls')},
                maximaAcrossRuns={k:max(t[k] for t in times) for k in ('tickP95Ms','tickP99Ms','tickMaxMs',
                                       'jitterP95Ms','jitterMaxMs','tileMaxMs','placementMs')},
                contactLossTicks=sum(r['pose']['lostContactTicks'] for r in runs),
                nonRoadTicks=sum(r['pose']['nonRoadTicks'] for r in runs))


def replays(name):
    a, b = [read(f'{name}-{phase}.json') for phase in ('before','after')]
    def index(d):
        return {(x['route'],x['car']):x for x in d['drives']}
    old, new = index(a), index(b)
    pairs = []
    for key, after in new.items():
        before = old[key]
        pairs.append(dict(route=key[0], car=key[1], inputsIdentical=before['inputsSha256']==after['inputsSha256'],
                          beforeLostContactTicks=before['lostContactTicks'], afterLostContactTicks=after['lostContactTicks'],
                          peakKmh=after['peakKmh'], meters=after['metres'], ticks=after['tick'],
                          afterNonRoadTicks=after['nonRoadTicks'], passed=after['passed']))
    return dict(beforeGraph=a['graphSha256'], afterGraph=b['graphSha256'], drives=pairs,
                matched=old.keys()==new.keys() and all(p['inputsIdentical'] for p in pairs),
                beforeLoss=sum(p['beforeLostContactTicks'] for p in pairs),
                afterLoss=sum(p['afterLostContactTicks'] for p in pairs),
                ticks=sum(p['ticks'] for p in pairs), passed=b['passed'])


def node_results(file):
    return {k: int(n) for k,n in re.findall(r'\b(tests|pass|fail|cancelled|skipped|todo) (\d+)\s*$',
                                              log(file), re.MULTILINE)}


def verification():
    report = read(VERIFY / 'status.json')
    py = log('python-all.log')
    report['pythonRerun'] = dict(tests=sum(map(int,re.findall(r'Ran (\d+) tests?',py))),
        suitesPassed=len(re.findall(r'^OK\s*$',py,re.MULTILINE)), skipped=py.count("... skipped"),
        path='python-all.log', reason='Node dependency lookup now follows the parent install, enabling five mesh tests.')
    report['node'] = node_results(VERIFY / 'node.log')
    report['legacyFixtureRerun'] = node_results('legacy-tests.log')
    report['skippedInBuild'] = [line for line in log(VERIFY / 'node.log').splitlines() if '# Build ' in line]
    report['fixtureScope'] = 'The separate six-test checkout run covers all four absent legacy/synthetic fixtures. Two cases overlap.'
    report['nativeLaps'] = [line for line in log(VERIFY/'native.log').splitlines() if line.startswith(('== ','PASS '))]
    report['rivalLaps'] = [line for line in log('rivals.log').splitlines() if 'wall contacts' in line]
    report['browser'] = {}
    for k in ('dist','out'):
        doc = read(VERIFY / (k+'.json'))
        info = {key:doc.get(key) for key in ('passed','transport','chromium','gpu','timedHardwareWindows',
                                             'qualityReplay','runs','errors','offline')}
        info['landmarkTimings'] = {label: {hour:shot['pacing'] for hour,shot in r['shots'].items() if 'pacing' in shot}
                                    for label,r in {'green_corridor':doc['streetscape'],**doc['landmarks']}.items()}
        report['browser'][k]=info
    return report


def source_check():
    archive = BUILD / 'dist/source.zip'
    with ZipFile(archive) as z:
        files = z.namelist()
        differs = [f for f in files if not (BUILD/f).is_file() or z.read(f) != (BUILD/f).read_bytes()]
        return dict(sha256=digest(archive), files=len(files), mismatch=differs, badEntry=z.testzip(),
                    absentFromZip=[f for f in ('scripts/verify/review-player.mjs','scripts/verify/drive_gallery.py',
                        'scripts/verify/drive_metrics.py','tests/graphics.test.ts','src/lib/world/city-sky.ts') if f not in files],
                    copiesMatch=all(digest(archive)==digest(BUILD / k / 'source.zip') for k in ['out','public']),
                    complete=all(key in files for key in ['LICENSE','docs/cuttack-architecture.md',
                        'scripts/verify/phase2_report.py','scripts/world/build_city_tiles.py','scripts/site/ssd.py']),
                    notices='build/dist/world/NOTICE.txt', source='build/dist/source.zip')


# Seconds from brake release in the inspected take. Retakes can have different positions.
OBSERVATIONS = [
    ('barabati-noon-lc-gt3', 8.57, 'buildings', 'The lower window line meets the raised verge. Inferred base elevations differ from adjoining road grade.'),
    ('barabati-noon-lc-gt3', 17.14, 'terrain', 'Part of the left facade sits below the verge. See terrain-building-check.json for outline differences.'),
    ('buxi-noon-lc-gt3', 6.25, 'bridge grading', 'The ground floor on the right is partly hidden by the rising approach. Deck clearance is inferred.'),
    ('cda-noon-liana', 3.125, 'road shoulders', 'An angular step is visible at the recessed side street where the road ribbon joins the lower ground.'),
    ('cda-golden-lc-gt3', 17.3, 'shadows', 'The foreground light changes rapidly beside the wall. Check the local shadow edge and frame diagnostics.'),
    ('ring-noon-liana', 2.11, 'surface', 'A broad, repetitively paved strip lacks local roadside detail. Land-use category alone gives weak variation.'),
    ('ring-night-liana', 8.0, 'illumination', 'Very dark outer verges outside the headlight cone. Sparse roadside lighting provides few depth cues.'),
    ('mahanadi-night-lc-gt3', 10.4, 'lighting', 'Lane dashes and the lit inner parapets remain visible. The bridge edges fade rapidly into the dark river horizon.'),
]


def observations():
    notes = []
    for base,seconds,kind,detail in OBSERVATIONS:
        first = QA/'pre-retakes'/f'{base}.json'
        p = first if first.exists() else QA/'raw'/f'{base}.json'
        data = read(p)
        frame = min(data['frames'],key=lambda f:abs(f['ms']-1000*seconds))
        notes.append(dict(take=p.with_suffix('.webm').relative_to(QA).as_posix(),
            driveSec=seconds, rawSec=seconds+data['preRollMs']/1000, system=kind, finding=detail,
            frameMs=frame['ms'], geo=frame['geo'], way=data['route']['way'], speedKmh=frame['pose']['speedKmh'],
            wheels=frame['pose']['groundedWheels'], intervalMs=frame['intervalMs'], draws=frame['draws'],
            stream=frame['stream'], tiles=frame['tiles'], quality=frame['quality']))
    return notes


def footage(city, temporal):
    videos = []
    js = digest(QA/'before-lighting-fix/sim.js')
    decoded = {s['file']:s for s in temporal['clips']}
    for f in sorted((QA/'drives').glob('*.mp4')):
        side = f.with_suffix('.json')
        data = read(side)
        frames, media = data['frames'],data['media']
        raw = QA/'raw'/side.name
        res = decoded[f.name]
        poses = [t['pose'] for t in frames]
        a,z = poses[0]['timing'],poses[-1]['timing']
        source = next((d for d in ('standalone','retakes') if (QA/d/side.name).exists()
                       and digest(QA/d/side.name)==digest(raw)), 'initial')
        checks = dict(videoSize=res['size']==[1920,1080], duration=20 <= media['videoDuration'] <= 30,
            paired=media['bytes']==f.stat().st_size and res['frames']==media['frames'] and len(frames)==res['telemetryFrames'],
            audio=media['audioCodec']=='aac' and abs(media['audioDuration']-media['videoDuration'])<0.3,
            noErrors=not data['errors'], graph=data['graphSha256']==city['graphSha256'], script=data['scriptSha256']==js,
            noDrop=z['droppedMs']==a['droppedMs'], noWait=z['waitingMs']==a['waitingMs'] and not any(t['waiting'] for t in poses),
            onRoad=all(poses[-1][k]==poses[0][k] for k in ('lostContactTicks','nonRoadTicks')),
            telemetry=all(t['geo'] and t['tiles'] and t['origin']['errorM'] < 1e-5 and t['pose']['timing'] for t in frames))
        videos.append(dict(file=f.name, videoSha256=digest(f), telemetrySha256=digest(side), source=source,
            telemetryFrames=len(frames), car=data['car'], location=data['route']['id'], way=data['route']['way'],
            camera=data['view'], light=data['hour'], media=media, checks=checks,
            observedHz=1000*(z['ticks']-a['ticks'])/(z['elapsedMs']-a['elapsedMs']),
            missedDeadlines=z['missedDeadlines']-a['missedDeadlines'], maxVideoGapMs=res['maxVideoGapMs'],
            brakeFrames=sum(t['input']['brake']>.05 for t in frames),
            peakSteer=max(abs(t['input']['steer']) for t in frames), peakKmh=max(t['speedKmh'] for t in poses),
            gears=sorted(set(t['gear'] for t in poses)), peakRpm=max(t['rpm'] for t in poses)))
    return videos


def listening():
    audio = read('drives/audio.json')
    for clip in audio['clips']:
        clip['highBandTransientCount'] = len(clip.pop('highBandTransients'))
    loops = read('engine-loops.json')
    audio['loopAudit'] = dict(passed=loops['passed'], clips=len(loops['measurements']),
        maxSeamOverMaxStep={k:max(m[k]['seamOverMaxStep'] for m in loops['measurements']) for k in ('before','after')})
    notes = read('audio-listening.json')
    audio['listening'] = {key:notes[key] for key in ('method','comparison','limitations','decoderCheck','clips')}
    audio['details'] = ['drives/audio.json','audio-listening.json','engine-loops.json']
    return audio


def media_edit():
    path = QA/'cuttack-phase2-showcase.mp4'
    audit = read('edit/cuttack-phase2-showcase.json')
    audit.update(sha256=digest(path), sizeBytes=path.stat().st_size)
    return audit


def follow_up():
    def read_drive(folder, stem):
        d = read(f'{folder}/{stem}.json')
        fr = d['frames']
        times = [t for a,t in zip(fr,fr[1:]) if a['quality']['reflections'] and not t['quality']['reflections']]
        sky = d['light']['timeOfDay']
        a,z = (fr[i]['pose']['timing'] for i in (0,-1))
        return dict(file=f'{folder}/{stem}.json', graph=d['graphSha256'], scriptSha256=d['scriptSha256'],
                    light=sky, car=d['car'], view=d['view'], preset=d['light']['preset'], errors=d['errors'],
                    transitions=[dict(ms=t['ms'], geo=t['geo'], environment=t.get('environment'),
                                      environmentTime=t.get('environmentTime')) for t in times],
                    renderIntervals=len(fr)-1, maxIntervalMs=max(t['intervalMs'] for t in fr[1:]),
                    workerHz=1000*(z['ticks']-a['ticks'])/(z['elapsedMs']-a['elapsedMs']),
                    droppedMs=z['droppedMs']-a['droppedMs'], waitingMs=z['waitingMs']-a['waitingMs'],
                    lostContact=fr[-1]['pose']['lostContactTicks']-fr[0]['pose']['lostContactTicks'],
                    nonRoad=fr[-1]['pose']['nonRoadTicks']-fr[0]['pose']['nonRoadTicks'])
    def tile(folder, stem, key='tile_-5_-4/lod0'):
        res = read_drive(folder,stem)
        d = read(res['file'])
        frames = d['frames']
        i = next(i for i,t in enumerate(frames) if key in t['tiles'])
        t = frames[i]
        job = next(j for j in d['loads'] if j['key']==key and j['status']=='mounted')
        near = [g['totalMs'] for s in frames[i:i+9] for g in s['gpuFrames']]
        res.update(tile=key, tileFirstSeenMs=t['ms'], position=t['geo'], mountMs=job['mountMs'],
                   cpuMs=t['cpuMs'], intervalMs=t['intervalMs'], peakReturnedGpuMs=max(near,default=None),
                   draws=[frames[i-1]['draws'],t['draws']], groundContact=t['pose']['groundedWheels'],
                   longTasks=[j['durationMs'] for j in d['longTasks'] if j['startMs']<=t['wallMs']
                              and j['startMs']+j['durationMs']>=frames[i-1]['wallMs']])
        return res
    initial = read('drives/temporal.json')
    after = read('lighting-after/temporal.json')
    sound = read('lighting-after/audio.json')
    stages = ('graphics','typecheck','build-portable','build-next','dist-browser','out-browser')
    runs = {}
    for filename in ('lighting.log','shader-release.log','river-release.log'):
        passes = [s.removeprefix('PASS ') for s in log(filename).splitlines() if s.startswith('PASS ')]
        runs[filename] = dict(passed=all(s in passes for s in stages), stages=passes)
    comparisons = []
    for name in ('barabati-golden-liana','ring-noon-liana'):
        record = read_drive('lighting-after',name)
        mp4 = Path(record['file']).with_suffix('.mp4')
        record.update(videoSha256=digest(QA/mp4),telemetrySha256=digest(QA/record['file']))
        comparisons.append(dict(original=read_drive('drives',name), retake=record,
            originalFlags=next(c['flags'] for c in initial['clips'] if c['file']==mp4.name),
            updatedFlags=next(c['flags'] for c in after['clips'] if c['file']==mp4.name)))
    high = [read_drive('after','barabati-noon-lc-gt3'),read_drive('light-check','barabati-golden-liana')]
    keep = all(r['transitions'] and all(t['environment']=='pmrem' and t['environmentTime']==r['light']
               for t in r['transitions']) for r in high)
    pairs = []
    for time in ('noon','night'):
        stem=f'barabati-{time}-lc-gt3'
        old,new = (tile(s,stem) for s in ('streaming-check','shutter-warm'))
        pairs.append(dict(recorded=tile('drives',stem), cold=old, warmed=new,
                          sameSetup=all(old[k]==new[k] for k in ('graph','light','car','view','preset')),
                          intervalReductionMs=old['intervalMs']-new['intervalMs']))
    final = digest(BUILD/'dist/_next/static/sim.js')
    final_scan = read('final-video/temporal.json')
    final_audio = read('final-video/audio.json')
    final_clips = []
    for time in ('noon','night'):
        stem=f'barabati-{time}-lc-gt3'
        c=tile('final-video',stem)
        path=QA/c['file']
        c.update(videoSha256=digest(path.with_suffix('.mp4')), telemetrySha256=digest(path),
                 media=read(path)['media'])
        final_clips.append(c)
    ring = [tile(k,'ring-noon-liana','tile_-3_-5/lod0') for k in ('lighting-after','final-ring','river-warm','river-video')]
    trace = read('ring-trace/ring-noon-liana.json')
    linked = [dict(ms=round(p['ms']-trace['startMs'],3), mesh=p['name'], group=p['group'],
                   normal=p['normal'], cacheKey=p['key']) for p in trace['programLinks'].values() if p['ms']>trace['startMs']]
    shutter = digest(QA/'shader-test/sim.js')
    river_scan = read('river-video/temporal.json')
    river_audio = read('river-video/audio.json')
    path = QA/ring[3]['file']
    ring[3].update(videoSha256=digest(path.with_suffix('.mp4')), telemetrySha256=digest(path), media=read(path)['media'])
    report = dict(stages=runs, graphics=node_results(VERIFY/'graphics.log'),
        ssdTests=log('ssd-tests.log').strip().splitlines()[-3:],
        lighting=dict(candidateSha256=digest(QA/'shader-test/before.js'), comparisons=comparisons,
            highQualityTransitions=high, retainedCurrentPMREM=keep, decoded=after, audio=sound,
            method='Medium retakes did not trigger the original quality change. High unrecorded runs exercised the '
                   'actual reflections step-down. Keeping the current filtered sky avoids replacing diffuse light with the studio map. '
                   'The two retakes predate shader warmup. They can still exhibit stalls.'),
        shutterCaptures=dict(drives=final_clips, decoded=final_scan, audio=final_audio),
        streaming=dict(shutterSha256=shutter, deliveredSha256=final, tests=pairs,
            ringRoad=dict(lightingRetake=ring[0], beforeWaterWarmup=ring[1], afterWaterWarmup=ring[2],
                intervalReductionMs=ring[1]['intervalMs']-ring[2]['intervalMs'],
                deliveredRecording=ring[3], decoded=river_scan, audio=river_audio,
                trace='ring-trace/ring-noon-liana.json', firstProgramUseDuringDrive=linked,
                note='A diagnostic build logged the first use of each WebGL program. Only a water variant with normals '
                     'first linked during movement. Both flat and smooth layouts now compile at HDR startup. '
                     'Compare the two 17 s unrecorded Medium Liana runs for pacing. The two recordings include encoder load.'),
            method='Unrecorded 15 s Medium LC-GT3 drives on way 1230825646. Cold and warmed refer to a shutter program '
                   'compiled on first use or at HDR startup, respectively. Timings use the first rendered event containing the new tile. '
                   'Peak GPU times cover queries returned at this event and the next eight events, not a synchronous sample. '
                   'Control policy, camera and route match. Frame scheduling and exact position vary between runs. '
                   'The improvement supports a first-use shader stall. These observations do not establish a citywide bound.',
            matched=all(p['sameSetup'] and p['warmed']['scriptSha256']==shutter and
                        p['cold']['scriptSha256']==digest(QA/'shader-test/before.js') for p in pairs)),
        passed=all(x['passed'] for x in runs.values()) and keep and after['reviewedClips']==2
            and not after['errors'] and not after['unpaired'] and not sound['failures'] and not sound['unpaired']
            and len(sound['clips'])==2 and all(p['intervalReductionMs']>0 for p in pairs)
            and all(not r['errors'] and not r['droppedMs'] and not r['waitingMs'] and not r['lostContact'] and not r['nonRoad']
                    for r in high+[p['retake'] for p in comparisons]+[p[k] for p in pairs for k in ('cold','warmed')]))
    report['passed'] &= (report['streaming']['matched'] and report['graphics']['fail']==0
        and final_scan['reviewedClips']==len(final_audio['clips'])==2
        and not (final_scan['errors'] or final_scan['unpaired'] or final_audio['failures'] or final_audio['unpaired'])
        and river_scan['reviewedClips']==len(river_audio['clips'])==1
        and not (river_scan['errors'] or river_scan['unpaired'] or river_audio['failures'] or river_audio['unpaired'])
        and all(r['scriptSha256']==shutter for r in final_clips+[ring[1]])
        and all(r['scriptSha256']==final for r in ring[2:]) and ring[2]['intervalMs'] < ring[1]['intervalMs']
        and all(ring[1][k]==ring[2][k] for k in ('graph','light','car','view','preset'))
        and all(not r['errors'] and not r['droppedMs'] and not r['waitingMs']
                and not r['lostContact'] and not r['nonRoad'] for r in final_clips+ring))
    (QA/'lighting.json').write_text(json.dumps(report,indent=2,allow_nan=False)+'\n', encoding='utf8')
    return report


def main():
    city = read(BUILD/'data/cuttack.tiles.json')
    atlas = read('coverage.json')
    regional = read(BUILD/'data/barabati.tiles.json')
    independent = read('independent-geography.json')
    overture = read('overture-status.json')
    sim = worker('physics.json')
    coverage = city['coverage']
    metrics = read('drive-metrics.json')
    results = verification()
    source = source_check()
    player = read('review-check.json')
    inputs = dict(osm=digest(ASSETS/'data/cuttack.osm.json'), dem=digest(ASSETS/'data/N20E085.hgt'),
                  buildings=digest(ASSETS/'data/cuttack.buildings.geojsonl'))
    pbf = ASSETS/'data/osm'/Path(city['osmSource']['file']).name
    snapshots = {k:{region:digest(base/region/'world_manifest.json') for region in ('cuttack','barabati_real')}
                 for k,base in [('snapshot',ASSETS/'public-world'), ('public', BUILD/'public/world'),
                               ('dist', BUILD/'dist/world'), ('out',BUILD/'out/world')]}
    pbf_hash = digest(pbf)
    temporal = read('drives/temporal.json')
    clips = footage(city, temporal)
    audio = listening()
    showcase = media_edit()
    ordinary, stress = replays('routes'), replays('stress')
    streaming = read('streaming-final.json')
    follow = follow_up()
    checks = dict(
        renderingFollowUp=follow['passed'],
        player=player.get('passed',False) and player['originals']==15 and len(set(player['pairs']))==5
               and not player['errors'] and not player['requests'],
        localSources=inputs==city['sources']==independent['sourceHashes'] and pbf_hash==city['osmSource']['sha256'],
        manifestCopies=all(x=={'cuttack':city['manifestSha256'],'barabati_real':regional['manifestSha256']}
                          for x in snapshots.values()),
        coverage=coverage['passed'] and coverage['roadKm'] >= 500 and coverage['buildings'] >= 40000
        and all(city[k] is False for k in ('synthetic','estimatedElevation','estimatedScenery')),
        perTileAgreement=len(atlas['tiles'])==city['tiles'] and atlas['roadGraphSha256']==independent['graph']==city['graphSha256']
        and atlas['totals']['buildings']==coverage['buildings']==independent['buildings']['uniqueNormalizedRings']
        and abs(independent['roads']['km']-coverage['roadKm'])<1e-5,
        properClearance=city['scenery']['clearance']['intersections']==0,
        lodChecks=all(lod['minGapM']>0 and lod['checked']==independent['roads']['edges'] for lod in city['roadVisibility'].values()),
        bothExports=results['passed'] and all(b['passed'] and not b['errors'] and len(b['runs'])==4 and len(b['offline'])==10
                                  and all(x['ok'] for x in b['offline']) for b in results['browser'].values()),
        sourceArchive=source['copiesMatch'] and source['complete'] and not source['badEntry'] and not source['mismatch']
                      and not source['absentFromZip'],
        python=results['pythonRerun']['suitesPassed']==3 and results['pythonRerun']['skipped']==0,
        node=results['node']['fail']==0 and results['legacyFixtureRerun']['fail']==results['legacyFixtureRerun']['skipped']==0,
        native=sum(line.startswith('PASS') for line in results['nativeLaps'])==6,
        rivals=len(results['rivalLaps'])==4 and all(' 0 spins, 0 wall contacts' in line for line in results['rivalLaps']),
        colliderExtraction=streaming['exactTransferPayloadMatches']==city['tiles'] and streaming['manifestSha256']==city['manifestSha256'],
        replay=all(r['matched'] and r['passed'] and not r['afterLoss'] and r['afterGraph']==city['graphSha256'] for r in [ordinary,stress]),
        worker=sim['deterministicReplays']==sim['cases'] and not sim['contactLossTicks'] and not sim['nonRoadTicks']
        and sim['totals']['droppedMs']==sim['totals']['waitingMs']==0 and sim['manifestSha256']==city['manifestSha256'],
        video=len({(c['location'],c['light']) for c in clips})==15 and all(all(c['checks'].values()) for c in clips),
        audio=len(audio['clips'])==len(clips) and not audio['unpaired'] and not audio['failures'] and audio['loopAudit']['passed'],
        frameScan=len(clips)==temporal['reviewedClips'] and not temporal['errors'] and not temporal['unpaired'],
        showcase=showcase['frames']==1800 and showcase['audioSeconds']==showcase['videoSeconds']==60,
        benchmarks=not metrics['errors'] and all(g['count'] for g in metrics['benchmarks'].values()) and metrics['recordings']['count']==len(clips),
    )
    report = dict(schema=2, generatedAt=datetime.now(timezone.utc).isoformat(),
        status='Partial delivery. Six Overture layers and survey-grade visual accuracy remain unverified.',
        releaseChecks=checks, failedChecks=[k for k,v in checks.items() if not v],
        acceptance=dict(overtureIncluded=overture['overtureIncludedInCurrentBuild'], completeSurveyVerified=False,
                        consistent60FpsEstablished=False, mobileHardwareTested=False),
        city=city, barabati=regional, perTile=atlas, independentGeography=independent,
        overture=overture, geometryRepair=read('geometry-repair/summary.json'),
        terrainAtFootprints=read('terrain-building-check.json'), blender=read('blender-assets.json'),
        physics=dict(stepMs=2, substeps=4, worker=sim, beforeStartupFix=worker('physics-placement-baseline.json'),
            afterStartupFix=worker('physics-placement-fixed.json'), matchedControls=ordinary, matchedStress=stress,
            note='Fixed inputs use identical 500 Hz tick numbers. Live browser driving uses feedback control and varying frame times. '
                 'A stable average tick rate does not exclude scheduler jitter or occasional ticks exceeding 2 ms.'),
        verification=results, performance=metrics, colliderExtraction=streaming, player=player,
        localSources=dict(pbf=str(pbf), pbfSha256=pbf_hash, cropHashes=inputs, manifestCopies=snapshots),
        measurementScope=dict(
            chronology='The full 15-stage run preceded the last three renderer fixes. Each had targeted regression tests, '
                       'type checks, both builds and full hardware browser checks. See renderingFollowUp.stages. '
                       'The number of tests in each suite includes overlapping reruns and should not be added together.',
            performance='before is the earlier graph. after, no-ao, endurance, light-check and streaming-check use the sky fix. '
                        'performance, shutter-warm, final-high and final-ring use the shutter fix. river-warm matches the delivered portable script. '
                        'One initial four-route command failed in argument parsing and was rerun with the route list quoted. '
                        'The lighting clip conversion and scans partially overlapped the four-route run. No browser video '
                        'capture ran during benchmarks. The single minute-long check does not bound sustained performance.',
            presentation='The edit uses the original takes and avoids the flagged Barabati and Ring Road time ranges. '
                         'The two sky comparisons, two shutter clips and final Ring Road drive are separate in review.html. '
                         'A still interval on Mahanadi at night was at rest during launch.'),
        facadeStaging=dict(before=read('facade-staging-before.json'), after=read('facade-staging.json')),
        recordings=clips, showcase=showcase, temporal=temporal, audio=audio, renderingFollowUp=follow,
        inspection=dict(observations=observations(), geometryViews=read('geometry-views/inspection.json'),
            baseline=read('before-video/temporal.json'),
            method='Sampled real chase and cockpit gameplay, revisited suspect intervals and checked full presentation-frame luminance, '
                   'timing and RPM traces. Visual notes are from the named source takes. Raw seconds include encoder warmup. '
                   'The real-time comparison uses the same route, car and control policy, not identical input timestamps.',
            beforeAfter='The pre-change build already exceeded the numerical road and footprint gates. The new stadium towers and roof '
                        'improve recognition. The baseline had a brightness jump at 5.603 s of raw footage with a reflections change. '
                        'See the per-clip final scan for potential residual transitions.'),
        buildProvenance=dict(appSha256=digest(BUILD/'dist/_next/static/sim.js'), workerSha256=digest(BUILD/'dist/_next/static/drive.js'),
            galleryAppSha256=digest(QA/'before-lighting-fix/sim.js'),
            correctedLightingAppSha256=digest(QA/'shader-test/before.js'),
            captureScriptMatchesArchivedBuild=digest(ASSETS/'cache/driving/_next/static/sim.js')==digest(QA/'before-lighting-fix/sim.js'),
            captureWorkerMatchesRelease=digest(ASSETS/'cache/driving/_next/static/drive.js')==digest(BUILD/'dist/_next/static/drive.js'),
            capture='Initial takes preceded a near-mesh UV and duplicate-face repair. Retakes used repaired tiles. Identical graph, colliders, '
                    'and worker. The original gallery and edit precede the sky lighting correction. Follow-up clips use the corrected sky. '
                    'The Barabati LC-GT3 retakes include shutter warmup. The last Ring Road clip also includes river warmup. '
                    'The capture used a graph-derived launch pin and disabled ambient traffic. The hardware '
                    'release checks ran against each completed export. No live city data or external imagery is streamed.'),
        storage=storage(), source=source, limitations=[
            'Live Overture DNS and tooling unavailable. The shipped sources are OpenStreetMap, Microsoft ML building footprints and the DEM. '
            'No claim of full ward coverage or measured agreement with real-world streets and architecture.',
            '11 disconnected road components ignoring direction. Five footprint pairs overlap by more than 30 percent IoU. '
            'Most heights, road widths without tags, facades, vegetation placement and bridge deck heights are inferred.',
            'The Kathajodi bank polygons leave a gap. Tight bends and ramp grades can obscure lower floors. Scenery includes sparse '
            'paved verges, repetitive modules and stylised landmarks. Comparing imagery and measuring street-level heights remain open.',
            'Selected clips are real-time gamepad drives with engine and rolling audio. Cruise tones can sound repetitive. There is no '
            'independent cabin, slip or traffic mix. Pitch lag estimates include smoothing and capture offsets.',
            'The gallery is variable-frame-rate. The montage is 30 fps. Encoding load, background tasks and quality adaptation influence '
            'pacing. A recording attempt with scheduler backlog is preserved separately under retakes. No 60 fps lock or sustained '
            'thermal performance on other hardware has been established. JS heap and decoded texture estimates exclude exact VRAM.',
        ])
    tmp = DEST.with_suffix('.pending.json')
    tmp.write_text(json.dumps(report,indent=2,allow_nan=False,ensure_ascii=False)+'\n',encoding='utf8')
    tmp.replace(DEST)
    print(DEST,DEST.stat().st_size,'bytes. Failed release checks',report['failedChecks'])
    if report['failedChecks']:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
