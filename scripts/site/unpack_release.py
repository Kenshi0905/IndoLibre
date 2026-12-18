"""Verify and join the checked-in Cuttack release using only Python 3."""
import argparse
import hashlib
import json
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
RELEASE = ROOT / "releases" / "cuttack"
NAME = "IndoLibre-Cuttack.zip"


def append_file(source, digest, target=None):
    part = hashlib.sha256()
    with source.open("rb") as f:
        while block := f.read(1024 * 1024):
            digest.update(block)
            part.update(block)
            if target is not None:
                target.write(block)
    return part.hexdigest()


def assemble():
    spec = json.loads((RELEASE / "manifest.json").read_bytes())
    archive = ROOT / NAME
    digest = hashlib.sha256()
    if archive.exists():
        if append_file(archive, digest) != spec["sha256"]:
            raise ValueError(f"Move the existing {archive} aside before restoring the release")
        return archive
    with NamedTemporaryFile(dir=ROOT, delete=False) as output:
        temporary = Path(output.name)
    try:
        with temporary.open("wb") as output:
            for number, part in enumerate(spec["parts"], 1):
                path = RELEASE / f"{NAME}.{number:03d}"
                if path.name != part["file"] or path.stat().st_size != part["bytes"]:
                    raise ValueError(f"Incorrect release part or size for {path}")
                if append_file(path, digest, output) != part["sha256"]:
                    raise ValueError(f"SHA-256 mismatch for {path}")
        if temporary.stat().st_size != spec["bytes"] or digest.hexdigest() != spec["sha256"]:
            raise ValueError("Combined release did not match the manifest")
        temporary.replace(archive)
        return archive
    finally:
        temporary.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--extract", action="store_true", help="Unpack into a new IndoLibre-Cuttack folder")
    parser.add_argument("--map-inputs", action="store_true", help="Restore missing OSM and DEM inputs under data/")
    options = parser.parse_args()
    archive = assemble()
    print("Verified", archive)
    if options.map_inputs:
        (ROOT / "data").mkdir(exist_ok=True)
        with ZipFile(archive) as z:
            for name in ("data/N20E085.hgt", "data/barabati.osm.json", "data/cuttack.osm.json"):
                target = ROOT / name
                if target.exists():
                    print("Keeping existing", target)
                    continue
                data = z.read(name)
                with target.open("xb") as output:
                    output.write(data)
                print("Restored", target)
    if options.extract:
        dest = archive.with_suffix("")
        if dest.exists():
            raise SystemExit(f"Refusing to overwrite {dest}. Move it aside or use its existing files.")
        with ZipFile(archive) as z:
            for item in z.infolist():
                if not (dest / item.filename).resolve().is_relative_to(dest):
                    raise ValueError(f"Unsafe release path {item.filename}")
            dest.mkdir()
            z.extractall(dest)
        print("Extracted", dest)


if __name__ == "__main__":
    main()
