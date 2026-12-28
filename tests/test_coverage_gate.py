"""Validate release invariants with small artificial inputs, never sign them as city data."""
from unittest import TestCase, mock

from scripts.world import coverage_gate as gate


def sample():
    # 200 separate road cells with 3 km spans. Footprints use unique positions.
    nodes, edges, rows = {}, [], []
    for i in range(200):
        x, z = i%20*500, i//20*500
        nodes[str(i)] = dict(x=x, z=z)
        nodes[str(i+200)] = dict(x=x+3000, z=z)
        edges.append(dict(a=str(i), b=str(i+200), way=str(i)))
        rows.append(dict(kind="building", id=str(i), source="microsoft" if i else "osm",
                         points=[[x,0,z],[x+1,0,z],[x,0,z+1]]))
    rows.extend([dict(kind="park"),dict(kind="water")])
    return dict(bounds=list(gate.CITY), synthetic=False, estimatedElevation=False, estimatedNodeIds=False,
                nodes=nodes, edges=edges, features=rows, sha256=dict(osm="a"*64, dem="b"*64, buildings="c"*64),
                demAudit=dict(sha256="b"*64, bytes=25934402, checkedNeighborhoods=123, emptyNeighborhoods=0,
                              bounds=list(gate.CITY)),
                deckAudit=dict(crossings=2, minimumAfterM=5.5), osmSource=dict(inventory=dict(sha256="d"*64)),
                osmCounts=dict(roadWays=200, buildingFootprints=1, treeRows=0, treeNodes=0, greenPolygons=1,
                               waterFeatures=1, bridgeWays=1, roadWaysByType=dict(residential=1)),
                buildingMerge=dict(provider="microsoft", externalFootprints=199, osmFootprints=1, mergedFootprints=200,
                                   bounds=list(gate.CITY), sha256="c"*64, license="CDLA-Permissive-2.0",
                                   licenseUrl="https://cdla.dev/permissive-2-0/"))


class CoverageGateTests(TestCase):
    def test_thresholds_and_aggregate_counts(self):
        self.assertEqual((gate.MIN_ROAD_KM,gate.MIN_BUILDINGS), (500,40000))
        g = sample()
        with self.assertRaisesRegex(ValueError, "building footprints 200 < 40000"):
            gate.validate_coverage(g)
        with mock.patch.object(gate, "MIN_BUILDINGS", 200):
            result = gate.validate_coverage(g, require_city=True)
            self.assertEqual(result["roadKm"], 600)
            self.assertEqual(result["buildingsBySource"], {"microsoft":199, "osm":1})
            self.assertEqual(result["vegetationFeatures"], 1)
            self.assertTrue(result["passed"])

    def test_duplicated_road_length_cannot_pad_a_short_extract(self):
        g = sample()
        g["edges"] = g["edges"][:100]*10
        g["osmCounts"]["roadKm"] = 100000
        with self.assertRaisesRegex(ValueError,"road distance 300.0 < 500"):
            gate.validate_coverage(g)

    def test_graph_and_provenance_have_to_agree(self):
        for path, key, value in (("buildingMerge","sha256","e"*64), ("buildingMerge","mergedFootprints",999),
                                 ("demAudit","emptyNeighborhoods",2),("osmCounts","roadWays",0),
                                 ("deckAudit","minimumAfterM",.2), ("osmSource","inventory",{}),
                                 ("","synthetic",True), ("","estimatedScenery",True),
                                 ("","estimatedElevation",True), ("","buildingMerge",None)):
            with self.subTest(key=key), mock.patch.object(gate, "MIN_BUILDINGS", 200):
                g = sample()
                (g[path] if path else g)[key] = value
                with self.assertRaises(ValueError):
                    gate.validate_coverage(g)

    def test_geometry_must_be_distinct_and_measured(self):
        for key in ("points","id","estimated"):
            g = sample()
            g["features"][1][key] = True if key == "estimated" else g["features"][0][key]
            with self.assertRaisesRegex(ValueError, "(?i)duplicate|estimated"):
                gate.validate_coverage(g)

    def test_district_cannot_pass_as_full_city(self):
        district = dict(bounds=gate.BOUNDS["barabati"])
        self.assertIsNone(gate.validate_coverage(district))
        with self.assertRaisesRegex(ValueError,"entire Cuttack"):
            gate.validate_coverage(district,require_city=True)

    def test_supplemental_coverage_keeps_osm_counts_and_checks_each_layer(self):
        graph = sample()
        for f in graph["features"]:
            if f.get("source") == "microsoft":
                f["source"] = "overture"
        graph["features"].extend([dict(kind="park", source="overture"), dict(kind="water", source="overture")])
        graph["buildingMerge"].update(provider="overture", snapshot="2026-11-18.0", inputSha256="d"*64)
        graph["sha256"]["overture"] = "e"*64
        graph["overture"] = dict(release="2026-11-18.0", inventorySha256="e"*64,
            attributionUrl="https://docs.overturemaps.org/attribution/",
            added={"greenPolygons":1, "waterFeatures":1},
            sha256=dict.fromkeys(("building","segment","land_use","water","land_cover","place"), "d"*64))
        with mock.patch.object(gate, "MIN_BUILDINGS", 200):
            result = gate.validate_coverage(graph)
            self.assertEqual(result["waterFeatures"], 2)
            self.assertEqual(result["greenPolygons"], 2)
            for layer in ("park","water"):
                for source in ("osm","overture"):
                    bad = dict(graph,features=[f for f in graph["features"]
                               if f["kind"] != layer or f.get("source","osm") != source])
                    with self.assertRaisesRegex(ValueError,"OSM|Overture"):
                        gate.validate_coverage(bad)
            graph["overture"]["sha256"].pop("place")
            with self.assertRaisesRegex(ValueError,"Overture provenance"):
                gate.validate_coverage(graph)
