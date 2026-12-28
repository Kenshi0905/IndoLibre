"""Civic details occupy mapped, clear hosts and add no collider geometry."""
import math
import unittest

from scripts.world import civic_landmarks, placement, projection


def building(key, x, z):
    return dict(kind="building", id=key, height=8,
                points=[(x+i, 3, z+j) for i,j in ((-10,-10),(-10,10),(10,10),(10,-10))])


class Batch:
    def __init__(self, physics=False):
        self.physics = physics
        self.faces = []

    def face(self, group, ring, tint):
        self.faces.append((group, ring, tint))


class CivicTests(unittest.TestCase):
    def test_anchoring_and_tile_clipping_inputs(self):
        x, _, z = projection.project(20.4698917, 85.866539)
        hosts = [building("ms:123311030:84656", x, z),
                 building("489714138", -2122, -1655),
                 building("749341557", -500, 300)]
        items = civic_landmarks.prepare({}, hosts, placement.Clearance({}, hosts))
        self.assertIs(items[-2,0][0], items[-1,0][0])
        unique = {item["name"]:item for group in items.values() for item in group}
        self.assertEqual(set(unique), {"Badambadi", "Chandi", "Netaji"})
        self.assertTrue(all(item["walls"] for item in unique.values()))
        self.assertEqual(unique["Chandi"]["spire"], (-2122,-1655))
        self.assertEqual(unique["Badambadi"]["source"], "way/335855183")
        batch = Batch()
        civic_landmarks.emit(batch, unique.values(), 0)
        self.assertEqual({group.split("_")[1] for group,_,_ in batch.faces}, set(unique))
        for _, ring, _ in batch.faces:
            self.assertTrue(all(math.isfinite(a) for p in ring for a in p))
            self.assertGreater(min(p[1] for p in ring), 3)
        for lod, physics in ((1,False),(2,False),(0,True)):
            batch = Batch(physics)
            civic_landmarks.emit(batch, unique.values(), lod)
            self.assertEqual(batch.faces, [])

    def test_no_details_on_displaced_or_obstructed_hosts(self):
        temple = building("489714138", -2122, -1655)
        hosts = [temple, building("ms:123311030:84656", 50, 50)]
        site = placement.Clearance({},hosts)
        site.reserve(-2112,-1655,15)
        items = civic_landmarks.prepare({}, hosts, site)
        self.assertEqual(list(items), [(-5,-4)])
        self.assertEqual(items[-5,-4][0]["walls"], [])
