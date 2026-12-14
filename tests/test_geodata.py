"""Reproducible, offline checks for the source-data compiler."""
import json
import math
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts.world.fetch_dem import Elevation, SIDE
from scripts.world.fetch_osm_cuttack import fetch_archived_roads, query
from scripts.world.projection import ORIGIN, BOUNDS, project, unproject
from scripts.world.road_graph import compile_graph, fixture, road_tags


class GeodataTests(unittest.TestCase):
    def test_projection_and_regional_continuity(self):
        self.assertEqual(project(**ORIGIN), (0, 0, 0))
        self.assertGreater(project(20.4625, 85.884)[0], 100)
        self.assertLess(project(20.4635, 85.883)[2], -110)
        llh = (20.230, 85.750, 40)
        xyz = project(*llh)
        # Regression point for the shared south-west extent. Includes curvature.
        for actual, expected in zip(xyz, (-13897.81047, -63.33720, 25734.21184)):
            self.assertAlmostEqual(actual, expected, 4)
        for actual, expected in zip(unproject(*xyz), llh):
            self.assertAlmostEqual(actual, expected, 7)

    def test_material_access_and_width(self):
        attrs = road_tags({"highway": "secondary", "width": "30 ft", "surface": "dirt"})
        self.assertEqual(attrs["width"], 9.14)
        self.assertEqual(attrs["surface"], "gravel")
        self.assertLess(attrs["grip"], 1)
        self.assertEqual(road_tags({"highway": "trunk", "lanes": "3"})["width"], 9.75)
        self.assertIsNone(road_tags({"highway": "footway"}))
        self.assertIsNone(road_tags({"highway": "service", "access": "private"}))
        self.assertTrue(road_tags({"highway": "trunk", "junction": "roundabout"})["oneway"])

    def test_source_bounds(self):
        for region, bounds in BOUNDS.items():
            request = query(bounds, "2026-01-01T00:00:00Z")
            self.assertIn("bbox:" + ",".join(map(str, bounds)), request, region)
            self.assertIn("2026-01-01T00:00:00Z", request, region)
            self.assertIn("out geom", request, region)

    def test_hgt_order_void_and_bad_bounds(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "N20E085.hgt"
            path.write_bytes(b"bad")
            with self.assertRaises(ValueError):
                Elevation(path)
            with path.open("wb") as hgt:
                hgt.write(b"\x00\x24" * (SIDE * SIDE))
                hgt.seek(0)
                hgt.write(b"\x80\x00")  # void pixel near the north-west corner
                hgt.seek(-2, 2)
                hgt.write(b"\x00\x48")
            grid = Elevation(path)
            self.assertAlmostEqual(grid.sample(21, 85), 36)
            self.assertGreater(grid.sample(20, 86), 55)
            with self.assertRaises(ValueError):
                grid.sample(10, 84)

    def test_osm_to_graph(self):
        bounds = (20.460, 85.880, 20.465, 85.886)
        elements = [
            {"type": "node", "id": i, "lat": lat, "lon": lon}
            for i, (lat, lon) in enumerate([
                (20.4625, 85.878), (20.4625, 85.882), (20.4625, 85.884),
                (20.4625, 85.886), (20.460, 85.883), (20.465, 85.883),
            ], 1)
        ]
        for wid, refs, attrs in [
                (11, [1, 2], {}),
                (12, [2, 3], {"bridge": "yes", "layer": "1"}),
                (13, [3, 4], {}),
                (14, [5, 6], {"oneway": "-1", "surface": "concrete"})]:
            elements.append({"type": "way", "id": wid, "nodes": refs,
                             "tags": {"highway": "primary", **attrs}})
        elements.append({"type": "way", "id": 15, "nodes": [2, 3, 6, 2],
                         "tags": {"building": "yes", "building:levels": "5",
                                  "name": "Test Campus", "roof:shape": "hipped"}})
        elements.append({"type": "relation", "id": 16,
                         "members": [{"type": "way", "role": "outer", "geometry": [
                             {"lat": elements[i]["lat"], "lon": elements[i]["lon"]} for i in part
                         ]} for part in [[1, 2, 4], [1, 4]]],
                         "tags": {"type": "multipolygon", "natural": "water"}})
        with tempfile.TemporaryDirectory() as tmp:
            osm, dem = Path(tmp) / "test.json", Path(tmp) / "N20E085.hgt"
            dem.write_bytes(b"\x00\x24" * (SIDE * SIDE))
            osm.write_text(json.dumps({"elements": elements}), encoding="utf8")
            result = compile_graph(osm, dem, bounds)
        self.assertFalse(result["synthetic"])
        self.assertEqual(len(result["sha256"]["osm"]), 64)
        nodes = result["nodes"]
        self.assertNotIn("1", nodes)
        self.assertGreater(nodes["2"]["y"], 5)
        self.assertAlmostEqual(nodes["4"]["y"], 0, places=1)
        road = [edge for edge in result["edges"] if edge["way"] == "14"]
        self.assertEqual(road[0]["a"], "6")
        self.assertEqual(road[-1]["b"], "5")
        self.assertTrue(all(edge["oneway"] for edge in road))
        self.assertLess(max(nodes[e["a"]]["y"] for e in road), 0.05)
        for edge in result["edges"]:
            a, b = nodes[edge["a"]], nodes[edge["b"]]
            length = math.hypot(a["x"] - b["x"], a["z"] - b["z"])
            self.assertLess(length, 12.01)
            self.assertLessEqual(abs(a["y"] - b["y"]), 0.065 * length + 0.001)
        building, river = result["features"]
        self.assertEqual(building["height"], 16)
        self.assertEqual(building["tags"]["roof:shape"], "hipped")
        self.assertEqual(river["kind"], "water")
        self.assertEqual(len(river["points"]), 3)
        grid = result["terrain"]
        self.assertEqual(grid["cols"] * grid["rows"], len(grid["heights"]))

    def test_fixture(self):
        data = fixture()
        self.assertTrue(data["synthetic"])
        length = 0
        for edge in data["edges"]:
            if edge["name"] == "Test access":
                continue
            a, b = (data["nodes"][edge[key]] for key in ("a", "b"))
            length += math.hypot(b["x"] - a["x"], b["z"] - a["z"])
            self.assertGreaterEqual(edge["width"], 8.5)
        self.assertAlmostEqual(length, 4500, delta=5)

    def test_road_preview(self):
        line = {"type": "Feature", "properties": {"osm_id": "123", "type": "trunk",
                "bridge": 0.0, "oneway": 1.0}, "geometry": {"type": "MultiLineString",
                "coordinates": [[[85.868, 20.475], [85.869, 20.476]]]}}
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "roads.geojson"
            path.write_text(json.dumps({"features": [line]}), encoding="utf8")
            graph = compile_graph(path, None, BOUNDS["barabati"])
            self.assertTrue(graph["estimatedElevation"] and graph["estimatedNodeIds"])
            self.assertNotIn("dem", graph["sha256"])
            self.assertNotIn("Mapzen", graph["attribution"])
            self.assertEqual(graph["edges"][0]["way"], "123")
            self.assertTrue(graph["edges"][0]["oneway"])
            self.assertFalse(graph["edges"][0]["bridge"])
            with patch("scripts.world.fetch_osm_cuttack.urlopen") as remote:
                remote.return_value.__enter__.return_value.read.return_value = b"bad download"
                with self.assertRaises(ValueError):
                    fetch_archived_roads(path)
                self.assertEqual(json.loads(path.read_bytes())["features"], [line])


if __name__ == "__main__":
    unittest.main()
