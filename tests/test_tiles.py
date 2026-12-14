"""Offline coverage for world GLB geometry and compression."""
import hashlib
import json
import math
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from scripts.world.build_city_tiles import (Batch, Corner, ROAD, WALL, add_scenery, build, cross,
                                            prepare_features, road_index, terrain, triangles)
from scripts.world.glb import GLB
from scripts.world.road_graph import fixture, terrain_grid
from scripts.world.placement import Clearance, contains_disk, disk_relation, smart_blocks


def glb(path):
    raw = path.read_bytes()
    magic, version, total, size, kind = struct.unpack_from("<4sIII4s", raw)
    if (magic, version, total, kind) != (b"glTF", 2, len(raw), b"JSON"):
        raise ValueError("Corrupt GLB header")
    return json.loads(raw[20:20+size]), raw[28+size:]


def coords(asset, name):
    doc, data = asset
    node = next(n for n in doc["nodes"] if n["name"] == name)
    prim = doc["meshes"][node["mesh"]]["primitives"][0]
    acc = doc["accessors"][prim["attributes"]["POSITION"]]
    start = doc["bufferViews"][acc["bufferView"]]["byteOffset"]
    return list(struct.iter_unpack("<fff", data[start:start+acc["count"]*12]))


def crossing():
    graph = fixture()
    graph["nodes"] = {"a": dict(x=-40, y=2, z=80), "b": dict(x=40, y=4, z=80)}
    graph["edges"] = [dict(graph["edges"][0], a="a", b="b", bridge=True,
                           surface="gravel", grip=.76)]
    graph["features"] = [dict(kind="building", id="test", tags={}, name="", height=12,
                             points=[(-6,0,50),(6,0,50),(6,0,60),(-6,0,60)]),
                         dict(kind="tree",id="test2",height=6,points=[(10,0,60)])]
    graph["terrain"] = terrain_grid((-60,0,60,100), lambda x,z: x*.01+math.sin(z*.01))
    return graph


class TileTests(unittest.TestCase):
    def test_prop_vertices_and_canopies_clear_every_decoded_road_at_a_split(self):
        # A lamp at station 84 on the horizontal way would sit inside the
        # crossing road. It has no shared node to trigger the old endpoint test.
        graph = crossing()
        pts = dict(a=(-80,24), b=(85,24), c=(4,0), d=(4,68), e=(4,100), f=(70,98))
        graph["nodes"] = {k: dict(x=x,y=0,z=z) for k,(x,z) in pts.items()}
        graph["edges"] = [dict(graph["edges"][0], a=a,b=b,way=str(i),surface="road",
                               width=8,grip=1,bridge=False,layer=0,lanes=2)
                          for i,(a,b) in enumerate(("ab","cd","de","df"))]
        park = dict(kind="park",greenType="wood",id="forest",
                    points=[(-75,0,6),(-75,0,99),(75,0,99),(75,0,6)],
                    holes=[[(-46,0,50),(-46,0,78),(-22,0,78),(-22,0,50)]])
        graph["features"] = [
            park, dict(kind="tree",id="bad",height=8,points=[(4,0,68)]),
            dict(kind="tree",id="pinned",height=8,points=[(-52.875,0,44.5)]),
            dict(kind="tree_row",id="row",height=6,points=[(-64,0,39),(64,0,39)])]
        graph["terrain"] = terrain_grid((-90,0,90,110),lambda x,z:0)
        with tempfile.TemporaryDirectory() as out:
            manifest=build(graph,out,compress=False)
            report=manifest["propPlacement"]
            self.assertGreaterEqual(report["streetlights"],2)
            self.assertGreater(report["rejectedLamps"],0)
            self.assertGreater(report["polygonTrees"],5)
            self.assertGreater(report["treeRows"],2)
            self.assertEqual(report["rejectedTreeNodes"],1)
            props,triangles,trees=[],[],[]
            for t in manifest["tiles"].values():
                x,z=t["x"]*500,t["z"]*500
                decoded=glb(Path(out)/t["lod0"])
                for obj in decoded[0]["nodes"]:
                    if obj["name"].startswith("Prop_"):
                        props.extend((x+u,z+v,0.) for u,_,v in coords(decoded,obj["name"]))
                for u,_,v,_,r,kind,_,source,*rest in decoded[0]["scenes"][0].get("extras",{}).get("vegetation",[]):
                    trees.append((x+u,z+v,r))
                    if source=="forest":
                        self.assertTrue(contains_disk(park,x+u,z+v,r))
                    if source=="row":
                        self.assertEqual(z+v,39)
                    self.assertNotEqual(source,"bad")
                doc,data = asset=glb(Path(out)/t["collider"])
                road=next(n for n in doc["nodes"] if n["name"]==ROAD)
                if road["extras"].get("surface")=="grass":
                    continue
                prim=doc["meshes"][road["mesh"]]["primitives"][0]
                acc=doc["accessors"][prim["indices"]]
                begin=doc["bufferViews"][acc["bufferView"]]["byteOffset"]
                code={5123:"H",5125:"I"}[acc["componentType"]]
                ids=struct.unpack_from("<"+str(acc["count"])+code,data,begin)
                vertices=[(x+u,h,z+v) for u,h,v in coords(asset,ROAD)]
                triangles.extend([vertices[i] for i in ids[k:k+3]] for k in range(0,len(ids),3))
            self.assertTrue(triangles and props)
            self.assertIn((-52.875,44.5,2.84),trees)
            for x,z,r in props+trees:
                self.assertGreater(math.hypot(x-4,z-68),5.5+r)
                for tri in triangles:
                    self.assertEqual(disk_relation(tri,x,z,r),-1,(x,z,r,tri))

    def test_smart_infill_needs_empty_urban_parcels_and_respects_exclusions(self):
        graph=crossing()
        graph["features"]=[]
        graph["edges"][0].update(highway="residential",layer=0,bridge=False,surface="road")
        parcel=dict(points=[(-70,0,0),(-70,0,150),(70,0,150),(70,0,0)],kind="parcel",id="parcel")
        graph["urbanParcels"]=[parcel]
        def sample(features=()):
            return list(smart_blocks(graph, Clearance(road_index(graph)[0],features)))
        self.assertTrue(sample())
        for kind in ("building","park","water"):
            self.assertFalse(sample([dict(parcel,kind=kind)]))
        graph["exclusionZones"]=[parcel]
        self.assertFalse(sample())
        graph["exclusionZones"]=[]
        # A broad landuse may contain a building far beyond the 120 m
        # neighbourhood. Only a separately mapped empty lot may opt in.
        district = dict(parcel, id="district", points=[(-400,0,-250),(-400,0,250),
                                                       (400,0,250),(400,0,-250)])
        distant = dict(kind="building", points=[(320,0,20),(320,0,40),(350,0,40),(350,0,20)])
        graph["features"]=[distant]
        graph["urbanParcels"]=[district]
        self.assertFalse(sample([distant]))
        graph["urbanParcels"].append(parcel)
        self.assertTrue(sample([distant]))
        # A facade cuts both boundaries with no corners inside this lot.
        crossing_wall = dict(distant,points=[(-500,0,12),(500,0,12),(500,0,14),(-500,0,14)])
        self.assertFalse(sample([crossing_wall]))
        graph["urbanParcels"]=[]
        self.assertFalse(sample())

    def test_crossed_building_is_not_a_wall_or_a_partial_roof(self):
        bad = dict(crossing()["features"][0],
                   points=[[1,0,1], [11,0,8], [11,0,1], [1,0,6], [1,0,1]])
        audit = dict(invalidPolygons=0, rejectedIds=[])
        self.assertEqual(list(triangles(bad["points"])), [])
        self.assertEqual(prepare_features([bad], audit), [])
        self.assertEqual(audit, dict(invalidPolygons=1, rejectedIds=["test"]))
        # A repeated closing vertex is safe. Zero-length edges are removed.
        valid = dict(bad,points=[[0,0,0], [5,0,0], [5,0,0], [5,0,6], [0,0,6], [0,0,0]])
        self.assertEqual(len(prepare_features([valid], audit)[0]["_triangles"]), 2)

    @unittest.skipUnless(shutil.which("node") and Path("node_modules/three").is_dir(),
                         "Install Three and Node to triangulate multipolygon holes")
    def test_open_courtyard_and_river_island(self):
        outer = [[-12,0,5],[-12,0,35],[12,0,35],[12,0,5]]
        hole = [[-4,0,10],[4,0,10],[4,0,30],[-4,0,30]]
        audit = dict(invalidPolygons=0, rejectedIds=[])
        for kind in ("building", "water", "park"):
            feature = dict(crossing()["features"][0], kind=kind, points=outer, holes=[hole])
            prepared = prepare_features([feature], audit)
            self.assertEqual(audit["invalidPolygons"], 0)
            self.assertAlmostEqual(-sum(cross(*t) for t in prepared[0]["_triangles"])/2, 24*30-8*20)
            if kind == "building":
                walls = Batch(physics=True)
                add_scenery(walls, prepared, 0)
                self.assertEqual(len(walls.groups[WALL][1]), 8*6)

    def test_short_link_miters_do_not_fold_road_or_lose_corner(self):
        graph = crossing()
        graph["nodes"]["b"]["x"] = 1
        graph["nodes"]["c"] = dict(x=1,y=4.02,z=81)
        graph["edges"].append(dict(graph["edges"][0],a="b",b="c"))
        roads,_ = road_index(graph)
        self.assertTrue(any(isinstance(r,Corner) for r in roads[0,0]))
        batch = Batch(physics=True)
        for piece in roads[0,0]:
            piece.emit(batch,0)
        v,i,*_ = batch.groups[ROAD]
        for n in range(0,len(i),3):
            self.assertLess(cross(*(v[k] for k in i[n:n+3])), -1e-8)
        self.assertTrue(any(x>1 and z<80 for x,_,z in v))

    def test_seam_slivers_collapse_after_float32_conversion(self):
        batch = Batch(bounds=(0,0,500,500), physics=True)
        batch.face(ROAD, [(500,2,10),(499.999999,2,10),(500,2,20)])
        self.assertNotIn(ROAD, batch.groups)
        batch.face(ROAD, [(0,1,5),(-10,1,12),(0,1,16)])
        self.assertNotIn(ROAD, batch.groups)

    def test_river_and_park_surface_follow_dem_interior_not_bank_height(self):
        grid = terrain_grid((0,0,500,500), lambda x,z: abs(x-240)*.04, step=20)
        bank = [[0,10,0],[0,10,500],[500,10,500],[500,10,0]]
        features = [dict(kind=k, id=k, points=bank) for k in ("water","park")]
        ready = prepare_features(features,dict(invalidPolygons=0, rejectedIds=[]))
        for lod in (0,1):
            batch = Batch(bounds=(0,0,500,500))
            terrain(batch,grid,{},lod)
            add_scenery(batch,ready,lod)
            for group in ("Water","Park"):
                verts,ids,*_ = batch.groups[group]
                middle = [y for x,y,z in verts if x == 240 and z == 240]
                self.assertTrue(middle)
                self.assertAlmostEqual(max(middle), -.14 + .035)
                area = sum(abs(cross(*(verts[i] for i in ids[j:j+3])))/2 for j in range(0,len(ids),3))
                self.assertAlmostEqual(area, 500*500, delta=.1)

    def test_boundary_colliders_and_lod_stitch(self):
        with tempfile.TemporaryDirectory() as out:
            root = Path(out)
            m = build(crossing(), root, compress=False)
            self.assertTrue(m["synthetic"])
            self.assertEqual(set(m["tiles"]), {"tile_-1_0","tile_0_0"})
            seams = []
            for tile, x in (("tile_-1_0",500),("tile_0_0",0)):
                files = m["tiles"][tile]
                collider = glb(root/files["collider"])
                attrs = {n["name"]: n.get("extras") for n in collider[0]["nodes"]}
                self.assertEqual(attrs["Track_Collider_Road"]["collider"],"road")
                self.assertEqual(attrs["Track_Collider_Wall"]["collider"],"wall")
                self.assertEqual(attrs["Track_Surface_Gravel_76"],{"surface":"gravel","grip":.76})
                for n in attrs:
                    self.assertTrue(all(0 <= a <= 500 and 0 <= b <= 500
                                        for a,_,b in coords(collider,n)))
                seam = [(y,z) for u,y,z in coords(collider,"Track_Surface_Gravel_76") if u == x]
                self.assertEqual(sorted(seam),[(3,74),(3,86)])
                near, far = glb(root/files["lod0"]), glb(root/files["lod1"])
                self.assertLess(len(coords(far,"Terrain")),len(coords(near,"Terrain")))
                self.assertIn("textures",near[0])
                self.assertNotIn("textures",far[0])
                self.assertTrue(any("nightEmissive" in mat.get("extras",{}) for mat in near[0]["materials"]))
                for asset in (collider, near, far):
                    seams.append({(y,z) for u,y,z in coords(asset,"Terrain") if u == x})
            self.assertEqual(len(seams[0]),26)
            self.assertTrue(all(s == seams[0] for s in seams))

    def test_concave_footprint(self):
        points = [[x,0,z] for x,z in ((0,0),(3,0),(3,1),(1,1),(1,3),(0,3))]
        for order in (points, points[::-1]):
            self.assertEqual(sum(-cross(*t)/2 for t in triangles(order)),5)

    def test_embedded_rig_and_invalid_geometry(self):
        g = GLB()
        root = g.node("CAR", translation=[2,3,4])
        idx = g.mesh("BODY",[(0,0,0),(1,0,0),(0,0,1)],[(0,2,1)],parent=root)
        self.assertEqual(g.doc["nodes"][root]["children"],[idx])
        with self.assertRaises(ValueError):
            g.mesh("bad",[(0,0,0)],[0,1,2])
        with self.assertRaises(ValueError):
            g.mesh("bad",[(0,0,math.inf)],[0],mode=0)

    @unittest.skipUnless(shutil.which("node") and Path("node_modules/meshoptimizer").is_dir(),
                         "Install meshoptimizer and Node before testing EXT_meshopt_compression")
    def test_checked_compression_and_repeatable_preview(self):
        graph = crossing()
        graph["features"] = []
        graph["estimatedElevation"] = True
        with tempfile.TemporaryDirectory() as out:
            m = build(graph, out, estimated_scenery=True)
            self.assertTrue(m["estimatedElevation"] and m["estimatedScenery"])
            files = sorted(Path(out).glob("*/*.glb"))
            first = [p.read_bytes() for p in files]
            for f in files:
                doc, _ = glb(f)
                self.assertIn("EXT_meshopt_compression", doc["extensionsRequired"])
            build(graph, out, estimated_scenery=True)
            self.assertEqual(first, [p.read_bytes() for p in files])

    @unittest.skipUnless(shutil.which("node") and Path("node_modules/meshoptimizer").is_dir(),
                         "Install meshoptimizer and Node for the geometry readback")
    def test_meshopt_audit_rejects_preview_as_real_and_checks_wheels(self):
        graph = crossing()
        graph["nodes"]["a"]["y"] = graph["nodes"]["b"]["y"] = 3
        graph["landmarks"] = {"bridge": dict(x=-8, y=3, z=80, heading=math.pi/2)}
        with tempfile.TemporaryDirectory() as out:
            root = Path(out)
            raw = json.dumps(graph).encode()
            (root/"road_graph.json").write_bytes(raw)
            # Exercise the adaptive far-building cutoff without changing near physics.
            with patch.dict("scripts.world.build_city_tiles.GLB_BUDGET", {"lod1": 1}):
                manifest = build(graph, root, graph_sha256=hashlib.sha256(raw).hexdigest())
            self.assertEqual(manifest["geometry"]["simplifiedTiles"], 2)
            self.assertEqual(manifest["landmarks"],graph["landmarks"])
            self.assertEqual(manifest["tiles"]["tile_0_0"]["lod1Detail"],4)
            manifest["spawn"] = graph["landmarks"]["bridge"]

            def audit(*flags):
                (root/"world_manifest.json").write_text(json.dumps(manifest),encoding="utf8")
                return subprocess.run(["node","scripts/world/audit_tiles.mjs",out,*flags],
                                      text=True,capture_output=True)

            result = audit()
            self.assertEqual(result.returncode,0,result.stderr)
            report = json.loads(result.stdout)
            self.assertEqual(report["seamPairs"],1)
            self.assertEqual(report["checkedProbes"],
                             dict(starts=10,roadMidpoints=0,bridgeMidpoints=1,seamSides=2))
            self.assertIn("Real map required",audit("--real").stderr)
            manifest["spawn"] = dict(manifest["spawn"],z=30)
            self.assertIn("missing structural road", audit().stderr)
