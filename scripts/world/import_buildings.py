"""Crop a local Microsoft or Overture building extract without network access.

Supports Microsoft's .csv.gz tile, GeoJSON FeatureCollection, newline-delimited
GeoJSON (both optionally gzipped) and WKB GeoParquet via PyArrow and Shapely.
Supply --license for Overture unless the selected records carry explicit terms.
Use --expected-sha256 to check the complete source against a published digest.
"""
import argparse
import gzip
import json
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
from urllib.parse import urlsplit

if __package__:
    from .fetch_buildings import BOUNDS, LICENSES, _publish, digest, intersects, keys
else:
    from fetch_buildings import BOUNDS, LICENSES, _publish, digest, intersects, keys


SOURCES = {
    "microsoft": ("Microsoft Global ML Building Footprints", "https://github.com/microsoft/GlobalMLBuildingFootprints"),
    "overture": ("Overture Maps Buildings", "https://overturemaps.org/"),
}


def _invalid_number(value):
    raise ValueError(f"Invalid JSON number {value}")


def _check_crs(crs):
    if isinstance(crs, dict):
        ident = crs.get("id", {})
        crs = crs.get("properties", {}).get("name", f"{ident.get('authority')}:{ident.get('code')}")
    if str(crs).upper() not in {"EPSG:4326", "OGC:CRS84", "URN:OGC:DEF:CRS:EPSG::4326",
                               "URN:OGC:DEF:CRS:OGC:1.3:CRS84"}:
        raise ValueError("Expected WGS84 longitude/latitude coordinates")


def _collection(stream):
    """Decode one complete feature at a time, including pretty-printed JSON."""
    decoder = json.JSONDecoder(parse_constant=_invalid_number)
    buf, pos = "", 0

    def refill():
        nonlocal buf, pos
        chunk = stream.read(1 << 18)
        buf, pos = buf[pos:] + chunk, 0
        return bool(chunk)

    def peek():
        nonlocal pos
        while True:
            while pos < len(buf) and buf[pos] in " \r\n\t":
                pos += 1
            if pos < len(buf):
                return buf[pos]
            if not refill():
                return ""

    def expect(token):
        nonlocal pos
        if peek() != token:
            raise ValueError(f"Malformed or truncated GeoJSON, expected {token!r}")
        pos += 1

    def value():
        nonlocal pos
        peek()
        while True:
            try:
                item, end = decoder.raw_decode(buf, pos)
            except json.JSONDecodeError as exc:
                # Don't accumulate a whole file after a bad token early on.
                # A split escape, keyword or exponent can need up to six
                # more characters. Strings can extend to any length.
                if len(buf) - exc.pos > 6 and not exc.msg.startswith("Unterminated string"):
                    raise
                if refill():
                    continue
                raise
            if end == len(buf) and refill():
                continue
            pos = end
            return item

    expect("{")
    obj, count = {}, 0
    while True:
        key = value()
        if not isinstance(key, str) or key in obj:
            raise ValueError("Malformed or duplicate GeoJSON member")
        expect(":")
        if key == "features":
            obj[key] = True
            expect("[")
            if peek() != "]":
                while True:
                    yield value()
                    count += 1
                    if peek() == "]":
                        break
                    expect(",")
            expect("]")
        else:
            obj[key] = value()
        if peek() == "}":
            break
        expect(",")
    expect("}")
    if peek():
        raise ValueError("Trailing data after GeoJSON object")
    if "crs" in obj:
        _check_crs(obj["crs"])
    if obj.get("type") == "Feature" and "features" not in obj:
        yield obj
    elif obj.get("type") != "FeatureCollection" or "features" not in obj:
        raise ValueError("Expected a GeoJSON FeatureCollection or Feature")
    elif obj.get("numberReturned", count) != count:
        raise ValueError("GeoJSON feature count disagrees with numberReturned")


def _parquet(path, extra_columns=()):
    try:
        import pyarrow.parquet as pq
        import shapely
        from shapely.geometry import mapping
    except ImportError as exc:
        raise ImportError("GeoParquet input requires pyarrow and shapely") from exc
    with pq.ParquetFile(path) as file:
        schema = file.schema_arrow
        metadata = json.loads((schema.metadata or {}).get(b"geo", b"{}"))
        geometry = metadata.get("primary_column", "geometry")
        column = metadata.get("columns", {}).get(geometry, {})
        if geometry not in schema.names or column.get("encoding","WKB") != "WKB":
            raise ValueError("Expected a WKB geometry column")
        _check_crs(column.get("crs", "OGC:CRS84"))
        wanted = (geometry, "id", "sources", "license", "height", "num_floors", "names", "name",
                  "confidence", "class", "subtype", "roof_shape", "is_underground", *extra_columns)
        count = 0
        for batch in file.iter_batches(batch_size=4096, columns=[k for k in wanted if k in schema.names]):
            for row in batch.to_pylist():
                count += 1
                geom = shapely.from_wkb(row.pop(geometry))
                if geom is None:
                    raise ValueError(f"Missing GeoParquet geometry at row {count}")
                yield dict(type="Feature", id=row.pop("id", None),
                           geometry=mapping(geom), properties=row)
        if count != file.metadata.num_rows:
            raise ValueError("GeoParquet row count mismatch")


def _features(path):
    suffix = path.suffix.lower()
    if suffix in (".parquet", ".geoparquet"):
        yield from _parquet(path)
        return
    opener = gzip.open if suffix == ".gz" else open
    if suffix == ".gz":
        suffix = path.with_suffix("").suffix.lower()
    with opener(path, "rt", encoding="utf-8-sig") as stream:
        if suffix in (".geojson", ".json"):
            yield from _collection(stream)
        elif suffix in (".geojsonl", ".ndjson", ".jsonl", ".csv"):
            for line in stream:
                yield json.loads(line, parse_constant=_invalid_number)
        else:
            raise ValueError("Expected .csv.gz, .geojson, .geojsonl, .ndjson or .parquet")


def _license(value):
    for key, url in LICENSES.items():
        if str(value).strip().replace(" ", "-").lower() == key.lower() or str(value).rstrip("/") == url.rstrip("/"):
            return key
    raise ValueError(f"Unknown license {value!r}. Supported licenses include {', '.join(LICENSES)}")


def _overture(props, declared, licenses, contributors):
    # Arrow timestamps in nested sources are not JSON values. Retain just the
    # attribution and upstream IDs, and normalize fields consumed by the merger.
    sources = props.get("sources") or []
    if isinstance(sources, str):
        sources = json.loads(sources)
    if not isinstance(sources, list):
        raise ValueError("Expected Overture sources array")
    row_license = props.get("license") or props.get("license_url") or props.get("licenseUrl")
    if row_license:
        licenses.add(_license(row_license))
    if not sources and not declared and not row_license:
        raise ValueError("Supply --license for Overture records without explicit licenses")
    normalized = []
    for src in sources:
        if not isinstance(src, dict):
            raise ValueError("Invalid Overture source record")
        terms = src.get("license") or src.get("license_url") or src.get("licenseUrl")
        if terms:
            licenses.add(_license(terms))
        elif not declared and not row_license:
            raise ValueError("Supply --license for Overture sources without explicit licenses")
        if src.get("dataset"):
            contributors.add(str(src["dataset"]))
        normalized.append({k:src[k] for k in ("dataset","record_id","license","license_url","licenseUrl")
                           if src.get(k) is not None})
    if sources:
        props["sources"] = normalized
    names = props.pop("names", None)
    if isinstance(names, str):
        names = json.loads(names)
    if isinstance(names, dict) and names.get("primary"):
        props["name"] = names["primary"]
    if props.get("roof_shape"):
        props["roof:shape"] = props.pop("roof_shape")


def import_buildings(path, provider, out, *, region="cuttack", snapshot=None,
                     licenses=(), source_url=None, expected_sha256=None):
    path, out = Path(path), Path(out)
    bounds = BOUNDS[region]
    if path.resolve() in (out.resolve(), Path(str(out)+".meta.json").resolve()):
        raise ValueError("Choose an output separate from the input")
    source, url = SOURCES[provider]
    url = source_url or url
    parsed = urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username is not None:
        raise ValueError("Source attribution requires a public HTTPS URL")
    declared = {_license(v) for v in ([licenses] if isinstance(licenses, str) else licenses or ())}
    terms = set(declared)
    if provider == "microsoft" and not terms:
        terms.add("CDLA-Permissive-2.0")
    key = None
    if provider == "microsoft" and path.name.lower().endswith(".csv.gz"):
        if match := re.search(r"(?<!\d)([0-3]{9})(?!\d)", path.name):
            key = match[1]
            if key not in keys(bounds):
                raise ValueError(f"Microsoft tile {key} does not cover {region}")
    stat = path.stat()
    checksum = digest(path)
    if expected_sha256 and checksum != expected_sha256.lower():
        raise ValueError("Input SHA-256 mismatch")
    out.parent.mkdir(parents=True, exist_ok=True)
    contributors, ids = set(), set()
    count = records = 0
    with NamedTemporaryFile(dir=out.parent, delete=False) as tmp:
        temporary = Path(tmp.name)
    try:
        with temporary.open("wb") as stream:
            for records, feature in enumerate(_features(path), 1):
                try:
                    if feature["type"] != "Feature":
                        raise ValueError("Expected a GeoJSON Feature")
                    if "crs" in feature:
                        _check_crs(feature["crs"])
                    if not intersects(feature["geometry"], bounds):
                        continue
                    props = feature.get("properties")
                    if props is None:
                        props = feature["properties"] = {}
                    if not isinstance(props, dict):
                        raise ValueError("Expected an object of building properties")
                    ident = feature.get("id")
                    if ident is None:
                        ident = props.get("id")
                    if ident is None:
                        ident = f"{key or 'row'}:{records}"
                    if not isinstance(ident, (str, int)) or not str(ident).strip() or str(ident) in ids:
                        raise ValueError(f"Missing or duplicate source ID {ident!r}")
                    ids.add(str(ident))
                    feature["id"] = ident
                    if provider == "overture":
                        _overture(props, declared, terms, contributors)
                    stream.write(json.dumps(feature, separators=(",",":"), allow_nan=False).encode() + b"\n")
                    count += 1
                except (KeyError, TypeError, ValueError) as exc:
                    raise ValueError(f"Invalid building at record {records}: {exc}") from exc
        if not count:
            raise ValueError(f"No building footprints intersected {region}")
        current = path.stat()
        if (stat.st_size,stat.st_mtime_ns) != (current.st_size,current.st_mtime_ns):
            raise ValueError("Input changed while reading building footprints")
        tile = dict(location="India", url=url, sha256=checksum, bytes=stat.st_size, records=records, count=count)
        if key:
            tile["quadKey"] = key
        license_entries = [dict(license=k,url=LICENSES[k]) for k in sorted(terms)]
        info = dict(provider=provider, source=source, url=url, snapshot=snapshot or "unspecified",
                    license=" AND ".join(sorted(terms)), licenseUrl=license_entries[0]["url"],
                    licenses=license_entries, contributors=sorted(contributors), inputSha256=checksum,
                    bounds=list(bounds), count=count, tiles=[tile], sha256=digest(temporary))
        _publish(temporary, out, info)
        return info
    finally:
        temporary.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--provider", choices=SOURCES, required=True)
    parser.add_argument("--region", choices=("cuttack","barabati"), default="cuttack")
    parser.add_argument("--out", type=Path)
    parser.add_argument("--snapshot", help="Source release date or version")
    parser.add_argument("--license", action="append", default=[], help="Repeat for each applicable SPDX license ID")
    parser.add_argument("--source-url", help="Public attribution URL, never fetched")
    parser.add_argument("--expected-sha256", help="Expected digest of the original file, before decompression")
    args = parser.parse_args()
    out = args.out or Path(f"data/{args.region}.buildings.geojsonl")
    info = import_buildings(args.input, args.provider, out, region=args.region, snapshot=args.snapshot,
                            licenses=args.license, source_url=args.source_url, expected_sha256=args.expected_sha256)
    print(json.dumps(info, indent=2))


if __name__ == "__main__":
    main()
