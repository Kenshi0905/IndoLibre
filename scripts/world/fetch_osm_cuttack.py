"""Download an Overpass snapshot or read a local OpenStreetMap extract."""

import argparse
import hashlib
import json
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

if __package__:
    from .projection import BOUNDS
else:
    from projection import BOUNDS

ENDPOINT = "https://overpass-api.de/api/interpreter"
ARCHIVE = ("https://raw.githubusercontent.com/Almas0596/FLOOD-GIS/"
           "4cefa2a6e42a0ba9352267ae1b8cf4e28db41c30/data/roads_3.js")
ARCHIVE_DIGEST = "da02d5a4e8311c474c78fb2f56acea10b3bcfa9937ef7d588d0fe34ed201df52"


def fetch_archived_roads(path):
    """Read the JSON payload of a pinned QGIS export as inert data."""
    with urlopen(ARCHIVE, timeout=90) as response:
        source = response.read(1_300_000).strip()
    payload = source.removeprefix(b"var json_roads_3 = ").rstrip(b";") + b"\n"
    if hashlib.sha256(payload).hexdigest() != ARCHIVE_DIGEST:
        raise ValueError("Unexpected contents of the archived road layer")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(payload)
    print(f"{ARCHIVE_DIGEST}  {path}")


def query(bounds, date=None):
    box = ",".join(map(str, bounds))
    time_filter = f'[date:"{date}"]' if date else ""
    return f"""[out:json][timeout:240]{time_filter}[bbox:{box}];
(
  way[highway];
  wr[building];
  wr[natural=water];
  wr[waterway~"^(riverbank|river|canal)$"];
  wr[leisure~"^(park|pitch|garden|stadium|common|recreation_ground)$"];
  wr[landuse~"^(grass|meadow|recreation_ground|reservoir|basin)$"];
  way[man_made=embankment];
  node[natural=tree];
);
out geom qt;
"""


def fetch(path, bounds, endpoint=ENDPOINT, date=None):
    request = Request(endpoint, data=urlencode({"data": query(bounds, date)}).encode(),
                      headers={"User-Agent": "IndoLibre/1.0 (offline city compiler)"})
    with urlopen(request, timeout=300) as response:
        snapshot = response.read()
    parsed = json.loads(snapshot)
    if parsed.get("remark") or not parsed.get("elements"):
        raise ValueError(parsed.get("remark", "No map elements returned"))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(snapshot)
    print(f"{hashlib.sha256(snapshot).hexdigest()}  {path}")


def _rings(parts):
    """Join unordered, potentially reversed ways in a multipolygon outer ring."""
    parts = [p for p in parts if len(p) > 1]
    while parts:
        chain = parts.pop()[:]
        while chain[-1][1:] != chain[0][1:]:
            for i, piece in enumerate(parts):
                if chain[-1][1:] == piece[0][1:]:
                    chain.extend(piece[1:])
                elif chain[-1][1:] == piece[-1][1:]:
                    chain.extend(piece[-2::-1])
                else:
                    continue
                parts.pop(i)
                break
            else:
                break
        if len(chain) >= 4 and chain[-1][1:] == chain[0][1:]:
            yield chain


def _json_elements(path):
    data = json.loads(path.read_bytes())
    if data.get("remark"):
        raise ValueError(data["remark"])
    elements = data["elements"]
    nodes = {obj["id"]: obj for obj in elements if obj["type"] == "node"}
    ways = {obj["id"]: obj for obj in elements if obj["type"] == "way"}

    def points(way):
        refs = way.get("nodes")
        coords = way.get("geometry")
        if not coords:
            coords = [nodes.get(ref) for ref in refs or []]
        if not all(coords):
            return []  # Do not bridge a gap in a partial extract.
        return [(str(refs[i]) if refs else "", p["lat"], p["lon"]) for i, p in enumerate(coords)]

    for elem in elements:
        tags = elem.get("tags", {})
        if not tags:
            continue
        kind, ident = elem["type"], str(elem["id"])
        if kind == "node" and tags.get("natural") == "tree":
            yield "n" + ident, tags, [(ident, elem["lat"], elem["lon"])]
        elif kind == "way":
            yield ident, tags, points(elem)
        elif kind == "relation" and tags.get("type") == "multipolygon":
            parts = [points(m if "geometry" in m else ways.get(m["ref"], {}))
                     for m in elem.get("members", [])
                     if m["type"] == "way" and m.get("role", "") in {"outer", ""}]
            for ix, ring in enumerate(_rings(parts)):
                yield f"r{ident}-{ix}", tags, ring


def _road_geojson(path):
    """Import WGS84 road linework with OSM way IDs but no original node table."""
    refs = {}
    for row in json.loads(path.read_bytes())["features"]:
        props = row["properties"]
        geom = row["geometry"]
        if not geom or geom["type"] not in {"LineString", "MultiLineString"}:
            continue
        lines = geom["coordinates"] if geom["type"] == "MultiLineString" else [geom["coordinates"]]
        way = str(props["osm_id"])
        tags = {k: str(v) for k, v in props.items() if v is not None}
        tags["highway"] = props.get("highway") or props.get("type") or "road"
        for key in ("bridge", "oneway"):
            if props.get(key) in (0, 1):
                tags[key] = "yes" if props[key] else "no"
        for i, line in enumerate(lines):
            points = [(refs.setdefault((lat, lon), str(len(refs) + 1)), lat, lon)
                      for lon, lat, *_ in line]
            yield way if len(lines) == 1 else f"{way}:{i}", tags, points


def _pbf_elements(path):
    try:
        import osmium
    except ImportError as exc:
        raise RuntimeError("Run with uv run --with osmium scripts/world/road_graph.py ...") from exc

    def points(refs):
        if not all(n.location.valid() for n in refs):
            return []
        return [(str(n.ref), n.lat, n.lon) for n in refs]

    stream = osmium.FileProcessor(str(path)).with_locations().with_areas()
    for obj in stream.with_filter(osmium.filter.EmptyTagFilter()):
        if obj.is_node() and obj.tags.get("natural") == "tree":
            yield f"n{obj.id}", dict(obj.tags), [(str(obj.id), obj.lat, obj.lon)]
        elif obj.is_way():
            yield str(obj.id), dict(obj.tags), points(obj.nodes)
        elif obj.is_area() and not obj.from_way():
            for ix, ring in enumerate(obj.outer_rings()):
                yield f"r{obj.orig_id()}-{ix}", dict(obj.tags), points(ring)


def elements(path, bounds):
    """Yield (id, tags, [(node_id, latitude, longitude), ...]) overlapping this region."""
    reader = {".pbf": _pbf_elements, ".geojson": _road_geojson}.get(path.suffix.lower(), _json_elements)
    south, west, north, east = bounds
    for ident, tags, points in reader(path):
        if not points:
            continue
        if (max(p[1] for p in points) >= south and min(p[1] for p in points) <= north
                and max(p[2] for p in points) >= west and min(p[2] for p in points) <= east):
            yield ident, tags, points


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path)
    parser.add_argument("--endpoint", default=ENDPOINT)
    parser.add_argument("--region", choices=BOUNDS, default="cuttack")
    parser.add_argument("--date", help="Historical UTC snapshot, e.g. 2026-01-01T00:00:00Z")
    parser.add_argument("--archived-roads", action="store_true",
                        help="Use a pinned Cuttack road-only GeoJSON export for local testing")
    args = parser.parse_args()
    if args.archived_roads:
        fetch_archived_roads(args.out or Path("data/cuttack-roads.geojson"))
    else:
        fetch(args.out or Path(f"data/{args.region}.osm.json"), BOUNDS[args.region],
              args.endpoint, args.date)
