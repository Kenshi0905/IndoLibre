"""Read-only Blender 5.3 worker for blender-assets.mjs. No render or scene save."""
import json
import math
import sys
from collections import Counter
from pathlib import Path

import bpy

scratch = Path(sys.argv[sys.argv.index("--")+1])
report = json.loads((scratch/"job.json").read_bytes())
report.update(blender=bpy.app.version_string, background=bpy.app.background,
              method="Offline factory startup. Meshopt decoded losslessly. No rendering or scene edits saved.",
              axes="Blender world XYZ in metres, Z up. glTF positive Z maps to Blender negative Y.",
              limits=["Open boundary edges are expected for separate panels, UV seams and tiled surfaces.",
                      "The Blender importer sees GLB materials, not runtime PBR, projected UVs or shader animation.",
                      "The two generated body meshes are CC0 approximations."], failures=[])
assert bpy.app.background and Path(bpy.app.tempdir).drive.lower() == "d:"


def include(condition, label):
    if not condition:
        report["failures"].append(item["id"]+" "+label)


def bounds(objects):
    points = [obj.matrix_world @ v.co for obj in objects for v in obj.data.vertices]
    lo, hi = ([op(p[i] for p in points) for i in range(3)] for op in (min,max))
    return dict(min=[round(v,6) for v in lo], max=[round(v,6) for v in hi],
                dimensions=[round(b-a,6) for a,b in zip(lo,hi)])


def car_checks(objects):
    hubs = {k:bpy.data.objects["WHEEL_"+k].matrix_world.translation.copy() for k in ("LF","RF","LR","RR")}
    tyres = {k:bounds([objects["WHEEL_"+k+"_TYRE"]]) for k in hubs}
    wheelbase = abs(hubs["LF"].y-hubs["LR"].y)
    front, rear = (abs(hubs["L"+k].x-hubs["R"+k].x) for k in "FR")
    expected = (2.46,1.428,1.432) if item["id"]=="liana" else (2.7,1.7,1.69)
    include(all(abs(v-w)<.0001 for v,w in zip((wheelbase,front,rear),expected)), "wheel rig scale")
    include(all(abs(box["min"][2])<.0001 for box in tyres.values()), "tyre contact")
    include(all(abs(hubs[k].z-tyres[k]["dimensions"][2]/2)<.0001 for k in hubs), "tyre hub height")
    return dict(wheelbaseM=round(wheelbase,6),frontTrackM=round(front,6),rearTrackM=round(rear,6),
                tyreBottomM={k:box["min"][2] for k,box in tyres.items()},
                hubHeightM={k:round(h.z,6) for k,h in hubs.items()})


for item in report["assets"]:
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    bpy.data.orphans_purge(do_recursive=True)
    result = bpy.ops.import_scene.gltf(filepath=str(scratch/(item["id"]+".glb")),merge_vertices=False)
    assert "FINISHED" in result
    bpy.context.view_layer.update()
    meshes = {o.name:o for o in bpy.context.scene.objects if o.type=="MESH"}
    item["worldBoundsM"] = bounds(meshes.values())
    topology = Counter(vertices=0,triangles=0,openEdges=0,edgesOverTwoFaces=0,
                       zeroAreaFaces=0,invalidVertices=0,missingMaterials=0)
    uv, repairs, materials, textured = {}, [], set(), set()
    for name,obj in meshes.items():
        m = obj.data
        topology["vertices"] += len(m.vertices)
        topology["invalidVertices"] += sum(not all(map(math.isfinite,v.co)) for v in m.vertices)
        m.calc_loop_triangles()
        topology["triangles"] += len(m.loop_triangles)
        topology["zeroAreaFaces"] += sum(t.area == 0 for t in m.loop_triangles)
        uses = Counter(loop.edge_index for loop in m.loops)
        topology["openEdges"] += sum(v==1 for v in uses.values())
        topology["edgesOverTwoFaces"] += sum(v>2 for v in uses.values())
        copy = m.copy()
        if copy.validate(verbose=False, clean_customdata=False):
            repairs.append(name)
        bpy.data.meshes.remove(copy)
        topology["missingMaterials"] += sum(p.material_index>=len(m.materials)
            or m.materials[p.material_index] is None for p in m.polygons)
        for mat in m.materials:
            if not mat:
                continue
            materials.add(mat.name)
            if mat.node_tree and any(n.type=="TEX_IMAGE" and n.image for n in mat.node_tree.nodes):
                textured.add(name)
        if m.uv_layers.active:
            coords = [v.vector[:] for v in m.uv_layers.active.uv]
            invalid = sum(not all(map(math.isfinite,p)) for p in coords)
            flat = 0
            for tri in m.loop_triangles:
                (x,y),(u,v),(a,b) = (coords[i] for i in tri.loops)
                flat += abs((u-x)*(b-y)-(v-y)*(a-x))<1e-12
            uv[name] = dict(loops=len(coords),nonfinite=invalid,collapsedTriangles=flat)
            include(not invalid and not flat and len(coords)==len(m.loops),name+" UV integrity")
    item.update(blenderMeshes=len(meshes),topology=dict(topology),validationRepairs=repairs,
                materialSlots=sorted(materials),texturedObjects=sorted(textured),uvLayers=uv)
    include(len(meshes)==item["meshes"],"mesh count")
    include(topology["triangles"]==item["triangles"],"triangle count")
    include(not repairs and not topology["invalidVertices"],"mesh validity")
    include(not topology["missingMaterials"] and len(materials)==item["materials"],"materials")
    include(textured.issubset(uv),"textured faces without UV")
    if item["id"] in ("liana","lc-gt3"):
        item["rig"] = car_checks(meshes)
        include({"Carpaint","Brake_Disc","Window_Glass","Tyre_Rubber"} <= materials,"car surfaces")
    else:
        include(item["worldBoundsM"]["dimensions"][:2]==[500,500],"tile dimensions")
        if item["id"].endswith("-near"):
            include("Track_Surface_Road_100" in uv and any(k.startswith("Facade_") for k in uv),"road and facade UV")
        if item["id"]=="stadium-near":
            names = ["Landmark_Fort_Gate","Landmark_Stadium_Mast","Landmark_Stadium_Flood","Landmark_Stadium_Seats"]
            item["landmarkBoundsM"] = {k:bounds([meshes[k]]) for k in names}
        elif item["id"]=="buxi-near":
            include("Building_Shutter" in meshes and "Building_Balcony" in meshes,"street-level detail")
        elif item["id"]=="stadium-contact":
            include({"Track_Collider_Road","Track_Collider_Wall"} <= meshes.keys(),"collision layers")
    print(item["id"],item["worldBoundsM"]["dimensions"],item["topology"],flush=True)

report["passed"] = not report["failures"]
(scratch/"results.json").write_text(json.dumps(report,allow_nan=False),encoding="utf8")
