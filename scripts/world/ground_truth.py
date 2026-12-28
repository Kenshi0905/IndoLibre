"""Compute the inventory from the pinned PBF crop independently of the graph/tiler."""
from pathlib import Path
from collections import Counter
import hashlib
import json
import math

import shapely as shp

if __package__:
    from .projection import BOUNDS, project
    from .fetch_dem import Elevation
    from .fetch_osm_cuttack import _snapshot_elements, GREEN
else:
    from projection import BOUNDS, project
    from fetch_dem import Elevation
    from fetch_osm_cuttack import _snapshot_elements, GREEN


def digest(p):
    with Path(p).open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def inventory(crop, dem, region="cuttack"):
    raw = json.loads(crop.read_bytes())
    bounds = raw["source"]["bounds"]
    if tuple(bounds) != BOUNDS[region]:
        raise ValueError("Mismatched region bounds")
    s, w, n, e = bounds
    box = shp.box(w, s, e, n)
    roads, buildings, water, green, pois, trees = {}, {}, {}, {}, {}, {}
    elevation = Elevation(dem)
    def world(y, x):
        return [round(v, 3) for v in project(y, x, elevation.sample(y, x))]
    def register_poi(key, tags, shape):
        if not any(k in tags for k in ("shop", "amenity", "office", "craft", "tourism", "historic")):
            return
        if shape.is_empty:
            return
        point = shape.representative_point() if shape.area else shape.interpolate(.5, normalized=True) if shape.length else shape.centroid
        if key in pois:
            if areas[key] >= shape.area:
                return
        areas[key] = shape.area
        pois[key] = dict(id=key, tags=tags, lat=point.y, lon=point.x, point=world(point.y,point.x),
                         locationType="node" if key.startswith("node/") else "pointOnSurface")
    areas = {}
    for entity in raw["elements"]:
        kind, tags = entity["type"], entity["tags"]
        key = kind + "/" + str(entity["id"])
        if kind == "node":
            register_poi(key,tags,shp.Point(entity["lon"],entity["lat"]))
            if tags.get("natural") == "tree":
                trees[key] = tags
        elif kind == "way":
            coords = [(p["lon"],p["lat"]) for p in entity["geometry"]]
            line = shp.LineString(coords)
            if "highway" in tags:
                path = line.intersection(box)
                if path.length:
                    roads[str(entity["id"])] = dict(tags=tags, segments=[[
                        [round(x,3),round(z,3)] for lon,lat in part.coords
                        for x,_,z in [project(lat,lon,elevation.sample(lat,lon))]]
                        for part in shp.get_parts(path) if part.length])
            if tags.get("natural") == "tree_row" and line.intersection(box).length:
                trees[key] = tags
            shape = shp.make_valid(shp.Polygon(coords)) if line.is_ring else line
            register_poi(key,tags,shape.intersection(box))
    # Assemble multipolygon shells with their own holes. A tagged outer that
    # is already represented by a relation must not create a duplicate wall.
    for ident, tags, path in _snapshot_elements(raw):
        if len(path)<2:
            continue
        coords = [(x,y) for _,y,x in path]
        closed = len(coords)>3 and coords[0]==coords[-1]
        shape = shp.make_valid(shp.Polygon(coords, [[(x,y) for _,y,x in h] for h in getattr(path,"holes",[])])) if closed else shp.LineString(coords)
        overlap=shape.intersection(box)
        if overlap.is_empty or (not overlap.area if closed else not overlap.length):
            continue
        if ident.startswith("r"):
            register_poi("relation/"+ident[1:].split("-")[0],tags,overlap)
        if closed and tags.get("building","no")!="no":
            buildings[ident] = dict(tags=tags, footprint=coords, holes=[[(x,y) for _,y,x in h] for h in getattr(path,"holes",[])])
        if (tags.get("natural")=="water" or tags.get("landuse") in ("reservoir","basin")
            or tags.get("leisure")=="swimming_pool" or tags.get("waterway") in
                ("river","canal","riverbank","stream","ditch","drain","tidal_channel")):
            water[ident] = tags
        if closed and any(tags.get(k) in opts for k,opts in GREEN.items()):
            green[ident] = tags
    projected = [project(y,x) for y in (s,n) for x in (w,e)]
    # The DEM grid is rounded outwards to 30 m prior to 500 m tile assignment.
    def cells(axis):
        v = [p[axis] for p in projected]
        return range(math.floor(math.floor(min(v)/30)*30/500), math.ceil(math.ceil(max(v)/30)*30/500))
    tiles = [f"tile_{x}_{z}" for x in cells(0) for z in cells(2)]
    return dict(version=1,source=raw["source"],cropSha256=digest(crop),demSha256=digest(dem),
                attribution=raw["osm3s"]["copyright"],bounds=bounds,tileSizeM=500,tiles=tiles,
                counts=dict(roads=len(roads),buildings=len(buildings),pois=len(pois),water=len(water),green=len(green),
                            trees=len(trees),tiles=len(tiles),roadClasses=Counter(r["tags"]["highway"] for r in roads.values()),
                            bridges=sum(r["tags"].get("bridge","no")!="no" for r in roads.values()),
                            poiTags={k:sum(k in p["tags"] for p in pois.values()) for k in
                                     ("shop","amenity","office","craft","tourism","historic")}),
                roads=roads,buildings=buildings,pois=pois,water=water,green=green,trees=trees)


def bind(graph, truth):
    if graph["sha256"]["osm"] != truth["cropSha256"] or graph["sha256"]["dem"] != truth["demSha256"]:
        raise ValueError("Inventory does not match this graph")
    def check(key, actual):
        expected = set(truth[key])
        if actual != expected:
            raise ValueError(f"{key} discrepancy: {sorted(actual ^ expected)[:12]}")
    check("roads", {r["way"] for group in ("edges","nonDrivableWays") for r in graph[group]})
    for key,kind in (("buildings","building"),("water","water"),("green","park")):
        check(key,{f["id"].split(":")[0] for f in graph["features"] if f["kind"]==kind and f.get("source","osm")=="osm"})
    graph["mappedPois"] = list(truth["pois"].values())
    graph["inventoryCounts"] = truth["counts"]
    return graph


if __name__ == "__main__":
    output = Path("manifest")
    output.mkdir(exist_ok=True)
    truth = inventory(Path("data/cuttack.osm.json"),Path("data/N20E085.hgt"))
    (output/"cuttack-ground-truth.json").write_text(json.dumps(truth,ensure_ascii=False,separators=(",",":")),encoding="utf8")
    print(json.dumps(truth["counts"],indent=2))
