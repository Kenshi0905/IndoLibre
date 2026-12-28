"""Merge a checksummed WGS84 GeoJSONL building crop into an OSM + HGT graph.

Run before tile generation. The OSM source counts remain separate from
predictions. All polygon tests use metres in the graph's local tangent plane.
"""
import argparse
from collections import Counter, defaultdict
from dataclasses import dataclass
import gzip
import hashlib
import json
import math
from pathlib import Path
from tempfile import NamedTemporaryFile

import numpy as np
import shapely as shp
from shapely.geometry import shape

if __package__:
    from . import projection as proj
    from .fetch_buildings import LICENSES
    from .fetch_dem import Elevation, SIDE, VOID, _weights
    from .road_graph import building_profile
else:
    import projection as proj
    from fetch_buildings import LICENSES
    from fetch_dem import Elevation, SIDE, VOID, _weights
    from road_graph import building_profile


IOU = .30
CONTAINMENT = .60
MAX_ROAD_LOSS = .25


@dataclass(slots=True)
class Record:
    ident: str
    properties: dict
    confidence: float
    clipped: bool = False


def _number(value, default=0.):
    try:
        n = float(value)
        return n if math.isfinite(n) else default
    except (ValueError, TypeError):
        return default


def _project_xyz(lon, lat, _, *, dem):
    """Vector versions of Elevation.sample and projection.project.

    GEOS operates in the first two dimensions. The third coordinate carries
    the DEM elevation through topology operations, so order here is X,Z,Y.
    """
    if not (np.isfinite(lon).all() and np.isfinite(lat).all()
            and ((lon >= 85) & (lon <= 86) & (lat >= 20) & (lat <= 21)).all()):
        raise ValueError("Footprint outside N20E085 or nonfinite coordinate")
    x, z = (lon - 85) * (SIDE - 1), (21 - lat) * (SIDE - 1)
    i, j = x.astype(np.intp), z.astype(np.intp)
    wx, wz = _weights(x-i), _weights(z-j)
    grid = np.asarray(dem.values).reshape(SIDE, SIDE)
    total, mass = np.zeros_like(lon), np.zeros_like(lon)
    for r, yr in enumerate(wz, -1):
        row = (j+r).clip(0, SIDE-1)
        for c, xc in enumerate(wx, -1):
            value = grid[row, (i+c).clip(0, SIDE-1)]
            w = yr * xc * (value != VOID)
            total += value * w
            mass += w
    if np.any(mass == 0):
        raise ValueError("Empty DEM neighbourhood at building vertex")
    alt = total / mass
    lam, phi = np.deg2rad(lon), np.deg2rad(lat)
    n = proj.A / np.sqrt(1 - proj.E2 * np.sin(phi)**2)
    radius = (n+alt) * np.cos(phi)
    dx, dy = radius*np.cos(lam) - proj._X, radius*np.sin(lam) - proj._Y
    dz = (n*(1-proj.E2) + alt)*np.sin(phi) - proj._Z
    radial = proj._CL*dx + proj._SL*dy
    return tuple(np.round(a, 3) for a in (
        -proj._SL*dx + proj._CL*dy, proj._SP*radial - proj._CP*dz,
        proj._CP*radial + proj._SP*dz))


def _parts(geometry):
    """Keep every polygonal part of a split, never line debris from make_valid."""
    if geometry.is_empty:
        return
    if geometry.geom_type == "Polygon":
        yield geometry
    elif hasattr(geometry, "geoms"):
        for child in geometry.geoms:
            yield from _parts(child)


def _polygon(f):
    def coords(ring):
        return [(x, z, y) for x, y, z in ring]
    return shp.Polygon(coords(f["points"]), [coords(h) for h in f.get("holes", ())])


def _write_rings(feature, poly, dem):
    def ring(r):
        points = []
        for xyz in r.coords[:-1]:
            x, z = xyz[:2]
            if len(xyz) == 3 and math.isfinite(xyz[2]):
                y = xyz[2]
            else:
                lat, lon, _ = proj.unproject(x, 0, z)
                y = proj.project(lat, lon, dem.sample(lat, lon))[1]
            points.append([round(x, 3), round(y, 3), round(z, 3)])
        return points
    feature["points"] = ring(poly.exterior)
    feature.pop("holes", None)
    if poly.interiors:
        feature["holes"] = [ring(r) for r in poly.interiors]


def _prepare_osm(graph, dem, stats):
    keep, footprints, waters = [], [], []
    for f in graph["features"]:
        if f.get("estimated"):
            raise ValueError("Refusing a graph with procedural infill")
        if f["kind"] == "water":
            water = _polygon(f)
            waters.extend(_parts(water if water.is_valid else shp.make_valid(water)))
        if f["kind"] != "building":
            keep.append(f)
            continue
        stats["osmInput"] += 1
        p = _polygon(f)
        if p.is_valid and not p.is_empty:
            keep.append(f)
            footprints.append(p)
            continue
        pieces = list(_parts(shp.set_precision(shp.make_valid(p), .001)))
        if not pieces:
            raise ValueError(f"OSM building {f['id']} cannot be repaired to an area")
        stats["osmRepaired"] += 1
        for i, part in enumerate(pieces):
            clone = dict(f, repaired=True)
            if i:
                clone["id"] = f"{f['id']}:repair{i}"
            _write_rings(clone, part, dem)
            keep.append(clone)
            footprints.append(part)
    graph["features"] = keep
    graph["osmCounts"]["buildingFootprints"] = len(footprints)
    return shp.STRtree(footprints), shp.STRtree(waters)


def _roads(graph):
    # Use exactly the corner fans and mitred asphalt strips emitted by the
    # tessellator. The broader collision catchment is not a road surface.
    if __package__:
        from .build_city_tiles import road_index
    else:
        from build_city_tiles import road_index
    indexed, _ = road_index(graph, grade=False)
    seen, strips = set(), []
    for segments in indexed.values():
        for s in segments:
            if s in seen:
                continue
            seen.add(s)
            if hasattr(s, "edge"):
                if s.edge.get("tunnel") or s.edge.get("layer", 0) < 0:
                    continue
                faces = [(s.point(0,-s.r), s.point(0,s.r), s.point(1,s.r), s.point(1,-s.r))]
            else:
                faces = s.footprint()
            strips.extend(shp.Polygon([(x,z) for x,_,z in face]) for face in faces)
    return shp.STRtree(strips)


def _read(path, meta, bounds, stats):
    """Stream the source. Keep only geometry and the few fields we emit."""
    south, west, north, east = bounds
    clip = shp.box(west, south, east, north)
    prefix = {"microsoft": "ms", "overture": "ov"}.get(meta["provider"], meta["provider"])
    opener = gzip.open if path.suffix == ".gz" else open
    with opener(path, "rb") as rows:
        for line, raw in enumerate(rows, 1):
            if not raw.strip():
                continue
            row = json.loads(raw)
            props = row.get("properties") or {}
            ident = row.get("id")
            if ident is None:
                ident = props.get("id")
            if ident is None:
                ident = f"line{line}"
            if row.get("type") != "Feature" or (row.get("geometry") or {}).get("type") not in (
                    "Polygon", "MultiPolygon"):
                raise ValueError(f"Expected GeoJSON building feature on line {line}")
            geom = shape(row["geometry"])
            stats["inputRecords"] += 1
            if props.get("is_underground") is True:
                stats["underground"] += 1
                continue
            if not geom.is_valid:
                geom = shp.make_valid(geom)
                stats["externalRepaired"] += 1
            if geom.is_empty:
                stats["empty"] += 1
                continue
            x0, z0, x1, z1 = geom.bounds
            if x0 < west or z0 < south or x1 > east or z1 > north:
                geom = geom.intersection(clip)
                if geom.is_empty:
                    stats["outside"] += 1
                    continue
                stats["boundaryClipped"] += 1
            parts = list(_parts(geom))
            if not parts:
                stats["collapsed"] += 1
            confidence = _number(props.get("confidence"), -1.)
            for idx, area in enumerate(parts):
                suffix = f":part{idx}" if idx else ""
                yield Record(f"{prefix}:{ident}{suffix}", props, confidence), area
    if stats["inputRecords"] != meta["count"]:
        raise ValueError(f"Expected {meta['count']} footprints, read {stats['inputRecords']}")


def _project_batch(rows, dem, stats):
    records, geo = zip(*rows)
    coords = shp.transform(shp.force_3d(geo), lambda x,y,z: _project_xyz(x,y,z,dem=dem),
                           interleaved=False, include_z=True)
    valid = shp.is_valid(coords)
    polygons, retained = [], []
    for rec, poly, ok in zip(records, coords, valid):
        if ok:
            polygons.append(poly)
            retained.append(rec)
            continue
        stats["millimetreRepairs"] += 1
        pieces = list(_parts(shp.set_precision(shp.make_valid(poly), .001)))
        if not pieces:
            stats["collapsed"] += 1
        for i, piece in enumerate(pieces):
            polygons.append(piece)
            retained.append(Record(f"{rec.ident}:repair{i}", rec.properties, rec.confidence) if i else rec)
    return np.array(retained, dtype=object), np.asarray(polygons, dtype=object)


def _overlaps(polys, tree, *, same=False):
    a, b = tree.query(polys, predicate="intersects")
    if same:
        use = a < b
        a, b = a[use], b[use]
    common = shp.area(shp.intersection(polys[a], tree.geometries[b]))
    return a, b, common


def _duplicates(polys, tree, *, same=False):
    a, b, common = _overlaps(polys, tree, same=same)
    p, q = shp.area(polys[a]), shp.area(tree.geometries[b])
    # IoU alone misses a roof lying inside a larger mapped building.
    duplicate = ((common >= IOU*(p+q-common)) | (common >= CONTAINMENT*np.minimum(p, q)))
    return a[duplicate], b[duplicate]


def _record_rejections(tiles, reason, rejected):
    """Count one rejection at each projected candidate centroid, never per intersecting tile."""
    if len(rejected):
        centres = shp.get_coordinates(shp.centroid(rejected))
        for x, z in np.floor(centres / 500).astype(int):
            tiles[f"tile_{x}_{z}"][reason] += 1


def _trim_roads(records, polys, roads, stats, tiles):
    keep = np.ones(len(records), dtype=bool)
    a, b, common = _overlaps(polys, roads)
    cuts = defaultdict(list)
    for i, j in zip(a[common > 0], b[common > 0]):
        cuts[i].append(roads.geometries[j])
    for i, surfaces in cuts.items():
        # Trim only minor image/road misregistration. A through-road split
        # or large area loss is a suspect prediction, not two new houses.
        mask = shp.buffer(shp.union_all(surfaces), .03, join_style="mitre")
        clipped = shp.set_precision(polys[i].difference(mask), .001)
        if (clipped.geom_type != "Polygon" or clipped.area < (1-MAX_ROAD_LOSS)*polys[i].area
                or not clipped.is_valid):
            keep[i] = False
            stats["roadRejected"] += 1
        else:
            records[i].clipped = True
            polys[i] = clipped
            stats["roadTrimmed"] += 1
    _record_rejections(tiles, "roadRejected", polys[~keep])
    return records[keep], polys[keep]


def _deduplicate(records, polys, stats, tiles):
    """Greedy independent set, so an already rejected roof never suppresses a neighbour."""
    matches = defaultdict(set)
    a, b = _duplicates(polys, shp.STRtree(polys), same=True)
    for i, j in zip(a, b):
        matches[i].add(j)
        matches[j].add(i)
    area = shp.area(polys)
    keep = np.ones(len(records), dtype=bool)
    for i in sorted(matches, key=lambda k: (-records[k].confidence, -area[k], records[k].ident)):
        if keep[i]:
            keep[list(matches[i])] = False
    stats["providerDuplicates"] = int((~keep).sum())
    _record_rejections(tiles, "providerDuplicates", polys[~keep])
    return records[keep], polys[keep]


def _external_feature(rec, p, provider, dem, stats):
    props = rec.properties
    tags = {"building": props.get("building") or props.get("class") or props.get("subtype") or "yes"}
    if .1 <= _number(props.get("height")) <= 1000:
        tags["height"] = str(props["height"])
    levels = props.get("num_floors", props.get("building:levels"))
    if 0 < _number(levels) <= 250:
        tags["building:levels"] = str(levels)
    use, height, origin = building_profile(tags)
    stats[{"height":"providerHeights", "building:levels":"floorHeights", "type":"fallbackHeights"}[origin]] += 1
    f = dict(kind="building", id=rec.ident, source=provider, buildingType=use,
             height=round(height, 2), heightSource=origin, roofShape=props.get("roof:shape") or "flat")
    for key in ("class", "subtype"):
        if props.get(key):
            f[key] = props[key]
    if props.get("name"):
        f["name"] = str(props["name"])
    if rec.clipped:
        f["roadClipped"] = True
    _write_rings(f, p, dem)
    return f


def _validate_metadata(path, meta, bounds):
    for key in ("provider","source","license","url","sha256","count","bounds"):
        if not meta.get(key):
            raise ValueError(f"Missing building source metadata: {key}")
    south, west, north, east = meta["bounds"]
    if not (south <= bounds[0] < bounds[2] <= north and west <= bounds[1] < bounds[3] <= east):
        raise ValueError("Building crop is smaller than graph bounds")
    if meta.get("tiles") and sum(t["count"] for t in meta["tiles"]) != meta["count"]:
        raise ValueError("Building tile counts disagree with crop")
    with path.open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != meta["sha256"]:
            raise ValueError("Building crop SHA-256 mismatch")
    licence_url = meta.get("licenseUrl") or LICENSES.get(meta["license"])
    if not licence_url:
        raise ValueError("Missing licenseUrl for building dataset")
    return licence_url


def merge(graph, path, meta, dem):
    """Augment a fresh in-memory graph. The caller publishes only on success."""
    if (graph.get("synthetic") is not False or graph.get("estimatedElevation") is not False
            or graph.get("estimatedNodeIds") or graph.get("estimatedScenery")
            or graph.get("buildingMerge") or graph.get("origin") != proj.ORIGIN):
        raise ValueError("Expected an unmerged measured OSM + DEM graph with the regional origin")
    if graph["sha256"]["dem"] != dem.sha256:
        raise ValueError("DEM differs from the one used to compile roads")
    license_url = _validate_metadata(path, meta, graph["bounds"])
    return _combine(graph, path, meta, dem, license_url)


def _combine(graph, path, meta, dem, license_url):
    stats = Counter(dict.fromkeys(("osmInput", "osmRepaired", "inputRecords", "externalRepaired",
                                   "empty", "outside", "boundaryClipped", "collapsed", "millimetreRepairs",
                                   "slivers", "osmDuplicates", "roadRejected", "roadTrimmed", "waterRejected",
                                   "providerDuplicates", "providerHeights", "floorHeights", "fallbackHeights"), 0))
    osm, water = _prepare_osm(graph, dem, stats)
    roads = _roads(graph)
    arrays, batch = [], []
    rejected = defaultdict(Counter)

    def process(rows):
        records, polys = _project_batch(rows, dem, stats)
        keep = shp.area(polys) >= .01
        stats["slivers"] += int((~keep).sum())
        _record_rejections(rejected, "slivers", polys[~keep])
        records, polys = records[keep], polys[keep]
        a, _ = _duplicates(polys, osm)
        keep = np.ones(len(records), dtype=bool)
        keep[a] = False
        stats["osmDuplicates"] += int((~keep).sum())
        _record_rejections(rejected, "osmDuplicates", polys[~keep])
        records, polys = records[keep], polys[keep]
        a, _, common = _overlaps(polys, water)
        keep = np.ones(len(records), dtype=bool)
        keep[a[common > .5*shp.area(polys[a])]] = False
        stats["waterRejected"] += int((~keep).sum())
        _record_rejections(rejected, "waterRejected", polys[~keep])
        arrays.append(_trim_roads(records[keep], polys[keep], roads, stats, rejected))

    for rec, poly in _read(path, meta, graph["bounds"], stats):
        batch.append((rec, poly))
        if len(batch) >= 8192:
            process(batch)
            batch = []
    if batch:
        process(batch)
    if not arrays or not any(len(a[0]) for a in arrays):
        raise ValueError(f"No usable external building footprints: {dict(stats)}")
    records, polys = _deduplicate(*(np.concatenate(seq) for seq in zip(*arrays)), stats, rejected)
    del arrays, batch, roads, water
    ids = {f["id"] for f in graph["features"] if f["kind"] == "building"}
    for record, poly in zip(records, polys):
        if record.ident in ids:
            raise ValueError(f"Conflicting building source ID {record.ident}")
        ids.add(record.ident)
        graph["features"].append(_external_feature(record, poly, meta["provider"], dem, stats))
    centres = shp.get_coordinates(shp.centroid(np.concatenate((osm.geometries, polys))))
    tiles, counts = np.unique(np.floor(centres / 500).astype(int), axis=0, return_counts=True)
    richest = int(counts.argmax())
    report = {key: meta[key] for key in ("source","provider","url","license","snapshot","sha256","indexSha256",
                                         "inputSha256","licenses","contributors","count","tiles","bounds") if key in meta}
    report.update(licenseUrl=license_url, bounds=list(graph["bounds"]), sourceBounds=list(meta["bounds"]),
                  osmFootprints=len(osm), externalFootprints=len(polys),
                  mergedFootprints=len(osm)+len(polys), stats=dict(sorted(stats.items())),
                  thresholds=dict(iou=IOU, containment=CONTAINMENT, maxRoadLoss=MAX_ROAD_LOSS),
                  centroidTiles=len(tiles), maxCentroids=int(counts[richest]),
                  densestTile="tile_%d_%d" % tuple(tiles[richest]))
    graph["buildingMerge"] = report
    graph["buildingRejections"] = dict(sorted(rejected.items()))
    graph["sha256"]["buildings"] = meta["sha256"]
    licenses = meta.get("licenses") or [{"license":meta["license"], "url":license_url}]
    credit = ", ".join([meta["source"], *meta.get("contributors", [])])
    terms = ", ".join(f"{entry['license']} {entry['url']}" for entry in licenses)
    graph["attribution"] += f" · {credit} ({terms})"
    graph["sources"] = list(dict.fromkeys([*graph["sources"], meta["url"], *(l["url"] for l in licenses)]))
    return graph


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--graph", required=True, type=Path)
    parser.add_argument("--buildings", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--metadata", type=Path, help="Default: <buildings>.meta.json")
    parser.add_argument("--dem", type=Path, default=Path("data/N20E085.hgt"))
    args = parser.parse_args()
    meta = args.metadata or Path(str(args.buildings) + ".meta.json")
    graph = merge(json.loads(args.graph.read_bytes()), args.buildings,
                  json.loads(meta.read_bytes()), Elevation(args.dem))
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=args.out.parent, delete=False) as stream:
        tmp = Path(stream.name)
    try:
        tmp.write_bytes(json.dumps(graph, separators=(",", ":"), allow_nan=False).encode())
        tmp.replace(args.out)
    finally:
        tmp.unlink(missing_ok=True)
    print(json.dumps(graph["buildingMerge"], sort_keys=True))


if __name__ == "__main__":
    main()
