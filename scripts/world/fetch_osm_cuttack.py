"""Download an Overpass snapshot or read a local OpenStreetMap extract."""

import argparse
from collections import Counter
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

# Use the same layers for live Overpass and pyosmium extracts. Botanical
# features have independent geometry even when a park overlaps a woodland.
GREEN = {
    "natural": ("wood", "scrub", "grassland", "heath"),
    "landuse": ("grass", "meadow", "recreation_ground", "forest", "orchard"),
    "leisure": ("park", "pitch", "garden", "stadium", "common", "recreation_ground"),
}
PARCELS = ("residential", "commercial", "retail")
RESERVED = ("cemetery", "allotments", "farmland", "farmyard", "railway", "military", "construction")
AMENITIES = ("bus_station", "hospital", "university", "school", "college", "courthouse", "place_of_worship")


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
  way[building];
  relation[building];
  wr[natural=water];
  wr[natural~"^({'|'.join(GREEN['natural'])})$"];
  way[waterway~"^(riverbank|river|canal)$"];
  relation[type=multipolygon][waterway~"^(riverbank|river|canal)$"];
  wr[leisure~"^({'|'.join(GREEN['leisure'])})$"];
  wr[landuse~"^({'|'.join(GREEN['landuse'] + PARCELS + RESERVED)}|reservoir|basin)$"];
  wr[amenity~"^({'|'.join(AMENITIES)}|grave_yard|parking)$"];
  wr[natural~"^(wetland|sand|beach)$"];
  way[man_made=embankment];
  node[natural=tree];
  way[natural=tree_row];
  wr[historic];
  node[historic][~"^name(:en)?$"~"."];
  nwr[tourism~"^(attraction|museum|viewpoint)$"][~"^name(:en)?$"~"."];
  node[amenity~"^({'|'.join(AMENITIES)})$"][~"^name(:en)?$"~"."];
  node[leisure=stadium][~"^name(:en)?$"~"."];
);
out geom qt;
"""


def _save(path, parsed, snapshot):
    if parsed.get("remark") or not parsed.get("elements"):
        raise ValueError(parsed.get("remark", "No map elements returned"))
    if not any(e.get("type") == "way" and e.get("tags", {}).get("highway")
               and e.get("nodes") and e.get("geometry") for e in parsed["elements"]):
        raise ValueError("No OSM ways with road references and geometry returned")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(snapshot)
    print(f"{hashlib.sha256(snapshot).hexdigest()}  {path}")


def fetch(path, bounds, endpoint=ENDPOINT, date=None):
    request = Request(endpoint, data=urlencode({"data": query(bounds, date)}).encode(),
                      headers={"User-Agent": "IndoLibre/1.0 (offline city compiler)"})
    with urlopen(request, timeout=300) as response:
        snapshot = response.read()
    _save(path, json.loads(snapshot), snapshot)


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


class Polygon(list):
    """Outer way geometry plus its own holes, preserving the reader's path API."""
    def __init__(self, outer, holes=()):
        super().__init__(outer)
        self.holes = list(holes)


def _inside(p, ring):
    """Even-odd test on latitude/longitude before clipping to the region."""
    _, y, x = p
    inside = False
    for (_, y0, x0), (_, y1, x1) in zip(ring, ring[1:]):
        if (y0 > y) != (y1 > y) and x < x0 + (y-y0)*(x1-x0)/(y1-y0):
            inside = not inside
    return inside


def _polygons(members, ways, points):
    parts = {"outer": [], "inner": []}
    for m in members:
        role = m.get("role") or "outer"
        if m["type"] == "way" and role in parts:
            parts[role].append(points(m if m.get("geometry") else ways.get(m.get("ref"), {})))
    polygons = [Polygon(o) for o in _rings(parts["outer"])]
    for hole in _rings(parts["inner"]):
        containing = [p for p in polygons if _inside(hole[0], p)]
        if containing:
            # An island can itself have a hole. Match the smallest enclosing
            # shell rather than removing it from every larger outer ring.
            def area(ring):
                return abs(sum(a[1]*b[2] - a[2]*b[1] for a, b in zip(ring, ring[1:])))
            min(containing, key=area).holes.append(hole)
    return polygons


def _point_of_interest(tags):
    return (tags.get("natural") == "tree" or
            ((tags.get("name") or tags.get("name:en")) and (
                tags.get("historic") or tags.get("leisure") == "stadium" or
                tags.get("tourism") in ("attraction", "museum", "viewpoint") or
                tags.get("amenity") in AMENITIES)))


def _reserved(tags):
    return (tags.get("landuse") in RESERVED or tags.get("amenity") in (*AMENITIES, "grave_yard", "parking")
            or tags.get("natural") in ("wetland", "sand", "beach") or "historic" in tags)


def _wanted(tags):
    return ("highway" in tags or "building" in tags or tags.get("natural") in ("water", "tree_row")
            or tags.get("waterway") in ("riverbank", "river", "canal")
            or any(tags.get(k) in values for k, values in GREEN.items())
            or tags.get("landuse") in (*PARCELS, "reservoir", "basin")
            or tags.get("man_made") == "embankment" or _reserved(tags) or _point_of_interest(tags))


def _pbf_snapshot(source, bounds, source_url=None):
    """Crop a sorted snapshot with native pyosmium filters and complete relation rings.

    Cache node coordinates in libosmium, never a region-wide Python dictionary.
    For way geometry, only materialise coordinates in the bounding box or
    needed to complete a selected multipolygon. Preserve OSM IDs and versions.
    """
    try:
        import osmium as osm
    except ImportError as exc:
        raise RuntimeError("Install osmium>=4.1 or use uv run --with osmium") from exc
    south, west, north, east = bounds
    filt = osm.filter
    poi = ("natural", "historic", "tourism", "amenity", "leisure")
    keys = (*poi, "highway", "building", "landuse", "man_made", "waterway")

    def record(obj):
        return dict(type={"w": "way", "r": "relation", "n": "node"}[obj.type_str()],
                    id=obj.id, version=obj.version, tags=dict(obj.tags),
                    timestamp=obj.timestamp.isoformat().replace("+00:00", "Z"))

    # Untagged way members also matter. Discover them before the location pass.
    rels = osm.FileProcessor(source, osm.osm.RELATION)
    header = rels.header
    if header.has_multiple_object_versions:
        raise ValueError("Supply a current OSM extract rather than a history PBF")
    relevant = (rels.with_filter(filt.TagFilter(("type", "multipolygon")))
                    .with_filter(filt.KeyFilter(*keys)))
    relations, member_ids = [], set()
    for rel in relevant:
        if not _wanted(rel.tags):
            continue
        members = [(m.ref, m.role) for m in rel.members
                   if m.type == "w" and m.role in ("inner", "outer", "")]
        if members:
            relations.append((record(rel), members))
            member_ids.update(ref for ref, _ in members)
    stream = osm.FileProcessor(source, osm.osm.NODE | osm.osm.WAY).with_locations("sparse_mem_array")
    stream.with_filter(filt.KeyFilter(*poi).enable_for(osm.osm.NODE))
    # (target tag OR supporting member) as the inverse of two negative filters.
    stream.with_filter(filt.InvertFilter(filt.InvertFilter(filt.KeyFilter(*keys)),
                       filt.InvertFilter(filt.IdFilter(member_ids))).enable_for(osm.osm.WAY))
    elements, local = [], {}
    for obj in stream:
        if obj.is_node():
            if south <= obj.lat <= north and west <= obj.lon <= east and _point_of_interest(obj.tags):
                elements.append(dict(**record(obj), lat=obj.lat, lon=obj.lon))
            continue
        refs = obj.nodes
        if len(refs) < 2 or not refs[0].location.valid():
            continue
        # A way cannot reach the box from its first vertex if even its entire
        # length falls short. 100 km/degree underestimates either axis here.
        # libosmium computes length in C++ without allocating Python node lists.
        first = refs[0]
        gap = max(south-first.lat, first.lat-north, west-first.lon, first.lon-east)
        if gap > 0:
            try:
                if gap * 100000 > osm.geom.haversine_distance(refs):
                    continue
            except osm.InvalidLocationError:
                continue
        if not all(n.location.valid() for n in refs):
            continue
        coords = [dict(lat=n.lat, lon=n.lon) for n in refs]
        if (max(p["lat"] for p in coords) < south or min(p["lat"] for p in coords) > north
                or max(p["lon"] for p in coords) < west or min(p["lon"] for p in coords) > east):
            continue
        if obj.id in member_ids:
            local[obj.id] = coords
        if _wanted(obj.tags):
            elements.append(dict(**record(obj), geometry=coords, nodes=[n.ref for n in refs]))

    selected = [(rel, members) for rel, members in relations if any(ref in local for ref, _ in members)]
    missing = {ref for _, members in selected for ref, _ in members if ref not in local}
    if missing:
        cache = stream.node_location_storage
        ways = osm.FileProcessor(source, osm.osm.WAY).with_filter(filt.IdFilter(missing))
        for way in ways:
            coords = [cache.get(n.ref) for n in way.nodes]
            local[way.id] = [dict(lat=p.lat, lon=p.lon) for p in coords]
        unresolved = missing - local.keys()
        if unresolved:
            raise ValueError(f"Incomplete multipolygon, missing OSM ways {sorted(unresolved)[:10]}")
    for rel, members in selected:
        rel["members"] = [dict(type="way", ref=ref, role=role, geometry=local[ref])
                          for ref, role in members]
        elements.append(rel)

    with source.open("rb") as file:
        digest = hashlib.file_digest(file, "sha256").hexdigest()
    timestamp = header.get("osmosis_replication_timestamp")
    provenance = dict(file=source.name, sha256=digest, bounds=list(bounds),
                      generator=header.get("generator"), timestamp=timestamp,
                      sequence=header.get("osmosis_replication_sequence_number"))
    if source_url:
        provenance["url"] = source_url
    return dict(version=0.6, generator="IndoLibre pyosmium crop", source=provenance,
                osm3s=dict(timestamp_osm_base=timestamp,
                           copyright="© OpenStreetMap contributors, ODbL 1.0"), elements=elements)


def crop_pbf(source, path, bounds, source_url=None):
    if source.resolve() == path.resolve():
        raise ValueError("Choose a separate destination for the cropped JSON")
    result = _pbf_snapshot(source, bounds, source_url)
    data = json.dumps(result, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()
    _save(path, result, data)
    print(json.dumps(dict(source=result["source"], counts=Counter(e["type"] for e in result["elements"]))))


def _snapshot_elements(data, metadata=None):
    if data.get("remark"):
        raise ValueError(data["remark"])
    if metadata is not None:
        if isinstance(data.get("source"), dict):
            metadata.update(data["source"])
        if timestamp := data.get("osm3s", {}).get("timestamp_osm_base"):
            metadata["timestamp"] = timestamp
        if data.get("generator"):
            metadata["reader"] = data["generator"]
    elements = data["elements"]
    nodes = {obj["id"]: obj for obj in elements if obj["type"] == "node"}
    ways = {obj["id"]: obj for obj in elements if obj["type"] == "way"}

    def points(way):
        refs = way.get("nodes")
        coords = way.get("geometry")
        if not coords:
            coords = [nodes.get(ref) for ref in refs or []]
        if not all(coords) or (refs and len(refs) != len(coords)):
            return []  # Do not bridge a gap in a partial extract.
        return [(str(refs[i]) if refs else "", p["lat"], p["lon"]) for i, p in enumerate(coords)]

    # Outer members are occasionally tagged with the same class as their
    # relation. Rendering both would fill the courtyard or river island again.
    consumed = set()
    polygons, relation_tags = {}, {}
    for elem in elements:
        tags = elem.get("tags", {})
        if elem["type"] == "relation" and tags.get("type") == "multipolygon":
            members = elem.get("members", [])
            rings = _polygons(members, ways, points)
            polygons[elem["id"]] = rings
            if rings:
                # An outer tagged building=yes sometimes belongs to a more
                # specific building relation. Retain compatible member tags but
                # never stamp one outer's measurements onto a second outer.
                combined = dict(tags)
                for m in members:
                    if m["type"] != "way" or "ref" not in m or m.get("role", "") not in ("", "outer"):
                        continue
                    attrs = ways.get(m["ref"], {}).get("tags", {})
                    if ("building" in attrs and "building" in tags
                            and attrs["building"] != "no" and tags["building"] != "no"):
                        if "highway" not in attrs:
                            consumed.add(m["ref"])
                        if len(rings) == 1:
                            for k in ("height", "building:levels", "roof:shape", "name", "name:en"):
                                if k in attrs:
                                    combined.setdefault(k, attrs[k])
                            if combined["building"] == "yes":
                                combined["building"] = attrs["building"]
                    elif "highway" not in attrs and any(attrs.get(k) == tags[k]
                            for k in ("building", "natural", "leisure", "landuse", "waterway")
                            if k in tags):
                        consumed.add(m["ref"])
                relation_tags[elem["id"]] = combined

    for elem in elements:
        tags = elem.get("tags", {})
        if not tags:
            continue
        kind, ident = elem["type"], str(elem["id"])
        if kind == "node" and _point_of_interest(tags):
            yield "n" + ident, tags, [(ident, elem["lat"], elem["lon"])]
        elif kind == "way" and elem["id"] not in consumed:
            yield ident, tags, points(elem)
        elif kind == "relation" and tags.get("type") == "multipolygon":
            for ix, ring in enumerate(polygons[elem["id"]]):
                yield f"r{ident}-{ix}", relation_tags[elem["id"]], ring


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


def elements(path, bounds, metadata=None):
    """Yield (id, tags, [(node_id, latitude, longitude), ...]) overlapping this region."""
    south, west, north, east = bounds
    suffix = path.suffix.lower()
    if suffix == ".geojson":
        records = _road_geojson(path)
    else:
        # A direct PBF import and an explicitly cropped JSON must resolve the
        # same multipolygon members, courtyards, tags and original node IDs.
        data = _pbf_snapshot(path, bounds) if suffix == ".pbf" else json.loads(path.read_bytes())
        records = _snapshot_elements(data, metadata)
    for ident, tags, points in records:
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
    parser.add_argument("--source-url", help="Public upstream URL of a supplied regional PBF")
    sources = parser.add_mutually_exclusive_group()
    sources.add_argument("--pbf", type=Path, help="Crop a local .osm.pbf snapshot using pyosmium")
    sources.add_argument("--archived-roads", action="store_true",
                        help="Use a pinned Cuttack road-only GeoJSON export for local testing")
    args = parser.parse_args()
    if args.source_url and not args.pbf:
        parser.error("--source-url requires --pbf")
    if args.pbf:
        if args.date:
            parser.error("A local PBF already specifies a snapshot date")
        crop_pbf(args.pbf, args.out or Path(f"data/{args.region}.osm.json"),
                 BOUNDS[args.region], args.source_url)
    elif args.archived_roads:
        fetch_archived_roads(args.out or Path("data/cuttack-roads.geojson"))
    else:
        fetch(args.out or Path(f"data/{args.region}.osm.json"), BOUNDS[args.region],
              args.endpoint, args.date)
