"""Generate CC0 loop banks for LibreCorsa's native CarAudio engine."""
from __future__ import annotations

from array import array
from ctypes import CDLL, Structure, byref, c_char_p, c_int, c_int64, c_short, c_void_p, POINTER
from ctypes.util import find_library
import json
from math import sin, sqrt, tau
import os
from pathlib import Path
import sys
import wave

RATE, SECONDS = 48000, 2


def vorbis_writer():
    """Prefer python-soundfile, then system libsndfile. PCM works in Web Audio too."""
    try:
        import soundfile
    except ImportError:
        pass
    else:
        def write(path, samples):
            with soundfile.SoundFile(str(path), mode="w", samplerate=RATE, channels=1,
                                     format="OGG", subtype="VORBIS") as stream:
                stream.buffer_write(samples, dtype="int16")
        return write

    name = os.environ.get("INDOLIBRE_SNDFILE") or find_library("sndfile")
    if not name:
        return None

    class Info(Structure):
        _fields_ = [("frames", c_int64), ("rate", c_int), ("channels", c_int),
                    ("format", c_int), ("sections", c_int), ("seekable", c_int)]
    lib = CDLL(name)
    lib.sf_open.argtypes = [c_char_p, c_int, POINTER(Info)]
    lib.sf_open.restype = c_void_p
    lib.sf_writef_short.argtypes = [c_void_p, POINTER(c_short), c_int64]
    lib.sf_writef_short.restype = c_int64
    lib.sf_close.argtypes = [c_void_p]

    def write(path, samples):
        # SF_FORMAT_OGG | SF_FORMAT_VORBIS, SFM_WRITE (sndfile.h).
        info = Info(0, RATE, 1, 0x200060, 0, 0)
        stream = lib.sf_open(os.fsencode(path), 0x20, byref(info))
        if not stream:
            raise OSError(f"Cannot write Ogg Vorbis to {path}")
        try:
            n = lib.sf_writef_short(stream, (c_short*len(samples)).from_buffer(samples), len(samples))
            if n != len(samples):
                raise OSError(f"Short audio write to {path}")
        finally:
            if lib.sf_close(stream):
                raise OSError(f"Failed to close {path}")
    return write


def pcm(path, samples):
    if sys.byteorder != "little":
        samples.byteswap()
    with wave.open(str(path), "wb") as stream:
        stream.setparams((1, 2, RATE, len(samples), "NONE", "PCM"))
        stream.writeframes(samples.tobytes())


def loop(car, rpm, loaded, inside):
    # An integer number of crankshaft turns and modulation cycles avoids clicks.
    turns = round(rpm * SECONDS / 60)
    firings = 4 if car.gt else 2
    bright = (.64 if inside else 1.) * (1. if loaded else .56)
    level = (.161 if loaded else .093) * (.86 if inside else 1.)
    phase = tau / (RATE * SECONDS)
    tone = array("d")
    for i in range(RATE*SECONDS):
        t = i*phase
        crank = turns*t + .024*sin(9*t) + .017*sin(5*t)
        beat = firings*crank
        bass = .42*sin(crank) + .23*sin(2*crank+.4)
        upper = .48*sin(2*beat+.36) + .31*sin(3*beat+.81) + .13*sin(5*beat+.17)
        tone.append((bass + sin(beat) + bright*upper) * (1+.09*sin(13*t)+.05*sin(7*t)))
    scale = 32767*level / sqrt(sum(v*v for v in tone)/len(tone))
    return array("h", (round(v*scale) for v in tone)), level, turns*60//SECONDS


def generate_bank(car, folder: Path, require_vorbis=False):
    write = vorbis_writer()
    if not write and require_vorbis:
        raise RuntimeError("Install soundfile or set INDOLIBRE_SNDFILE to the libsndfile path")
    ext = "ogg" if write else "wav"
    folder.mkdir(parents=True, exist_ok=True)
    bank = {
        "sourceDescription": "Procedural IndoLibre engine tones, CC0-1.0",
        "sampleRate": RATE, "loopSeconds": SECONDS, "engine": {"ext": [], "int": []},
        "turbo": [], "transmission": [], "oneshots": [],
        "silentEvents": ["gear_up", "gear_down", "backfire_ext", "backfire_int", "limiter"],
        "throttleCurve": {"ext": [[0,0],[.35,.55],[1,1]], "int": [[0,0],[.35,.5],[1,1]]},
        "shift": {"style":"sequential"} if car.gt else {"style":"manual", "clutchS":.28},
    }
    anchors = (car.idle, 3360 if car.gt else 2160, 5400 if car.gt else 4260, car.limiter+20)
    for view in ("ext", "int"):
        for layer in ("on", "off"):
            for target in anchors:
                samples, rms, rpm = loop(car, target, layer == "on", view == "int")
                file = f"il_{view}_{layer}_{rpm}.{ext}"
                (write or pcm)(folder / file, samples)
                bank["engine"][view].append({"file": file, "rpm": rpm, "rms": rms, "layer": layer, "channels": 1})
    (folder/"manifest.json").write_text(json.dumps(bank, indent=2)+"\n", encoding="utf-8")
    return ext
