"""Package a private local build. No raw downloads, credentials, dependency trees or Git metadata."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
from source import ROOT, paths
import json

if __name__ == "__main__":
    output = ROOT / "IndoLibre-Project.zip"
    dist = ROOT / "dist"
    with ZipFile(output, "w", compression=ZIP_DEFLATED, compresslevel=6) as z:
        for p in paths():
            z.write(p, p.relative_to(ROOT).as_posix())
        # Only include known compiler outputs. Never walk the whole workspace or deployment folder.
        def write(filename):
            z.write(dist / filename, "dist/"+filename)
        for name in ("index.html", "sw.js", "offline-manifest.json", "source.zip", "_next/static/sim.js",
                     "_next/static/sim.css", "_next/static/drive.js", "world/index.json", "tracks/index.json"):
            write(name)
        for m in json.loads((dist/"world/index.json").read_text(encoding="utf8")):
            prefix = "world/"+m["id"]+"/"
            write(prefix+"world_manifest.json")
            write(prefix+"road_graph.json")
            manifest = json.loads((dist/(prefix+"world_manifest.json")).read_text(encoding="utf8"))
            for tile in manifest["tiles"].values():
                for key in ["collider", "lod0", "lod1"]:
                    write(prefix+tile[key])
        for c in json.loads((dist/"tracks/index.json").read_text(encoding="utf8")):
            prefix = "tracks/"+c["id"]+"/"
            for filename in ["track_data.json", "circuit.json", c["id"]+".glb", "rivals.json"]:
                if (dist/(prefix+filename)).is_file():
                    write(prefix+filename)
        for car in ("liana", "lc-gt3"):
            for f in sorted((dist/"cars"/car).rglob("*")):
                if f.is_file() and not f.is_symlink() and f.suffix in {".ogg",".wav",".webp",".json",".glb",".txt"}:
                    write(f.relative_to(dist).as_posix())
    with ZipFile(output) as z:
        if z.testzip():
            raise ValueError("Bad project archive")
        print(output.name, output.stat().st_size, "bytes,", len(z.namelist()), "files")
