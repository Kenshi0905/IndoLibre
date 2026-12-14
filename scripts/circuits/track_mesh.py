"""Sweep road, pit apron, barriers and markings along the exact samples used by the simulation."""
from collections import Counter, defaultdict
from math import atan2, sin, cos, floor
from course import offset
from glb import GLB

WHITE = (.86, .85, .78, 1)
RED = (.75, .035, .018, 1)
PAINT = {"depthOffset": -2}


def corridor(features, rows, distance):
    """Keep scenery with a footprint vertex in the corridor. O(features + local samples)."""
    if distance <= 0:
        return []
    bins = defaultdict(list)
    for row in rows:
        x, _, z = row["p"]
        bins[x // distance, z // distance].append((x, z))

    def near(p):
        x, _, z = p
        u, v = x // distance, z // distance
        return any((x-a)**2 + (z-b)**2 <= distance**2 for i in (u-1,u,u+1) for j in (v-1,v,v+1)
                   for a, b in bins.get((i,j), ()))

    return [f for f in features if any(near(p) for p in f["points"])]


def drivable_rows(data):
    rows = data["samples"]
    sprint = data["metadata"].get("pointToPoint")
    if sprint:
        return ([r for r in rows if r["s"] >= sprint["startS"]] +
                [r for r in rows if r["s"] <= sprint["endS"]])
    return rows + rows[:1]


def intersects_course(feature, samples, step, margin):
    """Test full footprint edges, including long walls straddling the road."""
    pts = feature["points"]
    if not pts:
        return False
    minx, maxx = min(p[0] for p in pts), max(p[0] for p in pts)
    minz, maxz = min(p[2] for p in pts), max(p[2] for p in pts)
    for i in range(floor((minx-margin)/step), floor((maxx+margin)/step)+1):
        for j in range(floor((minz-margin)/step), floor((maxz+margin)/step)+1):
            for x, z, radius in samples.get((i,j), ()):
                inside = False
                for k, (u, _, v) in enumerate(pts):
                    a, _, b = pts[k-1]
                    dx, dz = u-a, v-b
                    t = min(1, max(0, ((x-a)*dx + (z-b)*dz) / max(1e-10, dx*dx + dz*dz)))
                    if (a + dx*t - x)**2 + (b + dz*t - z)**2 <= radius**2:
                        return True
                    if (v > z) != (b > z) and x < a + (z-b)*dx/dz:
                        inside = not inside
                if inside:
                    return True
    return False


def backdrop(g, graph, rows, radius, estimated):
    """Generate visual-only DEM, side roads, and optional infill around the course."""
    from build_city_tiles import Batch, Segment, dem, infill, scenery
    step = 20
    cells, limits, keep_clear = set(), {}, defaultdict(list)
    for s in rows:
        x, y, z = s["p"]
        u, v = int(x // step), int(z // step)
        keep_clear[u, v].append((x, z, max(s["wL"],s["wR"]) + 2))
        for i in range(u-1, u+3):
            for j in range(v-1, v+3):
                limits[i,j] = min(limits.get((i,j), y), y)
    n = int(radius / step) + 1
    for u, v in keep_clear:
        for i in range(-n,n+1):
            for j in range(-n,n+1):
                if i*i + j*j <= n*n:
                    cells.add((u+i,v+j))
    ground = Batch()
    if graph.get("terrain"):
        def vertex(i,j):
            x, z = i*step, j*step
            y = min(dem(graph["terrain"], x, z), limits.get((i,j), float("inf")))
            return x, y-.32, z
        for i,j in sorted(cells):
            ground.face("City_Ground", [vertex(i,j), vertex(i,j+1), vertex(i+1,j+1), vertex(i+1,j)],
                        (.19, .25, .115))
    nearby = []
    for edge in graph["edges"]:
        a = graph["nodes"][edge["a"]]
        if (a["x"] // step, a["z"] // step) not in cells:
            continue
        nearby.append(edge)
        segment = Segment(edge, graph["nodes"], 0)
        if segment.length < .01:
            continue
        r = segment.r
        # No surface/collider flags, so the side streets cannot leak through into physics.
        ground.face("City_Roads", [segment.point(t,d,-.08) for t,d in ((0,-r),(0,r),(1,r),(1,-r))],
                    (.095,.096,.102))
    ground.flush(g)
    features = graph.get("features", [])
    if estimated and not features:
        features = infill({"nodes":graph["nodes"], "edges":nearby})
    clearance = max(p[2] for group in keep_clear.values() for p in group)
    objects = [f for f in corridor(features, rows, radius)
               if f["kind"] not in ("building","tree","embankment")
               or not intersects_course(f, keep_clear, step, clearance)]
    scenery(g, objects, origin=(0,0,0))
    return dict(Counter(f["kind"] for f in objects))


def build_glb(data, graph, radius, estimated=False):
    g = GLB()
    rows = drivable_rows(data)
    steps = len(rows) - 1

    def strip(name, bands, color=(.12, .12, .12, 1), select=None, **kw):
        vertices, faces, uv = [], [], []
        for profile in bands:
            base = len(vertices)
            for j, r in enumerate(rows):
                for column, (d, h) in enumerate(profile(r)):
                    vertices.append(offset(r["p"], r["t"], d, h))
                    uv.append([j * data["metadata"]["sampleSpacingM"] / 5, column])
                if j < steps and (select is None or select(j, r)):
                    k = base + 2*j
                    if name == "Track_Surface_Pitlane":
                        # The first and last apron spans taper to zero width.
                        if r["wR"] - r["w"]/2 > 1.601:
                            faces.extend([k, k+1, k+2])
                        if rows[j+1]["wR"] - rows[j+1]["w"]/2 > 1.601:
                            faces.extend([k+1, k+3, k+2])
                    else:
                        faces.extend([k, k+1, k+2, k+1, k+3, k+2])
        if faces:
            g.mesh(name, vertices, faces, color, uvs=uv, **kw)

    def horizontal(a, b, y=0):
        return [(a, y), (b, y)]

    strip("Track_Collider_Road", [lambda r: horizontal(-r["wL"], r["wR"])],
          extras={"collider":"road", "hidden":True})
    # Surfaces carry their grip independent of the structural collider.
    grips = sorted({r["g"] for r in rows[:-1]})
    for k, grip in enumerate(grips):
        strip("Track_Surface_Road" + (f"_{k}" if k else ""),
              [lambda r: horizontal(-r["w"]/2, r["w"]/2)], (.088, .091, .099, 1),
              select=lambda j,r: r["g"] == grip, extras={"surface":"road", "grip":grip})
    kerbs = [lambda r: horizontal(-r["w"]/2-.65, -r["w"]/2),
             lambda r: horizontal(r["w"]/2, r["w"]/2+.65)]
    strip("Track_Surface_Kerb", kerbs, WHITE,
          extras={"surface":"kerb", "uvScaleM":5, "grip":.96, **PAINT}, material_extras=PAINT)
    strip("Kerb_Stripes", kerbs, RED, select=lambda j,r: j % 2 == 0, material_extras={"depthOffset":-3})
    strip("Track_Surface_Runoff", [lambda r: horizontal(-r["wL"], -r["w"]/2-.65),
                                   lambda r: horizontal(r["w"]/2+.65, r["w"]/2+1.6)],
          (.16,.17,.16,1), extras={"surface":"runoff"})
    strip("Edge_Paint", [lambda r: horizontal(-r["w"]/2+.04, -r["w"]/2+.20),
                          lambda r: horizontal(r["w"]/2-.20, r["w"]/2-.04)],
          WHITE, extras=PAINT, material_extras=PAINT)
    # Continuous temporary walls close every side street. The right wall flares out
    # around the pits, keeping the lane itself free of crossing panels.
    for side, sign in (("Left",-1),("Right",1)):
        def panel(r, bottom=-.5, top=2.3):
            d = sign * r["w" + side[0]]
            return [(d, bottom), (d, top)]

        strip("Track_Collider_Wall_" + side, [panel], extras={"collider":"wall","hidden":True})
        strip("Barrier_" + side, [lambda r: panel(r, -.25, 1.06)], (.42,.43,.46,1), double_sided=True)
        for color, label, parity in ((RED,"Red",0),(WHITE,"White",1)):
            strip("Barrier_" + label + "_" + side, [lambda r: panel(r, .55, .98)], color,
                  select=lambda j,r: j % 2 == parity, double_sided=True, material_extras=PAINT)
    # Background below the drivable mesh. Keep out of the surface query.
    strip("Verge", [lambda r: horizontal(-r["wL"]-12, -r["wL"], -.12),
                    lambda r: horizontal(r["wR"], r["wR"]+12, -.12)], (.15,.20,.087,1))

    def line(name, pts):
        indices = [index for j in range(len(pts)-1) for index in (j, j+1)]
        g.mesh(name, pts, indices, mode=1, extras={"hidden":True, "keepShape":True})

    line("Track_Centreline", [r["p"] for r in rows])
    lane = data["pitLane"]["centerline"]
    if lane:
        line("Track_PitLane", lane)
        strip("Track_Surface_Pitlane", [lambda r: horizontal(r["w"]/2 + 1.6, r["wR"])],
              (.12,.126,.13,1), select=lambda j,r: max(rows[i]["wR"] - rows[i]["w"]/2 for i in (j,j+1)) > 1.601,
              extras={"surface":"pitlane"})
        # Leave both tapers open for entry and exit.
        interior = lambda j, r: r["wR"] - r["w"]/2 > 10.55
        divider = [lambda r: [(r["w"]/2+1.45, -.1), (r["w"]/2+1.45, .95)]]
        strip("Track_Collider_Wall_Pit", divider, select=interior, extras={"collider":"wall","hidden":True})
        strip("Barrier_Pit", divider, WHITE, select=interior, double_sided=True)

    def line_paint(name, p, t, width, forward, side=0):
        vertices = [offset([c+d*step for c,d in zip(p,t)], t, side+lateral, .01)
                    for step in (0, forward) for lateral in (-width/2, width/2)]
        g.mesh(name, vertices, [0,1,2,1,3,2], WHITE, extras=PAINT, material_extras=PAINT)

    start = data["samples"][0]
    t = start["t"]
    yaw = atan2(t[0], t[2])
    g.node("Track_Start", translation=start["p"], rotation=[0, sin(yaw/2), 0, cos(yaw/2)], extras={"keepShape":True})
    line_paint("Start_Line", start["p"], t, start["w"], .42)
    if data["metadata"].get("pointToPoint"):
        finish = min(rows, key=lambda s: abs(s["s"]-data["metadata"]["pointToPoint"]["finishS"]))
        line_paint("Finish_Line", finish["p"], finish["t"], finish["w"], .42)
    for slot in data["spawnGrid"]:
        p = slot["position"].copy()
        p[1] -= .11
        line_paint("Grid_" + str(slot["slot"]), p, slot["forward"], 2.3, .17)
    if radius > 0:
        counts = backdrop(g, graph, rows, radius, estimated)
        data["metadata"].setdefault("geodata", {})["corridorFeatures"] = counts
    return g
