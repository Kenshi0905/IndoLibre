"""Independent checks of the optional Shapely building merge, with no network."""
from array import array
import gzip
from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

try:
    import numpy as np
    import shapely as shp
    if tuple(map(int, shp.__version__.split(".")[:2])) < (2,1):
        raise ImportError()
except ImportError:
    shp = None

from scripts.world.fetch_dem import Elevation, SIDE, VOID
from scripts.world.fetch_buildings import crop, keys
from scripts.world.import_buildings import import_buildings
from scripts.world.projection import BOUNDS, ORIGIN, unproject, project

if shp:
    from scripts.world.merge_buildings import merge, _polygon, _project_xyz
    from scripts.world.build_city_tiles import prepare_features


def footprint(x0, z0, x1, z1):
    return [(x0,0,z0), (x1,0,z0), (x1,0,z1), (x0,0,z1)]


def graph():
    return dict(schema=1, bounds=BOUNDS["cuttack"], origin=ORIGIN, synthetic=False,
                estimatedElevation=False, sha256={"dem":"test","osm":"fixture"},
                sources=["OSM","HGT"], attribution="OSM + DEM", osmCounts={},
                nodes={"a":dict(x=-100,y=0,z=0),"b":dict(x=100,y=0,z=0)},
                edges=[dict(a="a", b="b", way="1", width=8, layer=0, bridge=False)],
                features=[dict(kind="building", id="1", tags={"name":"OSM"}, height=9,
                               name="OSM", points=footprint(0,20,40,60),
                               holes=[footprint(10,30,30,50)]),
                          dict(kind="water", id="2", points=footprint(60,20,100,50))])


def building(key, pts, **props):
    coords = [[lon,lat] for lat,lon,_ in (unproject(*p) for p in pts)]
    return dict(type="Feature", id=key, properties=props,
                geometry=dict(type="Polygon", coordinates=[coords + coords[:1]]))


@unittest.skipUnless(shp, "Numpy and Shapely 2.1 required for external building import")
class BuildingMergeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dem = Elevation.__new__(Elevation)
        cls.dem.values = array("h", [36]) * (SIDE*SIDE)
        cls.dem.sha256 = "test"

    def run_merge(self, features, base=None, **metadata):
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "buildings.geojsonl"
            payload = "".join(json.dumps(f)+"\n" for f in features).encode()
            path.write_bytes(payload)
            meta = dict(provider="microsoft", source="Microsoft Global ML Building Footprints",
                        license="CDLA-Permissive-2.0", bounds=BOUNDS["cuttack"],
                        count=len(features), url="https://example.invalid/footprints",
                        sha256=sha256(payload).hexdigest())
            meta.update(metadata)
            return merge(base or graph(), path, meta, self.dem)

    def test_vector_projection_matches_scalar_with_void_pixels(self):
        lons, lats = np.array([85.82,85.883,85.92]), np.array([20.46,20.4625,20.493])
        idx = int((21-lats[0]) * (SIDE-1)) * SIDE + int((lons[0]-85)*(SIDE-1))
        self.dem.values[idx] = VOID
        self.dem.values[idx+1] = 49
        try:
            x,z,y = _project_xyz(lons,lats,None,dem=self.dem)
            for i, (lat,lon) in enumerate(zip(lats,lons)):
                p = project(lat,lon,self.dem.sample(lat,lon))
                self.assertEqual([round(c,3) for c in p], [x[i],y[i],z[i]])
        finally:
            self.dem.values[idx] = self.dem.values[idx+1] = 36

    def test_offline_microsoft_crop_through_merge_keeps_source_trace(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            bounds = (20.42,85.8,20.515,85.945)
            key, = keys(bounds)
            index = root / "dataset-links.csv"
            index.write_text("Location,QuadKey,Url,Size\n"
                             f"India,{key},https://bfppub.blob.core.windows.net/%24web/{key}.csv.gz,1\n")
            raw = building("fixture",footprint(45,60,60,80),height=8)
            payload = gzip.compress((json.dumps(raw)+"\n").encode())
            (root / f"India-{key}.csv.gz").write_bytes(payload)
            path = root / "cuttack.geojsonl"
            meta = crop(index, root, bounds, path, offline=True)
            data = merge(dict(graph(),bounds=bounds), path, meta, self.dem)
            self.assertEqual(data["features"][-1]["id"],f"ms:{key}:1")
            self.assertEqual(data["features"][-1]["height"],8)
            report = data["buildingMerge"]
            self.assertEqual(report["indexSha256"],sha256(index.read_bytes()).hexdigest())
            self.assertEqual(report["tiles"][0]["sha256"],sha256(payload).hexdigest())
            self.assertEqual(report["externalFootprints"],1)
            meta["tiles"][0]["count"] = 2
            with self.assertRaisesRegex(ValueError,"counts disagree"):
                merge(dict(graph(),bounds=bounds),path,meta,self.dem)

    def test_local_overture_credits_and_attributes_survive_merge(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "original.geojson"
            out = Path(tmp) / "crop.geojsonl"
            row = building("abc",footprint(45,60,60,80),names=dict(primary="College"),
                           roof_shape="gabled",num_floors=4,subtype="education",**{"class":"college"},sources=[
                               dict(dataset="A",license="ODbL-1.0"),
                               dict(dataset="B",license="CC-BY-4.0")])
            path.write_text(json.dumps(row))
            meta = import_buildings(path, "overture", out)
            data = merge(graph(),out,meta,self.dem)
            feature = data["features"][-1]
            self.assertEqual(feature["id"],"ov:abc")
            self.assertEqual(feature["height"],12.8)
            self.assertEqual(feature["name"],"College")
            self.assertEqual(feature["buildingType"],"college")
            self.assertEqual(feature["class"],"college")
            self.assertEqual(feature["subtype"],"education")
            self.assertEqual(feature["roofShape"],"gabled")
            self.assertEqual(data["buildingMerge"]["inputSha256"],sha256(path.read_bytes()).hexdigest())
            self.assertIn("Overture Maps Buildings, A, B",data["attribution"])
            for entry in meta["licenses"]:
                self.assertIn(entry["url"],data["sources"])
                self.assertIn(entry["license"],data["attribution"])

    def test_osm_wins_iou_and_containment_but_courtyard_remains_open(self):
        data = self.run_merge([
            building("duplicate",footprint(0,20,40,60), height=42),
            building("partial",footprint(2,21,9,30)),
            building("courtyard",footprint(14,32,26,46),height=7.25),
            building("inside_water",footprint(70,30,80,40))])
        features = {f["id"]:f for f in data["features"]}
        self.assertEqual(set(features),{"1","2","ms:courtyard"})
        self.assertEqual(features["1"],graph()["features"][0])
        self.assertEqual(features["ms:courtyard"]["height"],7.25)
        audit = data["buildingMerge"]
        self.assertEqual(audit["stats"]["osmDuplicates"],2)
        self.assertEqual(audit["stats"]["waterRejected"],1)
        self.assertEqual(data["buildingRejections"],{"tile_0_0":{"osmDuplicates":2,"waterRejected":1}})
        self.assertEqual(audit["osmFootprints"],1)
        self.assertEqual(audit["mergedFootprints"],2)
        self.assertEqual(data["osmCounts"]["buildingFootprints"],1)
        self.assertIn("Microsoft",data["attribution"])
        self.assertIn("cdla.dev",data["attribution"])
        self.assertEqual(data["sha256"]["buildings"],audit["sha256"])

    def test_higher_confidence_prediction_survives_direct_neighbours_only(self):
        rows = [building(i,footprint(x,70,x+10,80),confidence=q,height=-1)
                for i,x,q in [("one",0,.9),("two",4,.8),("three",8,.7)]]
        for order in [rows,rows[::-1]]:
            data = self.run_merge(order)
            ext = [f for f in data["features"] if f.get("source")]
            self.assertEqual({f["id"] for f in ext},{"ms:one","ms:three"})
            self.assertEqual({f["heightSource"] for f in ext},{"type"})
            self.assertEqual(data["buildingMerge"]["stats"]["providerDuplicates"],1)

    def test_road_encroachment_and_splits_do_not_place_walls_on_asphalt(self):
        data = self.run_merge([
            building("minor",footprint(-80,3,-70,15)),
            building("major",footprint(-40,-10,-30,10)),
            building("crossroad",footprint(-20,-40,-15,40))])
        a = data["buildingMerge"]["stats"]
        self.assertEqual(a["roadTrimmed"],1)
        self.assertEqual(a["roadRejected"],2)
        self.assertEqual(sum(t.get("roadRejected",0) for t in data["buildingRejections"].values()),2)
        poly = data["features"][-1]
        self.assertTrue(poly["roadClipped"])
        self.assertGreater(_polygon(poly).bounds[1],4.)

    def test_repair_both_osm_and_external_self_intersections(self):
        base = graph()
        base["features"][0].pop("holes")
        base["features"][0]["points"] = [(0,0,20),(20,0,40),(20,0,20),(0,0,40)]
        data = self.run_merge([
            building("cross",[(0,0,60),(20,0,80),(20,0,60),(0,0,80)])],base)
        self.assertEqual(data["buildingMerge"]["stats"]["osmRepaired"],1)
        self.assertEqual(data["buildingMerge"]["stats"]["externalRepaired"],1)
        self.assertEqual(data["buildingMerge"]["mergedFootprints"],4)
        audit = dict(invalidPolygons=0,rejectedIds=[])
        ready = prepare_features(data["features"],audit)
        self.assertEqual(audit["invalidPolygons"],0)
        self.assertEqual(len(ready),5)
        self.assertEqual(len({f["id"] for f in ready}),5)

    def test_wgs84_crop_boundary_and_multipolygon_holes(self):
        data = graph()
        data["bounds"] = (20.42,ORIGIN["lon"],20.515,85.945)
        row = building("m",footprint(-10,70,10,80))
        row["geometry"] = dict(type="MultiPolygon",coordinates=[
            row["geometry"]["coordinates"],
            [building("outer",footprint(20,70,40,80))["geometry"]["coordinates"][0],
             building("hole",footprint(25,72,35,78))["geometry"]["coordinates"][0]]])
        result = self.run_merge([row],data)
        pieces = [f for f in result["features"] if f.get("source")]
        self.assertEqual(len(pieces),2)
        self.assertEqual(sum(len(f.get("holes",[])) for f in pieces),1)
        self.assertAlmostEqual(sum(_polygon(f).area for f in pieces),240,delta=.1)

    def test_rejects_truncation_missing_coverage_bad_dem_and_duplicate_source_ids(self):
        row = building("id",footprint(45,60,60,80))
        for override in (dict(sha256="bad"),dict(count=2),dict(bounds=BOUNDS["barabati"])):
            with self.assertRaises(ValueError):
                self.run_merge([row],**override)
        with self.assertRaisesRegex(ValueError,"Conflicting"):
            self.run_merge([row,building("id",footprint(35,90,44,101))])
        base = graph()
        base["sha256"]["dem"] = "wrong"
        with self.assertRaisesRegex(ValueError,"DEM differs"):
            self.run_merge([row],base)


if __name__ == "__main__":
    unittest.main()
