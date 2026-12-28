"""Tall power conductors are independent of inferred roadside distribution."""
import unittest

from scripts.world import placement, street_utilities
from scripts.world.build_city_tiles import Batch, add_scenery, road_index


def graph():
    return dict(powerLines=[dict(id="w3",tags={"power":"line"},
                                points=[(-180,0,2),(0,0,2),(210,0,2)])])


def bridge_at(x):
    return road_index(dict(nodes={"a":dict(x=x,y=19,z=-40),"b":dict(x=x,y=22,z=40)},
                           edges=[dict(a="a",b="b",way="w1",highway="secondary",width=7,
                                       layer=1,bridge=True)]),grade=False)[0]


def block(kind,x,height=0):
    return dict(kind=kind,points=[(x+u,2,z) for u,z in ((-7,-6),(7,-6),(7,9),(-7,9))],height=height)


class HighVoltage(unittest.TestCase):
    def test_skip_pylons_on_water_bridge_building_or_reserved_prop(self):
        for site in [placement.Clearance(bridge_at(0),[]),
                     placement.Clearance({},[block("water",0)]),
                     placement.Clearance({},[block("building",0,5)])]:
            self.assertFalse(list(street_utilities.spans(graph(),site)))
        site = placement.Clearance({},[])
        site.reserve(0,4,1)
        self.assertFalse(list(street_utilities.spans(graph(),site)))

    def test_shared_tower_sag_and_bridge_and_roof_clearance(self):
        site = placement.Clearance(bridge_at(-90),[block("building",105,27)])
        lines = list(street_utilities.spans(graph(),site))
        self.assertEqual(site.counts["transmissionTowers"],3)
        self.assertEqual(site.counts["mappedTransmissionSpans"],2)
        self.assertEqual(site.counts["utilityPoles"],0)
        self.assertFalse(site.vacant(0,2,1))
        for lod, collider in ((1,False),(0,True)):
            batch = Batch(physics=collider)
            add_scenery(batch,lines,lod)
            self.assertFalse(batch.groups)
        batch = Batch()
        add_scenery(batch,lines,0)
        self.assertEqual(set(batch.groups),{"Prop_TransmissionTower","Transmission_Conductor"})
        wires = batch.groups["Transmission_Conductor"][0]
        left = min(y for x,y,z in wires if x<0)
        right = min(y for x,y,z in wires if x>0)
        self.assertGreater(left,22+6)
        self.assertGreater(right,29+6)
        self.assertLess(right,min(y for x,y,z in wires if x==210))
