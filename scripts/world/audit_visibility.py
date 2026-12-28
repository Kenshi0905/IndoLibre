"""Compare road visibility on the original and graded terrain, without releasing tiles.

Only the terrain and asphalt at edge midpoints are sampled here. Use
audit_tiles.mjs separately for independent readback of the built GLBs.
"""
import argparse
from collections import defaultdict
import hashlib
import json
import math
from pathlib import Path
import sys

if __package__:
    from .build_city_tiles import Batch, GROUND, SIZE, STEP, cross, road_index, terrain
    from .placement import Clearance
else:
    from build_city_tiles import Batch, GROUND, SIZE, STEP, cross, road_index, terrain
    from placement import Clearance


def legacy_cuts(segments):
    """Reproduce the pre-grading builder on the same graph for comparison."""
    cuts = {}
    for seg in segments:
        if seg.edge["bridge"] or seg.edge["layer"] > 0:
            continue
        radius = seg.r+1.45*STEP
        nx, nz = seg.norm
        x0,y0,z0 = seg.a
        x1,y1,z1 = seg.b
        for x in range(math.ceil((min(x0,x1)-radius)/STEP)*STEP, int(max(x0,x1)+radius)+1, STEP):
            for z in range(math.ceil((min(z0,z1)-radius)/STEP)*STEP, int(max(z0,z1)+radius)+1, STEP):
                distance = max(0, min(seg.length,(x-x0)*nz-(z-z0)*nx))
                if (x-x0-nz*distance)**2+(z-z0+nx*distance)**2 <= radius**2:
                    y = y0+(y1-y0)*distance/seg.length
                    cuts[x,z] = min(cuts.get((x,z), math.inf), y)
    return cuts


def height(point, faces):
    for a,b,c in faces:
        area = cross(a,b,c)
        u,v = cross(a,point,c)/area, cross(a,b,point)/area
        if min(u,v,1-u-v) >= -1e-7:
            return a[1]*(1-u-v)+b[1]*u+c[1]*v
    raise ValueError(f"Missing geometry under {point}")


def probes(segments):
    by_tile = defaultdict(list)
    for seg in segments:
        p = seg.point(.5,0)
        r = seg.r
        a,b,c,d = seg.point(0,-r),seg.point(0,r),seg.point(1,r),seg.point(1,-r)
        y = height(p, ((a,b,c),(a,c,d)))
        key = math.floor(p[0]/SIZE),math.floor(p[2]/SIZE)
        by_tile[key].append(((p[0]%SIZE,y,p[2]%SIZE),seg.edge))
    return by_tile


def sample(grid, cuts, site, by_tile, lod):
    checked = buried = risk = bridge_risk = 0
    minimum = math.inf
    worst = None
    for (i,j), rows in by_tile.items():
        tile = Batch((i*SIZE,0,j*SIZE))
        tile.clearance = site
        terrain(tile,grid,cuts,lod)
        vertices, indices, *_ = tile.groups[GROUND]
        cells = defaultdict(list)
        step = tile.terrain_step
        for k in range(0,len(indices),3):
            face = [vertices[n] for n in indices[k:k+3]]
            key = tuple(int(min(p[a] for p in face)//step) for a in (0,2))
            cells[key].append(face)
        for p,edge in rows:
            checked += 1
            gap = p[1]-height(p,cells[int(p[0]//step),int(p[2]//step)])
            buried += gap <= 0
            risk += gap <= .035
            bridge_risk += bool(edge["bridge"]) and gap <= .035
            if gap < minimum:
                minimum = gap
                worst = dict(way=edge["way"], x=p[0]+i*SIZE, z=p[2]+j*SIZE)
    return dict(checked=checked, belowTerrain=buried, belowMaxOverlay=risk,
                bridgeBelowMaxOverlay=bridge_risk, minimumGapM=round(minimum,6), worst=worst)


def survey(graph):
    roads, cuts = road_index(graph)
    site = Clearance(roads,[])
    if len(site.segments) != len(graph["edges"]):
        raise ValueError("Not all drivable edges were compiled")
    by_tile = probes(site.segments)
    grid = graph["terrain"]
    before = legacy_cuts(site.segments)
    return dict(method="In-memory road and terrain triangles at every graph edge midpoint",
                maxOverlayM=.035, edges=len(site.segments), roadTiles=len(by_tile),
                legacy={f"lod{lod}":sample(grid,before,None,by_tile,lod) for lod in (0,1)},
                graded={f"lod{lod}":sample(grid,cuts,site,by_tile,lod) for lod in (0,1)})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("graph",type=Path)
    parser.add_argument("--json",type=Path)
    args = parser.parse_args()
    data = args.graph.read_bytes()
    report = dict(command=["python", *sys.argv], graphSha256=hashlib.sha256(data).hexdigest(),
                  **survey(json.loads(data)))
    output = json.dumps(report,indent=2)+"\n"
    if args.json:
        args.json.write_text(output,encoding="utf8")
    print(output,end="")
    if any(entry["belowMaxOverlay"] for entry in report["graded"].values()):
        raise SystemExit("Terrain intersects a road or its 35 mm overlay allowance")
