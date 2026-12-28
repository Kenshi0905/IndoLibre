"""WorldCover estimates must respect mapped features and the driving corridor."""
import unittest

from scripts.world.placement import Clearance, disk_relation, vegetation


class Street:
    edge = dict(way="w235")
    r = 3
    start_m = clear_a = clear_b = 0
    length = 120

    def point(self, t, side):
        return -60 + t*self.length, 4+2*t, side


class CanopyTests(unittest.TestCase):
    def setUp(self):
        self.graph = dict(terrain=dict(x=-60,z=-60,cols=7,rows=7,step=20),
                          landCover=dict(x=-60,z=-60,cols=7,classes=[10]*49,step=20))
        self.street = Street()
        self.pond = dict(kind="water",id="pond",
                         points=[(-50,0,-40),(-50,0,40),(-20,0,40),(-20,0,-40)])

    def scatter(self):
        # The same road crosses four tile bounds and must be considered once.
        site = Clearance({(i,j): [self.street] for i in (-1,0) for j in (-1,0)}, [self.pond])
        return vegetation(site, [self.pond], 500, self.graph), site

    def test_canopies_are_grounded_in_wooded_cells_and_preserve_clearance(self):
        plants, site = self.scatter()
        self.assertEqual(plants, self.scatter()[0])
        self.assertGreater(site.counts["roadsideCanopies"], 3)
        self.assertGreater(site.counts["coverTrees"], site.counts["roadsideCanopies"])
        self.assertEqual(site.counts["totalVegetation"], sum(map(len,plants.values())))
        for (i,j),rows in plants.items():
            for row,category in rows:
                x,z,r = i*500+row[0], j*500+row[2], row[4]
                self.assertEqual(row[7], "wc10")
                self.assertEqual(disk_relation(self.pond["points"], x,z,r), -1)
                if row[5]=="canopy":
                    self.assertEqual(category, "coverTrees")
                    self.assertTrue(site.clear_disk(x,z,.14*r))
                    self.assertFalse(site.clear_disk(x,z,r))
                    self.assertEqual(row[9], 6)
                else:
                    self.assertTrue(site.clear_disk(x,z,r))

    def test_nonforest_cells_and_invalid_grids(self):
        self.graph["landCover"]["classes"] = [50, 80, 30, 40, 20, 60, 90]*7
        self.assertFalse(self.scatter()[0])
        self.graph["landCover"]["classes"].pop()
        with self.assertRaisesRegex(ValueError, "land cover lattice"):
            self.scatter()
