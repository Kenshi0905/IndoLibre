"""Independently check a compiled graph against its complete regional PBF.

Run with the pbf and buildings extras. The reference reader uses libosmium's
area assembler and GEOS intersections instead of the cropper's ring joining
and clipping. Counts are relative to the named snapshot, not a ground survey.
"""
import argparse
from collections import Counter, defaultdict
import hashlib
import json
import math
from pathlib import Path
import re

if __package__:
    from .fetch_osm_cuttack import GREEN
    from .projection import project
else:
    from fetch_osm_cuttack import GREEN
    from projection import project


def reference(pbf, bounds):
    import osmium as osm
    from shapely import LineString, Polygon, box

    south, west, north, east = bounds
    target = box(west, south, east, north)
    ids = {k: set() for k in ("building", "park", "tree", "tree_row")}
    roads = {}
    # Keep disconnected sections of roads that leave and re-enter the map.
    def clipped_length(points):
        total = 0.
        for a, b in zip(points, points[1:]):
            cut = LineString([a, b]).intersection(target)
            if cut.length:
                u, v = [project(lat, lon)[::2] for lon, lat in cut.coords]
                total += math.dist(u, v)
        return total

    def local(refs, outer=False):
        # The full length is an upper bound on how far the line reaches
        # from its first node. Use a conservative scale for eastern India.
        if len(refs) < 2 or not refs[0].location.valid():
            return []
        a = refs[0]
        gap = max(south-a.lat, a.lat-north, west-a.lon, a.lon-east)
        try:
            if gap > 0 and not outer and gap * 80000 > osm.geom.haversine_distance(refs):
                return []
            return [(p.lon, p.lat) for p in refs]
        except osm.InvalidLocationError:
            if any(p.location.valid() and south <= p.lat <= north and west <= p.lon <= east
                   for p in refs):
                raise
            return []

    source = osm.FileProcessor(pbf, osm.osm.NODE | osm.osm.WAY).with_locations("sparse_mem_array")
    source.with_areas(osm.filter.KeyFilter("building", *GREEN))
    source.with_filter(osm.filter.TagFilter(("natural", "tree")).enable_for(osm.osm.NODE))
    source.with_filter(osm.filter.KeyFilter("highway", "building", *GREEN))
    for obj in source:
        if obj.is_node():
            if south <= obj.lat <= north and west <= obj.lon <= east:
                ids["tree"].add(f"n{obj.id}")
            continue
        if obj.is_area() and obj.from_way():
            continue  # Test the original way, including self-crossing rings.
        tags = obj.tags
        points = local(obj.nodes) if obj.is_way() else []
        if points and "highway" in tags and (length := clipped_length(points)) >= .01:
            roads[str(obj.id)] = (length, dict(tags))
        if points and tags.get("natural") == "tree_row" and clipped_length(points):
            ids["tree_row"].add(str(obj.id))
        if tags.get("building", "no") != "no":
            kind = "building"
        elif any(tags.get(key) in values for key, values in GREEN.items()):
            kind = "park"
        else:
            continue
        rings = (local(r, outer=True) for r in obj.outer_rings()) if obj.is_area() else [points]
        if any(len(r) >= 4 and r[0] == r[-1] and Polygon(r).intersects(target) for r in rings):
            ids[kind].add(f"r{obj.orig_id()}" if obj.is_area() else str(obj.id))
    # Some multipolygons repeat their tags on an outer member. A single
    # model of the relation then represents both tagged OSM objects.
    represented = defaultdict(set)
    relations = {int(k[1:]): kind for kind, keys in ids.items() for k in keys if k.startswith("r")}
    if relations:
        scan = osm.FileProcessor(pbf, osm.osm.RELATION).with_filter(osm.filter.IdFilter(relations.keys()))
        for obj in scan:
            represented[relations[obj.id]].update(str(m.ref) for m in obj.members
                                                  if m.type == "w" and m.role in ("outer", ""))
    return roads, ids, represented


def deck_check(graph):
    """Interpolate heights on the final split edges at actual GEOS intersections."""
    from shapely import LineString, STRtree
    nodes, edges = graph["nodes"], graph["edges"]
    levels = [max(1, edge["layer"]) if edge["bridge"] else edge["layer"] for edge in edges]
    minimum = min(levels, default=0)
    if not levels or max(levels) == minimum:
        return {}
    lines = [LineString([(nodes[k]["x"], nodes[k]["z"]) for k in (e["a"], e["b"])]) for e in edges]
    index = STRtree(lines)

    def height(i, point):
        a, b = nodes[edges[i]["a"]], nodes[edges[i]["b"]]
        return a["y"] + (b["y"] - a["y"]) * lines[i].project(point, normalized=True)

    # Exclude crossings within a connected shared approach. This
    # independent GEOS test looks for a sub-2 m direct connector and
    # requires the crossing to be inside both road mouth polygons.
    local = {frozenset((edge["a"],edge["b"])) for edge,line in zip(edges,lines)
             if line.length < min(2., edge.get("width",0)/2)}
    joins = []
    gaps = []
    for i, level in enumerate(levels):
        if level <= minimum:
            continue
        for j in index.query(lines[i], predicate="crosses"):
            if level > levels[j]:
                point = lines[i].intersection(lines[j])
                if any(frozenset((a,b)) in local and
                       all(math.hypot(nodes[k]["x"]-point.x,nodes[k]["z"]-point.y)<edge.get("width",0)/2
                           for k,edge in ((a,edges[i]),(b,edges[j])))
                       for a in (edges[i]["a"],edges[i]["b"]) for b in (edges[j]["a"],edges[j]["b"])):
                    joins.append([edges[i]["way"],edges[j]["way"]])
                    continue
                gaps.append(height(i, point) - height(j, point))
    return dict(crossings=len(gaps), minimumClearanceM=round(min(gaps), 5), **({"sharedApproaches":joins} if joins else {})) if gaps else {}


def audit(pbf, graph):
    with pbf.open("rb") as f:
        digest = hashlib.file_digest(f, "sha256").hexdigest()
    if graph.get("osmSource", {}).get("sha256") != digest:
        raise ValueError("PBF checksum does not match the graph's source")
    roads, ids, represented = reference(pbf, graph["bounds"])
    lengths, rows = defaultdict(float), {}
    nodes = graph["nodes"]
    for edge in graph["edges"]:
        a, b = nodes[edge["a"]], nodes[edge["b"]]
        lengths[edge["way"]] += math.hypot(a["x"]-b["x"], a["z"]-b["z"])
    public = set(lengths)
    for line in graph["nonDrivableWays"]:
        key = line["way"]
        rows[key] = line["tags"]
        for a, b in zip(line["points"], line["points"][1:]):
            lengths[key] += math.hypot(a[0]-b[0], a[2]-b[2])
    tags = graph["roadWayTags"] | rows
    # Rounded ENU coordinates include vertical displacement relative to the
    # reference ellipsoid. Tolerate that projection difference, not lost links.
    errors = {k: abs(lengths[k]-roads[k][0]) for k in lengths.keys() & roads.keys()}
    issues = dict(missingHighways=roads.keys()-lengths.keys(),
                  unexpectedHighways=lengths.keys()-roads.keys(),
                  highwayTagMismatch={k for k in roads if tags.get(k) != roads[k][1]},
                  highwayLengthMismatch={k for k, m in errors.items() if m > .1 + .0001*roads[k][0]},
                  conflictingAccess=public & rows.keys())
    seen = defaultdict(set)
    for feature in graph["features"]:
        if feature["kind"] in ids and (match := re.match(r"^([rn]?\d+)(?:[-:]|$)", feature["id"])):
            seen[feature["kind"]].add(match[1])
    for kind, expected in ids.items():
        issues["missing_" + kind] = expected - seen[kind] - represented[kind]
    decks = deck_check(graph)
    if decks and decks["minimumClearanceM"] < 5.49999:
        issues["insufficientClearanceM"] = [decks["minimumClearanceM"]]
    return dict(pbfSha256=digest, bounds=graph["bounds"], highwayWays=len(roads),
                deckAudit=decks,
                roadWays=len(public), roadKm=round(sum(lengths[k] for k in public)/1000, 6),
                nonDrivableWays=len(rows), nonDrivableByType=Counter(t["highway"] for t in rows.values()),
                maxWayLengthDifferenceM=round(max(errors.values(), default=0), 4),
                buildingWays=sum(k.isdigit() for k in ids["building"]),
                buildingRelations=sum(k.startswith("r") for k in ids["building"]),
                greenAreas=len(ids["park"]), treeNodes=len(ids["tree"]), treeRows=len(ids["tree_row"]),
                problems={k: sorted(v) for k, v in issues.items() if v})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pbf", type=Path, required=True)
    parser.add_argument("--graph", type=Path, default=Path("public/world/cuttack/road_graph.json"))
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    if args.out and args.out.resolve() in {args.graph.resolve(), args.pbf.resolve()}:
        parser.error("Use a separate file for the audit report")
    report = audit(args.pbf, json.loads(args.graph.read_bytes()))
    text = json.dumps(report, indent=2, sort_keys=True)
    print(text)
    if args.out:
        args.out.parent.mkdir(exist_ok=True, parents=True)
        args.out.write_text(text + "\n", encoding="utf8")
    if report["problems"]:
        raise SystemExit("OSM source coverage check failed")


if __name__ == "__main__":
    main()
