"""Satellite overlays cannot replace the local OSM/Microsoft inventory."""
import unittest

import shapely as shp

from scripts.world.cuttack_layers import choose, estimate, street_studies


def building(x, ident, score=.91):
    return dict(kind='building', id=ident, confidence=score,
                points=[[x,0,0],[x,0,5],[x+5,0,5],[x+5,0,0]],
                heightSource='type', buildingType='yes', height=6.4)


class LayerJoin(unittest.TestCase):
    def test_keep_independent_outlines_and_check_current_obstacles(self):
        base = [building(0,'osm'),dict(building(10,'lake'),kind='water')]
        graph = dict(features=base, nonDrivableWays=[dict(points=[[30,0,-1],[30,0,8]], width=2)])
        roads = shp.STRtree([shp.box(19,-1,21,6)])
        candidates = [building(i,str(i)) for i in (3,11,22,30,40,50)]
        candidates.append(building(40.5,'preferred',.96))
        retained, reasons = choose(graph,candidates,roads)
        self.assertEqual([f['id'] for f in retained],['50','preferred'])
        self.assertEqual(reasons,dict(building=1,water=1,road=1,path=1,sameProvider=1))
        self.assertEqual(graph['features'],base)

    def test_preserve_surveyed_height_and_raw_street_identity(self):
        f = dict(building(0,'772355224'),name='Original',heightSource='building:levels',height=9.6)
        estimate(f,100)
        street_studies(dict(features=[f],edges=[]))
        self.assertEqual((f['height'],f['name']),(9.6,'Original'))
        self.assertEqual(f['streetStudy']['style'],'bazaar')
        self.assertNotIn('Original',str(f['streetStudy']))

    def test_mass_estimates_are_repeatable(self):
        for area in (30,60,110,250,1300):
            f=building(0,'ms:test')
            estimate(f,area)
            self.assertGreaterEqual(f['height'],3.45)
            self.assertEqual(f['heightSource'],'areaEstimate')
            previous = dict(f)
            estimate(f,area)
            self.assertEqual(f,previous)
