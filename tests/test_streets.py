"""Street surfaces, bank orientation and per-building geometry in exported tiles."""
import math
from scripts.site.node_deps import has_package
import unittest

from scripts.world.build_city_tiles import (Batch, WALL, add_scenery, cross,
                                            prepare_features, road_index)
from scripts.world.glb import GLB
from scripts.world.placement import Clearance
from scripts.world.road_graph import road_tags


def roads(lines, water=()):
    nodes, edges = {}, []
    for i, (a,b,tags) in enumerate(lines):
        for x,z in (a,b):
            nodes[str((x,z))] = dict(x=x, y=4, z=z)
        attrs = road_tags(dict({"highway": "primary", "width": "6"}, **tags))
        edges.append(dict(attrs, a=str(a), b=str(b), way=str(i)))
    tiles, _ = road_index(dict(nodes=nodes, edges=edges, features=list(water)))
    return Clearance(tiles, list(water))


def render(clearance, lod=0, physics=False, bounds=None):
    batch = Batch(bounds=bounds, physics=physics)
    batch.clearance = clearance
    for seg in clearance.segments:
        seg.emit(batch, lod)
    return batch.groups


def building(shape="flat", height=3.2):
    return dict(kind="building", id="r301-0", name="", height=height,
                tags={"roof:shape": shape}, points=[(495,0,10), (495,0,20), (505,0,20), (505,0,10)])


class StreetTests(unittest.TestCase):
    def test_uvs_and_directional_lanes_survive_clipping(self):
        attrs = {"width":"9", "lanes":"3", "lanes:forward":"1", "lanes:backward":"2"}
        c = roads([((490,20), (510,20), attrs)])
        for lod in (0,1):
            for left,right in ((0,500),(500,1000)):
                g = render(c, lod, bounds=(left,0,right,500))
                points, _, uv, *_ = g["Track_Surface_Road_100"]
                self.assertEqual(len(points),len(uv))
                self.assertEqual({u for (x,_,_), (u,v) in zip(points,uv) if x==500 and v==10}, {0,3})
                if not lod:
                    self.assertAlmostEqual(sum(p[2] for p in g["Centre_Line"][0])/len(g["Centre_Line"][0]),
                                           18.5, places=5)
        self.assertNotIn("Centre_Line", render(roads([((0,0),(20,0),dict(attrs,oneway="yes"))])))
        off = render(roads([((0,0),(20,0),dict(attrs,lane_markings="no"))]))
        self.assertFalse(set(off).intersection(("Centre_Line","Edge_Stripe","Lane_Dashes")))

    def test_centre_markings_and_approaches(self):
        for kind in ("residential", "living_street", "service"):
            tags = {"highway":kind}
            self.assertNotIn("Lane_Dashes",render(roads([((0,0),(24,0),tags)])))
            tags["lane_markings"] = "yes"
            self.assertIn("Lane_Dashes",render(roads([((0,0),(24,0),tags)])))
        c = roads([((0,0),(24,0),{})])
        c.segments[0].signals = [0,1]
        bars = render(c)["Zebra_Crossing"][0]
        self.assertTrue(all(z>0 if x<12 else z<0 for x,_,z in bars))
        c.segments[0].signals = []
        c.segments[0].crossings = [(0,{"crossing":"marked"})]
        for name in ("Lane_Dashes","Edge_Stripe"):
            self.assertGreater(min(x for x,_,_ in render(c)[name][0]),1.9)

    def test_sidewalk_tag_and_bridge_clearance(self):
        line = ((0,0),(25,0))
        left = render(roads([(*line,{"sidewalk":"left"})]))
        self.assertTrue(all(z < -3 for _,_,z in left["Sidewalk"][0]))
        self.assertTrue(all(y > 4 for _,y,_ in left["Track_Surface_Kerb"][0]))
        self.assertIn("Kerb_Face", left)
        for value in ("no","separate"):
            self.assertNotIn("Sidewalk", render(roads([(*line,{"sidewalk":value})])))
        bridge = render(roads([(*line, {"bridge":"yes", "layer":"1"})]))
        self.assertIn("Bridge_Deck", bridge)
        self.assertNotIn("Sidewalk", bridge)

    def test_verges_avoid_unconnected_driveways_and_t_junction(self):
        # A service way enters from the right without an intersection node.
        c = roads([((0,0),(20,0),{}), ((10,0),(10,20),{"highway":"service"})])
        near = render(c)
        self.assertTrue(all(z < 0 for _,_,z in near["Sidewalk"][0]))
        self.assertEqual(near["Track_Surface_Kerb"][:2], render(c,physics=True)["Track_Surface_Kerb"][:2])
        c = roads([((0,0),(10,0),{}), ((10,0),(20,0),{}), ((10,0),(10,20),{})])
        for x,_,z in render(c)["Sidewalk"][0]:
            self.assertTrue(abs(x-10)>=3 or abs(z)>=3)

    def test_only_outermost_ring_road_gets_a_riverbank(self):
        water = [dict(kind="water", tags={"water":"river"},
                      points=[(-1,0,40),(80,0,40),(80,0,55),(-1,0,55)])]
        attrs = {"name":"Ring Road", "oneway":"yes"}
        dual = [((0,10),(40,10),attrs), ((40,20),(0,20),attrs)]
        self.assertNotIn("Embankment_Crown",render(roads(dual)))
        near = render(roads(dual, water))
        self.assertTrue(all(z>23 for _,_,z in near["Embankment_Crown"][0]))
        self.assertGreater(max(y for _,y,_ in near["Embankment_Crown"][0]),4.4)
        self.assertLess(min(y for _,y,_ in near["Embankment_Riprap"][0]),4)

    def test_kerbs_never_cross_an_adjacent_segment_of_the_same_way(self):
        # This short inside corner needs a bevel. Its inside verge would lie
        # on the previous asphalt ribbon even though there is no junction.
        c = roads([((0,0),(20,0),{}), ((20,0),(20,2),{})])
        for seg in c.segments:
            seg.edge["way"] = "one-way-id"
        near = render(c)
        for group in ("Track_Surface_Kerb", "Sidewalk"):
            points = near[group][0]
            self.assertTrue(any(x > 23 and z > 0 for x,_,z in points))
            self.assertFalse(any(0 < x < 20 and -3 < z < 3 for x,_,z in points))

    def test_exposed_corner_fill_is_part_of_the_clearance_mask(self):
        c = roads([((0,0),(20,0),{}), ((20,0),(20,2),{})])
        # Beyond both strip end caps but still on paved bevel triangles.
        patch = [(21,4,-1), (21.2,4,-1), (21.2,4,-.8), (21,4,-.8)]
        self.assertFalse(c.clear_road(patch))
        self.assertTrue(c.clear_road([(x+8,y,z) for x,y,z in patch]))

    def test_small_unnamed_roofs_and_walls_have_ranges_in_both_tiles(self):
        for shape in ("flat", "gabled", "hipped", "dome", "pyramidal"):
            source = building(shape)
            prepared = prepare_features([source], dict(invalidPolygons=0,rejectedIds=[]))
            for lod in (0,1,4):
                total = 0
                for x in (0,500):
                    near = Batch((x,0,0),(x,0,x+500,500))
                    collider = Batch((x,0,0),(x,0,x+500,500),physics=True)
                    for batch in (near,collider):
                        add_scenery(batch,prepared,lod)
                        gltf = GLB()
                        batch.flush(gltf)
                        for node in gltf.doc["nodes"]:
                            key = node["name"]
                            if key.startswith("Building_"):
                                continue
                            records = node["extras"]["buildingRanges"]
                            self.assertEqual(records, [dict(id=source["id"], name="", roofShape=shape,
                                height=3.2, firstTriangle=0, triangleCount=len(batch.groups[key][1])//3)])
                    facade = next(k for k in near.groups if k.startswith("Facade_"))
                    self.assertEqual(near.groups[facade][:2],collider.groups[WALL][:2])
                    roof = next(k for k in near.groups if k.startswith("Roof_"))
                    vertices, indices, *_ = near.groups[roof]
                    self.assertAlmostEqual(max(y for _,y,_ in vertices),3.2,5)
                    total += sum(abs(cross(*(vertices[i] for i in indices[n:n+3])))/2
                                 for n in range(0,len(indices),3))
                self.assertAlmostEqual(total,100,places=3)

    @unittest.skipUnless(has_package("three"), "Install Three")
    def test_named_courtyard_never_fills_or_loses_inner_walls(self):
        f = dict(building("gabled"),name="Stadium",
                 holes=[[(497,0,12),(503,0,12),(503,0,18),(497,0,18)]])
        prepared = prepare_features([f],dict(invalidPolygons=0,rejectedIds=[]))
        for lod in (0,1):
            batch = Batch()
            add_scenery(batch,prepared,lod)
            vertices, indices, *_ = batch.groups["Roof_Slab"]
            area = math.fsum(abs(cross(*(vertices[i] for i in indices[j:j+3])))/2
                             for j in range(0,len(indices),3))
            self.assertEqual(area,64)
            records = batch.groups["Roof_Slab"][4]["extras"]["buildingRanges"]
            self.assertEqual(records[0]["name"], "Stadium")
            self.assertEqual(records[0]["roofShape"], "gabled")
            physics = Batch(physics=True)
            add_scenery(physics,prepared,lod)
            self.assertEqual(len(physics.groups[WALL][1]),8*6)


if __name__ == "__main__":
    unittest.main()
