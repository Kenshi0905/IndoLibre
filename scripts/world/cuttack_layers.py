"""Prepare the two bounded satellite layers offline, then load them without GIS dependencies."""
import csv
import gzip
import hashlib
import json
from pathlib import Path

BUILDINGS = "https://storage.googleapis.com/open-buildings-data/v3/polygons_s2_level_6_gzip_no_header/3a19_buildings.csv.gz"
COVER = "https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_N18E084_Map.tif"
ROOT = Path(__file__).parent


def attach(graph, region):
    path = ROOT / f"{region}.layers.json.gz"
    if not path.exists():
        return
    data = path.read_bytes()
    layers = json.loads(gzip.decompress(data))
    if layers["inputs"] != graph["sha256"] or layers["bounds"] != list(graph["bounds"]):
        print("Skipping satellite layers for a different OSM or DEM snapshot")
        return
    graph["features"].extend(layers["buildings"])
    graph["landCover"] = layers["landCover"]
    graph["satellite"] = dict(buildings=len(layers["buildings"]), **layers["sources"])
    graph["sha256"]["satellite"] = hashlib.sha256(data).hexdigest()
    graph["sources"].extend([BUILDINGS, COVER])
    graph["attribution"] += " · Google Open Buildings v3 (ODbL) · © ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021)"


def prepare(graph, csv_path, tif_path, region):
    import rasterio
    import shapely as geo
    from build_city_tiles import dem
    from projection import project, unproject
    from rasterio.windows import from_bounds

    if graph.get("satellite") or graph["synthetic"] or graph["estimatedElevation"]:
        raise ValueError("Use the original measured graph")
    south, west, north, east = graph["bounds"]
    with rasterio.open(tif_path) as src:
        window = from_bounds(west-.01, south-.01, east+.01, north+.01, src.transform)
        pixels = src.read(1, window=window)
        inverse = ~src.window_transform(window)

    def cover(lat, lon):
        x, y = inverse * (lon, lat)
        return int(pixels[int(y), int(x)])

    grid = graph["terrain"]
    x0, z0 = grid["x"]//500*500, grid["z"]//500*500
    xs = range(x0, grid["x"] + grid["cols"]*grid["step"] + 501, 20)
    zs = range(z0, grid["z"] + grid["rows"]*grid["step"] + 501, 20)
    land = dict(x=x0, z=z0, step=20, cols=len(xs),
                classes=[cover(*unproject(x, 0, z)[:2]) for z in zs for x in xs])

    def xy(points):
        return [(x, z) for x, _, z in points]

    # Protect complete road corridors including the shoulder, and existing mapped features.
    nodes = graph["nodes"]
    def node(k):
        return nodes[k]["x"], nodes[k]["z"]
    protected = [geo.LineString([node(a), node(b)]).buffer(width/2+2, quad_segs=4)
                 for a, b, width in sorted({(*sorted((e["a"], e["b"])), e["width"]) for e in graph["edges"]})]
    for f in graph["features"] + graph.get("exclusionZones", []):
        if len(f["points"]) >= 3:
            protected.append(geo.Polygon(xy(f["points"]), [xy(h) for h in f.get("holes", [])]).buffer(.4))
    obstacles = geo.STRtree(protected)
    candidates = []
    with gzip.open(csv_path, "rt") as rows:
        for row in csv.reader(rows):
            if not south <= float(row[0]) <= north or not west <= float(row[1]) <= east:
                continue
            lat, lon, area, score = map(float, row[:4])
            if score < .82 or area < 20 or cover(lat, lon) in (80, 90, 95):
                continue
            ring = geo.from_wkt(row[4]).exterior.coords[:-1]
            if not all(west <= x <= east and south <= y <= north for x, y in ring):
                continue
            poly = geo.Polygon([(round(x, 2), round(z, 2)) for x, _, z in
                                (project(y, x) for x, y in ring)])
            if poly.is_valid and not obstacles.query(poly, predicate="intersects").size:
                candidates.append((score, row[5], poly))
    candidates.sort(key=lambda item: (-item[0], item[1]))
    nearby = geo.STRtree([p for _, _, p in candidates])
    accepted = set()
    buildings = []
    for i, (score, code, poly) in enumerate(candidates):
        if accepted.intersection(nearby.query(poly, predicate="intersects")):
            continue
        accepted.add(i)
        points = [[x, round(dem(grid, x, z), 3), z] for x, z in poly.exterior.coords[:-1]]
        # Conservative visual proxy, never overwrite tagged heights or infer a use.
        height = 3.2 if poly.area < 55 else 6.4 if poly.area < 180 else 9.6
        buildings.append(dict(kind="building", id=f"ob:{code}", points=points, height=height,
                              heightSource="areaEstimate", confidence=score, source="Google Open Buildings v3"))
    def digest(path):
        with open(path, "rb") as stream:
            return hashlib.file_digest(stream, "sha256").hexdigest()
    layers = dict(inputs=graph["sha256"], bounds=graph["bounds"], buildings=buildings, landCover=land,
                  sources=dict(openBuildingsSha256=digest(csv_path), worldCoverSha256=digest(tif_path)))
    dest = ROOT / f"{region}.layers.json.gz"
    dest.write_bytes(gzip.compress(json.dumps(layers, separators=(",", ":")).encode(), mtime=0))
    print(dest, len(buildings))


if __name__ == "__main__":
    import sys
    _, graph_path, csv_path, tif_path, region = sys.argv
    prepare(json.loads(Path(graph_path).read_bytes()), csv_path, tif_path, region)
