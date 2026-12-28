# SPDX-License-Identifier: AGPL-3.0-or-later
"""Scan every presentation frame in paired gameplay MP4 or WebM and JSON files.

python scripts/verify/temporal_review.py <clips-directory>

The detector flags intervals for inspection. A camera switch, a standstill or
slow recording hardware can trigger it without indicating a simulator defect.
"""
import argparse
from collections import Counter
import json
import math
from pathlib import Path
import shutil
import subprocess

import cv2
import numpy as np


WIDTH = 416
HOLD_MS = 200
BIN = Path(r'D:\kdenlive\bin')


def tool(name):
    local = BIN / f'{name}.exe'
    if local.is_file():
        return str(local)
    return shutil.which(name) or name


def probe(path):
    # Use decoded presentation timestamps, not n / fps. A capture can be VFR
    # even when a subsequent showcase export normalizes its frame rate.
    entries = ('stream=width,height,codec_name,duration,nb_frames:format=start_time:'
               'frame=best_effort_timestamp_time,duration_time')
    raw = subprocess.check_output([
        tool('ffprobe'), '-v', 'error', '-threads', '2', '-select_streams', 'v:0',
        '-show_entries', entries, '-of', 'json', str(path),
    ])
    data = json.loads(raw)
    if not data.get('streams'):
        raise ValueError('No video stream in recording')
    stream, frames = data['streams'][0], data.get('frames', [])
    origin = float(data['format'].get('start_time', 0))
    pts = np.array([(float(f['best_effort_timestamp_time']) - origin) * 1000 for f in frames])
    if len(pts) < 2 or np.any(np.diff(pts) < 0):
        raise ValueError('Invalid presentation timeline')
    if stream.get('nb_frames') and int(stream['nb_frames']) != len(pts):
        raise ValueError('Decoded count differs from container frame count')
    last_ms = float(frames[-1].get('duration_time', 0)) * 1000 or np.median(np.diff(pts))
    end = max(pts[-1] + last_ms, pts[0] + float(stream.get('duration', 0)) * 1000)
    return stream, pts, end


def decode(path, count, height):
    # No frame interpolation, frame-rate conversion or intermediate images.
    cmd = [tool('ffmpeg'), '-v', 'error', '-nostdin', '-xerror', '-threads', '2',
           '-i', str(path), '-map', '0:v:0', '-vf', f'scale={WIDTH}:{height}:flags=area',
           '-enc_time_base:v', '1:1000', '-fps_mode', 'passthrough', '-pix_fmt', 'bgr24', '-threads', '1', '-f', 'rawvideo', 'pipe:1']
    with subprocess.Popen(cmd, stdout=subprocess.PIPE) as process:
        try:
            size = WIDTH * height * 3
            for i in range(count):
                data = process.stdout.read(size)
                if len(data) != size:
                    raise ValueError(f'Decode ended at frame {i} of {count}')
                yield np.frombuffer(data, np.uint8).reshape((height, WIDTH, 3))
            if process.stdout.read(1):
                raise ValueError('Extra decoded frames after last timestamp')
            if process.wait():
                raise ValueError('FFmpeg reported a decoding error')
        finally:
            if process.poll() is None:
                process.kill()


def nearest(timeline, at):
    i = int(np.searchsorted(timeline, at))
    if i and (i == len(timeline) or at - timeline[i - 1] < timeline[i] - at):
        return i - 1
    return i


def runs(mask):
    markers = np.diff(np.r_[0, mask, 0].astype(np.int8))
    return zip(np.flatnonzero(markers == 1).tolist(), np.flatnonzero(markers == -1).tolist())


def rounded(value):
    return round(float(value), 3)


def context(frames, times, at):
    index = nearest(times, at)
    item = frames[index]
    pose, quality = item.get('pose') or {}, item.get('quality') or {}
    tiles = item.get('tiles') or []
    x, z = pose.get('x'), pose.get('z')
    cell = f'tile_{math.floor(x/500)}_{math.floor(z/500)}' if x is not None and z is not None else None
    return {
        'frame': index, 'deltaMs': rounded(times[index] - at), 'geo': item.get('geo'),
        'pose': {k: pose[k] for k in ('tick', 'x', 'y', 'z', 'speedKmh', 'rpm', 'gear', 'groundedWheels',
                                      'waiting', 'lostContactTicks', 'nonRoadTicks') if k in pose},
        'tile': cell, 'resident': len(tiles),
        'cellLayers': [k.split('/')[-1] for k in tiles if isinstance(k, str) and k.startswith(f'{cell}/')],
        'quality': {k: quality[k] for k in ('quality', 'tileRadius', 'lodBias', 'pixelRatio', 'renderScale',
                                            'reflections', 'shadows', 'msaa', 'bloom', 'propDensity') if k in quality}
        if isinstance(quality, dict) else quality,
        'camera': item.get('camera'), 'cpuMs': item.get('cpuMs'),
    }


def sheet(path, title, selected, images, pts, frames, times, events=None):
    h = images[0].shape[0]
    rows, columns, gap, header = math.ceil(len(selected) / 3), 3, 6, 44
    canvas = np.full((header + rows * (h + 34), columns * (WIDTH + gap) + gap, 3), (23, 20, 16), np.uint8)

    def label(text, x, y, scale, color):
        cv2.putText(canvas, text, (x, y), cv2.FONT_HERSHEY_SIMPLEX, scale, color, 1, cv2.LINE_AA)

    label(title, 12, 28, .63, (212, 235, 178))
    for n, (index, image) in enumerate(zip(selected, images)):
        x, y = gap + n % columns * (WIDTH + gap), header + n // columns * (h + 34)
        canvas[y:y+h, x:x+WIDTH] = image
        if events and n % 3 == 0:
            cv2.rectangle(canvas, (x, y), (x+211, y+25), (23, 20, 16), cv2.FILLED)
            label(events[n//3], x+6, y+17, .47, (184, 218, 255))
        frame = frames[nearest(times, pts[index])]
        pose = frame.get('pose') or {}
        speed = pose.get('speedKmh')
        text = f'{pts[index] / 1000:.3f} s   /   #{index}'
        if speed is not None:
            text += f'   /   {speed:.1f} km/h'
        if frame.get('camera') is not None:
            text += f"   /   Cam {frame['camera']}"
        label(text, x+4, y+h+20, .46, (227, 229, 232))
    ok, jpeg = cv2.imencode('.jpg', canvas, [cv2.IMWRITE_JPEG_QUALITY, 91])
    if not ok:
        raise ValueError('Could not encode contact sheet')
    path.write_bytes(jpeg.tobytes())


def review(path, output):
    data = json.loads(path.with_suffix('.json').read_bytes())
    frames = data['frames']
    offset = float(data.get('telemetryOffsetMs', 0))
    times = np.array([float(f['ms']) - offset for f in frames])
    if not len(times) or not np.all(np.isfinite(times)) or np.any(np.diff(times) < 0):
        raise ValueError('Expected ordered frames[].ms relative to start of recording')
    stream, pts, end = probe(path)
    n = len(pts)
    height = round(WIDTH * stream['height'] / stream['width'])
    sample = sorted({nearest(pts, t) for t in np.linspace(pts[0], pts[-1], 12)})
    pictures = []
    luma, spread, mad, changed = np.zeros((4, n))
    previous = None
    for i, bgr in enumerate(decode(path, n, height)):
        if i in sample:
            pictures.append(bgr)
        # Exclude border controls and corner HUD that can keep moving above
        # a frozen or blank world. Use downscaled luma to suppress codec noise.
        roi = bgr[height // 10:-height // 10, WIDTH // 10:-WIDTH // 10]
        gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
        mean, std = cv2.meanStdDev(gray)
        luma[i], spread[i] = mean.item(), std.item()
        if previous is not None:
            diff = cv2.absdiff(gray, previous)
            mad[i] = cv2.mean(diff)[0]
            changed[i] = np.count_nonzero(diff >= 5) / diff.size
        previous = gray

    flags = []
    def flag(kind, at, stop, **evidence):
        a = context(frames, times, at)
        b = context(frames, times, stop)
        delta = {}
        for key in ('camera', 'quality', 'tile', 'resident'):
            if a[key] != b[key]:
                delta[key] = b[key]
        flags.append({'kind': kind, 'ms': rounded(at), 'endMs': rounded(stop),
                      'durationMs': rounded(stop-at), 'telemetry': a, 'endChanges': delta, **evidence})

    durations = np.diff(np.r_[pts, end])
    dark = luma < 6
    flat = (spread < 1) & ~dark
    for kind, mask in [('dark', dark), ('flat', flat)]:
        for start, stop in runs(mask):
            flag(kind, pts[start], pts[stop] if stop < n else end,
                 frames=stop-start, minLuma=rounded(luma[start:stop].min()))
    repeated = (mad <= .25) & (changed <= .002)
    repeated[0] = False
    longest = 0
    for start, stop in runs(repeated):
        at = pts[start - 1]
        finish = pts[stop] if stop < n else end
        longest = max(longest, finish-at)
        if finish-at >= HOLD_MS and not np.all((dark | flat)[start-1:stop]):
            speed = (frames[nearest(times, at)].get('pose') or {}).get('speedKmh')
            kind = 'stillAtRest' if speed is not None and abs(speed) < 1 else 'freezeCandidate'
            flag(kind, at, finish, frames=stop-start+1, maxMad=rounded(max(mad[start:stop])))
    cut_threshold = min(45., max(18., 5 * float(np.median(mad[1:]))))
    for i in np.flatnonzero((mad >= cut_threshold) & (changed > .30)):
        flag('jump', pts[i-1], pts[i], mad=rounded(mad[i]), changedFraction=rounded(changed[i]))
    for kind, timeline, gaps in [('videoGap', pts, durations), ('telemetryGap', times, np.diff(times))]:
        if not len(gaps):
            continue
        for i in np.flatnonzero(gaps > max(100, np.median(gaps) * 3)):
            if timeline[i] < end and timeline[i] + gaps[i] > 0:
                flag(kind, timeline[i], timeline[i]+gaps[i])
    if times[0] - pts[0] > 100:
        flag('missingStartTelemetry', pts[0], times[0])
    if pts[0] - times[0] > 100:
        flag('missingStartVideo', times[0], pts[0])
    if end - times[-1] > 100:
        flag('missingEndTelemetry', times[-1], end)
    if times[-1] - end > 100:
        flag('missingEndVideo', end, times[-1])
    flags.sort(key=lambda f: f['ms'])
    title = f'{path.stem}   /   {n} frames   /   {(end-pts[0])/1000:.2f} s'
    contact = output / (path.stem + '.jpg')
    sheet(contact, title, sample, pictures, pts, frames, times)
    sheets = [contact.relative_to(path.parent).as_posix()]
    if flags:
        # Decode actual adjacent frames for up to four different events. This
        # avoids seeking to a nearby keyframe, which can hide single-frame cuts.
        windows, seen = [], []
        for event in sorted(flags, key=lambda e: -e['durationMs']):
            if event['kind'] in seen:
                continue
            seen.append(event['kind'])
            i = nearest(pts, event['endMs'] if event['kind'] == 'jump' else event['ms'])
            windows.extend([max(0, i-1), i, min(n-1, i+1)])
            if len(windows) == 12:
                break
        side = {i: bgr for i, bgr in enumerate(decode(path, n, height)) if i in windows}
        detail = output / (path.stem + '-events.jpg')
        sheet(detail, path.stem + '   /   Adjacent frames at review flags', windows,
              [side[i] for i in windows], pts, frames, times, seen)
        sheets.append(detail.relative_to(path.parent).as_posix())
    return {
        'file': path.name, 'size': [stream['width'], stream['height']], 'codec': stream['codec_name'],
        'frames': n, 'startMs': rounded(pts[0]), 'endMs': rounded(end), 'telemetryFrames': len(times),
        'telemetryOffsetMs': offset, 'maxVideoGapMs': rounded(max(durations)),
        'maxTelemetryGapMs': rounded(np.diff(times).max(initial=0)),
        'repeatedFrames': int(repeated.sum()), 'longestHoldMs': rounded(longest),
        'minLuma': rounded(min(luma)), 'medianLuma': rounded(np.median(luma)),
        'medianMad': rounded(np.median(mad[1:])), 'maxMad': rounded(max(mad)),
        'cutThreshold': rounded(cut_threshold), 'sheets': sheets,
        'flagCounts': dict(Counter(f['kind'] for f in flags)), 'flags': flags,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    parser.add_argument('--extension', choices=['mp4', 'webm'],
                        help='Default uses MP4 when present, otherwise the WebM source')
    args = parser.parse_args()
    folder = args.directory
    if not folder.is_dir():
        parser.error('Expected a directory of paired MP4 and JSON files')
    output = folder / 'temporal'
    output.mkdir(exist_ok=True)
    cv2.setNumThreads(1)
    clips, errors, unpaired = [], [], []
    videos = {}
    for suffix in ([args.extension] if args.extension else ['webm', 'mp4']):
        for video in folder.glob('*.' + suffix):
            videos[video.stem] = video
    for video in sorted(videos.values()):
        if not video.with_suffix('.json').is_file():
            unpaired.append(video.name)
            continue
        try:
            clip = review(video, output)
            clips.append(clip)
            print(video.name, clip['frames'], 'decoded', clip['flagCounts'], flush=True)
        except Exception as exc:
            errors.append({'file': video.name, 'error': str(exc)})
            print(video.name, exc, flush=True)
    report = {
        'method': 'FFmpeg presentation frames, central 80% of 416 px wide images, 8-bit luma. '
                  'Matched to nearest frame.ms after subtracting telemetryOffsetMs. Flags need visual review.',
        'criteria': {
            'repeat': 'Mean absolute change <= 0.25 and <= 0.2% pixels changed by 5 or more, held >= 200 ms',
            'dark': 'Mean luma < 6', 'flat': 'Luma SD < 1',
            'jump': 'MAD >= 5x median, threshold clamped to 18..45, over 30% pixels changed by 5 or more',
            'gap': 'Interval > 100 ms and > 3x median interval',
        },
        'decodedFrames': sum(c['frames'] for c in clips), 'reviewedClips': len(clips),
        'flagCounts': dict(Counter(f['kind'] for c in clips for f in c['flags'])),
        'clips': clips, 'unpaired': unpaired, 'errors': errors,
    }
    (folder / 'temporal.json').write_text(json.dumps(report, indent=2, allow_nan=False) + '\n', encoding='utf8')
    print(f"{len(clips)} reviewed, {len(errors)} errors, {len(unpaired)} unpaired")
    if errors or not clips:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
