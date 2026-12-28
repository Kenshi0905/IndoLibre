"""Reproducible, offline checks for the source-data compiler."""
import json
import hashlib
import math
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts.world.audit_osm_coverage import audit
from scripts.world.fetch_dem import Elevation, SIDE
from scripts.world.fetch_osm_cuttack import Polygon, crop_pbf, fetch, fetch_archived_roads, query
from scripts.world.landmarks import LANDMARKS, landmark_starts
from scripts.world.projection import ORIGIN, BOUNDS, project, unproject
from scripts.world.road_graph import (compile_graph, fixture, level_junctions, osm_counts,
                                      road_tags, scenery, smooth_roads)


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

    def test_directional_lanes_sidewalks_and_slip_roads(self):
        attrs = road_tags({"highway": "primary_link", "oneway": "-1", "lanes:backward": "2",
                           "sidewalk:left": "yes", "sidewalk:right": "separate",
                           "embankment": "yes", "lane_markings": "no", "surface": "concrete:plates"})
        self.assertTrue(attrs["oneway"] and attrs["embankment"])
        self.assertFalse(attrs["laneMarkings"])
        self.assertEqual(attrs["lanes"], 2)
        self.assertEqual(attrs["lanesForward"], 2)
        self.assertEqual(attrs["lanesBackward"], 0)
        self.assertEqual(attrs["width"], 6.5)
        self.assertEqual(attrs["sidewalk"], "right")
        self.assertEqual(attrs["osmSurface"], "concrete:plates")
        self.assertEqual(road_tags({"highway": "service", "width": "12'6\""})["width"], 3.81)
        self.assertTrue(road_tags({"highway": "service", "access": "no", "motorcar": "yes"}))
        self.assertIsNone(road_tags({"highway": "construction", "motor_vehicle": "yes"}))
        self.assertIsNone(road_tags({"highway": "primary", "motorcar": "no", "access": "yes"}))
        self.assertTrue(road_tags({"highway": "pedestrian", "motor_vehicle": "yes"}))
        self.assertFalse(road_tags({"highway": "motorway", "oneway:motor_vehicle": "no"})["oneway"])
        self.assertEqual(road_tags({"highway":"tertiary", "tunnel":"yes"})["layer"], -1)

    def test_negative_layer_grade_and_deck(self):
        nodes = {i: dict(x=i*10., z=0., y=0.) for i in range(51)}
        edges = [dict(a=i, b=i+1, way="1", bridge=False, layer=-1 if 20 <= i < 30 else 0)
                 for i in range(50)]
        smooth_roads(nodes, edges)
        self.assertAlmostEqual(nodes[25]["y"], -5.5, places=2)
        self.assertAlmostEqual(nodes[0]["y"], 0, places=2)
        self.assertTrue(all(abs(nodes[i+1]["y"] - nodes[i]["y"]) <= .601 for i in range(50)))

    def test_building_metadata_and_height_precedence(self):
        points = [("", x, y) for x, y in [(1, 1), (1, 3), (3, 3), (3, 1), (1, 1)]]

        def building(kind, **tags):
            item, = scenery("1", {"building": kind, **tags}, points, (0, 0, 5, 5), lambda p: p[1:])
            return item
        item = building("yes", height="10.5 m", name="Library", **{"building:levels": "4",
                                                                 "roof:shape": "hipped"})
        self.assertEqual(item["name"], "Library")
        self.assertEqual(item["roofShape"], "hipped")
        self.assertEqual(item["height"], 10.5)
        self.assertEqual(item["heightSource"], "height")
        self.assertEqual(building("house", height="unknown", **{"building:levels": "3"})["height"], 9.6)
        self.assertLess(building("residential")["height"], building("apartments")["height"])
        self.assertLess(building("school")["height"], building("hospital")["height"])
        self.assertLess(building("house")["height"], building("commercial")["height"])
        for religion, group in [("hindu", "temple"), ("muslim", "mosque")]:
            item = building("yes", amenity="place_of_worship", religion=religion)
            self.assertEqual(item["buildingType"], group)
            self.assertEqual(item["heightSource"], "type")
            self.assertEqual(item["height"], building(group)["height"])

    def test_vegetation_layers_clipped_rows_and_urban_parcels(self):
        bounds = (20.460, 85.880, 20.465, 85.886)
        text = query(bounds)
        for selector in ["way[building]", "relation[building]", "natural=tree]", "natural=tree_row]"]:
            self.assertIn(selector, text)
        items = []
        for i, (x, y) in enumerate([(1,1),(3,1),(3,3),(1,3),(7,1),(7,3)], 1):
            items.append(dict(type="node", id=i, lat=20.460+y/1000, lon=85.880+x/1000,
                              tags={"natural":"tree"} if i == 3 else {}))
        items.extend([dict(type="way", id=11, nodes=[1, 2], tags={"highway":"residential"}),
                      dict(type="way", id=12, nodes=[1, 2, 5, 6, 3, 4], tags={"natural":"tree_row"})])
        expected = set()
        for key, values in {"leisure": ["park", "pitch", "garden"],
                            "landuse": ["forest", "orchard", "grass", "meadow"],
                            "natural": ["wood", "scrub"]}.items():
            for value in values:
                self.assertIn(value, text)
                expected.add(value)
                items.append(dict(type="way", id=100+len(items), nodes=[1,2,3,4,1], tags={key:value}))
        for value in ["residential", "cemetery", "railway"]:
            items.append(dict(type="way", id=100+len(items), nodes=[1,2,3,4,1], tags={"landuse":value}))
        with tempfile.TemporaryDirectory() as tmp:
            f = Path(tmp) / "box.json"
            f.write_text(json.dumps({"elements":items}), encoding="utf8")
            g = compile_graph(f, None, bounds)
        self.assertEqual(g["osmCounts"]["roadWays"], 1)
        self.assertEqual(g["osmCounts"]["treeNodes"], 1)
        self.assertEqual(g["osmCounts"]["treeRows"], 1)
        self.assertEqual(g["osmCounts"]["greenPolygons"], 9)
        self.assertEqual(g["osmCounts"]["woodPolygons"], 4)
        self.assertEqual(set(g["osmCounts"]["greenByType"]), expected)
        rows = [f for f in g["features"] if f["kind"]=="tree_row"]
        self.assertEqual([f["id"] for f in rows], ["12:0", "12:1"])
        self.assertEqual([len(f["points"]) for f in rows], [3, 3])
        self.assertEqual(g["features"][0]["points"][0], rows[1]["points"][1])
        self.assertEqual(len(g["urbanParcels"]), 1)
        self.assertEqual(len(g["exclusionZones"]), 2)
        self.assertEqual(osm_counts(g["edges"], g["features"], g["nodes"], g["nonDrivableWays"],
                                   g["urbanParcels"], g["exclusionZones"]), g["osmCounts"])

    def test_all_public_road_classes_restricted_paths_and_crossings(self):
        bounds = (20.460, 85.880, 20.465, 85.886)
        classes = ["residential", "service", "unclassified", "living_street", "track"]
        for main in ["motorway", "trunk", "primary", "secondary", "tertiary"]:
            classes.extend([main, main+"_link"])
        items = []
        for i, highway in enumerate(classes + ["residential", "footway"]):
            tags = {"highway":highway}
            if i == 3:
                tags.update(junction="roundabout")
            if i == len(classes):
                tags.update(access="private")
            items += [
                dict(id=2*i+1,type="node",lat=20.461+i*.0001,lon=85.881),
                dict(id=2*i+2,type="node",lat=20.461+i*.0001,lon=85.885),
                dict(id=i+1,type="way",nodes=[2*i+1,2*i+2],tags=tags)]
        items[0]["tags"] = {"highway":"crossing", "crossing":"zebra"}
        items[1]["tags"] = {"highway":"traffic_signals"}
        items.extend([
            dict(type="way",id=100,nodes=[1,2,4,3,1],tags={"natural":"sand"}),
            dict(type="way",id=101,nodes=[3,4,6,5,3],tags={"landuse":"industrial"}),
            dict(type="way",id=102,nodes=[5,6,8,7,5],tags={"leisure":"swimming_pool"})])
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "urban.json"
            path.write_text(json.dumps(dict(elements=items)))
            graph = compile_graph(path, None, bounds)
        counts = graph["osmCounts"]
        self.assertEqual(counts["roadWaysByType"], dict.fromkeys(classes, 1))
        self.assertEqual(counts["roundaboutWays"], 1)
        self.assertEqual(counts["nonDrivableWays"], 2)
        self.assertEqual(counts["crossingNodes"], 1)
        self.assertEqual(counts["trafficSignals"], 1)
        self.assertEqual(counts["landuseByType"], {"industrial":1})
        self.assertEqual(counts["waterFeatures"], 1)
        self.assertEqual(counts["sandPolygons"], 1)
        self.assertEqual(graph["nodes"]["1"]["crossingTags"]["crossing"], "zebra")
        self.assertEqual(len(graph["roadWayTags"]), len(classes))
        self.assertEqual({f["tags"]["highway"] for f in graph["nonDrivableWays"]},
                         {"residential", "footway"})
        self.assertAlmostEqual(counts["roadKm"], len(classes)*.41736, delta=.002)

    def test_pbf_barriers_and_unlabelled_shops_survive_cropping(self):
        try:
            import osmium as osm
        except ImportError:
            self.skipTest("pyosmium required to read a PBF")
        bounds = (20.460, 85.880, 20.465, 85.886)
        for selector in ["nwr[barrier]", "nwr[shop]", "nwr[office]", "pharmacy"]:
            self.assertIn(selector, query(bounds))
        with tempfile.TemporaryDirectory() as tmp:
            pbf = Path(tmp) / "barrier.osm.pbf"
            with osm.SimpleWriter(pbf) as writer:
                for i, (x, y, tags) in enumerate([
                    (1, 1, {"barrier":"bollard", "highway":"crossing"}),
                    (4, 1, {}), (2, 2, {"shop":"books"}), (3, 2, {"office":"government"}),
                    (1, 3, {"amenity":"pharmacy"}), (7, 3, {}), (7, 4, {}), (1, 4, {})], 1):
                    writer.add_node(osm.osm.mutable.Node(id=i, location=(85.880+x/1000,20.460+y/1000),tags=tags))
                writer.add_way(osm.osm.mutable.Way(id=1, nodes=[1,2], tags={"highway":"service"}))
                writer.add_way(osm.osm.mutable.Way(id=2, nodes=[5,6,7,8], tags={"barrier":"wall"}))
            g = compile_graph(pbf, None, bounds)
        self.assertEqual([r["id"] for r in g["barriers"]], ["n1","2:0","2:1"])
        self.assertEqual([len(r["points"]) for r in g["barriers"]], [1,2,2])
        self.assertEqual(g["nodes"]["1"]["crossingTags"]["barrier"], "bollard")
        self.assertEqual([p["id"] for p in g["pointsOfInterest"]], ["n3","n4","n5"])
        self.assertTrue(all(not p["name"] and p["locationType"]=="node" for p in g["pointsOfInterest"]))

    def test_pbf_inventory_and_enclosing_ring_without_local_vertices(self):
        try:
            import osmium as osm
        except ImportError:
            self.skipTest("pyosmium optional extra required for PBF round-trip")
        with tempfile.TemporaryDirectory() as tmp:
            source, output = Path(tmp)/"large.osm.pbf", Path(tmp)/"local.osm.json"
            with osm.SimpleWriter(source) as writer:
                for i, point in enumerate([(85.870,20.450),(85.890,20.450),(85.890,20.480),
                                           (85.870,20.480),(85.881,20.462),(85.884,20.462)],1):
                    writer.add_node(osm.osm.mutable.Node(id=i,location=point,
                                    tags={"highway":"crossing"} if i == 5 else {}))
                for i, ring in enumerate([[1,2],[2,3],[3,4],[4,1]],1):
                    writer.add_way(osm.osm.mutable.Way(id=i,nodes=ring))
                writer.add_way(osm.osm.mutable.Way(id=5,nodes=[5,6],tags={"highway":"service"}))
                writer.add_relation(osm.osm.mutable.Relation(id=6,
                    tags={"type":"multipolygon","landuse":"residential"},
                    members=[("w", i, "outer") for i in [4,1,2,3]]))
            bounds = (20.460,85.880,20.465,85.886)
            with patch("builtins.print"):
                crop_pbf(source, output, bounds)
            graph = compile_graph(output,None,bounds)
            self.assertEqual(graph["urbanParcels"][0]["id"], "r6-0")
            self.assertEqual(graph["osmCounts"]["crossingNodes"], 1)
            items = json.loads(output.read_bytes())
            self.assertEqual(items["source"]["inventory"]["counts"],
                             {"node":1,"way":1,"relation":1})
            items["elements"].pop()
            output.write_text(json.dumps(items))
            with self.assertRaisesRegex(ValueError, "inventory mismatch"):
                compile_graph(output,None,bounds)

    def test_independent_pbf_audit_detects_lost_road_segments_and_features(self):
        try:
            import osmium as osm
            import shapely
        except ImportError:
            self.skipTest("PBF and buildings extras required")
        with tempfile.TemporaryDirectory() as tmp:
            source, output = Path(tmp)/"test.osm.pbf", Path(tmp)/"local.osm.json"
            with osm.SimpleWriter(source) as writer:
                for i, point in enumerate([(85.881,20.461),(85.882,20.461),(85.882,20.462),
                                           (85.881,20.462),(85.879,20.463),(85.887,20.463)], 1):
                    writer.add_node(osm.osm.mutable.Node(id=i, location=point,
                                    tags={"natural":"tree"} if i == 2 else {}))
                writer.add_way(osm.osm.mutable.Way(id=1, nodes=[1,2,3,4,1]))
                writer.add_way(osm.osm.mutable.Way(id=2, nodes=[5,6], tags={"highway":"residential"}))
                writer.add_way(osm.osm.mutable.Way(id=3, nodes=[4,3], tags={"highway":"footway"}))
                writer.add_relation(osm.osm.mutable.Relation(id=4,
                    tags={"type":"multipolygon","building":"school"}, members=[("w",1,"outer")]))
            bounds = (20.460,85.880,20.465,85.886)
            with patch("builtins.print"):
                crop_pbf(source, output, bounds)
            graph = compile_graph(output, None, bounds)
            report = audit(source, graph)
            self.assertEqual(report["problems"], {})
            self.assertEqual(report["buildingRelations"], 1)
            self.assertEqual(report["treeNodes"], 1)
            self.assertEqual(report["highwayWays"], 2)
            graph["edges"].pop()
            graph["features"].clear()
            graph["nonDrivableWays"].clear()
            lost = audit(source, graph)["problems"]
            self.assertEqual(lost["highwayLengthMismatch"], ["2"])
            self.assertEqual(lost["missingHighways"], ["3"])
            self.assertEqual(lost["missing_tree"], ["n2"])
            self.assertEqual(lost["missing_building"], ["r4"])

    def test_partial_geometry_never_replaces_an_existing_crop(self):
        bounds = (20.460,85.880,20.465,85.886)
        road = dict(type="way",id=1,tags={"highway":"residential"},nodes=[1,2],
                    geometry=[dict(lat=20.461,lon=85.881),dict(lat=20.464,lon=85.884)])
        cases = [
            (dict(road),"Duplicate OSM"),
            (dict(road,id=2,geometry=[road["geometry"][0],None]),"Incomplete OSM way"),
            (dict(type="relation",id=2,tags={"type":"multipolygon","building":"yes"},
                  members=[dict(type="way",ref=3,role="outer")]),"Missing way geometry"),
            (dict(type="relation",id=2,tags={"type":"multipolygon","building":"yes"},
                  members=[dict(type="way",ref=3,role="outer",geometry=road["geometry"])]),
             "Unclosed multipolygon")]
        with tempfile.TemporaryDirectory() as tmp, patch("scripts.world.fetch_osm_cuttack.urlopen") as remote:
            path = Path(tmp)/"snap.json"
            path.write_bytes(b"known-good")
            for item,error in cases:
                remote.return_value.__enter__.return_value.read.return_value = json.dumps(
                    dict(elements=[road,item])).encode()
                with self.assertRaisesRegex(ValueError,error):
                    fetch(path,bounds)
                self.assertEqual(path.read_bytes(),b"known-good")

    def test_pbf_crop_versioned_roads_and_complete_relation(self):
        try:
            import osmium as osm
        except ImportError:
            self.skipTest("pyosmium optional extra required for PBF round-trip")
        with tempfile.TemporaryDirectory() as tmp:
            path, output = Path(tmp) / "region.osm.pbf", Path(tmp) / "box.osm.json"
            timestamp = "2026-11-11T08:47:30Z"
            header = osm.io.Header()
            header.set("osmosis_replication_timestamp", timestamp)
            header.set("osmosis_replication_sequence_number", "372")
            with osm.SimpleWriter(path, header=header) as writer:
                for key, p in enumerate([(85.879, 20.461), (85.887, 20.461),
                            (85.881, 20.462), (85.891, 20.462), (85.891, 20.464),
                            (85.881, 20.464), (85.8815, 20.4625), (85.884, 20.4625),
                            (85.884, 20.463), (85.8815, 20.463), (85.90, 20.48)], 1):
                    writer.add_node(osm.osm.mutable.Node(id=key, location=p, timestamp=timestamp,
                                    tags={"natural": "tree"} if key in (3, 11) else {}))
                for key, nodes, tags in ((100, [1, 2], {"highway": "primary"}),
                              (101, [3, 4], {}), (102, [4, 5], {}), (103, [5, 6, 3], {}),
                              (104, [7, 8, 9, 10, 7], {}), (105, [5, 11], {"highway": "primary"})):
                    writer.add_way(osm.osm.mutable.Way(id=key, nodes=nodes, tags=tags,
                                   timestamp=timestamp, version=3))
                writer.add_relation(osm.osm.mutable.Relation(id=201, version=5, timestamp=timestamp,
                    tags={"type": "multipolygon", "natural": "water", "name": "Example"},
                    members=[("w", i, "inner" if i == 104 else "outer") for i in range(101,105)]))
            bounds = (20.460, 85.880, 20.465, 85.886)
            with patch("builtins.print"):
                crop_pbf(path, output, bounds, "https://example.org/region.osm.pbf")
            data = json.loads(output.read_bytes())
            self.assertEqual(data["source"]["timestamp"], timestamp)
            self.assertEqual(data["source"]["sha256"], hashlib.sha256(path.read_bytes()).hexdigest())
            self.assertEqual([e["id"] for e in data["elements"]], [3, 100, 201])
            tree, road, river = data["elements"]
            self.assertEqual(road["version"], 3)
            self.assertEqual(road["nodes"], [1, 2])
            self.assertEqual(river["members"][1]["geometry"][0]["lon"], 85.891)
            graph = compile_graph(output, None, bounds)
            self.assertEqual(len(graph["features"][1]["holes"]), 1)
            self.assertEqual(graph["osmSource"]["timestamp"], timestamp)
            self.assertIn(data["source"]["url"], graph["sources"])
            with self.assertRaisesRegex(ValueError, "smaller than"):
                compile_graph(output, None, (20.459, 85.880, 20.465, 85.886))

    def test_direct_pbf_and_overpass_share_tree_and_courtyard_geometry(self):
        try:
            import osmium as osm
        except ImportError:
            self.skipTest("pyosmium optional extra required for PBF round-trip")
        bounds = (20.460, 85.880, 20.465, 85.886)
        with tempfile.TemporaryDirectory() as tmp:
            path, output = Path(tmp) / "example.osm.pbf", Path(tmp) / "local.json"
            with osm.SimpleWriter(path) as writer:
                coords = [(1,1), (4,1), (4,4), (1,4), (2,2), (3,2), (3,3), (2,3)]
                for i,(x,y) in enumerate(coords,1):
                    writer.add_node(osm.osm.mutable.Node(id=i, location=(85.880+x/1000,20.460+y/1000),
                                    tags={"natural":"tree", "height":"7.4"} if i == 1 else {}))
                for key, nodes, tags in [
                    (10, [1,2], {"highway":"service"}),
                    (11, [1,2,3,4,1], {"building":"yes","building:levels":"4"}),
                    (12, [5,6,7,8,5], {}),
                    (13, [1,4,3], {"natural":"tree_row"}),
                    (14, [5,6,7,8,5], {"leisure":"garden"}),
                    (15, [1,2,3,4,1], {"landuse":"orchard"}),
                    (16, [1,4,3,2,1], {}),
                ]:
                    writer.add_way(osm.osm.mutable.Way(id=key, nodes=nodes, tags=tags))
                writer.add_relation(osm.osm.mutable.Relation(id=21,
                    tags={"type":"multipolygon", "building":"apartments", "roof:shape":"gabled"},
                    members=[("w",11,"outer"), ("w",12,"inner")]))
                writer.add_relation(osm.osm.mutable.Relation(id=22,
                    tags={"type":"multipolygon", "natural":"wood"},
                    members=[("w",16,"outer"), ("w",12,"inner")]))
            with patch("builtins.print"):
                crop_pbf(path, output, bounds)
            cropped = compile_graph(output, None, bounds)
            direct = compile_graph(path, None, bounds)
            for k in ("nodes", "edges", "features", "osmCounts", "osmSource"):
                self.assertEqual(direct[k], cropped[k])
            items = {f["id"]:f for f in direct["features"]}
            self.assertEqual(set(items), {"n1","13:0","14","15","r21-0","r22-0"})
            self.assertEqual(items["n1"]["height"], 7.4)
            self.assertEqual(items["13:0"]["kind"], "tree_row")
            self.assertEqual(items["r21-0"]["height"], 12.8)
            self.assertEqual(items["r21-0"]["roofShape"], "gabled")
            self.assertEqual(len(items["r21-0"]["holes"]), 1)
            self.assertEqual(items["r22-0"]["greenType"], "wood")
            self.assertEqual(len(items["r22-0"]["holes"]), 1)
            self.assertEqual(direct["osmCounts"]["greenByType"], {"wood":1,"garden":1,"orchard":1})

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

    def test_hgt_audit_includes_exact_sample_centres(self):
        """A 3x3 void fails at the centre even with a valid outer 4x4 pixel."""
        raw = b"\0\x1c" * (SIDE * SIDE)
        grid = Elevation.from_bytes(raw)
        digest = hashlib.sha256(raw).hexdigest()
        report = grid.audit(BOUNDS["cuttack"], digest)
        self.assertEqual(report["checkedNeighborhoods"], 613*703)
        self.assertEqual(report["emptyNeighborhoods"], 0)
        self.assertEqual(report["sha256"], digest)
        with self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
            grid.audit(BOUNDS["cuttack"], "0"*64)
        with self.assertRaisesRegex(ValueError, "outside"):
            grid.audit((19, 85, 20, 86))
        row, col = 1890, 3132
        grid.values[row*SIDE+col] = -32768
        box = (20.4745, 85.8695, 20.4755, 85.8705)
        self.assertEqual(grid.audit(box)["voidPixelsInSupport"], 1)
        for r in range(row-1, row+2):
            for c in range(col-1, col+2):
                grid.values[r*SIDE+c] = -32768
        with self.assertRaisesRegex(ValueError, "1 empty DEM"):
            grid.audit(box)

    def test_osm_multipolygon_holes_and_landmarks(self):
        def ring(low, high):
            return [{"lat": 20.460+y/1000, "lon": 85.880+x/1000} for x,y in
                    [(low,low), (high,low), (high,high), (low,high), (low,low)]]
        bounds = (20.460, 85.880, 20.465, 85.886)
        inner = ring(2, 3)
        items = [
            {"type": "way", "id": 1, "tags": {"highway": "secondary"},
             "nodes": [10, 11], "geometry": ring(.1, .9)[:2]},
            {"type": "way", "id": 2, "tags": {"building": "yes", "height": "9 m"},
             "geometry": ring(1, 4)},
            {"type": "way", "id": 3, "tags": {"building": "yes"},
             "geometry": ring(1, 4)[:3]},  # open, cannot safely close the wall
            {"type": "relation", "id": 4, "tags": {"building": "school", "type": "multipolygon"},
             "members": [{"type": "way", "role": "outer", "ref": 2},
                         {"type": "way", "role": "inner", "geometry": inner[:3]},
                         {"type": "way", "role": "inner", "geometry": inner[2:][::-1]}]},
            {"type": "node", "id": 10, "lat": 20.461, "lon": 85.881,
             "tags": {"historic": "monument", "name": "Test memorial"}},
        ]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "multipolygon.json"
            path.write_text(json.dumps({"elements": items}), encoding="utf8")
            with self.assertRaisesRegex(ValueError, "OSM SHA-256"):
                compile_graph(path, None, bounds, expected_osm="0"*64)
            graph = compile_graph(path, None, bounds)
        self.assertEqual(len(graph["features"]), 1)
        shell = graph["features"][0]
        self.assertEqual(shell["id"], "r4-0")
        self.assertEqual(shell["height"], 9)
        self.assertEqual(shell["buildingType"], "school")
        self.assertEqual(graph["osmCounts"]["buildingRelations"], 1)
        self.assertEqual(graph["osmCounts"]["buildingWays"], 0)
        self.assertEqual(len(shell["points"]), 4)
        self.assertEqual([len(hole) for hole in shell["holes"]], [4])
        self.assertEqual(graph["pointsOfInterest"][0]["name"], "Test memorial")

    def test_surveyed_edge_building_retains_concavity(self):
        # Cropping off the bottom bar of this U would leave two fragments.
        # Both fit on terrain already emitted by the region's edge tiles.
        bounds = BOUNDS["barabati"]
        outline = [(0, -2), (5, -2), (5, 3), (4, 3), (4, -1), (1, -1), (1, 3), (0, 3), (0, -2)]
        points = [(str(i), bounds[0] + y/10000, 85.858 + x/10000)
                  for i, (x, y) in enumerate(outline)]
        building, = scenery("1", {"building": "yes"}, points, bounds, lambda p: p)
        self.assertEqual(building["points"], points[:-1])

    def test_cropped_river_islands_become_notches_before_projection(self):
        # Mahanadi and Birupa both contain islands that extend beyond a crop
        # boundary. A closed inner ring on that boundary invalidates the bank.
        def rectangle(x0, y0, x1, y1):
            return [("", y, x) for x,y in [(x0,y0), (x1,y0), (x1,y1), (x0,y1), (x0,y0)]]
        outer = rectangle(0, 0, 15, 10)
        isolated = rectangle(2, 2, 4, 4)
        for reverse in (False, True):
            cut = rectangle(8, 1, 12, 3)
            if reverse:
                cut.reverse()
            shape = Polygon(outer, [cut, isolated, rectangle(7, 6, 12, 8)])
            water, = scenery("river", {"natural": "water", "water": "river"}, shape,
                             (-1, -1, 11, 10), lambda p: p[1:])
            self.assertEqual(len(water["holes"]), 1)
            self.assertEqual(len(water["points"]), 12)
            shell = water["points"]
            area = sum(a[1]*b[0] - a[0]*b[1] for a,b in zip(shell[-1:]+shell[:-1], shell))/2
            self.assertEqual(area, 100 - 2*2 - 3*2)

    def test_overpass_rejects_truncated_snapshots_before_overwrite(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "map.osm.json"
            path.write_bytes(b"previous")
            with patch("scripts.world.fetch_osm_cuttack.urlopen") as remote:
                for payload in ({"remark": "timeout", "elements": [{"id": 3}]},
                                {"elements": [{"type": "way", "tags": {"highway": "primary"}}]}):
                    remote.return_value.__enter__.return_value.read.return_value = json.dumps(payload).encode()
                    with self.assertRaises(ValueError):
                        fetch(path, BOUNDS["barabati"])
                    self.assertEqual(path.read_bytes(), b"previous")

    def test_continuous_bridge_grade_across_split_ways(self):
        nodes = {i: dict(x=i*10., z=0., y=-14. if 17 <= i <= 33 else 0.) for i in range(51)}
        edges = [dict(a=i, b=i+1, way=i//5, bridge=15 <= i < 35, layer=0) for i in range(50)]
        smooth_roads(nodes, edges)
        heights = [n["y"] for n in nodes.values()]
        slopes = [(b-a)/10 for a, b in zip(heights, heights[1:])]
        self.assertLessEqual(max(map(abs, slopes)), .0601)
        self.assertLess(max(heights[17:34]) - min(heights[17:34]), .1)
        self.assertLess(max(abs(b-a) for a, b in zip(slopes, slopes[1:])), .03)

    def test_grade_separated_decks_above_a_high_underpass(self):
        # The DEM may record the deck surface as the underlying street.
        # Raising one segment by a fixed offset before grade smoothing can
        # then leave well under a metre of actual clearance at the crossing.
        nodes = {i: dict(x=i*10.-155, z=0., y=1.) for i in range(32)}
        edges = [dict(a=i, b=i+1, width=7, way="1", layer=1, bridge=True)
                 for i in range(31)]
        nodes[32], nodes[33] = dict(x=0., z=-5., y=1.), dict(x=0., z=5., y=.8)
        edges.append(dict(a=32, b=33, width=6, way="2", layer=0, bridge=False))
        graph = dict(nodes=nodes, edges=edges)
        level_junctions(graph)
        self.assertEqual(graph["deckAudit"]["crossings"], 1)
        self.assertAlmostEqual(graph["deckAudit"]["minimumBeforeM"], .1)
        self.assertGreaterEqual(graph["deckAudit"]["minimumAfterM"], 5.5)
        self.assertEqual([nodes[i]["y"] for i in (0, 31, 32, 33)], [1., 1., 1., .8])
        self.assertGreaterEqual(min(nodes[i]["y"] for i in (15, 16)), 6.5)
        self.assertTrue(all(abs(nodes[i+1]["y"] - nodes[i]["y"]) <= .60001 for i in range(31)))

    def test_shared_junction_pad_eliminates_side_street_step(self):
        points = [(0, 0, 0), (10, -.3, 0), (-10, 0, 0), (0, .04, 2),
                  (0, .3, 10), (6, .2, 2)]
        graph = dict(nodes={i: dict(x=x, y=y, z=z) for i,(x,y,z) in enumerate(points)},
                     edges=[dict(a=i, b=j, width=5.5, way="1")
                            for i,j in ((0,1), (2,0), (0,3), (3,4), (3,5))],
                     landmarks={"launch": dict(way="1", x=1., y=-.03, z=0.)})
        level_junctions(graph)
        nodes = graph["nodes"]
        self.assertEqual(nodes[0]["y"], nodes[3]["y"])
        self.assertEqual(graph["landmarks"]["launch"]["y"], nodes[0]["y"])
        self.assertGreater(len(graph["edges"]), 5)
        for edge in graph["edges"]:
            a, b = (nodes[edge[k]] for k in ("a","b"))
            length = math.hypot(a["x"]-b["x"], a["z"]-b["z"])
            self.assertGreater(length, 0)
            self.assertLessEqual(abs(a["y"]-b["y"]), .06*length + .00001)
            if edge["a"] in (0, 3) or edge["b"] in (0, 3):
                self.assertEqual(a["y"], b["y"])

    def test_vertical_transition_before_level_pad(self):
        # A 6% crest ending at a flat junction used to unload the GT3 wheels.
        graph = dict(nodes={str(i): dict(x=i*10., y=i*.6, z=0.) for i in range(-5,6)},
                     edges=[dict(a=str(i),b=str(i+1),way="1",width=5.5) for i in range(-5,5)])
        graph["nodes"]["side"] = dict(x=0., y=0., z=10.)
        graph["edges"].append(dict(a="0", b="side", way="2", width=5.5))
        level_junctions(graph)
        approaches = []
        for edge in graph["edges"]:
            a, b = (graph["nodes"][edge[key]] for key in ("a","b"))
            grade = abs(a["y"]-b["y"])/math.hypot(a["x"]-b["x"], a["z"]-b["z"])
            self.assertLessEqual(grade, .06001)
            if "0" in (edge["a"],edge["b"]):
                self.assertEqual(grade, 0)
            elif any(edge[k].startswith("pad:") for k in ("a","b")):
                approaches.append(grade)
        self.assertEqual(len(approaches), 2)
        self.assertLess(max(approaches), .005)

    def test_isolated_endpoint_of_a_clipped_short_segment_keeps_its_height(self):
        graph = dict(nodes={"a":dict(x=0., y=0., z=0.), "b":dict(x=10., y=.1, z=0.),
                            "edge":dict(x=10.001, y=.123, z=0.)},
                     edges=[dict(a="a", b="b", way="1", width=5.5)])
        level_junctions(graph)
        self.assertEqual(graph["nodes"]["edge"]["y"], .123)

    def test_launches_require_connected_pavement_and_no_obstacles(self):
        _, lat, lon = LANDMARKS["badambadi"]
        x, _, z = project(lat, lon)
        graph = dict(nodes={i: dict(x=x+i*10., y=0., z=z) for i in range(16)},
                     edges=[dict(a=i,b=i+1,width=8,surface="road",bridge=False,
                                 oneway=True,way="11",name="Example") for i in range(15)],
                     features=[], bounds=BOUNDS["cuttack"])
        launch = landmark_starts(graph)["badambadi"]
        self.assertGreaterEqual(launch["straightM"], 50)
        self.assertAlmostEqual(launch["heading"], math.pi/2)
        graph["features"] = [dict(kind="embankment", points=[[x,0,z], [x+160,0,z]])]
        self.assertEqual(landmark_starts(graph), {})
        graph["features"] = []
        graph["edges"] = graph["edges"][:4]
        self.assertEqual(landmark_starts(graph), {})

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
