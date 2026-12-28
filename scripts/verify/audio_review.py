# SPDX-License-Identifier: AGPL-3.0-or-later
"""Measure captured engine audio against the paired drive telemetry.

Run python scripts/verify/audio_review.py DIRECTORY with FFmpeg and FFprobe on PATH
or installed under the local Kdenlive bin directory on D:.
Each MP4 or source WebM needs a same-stem JSON containing frames[].ms, frames[].pose.rpm and
frames[].pose.gear. Unpaired edits such as the showcase are listed separately.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import shutil
import subprocess

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy.signal import butter, resample_poly, sosfilt

RATE = 48000
# scripts/cars/indolibre_audio.py generates two or four firings per turn.
# EngineAudio drives those exterior loops at RPM / anchor RPM.
ORDERS = {"liana": 2, "lc-gt3": 4}


def tool(name):
    local = Path(r"D:\kdenlive\bin") / f"{name}.exe"
    return str(local) if local.is_file() else shutil.which(name) or name


def decode(path):
    meta = json.loads(subprocess.check_output([
        tool("ffprobe"), "-v", "error", "-show_entries",
        "stream=index,codec_type,codec_name,channels,start_time,duration:format=start_time:"
        "packet=stream_index,pts_time,duration_time",
        "-of", "json", str(path)]))
    audio = next((s for s in meta["streams"] if s["codec_type"] == "audio"), None)
    video = next((s for s in meta["streams"] if s["codec_type"] == "video"), None)
    if not audio or not video:
        raise ValueError("Recording must contain both audio and video")
    # Preserve playback gaps in the analysis copy. Raw packet concatenation
    # can conceal missing audio by pulling the following samples forward.
    raw = subprocess.check_output([tool("ffmpeg"), "-nostdin", "-v", "error", "-xerror", "-threads", "2",
                                   "-i", str(path), "-map", "0:a:0", "-af",
                                   "asetpts=PTS-STARTPTS,aresample=48000:async=1:min_hard_comp=0.01",
                                   "-f", "f32le", "pipe:1"])
    pcm = np.frombuffer(raw, dtype="<f4").reshape(-1, audio["channels"])
    if len(pcm) < RATE // 5 or not np.isfinite(pcm).all():
        raise ValueError("Invalid or short audio")
    origin = float(meta.get("format", {}).get("start_time", 0))
    offset = 1000 * (float(audio.get("start_time", 0)) - origin)
    video_start = float(video.get("start_time", 0))
    # Browser MediaRecorder may omit durations in non-seekable WebM.
    packets = [p for p in meta.get("packets", []) if p["stream_index"] == video["index"]]
    if not packets:
        raise ValueError("No recorded video packets")
    last = max(float(p["pts_time"]) + float(p.get("duration_time", 0)) for p in packets)
    seconds = float(video.get("duration", last - video_start))
    return pcm, audio["codec_name"], seconds, offset, 1000 * (video_start - origin)


def db(value):
    return round(float(20 * np.log10(value)), 3) if value > 0 else None


def intervals(mask, first_ms, step_ms, minimum_ms):
    changes = np.flatnonzero(np.diff(np.r_[False, mask, False])).reshape(-1, 2)
    return [[round(float(first_ms + i * step_ms), 1), round(float(first_ms + j * step_ms), 1)]
            for i, j in changes if (j - i) * step_ms >= minimum_ms]


def high_band_events(pcm, offset_ms):
    # The generator has no designed partial above 5 * 4 * 8010 / 60 = 2670 Hz.
    # A click at a loop boundary can present as a short broadband impulse.
    high = sosfilt(butter(6, 4500, btype="highpass", fs=RATE, output="sos"), pcm.mean(axis=1))
    blocks = np.abs(high[:len(high) // 240 * 240].reshape(-1, 240))
    peaks = blocks.max(axis=1)
    mask = peaks > 10 ** (-50 / 20)
    mask[:10] = mask[-10:] = False
    events = []
    for i, j in np.flatnonzero(np.diff(np.r_[False, mask, False])).reshape(-1, 2):
        k = i + int(peaks[i:j].argmax())
        at = offset_ms + 5 * k + 1000 * int(blocks[k].argmax()) / RATE
        events.append({"ms": round(at, 2), "peakDbfs": db(peaks[k])})
    return events


def spectrum(pcm, offset_ms, order):
    # 100 ms Hann, 20 ms stride. Zero padding refines the peak grid to 1 Hz.
    # Downsample after computing clipping and level statistics at full rate.
    wave = resample_poly(pcm.mean(axis=1), 1, 12)
    windows = np.lib.stride_tricks.sliding_window_view(wave, 400)[::80]
    window = np.hanning(400).astype(np.float32)
    amp = np.abs(np.fft.rfft(windows * window, n=4000)) * (2 / window.sum())
    times = offset_ms + 50 + 20 * np.arange(len(amp))
    # During a crossfade the loudest partial can be twice the firing frequency
    # or just the crank. Score the generator's known partials across the whole
    # search band before consulting telemetry, preserving the raw peak too.
    candidates = np.arange(20, 651)
    scores = np.zeros((len(amp), len(candidates)), dtype=np.float32)
    for partial in sorted({1 / order, 2 / order, 1, 2, 3, 5}):
        bins = np.rint(candidates * partial).astype(int)
        valid = bins < amp.shape[1]
        scores[:, valid] += np.sqrt(amp[:, bins[valid]])
    pitch = candidates[scores.argmax(axis=1)].astype(float)
    pitch[amp[:, 15:651].max(axis=1) < 0.001] = np.nan
    return times, amp, pitch


def compare(times, pitch, ms, expected):
    valid = np.isfinite(pitch) & (times >= ms[0]) & (times <= ms[-1])
    target = np.interp(times, ms, expected)
    valid &= target >= 15
    result = {"usableWindows": int(valid.sum()), "windows": len(times),
              "rpmCorrelation": None, "estimatedLagMs": None, "lagAdjustedCorrelation": None}
    if not valid.any():
        return result, target
    error = np.abs(pitch - target) / np.maximum(target, 1)
    result.update(
        medianPitchErrorPct=round(float(100 * np.median(error[valid])), 3),
        p95PitchErrorPct=round(float(100 * np.percentile(error[valid], 95)), 3),
        pitchMismatchIntervalsMs=intervals(valid & (error > 0.15), times[0] - 10, 20, 160),
    )
    # Use the same windows at all offsets. Steady idles alone cannot identify
    # a lag. Positive lag means the sound follows the displayed RPM.
    interior = valid & (times >= ms[0] + 500) & (times <= ms[-1] - 500)
    if interior.sum() >= 50 and min(np.std(pitch[interior]), np.std(target[interior])) > 3:
        x = pitch[interior]
        lags = np.arange(-500, 501, 10)
        def correlation(lag):
            y = np.interp(times[interior] - lag, ms, expected)
            return float(np.corrcoef(x, y)[0, 1]) if np.std(y) > 0 else -1
        scores = np.array([correlation(lag) for lag in lags])
        best = int(np.argmax(scores))
        result.update(rpmCorrelation=round(correlation(0), 5),
                      estimatedLagMs=int(lags[best]),
                      lagAdjustedCorrelation=round(float(scores[best]), 5))
    return result, target


def diagram(path, car, amp, times, pitch, target, shifts, comparison):
    left, top, width, height = 70, 84, 1200, 440
    canvas = Image.new("RGB", (left + width + 30, top + height + 74), "#0a1220")
    draw = ImageDraw.Draw(canvas)
    title, label = (ImageFont.load_default(size=size) for size in (20, 15))
    draw.text((left, 14), f"{car}   /   {path.stem}", "#ffffff", font=title)
    draw.text((left, 50), "RPM target", "#58ffdb", font=label)
    draw.text((left + 112, 50), "Measured pitch", "#ffffff", font=label)
    draw.text((left + 255, 50), "Gear change", "#ffb569", font=label)
    draw.text((left + 450, 50), f"Correlation   {comparison.get('rpmCorrelation')}     "
              f"Estimated lag   {comparison.get('estimatedLagMs')} ms", "#b7c7da", font=label)
    levels = 20 * np.log10(np.maximum(amp[:, :1001].T[::-1], 1e-7))
    palette = [(9, 17, 34), (30, 49, 99), (90, 75, 162), (215, 106, 144), (255, 194, 106)]
    rgb = np.stack([np.interp(levels, [-90, -70, -50, -35, -15], band) for band in zip(*palette)], axis=2)
    canvas.paste(Image.fromarray(rgb.astype(np.uint8)).resize((width, height)), (left, top))
    def x(ms):
        return left + round(width * (ms - times[0] + 10) / (len(times) * 20))
    def y(hz):
        return top + height - round(height * hz / 1000)
    for hz in range(0, 1001, 200):
        draw.text((left - 10, y(hz)), str(hz), "#b7c7da", font=label, anchor="rm")
    draw.text((12, 50), "Hz", "#b7c7da", font=label)
    for second in range(0, int(times[-1] / 1000) + 1, 2):
        draw.text((x(1000 * second), top + height + 10), f"{second}s", "#b7c7da", font=label, anchor="mt")
    for shift in shifts:
        xx = x(shift["ms"])
        if left <= xx <= left + width:
            draw.line((xx, top, xx, top + height), "#ffb569")
            draw.text((xx + 3, top + 6), str(shift["to"]), "#ffb569", font=label)
    measured = [(x(t), y(f)) for t, f in zip(times, target) if np.isfinite(f)]
    if len(measured) >= 2:
        draw.line(measured, "#58ffdb", width=3)
    for t, f in zip(times[::3], pitch[::3]):
        if np.isfinite(f):
            draw.circle((x(t), y(f)), 1.25, "#ffffff")
    draw.text((left, top + height + 43),
              "Hann window 100 ms    /    Hop 20 ms    /    Spectral amplitude -90 to -15 dBFS",
              "#b7c7da", font=label)
    canvas.save(path.with_suffix(".spectrogram.png"))


def review(path):
    data = json.loads(path.with_suffix(".json").read_text(encoding="utf-8-sig"))
    frames = data["frames"]
    car = data.get("car") or frames[0].get("car")
    car = {"road": "liana", "gt3": "lc-gt3"}.get(car, car)
    if not car:
        car = next((name for name in ORDERS if name in path.stem), None)
    if car not in ORDERS:
        raise ValueError("No supported car identifier")
    ms = np.array([frame["ms"] for frame in frames], dtype=float) - float(data.get("telemetryOffsetMs", 0))
    rpm = np.array([frame["pose"]["rpm"] for frame in frames], dtype=float)
    gear = np.array([frame["pose"]["gear"] for frame in frames], dtype=int)
    if len(ms) < 2 or np.any(np.diff(ms) < 0) or not np.isfinite([ms, rpm]).all():
        raise ValueError("Missing, nonfinite or disordered telemetry")
    pcm, codec, seconds, offset, video_start = decode(path)
    level = np.sqrt(np.mean(pcm ** 2, dtype=np.float64))
    peak = float(np.max(np.abs(pcm)))
    n = RATE // 100
    windows = pcm[:len(pcm) // n * n].reshape(-1, n, pcm.shape[1])
    quiet = np.mean(windows ** 2, axis=(1, 2)) < 1e-6
    silence = intervals(quiet, offset, 10, 50)
    order = ORDERS[car]
    times, amp, pitch = spectrum(pcm, offset, order)
    comparison, target = compare(times, pitch, ms, rpm * order / 60)
    strongest = amp[:, 15:651].argmax(axis=1) + 15
    valid = np.isfinite(pitch) & (times >= ms[0]) & (times <= ms[-1])
    if valid.any():
        comparison["dominantPeakOffTargetPct"] = round(float(
            100 * np.mean(np.abs(strongest[valid] - target[valid]) > 0.15 * target[valid])), 2)
    target[(times < ms[0]) | (times > ms[-1])] = np.nan
    hud = np.array([frame.get("hudRpm") for frame in frames], dtype=float)
    visible = np.isfinite(hud) & (hud >= 100)
    if visible.sum() >= 2:
        comparison["hudVsPoseRpmP95"] = round(float(np.percentile(np.abs(hud[visible] - rpm[visible]), 95)), 1)
        hud_pitch, _ = compare(times, pitch, ms[visible], hud[visible] * order / 60)
        comparison["hudRpmCorrelation"] = hud_pitch["rpmCorrelation"]
        comparison["estimatedLagVsHudMs"] = hud_pitch["estimatedLagMs"]
    audio_ms = np.array([frame.get("audioMs") for frame in frames], dtype=float)
    if np.isfinite(audio_ms).all():
        drift = (audio_ms - audio_ms[0]) - (ms - ms[0])
        comparison["clockDriftP95Ms"] = round(float(np.percentile(np.abs(drift), 95)), 2)
    shifts = []
    for i in np.flatnonzero(np.diff(gear)) + 1:
        before_after = []
        for d in (-200, 200):
            nearby = pitch[np.abs(times - ms[i] - d) <= 50]
            valid = nearby[np.isfinite(nearby)]
            before_after.append(round(float(np.median(valid)), 2) if valid.size else None)
        shifts.append({"ms": round(float(ms[i]), 1), "from": int(gear[i-1]), "to": int(gear[i]),
                       "rpm": float(rpm[i]), "measuredHzAtMinusPlus200ms": before_after})
    power = (amp ** 2).sum(axis=0, dtype=np.float64)
    total = float(power[1:1801].sum())
    def share(lo, hi):
        return round(float(power[lo:hi].sum()) * 100 / total, 3) if total else None
    diagram(path, car, amp, times, pitch, target, shifts, comparison)
    return {
        "file": path.name, "car": car, "codec": codec, "channels": pcm.shape[1],
        "videoSeconds": seconds, "audioSeconds": round(len(pcm) / RATE, 4),
        "audioStartRelativeToVideoMs": round(offset - video_start, 2),
        "audioEndRelativeToVideoMs": round(offset - video_start + 1000 * (len(pcm) / RATE - seconds), 2),
        "telemetrySpanMs": [float(ms[0]), float(ms[-1])],
        "telemetryOffsetMs": float(data.get("telemetryOffsetMs", 0)),
        "rmsDbfs": db(level), "peakDbfs": db(peak),
        "fullScaleSamples": int(np.count_nonzero(np.abs(pcm) >= 1)),
        "quietIntervalsMs": silence,
        "highBandTransients": high_band_events(pcm, offset),
        "lowBand20To120HzPct": share(20, 120), "engineBand20To650HzPct": share(20, 651),
        "rpmRange": [float(rpm.min()), float(rpm.max())],
        "firingsPerRevolution": order, "pitch": comparison, "shifts": shifts,
        "spectrogram": path.with_suffix(".spectrogram.png").name,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    results, unpaired, failures = [], [], []
    paths = sorted(args.directory.glob("*.mp4"))
    paths.extend(path for path in sorted(args.directory.glob("*.webm")) if not path.with_suffix(".mp4").exists())
    for path in paths:
        if not path.with_suffix(".json").exists():
            unpaired.append(path.name)
            continue
        try:
            results.append(review(path))
        except (ValueError, TypeError, IndexError, KeyError, OSError, subprocess.CalledProcessError) as exc:
            failures.append({"file": path.name, "error": str(exc)})
    report = {
        "method": {
            "levels": "48 kHz float PCM, all channels. Full scale counts decoded samples at or beyond +/-1.",
            "quiet": "10 ms RMS below -60 dBFS for 50 ms or more, including leading and trailing silence.",
            "bands": "Proportion of spectral energy between 1 and 1800 Hz.",
            "pitch": "20-650 Hz harmonic sum over the generator's crank, second crank, firing and 2/3/5x "
                     "firing partials. Mismatch means over 15% for 160 ms. Raw peak deviations listed separately.",
            "transients": "Peaks over -50 dBFS after 4.5 kHz high pass, excluding first and last 50 ms. "
                          "These require listening and can also be caused by the recording codec.",
            "lag": "Best Pearson correlation over +/-500 ms in 10 ms steps. Positive means sound trails RPM. "
                   "Includes 30 ms engine playback smoothing. Not a hardware latency measurement.",
        },
        "clips": results, "unpaired": unpaired, "failures": failures,
    }
    (args.directory / "audio.json").write_text(json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(f"Analysed {len(results)} clips, {len(unpaired)} unpaired, {len(failures)} failed")
    if failures or not results:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
