"""Near-only street detail must preserve placement, ownership and clearances."""
import unittest

from scripts.world import city_details, street_utilities
from scripts.world.build_city_tiles import Batch, add_scenery, prepare_features, road_index
from scripts.world.glb import GLB
from scripts.world.placement import Clearance


def streets(*roads):
    nodes,edges = {},[]
    for i,(a,b) in enumerate(roads):
        u,v = str(i*2),str(i*2+1)
        for k,(x,z) in ((u,a),(v,b)):
            nodes[k] = dict(x=x,y=1,z=z)
        edges.append(dict(a=u,b=v,way=str(i),highway="secondary",width=6))
    return road_index(dict(nodes=nodes,edges=edges),grade=False)[0]


class StreetDetails(unittest.TestCase):
    def test_sign_owned_by_backing_panel_across_seam(self):
        # Lettering sits 4 cm proud of the backing, just over the tile line.
        f = dict(height=4,_front=(-.10,5,1,0,1.6,True,False,1.),_sign="BOOKS")
        labels = []
        for x in (-500,0):
            batch = Batch((x,0,0),(x,0,x+500,500))
            city_details.frontage(batch,f,0,1)
            glb = GLB()
            batch.flush(glb)
            for n in glb.doc["nodes"]:
                labels.extend(n.get("extras",{}).get("shopSigns",[]))
        self.assertEqual(len(labels),1)
        x,y,z,nx,nz,width,label = labels[0]
        self.assertAlmostEqual(x,.03)
        self.assertLess(y+.24,4)
        self.assertEqual((z,nx,nz,label),(5,1,0,"BOOKS"))
        self.assertAlmostEqual(width,3.08)

    def test_real_name_excluded_even_on_accidental_collision(self):
        tags = {"shop":"books","brand":"Named","name":"Real"}
        label = city_details.fictional_sign(82,tags,set())
        self.assertEqual(label,city_details.fictional_sign(82,{"shop":"books"},set()))
        self.assertNotEqual(label,city_details.fictional_sign(82,tags,{label.casefold()}))
        for seed in range(256):
            text = city_details.fictional_sign(seed,{"shop":"Private Company"},set())
            self.assertNotIn("Private",text)
            self.assertLessEqual(len(text),25)

    def test_fictional_name_and_contained_category_in_near_visual_only(self):
        graph = dict(pointsOfInterest=[
            dict(id="n1",point=(1,0,6),tags={"shop":"books"},name="Outside"),
            dict(id="n2",point=(-2,0,6),tags={"shop":"books"},name="Inside")])
        source = dict(kind="building",id="w2",height=6.4,tags={"building:colour":"green"},
                      points=[(-10,0,3),(-10,0,13),(0,0,13),(0,0,3)])
        features = prepare_features([source],dict(invalidPolygons=0,rejectedIds=[]))
        lookup = city_details.Architecture(graph, Clearance(streets(((8,0),(8,50))),features))
        lookup.style(features[0])
        self.assertEqual(lookup.stats["fictionalSigns"],1)
        self.assertEqual(features[0]["_style"],3)
        for lod,physics in ((0,False),(1,False),(0,True)):
            batch = Batch(physics=physics)
            add_scenery(batch,features,lod)
            if lod or physics:
                self.assertNotIn("Building_Sign_Trim",batch.groups)
            else:
                signs = batch.groups["Building_Sign_Trim"][4]["extras"]["shopSigns"]
                self.assertEqual(len(signs),1)
                self.assertTrue(signs[0][-1].endswith(" Books"))
                self.assertNotIn(signs[0][-1],("Inside","Outside"))
                self.assertAlmostEqual(signs[0][1],1.12+2.835)

    def test_inferred_distribution_shares_posts_and_skips_unconnected_crossing(self):
        axis = ((0,0),(100,0))
        site = Clearance(streets(axis),[])
        pieces = list(street_utilities.spans({"synthetic":False},site))
        self.assertEqual(site.counts["utilityPoles"],3)
        self.assertEqual(site.counts["inferredPowerSpans"],2)
        self.assertEqual(site.counts["mappedPowerSpans"],0)
        self.assertEqual(len(pieces),2)
        batch = Batch()
        add_scenery(batch,pieces,0)
        self.assertEqual(set(batch.groups),{"Prop_PowerWire","Prop_PowerPole"})
        for positions,*_ in batch.groups.values():
            self.assertTrue(all(abs(z)>4.6 for x,y,z in positions))
        for lod,physics in ((1,False),(0,True)):
            batch = Batch(physics=physics)
            add_scenery(batch,pieces,lod)
            self.assertFalse(batch.groups)
        # At x=28 a transverse lane has no shared road node with the main
        # way. Both poles would fit, but the span crosses its shoulder.
        site = Clearance(streets(axis,((28,-20),(28,20))),[])
        pieces = list(street_utilities.spans({"synthetic":False},site))
        self.assertEqual(len(pieces),1)
        self.assertGreater(pieces[0]["points"][0][0],28)

    def test_transmission_towers_are_not_short_street_poles(self):
        line = dict(id="w",tags={"power":"line"},points=[(1,0,0),(31,0,0)])
        site = Clearance({},[])
        self.assertFalse(list(street_utilities.spans({"powerLines":[line]},site)))
        line["tags"]["power"] = "minor_line"
        self.assertEqual(len(list(street_utilities.spans({"powerLines":[line]},site))),1)
        self.assertEqual(site.counts["mappedPowerSpans"],1)
