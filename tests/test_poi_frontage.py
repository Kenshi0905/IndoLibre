"""Source identity, placement and emitted geometry of the POI atlas."""
import math
import unittest

from scripts.world import city_details, placement, poi_frontage as poi
from scripts.world.build_city_tiles import Batch, prepare_features, road_index
from scripts.world.glb import GLB


def road():
    return road_index(dict(nodes={"a":dict(x=30,y=3,z=0),"b":dict(x=30,y=3,z=100)},
                           edges=[dict(a="a",b="b",width=6,way="71",highway="secondary")]),
                      grade=False)[0]


def source(key,x,z,**tags):
    return dict(id=key,point=[x,0,z],tags=tags)


class PoiFrontage(unittest.TestCase):
    def decode(self,groups):
        result = []
        for (i,j),items in groups.items():
            origin = i*500,0,j*500
            bounds = i*500,j*500,(i+1)*500,(j+1)*500
            for physics,lod in ((True,0),(False,1),(False,0)):
                batch = Batch(origin,bounds,physics)
                batch.ground_height = lambda x,z: 2.4
                poi.emit(batch,items,lod)
                if physics or lod:
                    self.assertFalse(batch.groups)
                    continue
                glb = GLB()
                batch.flush(glb)
                self.assertEqual(len(glb.doc["nodes"]),1)
                node = glb.doc["nodes"][0]
                self.assertEqual(node["name"],"Mapped_POI")
                v,ids,uv,*_ = batch.groups[node["name"]]
                self.assertTrue(all(0<=x<=500 and 0<=z<=500 for x,y,z in v))
                self.assertEqual(len(uv),len(v))
                self.assertTrue(all(0<u<1 and 0<t<1 for u,t in uv))
                n = 0
                for item in node["extras"]["mappedPois"]:
                    self.assertEqual(item["firstTriangle"],n)
                    self.assertGreater(item["triangleCount"],2)
                    # Each range begins with a nondegenerate textured text quad.
                    a,b,c = (v[k] for k in ids[n*3:n*3+3])
                    self.assertGreater(math.dist(a,b),1.)
                    self.assertGreater(math.dist(b,c),.29)
                    n += item["triangleCount"]
                    result.append(item)
                self.assertEqual(n*3,len(ids))
        return result

    def test_mapped_sign_supersedes_only_the_matching_procedural_front(self):
        features = prepare_features([dict(id="44",kind="building",height=6.4,tags={"shop":"books"},
            points=[(9,2,10),(9,2,20),(21,2,20),(21,2,10)])],dict(invalidPolygons=0,rejectedIds=[]))
        site = placement.Clearance(road(),features)
        architecture = city_details.Architecture({},site)
        architecture.style(features[0])
        self.assertIn("_sign",features[0])
        record = source("way/44",14,15,shop="books",name="Books & Stationery")
        groups = poi.prepare({"mappedPois":[record]},site,features,architecture.stats)
        [r] = self.decode(groups)
        self.assertEqual(r["mode"],"frontage")
        self.assertEqual(r["host"],"44")
        self.assertEqual(r["normal"],[1,0])
        self.assertEqual(r["anchor"][0],21)
        self.assertEqual(r["point"],record["point"])
        self.assertEqual(r["label"],record["tags"]["name"])
        self.assertEqual(architecture.stats["fictionalSigns"],0)
        self.assertNotIn("_front",features[0])

    def test_every_source_including_same_coordinate_keeps_a_separate_range(self):
        points = [source("node/1",14,45,shop="tea",name="ଚା"),
                  source("way/1",14,45,amenity="atm"),
                  source("relation/1",14,45,tourism="museum"),
                  source("node/2",14,45,office="lawyer"),
                  source("node/3",14,45,craft="tailor"),
                  source("node/4",14,45,historic="fort")]
        groups = poi.prepare({"mappedPois":points},placement.Clearance(road(),[]),[])
        items = self.decode(groups)
        self.assertEqual({r["id"] for r in items},{p["id"] for p in points})
        self.assertEqual(len({tuple(r["anchor"]) for r in items}),6)
        self.assertEqual(items[0]["mode"],"kiosk")
        self.assertEqual(items[0]["anchor"],[14,2.4,45])
        self.assertEqual(items[0]["label"],"ଚା")
        self.assertIn("ATM",[r["label"] for r in items])
        with self.assertRaisesRegex(ValueError,"Duplicated"):
            poi.prepare({"mappedPois":[points[0]]*2},placement.Clearance({},[]),[])

    def test_road_and_water_clearance_and_tile_seam(self):
        lake = dict(kind="water",points=[(40,0,2),(40,0,8),(48,0,8),(48,0,2)])
        site = placement.Clearance(road(),[lake])
        points = [source("node/55",30,55,shop="pharmacy"),
                  source("node/56",44,5,amenity="school"),
                  source("node/57",-500,0,craft="locksmith")]
        groups = poi.prepare({"mappedPois":points},site,[lake])
        for r in self.decode(groups):
            x,_,z = r["anchor"]
            radius = math.hypot(r["width"]/2,r["depth"])
            self.assertTrue(site.clear_disk(x,z,radius) and site.clear_zones(x,z,radius))
            self.assertGreater(r["offsetM"],0)
            self.assertEqual(r["point"],next(p["point"] for p in points if p["id"]==r["id"]))
