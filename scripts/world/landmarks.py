"""Derive launch poses from actual connected roads near Cuttack landmarks."""

from collections import defaultdict
import math

if __package__:
    from .projection import project, unproject
else:
    from projection import project, unproject

# Coordinates are search hints, never car positions. Keep these independent of
# way IDs, which change when OpenStreetMap editors split or join carriageways.
LANDMARKS = {
    "jobra_barrage": ("Jobra Barrage", 20.48151, 85.90182),
    "college_square": ("College Square", 20.46614, 85.89677),
    "choudhury_bazaar": ("Choudhury Bazaar", 20.4678, 85.8707),
    "chandi_temple": ("Chandi Temple", 20.47758, 85.86251),
    "netaji_museum": ("Netaji Birthplace Museum", 20.46989, 85.86654),
    "barabati_stadium": ("Barabati Stadium", 20.48082, 85.86860),
    "mahanadi_ring_road": ("Mahanadi Ring Road", 20.48543, 85.87047),
    "badambadi": ("Badambadi", 20.458454, 85.882427),
    # Source anchors in the local OSM extract: Chandralaya Hospital's Buxi
    # Bazar Road address (node 7210922180), Sector 6 Park (way 466640527)
    # and the NH16 northbound Mahanadi span (way 44946872).
    "buxi_bazaar": ("Buxi Bazaar", 20.472754, 85.873491),
    "cda_residential": ("CDA Sector 6", 20.477873, 85.841082),
    "mahanadi_bridge": ("Mahanadi Bridge", 20.47530, 85.90942),
}

# Search the paved approaches facing the parks. The coordinates are hints.
# Geometry and driving direction still come from the compiled graph.
PARK_VIEWS = {
    "netaji_park": ("Netaji Park", 20.45983450, 85.91780490, -2.40372),
    "jaya_prakash_park": ("Jaya Prakash Park", 20.47736022, 85.84148669, -2.7081),
    "durga_mandap_park": ("Durga Mandap Park", 20.47482375, 85.83958205, -1.11329),
}


def _crossing(x, z, dx, dz):
    """Distance along the driving ray to the next 500 m tile boundary."""
    candidates = []
    for p, v, q, w in ((x, dx, z, dz), (z, dz, x, dx)):
        if abs(v) > 1e-6:
            border = 500 * (math.floor(p / 500) + int(v > 0))
            distance = (border - p) / v
            candidates.append((distance, abs(math.remainder(q + w * distance, 500)), abs(v)))
    return min(candidates)


def _runway(nodes, links, a, b, dx, dz, require_bridge):
    """Trace the lawful straightest continuation and bound the centreline error."""
    x, y, z = ((nodes[a][axis] + nodes[b][axis]) / 2 for axis in "xyz")
    offset, grade, distance = 0., 0., 0.
    while True:
        p, q = nodes[a], nodes[b]
        u, v = q["x"]-x, q["z"]-z
        ahead = u*dx + v*dz
        lateral = abs(u*dz - v*dx)
        if ahead <= distance or lateral > 1.15:
            break
        slope = abs(q["y"] - p["y"]) / math.hypot(q["x"]-p["x"], q["z"]-p["z"])
        if slope > .045:
            break
        distance, offset, grade = ahead, max(offset, lateral), max(grade, slope)
        if distance >= 80:
            break
        options = []
        for c, edge in links.get(b, ()):
            if c == a or (require_bridge and not edge["bridge"]):
                continue
            cx, cz = nodes[c]["x"] - q["x"], nodes[c]["z"] - q["z"]
            alignment = (dx*cx + dz*cz) / math.hypot(cx, cz)
            if alignment > .975:
                options.append((alignment, c))
        if not options:
            break
        a, b = b, max(options)[1]
    return distance, offset, grade


def _clear(graph, start):
    """Reject a projected launch corridor if a wall segment crosses it."""
    x, z = start["x"], start["z"]
    dx, dz = math.sin(start["heading"]), -math.cos(start["heading"])
    end = start["straightM"] + 3
    for feature in graph["features"]:
        if feature["kind"] not in ("building", "embankment") or feature.get("estimated"):
            continue
        pts = feature["points"]
        if any(all((p[axis]-center)*side > end+4 for p in pts)
               for axis, center in ((0, x), (2, z)) for side in (-1, 1)):
            continue
        projected = [((px-x)*dx + (pz-z)*dz, (px-x)*dz - (pz-z)*dx) for px, _, pz in pts]
        if feature["kind"] == "building":
            projected.append(projected[0])
        for (a, u), (b, v) in zip(projected, projected[1:]):
            if max(a,b) < -4 or min(a,b) > end or max(u,v) < -1.8 or min(u,v) > 1.8:
                continue
            return False
    return True


def _street_views(features):
    """Rank approaches to mapped public greenery with buildings in the same view."""
    green, facades = defaultdict(list), defaultdict(list)
    for f in features:
        pts = f["points"]
        if f["kind"] == "building":
            x = sum(p[0] for p in pts)/len(pts)
            z = sum(p[2] for p in pts)/len(pts)
            facades[math.floor(x/160),math.floor(z/160)].append((x,z))
        elif f.get("greenType") in ("park","garden","wood","forest","orchard"):
            # Sample every 12 m rather than favouring highly digitised outlines.
            for i, (x,_,z) in enumerate(pts):
                a,_,b = pts[i-1]
                n = max(1,math.ceil(math.hypot(x-a,z-b)/12))
                for j in range(n):
                    u,v = a+(x-a)*j/n,b+(z-b)*j/n
                    for dx in (-1,0,1):
                        for dz in (-1,0,1):
                            green[math.floor(u/160)+dx,math.floor(v/160)+dz].append((u,v))

    def score(x,z,dx,dz):
        i,j = math.floor(x/160),math.floor(z/160)
        near = green.get((i,j))
        if not near:
            return None

        def visible(points):
            left, right = 0.,0.
            for a,b in points:
                d = (a-x)*dx+(b-z)*dz
                w = (a-x)*dz-(b-z)*dx
                if 14 < d < 145 and 4 < abs(w) < min(56, (d+8)*.85):
                    strength = 1/(1+((d-49)/46)**2+(abs(w)/29)**2)
                    if w<0:
                        left += strength
                    else:
                        right += strength
            return left,right
        gl,gr = visible(near)
        if gl+gr < 1:
            return None
        bl,br = visible(p for u in (i-1,i,i+1) for v in (j-1,j,j+1) for p in facades.get((u,v),()))
        if bl+br < .5:
            return None
        return -60*(min(8,gl+gr)+min(6,bl+br)+min(4,bl+gl,br+gr))
    return score


def landmark_starts(graph):
    """Select launch corridors on pavement with room for both vehicle types.

    Omit anything outside the extract or without a safe match. The real-world
    audit and worker tests require the original Cuttack starts on a full build.
    """
    if graph.get("synthetic"):
        return {}
    south, west, north, east = graph["bounds"]
    anchors = {key: project(lat, lon)[::2] for key, (_, lat, lon) in LANDMARKS.items()
               if south <= lat <= north and west <= lon <= east}
    parks = {k: (*project(lat,lon)[::2],direction) for k, (_,lat,lon,direction) in PARK_VIEWS.items()
             if south <= lat <= north and west <= lon <= east}
    if not anchors and not parks:
        return {}
    nodes = graph["nodes"]
    links = defaultdict(list)
    for e in graph["edges"]:
        if e["surface"] == "road" and e["width"] >= 5.5:
            links[e["a"]].append((e["b"], e))
            if not e["oneway"]:
                links[e["b"]].append((e["a"], e))
    candidates = defaultdict(list)
    view_score = _street_views(graph["features"])
    for a, outgoing in links.items():
        for b, e in outgoing:
            p, q = nodes[a], nodes[b]
            dx, dz = q["x"] - p["x"], q["z"] - p["z"]
            length = math.hypot(dx, dz)
            if length < 8:
                continue  # At least four metres under the rear of the car.
            dx, dz = dx / length, dz / length
            x, y, z = ((p[axis] + q[axis]) / 2 for axis in "xyz")
            seam, perpendicular, incidence = _crossing(x, z, dx, dz)
            scores = {}
            for key, (cx, cz) in anchors.items():
                meters = math.hypot(cx-x, cz-z)
                if meters < 350:
                    if key == "mahanadi_bridge" and not (e["bridge"] and e.get("highway") == "trunk"
                            and "NH16" in e.get("ref","").replace(" ","").split(";") and dz < 0):
                        continue
                    if key == "cda_residential" and e.get("highway") != "residential":
                        continue
                    if key == "buxi_bazaar" and e.get("highway") not in ("primary","secondary","tertiary"):
                        continue
                    penalty = (150 if key == "mahanadi_ring_road" and
                               "ring" not in e["name"].lower() else 0)
                    scores[key] = meters + penalty
            if e["bridge"]:
                scores["bridge"] = math.hypot(x, z) / 150
            elif e.get("layer",0)==0:
                view = view_score(x, z, dx, dz)
                if view is not None:
                    scores["green_corridor"] = view
                for key,(px,pz,angle) in parks.items():
                    if abs(px-x)<40 and abs(pz-z)<40 and dx*math.sin(angle)-dz*math.cos(angle)>.92:
                        scores[key] = 100*math.hypot(px-x,pz-z)
            if 10 <= seam <= 15 and incidence >= .75 and perpendicular < 145:
                scores["tile_seam"] = 6 * abs(seam-12) + perpendicular/10 + 40*(1-incidence)
            if not scores:
                continue
            straight, error, grade = _runway(nodes, links, a, b, dx, dz, e["bridge"])
            if straight < 50:
                continue
            lat, lon, _ = unproject(x, y, z)
            pose = dict(x=x, y=y, z=z, heading=math.atan2(dx, -dz), lat=round(lat, 8),
                        lon=round(lon, 8), way=e["way"], road=e["name"],
                        straightM=round(straight, 2), selectionGrade=round(grade, 5))
            if seam < straight:
                pose["seamM"] = round(seam, 2)
            cost = 4 * max(0, 75 - straight) + 80*error + 2500*grade - 6*min(10, e["width"])
            for key, score in scores.items():
                candidates[key].append((score+cost, pose))
    result = {}
    for key, choices in candidates.items():
        for _, pose in sorted(choices, key=lambda t: (t[0], t[1]["way"], t[1]["x"], t[1]["z"])):
            if _clear(graph, pose):
                name = LANDMARKS[key][0] if key in LANDMARKS else (
                    (pose["road"] or "Bridge") if key == "bridge" else "Tile boundary")
                result[key] = {**pose, "name": name}
                if key == "green_corridor":
                    result[key]["name"] = pose["road"] or "Park approach"
                if key in PARK_VIEWS:
                    result[key]["name"] = PARK_VIEWS[key][0]
                break
    return result
