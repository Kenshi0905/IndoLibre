import math
import unittest

from scripts.world.tile_coverage import portions


class CoverageAtlasTests(unittest.TestCase):
    def test_exact_corner_crossing_has_no_phantom_cells(self):
        parts = list(portions((-100, -100), (510, 510)))
        self.assertEqual([k for k, _ in parts], ["tile_-1_-1", "tile_0_0", "tile_1_1"])
        self.assertAlmostEqual(sum(length for _, length in parts), 610*math.sqrt(2))

    def test_edges_on_grid_have_one_owner_even_reversed(self):
        pieces = list(portions((500, 500), (-500, 500)))
        self.assertEqual(pieces, [("tile_0_1", 500.), ("tile_-1_1", 500.)])
        self.assertEqual(list(portions((-500, 500), (500, 500))), pieces[::-1])
