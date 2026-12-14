"""Compile metric routes into LibreCorsa samples, gates, DRS, grid, TV positions and pit lane."""
from bisect import bisect_right
from collections import defaultdict
from math import atan2, ceil, degrees, dist, hypot, sqrt
from routing import xyz

LAT = [-12, -8, -5, -2.5, 0, 2.5, 5, 8, 12]
COLLIDERS = ["Track_Collider_Road", "Track_Collider_Wall_Left", "Track_Collider_Wall_Right"]


def delta(a, b):
    return [y - x for x, y in zip(a, b)]


def unit(v):
    length = hypot(*v)
    if length < 1e-6:
        raise ValueError("Coincident points or impossible U-turn")
    return [x / length for x in v]


def mix(a, b, f):
    return [x + f * (y - x) for x, y in zip(a, b)]


def offset(p, t, side, up=0):
    f = side / hypot(t[0], t[2])
    return [p[0] - f * t[2], p[1] + up, p[2] + f * t[0]]


def rounded(v, digits=3):
    return [round(x, digits) for x in v]


def ranges(flags, wrap):
    """Runs of True. A run across the line is represented by a start and count."""
    n = len(flags)
    first = flags.index(False) if wrap and False in flags else 0
    count = 0
    for j in range(n + 1):
        if j < n and flags[(first + j) % n]:
            count += 1
        elif count:
            yield (first + j - count) % n, count
            count = 0


def sample(points, widths, grips, closed, *, vertex_data=False):
    """Reparameterize by arc length. A circuit includes its repeated endpoint on input only."""
    lengths = [0.]
    for a, b in zip(points, points[1:]):
        lengths.append(lengths[-1] + dist(a, b))
    if lengths[-1] < 200:
        raise ValueError("Course is shorter than 200 m")
    n = round(lengths[-1] / 5)
    ds = lengths[-1] / n
    p, w, g = [], [], []
    for i in range(n):
        j = bisect_right(lengths, i * ds) - 1
        fraction = (i * ds - lengths[j]) / (lengths[j+1] - lengths[j])
        p.append(mix(points[j], points[j+1], fraction))
        if vertex_data:
            nxt = (j+1) % len(widths)
            w.append(widths[j] + fraction * (widths[nxt]-widths[j]))
            g.append(grips[j if fraction < .5 else nxt])
        else:
            w.append(widths[j])
            g.append(grips[j])
    if not closed:
        p.append(points[-1])
        w.append(widths[-1])
        g.append(grips[-1])
    return p, w, g, ds


def ease_junctions(p, w, g, closed, ds):
    """Round pinched junctions after sampling by distance, then smooth the deck.

    Smoothing an OSM corner also shortens it. This can leave a 7 m apex and
    double a bridge approach's grade. Work at equal spacing, leaving ordinary
    bends and straights untouched. Crossfalls are deliberately absent here.
    """
    for _ in range(5):
        bend = curvature(p, closed)
        if max(map(abs, bend)) < ds / 21:
            break
        result = list(p)
        for i in range(0 if closed else 1, len(p) if closed else len(p)-1):
            # Blend over a local 25 m neighbourhood to avoid creating a
            # second corner where a full-strength pass stops.
            peak = max(abs(bend[(i+j) % len(p)]) for j in range(-2, 3)
                       if closed or 0 <= i+j < len(p))
            factor = min(.5, max(0, 12 * (peak/ds - 1/40)))
            if factor:
                result[i] = mix(p[i], mix(p[i-1], p[(i+1) % len(p)], .5), factor)
        p, w, g, ds = sample(result + result[:int(closed)], w, g, closed, vertex_data=True)
    # Reapply a grade envelope after shortening the corner. Taking the mean
    # of upper and lower envelopes avoids preferentially cutting high decks.
    h = [v[1] for v in p]
    steps = [hypot(b[0]-a[0], b[2]-a[2])*.065 for a,b in zip(p,p[1:]+p[:1])]
    def envelope(sign):
        heights = [sign*y for y in h]
        for _ in range(2 if closed else 1):
            for i in range(len(p) if closed else len(p)-1):
                j = (i+1) % len(p)
                heights[j] = min(heights[j], heights[i] + steps[i])
            for i in range(len(p)-1 if closed else len(p)-2, -1, -1):
                heights[i] = min(heights[i], heights[(i+1) % len(p)] + steps[i])
        return heights
    h = [(a-b)*.5 for a,b in zip(envelope(1), envelope(-1))]
    for _ in range(10):
        h = [(h[i-1] + 2*y + h[(i+1) % len(h)])*.25
             if closed or 0 < i < len(h)-1 else y for i,y in enumerate(h)]
    p = [[x, h[i], z] for i,(x,_,z) in enumerate(p)]
    return sample(p + p[:int(closed)], w, g, closed, vertex_data=True)


def centerline(graph, path, closed):
    p = [xyz(graph.nodes[k]) for k in path]
    edges = [graph.edges[a][b] for a, b in zip(path, path[1:])]
    for i in range(0 if closed else 1, len(p) - 1):
        v0 = unit(delta(p[i-1 if i else -2], p[i]))
        v1 = unit(delta(p[i], p[i+1]))
        if sum(a*b for a, b in zip(v0, v1)) < -.83:
            raise ValueError("Impossible U-turn at node " + path[i])
    p, w, g, _ = sample(p, [e["width"] for e in edges], [e["grip"] for e in edges], closed)
    # Smooth the OSM polyline's sharp corners, not its already sampled turns.
    # At 5 m spacing twelve binomial passes have a standard deviation of 12 m.
    for _ in range(12):
        new = p.copy()
        widths = w.copy()
        for i in range(0 if closed else 1, len(p) if closed else len(p) - 1):
            j = (i + 1) % len(p)
            new[i] = mix(p[i], mix(p[i-1], p[j], .5), .5)
            widths[i] = (w[i-1] + w[j] + 2*w[i]) / 4
        p, w = new, widths
    p, w, g, ds = sample(p + p[:int(closed)], w, g, closed)
    p, w, g, ds = ease_junctions(p, w, g, closed, ds)
    # Reject self-crossing ribbons and pinched hairpins. A flyover is valid
    # where the two centreline samples are vertically separated.
    cell = max(w) + 5
    index = defaultdict(list)
    for i, (x, y, z) in enumerate(p):
        u, v = x // cell, z // cell
        for k in (u-1, u, u+1):
            for h in (v-1, v, v+1):
                for j in index[k, h]:
                    margin = (w[i] + w[j]) / 2 + 3.2
                    apart = min(i - j, len(p) - i + j) if closed else i - j
                    if apart * ds > 1.6 * margin and abs(y-p[j][1]) < 4 and hypot(x-p[j][0], z-p[j][2]) < margin:
                        raise ValueError("The circuit crosses itself or has insufficient barrier clearance")
        index[u, v].append(i)
    return p, w, g, ds


def curvature(points, closed):
    n = len(points)
    turns = []
    for i, p in enumerate(points):
        if not closed and i in (0, n-1):
            turns.append(0)
            continue
        x, _, z = delta(points[i-1], p)
        u, _, v = delta(p, points[(i+1) % n])
        turns.append(atan2(x*v - z*u, x*u + z*v))
    return turns


def build_pit(samples, run, ds):
    """Temporary right-hand street pit apron, extended outside the race line."""
    start, count = run
    n = len(samples)
    if count * ds < 350:
        return dict(none=True, centerline=[], widthM=0, entryS=0, exitS=0)
    ids = [(start+j) % n for j in range(3, count-3)]
    steps = len(ids) - 1
    lane, boxes = [], []
    for j, i in enumerate(ids):
        s = samples[i]
        f = min(1., min(j, steps-j) * ds / 70)
        f = f*f*(3-2*f)
        side = s["w"] / 2 + 6
        s["wR"] = s["rR"] = s["gR"] = round(s["wR"] + 9*f, 3)
        lane.append(rounded(offset(s["p"], s["t"], f*side)))
    for j in range(20):
        i = ids[round((steps - 1) / 2 + (j-9.5) * 8 / ds)]
        s = samples[i]
        box = offset(s["p"], s["t"], s["w"]/2 + 8)
        boxes.append(rounded(box + [atan2(s["t"][0], s["t"][2])], 5))
    length = sum(dist(a, b) for a, b in zip(lane, lane[1:]))
    return dict(entryS=samples[ids[0]]["s"], exitS=samples[ids[-1]]["s"], centerline=lane,
                widthM=7, limitKmh=60, boxes=boxes, v=2, leaveM=45, rejoinM=round(length-45, 2),
                limitStartM=65, limitEndM=round(length-65, 2))


def make_course(graph, path, request, synthetic):
    closed = not request.get("sprint")
    p, w, grip, ds = centerline(graph, path, closed)
    n = len(p)
    finish = ds * (n if closed else n-1)
    bend = curvature(p, closed)
    if any(abs(a) * (width / 2 + 2) > ds for a, width in zip(bend, w)):
        raise ValueError("Turn radius too small for the carriageway")
    straights = sorted(ranges([abs(a) < ds / 500 for a in bend], closed), key=lambda r: -r[1])
    if not straights or straights[0][1] * ds < 180:
        raise ValueError("No 180 m starting straight")
    if closed:
        # Reserve 165 m behind the line for the staggered grid.
        start, count = straights[0]
        pivot = (start + max(ceil(165/ds), count//2)) % n
        p, w, grip, bend = [a[pivot:] + a[:pivot] for a in (p, w, grip, bend)]
        straights = [((i-pivot) % n, count) for i, count in straights]
    elif not any(i == 0 and count * ds >= 180 for i, count in straights):
        raise ValueError("Sprint start needs 180 m of straight road")
    # A point-to-point course in LibreCorsa uses a non-drivable return spline.
    # The last 100 m of the selected road is the stopping zone.
    point_to_point = {}
    if not closed:
        finish -= 100
        lead = mix(p[0], p[1], -4)
        n_return = max(2, round(dist(p[-1], lead) / ds))
        p.extend([mix(p[-1], lead, j / n_return) for j in range(1, n_return+1)])
        p.extend([mix(p[0], p[1], -j) for j in range(3, 0, -1)])
        w.extend([w[0]] * (len(p)-n))
        grip.extend([grip[0]] * (len(p)-n))
        bend.extend([0] * (len(p)-n))
        point_to_point = {"pointToPoint": dict(finishS=round(finish, 3), endS=round(ds*(n-1), 3),
                                               startS=round(ds*(len(p)-4), 3))}
    total = ds * len(p)
    samples = []
    for i, pos in enumerate(p):
        t = unit(delta(p[i-1], p[(i+1) % len(p)]))
        if not closed and i in (n-1, len(p)-4):
            t = unit(delta(p[n-2], p[n-1])) if i == n-1 else unit(delta(p[0], p[1]))
        wall = round(w[i]/2 + 1.6, 3)
        v = min(325, sqrt(2.4 * 9.81 * ds / max(.0001, abs(bend[i]))) * 3.6)
        samples.append(dict(s=round(i*ds, 3), p=rounded(pos), r=rounded(pos), t=rounded(t, 6),
                            yProf=[round(pos[1], 3)] * len(LAT), ro=0, roGt3=0, w=round(w[i], 3),
                            b=0, g=grip[i], v=round(v, 1), gas=1, brk=0,
                            sec=min(3, int(3*i*ds / finish)+1), turn=0, zone="main_straight",
                            kL=1, kR=1, rL=wall, rR=wall, gL=wall, gR=wall, wL=wall, wR=wall))
    pit = build_pit(samples, straights[0], ds) if closed else dict(none=True, centerline=[], widthM=0, entryS=0, exitS=0)
    drs = []
    if closed:
        for i, count in straights[:3]:
            if count*ds >= 450:
                def fraction(m):
                    return round((m % total)/total, 6)
                drs.append(dict(id=f"ZONE_{len(drs)}", detection=fraction(i*ds-100),
                                start=fraction(i*ds+60), end=fraction((i+count)*ds-90)))
    turns = []
    for start, count in ranges([abs(a) > ds/300 and i*ds <= finish for i, a in enumerate(bend)], closed):
        ids = [(start+j) % n for j in range(count)]
        i = max(ids, key=lambda j: abs(bend[j]))
        angle = sum(bend[j] for j in ids)
        if abs(degrees(angle)) < 8:
            continue
        number = len(turns)+1
        for j in ids:
            samples[j].update(turn=number, zone="corner")
        name = f"Turn {number}"
        speed = samples[i]["v"]
        direction = "right" if angle > 0 else "left"
        turns.append(dict(number=number, name=name, complexName=name, sector=samples[i]["sec"],
                          elevationM=round(p[i][1], 2), bankingDeg=0, apexSpeedKmh=speed,
                          gear=min(8, max(1, round(speed/40))), direction=direction,
                          radiusM=round(ds/abs(bend[i]), 1), angleDeg=round(abs(degrees(angle)), 1),
                          sApprox=samples[i]["s"], description=f"{direction.title()} bend"))

    def at(i, lateral, height=0):
        return rounded(offset(p[i], samples[i]["t"], lateral, height))

    def gate(fraction):
        i = round(fraction * finish / ds)
        return dict(s=samples[i]["s"], left=at(i, -w[i]/2), right=at(i, w[i]/2), normal=samples[i]["t"])

    sectors = [dict(id=i+1, startS=round(i*finish/3, 3), endS=round((i+1)*finish/3, 3),
                    gate=gate(i/3)) for i in range(3)]
    grid = []
    for j in range(20 if closed else 1):
        s = total - 11.6 - j*8 if closed else 0
        k = int(s/ds)
        pos = mix(p[k], p[(k+1) % len(p)], s/ds-k)
        t = samples[k]["t"]
        side = (-1)**j * min(3.4, w[k]/4) if closed else 0
        grid.append(dict(slot=j+1, s=round(s, 3), lateral=round(side, 2),
                         position=rounded(offset(pos, t, side, .11)),
                         yawRad=round(atan2(t[0], t[2]), 5), forward=t))
    cameras = []
    for j in range(12):
        i = round((j+.5)/12*finish/ds)
        eye = at(i, -w[i]/2-8, 9)
        direction = unit(delta(eye, p[(i+5) % n]))
        cameras.append(dict(name=f"TV {j+1}", position=eye, forward=rounded(direction, 6), up=[0,1,0],
                            minFov=12, maxFov=48, inPoint=round(j/12, 5), outPoint=round((j+1)/12, 5)))
    bounds = dict(spacingM=round(2*ds, 3))
    for key, side in (("left", -1), ("right", 1)):
        bounds[key] = [at(i, side*w[i]/2) for i in range(0, n, 2)]
        bounds["wall"+key.title()] = [at(i, side*samples[i]["w"+key[0].upper()]) for i in range(0, n, 2)]
    area = sum(a[0]*b[2] - a[2]*b[0] for a, b in zip(p, p[1:]+p[:1]))
    direction = ("clockwise" if area > 0 else "anticlockwise") if closed else ("uphill" if p[n-1][1] > p[0][1] else "downhill")
    tid = request["id"]
    name = request.get("name") or tid.replace("_", " ").title()
    if synthetic:
        name += " (synthetic)"
    metadata = dict(id=tid, name=name, shortName=name, description="Generated street course", type="street",
                    synthetic=synthetic, country="India", city="Cuttack", lengthMeters=round(total, 3),
                    widthMeters=f"{min(w):.1f}m-{max(w):.1f}m", direction=direction, geotags=["20.4625", "85.8830"],
                    author="IndoLibre" if synthetic else "IndoLibre and OpenStreetMap contributors",
                    originOffset=[0,0,0], latProfileOffsets=LAT, sampleSpacingM=round(ds, 5), baseAltitudeM=36,
                    elevationRangeM=[round(f(q[1] for q in p[:n]), 3) for f in (min, max)],
                    pitboxes=len(pit.get("boxes", [])), surfaces=dict(roadGrip=1, tarmacGrip=.75, kerbGrip=.96),
                    mesh=dict(url=f"/tracks/{tid}/{tid}.glb", colliders=COLLIDERS, road="Track_Surface_Road",
                              kerbs="Track_Surface_Kerb", runoff="Track_Surface_Runoff", scenery=[], water="", startLights=[]),
                    racingLine=dict(method="centreline seed"), racingLineGt3=dict(method="centreline seed"),
                    otherLayoutRoads=[], **point_to_point)
    return dict(metadata=metadata, samples=samples, turns=turns, drsZones=drs, pitLane=pit, sectors=sectors,
                cameras=cameras, boundaries=bounds, spawnGrid=grid,
                checkpoints=[dict(id=i, **gate(i/22)) for i in range(22)])
