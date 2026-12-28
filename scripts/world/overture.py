"""Fetch and reconcile an inventoried Cuttack Overture snapshot with the measured PBF.

The six transfers share one release. A completed layer can be reused after a
network failure. The compiler only reads a complete, checksum-verified snapshot.
"""
import argparse
from collections import Counter
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory

import shapely as shp
from shapely.geometry import shape

if __package__:
    from .fetch_buildings import digest, LICENSES
    from .fetch_dem import Elevation
    from .import_buildings import _features, _parquet, import_buildings
    from .merge_buildings import _parts, _polygon, _project_xyz, _write_rings
    from .projection import BOUNDS, ORIGIN, project
else:
    from fetch_buildings import digest, LICENSES
    from fetch_dem import Elevation
    from import_buildings import _features, _parquet, import_buildings
    from merge_buildings import _parts, _polygon, _project_xyz, _write_rings
    from projection import BOUNDS, ORIGIN, project


LAYERS = ("building", "segment", "water", "land_use", "land_cover", "place")
BOUNDS_SNWE = list(BOUNDS["cuttack"])
ATTRIBUTION = "https://docs.overturemaps.org/attribution/"
RELEASE = r"\d{4}-\d{2}-\d{2}\.\d+"
FORMAT = {"geoparquet": ".parquet", "geojson": ".geojson"}
PLACE_CATEGORIES = {
    "restaurant": "restaurant", "cafe": "cafe", "coffee_shop": "cafe", "pharmacy": "pharmacy",
    "hospital": "hospital", "school": "school", "college": "college", "university": "university",
    "hindu_temple": "place_of_worship", "temple": "place_of_worship", "church": "place_of_worship",
    "mosque": "place_of_worship", "bank": "bank", "clinic": "clinic", "fast_food_restaurant": "fast_food",
}
# Restrict derived place records to the named CDLA or CC0 sources. Foursquare
# has separate Apache notice requirements and is not redistributed here.
PLACE_SOURCES = {"meta", "microsoft", "pinmeto", "krick", "renderseo", "dac", "brightquery",
                 "birdeye", "uberall", "opentravel", "opentravel alliance", "alltheplaces"}


def rows(path, layer):
    extra = ("type", "taxonomy", "categories", "operating_status")
    stream = _parquet(path, extra) if path.suffix == ".parquet" else _features(path)
    seen = set()
    for row in stream:
        props = row.get("properties") or {}
        key = str(row.get("id") or props.get("id") or "")
        if (row.get("type") != "Feature" or not key or key in seen or not row.get("geometry")
                or props.get("type", layer) != layer):
            raise ValueError(f"Missing, duplicate or unexpected {layer} record {key!r}")
        seen.add(key)
        yield key, props, row["geometry"]
    if not seen:
        raise ValueError(f"No {layer} records in {path}")


def fetch(root, fmt="geoparquet"):
    cli = ["uvx", "overturemaps"] if shutil.which("uvx") else ["overturemaps"]
    if not shutil.which(cli[0]):
        raise RuntimeError("Install uvx or the official overturemaps CLI before fetching a snapshot")
    if fmt == "geoparquet":
        try:
            import pyarrow.parquet
        except ImportError as exc:
            raise RuntimeError("Install pyarrow to verify the result, or use --format geojson") from exc

    def latest():
        reply = subprocess.check_output([*cli, "releases", "latest"], text=True, timeout=120)
        found = re.findall(RELEASE, reply)
        if len(found) != 1:
            raise ValueError("Cannot resolve a unique Overture release")
        return found[0]

    version = latest()
    directory = root / version
    directory.mkdir(parents=True, exist_ok=True)
    index = directory / "inventory.json"
    info = dict(release=version, bounds=BOUNDS_SNWE, format=fmt, sha256={}, records={})
    if index.is_file():
        previous = json.loads(index.read_bytes())
        if all(previous[k] == info[k] for k in ("release", "bounds", "format")):
            info = previous
    s, w, n, e = BOUNDS_SNWE
    for layer in LAYERS:
        path = directory / (layer + FORMAT[fmt])
        if path.is_file() and info["sha256"].get(layer) == digest(path):
            continue
        with TemporaryDirectory(dir=directory) as tmp:
            part = Path(tmp) / path.name
            subprocess.run([*cli, "download", f"--bbox={w},{s},{e},{n}", "--stac",
                            f"--type={layer}", "-f", fmt, "-o", str(part)], check=True, timeout=1800)
            count = sum(1 for _ in rows(part, layer))
            if latest() != version:
                raise ValueError("Release changed during download. Restart with the latest snapshot.")
            info["sha256"][layer] = digest(part)
            info["records"][layer] = count
            staged = Path(tmp) / index.name
            staged.write_text(json.dumps(info, indent=2)+"\n", encoding="utf8")
            part.replace(path)
            staged.replace(index)
    return directory


def verify(directory):
    info = json.loads((directory / "inventory.json").read_bytes())
    if (not re.fullmatch(RELEASE, info["release"]) or info["bounds"] != BOUNDS_SNWE
            or set(info["sha256"]) != set(LAYERS) or set(info["records"]) != set(LAYERS)
            or info["format"] not in FORMAT):
        raise ValueError("Incomplete or incompatible six-layer Overture inventory")
    paths = {layer: directory / (layer + FORMAT[info["format"]]) for layer in LAYERS}
    for layer, path in paths.items():
        if info["records"][layer] <= 0 or digest(path) != info["sha256"][layer]:
            raise ValueError(f"Missing or changed Overture {layer} data")
    return info, paths


def crop(directory, out):
    info, paths = verify(directory)
    return import_buildings(paths["building"], "overture", out, snapshot=info["release"],
                            licenses=("ODbL-1.0", "CC-BY-4.0"), source_url=ATTRIBUTION,
                            expected_sha256=info["sha256"]["building"])


def _surface(layer, p):
    if layer == "water":
        return "water"
    for value in (p.get("class"), p.get("subtype")):
        if value in ("residential", "commercial", "industrial", "retail", "park", "grass",
                     "forest", "wood", "sand", "beach", "wetland", "crop", "urban", "barren"):
            return value
        if value in {"agriculture", "farmland"}:
            return "crop"
    return None


def _add_surfaces(graph, layer, features, dem, stats):
    # Prioritize the surveyed base. Update the mask between themes so water
    # and explicit land-use take precedence over coarser WorldCover polygons.
    existing = [f for f in graph["features"] if f["kind"] in ("water", "park")]
    if layer != "water":
        existing += graph["urbanParcels"] + graph["exclusionZones"]
    exclusions = [part for item in existing if len(item["points"]) >= 3
                  for part in _parts(shp.make_valid(shp.force_2d(_polygon(item))))]
    index = shp.STRtree(exclusions)
    for key, p, geom in features:
        surface = _surface(layer, p)
        if not surface or geom.area == 0:
            stats["unsupported"] += 1
            continue
        projected = shp.transform(shp.force_3d(geom),
            lambda x,y,z: _project_xyz(x,y,z,dem=dem), include_z=True, interleaved=False)
        area = shp.set_precision(shp.make_valid(shp.force_2d(projected)), .001)
        matches = index.query(area, predicate="intersects")
        if len(matches):
            area = shp.difference(area, shp.union_all(index.geometries[matches], grid_size=.001), grid_size=.001)
        if area.is_empty:
            stats["covered"] += 1
            continue
        for i, poly in enumerate(_parts(area)):
            if poly.area < .01:
                stats["slivers"] += 1
                continue
            f = dict(id=f"ov:{layer}:{key}:{i}", source="overture", layer=layer,
                     subtype=p.get("subtype"), name=(p.get("names") or {}).get("primary") or "")
            _write_rings(f, poly, dem)
            if surface == "water":
                f.update(kind="water", tags={"natural":"water"})
                graph["features"].append(f)
            elif surface in ("park", "forest", "wood", "grass"):
                f.update(kind="park", greenType=surface, tags={"landuse":surface})
                graph["features"].append(f)
            else:
                f.update(kind="exclusion", tags={"landuse":surface})
                graph["exclusionZones"].append(f)
            stats["addedPolygons"] += 1


def _places(graph, features, dem, stats):
    for key, p, geom in features:
        if geom.geom_type != "Point" or p.get("operating_status") in ("permanently_closed", "closed"):
            stats["inactiveOrNonPoint"] += 1
            continue
        providers = {str(src.get("dataset") or "").lower() for src in p.get("sources") or []}
        if not providers or providers - PLACE_SOURCES:
            stats["excludedProvider"] += 1
            continue
        category = (p.get("taxonomy") or p.get("categories") or {}).get("primary") or ""
        if category in PLACE_CATEGORIES:
            tags = {"amenity": PLACE_CATEGORIES[category]}
        elif category.endswith(("_store", "_shop")):
            tags = {"shop": "yes"}
        else:
            tags = {}
        point = project(geom.y, geom.x, dem.sample(geom.y, geom.x))
        graph["pointsOfInterest"].append(dict(id="ov:place:"+key, source="overture", locationType="node",
            point=[round(v,3) for v in point], name=(p.get("names") or {}).get("primary") or "",
            category=category, tags=tags))
        stats["addedPoints"] += 1


def _segments(graph, features, stats):
    # A segment can represent a subrange of an OSM way. Join only on an
    # explicit source ID. Never duplicate road length or infer motor access.
    refs, unmatched = {}, []
    for key, p, geom in features:
        if p.get("subtype") != "road" or not geom.length:
            stats["nonRoadOrEmpty"] += 1
            continue
        matched = set()
        for src in p.get("sources") or []:
            if src.get("dataset") != "OpenStreetMap":
                continue
            raw = str(src.get("record_id"))
            match = re.fullmatch(r"(?:w|way/)(\d+)(?:@\d+)?", raw)
            if match and match[1] in graph["roadWayTags"]:
                matched.add(match[1])
        if not matched:
            unmatched.append(key)
            continue
        stats["matchedSegments"] += 1
        for way in sorted(matched):
            refs.setdefault(way, []).append({"id": key, "class": p.get("class")})
    stats["unmatchedSegments"] = len(unmatched)
    graph["overtureRoadMatches"] = refs
    graph["unmatchedOvertureRoads"] = unmatched


def enrich(graph, directory, dem):
    """Extend the OSM base once, before road/water clearance of external buildings."""
    if (graph.get("overture") or graph.get("buildingMerge") or graph["origin"] != ORIGIN
            or graph["sha256"]["dem"] != dem.sha256 or graph["synthetic"] or graph["estimatedElevation"]):
        raise ValueError("Expected the original measured OSM graph and matching elevation tile")
    info, paths = verify(directory)
    s,w,n,e = graph["bounds"]
    south,west,north,east = info["bounds"]
    if not (south <= s < n <= north and west <= w < e <= east):
        raise ValueError("Overture crop does not cover this graph")
    clip = shp.box(w,s,e,n)
    audit, providers = {}, {}
    for layer in LAYERS[1:]:
        stats = Counter()
        sources = set()

        def clipped():
            for key, props, geometry in rows(paths[layer], layer):
                stats["read"] += 1
                geom = shp.force_2d(shape(geometry))
                if not geom.is_valid:
                    geom = shp.make_valid(geom)
                    stats["repaired"] += 1
                geom = shp.intersection(geom, clip)
                if geom.is_empty:
                    stats["outside"] += 1
                    continue
                sources.update(src["dataset"] for src in props.get("sources") or [] if src.get("dataset"))
                yield key, props, geom

        if layer == "segment":
            _segments(graph, clipped(), stats)
        elif layer == "place":
            _places(graph, clipped(), dem, stats)
        else:
            _add_surfaces(graph, layer, clipped(), dem, stats)
        if stats["read"] != info["records"][layer]:
            raise ValueError(f"Incomplete Overture {layer} layer")
        audit[layer], providers[layer] = dict(stats), sorted(sources)
    counts = Counter(f["kind"] for f in graph["features"] if f.get("source") == "overture")
    sha = digest(directory / "inventory.json")
    graph["overture"] = dict(**info, attributionUrl=ATTRIBUTION, inventorySha256=sha, layers=audit,
                              contributors=providers, added=dict(greenPolygons=counts["park"],
                                                                waterFeatures=counts["water"]))
    graph["sha256"]["overture"] = sha
    graph["sources"].extend([ATTRIBUTION, LICENSES["CC-BY-4.0"], LICENSES["CDLA-Permissive-2.0"], LICENSES["CC0-1.0"]])
    graph["attribution"] += (" · Overture Maps Foundation (ODbL 1.0), TomTom · © ESA WorldCover project 2020 / "
                             "Contains modified Copernicus Sentinel data (2020) processed by ESA WorldCover consortium "
                             "(CC BY 4.0). Places from selected CDLA-Permissive-2.0 and CC0 sources. "
                             "Clipped and reprojected for IndoLibre. " + ATTRIBUTION)
    return graph


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    download = commands.add_parser("fetch")
    default = Path(os.environ.get("INDOLIBRE_ASSETS_DIR", ".")) / "data" / "overture"
    download.add_argument("--out", type=Path, default=default)
    download.add_argument("--format", choices=FORMAT, default="geoparquet")
    for name in ("crop", "enrich"):
        sub = commands.add_parser(name)
        sub.add_argument("--dir", type=Path, required=True)
        sub.add_argument("--out", type=Path, required=True)
        if name == "enrich":
            sub.add_argument("--graph", type=Path, required=True)
            sub.add_argument("--dem", type=Path, required=True)
    args = parser.parse_args()
    if args.action == "fetch":
        print(fetch(args.out, args.format))
    elif args.action == "crop":
        print(json.dumps(crop(args.dir, args.out)))
    else:
        if args.out.resolve() in {args.graph.resolve(), args.dem.resolve()}:
            parser.error("Use a separate candidate graph")
        result = enrich(json.loads(args.graph.read_bytes()), args.dir, Elevation(args.dem))
        args.out.write_bytes(json.dumps(result, separators=(",",":"), allow_nan=False).encode())
        print(json.dumps(result["overture"]))
