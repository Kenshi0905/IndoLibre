"""Build a metric road and scenery graph. All lengths and heights are metres."""

import argparse
import hashlib
import heapq
import json
import math
from pathlib import Path
import re

if __package__:
    from .fetch_dem import Elevation
    from .fetch_osm_cuttack import ARCHIVE, ARCHIVE_DIGEST, elements
    from .projection import BOUNDS, ORIGIN, project, unproject
else:
    from fetch_dem import Elevation
    from fetch_osm_cuttack import ARCHIVE, ARCHIVE_DIGEST, elements
    from projection import BOUNDS, ORIGIN, project, unproject


def terrain_grid(bounds, sample, step=30):
    x0, z0, x1, z1 = bounds
    x0, z0 = math.floor(x0 / step) * step, math.floor(z0 / step) * step
    cols, rows = math.ceil((x1 - x0) / step) + 1, math.ceil((z1 - z0) / step) + 1
    return dict(x=x0, z=z0, step=step, cols=cols, rows=rows,
                heights=[round(sample(x0 + i * step, z0 + j * step), 3)
                         for j in range(rows) for i in range(cols)])


# Width fallback per carriageway. A divided highway is represented by separate ways.
ROAD_WIDTH = dict(motorway=10.5, trunk=10, primary=9, secondary=8, tertiary=7,
                  unclassified=6, residential=5.5, living_street=4, service=3.5,
                  track=3, road=5, raceway=11)
SURFACES = {
    "asphalt": ("road", 1.0), "concrete": ("road", 0.96), "paved": ("road", 0.94),
    "paving_stones": ("road", 0.87), "cobblestone": ("road", 0.81),
    "gravel": ("gravel", 0.76), "fine_gravel": ("gravel", 0.81),
    "compacted": ("gravel", 0.82), "unpaved": ("gravel", 0.73),
    "dirt": ("gravel", 0.67), "earth": ("gravel", 0.67),
    "ground": ("gravel", 0.65), "sand": ("gravel", 0.57), "grass": ("grass", 0.60),
}


def _number(value, default):
    text = str(value or "").strip().lower().replace(",", ".")
    match = re.match(r"^([-+]?\d+(?:\.\d+)?)\s*(ft|feet|'|m)?", text)
    if not match:
        return default
    amount = float(match[1]) * (0.3048 if match[2] in {"ft", "feet", "'"} else 1)
    return amount if math.isfinite(amount) else default


def road_tags(tags):
    road = tags.get("highway", "")
    kind = road.removesuffix("_link")
    access = next((tags[k] for k in ("motorcar", "motor_vehicle", "vehicle", "access")
                   if k in tags), "yes")
    if kind not in ROAD_WIDTH or access in {"no", "private"} or tags.get("area") == "yes":
        return None
    direction = tags.get("oneway")
    if direction is None:
        direction = "yes" if road == "motorway" or tags.get("junction") == "roundabout" else "no"
    lanes = min(12, max(0, int(_number(tags.get("lanes"), 0))))
    fallback = 3.25 * lanes if lanes else (4 if road.endswith("_link") else ROAD_WIDTH[kind])
    width = _number(tags.get("width", tags.get("est_width")), fallback)
    if not 1.2 <= width <= 60:
        width = fallback
    material = tags.get("surface", "unpaved" if road == "track" else "asphalt").split(";")[0]
    surface, grip = SURFACES.get(material, ("road", 0.91))
    bridge = tags.get("bridge", "no") not in {"no", "false", "0"}
    layer = max(-5, min(5, int(_number(tags.get("layer"), int(bridge)))))
    return dict(name=tags.get("name", tags.get("ref", "")), highway=road,
                width=round(width, 2), lanes=lanes or max(1, round(width / 3.25)),
                oneway=direction in {"yes", "true", "1", "-1", "reverse"},
                surface=surface, osmSurface=material, grip=grip, layer=layer, bridge=bridge)


def _clip_segment(p, q, bounds, ident):
    """Liang-Barsky interval, preserving real OSM node IDs inside the extract."""
    lo, hi = 0.0, 1.0
    for axis in (1, 2):
        start, delta = p[axis], q[axis] - p[axis]
        low, high = bounds[axis - 1], bounds[axis + 1]
        if delta == 0:
            if not low <= start <= high:
                return None
            continue
        a, b = (low - start) / delta, (high - start) / delta
        lo, hi = max(lo, min(a, b)), min(hi, max(a, b))
        if lo >= hi:
            return None

    def at(t, side):
        return (f"clip:{ident}:{side}", p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t)
    return p if lo == 0 else at(lo, 0), q if hi == 1 else at(hi, 1)


def _clip_area(points, bounds):
    polygon = list(points)
    if polygon[0][1:] == polygon[-1][1:]:
        polygon.pop()
    for axis, limit, sign in [(1, bounds[0], 1), (2, bounds[1], 1),
                              (1, bounds[2], -1), (2, bounds[3], -1)]:
        if not polygon:
            break
        ring, polygon = polygon, []
        prev = ring[-1]
        for cur in ring:
            inside = sign * (cur[axis] - limit) >= 0
            if inside != (sign * (prev[axis] - limit) >= 0):
                t = (limit - prev[axis]) / (cur[axis] - prev[axis])
                polygon.append(("", prev[1] + (cur[1] - prev[1]) * t,
                                prev[2] + (cur[2] - prev[2]) * t))
            if inside:
                polygon.append(cur)
            prev = cur
    return polygon


def scenery(ident, tags, points, bounds, position):
    """Closed footprints, water polygons, river strips, embankments and point trees."""
    height = 0.0
    if tags.get("building", "no") != "no":
        kind = "building"
        height = _number(tags.get("height"), 3.2 * _number(tags.get("building:levels"), 2))
    elif tags.get("natural") == "tree":
        kind, height = "tree", _number(tags.get("height"), 6)
    elif tags.get("man_made") == "embankment":
        kind, height = "embankment", _number(tags.get("height"), 2)
    elif (tags.get("natural") == "water" or tags.get("landuse") in {"reservoir", "basin"}
          or tags.get("waterway") in {"riverbank", "canal", "river"}):
        kind = "water"
    elif (tags.get("leisure") in {"park", "garden", "pitch", "stadium", "common", "recreation_ground"}
          or tags.get("landuse") in {"grass", "meadow", "recreation_ground"}):
        kind = "park"
    else:
        return
    common = dict(kind=kind, name=tags.get("name", ""), tags=tags,
                  height=round(max(0, min(1000, height)), 2))
    if kind == "tree":
        yield dict(**common, id=ident, points=[position(points[0])])
    elif kind == "embankment" or (kind == "water" and points[0][1:] != points[-1][1:]):
        for index, (a, b) in enumerate(zip(points, points[1:])):
            clipped = _clip_segment(a, b, bounds, ident)
            if not clipped:
                continue
            p, q = map(position, clipped)
            strip = [p, q]
            if kind == "water":
                dx, dz = q[0] - p[0], q[2] - p[2]
                length = math.hypot(dx, dz)
                if length < 0.01:
                    continue
                half = max(1, min(200, _number(tags.get("width"), 12))) / 2
                sx, sz = -dz * half / length, dx * half / length
                strip = [[round(x + s * sx, 3), y, round(z + s * sz, 3)]
                         for (x, y, z), s in [(p, 1), (q, 1), (q, -1), (p, -1)]]
            yield dict(**common, id=f"{ident}:{index}", points=strip)
    else:
        polygon = _clip_area(points, bounds)
        if len(polygon) >= 3:
            yield dict(**common, id=ident, points=[position(p) for p in polygon])


def _grade_envelope(heights, links, grade):
    """Lower envelope min_j(height_j + grade * road_distance(i, j))."""
    out = heights.copy()
    heap = [(h, key) for key, h in heights.items()]
    heapq.heapify(heap)
    while heap:
        y, key = heapq.heappop(heap)
        if y > out[key]:
            continue
        for other, distance in links[key]:
            value = y + grade * distance
            if value < out[other]:
                out[other] = value
                heapq.heappush(heap, (value, other))
    return out


def smooth_roads(nodes, edges):
    """Limit scan noise and share a single elevation at each topological junction."""
    links = {key: [] for key in nodes}
    lifts = {}
    for edge in edges:
        a, b = edge["a"], edge["b"]
        length = math.hypot(nodes[a]["x"] - nodes[b]["x"], nodes[a]["z"] - nodes[b]["z"])
        links[a].append((b, length))
        links[b].append((a, length))
        if edge["bridge"] or edge["layer"] > 0:
            lift = max(1, edge["layer"]) * 5.5
            for key in (a, b):
                lifts[key] = max(lifts.get(key, 0), lift)
    # Curb both noisy peaks and pits without introducing a step at way boundaries.
    y = {key: n["y"] for key, n in nodes.items()}
    floor = _grade_envelope(y, links, 0.055)
    ceiling = _grade_envelope({k: -v for k, v in y.items()}, links, 0.055)
    target = {k: (floor[k] - ceiling[k]) / 2 + lifts.get(k, 0) for k in y}
    # Spread estimated deck clearance along connected approach ramps only.
    deck = _grade_envelope({k: -v for k, v in target.items()}, links, 0.065)
    for key, node in nodes.items():
        node["y"] = round(-deck[key], 3)


def build_graph(raw, elevation, bounds):
    nodes, edges, features = {}, [], []

    def position(p):
        _, lat, lon = p
        return [round(v, 3) for v in project(lat, lon, elevation.sample(lat, lon))]

    def node(p):
        key, lat, lon = p
        if key not in nodes:
            x, y, z = position(p)
            nodes[key] = dict(x=x, y=y, z=z, lat=round(lat, 8), lon=round(lon, 8))
        return key

    for ident, tags, path in raw:
        features.extend(scenery(ident, tags, path, bounds, position))
        attrs = road_tags(tags)
        if not attrs:
            continue
        if tags.get("oneway") in {"-1", "reverse"}:
            path = list(reversed(path))
        for index, (start, end) in enumerate(zip(path, path[1:])):
            ref = f"{ident}:{index}"
            pair = _clip_segment(start, end, bounds, ref)
            if not pair:
                continue
            p, q = pair
            if not p[0] or not q[0]:
                raise ValueError(f"Way {ident} is missing node references")
            a, b = node(p), node(q)
            length = math.hypot(nodes[a]["x"] - nodes[b]["x"], nodes[a]["z"] - nodes[b]["z"])
            if length < 0.01:
                continue
            count = math.ceil(length / 12)
            for i in range(1, count + 1):
                dest = b if i == count else node((f"sample:{ref}:{i}",
                        p[1] + (q[1] - p[1]) * i / count,
                        p[2] + (q[2] - p[2]) * i / count))
                edges.append(dict(a=a, b=dest, way=ident, **attrs))
                a = dest

    if not edges:
        raise ValueError("No drivable roads in this extract and region")
    smooth_roads(nodes, edges)
    south, west, north, east = bounds
    corners = [project(lat, lon) for lat in (south, north) for lon in (west, east)]
    xs, _, zs = zip(*corners)
    rectangle = min(xs), min(zs), max(xs), max(zs)

    def sample(x, z):
        lat, lon, _ = unproject(x, 0, z)
        return project(lat, lon, elevation.sample(lat, lon))[1]

    return {"schema": 1, "synthetic": False, "origin": ORIGIN, "bounds": bounds,
            "nodes": nodes, "edges": edges, "features": features,
            "terrain": terrain_grid(rectangle, sample),
            "attribution": ("© OpenStreetMap contributors (ODbL) · Mapzen Terrain Tiles, "
                            "USGS SRTM and GMTED2010, NOAA ETOPO1"),
            "sources": ["https://www.openstreetmap.org/copyright",
                        "https://opendatacommons.org/licenses/odbl/1-0/",
                        "https://github.com/tilezen/joerd/blob/master/docs/attribution.md"]}


class FlatPreview:
    def sample(self, lat, lon):
        return ORIGIN["alt"]


def compile_graph(osm_path, dem_path, bounds):
    elevation = Elevation(dem_path) if dem_path else FlatPreview()
    graph = build_graph(elements(osm_path, bounds), elevation, bounds)
    graph["estimatedElevation"] = dem_path is None
    if dem_path is None:
        graph["attribution"] = "© OpenStreetMap contributors (ODbL) · Estimated flat elevations"
        graph["sources"] = graph["sources"][:2]
    graph["estimatedNodeIds"] = osm_path.suffix.lower() == ".geojson"
    graph["sha256"] = {}
    for label, path in (("osm", osm_path), ("dem", dem_path)):
        if path is None:
            continue
        with path.open("rb") as file:
            graph["sha256"][label] = hashlib.file_digest(file, "sha256").hexdigest()
    if graph["sha256"]["osm"] == ARCHIVE_DIGEST:
        graph["attribution"] += " · Roads from Almas0596/FLOOD-GIS"
        graph["sources"].append(ARCHIVE)
    return graph


def fixture():
    """Fictional loop for CI. No roads, landmarks or heights represent Cuttack."""
    nodes, edges, features = {}, [], []

    def height(x, z):
        return round(1.3 * math.sin(x / 275) + 0.7 * math.sin(z / 180), 3)

    def point(x, z):
        return [round(x, 3), height(x, z), round(z, 3)]

    def node(x, z):
        key = str(len(nodes) + 1)
        x, y, z = point(x, z)
        lat, lon, _ = unproject(x, y, z)
        nodes[key] = dict(x=x, y=y, z=z, lat=round(lat, 8), lon=round(lon, 8))
        return key

    def edge(a, b, way, name, width):
        edges.append(dict(a=a, b=b, way=str(way), name=name, width=width,
                          lanes=2, surface="road", osmSurface="asphalt", grip=1.0,
                          layer=0, bridge=False, oneway=False, highway="primary"))

    def feature(kind, name, h, points):
        tags = {"building": "yes", "roof:shape": "flat"} if kind == "building" else {}
        features.append(dict(kind=kind, name=name, height=h, tags=tags,
                             id=str(len(features) + 1), points=[point(*p) for p in points]))

    path = [(0, 0)]
    for ix, (cx, cz) in enumerate([(590, 60), (590, 940), (-590, 940), (-590, 60)]):
        theta = (ix - 1) * math.pi / 2
        x, z = path[-1]
        dx, dz = cx + 60 * math.cos(theta) - x, cz + 60 * math.sin(theta) - z
        n = (20, 30, 40, 30)[ix]
        path.extend((x + dx * i / n, z + dz * i / n) for i in range(1, n + 1))
        for i in range(1, 17):
            angle = theta + math.pi * i / 32
            path.append((cx + 60 * math.cos(angle), cz + 60 * math.sin(angle)))
    path.extend((-590 + 29.5 * i, 0) for i in range(1, 20))
    keys = [node(x, z) for x, z in path]
    for a, b in zip(keys, keys[1:] + keys[:1]):
        north = nodes[a]["z"] <= 500
        edge(a, b, 101 if north else 102, "Mahanadi Ring Road" if north else "Barabati Stadium Road", 12)
    for x, z, dx, dz in [(295, 0, 0, -150), (650, 500, 150, 0),
                         (0, 1000, 0, 150), (-650, 500, -150, 0)]:
        a = next(k for k, n in nodes.items() if (n["x"], n["z"]) == (x, z))
        edge(a, node(x + dx, z + dz), 200 + int(a), "Test access", 9)
    for k, x in enumerate(range(-550, 551, 50)):
        for z in (-55, 30, 1060, 930):
            if (x == 300 and z < 0) or (x == 0 and z > 1000):
                continue
            feature("building", "", 6 + (k * 11 + z) % 22,
                    [(x - 14, z), (x + 14, z), (x + 14, z + 24), (x - 14, z + 24)])
            feature("tree", "", 5, [(x + 20, z)])
    feature("park", "Barabati Stadium (synthetic)", 0,
            [(-400, 130), (400, 130), (400, 870), (-400, 870)])
    feature("water", "Test river", 0,
            [(-800, -400), (800, -400), (800, -200), (-800, -200)])
    return {"schema": 1, "synthetic": True, "origin": ORIGIN, "nodes": nodes,
            "edges": edges, "features": features, "attribution": "Synthetic test course",
            "terrain": terrain_grid((-1000, -500, 1000, 1500), height, 50)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--osm", type=Path, help="Overpass JSON, .osm.pbf or OSM road .geojson")
    source.add_argument("--fixture", action="store_true", help="Fictional developer loop")
    heights = parser.add_mutually_exclusive_group()
    heights.add_argument("--dem", type=Path, help="Regional N20E085.hgt")
    heights.add_argument("--flat-preview", action="store_true", help="Use estimated heights for local tests")
    parser.add_argument("--region", choices=BOUNDS, default="cuttack")
    parser.add_argument("--out", type=Path, default=Path("public/world/cuttack/road_graph.json"))
    args = parser.parse_args()
    if args.fixture:
        if args.dem or args.flat_preview:
            parser.error("The test fixture provides its own heights")
        graph = fixture()
    else:
        if not args.dem and not args.flat_preview:
            parser.error("Provide --dem with --osm, or explicitly opt into --flat-preview for testing")
        graph = compile_graph(args.osm, args.dem, BOUNDS[args.region])
    args.out.parent.mkdir(exist_ok=True, parents=True)
    args.out.write_text(json.dumps(graph, separators=(",", ":"), allow_nan=False), encoding="utf8")
    print(f"{args.out}: {len(graph['nodes'])} nodes, {len(graph['edges'])} edges, "
          f"{len(graph['features'])} features. Synthetic={graph['synthetic']}")


if __name__ == "__main__":
    main()
