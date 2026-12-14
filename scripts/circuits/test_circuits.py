"""Offline contract and rejection tests. Run with python scripts/circuits/test_circuits.py."""
import json
from math import hypot
import struct
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from generate_street_circuit import compile_route, export, validate, entry, require_survey
from course import ease_junctions
from fetch_osm_cuttack import ARCHIVE_DIGEST
from road_graph import fixture
from routing import Streets
from track_mesh import drivable_rows, intersects_course


REQUEST = {"id": "cuttack_ring", "prompt": "4.5 km high-speed Barabati Stadium Mahanadi Ring Road"}


class CircuitTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.graph = fixture()
        cls.course = compile_route(cls.graph, REQUEST)

    def test_route(self):
        data = self.course
        m = data["metadata"]
        self.assertTrue(m["synthetic"])
        self.assertEqual(m["type"], "street")
        self.assertEqual(m["baseAltitudeM"], 36)
        self.assertAlmostEqual(m["lengthMeters"], 4500, delta=20)
        self.assertAlmostEqual(m["sampleSpacingM"], 5, delta=.01)
        self.assertEqual(len(data["turns"]), 4)
        self.assertEqual(len(data["drsZones"]), 3)
        self.assertEqual(len(data["sectors"]), 3)
        self.assertEqual(len(data["spawnGrid"]), 20)
        self.assertEqual(len(data["pitLane"]["boxes"]), 20)
        self.assertTrue(0 < data["pitLane"]["leaveM"] < data["pitLane"]["rejoinM"])
        for zone in data["drsZones"]:
            self.assertTrue(all(0 <= zone[k] <= 1 for k in ("start","end","detection")))
        for s in data["samples"]:
            self.assertEqual(len(s["yProf"]), 9)
            self.assertAlmostEqual(s["wL"], s["w"]/2 + 1.6)
            self.assertGreaterEqual(s["wR"], s["wL"])

    def test_sprint(self):
        latlon = lambda k: [self.graph["nodes"][k][key] for key in ("lat","lon")]
        data = compile_route(self.graph, dict(id="test", sprint=True, waypoints=[latlon("1"),latlon("20")]))
        sprint = data["metadata"]["pointToPoint"]
        self.assertLess(sprint["finishS"], sprint["endS"])
        self.assertLess(sprint["endS"], sprint["startS"])
        rows = drivable_rows(data)
        self.assertEqual(rows[0]["s"], sprint["startS"])
        self.assertEqual(rows[-1]["s"], sprint["endS"])
        self.assertEqual(data["drsZones"], [])
        self.assertTrue(data["pitLane"]["none"])

    def test_rejections(self):
        for req in (dict(REQUEST, minWidthM=13), dict(REQUEST, waypoints=["1","1"]),
                    dict(REQUEST, sprint=True), dict(REQUEST, waypoints=["1","205","2"]),
                    dict(REQUEST, waypoints=[[0,0]]), dict(REQUEST, prompt="2 km")):
            with self.assertRaises(ValueError):
                compile_route(self.graph, req)
        for name in ("../../escape", "..", "prn", "unsafe-id", "a;echo"):
            with self.assertRaises(ValueError):
                validate(dict(REQUEST, id=name))

    def test_one_way(self):
        roads = fixture()
        roads["edges"][0]["oneway"] = True
        graph = Streets(roads, 8.5)
        self.assertIn("2", graph.edges["1"])
        self.assertNotIn("1", graph.edges["2"])

    def test_surveyed_requests_cannot_use_previews(self):
        directory = Path(__file__).parent
        for track in ("barabati_gp", "cuttack_city"):
            req = json.loads((directory / (track+".json")).read_text())
            validate(req)
            self.assertTrue(req["requireReal"])
            with self.assertRaisesRegex(ValueError, "OSM"):
                compile_route(self.graph, req)
            with self.assertRaisesRegex(ValueError, "scenery"):
                validate(dict(req, estimatedScenery=True))
        candidate = dict(synthetic=False, estimatedElevation=False, estimatedNodeIds=False,
                         terrain={"cols": 2}, features=[{"kind":"building"}],
                         sha256={"osm": ARCHIVE_DIGEST, "dem": "0"*64})
        with self.assertRaises(ValueError):
            require_survey(candidate)
        self.assertTrue(entry(self.course)["synthetic"])

    def test_gps_loop_landmark_and_length(self):
        roads = Streets(self.graph, 8.5)
        controls = [[self.graph["nodes"][k][axis] for axis in ("lat","lon")] for k in ("1","60","120")]
        path = next(roads.loops(controls))
        self.assertEqual(path[0], path[-1])
        self.assertEqual(len(set(path)), len(path)-1)
        self.assertTrue(roads.encloses(path,[20.458,85.883]))
        self.assertFalse(roads.encloses(path,[20.48,85.883]))
        with self.assertRaisesRegex(ValueError, "length"):
            compile_route(self.graph, dict(REQUEST, lengthRangeM=[2000,3000]))
        with self.assertRaisesRegex(ValueError, "landmark"):
            compile_route(self.graph, dict(REQUEST, enclose=[20.48,85.883]))

    def test_eased_ramps_have_no_vertical_steps(self):
        points = [[i*5, 0 if i < 32 else 7, 0] for i in range(65)]
        samples, _, _, _ = ease_junctions(points, [8]*65, [1]*65, False, 5)
        self.assertGreater(samples[-1][1]-samples[0][1], 6.9)
        for a,b in zip(samples,samples[1:]):
            self.assertLessEqual(abs(a[1]-b[1]), .065*hypot(a[0]-b[0], a[2]-b[2]) + 1e-6)

    def test_clearance_includes_full_building_walls(self):
        cells = {(0,0):[(0,0,6)]}
        def blocked(points):
            return intersects_course({"points":[(x,0,z) for x,z in points]},cells,20,6)
        self.assertTrue(blocked([(-40,3),(40,3),(40,30),(-40,30)]))
        self.assertTrue(blocked([(-40,-40),(40,-40),(40,40),(-40,40)]))
        self.assertFalse(blocked([(-40,7),(40,7),(40,30),(-40,30)]))

    def test_write(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / "src/lib/hosted-content.ts"
            src.parent.mkdir(parents=True)
            src.write_text('export const REPO_TRACK_IDS: ReadonlySet<string> = new Set(["existing"]);')
            for _ in range(2):
                export(self.graph, REQUEST, root, draft=True)
            self.assertIn('["existing", "cuttack_ring"]', src.read_text())
            entries = json.loads((root / "public/tracks/index.json").read_text())
            self.assertEqual(len(entries), 1)
            self.assertEqual(entries[0]["type"], "street")
            self.assertTrue(entries[0]["synthetic"])
            model = (root / "public/tracks/cuttack_ring/cuttack_ring.glb").read_bytes()
            magic, version, total, size = struct.unpack_from("<4sIII", model)
            self.assertEqual((magic,version,total), (b"glTF",2,len(model)))
            doc = json.loads(model[20:20+size])
            nodes = {n["name"]: n for n in doc["nodes"]}
            for name in self.course["metadata"]["mesh"]["colliders"]:
                self.assertTrue(nodes[name]["extras"]["hidden"])
            for kind in ("Road","Kerb","Runoff"):
                self.assertEqual(nodes["Track_Surface_"+kind]["extras"]["surface"], kind.lower())
            for name in ("Track_Centreline","Track_PitLane"):
                self.assertEqual(doc["meshes"][nodes[name]["mesh"]]["primitives"][0]["mode"], 1)
            self.assertEqual(nodes["Track_Start"]["translation"], self.course["samples"][0]["p"])


if __name__ == "__main__":
    unittest.main()
