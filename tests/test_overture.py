"""Offline contract tests for the six-layer download, inventory and PBF overlay."""
from array import array
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from scripts.world.fetch_dem import Elevation, SIDE
from scripts.world.projection import BOUNDS, ORIGIN
try:
    from scripts.world import overture
except ImportError:
    overture = None


def row(key, geometry, **props):
    return dict(type="Feature", id=key, geometry=geometry, properties=props)


def area(x):
    lon = 85.86+x*.001
    return dict(type="Polygon", coordinates=[[
        [lon,20.47], [lon+.0005,20.47], [lon+.0005,20.4705], [lon,20.4705], [lon,20.47]]])


def sample(layer):
    src = [{"dataset":"OpenStreetMap","record_id":"w9@5"}]
    road = dict(type="LineString",coordinates=[[85.86,20.47],[85.865,20.47]])
    location = dict(type="Point",coordinates=[85.8601,20.4701])
    properties = dict(taxonomy={"primary":"coffee_shop"}, names={"primary":"Coffee"})
    return {
        "building":[row("b",area(0),sources=src,subtype="commercial",height=8)],
        "segment":[row("s",road,sources=src,subtype="road"), row("s2",road,subtype="road")],
        "water":[row("w",area(1),sources=src,subtype="river")],
        "land_use":[row("u",area(2),subtype="park"), row("u2",area(1),subtype="park")],
        "land_cover":[row("c",area(3),subtype="forest"),row("c2",area(4),subtype="urban")],
        "place":[row("p",location,sources=[{"dataset":"Meta"}],**properties),
                 row("p2",location,sources=[{"dataset":"Foursquare"}],**properties)]
    }[layer]


@unittest.skipUnless(overture, "Numpy and Shapely required")
class OvertureTests(unittest.TestCase):
    def setUp(self):
        self.base = Path(self.enterContext(TemporaryDirectory()))
        self.calls = []
        self.version = "2026-11-18.0"
        self.enterContext(patch.object(overture.shutil, "which", return_value="uvx"))
        self.enterContext(patch.object(overture.subprocess, "check_output", return_value=self.version))
        self.enterContext(patch.object(overture.subprocess, "run", side_effect=self.write))

    def write(self, command, **kwargs):
        self.assertEqual(command[:3], ["uvx", "overturemaps", "download"])
        self.assertIn("--bbox=85.76,20.35,85.955,20.52", command)
        name = next(k.removeprefix("--type=") for k in command if k.startswith("--type="))
        self.calls.append(name)
        Path(command[-1]).write_text(json.dumps(dict(type="FeatureCollection",features=sample(name))))

    def test_crop_land_use_source_matching_and_exclusions(self):
        folder = overture.fetch(self.base,"geojson")
        crop = self.base / "crop.geojsonl"
        metadata = overture.crop(folder,crop)
        self.assertEqual(metadata["snapshot"],self.version)
        self.assertEqual(metadata["count"],1)
        self.assertIn("ODbL-1.0",metadata["license"])
        dem = Elevation.__new__(Elevation)
        dem.values = array("h",[36])*(SIDE*SIDE)
        dem.sha256 = "d"*64
        graph = dict(bounds=BOUNDS["barabati"], origin=ORIGIN, sha256={"dem":dem.sha256}, synthetic=False,
                     estimatedElevation=False, roadWayTags={"9":{"highway":"residential"}},
                     urbanParcels=[], exclusionZones=[], features=[], pointsOfInterest=[],
                     attribution="OSM",sources=[],edges=[])
        overture.enrich(graph,folder,dem)
        extra = graph["overture"]
        self.assertEqual(extra["added"], {"greenPolygons":2, "waterFeatures":1})
        self.assertEqual(extra["layers"]["land_use"]["covered"],1)
        self.assertEqual(graph["exclusionZones"][0]["tags"], {"landuse":"urban"})
        self.assertEqual(graph["overtureRoadMatches"]["9"][0]["id"],"s")
        self.assertEqual(graph["unmatchedOvertureRoads"], ["s2"])
        self.assertEqual(graph["edges"], [])
        poi, = graph["pointsOfInterest"]
        self.assertEqual(poi["tags"], {"amenity":"cafe"})
        self.assertEqual(poi["name"], "Coffee")
        self.assertIn("ESA WorldCover",graph["attribution"])
        self.assertEqual(self.calls, list(overture.LAYERS))

    def test_interrupted_release_resumes_verified_layers_only(self):
        def fail(command, **kwargs):
            if "--type=water" in command:
                raise subprocess.CalledProcessError(1,command)
            self.write(command,**kwargs)
        with patch.object(overture.subprocess,"run",side_effect=fail):
            with self.assertRaises(subprocess.CalledProcessError):
                overture.fetch(self.base,"geojson")
        folder = self.base / self.version
        with self.assertRaisesRegex(ValueError,"Incomplete"):
            overture.verify(folder)
        overture.fetch(self.base,"geojson")
        self.assertEqual(self.calls, list(overture.LAYERS))
        (folder/"water.geojson").write_text("truncated")
        with self.assertRaisesRegex(ValueError,"water"):
            overture.verify(folder)
        overture.fetch(self.base,"geojson")
        self.assertEqual(self.calls, [*overture.LAYERS, "water"])
        overture.verify(folder)

    def test_changing_release_cannot_mix_files(self):
        with patch.object(overture.subprocess, "check_output", side_effect=[self.version, "2026-11-18.1"]):
            with self.assertRaisesRegex(ValueError,"Release changed"):
                overture.fetch(self.base,"geojson")
        self.assertFalse((self.base/self.version/"inventory.json").exists())
