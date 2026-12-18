"""Compile an IndoLibre road_graph.json into 500 m tile-local GLBs."""
from __future__ import annotations

import argparse
import hashlib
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
    from . import placement
else:
    from glb import GLB
    import placement

SIZE = 500
DEFAULT = Path("public/world/cuttack")
WALL = "Track_Collider_Wall"
ROAD = "Track_Collider_Road"
GROUND = "Terrain"
ROAD_COLORS = {"road": (.097, .104, .119), "gravel": (.36, .28, .21), "grass": (.19, .26, .11)}
FACADES = ((.93, .80, .62), (.94, .90, .87), (.87, .62, .49), (.64, .82, .80), (.77, .76, .68))
GLB_BUDGET = {"lod0": 2 << 20, "lod1": 256 << 10, "collider": 1 << 20}
FLOAT3 = struct.Struct("<fff")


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


def simple(pts):
    """Reject crossings, self-touching edges and zero-length backtracking walls."""
    if len(pts) < 3 or len({(p[0], p[2]) for p in pts}) != len(pts):
        return False
    segments = []
    for i, b in enumerate(pts):
        a = pts[i-1]
        c = pts[(i+1) % len(pts)]
        if abs(cross(a, b, c)) < 1e-9 and (a[0]-b[0])*(c[0]-b[0]) + (a[2]-b[2])*(c[2]-b[2]) > 0:
            return False
        segments.append((min(a[0], b[0]), max(a[0], b[0]), min(a[2], b[2]), max(a[2], b[2]), i, a, b))
    active = []
    for left, right, low, high, i, a, b in sorted(segments):
        active = [s for s in active if s[0] >= left]
        for _, lo, hi, j, p, q in active:
            if lo > high or hi < low or abs(i-j) in (1, len(pts)-1):
                continue
            if cross(a, b, p)*cross(a, b, q) <= 0 and cross(p, q, a)*cross(p, q, b) <= 0:
                return False
        active.append((right, low, high, i, a, b))
    return True


def triangles(points):
    """Ear clip simple concave outlines. Never fan across a malformed polygon."""
    pts = ring(points)
    if simple(pts):
        yield from _ears(pts)


def _ears(pts):
    faces = []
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
                faces.append((b, c, a))
                pts.pop(i-1)
                break
        else:
            return
    yield from faces


def prepare_features(features, audit):
    """Prepare footprint topology once, before splitting into tiles or LODs."""
    ready, pending = [], []

    def reject(f):
        audit["invalidPolygons"] += 1
        if len(audit["rejectedIds"]) < 20:
            audit["rejectedIds"].append(str(f["id"]))

    def area2(points):
        return abs(math.fsum(cross(points[0], points[i-1], points[i]) for i in range(2, len(points))))

    def accept(f, rings, faces):
        # Do not invent walls or a partial roof if the source outline is ambiguous.
        expected = area2(rings[0]) - sum(map(area2, rings[1:]))
        actual = math.fsum(abs(cross(*t)) for t in faces)
        if expected < 1e-5 or not math.isclose(expected, actual, rel_tol=1e-7, abs_tol=1e-5):
            reject(f)
            return
        ready.append(dict(f, points=rings[0], holes=rings[1:], _triangles=faces))

    for f in features:
        if f["kind"] not in ("building", "water", "park"):
            ready.append(f)
            continue
        rings = [ring(p) for p in (f["points"], *f.get("holes", []))]
        if any(len(r) < 3 for r in rings):
            reject(f)
        elif len(rings) == 1 and len(rings[0]) < 64 and simple(rings[0]):
            accept(f, rings, list(_ears(rings[0].copy())))
        elif f["kind"] == "building" and not all(map(simple, rings)):
            reject(f)
        else:
            # Concave rivers can be split by the region boundary. Triangulate
            # the whole clipped ring once; cutting it per tile can fill islands.
            pending.append((f, rings))
    if pending:
        result = subprocess.run(["node", str(Path(__file__).with_name("triangulate.mjs"))],
                                input=json.dumps([rings for _, rings in pending]),
                                text=True, capture_output=True, check=True)
        for (f, rings), indices in zip(pending, json.loads(result.stdout), strict=True):
            pts = [p for r in rings for p in r]
            faces = []
            for a, b, c in indices:
                tri = (pts[a], pts[b], pts[c])
                if abs(cross(*tri)) > 1e-9:
                    faces.append(tri if cross(*tri) < 0 else tri[::-1])
            accept(f, rings, faces)
    return ready


@lru_cache(maxsize=2)
def facade_png(emissive):
    """Generate a Four bays per floor, with recessed entries and shutters on the bottom row."""
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag+data))

    pixels = bytearray()
    for y in range(256):
        pixels.append(0)
        for x in range(128):
            u, v = x % 32, y % 32
            bay, floor = x//32, y//32
            entrance = floor == 7 and bay in (0, 2)
            shutter = floor == 7 and bay == 3
            balcony = floor != 7 and (floor + bay) % 3 == 0
            left = (9, 5, 7, 4)[bay]
            bottom = 28 if entrance or balcony else 20
            glass = left <= u < 32-left and 7 <= v <= bottom and u not in (15, 16) and v != 11
            lit = (bay*13 + floor*7) % 5 < 2
            if emissive:
                color = (255, 195, 123) if glass and lit and not shutter else (0, 0, 0)
            elif v < 3 or v >= 30:
                color = (175, 165, 149) if v != 2 else (120, 112, 101)
            elif shutter and 3 <= u <= 28 and v >= 6:
                color = (101, 118, 119) if v % 3 else (69, 78, 87)
            elif balcony and 2 <= u <= 29 and (v in (18, 19, 27, 28) or (19 < v < 27 and u % 3 == 0)):
                color = (76, 73, 66)
            elif left-3 <= u <= 34-left and v in (4, 5, 6):
                color = (236, 225, 205) if v == 4 else (133, 124, 110)
            elif glass:
                color = (64+v, 79+v, 92+v) if lit else (42+v, 58+v, 78+v)
            elif left-1 <= u <= 32-left and 7 <= v <= bottom+1:
                color = (96, 86, 76)
            elif v == bottom+2 and left-2 <= u <= 33-left:
                color = (251, 241, 217)
            else:
                color = (226, 225, 219)
            pixels.extend(color)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 128, 256, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(pixels)) + chunk(b"IEND", b""))


def valid_face(a, b, c, horizontal):
    # Check the actual float32 geometry, including collapsed slivers at a seam.
    y = -cross(a, b, c)
    if horizontal:
        return abs(y) > 1e-8
    if abs(y) > 1e-8:
        return True
    return max(abs((b[1]-a[1])*(c[i]-a[i]) - (b[i]-a[i])*(c[1]-a[1])) for i in (0, 2)) > 1e-8


class Batch:
    """One mesh per material/surface, independent of the number of buildings."""
    def __init__(self, origin=(0, 0, 0), bounds=None, physics=False):
        self.origin, self.bounds, self.physics = origin, bounds, physics
        self.groups = {}
        self.clearance = None
        self.vegetation = []
        self.terrain_indices = {}

    def face(self, name, poly, color=(.3, .3, .3), **opts):
        if name == GROUND:
            # Terrain already shares the exact tile lattice. Index vertices so
            # the near mesh needs 676 positions instead of 2,500 per tile.
            verts, indices, *_ = self.groups.setdefault(name, ([], [], [], color, opts))
            face = []
            for p in poly:
                key = self.terrain_indices.setdefault(p, len(verts))
                if key == len(verts):
                    verts.append((p[0]-self.origin[0], p[1]-self.origin[1], p[2]-self.origin[2]))
                face.append(key)
            for j in range(1, len(face)-1):
                indices.extend((face[0], face[j], face[j+1]))
            return
        if self.bounds:
            poly = clip(poly, self.bounds)
        if len(poly) < 3:
            return
        # Boundary-only vertical faces belong to the tile on their positive side.
        if self.bounds and any(all(p[axis] == edge for p in poly)
                               for axis, edge in ((0, self.bounds[2]), (2, self.bounds[3]))):
            return
        x, y, z = self.origin
        points = [FLOAT3.unpack(FLOAT3.pack(p[0]-x, p[1]-y, p[2]-z)) for p in poly]
        horizontal = name == ROAD or name.startswith("Track_Surface_")
        faces = [j for j in range(1, len(points)-1)
                 if valid_face(points[0], points[j], points[j+1], horizontal)]
        if not faces:
            return
        verts, indices, uv, _, _ = self.groups.setdefault(name, ([], [], [], color, opts))
        n = len(verts)
        verts.extend(points)
        if len(poly[0]) > 3:
            uv.extend(p[3:] for p in poly)
        for j in faces:
            if horizontal and cross(points[0], points[j], points[j+1]) > 0:
                indices.extend((n, n+j+1, n+j))
            else:
                indices.extend((n, n+j, n+j+1))

    def wall(self, poly):
        self.face(WALL, poly, extras={"collider": "wall", "hidden": True})

    def flush(self, g):
        if self.vegetation:
            g.doc["scenes"][0].setdefault("extras", {})["vegetation"] = self.vegetation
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


def _roof(batch, feature, top, pitch, shape):
    """Keep the XZ silhouette and all courtyard holes, even in the distant mesh."""
    if not pitch:
        for tri in feature["_triangles"]:
            batch.face("Roof_Slab", [(x, top, z) for x, _, z in tri], (.47, .43, .37))
        return
    base = [(x, top, z) for x, _, z in feature["points"]]
    cx = sum(p[0] for p in base)/len(base)
    cz = sum(p[2] for p in base)/len(base)
    apex = (cx, top+pitch, cz)
    tile = (.48, .19, .095)
    if shape == "dome":
        # Elevate successively smaller copies of the source perimeter.
        prev = base
        tile = (.46, .50, .47)
        for angle in (math.pi/6, math.pi/3):
            ring = [(cx+(x-cx)*math.cos(angle), top+pitch*math.sin(angle),
                     cz+(z-cz)*math.cos(angle)) for x, _, z in base]
            for i, p in enumerate(ring):
                batch.face("Roof_Tile", (prev[i-1], prev[i], p, ring[i-1]), tile)
            prev = ring
        base = prev
    elif len(base) == 4 and shape in ("gabled", "hipped"):
        if math.dist(base[0], base[1]) < math.dist(base[1], base[2]):
            base = base[1:] + base[:1]
        def ridge(p, q):
            t = .5 if shape == "gabled" else .31
            return (cx+(p[0]+q[0]-2*cx)*t, top+pitch, cz+(p[2]+q[2]-2*cz)*t)
        a, b, c, d = base
        start, end = ridge(a, d), ridge(b, c)
        for face in ((a,b,end,start), (b,c,end), (c,d,start,end), (d,a,start)):
            batch.face("Roof_Tile", face, tile)
        return
    for i, p in enumerate(base):
        batch.face("Roof_Tile", (base[i-1], p, apex), tile)


def building(batch, feature, lod, seed):
    outline = feature["points"]
    holes = feature.get("holes", [])
    base = min(p[1] for p in outline)
    y0 = base-.8
    height = feature["height"]
    shape = feature.get("roofShape") or feature.get("tags", {}).get("roof:shape", "flat")
    pitch = min(2.8, height*.22) if (not holes and
            shape in ("pyramidal", "hipped", "gabled", "dome") and
            all(cross(outline[i-2], outline[i-1], p) <= 0 for i, p in enumerate(outline))) else 0
    top = base + height - pitch
    style = {"hospital": 1, "school": 0, "temple": 2, "mosque": 3, "warehouse": 4,
             "apartments": 1}.get(feature.get("buildingType"), seed % len(FACADES))
    if lod > 1 and feature.get("estimated") and height < (0, 5, 10, 20, math.inf)[lod]:
        return
    # Face ranges describe the triangles that survived tile clipping. A large
    # roof may have no walls on this tile and a wall on the positive boundary
    # belongs only to the adjoining tile.
    facade = f"Facade_{style}"
    parts = (WALL,) if batch.physics else (facade, "Roof_Tile" if pitch else "Roof_Slab")
    starts = {key: len(batch.groups[key][1])//3 if key in batch.groups else 0 for key in parts}
    for boundary in [outline, *holes]:
        for i, (x, _, z) in enumerate(boundary):
            u, _, w = boundary[i-1]
            quad = [(u, y0, w), (x, y0, z), (x, top, z), (u, top, w)]
            if batch.physics:
                batch.wall(quad)
            else:
                if not lod:
                    # Anchor the entry row to the base, including the buried foundation.
                    bays = max(1, round(math.hypot(x-u, z-w)/3.5))
                    floors = max(1, round((top-base)/3.2))
                    left = ((seed+i) % 4)/4
                    right = left + bays/4
                    upper = 1 - floors/8
                    lower = 1 + (base-y0)*floors/(8*(top-base))
                    uv = ((left, lower), (right, lower), (right, upper), (left, upper))
                    quad = [(*p, *coord) for p, coord in zip(quad, uv)]
                batch.face(facade, quad, FACADES[style])
                if not lod and height >= 2.5:
                    for key, low, high, color in (
                        ("Building_Plinth", y0, base+.35, (.23,.21,.19)),
                        ("Building_Cornice", top-.18, top, (.76,.70,.59)),
                    ):
                        batch.face(key, ((u,low,w),(x,low,z),(x,high,z),(u,high,w)),
                                   color, material_extras={"depthOffset": -2})
    if not batch.physics:
        _roof(batch, feature, top, pitch, shape)
    if not feature.get("estimated"):
        for key, first in starts.items():
            if key not in batch.groups:
                continue
            group = batch.groups[key]
            count = len(group[1])//3-first
            if count:
                group[4].setdefault("extras", {}).setdefault("buildingRanges", []).append(
                    dict(id=feature["id"], name=feature.get("name", ""), roofShape=shape,
                         height=height, firstTriangle=first, triangleCount=count))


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


def drape(batch, tri):
    """Intersect a map triangle with the exact terrain triangles beneath it.

    A long river has sparse vertices in its interior. Interpolating height
    across its entire width can make its surface obscure roads or disappear
    under the banks. Clip the terrain against the footprint, preserving Y.
    """
    if not batch.bounds or GROUND not in batch.groups:
        yield [(x, y-.04, z) for x, y, z in tri]
        return
    local = clip(tri, batch.bounds)
    if not local:
        return
    x0, _, z0 = batch.origin
    step = batch.terrain_step
    if not hasattr(batch, "ground_cells"):
        batch.ground_cells = defaultdict(list)
        verts, indices, *_ = batch.groups[GROUND]
        for i in range(0, len(indices), 3):
            face = [verts[j] for j in indices[i:i+3]]
            key = tuple(int(min(p[axis] for p in face)//step) for axis in (0, 2))
            batch.ground_cells[key].append([(x+x0,y+.035,z+z0) for x,y,z in face])

    def cells(axis, origin):
        low = max(0, min(p[axis] for p in local) - origin)
        high = min(SIZE, max(p[axis] for p in local) - origin)
        return range(math.floor(low/step), math.ceil(high/step))

    for i in cells(0, x0):
        for j in cells(2, z0):
            for face in batch.ground_cells.get((i,j), ()):
                for k, b in enumerate(tri):
                    a = tri[k-1]
                    clipped = []
                    prev = face[-1]
                    d = cross(a,b,prev)
                    for p in face:
                        e = cross(a,b,p)
                        if d*e < 0:
                            t = d/(d-e)
                            clipped.append(tuple(c+t*(v-c) for c,v in zip(prev,p)))
                        if e <= 0:
                            clipped.append(p)
                        prev, d = p, e
                    if len(clipped) < 3:
                        break
                    face = clipped
                else:
                    yield face


GREEN = {"park": (.119,.268,.071), "garden": (.15,.31,.086), "scrub": (.174,.214,.089),
         "wood": (.057,.154,.052), "forest": (.053,.13,.042), "orchard": (.131,.228,.054),
         "meadow": (.245,.324,.103), "grass": (.158,.298,.070), "grassland": (.242,.301,.113),
         "pitch": (.095,.234,.085), "stadium": (.082,.214,.063), "recreation_ground": (.224,.253,.119)}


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
            if kind == "tree" and not lod and batch.clearance is None:
                tree(batch, pts[0], f["height"], seed)
            if kind in ("water", "park"):
                water = kind == "water"
                green = f.get("greenType")
                layer = "Green_"+green if green and not water else kind.title()
                color = (.033, .121, .148) if water else GREEN.get(green, (.13,.33,.10))
                for tri in f["_triangles"]:
                    for patch in drape(batch, tri):
                        batch.face(layer, patch, color, roughness=.19 if water else .95,
                                   material_extras={"depthOffset": -2 if water else -1})


def scenery(g, features, origin=(0,0,0), lod=0):
    """Shared entry point for the street-circuit corridor compiler."""
    batch = Batch(origin)
    add_scenery(batch, prepare_features(features, dict(invalidPolygons=0, rejectedIds=[])), lod)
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


# ESA WorldCover v200 classes. Linear RGB, interpolated on the shared terrain lattice.
LAND_COLORS = {
    10: (.073, .17, .057), 20: (.163, .235, .093), 30: (.228, .303, .135),
    40: (.313, .344, .12), 50: (.36, .315, .259), 60: (.53, .425, .287),
    80: (.034, .115, .132), 90: (.105, .192, .126), 95: (.068, .155, .093),
}


def land_color(cover, x, z):
    i = round((x-cover["x"])/cover["step"])
    j = round((z-cover["z"])/cover["step"])
    return LAND_COLORS.get(cover["classes"][j*cover["cols"]+i], LAND_COLORS[30])


def terrain(batch, grid, cuts, lod):
    x0, _, z0 = batch.origin

    @lru_cache(maxsize=None)
    def point(x, z):
        y = min(dem(grid, x, z), cuts.get((x, z), math.inf))
        return x, y-.14, z

    def paint(poly):
        batch.face(GROUND, poly, (.228, .303, .135), extras={"surface": "grass", "grip": .58})

    step = STEP * (3 if lod else 1)
    batch.terrain_step = step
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


def _mark_river_sides(graph, roads):
    """Find the river-facing carriageway of Ring Road using mapped bank edges.

    A normal ray also crosses the opposite carriageway of a divided road.
    Place the slope on the outermost lane group, never in the median.
    """
    banks = defaultdict(list)
    reach = 320
    for feature in graph.get("features", []):
        tags = feature.get("tags", {})
        if feature["kind"] != "water" or not (
            tags.get("water") == "river" or tags.get("waterway") == "riverbank" or
            feature.get("name", "").casefold() in ("mahanadi", "kathajodi", "kathajori")
        ):
            continue
        points = feature["points"]
        for i, b in enumerate(points):
            a = points[i-1]
            for key in bins((a,b), reach):
                banks[key].append((a,b))
    if not banks:
        return
    ring = defaultdict(list)
    for key, pieces in roads.items():
        for seg in pieces:
            if isinstance(seg, Segment) and "ring road" in seg.edge.get("name", "").casefold():
                ring[key].append(seg)

    def ray(a, b):
        # Signed perpendicular distance from the road midpoint to this edge.
        ax = (a[0]-x)*nz - (a[2]-z)*nx
        bx = (b[0]-x)*nz - (b[2]-z)*nx
        if ax*bx > 0 or ax == bx:
            return math.inf
        t = ax/(ax-bx)
        return (a[0]-x+t*(b[0]-a[0]))*nx + (a[2]-z+t*(b[2]-a[2]))*nz

    for key, pieces in ring.items():
        for seg in pieces:
            x, _, z = seg.point(.5, 0)
            if key != (x//SIZE, z//SIZE):
                continue
            nx, nz = seg.norm
            d = min((ray(a,b) for a,b in banks.get(key, ())), key=abs, default=math.inf)
            if abs(d) > reach:
                continue
            sign = 1 if d > 0 else -1
            neighbours = (other for ix in (-1,0,1) for iz in (-1,0,1)
                          for other in ring.get((key[0]+ix, key[1]+iz), ())
                          if other is not seg and abs(nx*other.norm[0]+nz*other.norm[1]) > .8)
            if not any(0 < sign*ray(other.a,other.b) < min(32, abs(d)) for other in neighbours):
                seg.river_side = sign


class Segment:
    river_side = 0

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

    def _verges(self, batch, s, t):
        """Check complete verge polygons once, before per-tile clipping."""
        e = self.edge
        if e["bridge"] or e["layer"] > 0 or e.get("tunnel"):
            return
        urban = e.get("highway") in ("primary", "secondary", "tertiary", "residential", "unclassified")
        sidewalk = e.get("sidewalk", "both" if urban and self.r >= 2.2 else "no")
        clearance = getattr(batch, "clearance", None)
        for sign, side in ((-1, "left"), (1, "right")):
            walk = sidewalk in ("yes", "both", side)
            bank = self.river_side == sign or (not self.river_side and e.get("embankment"))
            if not (walk or bank or urban):
                continue
            # The visible kerb is 22 cm wide. Narrow the footway if another
            # road or slip lane consumes the space at this junction.
            width = 1.6 if walk else .22
            def clear(w):
                if clearance is None:
                    return True
                inside, outer = sign*self.r, sign*(self.r+w)
                return clearance.clear_road([self.point(s, inside), self.point(s, outer),
                                             self.point(t, outer), self.point(t, inside)], ignore=self)
            if bank and not clear(width+2.6):
                bank = False
            if not bank and not clear(width):
                if not walk or not clear(.22):
                    continue
                width = .22
            yield sign, width, bank

    def emit(self, batch, lod):
        r, e, length, p = self.r, self.edge, self.length, self.point
        surface, grip = e["surface"], e["grip"]

        def strip(left, right, y=0, start=0, stop=1):
            return (p(start,left,y), p(start,right,y), p(stop,right,y), p(stop,left,y))

        if batch.physics:
            batch.face(ROAD, strip(-r-1.6, r+1.6), extras={"collider": "road", "hidden": True})
        tag = {"surface": surface, "grip": grip}
        band = f"Track_Surface_{surface.title()}_{round(grip*100)}"
        road = strip(-r,r)
        if not batch.physics and surface == "road":
            # U runs from 0 to lane count, V is continuous distance along the
            # OSM way. The clipper interpolates both at tile boundaries.
            road = [(*v, lane, self.start_m+d) for v, lane, d in
                    zip(road, (0,e["lanes"],e["lanes"],0), (0,0,length,length))]
        batch.face(band, road, ROAD_COLORS[surface], extras=tag, roughness=.84)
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
        if not batch.physics and e["layer"] == 0 and not e["bridge"]:
            # DEM cuts follow the lowest adjacent road. The roadbed must still
            # reach that ground on the uphill side of a split or a driveway.
            for d in (-r,r):
                batch.face("Roadbed", (p(0,d),p(1,d),p(1,d,-3.2),p(0,d,-3.2)), (.16,.14,.112))
        # Suppress kerbs and lane paint around junctions and side-street openings.
        s = min(1, self.clear_a/length)
        t = max(0, 1-self.clear_b/length)
        if t <= s:
            return
        if not hasattr(self, "verges"):
            self.verges = tuple(self._verges(batch, s, t))
        for sign, width, bank in self.verges:
            inside, lip, outside = sign*r, sign*(r+.22), sign*(r+width)
            batch.face("Track_Surface_Kerb", strip(inside, lip, .105, s, t), (.54,.51,.45),
                       extras={"surface": "kerb", "grip": .89})
            if batch.physics:
                continue

            def panel(name, left, h0, right, h1, color):
                batch.face(name, (p(s,left,h0),p(s,right,h1),p(t,right,h1),p(t,left,h0)), color)

            panel("Kerb_Face", inside, -.035, inside, .105, (.42,.39,.35))
            if width > .22:
                panel("Sidewalk", lip, .105, outside, .10, (.44,.39,.33))
            # At transitions the top and side alone form an open shell. Close
            # the full cross section wherever the next verge does not continue.
            for u, neighbour in ((s,getattr(self, "next_a", None)), (t,getattr(self, "next_b", None))):
                if neighbour is not None:
                    other,flip = neighbour
                    if not hasattr(other, "verges"):
                        a = min(1,other.clear_a/other.length)
                        b = max(0,1-other.clear_b/other.length)
                        other.verges = (tuple(other._verges(batch,a,b)) if a<b and
                                        other.edge["surface"]=="road" else ())
                    if (sign*flip, width, bank) in other.verges:
                        continue
                batch.face("Kerb_Face", (p(u,inside,.105),p(u,lip,.105),p(u,outside,.1),
                                         p(u,outside,-3.2),p(u,inside,-3.2)), (.42,.39,.35))
                if bank:
                    batch.face("Embankment_Crown", (p(u,outside,.1),p(u,outside,.48),
                               p(u,outside+sign*.35,.48),p(u,outside+sign*2.6,-1.4),
                               p(u,outside,-1.4)), (.39,.36,.30))
            if bank:
                crown = outside + sign*.35
                panel("Embankment_Crown", outside, .1, outside, .48, (.48,.45,.38))
                panel("Embankment_Crown", outside, .48, crown, .48, (.48,.45,.38))
                panel("Embankment_Riprap", crown, .48, outside+sign*2.6, -1.4, (.27,.26,.23))
            else:
                panel("Kerb_Face", outside, .10, outside, -3.2, (.42,.39,.35))
        if batch.physics:
            return
        first = self.start_m
        # Roadside lighting is visual only. Never infer an obstruction from
        # a procedural prop or place one at a side-street opening.
        if r >= 2.75 and not e["bridge"] and e.get("lit") != "no" and e.get("layer",0)==0:
            for station in range(math.ceil(first/42)*42, math.ceil(first+length), 42):
                u = (station-first)/length
                if s <= u < t:
                    self.lamp(batch, u, station//42)
        if e.get("laneMarkings") is False:
            return
        if r > 2.2 and e["lanes"] > 1 and e.get("highway") not in ("residential","service","living_street"):
            for sign in (-1,1):
                batch.face("Edge_Stripe", strip(sign*(r-.28), sign*(r-.16), .012, s, t),
                           (.87,.85,.75), material_extras={"depthOffset": -2})
        forward = e.get("lanesForward", e["lanes"] - e.get("lanesBackward", e["lanes"]//2))
        for lane in range(1, e["lanes"]):
            dx = lane*2*r/e["lanes"]-r
            # In India forward traffic runs on the left. Distinguish the
            # opposing lane group on multi-lane undivided carriageways.
            if not e.get("oneway") and e["lanes"] >= 3 and lane == forward:
                batch.face("Centre_Line", strip(dx-.075,dx+.075,.014,s,t), (.92,.76,.37),
                           material_extras={"depthOffset": -2})
                continue
            for station in range(math.floor(first/9)*9, math.ceil(first+length), 9):
                u, v = max(s,(station-first)/length), min(t,(station+3-first)/length)
                if v > u:
                    batch.face("Lane_Dashes", strip(dx-.07,dx+.07,.014,u,v), (.88,.87,.8),
                               material_extras={"depthOffset": -2})

    def lamp(self, batch, t, index):
        # Cache the final placement or rejection for every adjacent tile that
        # clips this segment. No fragment can move independently at a seam.
        if batch.clearance is None:
            return
        placements = self.__dict__.setdefault("lamps", {})
        if index not in placements:
            placements[index] = placement.lamp(batch.clearance, self, t, index)
        if placements[index] is None:
            return
        x,y,z,side = placements[index]
        nx, nz = self.norm
        group = f"Prop_{index%4}"
        def p(f,d,h):
            return x-side*nx*f+nz*d,y+h,z-side*nz*f-nx*d
        def steel(poly):
            batch.face(group+"_Steel", poly, (.155,.175,.183), metallic=.46, roughness=.51)
        post = [(-1,-1),(-1,1),(1,1),(1,-1)]
        for i,(a,b) in enumerate(post):
            c,d = post[i-1]
            steel([p(.091*a,.091*b,-3.2),p(.091*c,.091*d,-3.2),
                   p(.054*c,.054*d,6.92),p(.054*a,.054*b,6.92)])
        for d in (-.055,.055):
            steel([p(0,d,6.78),p(.72,d,7.03),p(.72,d,7.14),p(0,d,6.91)])
        rim = [(f,d) for f,d in ((.49,.17),(.49,-.17),(1.06,-.17),(1.06,.17))]
        for i,(f,d) in enumerate(rim):
            a,b = rim[i-1]
            steel([p(f,d,7.005),p(a,b,7.005),p(a,b,7.15),p(f,d,7.15)])
        batch.face(group+"_Light", [p(f,d,7.) for f,d in rim], (.96,.92,.82), emissive=(1,.78,.46),
                   material_extras={"nightEmissive": {"day": 0, "night": 5.}})


class Corner:
    """Bevel the outside of a turn when a miter would fold a short OSM link."""
    def __init__(self, center, a, b, start, sweep):
        self.center, self.a, self.b = center, a, b
        self.start, self.sweep = start, sweep
        self.steps = math.ceil(self.sweep / (math.pi/8))

    def rim(self, i, pad=0, dy=0):
        x, y, z = self.center
        t = i / self.steps
        angle = self.start + t*self.sweep
        r = self.a.r + (self.b.r-self.a.r)*t + pad
        return x + r*math.cos(angle), y + dy, z + r*math.sin(angle)

    def footprint(self):
        for i in range(self.steps):
            yield self.center, self.rim(i+1), self.rim(i)

    def emit(self, batch, lod):
        vertex = self.rim
        surface, grip = self.a.edge["surface"], self.a.edge["grip"]
        for i, road in enumerate(self.footprint()):
            if batch.physics:
                batch.face(ROAD, [self.center, vertex(i+1, 1.6), vertex(i, 1.6)],
                           extras={"collider": "road", "hidden": True})
            if not batch.physics and surface == "road":
                lanes = self.a.edge["lanes"]
                station = self.a.start_m + (self.a.length if self.center == self.a.b else 0)
                outer = lanes if self.center == self.a.a else 0
                road = [(*v,u,station) for v,u in zip(road,(lanes/2,outer,outer))]
            batch.face(f"Track_Surface_{surface.title()}_{round(grip*100)}",
                       road, ROAD_COLORS[surface],
                       extras={"surface": surface, "grip": grip}, roughness=.84)
            if self.a.edge["bridge"] and self.b.edge["bridge"]:
                rail = [vertex(i, .1, -.65), vertex(i+1, .1, -.65),
                        vertex(i+1, .1, 1), vertex(i, .1, 1)]
                if batch.physics:
                    batch.wall(rail)
                else:
                    batch.face("Bridge_Parapet", rail, (.57,.53,.45))


def road_index(graph):
    indexed, ends, offsets, cuts = defaultdict(list), defaultdict(list), defaultdict(float), {}
    for edge in graph["edges"]:
        segment = Segment(edge, graph["nodes"], offsets[edge["way"]])
        if segment.length < .01:
            continue
        offsets[edge["way"]] += segment.length
        ends[edge["a"]].append((segment, 1))
        ends[edge["b"]].append((segment, -1))
        for key in bins((segment.a, segment.b), 2*(segment.r+4.6)):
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
                # Reserve at least 10% of each segment between adjacent miters.
                reach = abs(miter[0]*az - miter[1]*ax)
                if all(reach*(s.r+1.6) < .45*s.length for s, _ in links):
                    setattr(a, "a_normal" if sa == 1 else "b_normal", miter)
                    setattr(b, "a_normal" if sb == 1 else "b_normal", tuple(-sa*sb*v for v in miter))
                    if a.r == b.r:
                        setattr(a,"next_a" if sa==1 else "next_b",(b,-sa*sb))
                        setattr(b,"next_a" if sb==1 else "next_b",(a,-sa*sb))
                    continue
        if len(links) < 2:
            continue
        # A junction with no outgoing strip on one side leaves an uncovered
        # sector. Only fill that angle, at the shared graph-node elevation.
        directions = sorted(((math.atan2(-sign*s.norm[0], sign*s.norm[1]), s, sign)
                             for s, sign in links), key=lambda row: row[0])
        for i, (theta, b, _) in enumerate(directions):
            phi, a, sign = directions[i-1]
            sweep = theta - phi + (math.tau if i == 0 else 0) - math.pi
            if sweep > 1e-5:
                center = a.a if sign == 1 else a.b
                corner = Corner(center, a, b, phi+math.pi/2, sweep)
                for key in bins([center], max(a.r,b.r)+1.6):
                    indexed[key].append(corner)
    _mark_river_sides(graph, indexed)
    return indexed, cuts


def choose_spawn(graph):
    """Prefer named, wide, paved roads in the interior. Face in the legal direction."""
    if not graph["synthetic"] and not graph.get("estimatedElevation"):
        for key in ("green_corridor", "barabati_stadium", "mahanadi_ring_road"):
            if key in graph.get("landmarks", {}):
                return {k: graph["landmarks"][key][k] for k in ("x", "y", "z", "heading")}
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
    e = min((e for e in graph["edges"] if math.hypot(nodes[e["a"]]["x"]-nodes[e["b"]]["x"],
                                                      nodes[e["a"]]["z"]-nodes[e["b"]]["z"]) >= .01),
            key=score)
    a, b = nodes[e["a"]], nodes[e["b"]]
    heading = math.atan2(b["x"]-a["x"], a["z"]-b["z"])
    if graph["synthetic"] or graph.get("estimatedElevation"):
        return dict(x=a["x"], y=a["y"], z=a["z"], heading=heading)
    return dict(heading=heading, **{k: (a[k]+b[k])/2 for k in "xyz"})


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


def plant(batch, rows, lod):
    """Anchor each instance on the rendered triangle, including stitched LOD edges."""
    if not rows or batch.physics:
        return
    verts, idx, *_ = batch.groups[GROUND]
    step = batch.terrain_step
    lookup = defaultdict(list)
    for i in range(0,len(idx),3):
        face = [verts[k] for k in idx[i:i+3]]
        key = tuple(int(min(p[axis] for p in face)//step) for axis in (0,2))
        lookup[key].append(face)
    for row,category in rows:
        if lod and category not in ("treeNodes","treeRows") and row[6] % (2**lod):
            continue
        p = row[:3]
        for a,b,c in lookup[int(p[0]//step),int(p[2]//step)]:
            area = cross(a,b,c)
            u,v = cross(a,p,c)/area,cross(a,b,p)/area
            if min(u,v,1.-u-v) >= -1e-7:
                h = a[1]*(1-u-v)+b[1]*u+c[1]*v
                batch.vegetation.append([p[0], round(h,4), *row[2:]])
                break
        else:
            raise ValueError(f"No terrain beneath tree {row[7]} at {p} on tile {batch.origin}")


def build(graph, out, compress=True, estimated_scenery=False, graph_sha256=None, smart_infill=False):
    if graph["schema"] != 1 or not graph["edges"]:
        raise ValueError("Expected road_graph.json schema 1 with at least one drivable edge")
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    grid = graph["terrain"]
    roads, cuts = road_index(graph)
    features = defaultdict(list)
    if estimated_scenery and graph["features"]:
        raise ValueError("Procedural infill is for roads-only graphs")
    if smart_infill and (estimated_scenery or graph.get("synthetic") or graph.get("estimatedElevation")):
        raise ValueError("Smart infill requires a real graph with measured terrain")
    audit = dict(invalidPolygons=0, rejectedIds=[], simplifiedTiles=0)
    prepared = prepare_features(infill(graph) if estimated_scenery else graph["features"], audit)
    site = placement.Clearance(roads, prepared)
    plants = placement.vegetation(site, prepared, SIZE)
    if smart_infill:
        extra = prepare_features(placement.smart_blocks(graph, site), audit)
        site.counts["smartBuildings"] = len(extra)
        prepared.extend(extra)
    for feature in prepared:
        if feature["kind"] in ("tree","tree_row"):
            continue
        if feature["kind"] in ("water", "park"):
            # Long river polygons can cover hundreds of tiles. Index individual
            # triangles instead of repeating the full outline in every tile.
            patch = defaultdict(list)
            for tri in feature["_triangles"]:
                for key in bins(tri):
                    patch[key].append(tri)
            for key, faces in patch.items():
                features[key].append(dict(feature, _triangles=faces))
            continue
        for key in bins(feature["points"]):
            features[key].append(feature)
    manifest = dict(version=1, tileSizeM=SIZE, origin=graph["origin"], synthetic=graph["synthetic"],
                    estimatedScenery=estimated_scenery or bool(site.counts["smartBuildings"]),
                    estimatedElevation=graph.get("estimatedElevation", False), propPlacement=site.counts,
                    attribution=graph["attribution"], spawn=choose_spawn(graph), geometry=audit,
                    glbBudgetBytes=GLB_BUDGET, tiles={})
    for key in ("satellite", "landmarks", "sha256", "sources", "osmSource", "bounds", "demAudit", "estimatedNodeIds", "osmCounts"):
        if key in graph:
            manifest[key] = graph[key]
    if graph_sha256:
        manifest["roadGraphSha256"] = graph_sha256
    tile_ids = set(roads) | set(features) | set(plants)
    for x in range(math.floor(grid["x"]/SIZE), math.ceil((grid["x"]+(grid["cols"]-1)*grid["step"])/SIZE)):
        for z in range(math.floor(grid["z"]/SIZE), math.ceil((grid["z"]+(grid["rows"]-1)*grid["step"])/SIZE)):
            tile_ids.add((x,z))
    def emit(info, name, lod):
        x, z = info["x"], info["z"]
        origin = x*SIZE, 0, z*SIZE
        bounds = x*SIZE, z*SIZE, (x+1)*SIZE, (z+1)*SIZE
        batch = Batch(origin, bounds, name == "collider")
        batch.clearance = site
        terrain(batch, grid, cuts, lod)
        if not batch.physics and "landCover" in graph:
            verts, idx, uv, _, opts = batch.groups[GROUND]
            opts["colors"] = [land_color(graph["landCover"], origin[0]+u, origin[2]+v)
                              for u, _, v in verts]
            batch.groups[GROUND] = verts, idx, uv, (1., 1., 1.), opts
        plant(batch, plants.get((x,z)), lod)
        for segment in roads[x,z]:
            segment.emit(batch, lod)
        add_scenery(batch, features[x,z], lod)
        g = GLB()
        batch.flush(g)
        g.write(out/info[name])

    def compress_files(files):
        if compress and files:
            subprocess.run(["node", str(Path(__file__).with_name("meshopt.mjs")), "--batch"],
                           input=json.dumps(files), text=True, check=True)

    pending = []
    def compress_pending():
        compress_files([str(out/info[name]) for info in pending for name in GLB_BUDGET])
        # Thin only generated scatter and optional proxy geometry at a distance.
        # Surveyed buildings, explicit tree points and rows retain their coverage.
        if compress:
            dense = [info for info in pending if any((out/info[name]).stat().st_size > limit
                                                     for name, limit in GLB_BUDGET.items())]
            audit["simplifiedTiles"] += len(dense)
            for level in (2, 3, 4):
                if not dense:
                    break
                for info in dense:
                    emit(info, "lod1", level)
                    info["lod1Detail"] = level
                compress_files([str(out/info["lod1"]) for info in dense])
                dense = [info for info in dense if (out/info["lod1"]).stat().st_size > GLB_BUDGET["lod1"]]
        pending.clear()

    for x, z in sorted(tile_ids):
        tile_id = f"tile_{x}_{z}"
        (out/tile_id).mkdir(exist_ok=True)
        info = dict(x=x, z=z, lod0=f"{tile_id}/visual_lod0.glb",
                    lod1=f"{tile_id}/visual_lod1.glb", collider=f"{tile_id}/collider.glb")
        for name in GLB_BUDGET:
            emit(info, name, int(name == "lod1"))
        pending.append(info)
        manifest["tiles"][tile_id] = info
        # Cap temporary disk use on region-scale builds at 32 uncompressed tiles.
        if len(pending) >= 32:
            compress_pending()
    compress_pending()
    (out/"world_manifest.json").write_text(json.dumps(manifest, indent=2, allow_nan=False)+"\n", encoding="utf8")
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--graph", type=Path, default=DEFAULT/"road_graph.json")
    parser.add_argument("--out", type=Path, default=DEFAULT)
    parser.add_argument("--no-compress", action="store_true", help="Emit ordinary GLB for debugging only")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--infill", action="store_true", help="Visual-only procedural blocks for roads-only extracts")
    mode.add_argument("--smart-infill", action="store_true", help="Opt into visual proxies on empty urban parcels")
    args = parser.parse_args()
    with args.graph.open("rb") as source:
        digest = hashlib.file_digest(source, "sha256").hexdigest()
    graph = json.loads(args.graph.read_text(encoding="utf8"))
    print("OSM coverage:", graph.get("osmCounts", "legacy input"), flush=True)
    manifest = build(graph, args.out, not args.no_compress, args.infill, digest, args.smart_infill)
    print(f"{args.out}: {len(manifest['tiles'])} tiles, synthetic={manifest['synthetic']}")
    print("Geometry:", manifest["geometry"])
    print("OSM coverage:", manifest.get("osmCounts", "legacy input"))
    print("Props:", manifest["propPlacement"])


if __name__ == "__main__":
    main()
