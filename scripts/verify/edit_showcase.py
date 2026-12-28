# SPDX-License-Identifier: AGPL-3.0-or-later
"""Edit ten six-second driving shots from paired QA WebM and JSON recordings.

Run with --init to create qa/showcase-edit.json. Each startSec is time since
handbrake release, excluding recorder pre-roll. --preview renders one cut
from qa/before-video. With no switches, render the complete edit from qa/raw.
"""
import argparse
from bisect import bisect_left
import json
import math
import os
from pathlib import Path
import shutil
import subprocess


BIN = Path(r'D:\kdenlive\bin')
FPS, SECONDS, RATE = 30, 6, 48000
SHOT_FRAMES = SECONDS * FPS
NAME = 'cuttack-phase2-showcase'
LOCATIONS = ['barabati', 'ring', 'buxi', 'cda', 'mahanadi']
HOURS = ['Noon', 'Golden Hour', 'Night']
DEFAULT = [
    ('barabati-noon-lc-gt3', 0.10),
    ('ring-noon-liana', 6.35),
    ('buxi-noon-lc-gt3', 4.40),
    ('cda-noon-liana', 8.25),
    ('mahanadi-golden-liana', 12.90),
    ('barabati-golden-liana', 6.50),
    ('ring-golden-lc-gt3', 4.50),
    ('buxi-night-lc-gt3', 8.20),
    ('cda-night-liana', 5.00),
    ('mahanadi-night-lc-gt3', 8.30),
]
CREDIT = ('© OpenStreetMap contributors   ·   ODbL 1.0   ·   openstreetmap.org/copyright'
          '       /       Microsoft Global ML Building Footprints   ·   CDLA Permissive 2.0'
          '       /       DEM   ·   Mapzen Terrain Tiles   ·   USGS   ·   NOAA')


def executable(name):
    local = BIN / (name + '.exe')
    return str(local) if local.is_file() else shutil.which(name) or name


def probe(path):
    return json.loads(subprocess.check_output([
        executable('ffprobe'), '-v', 'error', '-show_streams', '-of', 'json', str(path),
    ]))['streams']


def save(path, obj):
    path.write_text(json.dumps(obj, indent=2, ensure_ascii=False, allow_nan=False) + '\n', encoding='utf-8')


def shot(folder, spec):
    name = spec['file']
    if name != Path(name).name or not name.endswith('.webm'):
        raise ValueError('Use a WebM filename relative to the capture directory')
    source = folder / name
    data = json.loads(source.with_suffix('.json').read_bytes())
    start = float(spec['startSec'])
    start_media = start + float(data['preRollMs']) / 1000
    if start < 0 or not math.isfinite(start_media) or data.get('errors'):
        raise ValueError(f'Check start time or capture errors in {name}')
    tracks = {s['codec_type']: s for s in probe(source)}
    if 'audio' not in tracks or (tracks['video']['width'], tracks['video']['height']) != (1920, 1080):
        raise ValueError(f'Expected a 1920x1080 recording with audio in {name}')
    for stream in data['media']:
        if stream['endSec'] < start_media + SECONDS:
            raise ValueError(f'Edit exceeds recorded {stream["codec_type"]} duration in {name}')
    frames = data['frames']
    times = [f['ms'] for f in frames]
    if not times or times != sorted(times) or times[-1] < 1000*(start + SECONDS):
        raise ValueError(f'Invalid or incomplete telemetry in {name}')
    samples = []
    for n in range(SHOT_FRAMES):
        ms = (start + n/FPS) * 1000
        i = bisect_left(times, ms)
        if i and (i == len(times) or ms - times[i-1] < times[i] - ms):
            i -= 1
        frame = frames[i]
        pose = frame['pose']
        samples.append((round(pose['speedKmh']), int(pose['gear']), round(pose['rpm']),
                        float(frame['input']['brake']), abs(times[i]-ms)))
    info = dict(file=name, startSec=start, preRollMs=data['preRollMs'], sourceStartSec=start_media,
                location=data['route']['name'], route=data['route']['id'], car=data['car'],
                timeOfDay=data['hour'], view=data['view'], graphSha256=data.get('graphSha256'),
                peakKmh=max(s[0] for s in samples), gears=sorted(set(s[1] for s in samples)),
                maxBrake=max(s[3] for s in samples), maxTelemetryDeltaMs=max(s[4] for s in samples))
    return source, info, samples


def timestamp(frame):
    # ASS boundaries must be at or immediately before the selected output frame.
    centis = frame * 100 // FPS
    return f'0:{centis // 6000:02}:{centis // 100 % 60:02}.{centis % 100:02}'


def subtitles(path, shots):
    frames = len(shots) * SHOT_FRAMES
    lines = [
        '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 1920', 'PlayResY: 1080',
        'ScaledBorderAndShadow: yes', 'WrapStyle: 2', 'YCbCr Matrix: TV.709', '',
        '[V4+ Styles]',
        'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, '
        'Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, '
        'Alignment, MarginL, MarginR, MarginV, Encoding',
    ]
    for name, font, size, bold, spacing, color in [
        ('Shape', 'Segoe UI', 12, 0, 0, 'FFFFFF'),
        ('Title', 'Segoe UI', 114, -1, 4, 'FFFFFF'),
        ('Strap', 'Segoe UI', 28, -1, 5, 'D6F694'),
        ('Place', 'Segoe UI', 54, -1, 0, 'FFFFFF'),
        ('Light', 'Segoe UI', 24, -1, 3, 'D6F694'),
        ('Speed', 'Segoe UI', 87, -1, 0, 'FFFFFF'),
        ('Unit', 'Segoe UI', 26, 0, 1, 'F7F7EF'),
        ('Rev', 'Consolas', 31, -1, 0, 'FFFFFF'),
        ('Brake', 'Segoe UI', 21, -1, 2, '8BA0FF'),
        ('Credit', 'Segoe UI', 23, 0, 0, 'E7E7DE'),
    ]:
        lines.append(f'Style: {name},{font},{size},&H00{color},&H00FFFFFF,&H80060403,&H95060403,'
                     f'{bold},0,0,0,100,100,{spacing},0,1,0,0,7,0,0,0,1')
    lines.extend(['', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'])

    def add(a, b, style, x, y, text, align=7, fx='', layer=2):
        tag = fr'{{\an{align}\pos({x},{y}){fx}}}'
        lines.append(f'Dialogue: {layer},{timestamp(a)},{timestamp(b)},{style},,0,0,0,,{tag}{text}')

    def rect(a, b, x, y, w, h, color, opacity, layer=1, fx=''):
        alpha = round(255*(1-opacity))
        tags = fr'\p1\bord0\shad0\1c&H{color}&\1a&H{alpha:02X}&' + fx
        add(a, b, 'Shape', x, y, f'm 0 0 l {w} 0 {w} {h} 0 {h}', fx=tags, layer=layer)

    # A feathered edge keeps details on the road visible. Every frame is
    # underlying game footage, including the opening and closing titles.
    for i in range(60):
        rect(0, frames, 0, 780 + i*5, 1920, 5, '1A120B', .86 * math.sin(i/60 * math.pi/2)**2, 0)
    rect(0, frames, 72, 1002, 1776, 1, 'F2F3EF', .46)
    add(0, frames, 'Credit', 72, 1032, CREDIT, 4)
    add(0, frames, 'Unit', 1501, 951, 'km/h', 4)
    rect(0, frames, 1593, 907, 1, 64, 'FFFFFF', .55)
    rect(0, frames, 1628, 911, 220, 5, 'FFFFFF', .25)
    for i, (_, shot_info, samples) in enumerate(shots):
        first = i*SHOT_FRAMES
        last = first + SHOT_FRAMES
        label = shot_info['timeOfDay'].upper() + '     /     ' + shot_info['car'].upper()
        add(first, last, 'Light', 74, 907, label, 4, r'\fad(180,120)')
        add(first, last, 'Place', 71, 950, shot_info['location'], 4, r'\fad(210,140)')
        for k, (speed, gear, rpm, brake, _) in enumerate(samples):
            n = first + k
            add(n, n+1, 'Speed', 1480, 929, speed, 6)
            gear_text = f'G{gear}' if gear > 0 else 'R' if gear < 0 else 'N'
            add(n, n+1, 'Rev', 1626, 952, gear_text, 4)
            add(n, n+1, 'Rev', 1848, 952, f'{rpm:,} RPM', 6)
            # Fixed 0–10,000 RPM scale, independent of the selected car.
            rect(n, n+1, 1628, 911, max(1, min(220, round(rpm*220/10000))), 5, 'D6F694', 1, 2)
            if brake > .08:
                add(n, n+1, 'Brake', 1567, 913, 'BRAKE', 6)
    for start, stop, strap in [(0, 91, 'CUTTACK     /     ODISHA'), (frames-89, frames, 'POWERED BY LIBRECORSA')]:
        fade = r'\fad(350,420)'
        for i in range(48):
            rect(start, stop, 0, i*8, 1920, 8, '1A120B', .69*math.cos(i/48*math.pi/2)**2, 0, fade)
        add(start, stop, 'Title', 960, 139, 'INDOLIBRE', 5, fade + r'\shad2\blur0.3')
        add(start, stop, 'Strap', 960, 221, strap, 5, fade + r'\shad2')
    path.write_text('\n'.join(lines) + '\n', encoding='utf-8-sig')


def render(shots, folder, destination):
    length = SECONDS * len(shots)
    ass = folder / (destination.stem + '.ass')
    subtitles(ass, shots)
    cmd = [executable('ffmpeg'), '-v', 'error', '-nostdin', '-xerror', '-y', '-filter_complex_threads', '1']
    graph = []
    for i, (source, info, _) in enumerate(shots):
        start = info['sourceStartSec']
        # MediaRecorder's unindexed WebM is decoded from the start. Use one
        # common origin for video and audio to retain their relative delay.
        cmd += ['-threads', '1', '-t', f'{start+SECONDS+.25:.6f}', '-i', str(source)]
        graph.append(f'[{i}:v]trim=start={start:.6f},setpts=PTS-{start:.6f}/TB,'
                     f'fps={FPS}:start_time=0:round=near,trim=end_frame={SHOT_FRAMES},'
                     f'setpts=N/({FPS}*TB),setsar=1,format=yuv420p[v{i}]')
        attack = .24 if i == 0 else .055
        release = .78 if i == len(shots)-1 else .085
        graph.append(f'[{i}:a]atrim=start={start:.6f},asetpts=PTS-{start:.6f}/TB,'
                     f'aresample={RATE}:async=1:first_pts=0,atrim=end_sample={SECONDS*RATE},'
                     f'asetpts=N/SR/TB,afade=t=in:d={attack},afade=t=out:st={SECONDS-release}:d={release}[a{i}]')
    pairs = ''.join(f'[v{i}][a{i}]' for i in range(len(shots)))
    graph += [pairs + f'concat=n={len(shots)}:v=1:a=1[sequence][sound]',
              f'[sequence]ass=filename={ass.name}[picture]']
    pending = folder / (destination.stem + '.pending.mp4')
    cmd += ['-filter_complex', ';'.join(graph), '-map', '[picture]', '-map', '[sound]',
            '-c:v', 'libx264', '-preset', 'veryfast', '-threads:v', '3', '-pix_fmt', 'yuv420p',
            '-crf', '16', '-g', str(SECONDS*FPS), '-force_key_frames', f'expr:gte(t,n_forced*{SECONDS})',
            '-fps_mode', 'cfr', '-r', str(FPS), '-c:a', 'aac', '-b:a', '192k', '-ar', str(RATE), '-ac', '2',
            '-metadata', 'title=IndoLibre | Cuttack', '-metadata', 'comment=' + CREDIT,
            '-movflags', '+faststart', '-t', str(length), str(pending)]
    subprocess.run(cmd, cwd=folder, check=True)
    streams = {s['codec_type']: s for s in probe(pending)}
    v, a = streams['video'], streams['audio']
    if ((v['width'], v['height'], v['codec_name'], v['avg_frame_rate'], int(v['nb_frames'])) !=
            (1920, 1080, 'h264', '30/1', length*FPS) or a['codec_name'] != 'aac' or
            any(abs(float(stream['duration']) - length) > .01 for stream in (v, a))):
        raise ValueError(f'Output stream length or format mismatch in {pending}')
    pending.replace(destination)
    audit = dict(output=destination.name, fps=FPS, frames=length*FPS, videoSeconds=float(v['duration']),
                 audioSeconds=float(a['duration']), audioRate=int(a['sample_rate']), credits=CREDIT,
                 cuts=[dict(outputSec=i*SECONDS, **info) for i, (_, info, _) in enumerate(shots)])
    save(folder / (destination.stem + '.json'), audit)
    print(destination, length, 'seconds,', length*FPS, 'frames')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--init', action='store_true', help='Create the edit list without rendering')
    parser.add_argument('--preview', action='store_true', help='Check title, tachometer and credits on a six-second test')
    parser.add_argument('--check', action='store_true', help='Check all selected sources without rendering')
    args = parser.parse_args()
    qa = Path(os.environ['INDOLIBRE_ASSETS_DIR']).resolve() / 'qa'
    folder = qa / 'edit'
    folder.mkdir(parents=True, exist_ok=True)
    plan = qa / 'showcase-edit.json'
    if not plan.exists():
        save(plan, [dict(file=stem + '.webm', startSec=start) for stem, start in DEFAULT])
    if args.init:
        print(plan)
        return
    specs = json.loads(plan.read_bytes())
    if args.preview:
        shots = [shot(qa / 'before-video', dict(file=DEFAULT[0][0]+'.webm', startSec=.1))]
        destination = folder / 'preview.mp4'
    else:
        shots = [shot(qa / 'raw', spec) for spec in specs]
        destination = qa / (NAME + '.mp4')
        info = [s[1] for s in shots]
        hours = [HOURS.index(s['timeOfDay']) for s in info]
        if ([s['route'] for s in info] != LOCATIONS * 2 or hours != sorted(hours) or set(hours) != {0, 1, 2}
                or {s['car'] for s in info} != {'liana', 'lc-gt3'} or any(s['startSec'] < 2 for s in info[1:])):
            raise ValueError('Check the location, lighting, vehicle and launch order of the ten shots')
        for s in info:
            print(s['file'], s['sourceStartSec'], 's,', s['peakKmh'], 'km/h, brake', round(s['maxBrake'], 2))
        if not any(s['maxBrake'] > .08 for s in info):
            raise ValueError('No visible brake input in the chosen cuts')
    if not args.check:
        render(shots, folder, destination)


if __name__ == '__main__':
    main()
