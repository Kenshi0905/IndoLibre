"""Route an IndoLibre request, compile the street circuit, then run LibreCorsa's native checks."""
import argparse
import json
from math import isfinite
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from tempfile import NamedTemporaryFile, TemporaryDirectory

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts/world"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from course import make_course
from fetch_osm_cuttack import ARCHIVE_DIGEST
from projection import unproject
from routing import Streets
from track_mesh import build_glb


def validate(request):
    if not isinstance(request, dict) or not re.fullmatch(r"[a-z0-9_]{1,64}", str(request.get("id", ""))):
        raise ValueError("Supply an id with 1-64 lowercase letters, underscores or digits")
    if not isinstance(request["id"], str) or re.fullmatch("con|prn|aux|nul|com[0-9]|lpt[0-9]", request["id"]):
        raise ValueError("Invalid circuit ID")
    for key in ("prompt", "name"):
        if key in request and not isinstance(request[key], str):
            raise ValueError(f"Expected a string for {key}")
    for key, low, high in [("minWidthM", 4, 100), ("preferWidthM", 4, 100),
                           ("corridorM", 0, 1000), ("lineMarginM", 0, 5)]:
        if key in request and not (type(request[key]) in (float, int) and isfinite(request[key]) and low <= request[key] <= high):
            raise ValueError(f"Expected {low} <= {key} <= {high}")
    if not (request.get("waypoints") or (request.get("prompt") or "").strip()):
        raise ValueError("Specify --prompt, --waypoints or --request")
    if not isinstance(request.get("waypoints", []), list) or not isinstance(request.get("sprint", False), bool):
        raise ValueError("Expected an array of waypoints and a boolean sprint flag")
    if not isinstance(request.get("requireReal", False), bool):
        raise ValueError("requireReal must be a boolean")
    limits = request.get("lengthRangeM")
    if "lengthRangeM" in request and not (
            isinstance(limits, list) and len(limits) == 2 and
            all(type(v) in (int, float) and isfinite(v) for v in limits) and 200 <= limits[0] <= limits[1]):
        raise ValueError("Expected lengthRangeM [minimum, maximum] in metres")
    def valid_pair(p):
        return (isinstance(p, list) and len(p) == 2 and
                all(type(v) in (int,float) and abs(v) <= limit for v,limit in zip(p,(90,180))))
    if "enclose" in request and not valid_pair(request["enclose"]):
        raise ValueError("Expected a landmark [latitude, longitude] inside the loop")
    if request.get("requireReal"):
        stops = request.get("waypoints", [])
        if not (2 <= len(stops) <= 24 and all(map(valid_pair, stops))) or request.get("sprint"):
            raise ValueError("A surveyed loop requires 2 to 24 GPS waypoints")
        if request.get("estimatedScenery") or request.get("corridorM", 150) == 0:
            raise ValueError("Surveyed circuits require real scenery with a nonzero corridor")


def require_survey(graph):
    digests = graph.get("sha256", {})
    audit = graph.get("demAudit", {})
    if (any(graph.get(k) is not False for k in ("synthetic", "estimatedElevation", "estimatedNodeIds"))
            or graph.get("estimatedScenery") or not graph.get("terrain")
            or digests.get("osm") == ARCHIVE_DIGEST
            or audit.get("sha256") != digests.get("dem") or audit.get("emptyNeighborhoods") != 0
            or not all(re.fullmatch("[a-f0-9]{64}", str(digests.get(k,""))) for k in ("osm","dem"))
            or any(f.get("estimated") for f in graph.get("features", []))
            or not any(f["kind"] == "building" for f in graph.get("features", []))):
        raise ValueError("Real circuit requires an OSM + DEM graph with surveyed buildings and input digests. "
                         "Synthetic, roads-only, flat and infilled previews are ineligible.")


def compile_route(graph, request):
    validate(request)
    real = request.get("requireReal", False)
    if real:
        require_survey(graph)
    width = request.get("minWidthM", 8.5)
    # Never relax the hard minimum. Prefer major roads, then try the narrower
    # measured widths common on divided approaches and junction connectors.
    preferred = request.get("preferWidthM", width)
    widths = [width] if preferred <= width else [preferred, *[v for v in (8,7,6.5,6) if width < v < preferred], width]
    reason = "No cycle matches the requested distance and width. Try waypoints or a lower --min-width."
    for threshold in widths:
        try:
            roads = Streets(graph, threshold)
            paths = roads.loops(request["waypoints"]) if real else roads.route(request)
            for path in paths:
                if request.get("enclose") and not roads.encloses(path, request["enclose"]):
                    reason = "Loop does not surround the requested landmark"
                    continue
                try:
                    data = make_course(roads, path, request, bool(graph.get("synthetic")))
                except ValueError as exc:
                    reason = str(exc)
                    continue
                length = data["metadata"]["lengthMeters"]
                if "lengthRangeM" in request:
                    low, high = request["lengthRangeM"]
                    if not low <= length <= high:
                        reason = f"Loop length {length} m is outside {low}-{high} m"
                        continue
                data["metadata"]["geodata"] = {
                    "attribution": graph.get("attribution"), "sources": graph.get("sources", []),
                    "sha256": graph.get("sha256", {}),
                    "estimatedElevation": bool(graph.get("estimatedElevation")),
                    "estimatedNodeIds": bool(graph.get("estimatedNodeIds")),
                    "estimatedScenery": bool(graph.get("estimatedScenery") or
                                             (request.get("estimatedScenery") and not graph.get("features"))),
                }
                if real:
                    lat, lon, _ = unproject(*data["samples"][0]["p"])
                    data["metadata"]["geotags"] = [f"{lat:.7f}", f"{lon:.7f}"]
                    data["metadata"]["geodata"]["osmSource"] = graph.get("osmSource", {})
                    data["metadata"]["geodata"]["demAudit"] = graph["demAudit"]
                    data["metadata"]["geodata"]["osmWays"] = list(dict.fromkeys(
                        roads.edges[a][b]["way"] for a,b in zip(path,path[1:])))
                return data
        except ValueError as exc:
            reason = str(exc)
    raise ValueError(reason)


def entry(data):
    m = data["metadata"]
    tid = m["id"]
    sprint = m.get("pointToPoint")
    result = dict(id=tid, name=m["name"], layout="Sprint" if sprint else "Street circuit", country=m["country"],
                  city=m["city"], lengthM=sprint["finishS"] if sprint else m["lengthMeters"],
                  direction=m["direction"], turns=len(data["turns"]), dataUrl=f"/tracks/{tid}/track_data.json",
                  type="hillclimb" if sprint else "street", quality="sim")
    geo = m["geodata"]
    result.update(synthetic=m["synthetic"], estimated=any(geo[k] for k in
                  ("estimatedElevation", "estimatedScenery", "estimatedNodeIds")),
                  attribution=geo["attribution"], sha256=geo["sha256"])
    if not m["synthetic"]:
        result["credit"] = dict(title="OpenStreetMap", author="OpenStreetMap contributors",
                                url="https://www.openstreetmap.org/copyright", license="ODbL 1.0",
                                licenseUrl="https://opendatacommons.org/licenses/odbl/1-0/")
    return result


def register(root, catalog):
    src = root / "src/lib/hosted-content.ts"
    if src.exists():
        code = src.read_text(encoding="utf-8")
        pattern = r'(REPO_TRACK_IDS[^=\n]*=\s*new Set(?:<string>)?\s*\(\s*)(\[[^\]]*\])'
        match = re.search(pattern, code)
        if match:
            ids = json.loads(match[2])
            if catalog["id"] not in ids:
                ids.append(catalog["id"])
                src.write_text(code[:match.start(2)] + json.dumps(ids) + code[match.end(2):], encoding="utf-8")
        elif "INDOLIBRE_TRACKS" not in code:
            raise ValueError("Unknown REPO_TRACK_IDS declaration, check hosted-content.ts")
    path = root / "public/tracks/index.json"
    index = json.loads(path.read_text(encoding="utf-8")) if path.exists() else []
    index = [e for e in index if e["id"] != catalog["id"]]
    index.append(catalog)
    path.write_text(json.dumps(index, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def native_tools(root, tid, data, light, margin):
    def run(*args):
        subprocess.run(["node", "--import", "tsx", *args], cwd=root, check=True)

    jobs = str(min(4, max(1, (os.cpu_count() or 2) - 1)))
    for car in ("f1", "gt3"):
        run("scripts/ai/optimize-lines.ts", "--track", tid, "--car", car, "--write",
            *(["--strict"] if data["metadata"]["geodata"].get("osmWays") else []),
            *(["--edge", str(margin)] if margin > 0 else []),
            *(["--no-mintime", "--iters", "1", "--jobs", jobs, "--time-limit", "90"] if light else []))
    verify = root / "scripts/tracks/verify-tracks.ts"
    sprint = data["metadata"].get("pointToPoint")
    if not sprint:
        run(str(verify), tid)
        return
    # Upstream's verifier starts 60 m in, then asks for a lap and 100 m.
    # On an open course this would drive onto the non-drivable return spline.
    # Limit only the tested distance, preserving all vehicle checks and thresholds.
    source = verify.read_text(encoding="utf-8")
    goal = str(sprint["finishS"] - 60)
    for old, new in [("dist < L + 100", f"dist < {goal}"), ("dist >= L", f"dist >= {goal}")]:
        if source.count(old) != 1:
            raise ValueError("Upstream verifier changed. Check its open-course termination condition.")
        source = source.replace(old, new)
    with NamedTemporaryFile(mode="w", encoding="utf-8", suffix=".ts", dir=verify.parent, delete=False) as tmp:
        tmp.write(source)
    try:
        run(tmp.name, tid)
    finally:
        Path(tmp.name).unlink(missing_ok=True)


def export(graph, request, root, *, draft=False, compress=False, light=False):
    data = compile_route(graph, request)
    tid = request["id"]
    directory = root / "public/tracks" / tid
    if not draft:
        for required in ("scripts/world/meshopt.mjs", "scripts/ai/optimize-lines.ts",
                         "scripts/tracks/verify-tracks.ts", "src/lib/hosted-content.ts", "node_modules/tsx"):
            if not (root / required).exists():
                raise ValueError(f"Missing {required}. Install LibreCorsa first or use --draft for a preview.")
    obj = build_glb(data, graph, request.get("corridorM", 150), request.get("estimatedScenery", False))
    if request.get("requireReal") and not any(n["name"].startswith("Facade_") for n in obj.doc["nodes"]):
        raise ValueError("No usable OSM building footprints inside the circuit corridor")
    catalog = entry(data)
    directory.mkdir(parents=True, exist_ok=True)
    glb = directory / f"{tid}.glb"
    track = directory / "track_data.json"
    listing = directory / "circuit.json"
    if track.exists() and not json.loads(track.read_text(encoding="utf-8"))["metadata"].get("indoLibre"):
        raise ValueError("That ID belongs to another circuit. Choose a different --id.")
    data["metadata"]["indoLibre"] = {"draft": draft}
    # Native tooling looks up the public files by ID. Restore an existing
    # installation if compression, catalogue updates, optimisation or a lap fails.
    replay = directory / "rivals.json"
    targets = [glb, track, listing, replay, root / "public/tracks/index.json", root / "src/lib/hosted-content.ts"]
    with TemporaryDirectory() as tmp:
        snapshots = [(p, Path(tmp) / str(i)) for i, p in enumerate(targets)]
        for p, backup in snapshots:
            if p.exists():
                shutil.copyfile(p, backup)
        try:
            # Never serve a ghost from the previous layout during optimisation.
            replay.unlink(missing_ok=True)
            obj.write(glb)
            track.write_text(json.dumps(data, allow_nan=False, separators=(",", ":")) + "\n", encoding="utf-8")
            listing.write_text(json.dumps(catalog, indent=2) + "\n", encoding="utf-8")
            if not draft or compress:
                # Preserve loose centreline edges, unquantized collider coordinates
                # and triangle ordering. Every encoded view is decoded and compared.
                script = "scripts/world/meshopt.mjs"
                subprocess.run(["node", script, str(glb)], cwd=root, check=True)
            register(root, catalog)
            if not draft:
                native_tools(root, tid, data, light, request.get("lineMarginM", 0))
        except BaseException:
            for p, backup in snapshots:
                if backup.exists():
                    shutil.copyfile(backup, p)
                else:
                    p.unlink(missing_ok=True)
            raise
    return catalog


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    candidates = [ROOT / "public/world" / name / "road_graph.json"
                  for name in ("cuttack", "cuttack_legacy", "test_district")]
    parser.add_argument("--graph", type=Path, default=next((p for p in candidates if p.exists()), candidates[0]))
    parser.add_argument("--request", type=Path, help="CircuitRequest JSON from the browser")
    parser.add_argument("--id")
    parser.add_argument("--name")
    parser.add_argument("--prompt")
    parser.add_argument("--waypoints", type=json.loads, help='JSON array of node IDs or [lat,lon] pairs')
    parser.add_argument("--sprint", action="store_true", default=None)
    parser.add_argument("--min-width", dest="minWidthM", type=float)
    parser.add_argument("--corridor", dest="corridorM", type=float)
    parser.add_argument("--line-margin", dest="lineMarginM", type=float, help="Racing-line centre clearance to the edge, metres")
    parser.add_argument("--estimated-scenery", dest="estimatedScenery", action="store_true", default=None,
                        help="Add procedural buildings and trees when a road-only extract lacks features")
    parser.add_argument("--draft", action="store_true", help="Skip native race-line and lap checks, for previews only")
    parser.add_argument("--compress", action="store_true", help="Apply lossless meshopt compression even to a draft")
    parser.add_argument("--light", action="store_true", help="Run a single native optimizer sweep without mintime")
    args = parser.parse_args()
    try:
        graph = json.loads(args.graph.read_text(encoding="utf-8"))
        print("Routing on", args.graph, "(synthetic)" if graph.get("synthetic") else "")
        request = json.loads(args.request.read_text(encoding="utf-8")) if args.request else {}
        if not isinstance(request, dict):
            raise ValueError("Expected a JSON request object")
        for key in ("id", "name", "prompt", "waypoints", "sprint", "minWidthM", "corridorM", "estimatedScenery", "lineMarginM"):
            value = getattr(args, key)
            if value is not None:
                request[key] = value
        output = export(graph, request, ROOT, draft=args.draft, compress=args.compress, light=args.light)
        status = "DRAFT, no lap checks" if args.draft else "Native lap checks passed"
        print(f"{status} | {output['name']} | {output['lengthM']:.1f} m | {output['turns']} turns | {output['dataUrl']}")
    except (ValueError, TypeError, OSError, subprocess.CalledProcessError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
