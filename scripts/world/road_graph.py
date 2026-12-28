"""Build a metric road and scenery graph. All lengths and heights are metres."""

import argparse
from collections import Counter, defaultdict
import hashlib
import heapq
import json
import math
from pathlib import Path
import re

if __package__:
    from .fetch_dem import Elevation
    from .fetch_osm_cuttack import ARCHIVE, ARCHIVE_DIGEST, GREEN, PARCELS, elements, _point_of_interest, _reserved, _road_node
    from .landmarks import landmark_starts
    from .projection import BOUNDS, ORIGIN, project, unproject
else:
    from fetch_dem import Elevation
    from fetch_osm_cuttack import ARCHIVE, ARCHIVE_DIGEST, GREEN, PARCELS, elements, _point_of_interest, _reserved, _road_node
    from landmarks import landmark_starts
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
                  track=3, road=5, raceway=11, escape=4)
SURFACES = {
    "asphalt": ("road", 1.0), "concrete": ("road", 0.96), "paved": ("road", 0.94),
    "paving_stones": ("road", 0.87), "cobblestone": ("road", 0.81),
    "gravel": ("gravel", 0.76), "fine_gravel": ("gravel", 0.81),
    "compacted": ("gravel", 0.82), "unpaved": ("gravel", 0.73),
    "dirt": ("gravel", 0.67), "earth": ("gravel", 0.67),
    "ground": ("gravel", 0.65), "sand": ("gravel", 0.57), "grass": ("grass", 0.60),
    "concrete:plates": ("road", 0.93), "concrete:lanes": ("road", 0.93),
    "sett": ("road", 0.83), "brick": ("road", 0.85), "mud": ("gravel", 0.55),
    "pebblestone": ("gravel", 0.72), "rock": ("gravel", 0.70),
}


def _number(value, default):
    text = str(value or "").strip().lower().replace(",", ".")
    match = re.match(r"^([-+]?\d+(?:\.\d+)?)\s*(ft|feet|'|m)?", text)
    if not match:
        return default
    amount = float(match[1])
    if match[2] in {"ft", "feet", "'"}:
        inches = re.fullmatch(r'\s*(\d+(?:\.\d+)?)\s*(?:"|in|inches)?', text[match.end():])
        amount = amount * 0.3048 + (float(inches[1]) * 0.0254 if inches else 0)
    return amount if math.isfinite(amount) else default


def _oneway(tags):
    for key in ("oneway:motorcar", "oneway:motor_vehicle", "oneway:vehicle", "oneway"):
        if key in tags:
            return tags[key]
    return "yes" if tags.get("highway") == "motorway" or tags.get("junction") == "roundabout" else "no"


def road_tags(tags):
    road = tags.get("highway", "")
    kind = road.removesuffix("_link")
    access = next((tags[k] for k in ("motorcar", "motor_vehicle", "vehicle", "access")
                   if k in tags), "yes")
    permitted = any(tags.get(k) in {"yes", "designated", "permissive"}
                    for k in ("motorcar", "motor_vehicle"))
    shared = permitted and road in {"pedestrian", "footway", "path", "cycleway", "busway"}
    if ((kind not in ROAD_WIDTH and not shared) or access in {"no", "private", "agricultural",
            "forestry", "emergency", "use_sidepath"} or tags.get("area") == "yes"):
        return None
    direction = _oneway(tags)
    reverse = direction in {"-1", "reverse"}
    forward, backward, both = (min(12, max(0, int(_number(tags.get("lanes:" + key), 0))))
                               for key in ("forward", "backward", "both_ways"))
    lanes = min(12, max(0, int(_number(tags.get("lanes"), forward + backward + both))))
    fallback = 3.25 * lanes if lanes else (4 if road.endswith("_link") else ROAD_WIDTH.get(kind, 3.5))
    width = _number(tags.get("width"), _number(tags.get("width:carriageway"),
                                              _number(tags.get("est_width"), fallback)))
    if not 1.2 <= width <= 60:
        width = fallback
    material = tags.get("surface", "unpaved" if road == "track" else "asphalt").split(";")[0].strip()
    surface, grip = SURFACES.get(material, ("road", 0.91))
    bridge = tags.get("bridge", "no") not in {"no", "false", "0"}
    tunnel = tags.get("tunnel", "no") not in {"no", "false", "0", "building_passage"}
    layer = max(-5, min(5, int(_number(tags.get("layer"), int(bridge) - int(tunnel)))))
    extra = {}
    if tunnel:
        extra["tunnel"] = True
    if "junction" in tags:
        extra["junction"] = tags["junction"]
    if "lane_markings" in tags:
        extra["laneMarkings"] = tags["lane_markings"] not in ("no", "false", "0")
    if "embankment" in tags:
        extra["embankment"] = tags["embankment"] not in ("no", "false", "0")
    if forward or backward:
        extra["lanesForward"], extra["lanesBackward"] = (backward, forward) if reverse else (forward, backward)
    if both:
        extra["lanesBothWays"] = both
    sidewalk = tags.get("sidewalk:both", tags.get("sidewalk"))
    if "sidewalk:left" in tags or "sidewalk:right" in tags:
        sides = [side for side in ("left","right") if tags.get("sidewalk:" + side,
                 "yes" if sidewalk in ("yes", "both", side) else "no") in ("yes", "both", "designated")]
        sidewalk = ("both" if len(sides) == 2 else sides[0]) if sides else "no"
    if sidewalk:
        if reverse and sidewalk in ("left", "right"):
            sidewalk = "left" if sidewalk == "right" else "right"
        extra["sidewalk"] = "both" if sidewalk == "yes" else sidewalk
    if "lit" in tags:
        extra["lit"] = tags["lit"]
    if "ref" in tags:
        extra["ref"] = tags["ref"]
    if "bridge:name" in tags:
        extra["bridgeName"] = tags["bridge:name"]
    return dict(name=tags.get("name:en") or tags.get("name") or tags.get("ref", ""), highway=road,
                width=round(width, 2), lanes=lanes or max(1, round(width / 3.25)),
                oneway=direction in {"yes", "true", "1", "-1", "reverse"},
                surface=surface, osmSurface=material, grip=grip, layer=layer, bridge=bridge, **extra)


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


def _clipped_lines(points, bounds, ident, position):
    """Keep disjoint pieces separate when a linear feature exits the region."""
    row = []
    for a, b in zip(points, points[1:]):
        clipped = _clip_segment(a, b, bounds, ident)
        if not clipped:
            continue
        p, q = map(position, clipped)
        if p == q:
            continue
        if row and p != row[-1]:
            yield row
            row = []
        if not row:
            row.append(p)
        row.append(q)
    if row:
        yield row


def _non_drivable(ident, tags, path, bounds, position):
    """Retain access restrictions and renderable linework outside the driving graph."""
    kind = tags["highway"]
    default = {"footway": 1.8, "path": 1.8, "cycleway": 2, "pedestrian": 3, "busway": 3.5}
    typical = ROAD_WIDTH.get(kind.removesuffix("_link"), default.get(kind, 3.5))
    if kind.endswith("_link"):
        typical = 4
    width = _number(tags.get("width"), typical)
    bridge = tags.get("bridge", "no") not in {"no", "0", "false"}
    layer = int(_number(tags.get("layer"), int(bridge)))
    for piece, row in enumerate(_clipped_lines(path, bounds, ident, position)):
        yield dict(id=f"{ident}:{piece}", way=ident, tags=tags, points=row,
                   width=round(width if .2 <= width <= 60 else typical, 2),
                   bridge=bridge, layer=layer)


def _fits_edge_tiles(points, bounds):
    """Can the existing 500 m terrain tiles contain the complete footprint?"""
    south, west, north, east = bounds
    corners = [project(lat, lon) for lat in (south, north) for lon in (west, east)]
    xs, _, zs = zip(*corners)
    x0, x1 = 500 * math.floor(min(xs)/500), 500 * math.ceil(max(xs)/500)
    z0, z1 = 500 * math.floor(min(zs)/500), 500 * math.ceil(max(zs)/500)
    for _, lat, lon in points:
        if not (20 <= lat <= 21 and 85 <= lon <= 86):
            return False
        x, _, z = project(lat, lon)
        if not (x0 <= x < x1 and z0 <= z < z1):
            return False
    return True


def _join_boundary_holes(shell, holes, bounds):
    """Splice a cropped island into its bank while still in geographic space.

    A hole opening onto the crop edge is a notch in the shell. Treating it as
    a closed hole leaves coincident edges which separate on projection to the
    curved earth, causing a self-intersection and dropping the entire river.
    """
    inner = []
    for hole in holes:
        if len(hole) < 3:
            continue
        joined = False
        for j, b in enumerate(hole):
            a = hole[j-1]
            axis = next((k for k in (1, 2) if a[k] == b[k] and
                         a[k] in (bounds[k-1], bounds[k+1])), None)
            if axis is None:
                continue
            other = 3 - axis
            lo, hi = sorted((a[other], b[other]))
            for i, end in enumerate(shell):
                start = shell[i-1]
                if not (start[axis] == end[axis] == a[axis]):
                    continue
                low, high = sorted((start[other], end[other]))
                if low <= lo < hi <= high:
                    # Walk the island the long way, in the direction that
                    # follows the coast from start toward end.
                    notch = hole[j:] + hole[:j]
                    if (end[other]-start[other]) * (a[other]-b[other]) < 0:
                        notch.reverse()
                    shell = shell[:i] + notch + shell[i:]
                    joined = True
                    break
            if joined:
                break
        if not joined:
            inner.append(hole)
    return shell, inner


BUILDING_DEFAULTS = {
    "house": 5.8, "residential": 6.4, "detached": 5.8, "bungalow": 3.5,
    "apartments": 12.8, "commercial": 9.6, "office": 12.8, "retail": 5.0,
    "hospital": 12.8, "school": 7.2, "college": 9.6, "university": 9.6,
    "temple": 10.0, "mosque": 9.0, "church": 9.5, "place_of_worship": 8.5,
    "stadium": 11.0, "public": 9.6, "courthouse": 9.6, "warehouse": 7.0,
    "service": 3.4, "roof": 3.0, "shed": 2.8, "garage": 3.0,
}


def building_profile(tags):
    use = tags["building"]
    if use == "yes":
        use = tags.get("building:use", tags.get("amenity", "yes"))
    if use == "place_of_worship":
        use = {"hindu": "temple", "muslim": "mosque", "christian": "church"}.get(tags.get("religion"), use)
    height = _number(tags.get("height"), 0)
    levels = _number(tags.get("building:levels"), 0)
    if height > 0:
        return use, height, "height"
    if levels > 0:
        return use, levels * 3.2, "building:levels"
    return use, BUILDING_DEFAULTS.get(use, 6.4), "type"


def scenery(ident, tags, points, bounds, position):
    """Keep parcels separate from building footprints and vegetation."""
    height = 0.0
    extra = {}
    green = next((tags[k] for k, values in GREEN.items() if tags.get(k) in values), None)
    if tags.get("building", "no") != "no":
        kind = "building"
        use, height, source = building_profile(tags)
        extra = dict(buildingType=use, heightSource=source, roofShape=tags.get("roof:shape", "flat"))
    elif tags.get("natural") in ("tree", "tree_row"):
        kind, height = tags["natural"], _number(tags.get("height"), 6)
    elif tags.get("man_made") == "embankment":
        kind, height = "embankment", _number(tags.get("height"), 2)
    elif (tags.get("natural") == "water" or tags.get("landuse") in {"reservoir", "basin"}
          or tags.get("leisure") == "swimming_pool"
          or tags.get("waterway") in {"riverbank", "canal", "river", "stream", "ditch", "drain", "tidal_channel"}):
        kind = "water"
    elif green:
        kind = "park"
        extra["greenType"] = green
    elif _reserved(tags):
        kind = "exclusion"
    elif tags.get("landuse") in PARCELS:
        kind = "parcel"
    else:
        return
    common = dict(kind=kind, name=tags.get("name:en") or tags.get("name", ""), tags=tags,
                  height=round(max(0, min(1000, height)), 2), **extra)
    if kind == "tree":
        yield dict(**common, id=ident, points=[position(points[0])])
    elif kind == "tree_row":
        # Keep row spacing continuous through bends. Never connect two pieces
        # if the source polyline leaves and re-enters the map.
        for piece, row in enumerate(_clipped_lines(points, bounds, ident, position)):
            yield dict(**common, id=f"{ident}:{piece}", points=row)
    elif kind == "embankment" or (kind == "water" and tags.get("waterway") in ("river", "canal", "stream", "ditch", "drain", "tidal_channel")
                                  and points[0][1:] != points[-1][1:]):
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
                half = max(1, min(200, _number(tags.get("width"), {"drain": 1.5, "ditch": 1, "stream": 3}.get(tags["waterway"], 12)))) / 2
                sx, sz = -dz * half / length, dx * half / length
                strip = [[round(x + s * sx, 3), y, round(z + s * sz, 3)]
                         for (x, y, z), s in [(p, 1), (q, 1), (q, -1), (p, -1)]]
            yield dict(**common, id=f"{ident}:{index}", points=strip)
    elif len(points) >= 4 and points[0][1:] == points[-1][1:]:
        # Never auto-close a partial way across a carriageway or water body.
        polygon = _clip_area(points, bounds)
        if len(polygon) >= 3:
            # Cutting through a concave building may produce disconnected
            # fragments connected by a fictitious collision wall along the
            # crop. Keep the surveyed outline within the existing edge tiles.
            whole = (kind == "building" and any(not (
                        bounds[0] <= lat <= bounds[2] and bounds[1] <= lon <= bounds[3])
                        for _, lat, lon in points) and _fits_edge_tiles(points, bounds))
            if whole:
                polygon = points[:-1]
            holes = [h[:-1] if whole else _clip_area(h, bounds)
                     for h in getattr(points, "holes", ()) if len(h) >= 4]
            if holes and not whole:
                polygon, holes = _join_boundary_holes(polygon, holes, bounds)
            if holes:
                common["holes"] = [[position(p) for p in h] for h in holes if len(h) >= 3]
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
        # A sub-centimetre clip can leave a surveyed endpoint with no edge.
        for other, distance in links.get(key, ()):
            value = y + grade * distance
            if value < out[other]:
                out[other] = value
                heapq.heappush(heap, (value, other))
    return out


def _span_heights(deck_links, target):
    """Interpolate each bridge between its abutments, even when split into ways.

    Radar measurements along a river often alternate between the deck, river
    and banks. An estimated deck should follow the bank-to-bank grade instead
    of retaining these depressions. Preserve raised terrain under long spans.
    """
    seen = set()
    for start, neighbors in deck_links.items():
        if len(neighbors) == 2:
            continue
        for end, length in neighbors:
            if (start, end) in seen:
                continue
            prev = start
            interior = []
            while (prev, end) not in seen:
                seen.update(((prev, end), (end, prev)))
                exits = deck_links[end]
                if len(exits) != 2:
                    break
                interior.append((end, length))
                nxt, distance = exits[1] if exits[0][0] == prev else exits[0]
                length += distance
                prev, end = end, nxt
            if end != start and length > 0:
                for k, d in interior:
                    chord = target[start] + (target[end] - target[start]) * d / length
                    target[k] = max(chord, target[k] - 2.0)


def smooth_roads(nodes, edges):
    """Limit scan noise and share a single elevation at each topological junction."""
    links = {key: [] for key in nodes}
    lifts, deck_links, cuts = {}, {}, {}
    for edge in edges:
        a, b = edge["a"], edge["b"]
        length = math.hypot(nodes[a]["x"] - nodes[b]["x"], nodes[a]["z"] - nodes[b]["z"])
        links[a].append((b, length))
        links[b].append((a, length))
        if edge["bridge"] or edge["layer"] > 0:
            deck_links.setdefault(a, []).append((b, length))
            deck_links.setdefault(b, []).append((a, length))
            lift = max(1, edge["layer"]) * 5.5
            for key in (a, b):
                lifts[key] = max(lifts.get(key, 0), lift)
        elif edge["layer"] < 0:
            for key in (a, b):
                cuts[key] = min(cuts.get(key, 0), edge["layer"] * 5.5)
    # Curb both noisy peaks and pits without introducing a step at way boundaries.
    y = {key: n["y"] for key, n in nodes.items()}
    floor = _grade_envelope(y, links, 0.055)
    ceiling = _grade_envelope({k: -v for k, v in y.items()}, links, 0.055)
    target = {k: (floor[k] - ceiling[k]) / 2 + lifts.get(k, 0) for k in y}
    _span_heights(deck_links, target)
    if cuts:
        lower = {k: target[k] + cuts[k] if k in cuts and k not in lifts else math.inf for k in y}
        for k, cap in _grade_envelope(lower, links, .060).items():
            if k not in lifts:
                target[k] = min(target[k], cap)
    # Spread estimated deck clearance along connected approach ramps only.
    deck = _grade_envelope({k: -v for k, v in target.items()}, links, 0.060)
    # Round ramp transitions, weighting each neighbour by inverse length to
    # preserve a linear grade on unevenly spaced OSM nodes. Re-apply the
    # envelope after filtering, including where short edges meet a junction.
    for _ in range(3):
        smoothed = deck.copy()
        for k, adjacent in links.items():
            if len(adjacent) == 2:
                (a, da), (b, db) = adjacent
                interp = (deck[a]*db + deck[b]*da) / (da+db)
                smoothed[k] = .55*deck[k] + .45*interp
        deck = smoothed
    deck = _grade_envelope(deck, links, .060)
    for key, node in nodes.items():
        node["y"] = round(-deck[key], 3)


def _road_crossings(nodes, edges):
    """Find projected centreline intersections across disconnected OSM levels."""
    def cells(edge):
        a, b = nodes[edge["a"]], nodes[edge["b"]]
        x0, x1 = sorted((math.floor(a["x"]/32), math.floor(b["x"]/32)))
        z0, z1 = sorted((math.floor(a["z"]/32), math.floor(b["z"]/32)))
        for x in range(x0, x1+1):
            for z in range(z0, z1+1):
                yield x, z

    levels = [max(1, e.get("layer", 1)) if e.get("bridge") else e.get("layer", 0) for e in edges]
    if not levels or min(levels) == max(levels):
        return
    index = defaultdict(list)
    for i, edge in enumerate(edges):
        for cell in cells(edge):
            index[cell].append(i)
    # A short connector within a mouth may split an OSM approach just
    # before the bridge begins. Treat its intersecting ribbons as one
    # junction only when connected in topology AND inside both half-widths.
    mouths = defaultdict(set)
    for e in edges:
        u, v = nodes[e["a"]], nodes[e["b"]]
        if math.hypot(u["x"]-v["x"], u["z"]-v["z"]) < min(2., e.get("width",0)/2):
            mouths[e["a"]].add(e["b"])
            mouths[e["b"]].add(e["a"])
    lowest = min(levels)
    for i, high in enumerate(edges):
        if levels[i] == lowest:
            continue
        a, b = nodes[high["a"]], nodes[high["b"]]
        dx, dz = b["x"]-a["x"], b["z"]-a["z"]
        for j in sorted({j for cell in cells(high) for j in index[cell] if levels[i] > levels[j]}):
            low = edges[j]
            if high["a"] in (low["a"],low["b"]) or high["b"] in (low["a"],low["b"]):
                continue  # A shared OSM node is an approach or a junction.
            c, d = nodes[low["a"]], nodes[low["b"]]
            ux, uz = d["x"]-c["x"], d["z"]-c["z"]
            det = dx*uz-dz*ux
            if abs(det) < 1e-9:
                continue
            x, z = c["x"]-a["x"], c["z"]-a["z"]
            t, v = (x*uz-z*ux)/det, (x*dz-z*dx)/det
            if 0 <= t <= 1 and 0 <= v <= 1:
                near_join = any(
                    other in mouths[key] and fraction * math.hypot(dx,dz) < high.get("width",0)/2
                    and left * math.hypot(ux,uz) < low.get("width",0)/2
                    for key,fraction in ((high["a"],t),(high["b"],1-t))
                    for other,left in ((low["a"],v),(low["b"],1-v)))
                if not near_join:
                    yield high, low, t, v


def _separate_decks(graph, links, heights, clearance=5.5):
    """Keep upper roads above underpasses after DEM smoothing and pad levelling.

    Only lift an approach where necessary. An ordinary edge can drop at most
    6% over its *unpadded* length. A crossing instead imposes a lower bound
    from each end of the lower segment to both ends of the upper segment.
    This also covers pads within the segment and stacked overpasses.
    """
    crossings = list(_road_crossings(graph["nodes"], graph["edges"]))
    if not crossings:
        return heights
    result = heights.copy()
    def minimum(values):
        def height(edge, t):
            return (1-t)*values[edge["a"]] + t*values[edge["b"]]
        return round(min(height(high,t)-height(low,v) for high,low,t,v in crossings), 5)

    def enforce():
        for _ in range(len(crossings)+1):
            queue = []
            for high, low, _, _ in crossings:
                y = max(result[low["a"]],result[low["b"]]) + clearance
                for key in (high["a"],high["b"]):
                    if y > result[key] + 1e-8:
                        result[key] = y
                        heapq.heappush(queue,(-y,key))
            if not queue:
                return
            while queue:
                neg, key = heapq.heappop(queue)
                if -neg < result[key]:
                    continue
                for other, distance in links[key]:
                    floor = -neg - .060*distance
                    if floor > result[other] + 1e-8:
                        result[other] = floor
                        heapq.heappush(queue,(-floor,other))
        raise ValueError("OSM decks cannot maintain clearance within the 6% grade limit")

    enforce()
    # Soften the shoulders of each newly raised profile. Do not slope the
    # junction pads. Recheck all levels after smoothing an intermediate deck.
    changed = [k for k in result if result[k] > heights[k] and len(links[k]) == 2]
    for _ in range(4):
        updates = {}
        for k in changed:
            (a, da), (b, db) = links[k]
            if min(da, db) > 0:
                line = (result[a]*db + result[b]*da) / (da+db)
                updates[k] = max(heights[k], .55*result[k] + .45*line)
        result.update(updates)
    enforce()
    if minimum(result) < clearance:
        raise ValueError("Overpass elevation constraints were not satisfied")
    graph["deckAudit"] = dict(crossings=len(crossings), modelClearanceM=clearance,
                              minimumBeforeM=minimum(heights), minimumAfterM=minimum(result),
                              adjustedNodes=sum(result[k] > heights[k] + .00001 for k in heights))
    return result


def _transition_lengths(links, pads, ramp=24.):
    """Integrate an allowed slope that rises linearly from each level junction.

    A 6% grade right up to a pad creates a sudden crest. Use the shortest
    unpadded path to any junction as distance along the vertical transition.
    Only the height constraint changes. The original XZ road lengths stay put.
    """
    distance = {k: 0. if k in pads else ramp for k in links}
    queue = [(0., k) for k in pads]
    heapq.heapify(queue)
    while queue:
        d, k = heapq.heappop(queue)
        if d > distance[k]:
            continue
        for other, length in links[k]:
            if d + length < distance[other]:
                distance[other] = d + length
                heapq.heappush(queue, (d + length, other))

    def loss(start, length):
        # Integral of max(0, 1 - (start + x)/ramp) along one side.
        n = min(ramp - start, length)
        return n * (ramp - start - n/2) / ramp

    def equivalent(a, b, length):
        if not length or min(distance[a], distance[b]) >= ramp:
            return length
        # Approaches from opposite junctions meet where both distances agree.
        left = min(length, max(0., (distance[b] + length - distance[a])/2))
        return max(0., length - loss(distance[a], left) - loss(distance[b], length-left))

    return {k: [(b, equivalent(k,b,d)) for b,d in adjacent] for k,adjacent in links.items()}


def _relax_profile(heights, links):
    """Diffuse residual slope breaks on uneven samples while retaining the grade envelope."""
    for _ in range(4):
        updated = heights.copy()
        for k, neighbours in links.items():
            if len(neighbours) != 2:
                continue
            (a, da), (b, db) = neighbours
            if min(da, db) <= 0:
                continue
            linear = (heights[a]*db + heights[b]*da) / (da+db)
            updated[k] = .50*heights[k] + .50*linear
        heights = updated
    floor = _grade_envelope(heights, links, .060)
    ceiling = _grade_envelope({k: -v for k,v in heights.items()}, links, .060)
    return {k:(floor[k]-ceiling[k])/2 for k in heights}


def level_junctions(graph):
    """Keep overlapping intersection strips coplanar, including the shoulders.

    Reserving level lengths before limiting grades avoids introducing a steeper
    approach. Pads propagate across short OSM segments. When two overlap they
    become one connected plateau rather than a pair of steps.
    """
    nodes, edges = graph["nodes"], graph["edges"]
    links = defaultdict(list)
    half = defaultdict(float)
    lengths = []
    for e in edges:
        a, b = e["a"], e["b"]
        d = math.hypot(nodes[a]["x"] - nodes[b]["x"], nodes[a]["z"] - nodes[b]["z"])
        links[a].append((b, d))
        links[b].append((a, d))
        lengths.append(d)
        for key in (a, b):
            half[key] = max(half[key], e["width"]/2 + 1.6)
    # Include the collider shoulder plus clearance for oblique approaches.
    pads = {k: r*1.5 for k, r in half.items() if len(links[k]) >= 3}
    queue = [(-r, k) for k, r in pads.items()]
    heapq.heapify(queue)
    while queue:
        neg, k = heapq.heappop(queue)
        if -neg < pads[k]:
            continue
        for b, distance in links[k]:
            remain = -neg - distance
            if remain > max(.10, pads.get(b, 0)):
                pads[b] = remain
                heapq.heappush(queue, (-remain, b))

    effective = defaultdict(list)
    for e, length in zip(edges, lengths):
        a, b = e["a"], e["b"]
        free = length - pads.get(a, 0) - pads.get(b, 0)
        if free < .5:
            free = 0
        effective[a].append((b, free))
        effective[b].append((a, free))
    transition = _transition_lengths(effective, pads)
    target = {k: n["y"] for k, n in nodes.items()}
    floor = _grade_envelope(target, transition, .060)
    ceiling = _grade_envelope({k: -v for k,v in target.items()}, transition, .060)
    smoothed = _relax_profile({k:(floor[k]-ceiling[k])/2 for k in nodes}, transition)
    # Some short ramps cannot reach 5.5 m separation under a further slope
    # reduction. For deck enforcement retain the full 6% unpadded allowance.
    level = _separate_decks(graph, effective, smoothed)
    for k, n in nodes.items():
        n["y"] = round(level[k], 5)

    split = []
    by_way = defaultdict(list)
    launch_ways = {p["way"] for p in graph.get("landmarks", {}).values()}
    for number, (e, length) in enumerate(zip(edges, lengths)):
        a, b = e["a"], e["b"]
        path = [a]
        if nodes[a]["y"] != nodes[b]["y"]:
            for k, end in ((a, b), (b, a)):
                if k not in pads:
                    continue
                t = pads[k] / length
                key = f"pad:{number}:{k}"
                x, z = (nodes[k][i]*(1-t) + nodes[end][i]*t for i in ("x", "z"))
                y = nodes[k]["y"]
                lat, lon, _ = unproject(x, y, z)
                nodes[key] = dict(x=round(x, 5), y=y, z=round(z, 5),
                                  lat=round(lat, 8), lon=round(lon, 8))
                path.append(key)
        path.append(b)
        for first, last in zip(path, path[1:]):
            split.append(e if len(path) == 2 else dict(e, a=first, b=last))
            if e.get("way") in launch_ways:
                by_way[e["way"]].append((nodes[first], nodes[last]))
    graph["edges"] = split
    # Preserve the selected routes (and genuine seam crossings). Refit only
    # the launch height, which now lies on a level pad or a shortened ramp.
    for p in graph.get("landmarks", {}).values():
        nearest = math.inf
        for a, b in by_way[p["way"]]:
            dx, dz = b["x"] - a["x"], b["z"] - a["z"]
            u, v = p["x"] - a["x"], p["z"] - a["z"]
            t = max(0, min(1, (dx*u + dz*v) / (dx*dx + dz*dz)))
            gap = math.hypot(u-dx*t, v-dz*t)
            if gap < nearest:
                nearest = gap
                p["y"] = round(a["y"] * (1-t) + b["y"] * t, 5)


def osm_counts(edges, features, nodes=None, non_drivable=(), parcels=(), reserved=()):
    groups = defaultdict(set)
    green = Counter()
    for f in features:
        kind, ident = f["kind"], f["id"]
        if kind == "building":
            groups["building"].add(ident)
            groups["relation" if ident.startswith("r") else "way"].add(ident.split("-")[0])
        elif kind == "park":
            green[f["greenType"]] += 1
        elif kind in ("tree", "tree_row"):
            groups[kind].add(ident.split(":")[0])
    woods = sum(green[key] for key in ("wood", "scrub", "forest", "orchard"))
    by_type = {edge["way"].split(":")[0]: edge["highway"] for edge in edges}
    counts = dict(roadWays=len(by_type), roadWaysByType=dict(Counter(by_type.values())),
                buildingWays=len(groups["way"]), buildingRelations=len(groups["relation"]),
                buildingFootprints=len(groups["building"]), treeNodes=len(groups["tree"]),
                treeRows=len(groups["tree_row"]), greenPolygons=green.total(),
                parkPolygons=green.total()-woods, woodPolygons=woods, greenByType=dict(green))
    if nodes is not None:
        lengths = defaultdict(float)
        for edge in edges:
            a, b = nodes[edge["a"]], nodes[edge["b"]]
            lengths[edge["highway"]] += math.hypot(a["x"]-b["x"], a["z"]-b["z"])
        counts.update(roadKm=round(sum(lengths.values())/1000, 6),
                      roadKmByType={k: round(v/1000, 6) for k, v in lengths.items()},
                      bridgeWays=len({e["way"] for e in edges if e["bridge"]}),
                      roundaboutWays=len({e["way"] for e in edges if e.get("junction") == "roundabout"}),
                      crossingNodes=sum("crossingTags" in p for p in nodes.values()),
                      trafficSignals=sum("trafficSignalTags" in p for p in nodes.values()),
                      nonDrivableWays=len({p["way"] for p in non_drivable}),
                      landuseByType=dict(Counter(f["tags"]["landuse"] for f in parcels)),
                      sandPolygons=sum(f["tags"].get("natural") in {"sand", "beach"} for f in reserved),
                      waterFeatures=sum(f["kind"] == "water" for f in features))
    return counts


def build_graph(raw, elevation, bounds):
    nodes, edges, features, pois = {}, [], [], []
    parcels, reserved, barriers = [], [], []
    access_lines, marked_nodes = [], {}
    street_tags = {}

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
        if tags.get("barrier", "no") != "no":
            # Preserve the surveyed line, including breaks at the map edge.
            # A bollard at a crossing can carry independent signal tags.
            if len(path) == 1:
                barriers.append(dict(kind="barrier", id=ident, tags=tags, points=[position(path[0])]))
            else:
                for i, row in enumerate(_clipped_lines(path, bounds, ident, position)):
                    barriers.append(dict(kind="barrier", id=f"{ident}:{i}", tags=tags, points=row))
        if len(path) == 1 and _road_node(tags):
            marked_nodes[path[0][0]] = tags
            continue
        for feature in scenery(ident, tags, path, bounds, position):
            dest = {"parcel": parcels, "exclusion": reserved}.get(feature["kind"], features)
            dest.append(feature)
        if tags.get("natural") != "tree" and _point_of_interest(tags):
            lat = (min(p[1] for p in path) + max(p[1] for p in path)) / 2
            lon = (min(p[2] for p in path) + max(p[2] for p in path)) / 2
            if bounds[0] <= lat <= bounds[2] and bounds[1] <= lon <= bounds[3]:
                pois.append(dict(id=ident, name=tags.get("name:en") or tags.get("name", ""),
                                 locationType="node" if len(path) == 1 else "boundsCenter",
                                 tags=tags, point=position((ident, lat, lon))))
        attrs = road_tags(tags)
        if not attrs:
            if "highway" in tags and len(path) > 1:
                access_lines.extend(_non_drivable(ident, tags, path, bounds, position))
            continue
        if _oneway(tags) in {"-1", "reverse"}:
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
            street_tags[ident] = tags
            count = math.ceil(length / 12)
            for i in range(1, count + 1):
                dest = b if i == count else node((f"sample:{ref}:{i}",
                        p[1] + (q[1] - p[1]) * i / count,
                        p[2] + (q[2] - p[2]) * i / count))
                edges.append(dict(a=a, b=dest, way=ident, **attrs))
                a = dest

    if not edges:
        raise ValueError("No drivable roads in this extract and region")
    # Crossing and signal nodes can precede or follow their ways in JSON.
    # Attach them by ID only. Nearby grade-separated nodes must stay separate.
    for key, tags in marked_nodes.items():
        if key in nodes:
            if tags.get("highway") == "crossing" or "crossing" in tags:
                nodes[key]["crossingTags"] = tags
            if tags.get("highway") == "traffic_signals":
                nodes[key]["trafficSignalTags"] = tags
    smooth_roads(nodes, edges)
    south, west, north, east = bounds
    corners = [project(lat, lon) for lat in (south, north) for lon in (west, east)]
    xs, _, zs = zip(*corners)
    rectangle = min(xs), min(zs), max(xs), max(zs)

    def sample(x, z):
        lat, lon, _ = unproject(x, 0, z)
        return project(lat, lon, elevation.sample(lat, lon))[1]

    return {"schema": 1, "synthetic": False, "origin": ORIGIN, "bounds": bounds,
            "nodes": nodes, "edges": edges, "features": features, "pointsOfInterest": pois,
            "urbanParcels": parcels, "exclusionZones": reserved, "nonDrivableWays": access_lines,
            "roadWayTags": street_tags, "barriers": barriers,
            "osmCounts": osm_counts(edges, features, nodes, access_lines, parcels, reserved),
            "terrain": terrain_grid(rectangle, sample),
            "attribution": ("© OpenStreetMap contributors (ODbL 1.0) · Mapzen Terrain Tiles, "
                            "USGS SRTM and GMTED2010, NOAA ETOPO1"),
            "sources": ["https://www.openstreetmap.org/copyright",
                        "https://opendatacommons.org/licenses/odbl/1-0/",
                        "https://github.com/tilezen/joerd/blob/master/docs/attribution.md"]}


class FlatPreview:
    def sample(self, lat, lon):
        return ORIGIN["alt"]


def compile_graph(osm_path, dem_path, bounds, expected_osm=None, expected_dem=None):
    elevation = Elevation(dem_path) if dem_path else FlatPreview()
    if expected_dem and dem_path is None:
        raise ValueError("Cannot verify a DEM digest without --dem")
    report = elevation.audit(bounds, expected_dem) if dem_path else None
    with osm_path.open("rb") as file:
        digest = hashlib.file_digest(file, "sha256").hexdigest()
    if expected_osm and expected_osm.lower() != digest:
        raise ValueError(f"OSM SHA-256 mismatch, received {digest}")
    metadata = {}
    graph = build_graph(elements(osm_path, bounds, metadata), elevation, bounds)
    if metadata:
        graph["osmSource"] = metadata
        if metadata.get("bounds"):
            south, west, north, east = metadata["bounds"]
            if (south > bounds[0] or west > bounds[1] or north < bounds[2] or east < bounds[3]):
                raise ValueError("The OSM crop is smaller than the requested region")
    graph["estimatedElevation"] = dem_path is None
    if dem_path is None:
        graph["attribution"] = "© OpenStreetMap contributors (ODbL 1.0) · Estimated flat elevations"
        graph["sources"] = graph["sources"][:2]
    graph["estimatedNodeIds"] = osm_path.suffix.lower() == ".geojson"
    graph["sha256"] = {"osm": digest}
    if report:
        graph["sha256"]["dem"] = report["sha256"]
        graph["demAudit"] = report
    if metadata.get("url", "").startswith("https://"):
        graph["sources"].append(metadata["url"])
    graph["landmarks"] = landmark_starts(graph)
    if dem_path:
        level_junctions(graph)
        graph["osmCounts"] = osm_counts(graph["edges"], graph["features"], graph["nodes"],
                                        graph["nonDrivableWays"], graph["urbanParcels"], graph["exclusionZones"])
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
    parser.add_argument("--osm-sha256", help="Require the exact OSM source digest")
    parser.add_argument("--dem-sha256", help="Require the exact raw HGT digest")
    parser.add_argument("--out", type=Path, default=Path("public/world/cuttack/road_graph.json"))
    args = parser.parse_args()
    if any(src and src.resolve() == args.out.resolve() for src in (args.osm, args.dem)):
        parser.error("Choose a separate destination for the compiled graph")
    if args.fixture:
        if args.dem or args.flat_preview or args.osm_sha256 or args.dem_sha256:
            parser.error("The test fixture provides its own heights")
        graph = fixture()
    else:
        if not args.dem and not args.flat_preview:
            parser.error("Provide --dem with --osm, or explicitly opt into --flat-preview for testing")
        graph = compile_graph(args.osm, args.dem, BOUNDS[args.region],
                              args.osm_sha256, args.dem_sha256)
        print(json.dumps({k: graph[k] for k in ("sha256", "demAudit", "deckAudit", "landmarks", "osmCounts")
                          if k in graph}))
    args.out.parent.mkdir(exist_ok=True, parents=True)
    args.out.write_text(json.dumps(graph, separators=(",", ":"), allow_nan=False), encoding="utf8")
    print(f"{args.out}: {len(graph['nodes'])} nodes, {len(graph['edges'])} edges, "
          f"{len(graph['features'])} features. Synthetic={graph['synthetic']}")


if __name__ == "__main__":
    main()
