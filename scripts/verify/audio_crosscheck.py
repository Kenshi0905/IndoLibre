# SPDX-License-Identifier: AGPL-3.0-or-later
"""Cross-check suspected gameplay clicks with independent local audio decoders.

python scripts/verify/audio_crosscheck.py raw/take.webm --mp4 drives/take.mp4 --at-ms 5300 23060

The paired JSON supplies preRollMs. Event times refer to raw presentation time.
Print measurements to stdout. No playback settings or recordings are changed.
"""
import argparse
import json
from pathlib import Path
import subprocess

import numpy as np
from scipy.signal import butter, sosfilt

if __package__:
    from .audio_review import RATE, db, decode, high_band_events
else:
    from audio_review import RATE, db, decode, high_band_events


def relative_peaks(path):
    """Compare absolute high-band flags with the surrounding half second."""
    pcm, _, _, offset_ms, _ = decode(path)
    events = high_band_events(pcm, offset_ms)
    high = sosfilt(butter(6, 4500, btype="highpass", fs=RATE, output="sos"), pcm.mean(axis=1))
    for event in events:
        center = round((event["ms"] - offset_ms) * RATE / 1000)
        start, end = max(0, center - RATE // 4), min(len(high), center + RATE // 4)
        width = RATE // 200
        local = np.abs(high[start:start + (end-start) // width * width].reshape(-1, width))
        median = db(np.median(local.max(axis=1)))
        event["localMedianPeakDbfs"] = median
        event["relativePeakDb"] = round(event["peakDbfs"] - median, 3) if median is not None else None
    return events


def samples(path, codec):
    raw = subprocess.check_output([
        "ffmpeg", "-v", "error", "-nostdin", "-c:a", codec, "-threads", "1",
        "-i", str(path), "-map", "0:a:0", "-ar", str(RATE), "-ac", "2", "-f", "f32le", "pipe:1"])
    return np.frombuffer(raw, dtype="<f4").reshape(-1, 2)


def spot_checks(path, mp4, times_ms):
    """Inspect decoded channels without timestamp correction or resynthesis."""
    decoders = [(path, "opus", 0), (path, "libopus", 0)]
    if mp4:
        pre = json.loads(path.with_suffix(".json").read_bytes())["preRollMs"]
        decoders.append((mp4, "aac", pre))
    report = {"decodes": []}
    for source, codec, trim in decoders:
        pcm = samples(source, codec)
        if codec == "opus":
            ref = pcm
        if codec == "libopus":
            if pcm.shape != ref.shape:
                raise ValueError("Opus decoders returned different lengths")
            report["opusDecoderDifferenceRmsDbfs"] = db(np.sqrt(np.mean((pcm - ref) ** 2)))
        high = sosfilt(butter(6, 4500, btype="highpass", fs=RATE, output="sos"), pcm, axis=0)
        row = {"decoder": codec, "samplesPerChannel": len(pcm), "windows": []}
        for at in times_ms:
            center = round((at - trim) * RATE / 1000)
            i, j = center - RATE // 4, center + RATE // 4
            if i < 0 or j > len(pcm):
                raise ValueError(f"Window at {at} ms outside {source.name}")
            row["windows"].append({
                "centerMs": round(at - trim, 1),
                "peakDbfs": db(np.max(abs(pcm[i:j]))),
                "highBandPeakDbfs": db(np.max(abs(high[i:j]))),
                "maximumSampleStep": round(float(np.max(abs(np.diff(pcm[i:j], axis=0)))), 7),
            })
        report["decodes"].append(row)
    return report


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("recording", type=Path)
    cli.add_argument("--mp4", type=Path)
    cli.add_argument("--at-ms", nargs="+", type=float)
    args = cli.parse_args()
    result = {"file": args.recording.name, "highBandTransients": relative_peaks(args.recording)}
    if args.at_ms:
        result["decoderCheck"] = spot_checks(args.recording, args.mp4, args.at_ms)
    print(json.dumps(result, indent=2, allow_nan=False))
