"""Cut the encoder warmup and variable tail, retaining each driving frame's native PTS."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import shutil

from edit_showcase import CREDIT, probe, executable

# Keep a half second of headroom above the requested 20 s even when the
# encoder's last video PTS precedes the audio cut by a few frame intervals.
SECONDS = 20.5


def trim(source, folder):
    data = json.loads(source.read_bytes())
    if 'preRollMs' not in data or data.get('errors'):
        return
    movie = source.with_suffix('.webm')
    final = folder / source.with_suffix('.mp4').name
    report = folder / source.name
    if (final.exists() and report.exists() and min(final.stat().st_mtime, report.stat().st_mtime)
            >= max(source.stat().st_mtime, movie.stat().st_mtime, Path(__file__).stat().st_mtime)):
        return
    start = data['preRollMs']/1000
    if any(s['endSec'] < start+SECONDS for s in data['media']):
        raise RuntimeError(f'Record again, {movie.name} did not capture 20 complete seconds')
    pending = final.with_suffix('.pending.mp4')
    args = [executable('ffmpeg'), '-nostdin', '-y', '-xerror', '-v', 'error', '-threads', '2',
            '-i', str(movie), '-vf', f'trim=start={start}:end={start+SECONDS},setpts=PTS-{start}/TB,setsar=1',
            '-af', f'atrim=start={start}:end={start+SECONDS},asetpts=PTS-{start}/TB,aresample=48000:async=1:first_pts=0,atrim=end_sample={round(48000*SECONDS)}',
            '-enc_time_base:v', '1:1000', '-fps_mode:v', 'vfr', '-c:v', 'libx264', '-threads:v', '2',
            '-preset', 'superfast', '-crf', '17', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k',
            '-metadata', 'comment='+CREDIT, '-metadata',
            'title=IndoLibre / ' + data['route']['name'] + ' / ' + data['hour'] + ' / ' + data['car']]
    subprocess.run([*args, '-movflags', '+faststart', str(pending)], check=True)
    tracks = {s['codec_type']:s for s in probe(pending)}
    v, a = tracks['video'], tracks['audio']
    if (int(v['width']) != 1920 or int(v['height']) != 1080 or int(v['nb_frames']) < SECONDS * 5
            or abs(float(v['duration'])-SECONDS) > .3 or abs(float(a['duration'])-SECONDS) > .05):
        raise ValueError(f'Invalid video or audio in {pending}')
    pending.replace(final)
    frames = [f for f in data['frames'] if f['ms'] <= SECONDS * 1000]
    last = frames[-1]
    for key in ('summary', 'media', 'bytes', 'mime', 'preRollMs'):
        data['raw'+key[:1].upper()+key[1:]] = data.pop(key)
    data.update(telemetryOffsetMs=0, frames=frames, media={
        'frames': int(v['nb_frames']), 'videoDuration': float(v['duration']), 'audioDuration': float(a['duration']),
        'videoStart': float(v['start_time']), 'averageFps': int(v['nb_frames'])/float(v['duration']),
        'bytes':final.stat().st_size, 'videoCodec':v['codec_name'], 'audioCodec':a['codec_name']},
        longTasks=[t for t in data['longTasks'] if t['startMs'] <= last['wallMs']],
        loads=[t for t in data['loads'] if t['startMs'] <= last['wallMs']])
    report.write_text(json.dumps(data, separators=(',',':'), allow_nan=False), encoding='utf8')
    print(final.name, data['media'], flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa', type=Path)
    folder = parser.parse_args().qa or Path(os.environ['INDOLIBRE_ASSETS_DIR']) / 'qa'
    out = folder / 'drives'
    out.mkdir(exist_ok=True)
    for path in sorted((folder / 'raw').glob('*.json')):
        trim(path, out)
    notice = folder.parent / 'build/dist/world/NOTICE.txt'
    if notice.is_file():
        shutil.copyfile(notice, out/'NOTICE.txt')
