"""Regression coverage for Cuttack's graded streets and surveyed scenery."""
import base64
import json
from pathlib import Path
from scripts.site.node_deps import has_package
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from scripts.world import city_details
from scripts.world.audit_visibility import survey
from scripts.world.build_city_tiles import (Batch, GLB, add_scenery, build, building_span_data,
                                            prepare_features, road_index, terrain)
from scripts.world.placement import Clearance
from scripts.world.road_graph import fixture, road_tags, terrain_grid


def layout(lines, grid=None, crossings=None):
    nodes, edges = {}, []
    for i,(a,b,tags) in enumerate(lines):
        for x,y,z in (a,b):
            nodes[str((x,y,z))] = dict(x=x,y=y,z=z)
        attrs = road_tags(dict({"highway":"primary","width":"6"}, **tags))
        edges.append(dict(attrs, a=str(a), b=str(b), way=str(i)))
    for point, tags in (crossings or {}).items():
        nodes[str(point)]["crossingTags"] = tags
    tiles, cuts = road_index(dict(nodes=nodes,edges=edges,features=[],terrain=grid))
    batch = Batch()
    batch.clearance = Clearance(tiles, [])
    if grid:
        terrain(batch,grid,cuts,0)
    for segment in batch.clearance.segments:
        segment.emit(batch,0)
    return batch


class CityDetailTests(unittest.TestCase):
    def test_coarse_lod_cannot_bury_a_deck_in_a_dem_peak(self):
        graph = dict(nodes={"a":dict(x=50,y=3,z=150),"b":dict(x=250,y=3,z=150)},
                     edges=[dict(a="a",b="b",way="1",width=8,bridge=True,layer=1)],
                     features=[],terrain=terrain_grid((0,0,500,500),lambda x,z:6.,step=20))
        result = survey(graph)
        for lod in ("lod0","lod1"):
            self.assertEqual(result["legacy"][lod]["belowTerrain"],1)
            self.assertEqual(result["graded"][lod]["belowMaxOverlay"],0)
            self.assertGreater(result["graded"][lod]["minimumGapM"],.13)

    def test_road_cut_stops_at_intersected_cells_and_preserves_asphalt(self):
        grid = terrain_grid((0,0,500,500), lambda x,z: 5., step=20)
        tile = layout([((30,4,10),(94,3,10),{})], grid)
        # The previous 29 m blanket cut lowered (60,40), a vertex with
        # no influence on the road, to the lowest connected road's elevation.
        self.assertAlmostEqual(tile.ground_height(60,40), 4.86)
        for x in range(30,95):
            for z in range(7,14):
                self.assertLessEqual(tile.ground_height(x,z)+.14, 4-(x-30)/64+1e-8)
        self.assertIn("Road_Shoulder", tile.groups)

    def test_t_junction_keeps_opposite_pavement_and_drops_side_kerb(self):
        middle = (30,4,20)
        tile = layout([((10,4,20),middle,{}), (middle,(50,4,20),{}), (middle,(30,4,50),{})])
        walk = tile.groups["Sidewalk"][0]
        self.assertTrue(any(x == 30 and z < 17 for x,_,z in walk))
        self.assertTrue(any(4 < y < 4.03 for _,y,_ in walk))
        self.assertFalse(any(27 < x < 33 and z > 20 for x,_,z in walk))

    def test_mapped_crossings_and_lower_flyover_alignment(self):
        start = (0,7,50)
        lines = [(start,(60,7,50),{"bridge":"yes","layer":"1"}), ((15,0,10),(15,0,80),{})]
        self.assertNotIn("Zebra_Crossing", layout(lines, crossings={start:{"crossing":"unmarked"}}).groups)
        groups = layout(lines, crossings={start:{"highway":"crossing"}}).groups
        self.assertIn("Zebra_Crossing", groups)
        self.assertIn("Bridge_Railing", groups)
        # First station above the underpass is unavailable. No column is
        # shifted sideways into lower lanes or their 1.5 m shoulders.
        self.assertTrue(all(44 <= x <= 46 for x,_,_ in groups["Bridge_Pier"][0]))

    def test_restricted_streets_and_landuse_have_visual_only_surfaces(self):
        patch = dict(points=[(0,0,0),(0,0,20),(20,0,20),(20,0,0)])
        path = dict(id="3",way="3",tags={"highway":"service"},points=[(30,0,0),(30,0,20)],width=4)
        g = dict(urbanParcels=[dict(patch,id="1",tags={"landuse":"industrial"})],
                 exclusionZones=[dict(patch,id="2",tags={"natural":"beach"})],
                 nonDrivableWays=[path, dict(path,id="4",way="4",tags={"highway":"construction"})])
        site = Clearance({},[])
        features = [*city_details.mapped_land(g), *city_details.local_paths(g,site)]
        self.assertEqual(len(features),4)
        self.assertFalse(site.clear_zones(33,8,0.1))
        faces = prepare_features(features,dict(invalidPolygons=0,rejectedIds=[]))
        for lod in (0,1):
            visual, collider = Batch(), Batch(physics=True)
            add_scenery(visual,faces,lod)
            add_scenery(collider,faces,lod)
            self.assertEqual(set(visual.groups), {"Land_beach","Land_industrial","Land_service","Land_works"})
            self.assertFalse(collider.groups)

    def test_far_positions_shared_without_dropping_source_references(self):
        # Signed feature deltas support a courtyard triangulated after
        # smaller buildings. Gaps also allow non-building collider walls.
        data = building_span_data([130,9,8, 128,17,4])
        self.assertEqual(base64.b64decode(data),bytes([132,2,9,8,3,0,4]))
        features = [dict(kind="building",id="external:0",height=8,_featureIndex=130,
                         points=[(0,0,0),(0,0,20),(20,0,20),(20,0,0)])]
        batch, asset = Batch(), GLB()
        batch.far = True
        add_scenery(batch,prepare_features(features,dict(invalidPolygons=0,rejectedIds=[])),1)
        batch.flush(asset)
        positions = {mesh["primitives"][0]["attributes"]["POSITION"] for mesh in asset.doc["meshes"]}
        self.assertEqual(len(positions),1)
        self.assertEqual(asset.doc["accessors"][positions.pop()]["count"],8)
        self.assertEqual(len(asset.doc["nodes"]),2)
        for node in asset.doc["nodes"]:
            self.assertIn("buildingSpanData", node["extras"])

    @unittest.skipUnless(has_package("meshoptimizer"),
                         "Install Node and meshoptimizer for the decoded audit")
    def test_budget_fallback_preserves_each_building_in_decoded_tiles(self):
        graph = fixture()
        graph["terrain"] = terrain_grid((0,0,500,500), lambda x,z: 0., step=20)
        graph["nodes"] = {"p":dict(x=20,y=0,z=20),"a":dict(x=50,y=0,z=20),"b":dict(x=150,y=0,z=20)}
        edge = dict(graph["edges"][0],bridge=False,layer=0)
        graph["edges"] = [dict(edge,a="p",b="a",width=5),dict(edge,a="a",b="b",width=8)]
        graph["features"] = []
        for i in range(100):
            x,z = 20*(1+i%10), 100+20*(i//10)
            graph["features"].append(dict(kind="building",id=f"test:{i}",height=6.4,
                points=[(x,0,z),(x,0,z+8),(x+8,0,z+8),(x+8,0,z)]))
        with tempfile.TemporaryDirectory() as out:
            (Path(out)/"road_graph.json").write_text(json.dumps(graph),encoding="utf8")
            with patch.dict("scripts.world.build_city_tiles.GLB_BUDGET", {"lod1":1}):
                manifest = build(graph,out)
            self.assertEqual(manifest["tiles"]["tile_0_0"]["lod1Detail"],4)
            self.assertIn(b"roofSpanZlib",(Path(out)/"tile_0_0"/"visual_lod1.glb").read_bytes())
            audit = subprocess.run(["node","scripts/world/audit_tiles.mjs",out],capture_output=True,text=True)
            self.assertEqual(audit.returncode,0,audit.stderr)
            self.assertEqual(json.loads(audit.stdout)["scenery"]["buildings"]["checked"],100)
