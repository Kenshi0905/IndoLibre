"""Metric placement checks in absolute XZ space, shared across every tile and LOD."""
from collections import defaultdict
import math
import random
import zlib


def bounds(points):
    xs, zs = zip(*((p[0], p[2]) for p in points))
    return min(xs), min(zs), max(xs), max(zs)


def cells(box, size=32):
    a, b, c, d = box
    for i in range(math.floor(a/size), math.floor(c/size)+1):
        for j in range(math.floor(b/size), math.floor(d/size)+1):
            yield i, j


def square(x, z, radius):
    return x-radius, z-radius, x+radius, z+radius


def apart(a, b):
    return a[0] > b[2] or a[2] < b[0] or a[1] > b[3] or a[3] < b[1]


def disk_relation(points, x, z, radius, closed=True):
    """Return -1 outside, 0 touching the boundary or 1 strictly inside a ring.

    Distance to the closest segment catches intersections even when neither
    an object's centre nor a polygon vertex lies inside the other shape.
    """
    inside = False
    a = points[-1] if closed else points[0]
    r2 = radius*radius
    for b in points:
        dx, dz = b[0]-a[0], b[2]-a[2]
        u, v = x-a[0], z-a[2]
        if (a[2] > z) != (b[2] > z) and u < v*dx/dz:
            inside = not inside
        if (min(a[0],b[0])-radius <= x <= max(a[0],b[0])+radius and
                min(a[2],b[2])-radius <= z <= max(a[2],b[2])+radius):
            n = dx*dx + dz*dz
            t = min(1., max(0., (u*dx+v*dz)/n)) if n else 0.
            if (u-dx*t)**2 + (v-dz*t)**2 <= r2:
                return 0
        a = b
    return 1 if closed and inside else -1


def contains_disk(area, x, z, radius):
    return (disk_relation(area["points"], x, z, radius) == 1 and
            all(disk_relation(h, x, z, radius) == -1 for h in area.get("holes", ())))


def overlaps(a, b):
    """Separating-axis test for a convex sidewalk patch and an asphalt strip."""
    for ring in (a,b):
        for i,p in enumerate(ring):
            q = ring[i-1]
            nx, nz = q[2]-p[2], p[0]-q[0]
            if abs(nx)+abs(nz) < 1e-8:
                continue
            va = [nx*r[0]+nz*r[2] for r in a]
            vb = [nx*r[0]+nz*r[2] for r in b]
            if max(va) <= min(vb)+1e-7 or max(vb) <= min(va)+1e-7:
                return False
    return True


class Spatial:
    def __init__(self, size=32):
        self.data, self.size = defaultdict(list), size

    def add(self, box, item):
        row = box, item
        for cell in cells(box, self.size):
            self.data[cell].append(row)

    def query(self, box):
        seen = set()
        for cell in cells(box, self.size):
            for other, item in self.data.get(cell, ()):
                if not apart(box,other) and id(item) not in seen:
                    seen.add(id(item))
                    yield item


class Clearance:
    """Index the actual mitred road ribbons once, before any tile is clipped."""
    def __init__(self, roads, features):
        self.ribbons = Spatial()
        self.junctions = Spatial()
        self.zones = Spatial(64)
        self.occupied = Spatial(16)
        self.counts = dict.fromkeys(("streetlights","rejectedLamps","treeNodes","treeRows",
                                    "rejectedTreeNodes","rejectedRowSamples","polygonTrees",
                                    "shrubs","totalVegetation","smartBuildings"), 0)
        self.segments = []
        seen = set()
        for pieces in roads.values():
            for s in pieces:
                if s in seen:
                    continue
                seen.add(s)
                if not hasattr(s, "edge"):
                    # A conservative disk also covers every tessellated bevel.
                    self.reserve_node(s.center, max(s.a.r, s.b.r)+1.6)
                    for tri in s.footprint():
                        self.ribbons.add(bounds(tri), (s, tri, tri))
                    continue
                self.segments.append(s)
                def strip(r):
                    return (s.point(0,-r), s.point(0,r), s.point(1,r), s.point(1,-r))
                physical = strip(s.r+1.6)
                self.ribbons.add(bounds(physical), (s, strip(s.r), physical))
                if s.clear_a:
                    self.reserve_node(s.a, s.clear_a+.6)
                if s.clear_b:
                    self.reserve_node(s.b, s.clear_b+.6)
        for f in features:
            self.add_zone(f)

    def reserve_node(self, p, r):
        self.junctions.add(square(p[0], p[2], r), (p[0],p[2],r))

    def add_zone(self, f):
        self.zones.add(bounds(f["points"]), f)

    def clear_road(self, poly, ignore=None):
        for s, ribbon, _ in self.ribbons.query(bounds(poly)):
            if s is ignore:
                continue
            if overlaps(poly, ribbon):
                return False
        return True

    def clear_disk(self, x, z, radius):
        # Test both the actual 1.6 m collider band and a Euclidean 1.5 m
        # shoulder at every end cap. The small pad covers GLB float rounding.
        pad = radius+.07
        if any((x-u)**2+(z-v)**2 <= (pad+r)**2
               for u,v,r in self.junctions.query(square(x,z,pad))):
            return False
        for _, ribbon, physical in self.ribbons.query(square(x,z,pad+1.5)):
            if (disk_relation(physical,x,z,pad) >= 0 or
                    disk_relation(ribbon,x,z,pad+1.5) >= 0):
                return False
        return True

    def clear_zones(self, x, z, radius, *, all_zones=False, exclude_pitch=False, ignore=None,
                    allow_water=False):
        for f in self.zones.query(square(x,z,radius)):
            if f is ignore:
                continue
            k = f["kind"]
            if allow_water and k == "water":
                continue
            if not all_zones:
                if k in ("tree","tree_row"):
                    continue
                if k == "park" and not (exclude_pitch and f.get("greenType") in ("pitch","stadium")):
                    continue
            if (disk_relation(f["points"],x,z,radius,k not in ("embankment","tree","tree_row")) >= 0 and
                    all(disk_relation(h,x,z,radius) != 1 for h in f.get("holes", ()))):
                return False
        return True

    def vacant(self,x,z,r):
        return all((x-u)**2+(z-v)**2 > (r+w)**2 for u,v,w in self.occupied.query(square(x,z,r)))

    def reserve(self,x,z,r):
        self.occupied.add(square(x,z,r), (x,z,r))


def lamp(site, segment, t, index):
    """Keep the *entire* post, arm and luminaire beyond both shoulders."""
    sign = -1 if index % 2 else 1
    for distance in (3.05, 4.15):
        for side in (sign, -sign):
            x,y,z = segment.point(t, side*(segment.r+distance))
            if (site.clear_disk(x,z,1.1) and site.vacant(x,z,1.2) and
                    site.clear_zones(x,z,1.12, exclude_pitch=True)):
                site.reserve(x,z,3.2)
                site.counts["streetlights"] += 1
                return x,y,z,side
    site.counts["rejectedLamps"] += 1
    return None


# A stable jittered grid per OSM polygon. Widths in metres reflect a stand,
# garden or open park. Lawns, grassland, stadiums and sports pitches stay open.
SPACING = dict(wood=6.8, forest=6.8, orchard=7.5, scrub=5., garden=7.4, park=8.3)


def row_points(pts, spacing):
    carry = 0.
    for a,b in zip(pts,pts[1:]):
        distance = math.hypot(b[0]-a[0],b[2]-a[2])
        while carry < distance:
            t = carry/distance
            yield a[0]+t*(b[0]-a[0]), a[2]+t*(b[2]-a[2])
            carry += spacing
        carry -= distance
    if pts and carry < spacing*.45:
        yield pts[-1][0], pts[-1][2]


def vegetation(site, features, size, graph=None):
    """Resolve every placement once, even for multipolygons spanning many tiles."""
    result = defaultdict(list)
    stats = site.counts

    def put(f, x, z, height, style, seed, category, area=None):
        measured = category == "treeNodes"
        x,z = round(x, 5),round(z, 5)
        h = round(max(.45, min(48.,height)),2)
        radius = round(min(5.,h*(.67 if style=="shrub" else .30 if style=="palm" else .355)),2)
        if not site.clear_disk(x,z,radius) or not site.clear_zones(x,z,radius+.02,exclude_pitch=bool(area)):
            return False
        if area and not contains_disk(area,x,z,radius+.035):
            return False
        if not measured and not site.vacant(x,z,radius*.84):
            return False
        site.reserve(x,z,radius*.84)
        i,j = math.floor(x/size), math.floor(z/size)
        # X/Z are source positions. Y is filled from the actual terrain triangle
        # of the selected mesh LOD rather than a raw DEM or polygon average.
        row = [round(x-i*size,5),0.,round(z-j*size,5),h,radius,style,seed,f["id"]]
        if measured:
            row.append(1)
        result[i,j].append((row,category))
        stats[category] += 1
        stats["totalVegetation"] += 1
        return True

    for kind in ("tree","tree_row","park"):
        for f in features:
            if f["kind"] != kind:
                continue
            seed = zlib.crc32(str(f["id"]).encode())
            rng = random.Random(seed)
            pts = f["points"]
            if kind in ("tree","tree_row"):
                tags = f.get("tags",{})
                text = " ".join(str(tags.get(s,"")) for s in ("genus","species","leaf_type")).lower()
                style = "palm" if any(t in text for t in ("palm","cocos","areca","phoenix")) else "tree"
                if kind == "tree":
                    if not put(f,pts[0][0],pts[0][2],f.get("height") or 7.,style,seed,"treeNodes"):
                        stats["rejectedTreeNodes"] += 1
                else:
                    for x,z in row_points(pts,7.5):
                        if not put(f,x,z,f.get("height") or 7.,style,rng.getrandbits(30),"treeRows"):
                            stats["rejectedRowSamples"] += 1
                continue
            habitat = f.get("greenType", "park")
            step = SPACING.get(habitat)
            if not step:
                continue
            left,top,right,bottom = bounds(pts)
            nx,nz = max(1,math.ceil((right-left)/step)),max(1,math.ceil((bottom-top)/step))
            jitter = .08 if habitat == "orchard" else .35
            for i in range(nx):
                for j in range(nz):
                    x = left+(right-left)*(i+.5+rng.uniform(-jitter,jitter))/nx
                    z = top+(bottom-top)*(j+.5+rng.uniform(-jitter,jitter))/nz
                    shrub = habitat=="scrub" or (habitat!="orchard" and rng.random()<.19)
                    style = "shrub" if shrub else "palm" if habitat in ("park","garden") and rng.random()<.14 else "tree"
                    height = rng.uniform(.9,2.4) if shrub else rng.uniform(6.2,11.8)
                    if habitat=="orchard":
                        height = rng.uniform(4.6,6.2)
                    put(f,x,z,height,style,rng.getrandbits(30),"shrubs" if shrub else "polygonTrees",f)
    if graph and graph.get("landCover"):
        forest(site, graph, result, size)
    return result


def forest(site, graph, result, size):
    """Sample WorldCover tree cover after OSM. The centres are estimates.

    The grid holds point samples, so use a half-step in each direction.
    Keep individual buildings, parks, playing fields, paths, and water clear.
    All offsets and species are seeded in absolute space, including at seams.
    """
    cover, grid = graph["landCover"], graph["terrain"]
    left, top, step = cover["x"], cover["z"], cover["step"]
    cols, classes = cover["cols"], cover["classes"]
    x0,z0 = grid["x"],grid["z"]
    x1,z1 = x0 + (grid["cols"]-1)*grid["step"], z0 + (grid["rows"]-1)*grid["step"]
    if step <= 0 or cols <= 0 or not classes or len(classes)%cols:
        raise ValueError("Invalid land cover lattice")
    rows = len(classes)//cols
    stats = site.counts
    stats.update(coverTrees=0, coverShrubs=0, roadsideCanopies=0)
    for area in graph.get("exclusionZones", ()):
        if area.get("tags",{}).get("landuse") in ("railway", "farmland"):
            site.add_zone(dict(area,kind="reserved"))

    def place(x,z,rng,kind):
        x,z = round(x,2),round(z,2)
        if not (x0 <= x <= x1 and z0 <= z <= z1):
            return
        u,v = math.floor((x-left)/step+.5), math.floor((z-top)/step+.5)
        if not (0<=u<cols and 0<=v<rows and classes[v*cols+u]==10):
            return
        # Draw all variations before testing clearance. Rejections in one
        # part of a cell must not move its remaining candidate positions.
        height = round(rng.uniform(*ranges[kind][0]),2)
        radius = round(height*rng.uniform(*ranges[kind][1]),2)
        seed = rng.getrandbits(30)
        roadside = kind=="canopy"
        trunk = radius*.14 if roadside else radius
        if not (site.vacant(x,z,radius*.71) and site.clear_disk(x,z,trunk) and
                site.clear_zones(x,z,radius+.1,all_zones=True)):
            return
        i,j = math.floor(x/size), math.floor(z/size)
        row = [round(x-i*size,2),0.,round(z-j*size,2),height,radius,kind,seed,"wc10"]
        if roadside:
            # The entire low trunk stays in the verge. Check the highest
            # physical deck touched by the crown, including neighbouring tiles.
            decks = [max(p[1] for p in physical)
                     for _,_,physical in site.ribbons.query(square(x,z,radius+.2))
                     if disk_relation(physical,x,z,radius+.2)>=0]
            if not decks:
                return
            row.extend((0,max(decks)))
            stats["roadsideCanopies"] += 1
        site.reserve(x,z,radius*.71)
        category = "coverShrubs" if kind=="shrub" else "coverTrees"
        result[i,j].append((row,category))
        stats[category] += 1
        stats["totalVegetation"] += 1

    ranges = {"canopy": ((12.8,16.4), (.43,.50)), "tree": ((9.5,15.7), (.33,.44)),
              "palm": ((10.4,15.1), (.21,.26)), "shrub": ((1.1,3.2), (.57,.76))}
    # Give the verges first choice of space. Never populate an unclassified
    # stretch just because the next road segment has a wooded pixel.
    for seg in site.segments:
        e = seg.edge
        if e.get("bridge") or e.get("layer") or e.get("tunnel"):
            continue
        start = seg.start_m
        for station in range(math.ceil(start/9)*9, math.ceil(start+seg.length),9):
            t = (station-start)/seg.length
            for side in (-1,1):
                rng = random.Random(zlib.crc32(f"{e['way']}:{station}:{side}".encode()))
                x,_,z = seg.point(t, side*(seg.r+rng.uniform(3.,4.1)))
                place(x,z,rng,"canopy")
    for index, code in enumerate(classes):
        if code != 10:
            continue
        x,z = left+(index%cols)*step, top+(index//cols)*step
        rng = random.Random(zlib.crc32(f"stand:{x}:{z}".encode()))
        # Two staggered broadleaf/palm candidates and intermittent understory.
        for n in range(3 if rng.random()<.35 else 2):
            kind = "shrub" if n==2 else "palm" if rng.random()<.08 else "tree"
            place(x+step*rng.uniform(-.49,.49), z+step*rng.uniform(-.49,.49),rng,kind)


def occupied_parcel(parcel, building):
    """Exact XZ test. An overlapping bounding box alone can be a neighbouring lot."""
    outer, walls = parcel["points"], building["points"]
    if any(contains_disk(parcel, x, z, 0) for x, _, z in walls):
        return True
    if any(disk_relation(walls, x, z, 0) >= 0 for x, _, z in outer):
        return True
    # A long facade can cross the parcel even when all corners lie outside.
    def orient(a, b, p):
        return (b[0]-a[0])*(p[2]-a[2]) - (b[2]-a[2])*(p[0]-a[0])

    for ring in (outer, *parcel.get("holes", ())):
        for i, a in enumerate(ring):
            b = ring[i-1]
            box = bounds((a,b))
            for j, c in enumerate(walls):
                d = walls[j-1]
                if not apart(box, bounds((c,d))) and orient(a,b,c)*orient(a,b,d) <= 0 and \
                        orient(c,d,a)*orient(c,d,b) <= 0:
                    return True
    return False


def smart_blocks(graph, site):
    """Allow only empty mapped lots and keep a further 120 m neighbourhood clear.

    A city-wide landuse polygon can contain a more specific mapped lot.
    Resolve nesting before testing the complete proxy disk against that lot.
    """
    parcels = Spatial(64)
    footprints = Spatial(96)
    for feature in graph.get("features", ()):
        if feature["kind"] == "building" and not feature.get("estimated"):
            footprints.add(bounds(feature["points"]), feature)
    for f in graph.get("exclusionZones", ()):
        site.add_zone(dict(f,kind="reserved"))
    for p in graph.get("urbanParcels",()):
        pts = p["points"]
        box = bounds(pts)
        occupied = any(occupied_parcel(p, f) for f in footprints.query(box))
        occupied = occupied or any(f["kind"] == "building" and occupied_parcel(p, f)
                                   for f in site.zones.query(box))
        area = abs(sum(q[0]*pts[i-1][2]-q[2]*pts[i-1][0] for i,q in enumerate(pts)))
        parcels.add(box,(area,occupied,p))
    if not parcels.data:
        return
    rng = random.Random(91007)
    for seg in site.segments:
        e = seg.edge
        if e["bridge"] or e["layer"] or e["highway"] not in (
                "tertiary","secondary","residential","living_street","unclassified","service"):
            continue
        first=seg.start_m
        for station in range(math.ceil(first/23)*23, math.ceil(first+seg.length),23):
            t=(station-first)/seg.length
            for side in (-1,1):
                a,b=rng.uniform(4,6),rng.uniform(4,6)
                radius=math.hypot(a,b)+.25
                x,y,z=seg.point(t,side*(seg.r+radius+3.5))
                if any(disk_relation(f["points"],x,z,120+radius)>=0
                       for f in footprints.query(square(x,z,120+radius))):
                    continue
                lots = (lot for lot in parcels.query(square(x,z,0)) if contains_disk(lot[2],x,z,0))
                closest = min(lots, key=lambda lot: (lot[0], not lot[1]), default=None)
                if not closest or closest[1] or not contains_disk(closest[2],x,z,radius):
                    continue
                if not (site.clear_disk(x,z,radius) and site.vacant(x,z,radius+1.) and
                        site.clear_zones(x,z,radius,all_zones=True)):
                    continue
                nx,nz=seg.norm
                pts=[(x+dx*nz+dz*nx,y,z-dx*nx+dz*nz)
                     for dx,dz in ((-a,-b),(-a,b),(a,b),(a,-b))]
                block=dict(kind="building", id=f"smart-{e['way']}-{station}-{side}", estimated=True,
                           points=pts,tags={},name="",height=rng.choice((2,2,3))*3.1)
                site.reserve(x,z,radius)
                site.add_zone(block)
                yield block
