"""Offline coverage for world GLB geometry and compression."""
import json
import math
from pathlib import Path
import shutil
import struct
import tempfile
import unittest

from scripts.world.build_city_tiles import build, cross, triangles
from scripts.world.glb import GLB
from scripts.world.road_graph import fixture, terrain_grid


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
