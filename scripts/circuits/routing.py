"""Deterministic street route selection on the directed, width-filtered OSM graph."""
from collections import defaultdict
from heapq import heappop, heappush
from math import cos, dist, hypot, inf, radians
import re


def xyz(node):
    return node["x"], node["y"], node["z"]


def words(s):
    return set(re.findall(r"[^\W\d_]+", s.casefold())) - {
        "a", "the", "and", "road", "roads", "street", "around", "circuit", "km", "with", "straight"}


class Streets:
    def __init__(self, graph, width):
        self.nodes = graph["nodes"]
        self.edges = defaultdict(dict)
        self.lengths = {}
        self.features = graph.get("features", [])
        active = set()
        for e in graph["edges"]:
            if e["width"] < width or e["surface"] != "road":
                continue
            a, b = str(e["a"]), str(e["b"])
            delta = dist(xyz(self.nodes[a]), xyz(self.nodes[b]))
            if delta < .01:
                continue
            active.update((a, b))
            for start, end in [(a, b)] if e["oneway"] else [(a, b), (b, a)]:
                old = self.edges[start].get(end)
                if old is None or old["width"] < e["width"]:
                    self.edges[start][end] = e
                    self.lengths[start, end] = delta
        self.active = sorted(active)
        if len(active) < 2:
            raise ValueError(f"No paved routes with road width >= {width:g} m")

    def snap(self, wp, max_distance=250, towards=None):
        if isinstance(wp, (int, str)):
            if str(wp) not in self.active:
                raise ValueError(f"Unknown or inaccessible node {wp}")
            return str(wp)
        if not isinstance(wp, list) or len(wp) != 2:
            raise ValueError("Expected OSM node IDs or [latitude, longitude] waypoints")
        lat, lon = map(float, wp)
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            raise ValueError("Out-of-range GPS coordinates")

        def distance(k):
            p = self.nodes[k]
            return 111320 * hypot(p["lat"] - lat, (p["lon"] - lon) * cos(radians(lat)))

        def score(k):
            d = distance(k)
            if not towards or d > max_distance:
                return d if not towards else inf
            # Opposing carriageways can be a few metres apart. Prefer the
            # nearer one unless its traffic runs away from the next waypoint.
            p = self.nodes[k]
            dx = (towards[1] - lon) * cos(radians(lat))
            dz = lat - towards[0]
            if hypot(dx,dz) < 1e-9:
                return d
            def alignment(key):
                q = self.nodes[key]
                x, z = q["x"] - p["x"], q["z"] - p["z"]
                return (dx*x + dz*z) / max(1e-12, hypot(dx,dz) * hypot(x,z))
            forward = max((alignment(t) for t in self.edges.get(k, {})), default=-1)
            return d + 22 * max(0, -forward)
        best = min(self.active, key=score)
        if distance(best) > max_distance:
            raise ValueError(f"No eligible road node within {max_distance} m of {wp}")
        return best

    def loops(self, waypoints):
        """GPS circuits can still close after OSM splits, reversals and new one-ways."""
        seen = set()
        reason = "No directed loop through the requested waypoints"
        for controls in (waypoints, waypoints[::-1]):
            for directed in (False, True):
                stops = [self.snap(p, 80, controls[(i+1) % len(controls)] if directed else None)
                         for i,p in enumerate(controls)]
                # Greedily taking the shortest first section may use the only
                # bridge back. Try starting the cycle at other controls too.
                for _ in range(len(stops)):
                    try:
                        path = self.through(stops, False)
                    except ValueError as exc:
                        reason = str(exc)
                    else:
                        signature = frozenset(zip(path, path[1:]))
                        if signature not in seen:
                            seen.add(signature)
                            yield path
                    stops = stops[1:] + stops[:1]
        if not seen:
            raise ValueError(reason)

    def encloses(self, path, coordinate):
        lat, lon = coordinate
        inside = False
        for a,b in zip(path, path[1:]):
            p, q = self.nodes[a], self.nodes[b]
            if (p["lat"] > lat) != (q["lat"] > lat):
                east = p["lon"] + (lat - p["lat"]) * (q["lon"] - p["lon"]) / (q["lat"] - p["lat"])
                if lon < east:
                    inside = not inside
        return inside

    def shortest(self, a, b, forbidden, blocked=None, budget=inf):
        frontier = [(0, a)]
        best, previous = {a: 0}, {}
        while frontier:
            length, k = heappop(frontier)
            if k == b:
                path = [b]
                while path[-1] != a:
                    path.append(previous[path[-1]])
                return path[::-1]
            if best[k] < length:
                continue
            for nxt in self.edges.get(k, {}):
                if nxt in forbidden or (k, nxt) == blocked:
                    continue
                cost = length + self.lengths[k, nxt]
                if cost <= budget and cost < best.get(nxt, inf):
                    best[nxt], previous[nxt] = cost, k
                    heappush(frontier, (cost, nxt))
        return []

    def through(self, stops, sprint):
        if not sprint and stops[0] == stops[-1]:
            stops = stops[:-1]
        if len(stops) < 2 or len(set(stops)) < len(stops):
            raise ValueError("Waypoints must snap to distinct nodes, apart from a final return to start")
        path = stops[:1]
        for i, to in enumerate(stops[1:] + ([] if sprint else stops[:1])):
            forbidden = (set(path) | set(stops[i + 2:])) - {to}
            blocked = (path[-1], path[-2]) if len(path) > 1 else None
            section = self.shortest(path[-1], to, forbidden, blocked)
            if not section:
                raise ValueError(f"No simple directed route from {path[-1]} to {to}. Check widths, one-way roads and waypoint order.")
            path.extend(section[1:])
        return path

    def suggestions(self, prompt, seed=None):
        """Score named streets and landmarks, then explore a bounded set of anchored cycles."""
        match = re.search(r"(\d+(?:\.\d+)?)\s*(?:km|kilomet(?:er|re)s?)\b", prompt, re.I)
        target = float(match[1]) * 1000 if match else 4500
        if target < 200 or target > 100000:
            raise ValueError("Choose a target route between 0.2 and 100 km")
        query = words(prompt)
        fast = bool(query & {"fast", "speed", "long", "gt"})
        rank = defaultdict(int)
        for k, neighbors in self.edges.items():
            for b, edge in neighbors.items():
                score = len(words(edge.get("name", "")) & query)
                if score:
                    rank[k] = max(rank[k], score)
                    rank[b] = max(rank[b], score)
        for f in self.features:
            score = len(words(f.get("name", "")) & query)
            if score and f["points"]:
                p = f["points"][0]
                nearest = min(self.active, key=lambda k: dist(xyz(self.nodes[k]), p))
                rank[nearest] = max(rank[nearest], score)
        if seed:
            anchors = [seed]
        elif rank:
            anchors = sorted(rank, key=lambda k: (-rank[k], k))[:600]
        else:
            anchors = self.active
        step = max(1, len(anchors) // 12)
        seen, candidates = set(), []
        for a in anchors[::step][:12]:
            # A bypass around one edge finds local loops. A return via a distant
            # node avoids always picking the smallest residential block.
            for b in self.edges.get(a, {}):
                path = self.shortest(b, a, set(), (b, a), target * 2)
                if path:
                    candidates.append([a, *path])
            origin = xyz(self.nodes[a])
            by_radius = sorted(self.active, key=lambda k: abs(dist(origin, xyz(self.nodes[k])) - .365 * target))
            for b in by_radius[:80:16]:
                if b == a:
                    continue
                try:
                    candidates.append(self.through([a, b], False))
                except ValueError:
                    continue
        ranked = []
        for path in candidates:
            signature = frozenset(path)
            if signature in seen:
                continue
            seen.add(signature)
            length = sum(self.lengths[pair] for pair in zip(path, path[1:]))
            if match and abs(length - target) > .35 * target:
                continue
            names = set()
            for a, b in zip(path, path[1:]):
                names.update(words(self.edges[a][b].get("name", "")))
            penalty = abs(length - target) / target - .12 * len(names & query)
            if fast:
                # Prefer wide streets as a tie-breaker. Geometry is checked separately.
                penalty -= .01 * min(self.edges[a][b]["width"] for a, b in zip(path, path[1:]))
            ranked.append((penalty, path))
        return [path for _, path in sorted(ranked)]

    def route(self, request):
        points = [self.snap(p) for p in request.get("waypoints", [])]
        if request.get("sprint") and len(points) < 2:
            raise ValueError("Sprint requires start and finish waypoints")
        if len(points) >= 2:
            return [self.through(points, request.get("sprint", False))]
        return self.suggestions(request.get("prompt") or "", points[0] if points else None)
