"""Release checks on actual graph geometry, independent of the input's declared totals."""
from collections import Counter
from math import hypot, floor, isfinite, fsum
import re
import argparse
from pathlib import Path
import json

if __package__:
    from .projection import BOUNDS
else:
    from projection import BOUNDS

MIN_ROAD_KM = 500
MIN_BUILDINGS = 40_000
CITY = BOUNDS["cuttack"]


def _stats(graph):
    nodes = graph["nodes"]
    seen, ways, lengths, road_cells = set(), set(), [], set()
    for edge in graph["edges"]:
        a, b = nodes[edge["a"]], nodes[edge["b"]]
        x, z, u, v = a["x"], a["z"], b["x"], b["z"]
        key = tuple(sorted(((x,z), (u,v))))
        ways.add(str(edge["way"]).split(":")[0])
        if key in seen:
            continue
        seen.add(key)
        length = hypot(x-u, z-v)
        if not isfinite(length) or length <= 0:
            raise ValueError("Invalid road segment")
        lengths.append(length)
        road_cells.add((floor((x+u)/1000), floor((z+v)/1000)))
    buildings, cells, ids, geometries = Counter(), Counter(), set(), set()
    features, trees = Counter(), {"tree":set(), "tree_row":set()}
    for f in graph["features"]:
        kind = f["kind"]
        features[kind] += 1
        if kind in trees:
            trees[kind].add(str(f["id"]).split(":")[0])
        if kind != "building":
            continue
        if f.get("estimated"):
            raise ValueError("Estimated buildings cannot satisfy surveyed coverage")
        if f["id"] in ids:
            raise ValueError(f"Duplicate building ID {f['id']}")
        ids.add(f["id"])
        points = f["points"]
        shape = tuple(sorted((round(p[0],3),round(p[2],3)) for p in points))
        if len(set(shape)) < 3 or shape in geometries or not all(isfinite(v) for p in shape for v in p):
            raise ValueError(f"Missing or duplicate building geometry {f['id']}")
        geometries.add(shape)
        x = fsum(p[0] for p in points)/len(points)
        z = fsum(p[2] for p in points)/len(points)
        cells[(floor(x/500), floor(z/500))] += 1
        buildings[f.get("source","osm")] += 1
    return dict(roadKm=round(fsum(lengths)/1000, 6), roadWays=len(ways),
                roadCells=len(road_cells), buildingCells=len(cells),
                buildings=len(ids), buildingsBySource=dict(buildings),
                treeNodes=len(trees["tree"]), treeRows=len(trees["tree_row"]),
                greenPolygons=features["park"], waterFeatures=features["water"],
                vegetationFeatures=len(trees["tree"])+len(trees["tree_row"])+features["park"])


def validate_coverage(graph, *, require_city=False):
    city = tuple(graph.get("bounds") or ()) == CITY
    if require_city and not city:
        raise ValueError("Expected the entire Cuttack bounding box")
    if not city and not graph.get("buildingMerge"):
        return None
    stats = _stats(graph)
    meta = graph.get("buildingMerge") or {}
    source = graph.get("sha256", {})
    dem = graph.get("demAudit", {})
    counts = graph.get("osmCounts", {})
    errors = []
    if graph.get("estimatedScenery") or any(graph.get(k) is not False for k in ("synthetic","estimatedElevation","estimatedNodeIds")):
        errors.append("synthetic, flat, archived or unverified input")
    if (dem.get("emptyNeighborhoods") != 0 or dem.get("sha256") != source.get("dem")
            or dem.get("bytes") != 25934402 or dem.get("checkedNeighborhoods",0) <= 0
            or dem.get("bounds") != list(graph["bounds"])):
        errors.append("missing, incomplete or unverified DEM")
    if city:
        if stats["roadKm"] < MIN_ROAD_KM:
            errors.append(f"road distance {stats['roadKm']} < {MIN_ROAD_KM} km")
        if stats["buildings"] < MIN_BUILDINGS:
            errors.append(f"building footprints {stats['buildings']} < {MIN_BUILDINGS}")
        if stats["roadCells"] < 160 or stats["buildingCells"] < 80:
            errors.append("coverage concentrated in too few 500 m cells")
        if not stats["greenPolygons"] or not stats["waterFeatures"]:
            errors.append("missing green or water layers")
        if not counts.get("bridgeWays") or not counts.get("roadWaysByType",{}).get("residential"):
            errors.append("missing bridges or neighbourhood streets")
        if not graph.get("osmSource",{}).get("inventory",{}).get("sha256"):
            errors.append("missing independently reproducible OSM source inventory")
        decks = graph.get("deckAudit", {})
        if not decks.get("crossings") or decks.get("minimumAfterM",0) < 4:
            errors.append("missing or inadequate crossing clearance")
    for key in ("osm","dem","buildings"):
        if not re.fullmatch("[a-f0-9]{64}",str(source.get(key,""))):
            errors.append(f"missing or invalid {key} source digest")
    if not meta or not meta.get("externalFootprints"):
        errors.append("no OSM-priority merge with an external footprint source")
    else:
        provider = meta.get("provider")
        sources = stats["buildingsBySource"]
        satellite = meta.get("satellite")
        combined = sources.get(provider, 0)
        expected = {"osm", provider}
        if satellite is not None:
            expected.add("google")
            extra = sources.get("google", 0)
            if (provider != "microsoft" or not extra or satellite.get("added") != extra
                    or extra + sum(satellite.get("rejected", {}).values()) != satellite.get("candidates")
                    or meta.get("primaryFootprints") != combined
                    or satellite.get("sha256") != source.get("satellite")
                    or not re.fullmatch("[a-f0-9]{64}", str(source.get("satellite", "")))
                    or satellite.get("inputs", {}).get("dem") != source.get("dem")
                    or not all(satellite.get(k) for k in ("credit", "url", "licenseUrl", "coverUrl", "coverLicenseUrl"))
                    or not graph.get("landCover", {}).get("classes")):
                errors.append("satellite layer provenance or geometry totals disagree")
            combined += extra
        if (provider not in ("microsoft","overture") or meta.get("sha256") != source.get("buildings")
                or meta.get("mergedFootprints") != stats["buildings"]
                or meta.get("osmFootprints") != stats["buildingsBySource"].get("osm")
                or meta.get("externalFootprints") != combined
                or set(sources) != expected
                or meta.get("osmFootprints") != counts.get("buildingFootprints")
                or not meta.get("license") or not meta.get("licenseUrl")
                or meta.get("bounds") != list(graph["bounds"])):
            errors.append("building provenance or geometry totals disagree")
    layer_counts = Counter(f["kind"] for f in graph["features"]
                           if f.get("source") == "overture" and f["kind"] in ("park","water"))
    extra = dict(greenPolygons=layer_counts["park"], waterFeatures=layer_counts["water"])
    if layer_counts or "overture" in graph:
        layers = graph.get("overture", {})
        hashes = layers.get("sha256", {})
        required = {"building", "segment", "land_use", "land_cover", "water", "place"}
        if (set(hashes) != required or any(not re.fullmatch("[a-f0-9]{64}", str(v)) for v in hashes.values())
                or meta.get("provider") != "overture" or meta.get("inputSha256") != hashes.get("building")
                or layers.get("release") != meta.get("snapshot") or not layers.get("release")
                or layers.get("added") != extra or not layers.get("attributionUrl")
                or source.get("overture") != layers.get("inventorySha256")
                or not re.fullmatch("[a-f0-9]{64}", str(source.get("overture", "")))):
            errors.append("missing or inconsistent Overture provenance")
        stats["overture"] = layers
    for key in ("roadWays","greenPolygons","treeRows","treeNodes","waterFeatures"):
        if counts.get(key) != stats[key] - extra.get(key, 0):
            errors.append(f"OSM {key} inconsistent with geometry")
    if city and (not counts.get("greenPolygons") or not counts.get("waterFeatures")):
        errors.append("missing OSM base layers")
    if errors:
        raise ValueError(f"Coverage rejected ({stats['roadKm']} km, {stats['buildings']} buildings): "
                         + "; ".join(errors))
    return dict(**stats, passed=True, region="cuttack" if city else "barabati",
                minimumRoadKm=MIN_ROAD_KM if city else None,
                minimumBuildings=MIN_BUILDINGS if city else None)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("graph",type=Path)
    args = parser.parse_args()
    print(json.dumps(validate_coverage(json.loads(args.graph.read_bytes()),require_city=True),indent=2))
