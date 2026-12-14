"""Compile an IndoLibre road_graph.json into 500 m tile-local GLBs."""
from __future__ import annotations

import argparse
import json
import math
import random
import struct
import subprocess
import zlib
from collections import defaultdict
from functools import lru_cache
from pathlib import Path

if __package__:
    from .glb import GLB
else:
    from glb import GLB

SIZE = 500
DEFAULT = Path("public/world/cuttack")
WALL = "Track_Collider_Wall"
ROAD = "Track_Collider_Road"
GROUND = "Terrain"
ROAD_COLORS = {"road": (.097, .104, .119), "gravel": (.36, .28, .21), "grass": (.19, .26, .11)}
FACADES = ((.93, .80, .62), (.94, .90, .87), (.87, .62, .49), (.64, .82, .80), (.77, .76, .68))


def cut(poly, axis, limit, sign):
    """Sutherland-Hodgman half-plane clip, including interpolated UVs."""
    out = []
    for i, b in enumerate(poly):
        a = poly[i-1]
        da, db = sign*(a[axis]-limit), sign*(b[axis]-limit)
        if da*db < 0:
            t = da/(da-db)
            out.append(tuple(limit if j == axis else v + t*(b[j]-v) for j, v in enumerate(a)))
        if db >= 0:
            out.append(b)
    return out


def clip(poly, bounds):
    if bounds:
        for axis, edge, sign in ((0, bounds[0], 1), (2, bounds[1], 1),
                                 (0, bounds[2], -1), (2, bounds[3], -1)):
            poly = cut(poly, axis, edge, sign)
            if len(poly) < 3:
                return []
    return poly


def cross(a, b, c):
    return (b[0]-a[0])*(c[2]-a[2])-(b[2]-a[2])*(c[0]-a[0])


def ring(points):
    """Normalize to +Y-facing winding in an east/up/south frame."""
    pts = [p for i, p in enumerate(points) if p[0] != points[i-1][0] or p[2] != points[i-1][2]]
    if sum(pts[i-1][0]*p[2] - pts[i-1][2]*p[0] for i, p in enumerate(pts)) > 0:
        pts.reverse()
    return pts


def triangles(points):
    """Ear clip simple concave outlines. Never fan across a malformed polygon."""
    pts = ring(points)
    while len(pts) >= 3:
        for i, a in enumerate(pts):
            b, c = pts[i-2], pts[i-1]
            turn = cross(b, c, a)
            if abs(turn) < 1e-8:
                pts.pop(i-1)
                break
            if turn < 0 and not any(
                cross(b, c, p) <= 0 and cross(c, a, p) <= 0 and cross(a, b, p) <= 0
                for p in pts if p is not a and p is not b and p is not c
            ):
                yield b, c, a
                pts.pop(i-1)
                break
        else:
            return


@lru_cache(maxsize=2)
def facade_png(emissive):
    """Generate a 4 x 4 bay plaster, sill & window atlas and lit-window mask."""
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag+data))

    pixels = bytearray()
    for y in range(128):
        pixels.append(0)
        for x in range(128):
            u, v = x % 32, y % 32
            glass = 7 <= u <= 24 and 6 <= v <= 21 and u not in (15, 16)
            lit = (x//32*13 + y//32*7) % 5 < 2
            if emissive:
                color = (255, 195, 123) if glass and lit else (0, 0, 0)
            elif glass:
                color = (64+v, 79+v, 92+v) if lit else (42+v, 58+v, 78+v)
            elif v >= 29 or (5 <= u <= 26 and 4 <= v <= 23):
                color = (147, 145, 144) if v < 22 else (210, 210, 205)
            else:
                color = (226, 225, 219)
            pixels.extend(color)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 128, 128, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(pixels)) + chunk(b"IEND", b""))


class Batch:
    """One mesh per material/surface, independent of the number of buildings."""
    def __init__(self, origin=(0, 0, 0), bounds=None, physics=False):
        self.origin, self.bounds, self.physics = origin, bounds, physics
        self.groups = {}

    def face(self, name, poly, color=(.3, .3, .3), **opts):
        poly = clip(poly, self.bounds)
        if len(poly) < 3:
            return
        # Boundary-only vertical faces belong to the tile on their positive side.
        if self.bounds and any(all(p[axis] == edge for p in poly)
                               for axis, edge in ((0, self.bounds[2]), (2, self.bounds[3]))):
            return
        verts, indices, uv, _, _ = self.groups.setdefault(name, ([], [], [], color, opts))
        n = len(verts)
        x, y, z = self.origin
        for p in poly:
            verts.append((p[0]-x, p[1]-y, p[2]-z))
            if len(p) > 3:
                uv.append(p[3:])
        for j in range(1, len(poly)-1):
            indices.extend((n, n+j, n+j+1))

    def wall(self, poly):
        self.face(WALL, poly, extras={"collider": "wall", "hidden": True})

    def flush(self, g):
        if self.physics and ROAD not in self.groups and GROUND in self.groups:
            # LibreCorsa requires this node even in an entirely off-road tile.
            v, i, uv, c, _ = self.groups[GROUND]
            self.groups[ROAD] = v, i, uv, c, dict(extras={"collider": "road", "surface": "grass", "grip": .58})
        tex = None
        for name, (v, i, uv, c, opts) in self.groups.items():
            if name.startswith("Facade_") and uv:
                if tex is None:
                    tex = (g.texture(facade_png(False)), g.texture(facade_png(True)))
                opts.update(texture=tex[0], emissive_texture=tex[1], emissive=(1, .85, .65),
                            material_extras={"nightEmissive": {"day": 0, "night": 1.6}})
            g.mesh(name, v, i, c, uvs=uv or None, normals=False if self.physics else None,
                   double_sided=True, **opts)


def building(batch, feature, lod, seed):
    outline = ring(feature["points"])
    if len(outline) < 3:
        return
    y0 = min(p[1] for p in outline)-.8
    height = max(2.5, feature["height"])
    shape = feature["tags"].get("roof:shape", "flat")
    pitch = min(2.8, height*.22) if shape in ("pyramidal", "hipped", "gabled", "dome") and not lod else 0
    top = y0 + .8 + height - pitch
    style = 1 if lod else seed % len(FACADES)
    if lod and height < 5 and not feature.get("name"):
        return
    roof = [(x, top, z) for x, _, z in outline]
    for i, (x, _, z) in enumerate(roof):
        u, _, w = roof[i-1]
        bottom = [(u, y0, w), (x, y0, z)]
        if batch.physics:
            batch.wall([*bottom, roof[i], roof[i-1]])
        else:
            quad = [*bottom, roof[i], roof[i-1]]
            if not lod:
                a, b = max(1, round(math.hypot(x-u, z-w)/3.5))/4, max(1, round(height/3.15))/4
                quad = [(*p, *uv) for p, uv in zip(quad, ((0,b), (a,b), (a,0), (0,0)))]
            batch.face(f"Facade_{style}", quad, FACADES[style])
    if batch.physics:
        return
    if pitch and all(cross(roof[i-2], roof[i-1], p) <= 0 for i,p in enumerate(roof)):
        apex = (sum(p[0] for p in roof)/len(roof), top+pitch, sum(p[2] for p in roof)/len(roof))
        for i, p in enumerate(roof):
            batch.face("Roof_Tile", (roof[i-1], p, apex), (.48, .19, .095))
    else:
        for tri in triangles(roof):
            batch.face("Roof_Slab", tri, (.47, .43, .37))


def tree(batch, p, height, seed):
    x, y, z = p
    h = max(3., height)
    for name, radius, base, top, color in (("Bark", .16, -.5, h*.52, (.18,.103,.053)),
                                           ("Crown", h*.36, h*.32, h, (.076,.26,.11))):
        def level(t, r):
            return [(x+math.cos(i*math.pi/3)*r, y+t, z+math.sin(i*math.pi/3)*r) for i in range(6)]
        a, b = level(base, radius), level(top, radius*.4)
        group = f"Prop_{seed%4}_{name}"
        for j in range(6):
            batch.face(group, [a[j-1], b[j-1], b[j], a[j]], color)
        batch.face(group, b[::-1], color)


def add_scenery(batch, features, lod):
    for f in features:
        if batch.physics and f.get("estimated"):
            continue
        pts = f["points"]
        kind = f["kind"]
        seed = zlib.crc32(str(f["id"]).encode())
        if kind == "building":
            building(batch, f, lod, seed)
        elif kind == "embankment":
            for a, b in zip(pts, pts[1:]):
                h = f["height"]
                quad = [a, b, (b[0], b[1]+h, b[2]), (a[0], a[1]+h, a[2])]
                if batch.physics:
                    batch.wall(quad)
                else:
                    batch.face("Embankment", quad, (.37, .34, .27))
        elif not batch.physics:
            if kind == "tree" and not lod:
                tree(batch, pts[0], f["height"], seed)
            if kind in ("water", "park"):
                water = kind == "water"
                color = (.064, .24, .31) if water else (.13, .33, .10)
                for tri in triangles(clip(pts, batch.bounds)):
                    batch.face(kind.title(), [(x, y-.04, z) for x,y,z in tri], color,
                               roughness=.23 if water else .95)


def scenery(g, features, origin=(0,0,0), lod=0):
    """Shared entry point for the street-circuit corridor compiler."""
    batch = Batch(origin)
    add_scenery(batch, features, lod)
    batch.flush(g)


# A single world-space lattice is sampled on both sides of each tile boundary.
# The same grid coordinates feed both graphics LODs and the contact geometry.
STEP = 20


def dem(grid, x, z):
    cols, rows, h = grid["cols"], grid["rows"], grid["heights"]
    u = min(cols-1, max(0, (x-grid["x"])/grid["step"]))
    v = min(rows-1, max(0, (z-grid["z"])/grid["step"]))
    i, j = min(cols-2, int(u)), min(rows-2, int(v))
    a, b = u-i, v-j
    k = j*cols+i
    return ((h[k]*(1-a)+h[k+1]*a)*(1-b)
            + (h[k+cols]*(1-a)+h[k+cols+1]*a)*b)


def terrain(batch, grid, cuts, lod):
    x0, _, z0 = batch.origin

    @lru_cache(maxsize=None)
    def point(x, z):
        y = min(dem(grid, x, z), cuts.get((x, z), math.inf))
        return x, y-.14, z

    def paint(poly):
        batch.face(GROUND, poly, (.228, .303, .135), extras={"surface": "grass", "grip": .58})

    step = STEP * (3 if lod else 1)
    for x in range(x0, x0+SIZE, step):
        u = min(x0+SIZE, x+step)
        for z in range(z0, z0+SIZE, step):
            v = min(z0+SIZE, z+step)
            poly = [point(x,z), point(x,v), point(u,v), point(u,z)]
            if not lod or (x > x0 and u < x0+SIZE and z > z0 and v < z0+SIZE):
                paint(poly)
                continue
            # Stitch the coarse distant mesh to every near-LOD boundary point.
            center = point((x+u)//2, (z+v)//2)
            for i, b in enumerate(poly):
                a = poly[i-1]
                split = (a[0] == b[0] and a[0] in (x0,x0+SIZE)) or (
                    a[2] == b[2] and a[2] in (z0,z0+SIZE))
                n = int(math.dist(a[::2], b[::2])/STEP) if split else 1
                prev = a
                for k in range(1, n+1):
                    nxt = point(a[0]+(b[0]-a[0])*k//n, a[2]+(b[2]-a[2])*k//n)
                    paint((prev, nxt, center))
                    prev = nxt


def bins(points, pad=0):
    xs, zs = [p[0] for p in points], [p[2] for p in points]
    for x in range(math.floor((min(xs)-pad)/SIZE), math.floor((max(xs)+pad)/SIZE)+1):
        for z in range(math.floor((min(zs)-pad)/SIZE), math.floor((max(zs)+pad)/SIZE)+1):
            yield x, z


class Segment:
    def __init__(self, edge, nodes, start_m):
        self.edge = edge
        self.a, self.b = (tuple(nodes[edge[k]][s] for s in "xyz") for k in ("a", "b"))
        dx, dz = self.b[0]-self.a[0], self.b[2]-self.a[2]
        self.length = math.hypot(dx, dz)
        self.start_m = start_m
        self.r = edge["width"]/2
        if self.length:
            self.norm = (-dz/self.length, dx/self.length)
            self.a_normal = self.b_normal = self.norm

    def adjust_terrain(self, cuts):
        """Lower coarse DEM vertices under asphalt without flattening overpasses."""
        if self.edge["bridge"] or self.edge["layer"] > 0:
            return
        border = self.r + 1.45*STEP
        nx, nz = self.norm
        x0, y0, z0 = self.a
        x1, y1, z1 = self.b
        for x in range(math.ceil((min(x0,x1)-border)/STEP)*STEP, int(max(x0,x1)+border)+1, STEP):
            for z in range(math.ceil((min(z0,z1)-border)/STEP)*STEP, int(max(z0,z1)+border)+1, STEP):
                d = max(0, min(self.length, (x-x0)*nz-(z-z0)*nx))
                if (x-x0-nz*d)**2+(z-z0+nx*d)**2 <= border**2:
                    y = y0 + (y1-y0)*d/self.length
                    cuts[x,z] = min(cuts.get((x,z), math.inf), y)

    def point(self, t, side, dy=0):
        x, y, z = self.a
        bx, by, bz = self.b
        ax, az = self.a_normal
        cx, cz = self.b_normal
        return (x+(bx-x)*t + side*(ax+(cx-ax)*t),
                y+(by-y)*t+dy,
                z+(bz-z)*t + side*(az+(cz-az)*t))

    def emit(self, batch, lod):
        r, e, length, p = self.r, self.edge, self.length, self.point
        surface, grip = e["surface"], e["grip"]

        def strip(left, right, y=0, start=0, stop=1):
            return (p(start,left,y), p(start,right,y), p(stop,right,y), p(stop,left,y))

        if batch.physics:
            batch.face(ROAD, strip(-r-1.6, r+1.6), extras={"collider": "road", "hidden": True})
        tag = {"surface": surface, "grip": grip}
        band = f"Track_Surface_{surface.title()}_{round(grip*100)}"
        batch.face(band, strip(-r,r), ROAD_COLORS[surface], extras=tag, roughness=.84)
        if e["bridge"] or e["layer"] > 0:
            for dx in (-r-.1,r+.1):
                rail = [p(0,dx,-.65), p(1,dx,-.65), p(1,dx,1.), p(0,dx,1.)]
                if batch.physics:
                    batch.wall(rail)
                else:
                    batch.face("Bridge_Parapet", rail, (.57,.53,.45))
            if not batch.physics:
                batch.face("Bridge_Deck", strip(-r-.1, r+.1, -.65), (.32,.30,.27))
        if lod or surface != "road":
            return
        # Suppress kerbs and lane paint around junctions and side-street openings.
        s = min(1, self.clear_a/length)
        t = max(0, 1-self.clear_b/length)
        if t <= s:
            return
        for sign in (-1,1):
            outside = sign*(r+.32)
            batch.face("Track_Surface_Kerb", strip(sign*r, outside, .04, s, t), (.48,.43,.36),
                       extras={"surface": "kerb", "grip": .89}, material_extras={"depthOffset": -2})
            if not batch.physics and r > 2.2:
                batch.face("Edge_Stripe", strip(sign*(r-.28), sign*(r-.16), .012, s, t),
                           (.94,.83,.55), material_extras={"depthOffset": -2})
        if batch.physics:
            return
        first = self.start_m
        # Roadside lighting is visual only. Never infer an obstruction from
        # a procedural prop or place one at a side-street opening.
        if r >= 3.4 and not e["bridge"]:
            for station in range(math.ceil(first/42)*42, math.ceil(first+length), 42):
                u = (station-first)/length
                if s <= u < t:
                    self.lamp(batch, u, station//42)
        for lane in range(1, e["lanes"]):
            dx = lane*2*r/e["lanes"]-r
            for station in range(math.floor(first/9)*9, math.ceil(first+length), 9):
                u, v = max(s,(station-first)/length), min(t,(station+3-first)/length)
                if v > u:
                    batch.face("Lane_Dashes", strip(dx-.07,dx+.07,.014,u,v), (.88,.87,.8),
                               material_extras={"depthOffset": -2})

    def lamp(self, batch, t, index):
        side = -1 if index % 2 else 1
        x,y,z = self.point(t, side*(self.r+.75))
        nx, nz = self.norm
        group = f"Prop_{index%4}"
        for dx,dz in ((.07,0), (0,.07)):
            batch.face(group+"_Steel", [(x-dx,y-.8,z-dz), (x+dx,y-.8,z+dz),
                                        (x+dx,y+7,z+dz), (x-dx,y+7,z-dz)], (.19,.2,.22), metallic=.38)
        dx, dz = -1.45*side*nx, -1.45*side*nz
        batch.face(group+"_Steel", [(x,y+6.9,z), (x,y+7.04,z),
                                    (x+dx,y+7.04,z+dz), (x+dx,y+6.9,z+dz)], (.19,.2,.22), metallic=.38)
        lamp = [(x+dx*f+.18*d*nz,y+6.89,z+dz*f-.18*d*nx) for f,d in ((.6,1),(.6,-1),(1,-1),(1,1))]
        batch.face(group+"_Light", lamp, (.94,.87,.7), emissive=(1,.84,.52),
                   material_extras={"nightEmissive": {"day": 0, "night": 2.8}})


def road_index(graph):
    indexed, ends, offsets, cuts = defaultdict(list), defaultdict(list), defaultdict(float), {}
    for edge in graph["edges"]:
        segment = Segment(edge, graph["nodes"], offsets[edge["way"]])
        if segment.length < .01:
            continue
        offsets[edge["way"]] += segment.length
        ends[edge["a"]].append((segment, 1))
        ends[edge["b"]].append((segment, -1))
        for key in bins((segment.a, segment.b), 2*(segment.r+1.6)):
            indexed[key].append(segment)
        segment.adjust_terrain(cuts)

    # Use one bisector and one miter length at each ordinary road bend. Strips
    # that meet in a junction instead overlap and share the node's elevation.
    for links in ends.values():
        clearance = max(s.r for s,_ in links)+1 if len(links)>2 else 0
        for seg, sign in links:
            if sign == 1:
                seg.clear_a = clearance
            else:
                seg.clear_b = clearance
        if len(links) == 2:
            (a, sa), (b, sb) = links
            ax, az = a.norm
            bx, bz = b.norm
            denom = 1 - sa*sb*(ax*bx+az*bz)
            if denom > .5:
                miter = ((ax-sa*sb*bx)/denom, (az-sa*sb*bz)/denom)
                setattr(a, "a_normal" if sa == 1 else "b_normal", miter)
                setattr(b, "a_normal" if sb == 1 else "b_normal", tuple(-sa*sb*v for v in miter))
    return indexed, cuts


def choose_spawn(graph):
    """Prefer named, wide, paved roads in the interior. Face in the legal direction."""
    nodes = graph["nodes"]
    grid = graph["terrain"]
    cx = grid["x"]+(grid["cols"]-1)*grid["step"]/2
    cz = grid["z"]+(grid["rows"]-1)*grid["step"]/2
    if graph["synthetic"]:
        cx = cz = 0
    def score(e):
        a = nodes[e["a"]]
        return (e["surface"] != "road", e["width"] < 6, e["bridge"],
                not e["name"], -min(e["width"],9), math.hypot(a["x"]-cx,a["z"]-cz))
    e = min(graph["edges"], key=score)
    a, b = nodes[e["a"]], nodes[e["b"]]
    heading = math.atan2(b["x"]-a["x"], a["z"]-b["z"])
    return dict(x=a["x"], y=a["y"], z=a["z"], heading=heading)


def infill(graph):
    """Visual proxies for roads-only extracts. No estimated object becomes a wall."""
    rng = random.Random(402)
    occupied = defaultdict(list)
    segments = []
    def cells(x, z, r):
        for i in range(math.floor((x-r)/32), math.floor((x+r)/32)+1):
            for j in range(math.floor((z-r)/32), math.floor((z+r)/32)+1):
                yield i,j

    def mark(x,z,r):
        for key in cells(x,z,r):
            occupied[key].append((x,z,r))

    offsets = defaultdict(float)
    for e in graph["edges"]:
        seg = Segment(e, graph["nodes"], offsets[e["way"]])
        if seg.length < .01:
            continue
        offsets[e["way"]] += seg.length
        segments.append(seg)
        n = math.ceil(seg.length/3)
        for k in range(n+1):
            x,_,z = seg.point(k/n,0)
            mark(x,z,seg.r+1.6)

    for seg in segments:
        if seg.edge["bridge"]:
            continue
        start = seg.start_m
        for station in range(math.ceil(start/21)*21, math.ceil(start+seg.length), 21):
            t = (station-start)/seg.length
            for side in (-1,1):
                tree_only = seg.edge["name"] == "Ring Road" and side*seg.norm[1] < 0
                kind = "tree" if tree_only or rng.random() < .27 else "building"
                a, b = rng.uniform(4,8), rng.uniform(4,6)
                radius = 2.8 if kind == "tree" else math.hypot(a,b)
                x,y,z = seg.point(t,side*(seg.r+radius+rng.uniform(2,5)))
                if any((x-u)**2+(z-v)**2 < (radius+r)**2
                       for cell in cells(x,z,radius) for u,v,r in occupied[cell]):
                    continue
                mark(x,z,radius)
                nx,nz = seg.norm
                if kind == "tree":
                    points, height = [(x,y,z)], rng.uniform(5.5,8)
                else:
                    points = [(x+dx*nz+dz*nx,y,z-dx*nx+dz*nz)
                              for dx,dz in [(-a,-b), (-a,b), (a,b), (a,-b)]]
                    height = rng.choice([2,2,2,3,3,4,5,6])*3.1
                yield dict(kind=kind, points=points, id=f"{seg.edge['way']}-{station}-{side}",
                           height=height, tags={}, estimated=True)


def build(graph, out, compress=True, estimated_scenery=False):
    if graph["schema"] != 1 or not graph["edges"]:
        raise ValueError("Expected road_graph.json schema 1 with at least one drivable edge")
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    grid = graph["terrain"]
    roads, cuts = road_index(graph)
    features = defaultdict(list)
    if estimated_scenery and graph["features"]:
        raise ValueError("Procedural infill is for roads-only graphs")
    for feature in infill(graph) if estimated_scenery else graph["features"]:
        margin = max(3., feature["height"]*.4) if feature["kind"] == "tree" else 0
        for key in bins(feature["points"], margin):
            features[key].append(feature)
    manifest = dict(version=1, tileSizeM=SIZE, origin=graph["origin"], synthetic=graph["synthetic"],
                    estimatedScenery=estimated_scenery, estimatedElevation=graph.get("estimatedElevation", False),
                    attribution=graph["attribution"], spawn=choose_spawn(graph), tiles={})
    tile_ids = set(roads) | set(features)
    for x in range(math.floor(grid["x"]/SIZE), math.ceil((grid["x"]+(grid["cols"]-1)*grid["step"])/SIZE)):
        for z in range(math.floor(grid["z"]/SIZE), math.ceil((grid["z"]+(grid["rows"]-1)*grid["step"])/SIZE)):
            tile_ids.add((x,z))
    files = []
    def compress_pending():
        if compress and files:
            subprocess.run(["node", str(Path(__file__).with_name("meshopt.mjs")), "--batch"],
                           input=json.dumps(files), text=True, check=True)
        files.clear()

    for x, z in sorted(tile_ids):
        tile_id = f"tile_{x}_{z}"
        (out/tile_id).mkdir(exist_ok=True)
        origin = x*SIZE, 0, z*SIZE
        bounds = x*SIZE, z*SIZE, (x+1)*SIZE, (z+1)*SIZE
        info = dict(x=x, z=z)
        for name, filename, lod, physics in (("lod0", "visual_lod0", 0, False),
                                              ("lod1", "visual_lod1", 1, False),
                                              ("collider", "collider", 0, True)):
            batch = Batch(origin, bounds, physics)
            terrain(batch, grid, cuts, lod)
            for segment in roads[x,z]:
                segment.emit(batch, lod)
            add_scenery(batch, features[x,z], lod)
            g = GLB()
            batch.flush(g)
            info[name] = f"{tile_id}/{filename}.glb"
            path = out/info[name]
            g.write(path)
            files.append(str(path))
        manifest["tiles"][tile_id] = info
        # Cap temporary disk use on region-scale builds at 32 uncompressed tiles.
        if len(files) >= 96:
            compress_pending()
    compress_pending()
    (out/"world_manifest.json").write_text(json.dumps(manifest, indent=2, allow_nan=False)+"\n", encoding="utf8")
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--graph", type=Path, default=DEFAULT/"road_graph.json")
    parser.add_argument("--out", type=Path, default=DEFAULT)
    parser.add_argument("--no-compress", action="store_true", help="Emit ordinary GLB for debugging only")
    parser.add_argument("--infill", action="store_true", help="Visual-only procedural blocks for roads-only extracts")
    args = parser.parse_args()
    graph = json.loads(args.graph.read_text(encoding="utf8"))
    manifest = build(graph, args.out, not args.no_compress, args.infill)
    print(f"{args.out}: {len(manifest['tiles'])} tiles, synthetic={manifest['synthetic']}")


if __name__ == "__main__":
    main()
