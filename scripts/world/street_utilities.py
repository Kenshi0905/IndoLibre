"""Near-LOD power lines. Every span is placed before tile clipping."""
from collections import defaultdict
import math
import zlib


def routes(graph, site):
    # Distribution poles only. A long-distance transmission tower needs
    # a different model and cannot be replaced by an 8 m street pole.
    for f in graph.get("powerLines", ()):
        if f.get("tags", {}).get("power") == "minor_line":
            yield f["id"], f["points"], True
    if graph.get("synthetic", True):
        return
    streets = defaultdict(list)
    for seg in site.segments:
        e = seg.edge
        if (e.get("layer") or e.get("bridge") or e.get("tunnel") or seg.river_side
                or e.get("highway") not in ("primary","secondary","tertiary","residential")):
            continue
        seed = zlib.crc32(str(e["way"]).encode())
        if e["highway"] == "residential" and seed % 3:
            continue
        # Stable chainage on the same side of each way, independent of
        # simplification, tile order or node spacing.
        step = 30
        start = seg.start_m
        station = math.ceil((start-12)/step)*step+12
        side = -1 if seed & 1 else 1
        while station < start+seg.length:
            p = seg.point((station-start)/seg.length,side*(seg.r+3.35))
            streets[e["way"]].append((station,p))
            station += step
    for key, samples in sorted(streets.items()):
        yield key, [p for _,p in sorted(samples)], False


def spans(graph, site):
    """Use the same buffered roads and excluded areas as the other props.

    Overlapping disks along each span enclose both conductors and the full
    1.2 m crossarms, including clipped fragments at tile boundaries.
    """
    stats = site.counts
    stats.update(utilityPoles=0, mappedPowerSpans=0, inferredPowerSpans=0)
    yield from transmission(graph,site)
    for key, points, mapped in routes(graph,site):
        prev = None
        for i,(a,b) in enumerate(zip(points,points[1:])):
            x,y,z = a
            u,h,v = b
            dx,dz = u-x,v-z
            length = math.hypot(dx,dz)
            if not 8 <= length <= (68 if mapped else 40) or abs(h-y) > 4:
                prev = None
                continue
            if not site.vacant(u,v,.8) or (not prev and not site.vacant(x,z,.8)):
                prev = None
                continue
            n = math.ceil(length/2)
            radius = math.hypot(length/(2*n),.64)
            tests = ((x+dx*j/n,z+dz*j/n,radius) for j in range(n+1))
            if not all(site.clear_disk(*q) and site.clear_zones(*q,exclude_pitch=True) for q in tests):
                prev = None
                continue
            normal = (-dz/length,dx/length)
            if not prev:
                site.reserve(x,z,1.)
            site.reserve(u,v,1.)
            stats["utilityPoles"] += 1 if prev else 2
            stats["mappedPowerSpans" if mapped else "inferredPowerSpans"] += 1
            # 'points' is the tile assignment envelope including hardware.
            yield dict(kind="barrier",id=f"utility:{key}:{i}",utility=(a,b,prev,normal),
                       points=((min(x,u)-.65,y,min(z,v)-.65),(max(x,u)+.65,h,max(z,v)+.65)))
            prev = normal


def draw(batch,f):
    if "transmission" in f:
        draw_transmission(batch,*f["transmission"])
        return
    a,b,prev,normal = f["utility"]

    def at(point,axis,d,h,w=0):
        x,y,z = point
        nx,nz = axis
        return x+nx*d+nz*w,y+h,z+nz*d-nx*w

    def steel(points):
        batch.face("Prop_PowerWire",points,(.042,.047,.055),roughness=.62)

    def pole(point):
        def p(d,h,w=0):
            return at(point,normal,d,h,w)
        # Tapered concrete post and steel crossarm with porcelain insulators.
        ring = ((1,1),(-1,1),(-1,-1),(1,-1))
        for i,(s,t) in enumerate(ring):
            u,v = ring[i-1]
            batch.face("Prop_PowerPole",(p(s*.13,-3,t*.13),p(u*.13,-3,v*.13),
                       p(u*.072,8.14,v*.072),p(s*.072,8.14,t*.072)),(.36,.34,.30))
        for w in (-.07,.07):
            steel([p(d,h,w) for d,h in ((-.6,7.75),(.6,7.75),(.6,7.87),(-.6,7.87))])
        for d in (-.48,.48):
            steel((p(d-.054,7.87),p(d+.054,7.87),p(d+.054,8.05),p(d-.054,8.05)))

    if not prev:
        pole(a)
    pole(b)
    for side, h, sag in ((-.48,8.04,.62),(.48,8.04,.62),(0,7.46,.89)):
        start,end = at(a,prev or normal,side,h),at(b,normal,side,h)
        last = start
        for j in range(1,5):
            t = j/4
            x,y,z = (s+(e-s)*t for s,e in zip(start,end))
            y -= 4*sag*t*(1-t)
            steel((last,(x,y,z),(x,y+.036,z),(last[0],last[1]+.036,last[2])))
            last = (x,y,z)


def transmission(graph,site):
    """Use mapped vertices only. Share supports across adjacent spans and
    raise both ends above the highest intersected deck or building roof."""
    stats = site.counts
    stats.update(transmissionTowers=0, mappedTransmissionSpans=0)
    towers = {}
    links = []
    for f in graph.get("powerLines",()):
        if f.get("tags",{}).get("power") != "line":
            continue
        for i,(a,b) in enumerate(zip(f["points"],f["points"][1:])):
            x,y,z = a
            u,h,v = b
            length = math.hypot(u-x,v-z)
            if not 60 <= length <= 480:
                continue
            if any((px,pz) not in towers and not (
                    site.clear_disk(px,pz,3.9) and site.vacant(px,pz,3.9) and
                    site.clear_zones(px,pz,3.9,exclude_pitch=True)) for px,_,pz in (a,b)):
                continue
            sag = min(8.,length*.023)
            # Overlapping squares cover the full 3.5 m lateral wire offset,
            # including alignment changes at the ends of the span.
            top = max(y,h)
            n = math.ceil(length/16)
            for j in range(n+1):
                cx,cz = x+(u-x)*j/n,z+(v-z)*j/n
                box = (cx-12,cz-12,cx+12,cz+12)
                for _,_,deck in site.ribbons.query(box):
                    top = max(top,max(p[1] for p in deck))
                for zone in site.zones.query(box):
                    if zone["kind"]=="building":
                        top = max(top,max(p[1] for p in zone["points"])+zone["height"])
            level = top+7+sag
            if level-min(y,h)>46:
                continue
            normal = ((z-v)/length,(u-x)/length)
            for px,py,pz in (a,b):
                if (px,pz) not in towers:
                    site.reserve(px,pz,3.9)
                    towers[px,pz] = [(px,py,pz),normal,py+23]
                tower = towers[px,pz]
                tower[2] = max(tower[2],level)
            links.append((f"transmission:{f['id']}:{i}",towers[x,z],towers[u,v],sag))
    stats.update(transmissionTowers=len(towers),mappedTransmissionSpans=len(links))
    drawn = set()
    for key,a,b,sag in links:
        (x,y,z),(u,h,v) = a[0],b[0]
        yield dict(kind="barrier",id=key,utility=True,
                   transmission=(a,b,sag,(x,z) not in drawn,(u,v) not in drawn),
                   points=((min(x,u)-4,y,min(z,v)-4),(max(x,u)+4,h,max(z,v)+4)))
        drawn.update(((x,z),(u,v)))


def draw_transmission(batch,a,b,sag,first,last):
    def anchor(tower,d,h,w=0):
        (x,_,z),(nx,nz),level = tower
        return x+nx*d+nz*w,level+h,z+nz*d-nx*w

    def beam(p,q,width,cable=False):
        name = "Transmission_Conductor" if cable else "Prop_TransmissionTower"
        colour = (.045,.05,.061) if cable else (.235,.244,.25)
        axis = 1 if cable else min(range(3),key=lambda i:abs(q[i]-p[i]))
        def shift(point,sign):
            r = list(point)
            r[axis] += sign*width
            return tuple(r)
        batch.face(name,(shift(p,-1),shift(q,-1),shift(q,1),shift(p,1)),colour,roughness=.61)

    for tower,emit in ((a,first),(b,last)):
        if not emit:
            continue
        x,y,z = tower[0]
        ground = getattr(batch,"ground_height",lambda x,z:y)(x,z)-tower[2]-.4
        rings = []
        for j in range(6):
            r = 1.74-j*.27
            ring = [anchor(tower,d*r,ground+(5-ground)*j/5,w*r)
                    for d,w in ((1,1),(-1,1),(-1,-1),(1,-1))]
            if rings:
                prev = rings[-1]
                for k,p in enumerate(ring):
                    beam(prev[k],p,.102)
                    beam(p,ring[k-1],.066)
                    beam(prev[k-1],p,.06)
                    beam(prev[k],ring[k-1],.06)
            rings.append(ring)
        for h in (0,4):
            for d in (-3.5,3.5):
                tip = anchor(tower,d,h+.71)
                beam(anchor(tower,0,h+.71),tip,.126)
                beam(anchor(tower,0,h-.64),tip,.076)
                beam(tip,anchor(tower,d,h),.112)
    for d in (-3.5,3.5):
        for h in (0,4):
            p,q = anchor(a,d,h),anchor(b,d,h)
            prev = p
            for j in range(1,13):
                t = j/12
                x,y,z = (s+(e-s)*t for s,e in zip(p,q))
                point = x,y-4*sag*t*(1-t),z
                beam(prev,point,.052,True)
                prev = point
