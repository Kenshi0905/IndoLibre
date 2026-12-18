"""Offline checks on the packaged satellite data and its use by the tile compiler."""
import unittest

from scripts.world.build_city_tiles import land_color, LAND_COLORS
from scripts.world.cuttack_layers import attach
from scripts.world.projection import BOUNDS, project


class SatelliteTests(unittest.TestCase):
    def test_snapshot_and_coverage(self):
        for region, count, digest in [
            ("cuttack", 23094, "1a5b93d0c68a994f64a307b097a266ef384a91ebad9f16021d52e9e4d7887d9b"),
            ("barabati", 2190, "2c39d94e03aab5be6ca64cfbd3d85ccdbbfb003069106a4ea6100cc8c03816a4"),
        ]:
            with self.subTest(region=region):
                graph = dict(features=[], bounds=BOUNDS[region], attribution="", sources=[],
                             sha256=dict(osm=digest, dem="17cc70b8982c537443fc6181bd6f3ed0de0e81642c46881dcddd12cafc1f9a59"))
                attach(graph, region)
                self.assertEqual(graph["satellite"]["buildings"], count)
                self.assertEqual(len({f["id"] for f in graph["features"]}), count)
                self.assertTrue(all(f["confidence"] >= .82 and f["heightSource"] == "areaEstimate"
                                    and len(f["points"]) >= 3 for f in graph["features"]))
                cover = graph["landCover"]
                self.assertEqual(len(cover["classes"]) % cover["cols"], 0)
                self.assertTrue(set(cover["classes"]) <= LAND_COLORS.keys())
                # Mahanadi north of Ring Road and the urban centre lie in distinct classes.
                if region == "cuttack":
                    for lat, lon, code in [(20.46, 85.88, 50), (20.495, 85.87, 80)]:
                        x, _, z = project(lat, lon)
                        self.assertEqual(land_color(cover, x, z), LAND_COLORS[code])

    def test_unrelated_input_is_untouched(self):
        graph = dict(sha256={"osm": "other"}, features=[])
        attach(graph, "cuttack")
        self.assertEqual(graph, dict(sha256={"osm": "other"}, features=[]))
