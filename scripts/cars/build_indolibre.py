"""Build local cars, or validate and install a licensed replacement GLB."""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
import shutil
import struct
import subprocess

from indolibre_audio import generate_bank
from indolibre_bodies import CARS, make_glb


def read_glb(path):
    with path.open("rb") as stream:
        magic, version, size, length, kind = struct.unpack("<4sIII4s", stream.read(20))
        if (magic, version, size, kind) != (b"glTF", 2, path.stat().st_size, b"JSON") or length > size-20:
            raise ValueError(f"Invalid GLB header in {path}")
        return json.loads(stream.read(length))


def validate(doc, car):
    if any("uri" in asset for k in ("buffers","images") for asset in doc.get(k, [])):
        raise ValueError("Use a self-contained GLB with embedded textures and buffers")
    nodes = doc["nodes"]
    def child(name, ids):
        match = [nodes[i] for i in ids if nodes[i].get("name") == name]
        if len(match) != 1 or sum(n.get("name") == name for n in nodes) != 1:
            raise ValueError(f"Expected exactly one {name} under its rig parent")
        return match[0]
    root = child("CAR", doc["scenes"][doc.get("scene",0)]["nodes"])
    for name in ("BODY","STEER"):
        part = child(name, root["children"])
        if not part.get("children") and "mesh" not in part:
            raise ValueError(f"Empty {name}")
    actual = root["extras"]
    expected = car.extras()
    for name, point in expected["wheelCentres"].items():
        hub = child(name, root["children"])
        centre = actual["wheelCentres"][name]
        corner = name[-2:]
        radius = actual["tyreRadius"][corner]
        half = actual["tyreHalfWidth"][corner]
        if (math.dist(centre,point) > .025 or math.dist(centre,hub["translation"]) > .0001 or
                abs(radius-expected["tyreRadius"][corner]) > .01 or
                abs(half-expected["tyreHalfWidth"][corner]) > .01 or abs(radius-centre[1]) > .002):
            raise ValueError(f"{name} does not fit {car.id}")
        for kind in ("RIM","TYRE"):
            mesh = child(name+"_"+kind,hub["children"])
            prims = doc["meshes"][mesh["mesh"]]["primitives"]
            if len(prims) != 1:
                raise ValueError(f"Expected one primitive in {name}_{kind}")
            if kind == "TYRE":
                acc = doc["accessors"][prims[0]["attributes"]["POSITION"]]
                for key, sign in (("min",-1),("max",1)):
                    if math.dist(acc[key],[sign*half,sign*radius,sign*radius]) > .005:
                        raise ValueError(f"Centre the {name} tyre around its local X axis")
    if abs(actual["wheelbaseM"] - car.wheelbase) > .01:
        raise ValueError("Wheelbase differs from the simulator configuration")
    for name in expected["cameras"]:
        cam = actual["cameras"][name]
        if len(cam["pos"]) != 3 or not all(map(math.isfinite, [*cam["pos"],cam["pitchDeg"]])) or not 1<cam["fov"]<179:
            raise ValueError(f"Invalid camera {name}")


def build(car, args):
    directory = args.out/car.id
    model = directory/"model"/(car.id+".glb")
    model.parent.mkdir(exist_ok=True, parents=True)
    if args.import_glb:
        if not args.credit or not args.credit.read_text(encoding="utf-8").strip():
            raise ValueError("Provide an attribution and redistribution notice with --credit")
        validate(read_glb(args.import_glb), car)
        shutil.copyfile(args.import_glb,model)
        shutil.copyfile(args.credit,directory/"model"/"CREDITS.txt")
    elif model.exists() and read_glb(model)["asset"].get("generator") != "IndoLibre":
        print(f"Preserving non-generated model {model}")
    else:
        g = make_glb(car)
        validate(g.doc, car)
        g.write(model)
        if args.meshopt:
            encoder = Path(__file__).resolve().parents[1]/"world"/"meshopt.mjs"
            subprocess.run(["node", str(encoder), str(model)], check=True)
        if not args.no_thumbs:
            try:
                from indolibre_thumbs import render
            except ImportError:
                print("Install Pillow and numpy to generate picker thumbnails.")
            else:
                render(g,directory/"thumb.webp")
    validate(read_glb(model), car)
    print(f"{car.id} validated {model} ({model.stat().st_size:,} bytes)")
    if not args.no_audio:
        audio = directory/"audio"
        manifest = audio/"manifest.json"
        if manifest.exists() and not json.loads(manifest.read_text(encoding="utf-8")).get("sourceDescription","").startswith("Procedural IndoLibre"):
            print(f"Preserving existing bank {manifest}")
        else:
            ext = generate_bank(car,audio,args.vorbis)
            print(f"Generated engine loops in {audio} ({ext})")


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--out",type=Path,default=Path("public/cars"))
    cli.add_argument("--car",choices=[c.id for c in CARS])
    cli.add_argument("--meshopt",action="store_true",help="Compress generated models via meshoptimizer")
    cli.add_argument("--no-audio",action="store_true")
    cli.add_argument("--no-thumbs",action="store_true")
    cli.add_argument("--vorbis",action="store_true",help="Require Ogg Vorbis, disallow PCM fallback")
    cli.add_argument("--import-glb",type=Path,help="Install a licensed rig in place of a generated body")
    cli.add_argument("--credit",type=Path,help="UTF-8 notice for this body")
    args = cli.parse_args()
    if args.import_glb and not args.car:
        cli.error("--import-glb needs --car")
    for car in CARS:
        if not args.car or car.id == args.car:
            build(car,args)


if __name__ == "__main__":
    main()
