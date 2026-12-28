"""Check the little-endian city navigation payload consumed by the browser."""
import hashlib
from pathlib import Path
import struct
from tempfile import TemporaryDirectory
import unittest

from scripts.world.navigation import write_navigation


class NavigationTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.output = Path(folder.name)
        self.graph = dict(
            nodes={"42": dict(x=8100.438, y=-1, z=0), "osm:2": dict(x=8090, y=-2, z=-1)},
            edges=[dict(a="42", b="osm:2", width=8.5, oneway=True),
                   dict(a="osm:2", b="42", width=4, oneway=False)],
            features=[dict(name="Unneeded scenery")])

    def test_navigation(self):
        meta = write_navigation(self.graph, self.output)
        data = (self.output / meta["file"]).read_bytes()
        self.assertEqual(len(data), 60)
        self.assertEqual(len(data), meta["bytes"])
        self.assertEqual(hashlib.sha256(data).hexdigest(), meta["sha256"])
        self.assertEqual(struct.unpack_from("<4sII", data), (b"ILN1", 2, 2))
        self.assertAlmostEqual(struct.unpack_from("<f", data, 12)[0], 8100.438, delta=.001)
        self.assertEqual(struct.unpack_from("<IIf", data, 36), (0, 1, -8.5))
        self.assertEqual(struct.unpack_from("<IIf", data, 48), (1, 0, 4))
        self.assertNotIn(b"Unneeded scenery", data)

    def test_invalid_input(self):
        self.graph["edges"][0]["width"] = 0
        with self.assertRaisesRegex(ValueError, "width"):
            write_navigation(self.graph, self.output)
        self.graph["nodes"]["42"]["x"] = float("nan")
        with self.assertRaisesRegex(ValueError, "coordinate"):
            write_navigation(self.graph, self.output)
        self.assertFalse((self.output / "navigation.bin").exists())
