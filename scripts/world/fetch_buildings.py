"""Fetch Microsoft's published building tiles and stream a reproducible WGS84 crop.

Each .csv.gz contains newline-delimited GeoJSON. All records in every overlapping
zoom-9 tile are checked before either output file is published. The merger clips
the actual rings, including buildings that straddle the boundary.
"""
import argparse
import csv
import gzip
import hashlib
from http.client import HTTPException
import json
import math
import os
from pathlib import Path
import shutil
import tempfile
import time
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
import zlib

if __package__:
    from .projection import BOUNDS
else:
    from projection import BOUNDS

SNAPSHOT = "2026-11-12"
INDEX = f"https://bfppub.blob.core.windows.net/%24web/{SNAPSHOT}/dataset-links.csv"
HOSTS = {"bfppub.blob.core.windows.net", "bfppub.z5.web.core.windows.net",
         "minedbuildings.z5.web.core.windows.net",
         "minedbuildings.blob.core.windows.net"}
LICENSES = {
    "CDLA-Permissive-2.0": "https://cdla.dev/permissive-2-0/",
    "ODbL-1.0": "https://opendatacommons.org/licenses/odbl/1-0/",
    "CC-BY-4.0": "https://creativecommons.org/licenses/by/4.0/",
    "CC0-1.0": "https://creativecommons.org/publicdomain/zero/1.0/",
}


def digest(path):
    with Path(path).open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def keys(bounds):
    s, w, n, e = bounds
    if not (-85 < s < n < 85 and -180 <= w < e < 180):
        raise ValueError("Invalid geographic bounds")
    def tile_y(lat):
        return math.floor(256*(1 - math.asinh(math.tan(math.radians(lat)))/math.pi))
    for y in range(tile_y(n), tile_y(s)+1):
        for x in range(math.floor((180+w)*512/360), math.floor((180+e)*512/360)+1):
            yield "".join(str(((x >> bit) & 1) + 2*((y >> bit) & 1)) for bit in reversed(range(9)))


def validate_url(url):
    parsed = urlsplit(url)
    if (parsed.scheme != "https" or parsed.hostname not in HOSTS
            or parsed.username is not None or parsed.password is not None
            or parsed.port not in (None, 443)):
        raise ValueError("Expected an HTTPS Microsoft building-data URL")
    return url


def download(url, dest, read=None):
    """Publish only a complete response validated by the catalogue or tile reader."""
    dest.parent.mkdir(exist_ok=True, parents=True)
    req = Request(validate_url(url), headers={"User-Agent":"IndoLibre/2.0 offline building importer"})
    for attempt in range(4):
        with tempfile.NamedTemporaryFile(dir=dest.parent, suffix=".part", delete=False) as stream:
            tmp = Path(stream.name)
        try:
            with urlopen(req, timeout=120) as response, tmp.open("wb") as out:
                validate_url(response.geturl())
                if response.status != 200:
                    raise OSError(f"Incomplete response {response.status}")
                size = response.headers.get("Content-Length")
                shutil.copyfileobj(response, out, length=1024*1024)
                if not out.tell() or (size and out.tell() != int(size)):
                    raise OSError("Empty or partial download")
            try:
                result = read(tmp) if read else dest
            except (ValueError, csv.Error) as exc:
                raise OSError(f"Invalid {dest.name}: {exc}") from exc
            os.replace(tmp, dest)
            return result
        except (OSError, HTTPException, EOFError, zlib.error):
            if attempt == 3:
                raise
            time.sleep(2**attempt)
        finally:
            tmp.unlink(missing_ok=True)


def _cached(url, path, read, offline):
    if offline:
        return read(path)
    if path.is_file():
        try:
            return read(path)
        except (ValueError, csv.Error, gzip.BadGzipFile, EOFError, zlib.error) as exc:
            print(f"Invalid cached {path.name} ({exc}), retrying from source", flush=True)
    return download(url, path, read)


def lookup(index, bounds):
    wanted, found = set(keys(bounds)), {}
    with Path(index).open(encoding="utf-8-sig", newline="") as f:
        for row in csv.DictReader(f):
            fields = {k.lower().strip(): (v or "").strip() for k, v in row.items() if k}
            key = fields.get("quadkey", "").zfill(9)
            if fields.get("location","").lower() == "india" and key in wanted:
                url = validate_url(fields.get("url", ""))
                if key in found and found[key] != url:
                    raise ValueError(f"Duplicate conflicting catalogue entries for India tile {key}")
                found[key] = url
    if missing := wanted - found.keys():
        raise ValueError(f"Missing India building tiles {sorted(missing)}")
    return sorted(found.items())


def intersects(geom, bounds):
    s,w,n,e = bounds
    if geom["type"] not in ("Polygon", "MultiPolygon"):
        raise ValueError(f"Unexpected geometry {geom['type']}")
    parts = geom["coordinates"]
    if not parts:
        raise ValueError("Empty footprint")
    hit = False
    for rings in [parts] if geom["type"] == "Polygon" else parts:
        if not rings:
            raise ValueError("Missing outer ring")
        for i, ring in enumerate(rings):
            if len(ring) < 4 or ring[0] != ring[-1]:
                raise ValueError("Incomplete footprint ring")
            if any(len(p) not in (2,3) or any(isinstance(v, bool) or not math.isfinite(v)
                                              for v in p) for p in ring):
                raise ValueError("Invalid footprint coordinates")
            xs, ys = zip(*(xy[:2] for xy in ring))
            if not all(-180 <= x <= 180 for x in xs) or not all(-90 <= y <= 90 for y in ys):
                raise ValueError("Invalid footprint coordinates")
            if i == 0:
                hit |= max(xs) >= w and min(xs) <= e and max(ys) >= s and min(ys) <= n
    return hit


def _read_tile(src, key, bounds, dst, offset):
    # A failed stream can already have written valid rows before reaching the
    # corrupt block or CRC. Retry this tile without duplicating those rows.
    dst.seek(offset)
    dst.truncate()
    count = records = 0
    with gzip.open(src, "rb") as rows:
        for records, row in enumerate(rows, 1):
            try:
                feature = json.loads(row)
                if feature["type"] != "Feature":
                    raise ValueError("Expected a GeoJSON Feature")
                if not intersects(feature["geometry"], bounds):
                    continue
                feature["id"] = f"{key}:{records}"
                dst.write(json.dumps(feature, separators=(",",":"), allow_nan=False).encode() + b"\n")
                count += 1
            except (KeyError, TypeError, ValueError) as exc:
                raise ValueError(f"Invalid feature at {key} line {records}: {exc}") from exc
    if not count:
        raise ValueError(f"No footprints intersected the requested bounds in India tile {key}")
    return count, records


def _publish(temporary, out, info):
    """Replace each file atomically, restoring the old sidecar if publishing fails.

    Readers also verify the SHA-256 so a crash between renames fails closed.
    """
    meta = Path(str(out) + ".meta.json")
    with tempfile.TemporaryDirectory(dir=out.parent) as tmp:
        staging, backup = Path(tmp) / "new.json", Path(tmp) / "old.json"
        staging.write_text(json.dumps(info, indent=2)+"\n", encoding="utf-8", newline="\n")
        if meta.exists():
            shutil.copyfile(meta, backup)
        staging.replace(meta)
        try:
            temporary.replace(out)
        except BaseException:
            if backup.exists():
                backup.replace(meta)
            else:
                meta.unlink(missing_ok=True)
            raise


def crop(index, cache, bounds, out, *, offline=False, snapshot=SNAPSHOT, index_url=INDEX):
    out.parent.mkdir(exist_ok=True, parents=True)
    entries = _cached(index_url, index, lambda path: lookup(path, bounds), offline)
    tiles = []
    with tempfile.NamedTemporaryFile(dir=out.parent, delete=False) as stream:
        temporary = Path(stream.name)
    try:
        with temporary.open("wb") as dst:
            for key, url in entries:
                src = cache / f"India-{key}.csv.gz"
                print(f"Reading {src.name}", flush=True)
                offset = dst.tell()
                count, records = _cached(url, src, lambda path: _read_tile(path, key, bounds, dst, offset), offline)
                tiles.append(dict(location="India", quadKey=key, url=url, sha256=digest(src),
                                  bytes=src.stat().st_size, records=records, count=count))
        info = dict(provider="microsoft", source="Microsoft Global ML Building Footprints",
                    license="CDLA-Permissive-2.0", licenseUrl=LICENSES["CDLA-Permissive-2.0"],
                    url=index_url, snapshot=snapshot, indexSha256=digest(index),
                    bounds=list(bounds), count=sum(t["count"] for t in tiles), tiles=tiles,
                    sha256=digest(temporary))
        _publish(temporary, out, info)
        return info
    finally:
        temporary.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=Path("data/buildings") / SNAPSHOT)
    parser.add_argument("--region", choices=("cuttack","barabati"), default="cuttack")
    parser.add_argument("--out", type=Path)
    parser.add_argument("--offline", action="store_true", help="Use the pinned index and India-<quadkey>.csv.gz in --cache")
    parser.add_argument("--index-only", action="store_true")
    args = parser.parse_args()
    index = args.cache / "dataset-links.csv"
    bounds = BOUNDS[args.region]
    if args.index_only:
        print(_cached(INDEX, index, lambda path: lookup(path, bounds), args.offline))
        return
    out = args.out or Path(f"data/{args.region}.buildings.geojsonl")
    info = crop(index, args.cache, bounds, out, offline=args.offline)
    print(json.dumps(info, indent=2))


if __name__ == "__main__":
    main()
