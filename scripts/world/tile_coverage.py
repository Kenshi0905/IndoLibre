"""Reconcile the delivered 500 m tiles with graph geometry and draw a coverage atlas."""
import argparse
from collections import Counter
import hashlib
from html import escape
import json
from math import floor, fsum, hypot, sqrt
from pathlib import Path
import struct
from textwrap import wrap

if __package__:
    from .coverage_gate import validate_coverage
else:
    from coverage_gate import validate_coverage


def address(x, z):
    return f"tile_{floor(x/500)}_{floor(z/500)}"


def portions(a, b):
    """Split the centreline exactly at tile borders, including diagonal corners."""
    x, z = a
    dx, dz = b[0]-x, b[1]-z
    cuts = {0., 1.}
    for start, step in ((x, dx), (z, dz)):
        lo, hi = sorted((start, start + step))
        for i in range(floor(lo / 500) + 1, floor(hi / 500) + 1):
            if 500 * i < hi:
                cuts.add((500 * i - start) / step)
    cuts = sorted(cuts)
    length = hypot(dx, dz)
    for lo, hi in zip(cuts, cuts[1:]):
        t = (lo+hi)/2
        yield address(x+t*dx, z+t*dz), length*(hi-lo)


def glb_stats(path):
    with path.open("rb") as file:
        magic, version, size, count, kind = struct.unpack("<4sIII4s", file.read(20))
        if (magic, version, size, kind) != (b"glTF", 2, path.stat().st_size, b"JSON") or count > size-20:
            raise ValueError(f"Invalid GLB header in {path}")
        doc = json.loads(file.read(count))
    vegetation = doc["scenes"][0].get("extras", {}).get("vegetation", [])
    triangles = sum(doc["accessors"][part["indices"]]["count"]//3 for mesh in doc["meshes"]
                    for part in mesh["primitives"] if part.get("mode", 4) == 4)
    return dict(bytes=size, triangles=triangles, vegetation=len(vegetation))


def summarize(world):
    raw = (world / "road_graph.json").read_bytes()
    graph = json.loads(raw)
    manifest = json.loads((world / "world_manifest.json").read_bytes())
    if (hashlib.sha256(raw).hexdigest() != manifest.get("roadGraphSha256")
            or manifest["tileSizeM"] != 500 or graph["sha256"] != manifest["sha256"]
            or any(manifest[k] is not False for k in ("synthetic", "estimatedElevation", "estimatedScenery"))):
        raise ValueError("Graph, tile scale, provenance or source flags do not match a measured release")
    coverage = validate_coverage(graph, require_city=True)
    if coverage != manifest["coverage"]:
        raise ValueError("Manifest coverage differs from independently counted geometry")
    tiles = {}
    for key, info in manifest["tiles"].items():
        geometry = {lod: glb_stats(world / info[lod]) for lod in ("lod0", "lod1", "collider")}
        tiles[key] = dict(x=info["x"], z=info["z"], roadM=0., nonDrivableM=0., buildings=0,
                          sources=Counter(), pointsOfInterest=0, vegetation=geometry["lod0"]["vegetation"],
                          geometry=geometry, rejections={}, rejected=0)
    nodes = graph["nodes"]
    seen = set()
    for e in graph["edges"]:
        a, b = ((nodes[e[k]]["x"], nodes[e[k]]["z"]) for k in ("a", "b"))
        pair = tuple(sorted((a,b)))
        if pair not in seen:
            seen.add(pair)
            for key, length in portions(a,b):
                tiles[key]["roadM"] += length
    for way in graph["nonDrivableWays"]:
        for a, b in zip(way["points"], way["points"][1:]):
            for key, length in portions(a[::2], b[::2]):
                tiles[key]["nonDrivableM"] += length
    for f in graph["features"]:
        if f["kind"] == "building":
            pts = f["points"]
            tile = tiles[address(*(fsum(p[i] for p in pts)/len(pts) for i in (0,2)))]
            tile["buildings"] += 1
            tile["sources"][f.get("source", "osm")] += 1
    for poi in graph["pointsOfInterest"]:
        tiles[address(*poi["point"][::2])]["pointsOfInterest"] += 1
    reasons = Counter()
    spatial = "buildingRejections" in graph
    if spatial:
        for key, rejection in graph["buildingRejections"].items():
            tiles[key].update(rejections=rejection, rejected=sum(rejection.values()))
            reasons.update(rejection)
        for reason in ("slivers", "osmDuplicates", "waterRejected", "roadRejected", "providerDuplicates"):
            if reasons[reason] != graph["buildingMerge"]["stats"][reason]:
                raise ValueError(f"Missing or duplicate rejection in {reason}")
    else:
        for tile in tiles.values():
            tile.update(rejections=None, rejected=None)
    total = dict(roadKm=round(fsum(t["roadM"] for t in tiles.values())/1000, 6),
                 buildings=sum(t["buildings"] for t in tiles.values()),
                 vegetation=sum(t["vegetation"] for t in tiles.values()),
                 rejected=sum(reasons.values()) if spatial else None,
                 pointsOfInterest=len(graph["pointsOfInterest"]), barrierPieces=len(graph.get("barriers", [])))
    if (total["roadKm"] != coverage["roadKm"] or total["buildings"] != coverage["buildings"]
            or total["vegetation"] != manifest["propPlacement"]["totalVegetation"]):
        raise ValueError("Tile sums disagree with the delivered manifest")
    for tile in tiles.values():
        for k in ("roadM", "nonDrivableM"):
            tile[k] = round(tile[k], 6)
    return dict(totals=total, rejectionReasons=dict(reasons) if spatial else None, tiles=tiles,
                sourceHashes=graph["sha256"], roadGraphSha256=manifest["roadGraphSha256"],
                bounds=graph["bounds"], origin=graph["origin"], attribution=graph["attribution"],
                method={"roadM":"Unique centreline portions clipped at each 500 m cell edge",
                        "buildings":"One cell per footprint, assigned by mean outer vertex to match coverage gate",
                        "rejected":"Projected candidate centroids before rejection. Empty and off-map inputs excluded",
                        "vegetation":"Actual instances in delivered LOD0 scene extras, including shrubs"})


def atlas(report):
    """Standalone SVG with one north-up, common-scale panel per measure."""
    cells = list(report["tiles"].values())
    x0, z0 = (min(c[k] for c in cells) for k in ("x", "z"))
    credits = wrap(report["attribution"], width=145, break_on_hyphens=False)
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 {1090+21*len(credits)}">',
             '<style>text{font:16px Segoe UI,sans-serif;fill:#203c46}.title{font-weight:650;font-size:31px}'
             '.label{font-size:21px;font-weight:600}.small{font-size:14px;fill:#3d5a61}</style>',
             '<rect width="100%" height="100%" fill="#fbfaf6"/>',
             '<text x="46" y="50" class="title">Cuttack  /  Source coverage and rendered vegetation</text>',
             f'<text x="46" y="82">{len(cells)} cells  ·  500 m per side  ·  north up  ·  '
             'hover over a cell in the SVG to see its value</text>']
    for i, (key, label, end) in enumerate((
            ("roadM", "Drivable road length (m)", (27, 85, 150)),
            ("buildings", "Unique building footprints", (68, 46, 120)),
            ("rejected", "Rejected footprint candidates", (190, 67, 16)),
            ("vegetation", "Trees and shrubs in LOD0", (0, 106, 73)))):
        x, y = 46 + (i%2)*614, 136 + (i//2)*454
        parts.append(f'<text x="{x}" y="{y}" class="label">{label}</text>')
        if report["totals"].get(key, 0) is None:
            parts.append(f'<text x="{x}" y="{y+64}">Spatial rejections unavailable for this release.</text>')
            continue
        peak = max(c[key] for c in cells)
        def color(value):
            scale = sqrt(value / peak) if peak else 0
            return "#" + "".join(f"{round(a+(b-a)*scale):02x}" for a,b in zip((231,235,233),end))
        for ident, c in report["tiles"].items():
            cx, cz = x+(c["x"]-x0)*17, y+18+(c["z"]-z0)*17
            value = c[key]
            detail = ", ".join(f"{k} {v}" for k,v in (c["rejections"] or {}).items()) if key == "rejected" else ""
            tip = escape(f"{ident} · {value:,.1f} {detail}")
            parts.append(f'<rect x="{cx}" y="{cz}" width="16" height="16" fill="{color(value)}">'
                         f'<title>{tip}</title></rect>')
        parts.append(f'<text x="{x}" y="{y+416}" class="small">0</text>')
        for j in range(11):
            parts.append(f'<rect x="{x+22+j*17}" y="{y+403}" width="16" height="13" fill="{color(peak*j/10)}"/>')
        parts.append(f'<text x="{x+220}" y="{y+416}" class="small">{peak:,.0f} per cell</text>')
    parts.append('<text x="46" y="1042" class="small">Each panel uses its own square-root color scale. '
                 'Zero indicates no records in the selected source layers. Individual trees are modeled.</text>')
    for i, line in enumerate(credits):
        parts.append(f'<text x="46" y="{1073+i*21}" class="small">{escape(line)}</text>')
    return "\n".join(parts + ["</svg>"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("world", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    report = summarize(args.world)
    args.out.mkdir(exist_ok=True, parents=True)
    (args.out / "coverage.json").write_text(json.dumps(report, indent=2, allow_nan=False)+"\n", encoding="utf8")
    (args.out / "coverage.svg").write_text(atlas(report)+"\n", encoding="utf8")
    print(json.dumps(report["totals"]))
