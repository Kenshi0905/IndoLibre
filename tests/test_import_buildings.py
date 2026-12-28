"""Local-only building importer checks. No network, real tiles, or user files."""
import gzip
from hashlib import sha256
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

from scripts.world import import_buildings as importer
from scripts.world.fetch_buildings import BOUNDS, LICENSES


def feature(lon=85.87, lat=20.47, **props):
    ring = [[lon,lat], [lon+.001,lat], [lon+.001,lat+.001], [lon,lat]]
    return dict(type="Feature", properties=props, geometry=dict(type="Polygon",coordinates=[ring]))


def lines(*records):
    return b"".join(json.dumps(f).encode()+b"\n" for f in records)


class ImportBuildingTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.out = self.root / "target.geojsonl"
        self.meta = self.root / "target.geojsonl.meta.json"
        self.no_network = self.enterContext(patch("scripts.world.fetch_buildings.urlopen", side_effect=AssertionError))

    def tearDown(self):
        self.no_network.assert_not_called()

    def ingest(self, name, raw, provider="microsoft", **kwargs):
        path = self.root / name
        path.write_bytes(raw)
        return importer.import_buildings(path,provider,self.out,**kwargs)

    def test_cli_imports_original_tile_and_digests_input_and_output(self):
        raw = gzip.compress(lines(feature(lon=85.96),feature(height=9),feature(lon=85.7595)))
        path = self.root / "India-123311030.csv.gz"
        path.write_bytes(raw)
        url = "https://example.invalid/India/123311030.csv.gz"
        checksum = sha256(raw).hexdigest()
        argv = ["import_buildings.py", "--input", str(path), "--provider", "microsoft",
                "--out", str(self.out), "--source-url", url, "--snapshot", "fixture-date",
                "--expected-sha256", checksum.upper()]
        with patch.object(sys, "argv",argv), patch("builtins.print"):
            importer.main()
        meta = json.loads(self.meta.read_bytes())
        rows = [json.loads(line) for line in self.out.read_bytes().splitlines()]
        self.assertEqual(rows,[dict(feature(height=9),id="123311030:2"),dict(feature(lon=85.7595),id="123311030:3")])
        self.assertEqual(meta["source"],"Microsoft Global ML Building Footprints")
        self.assertEqual(meta["license"],"CDLA-Permissive-2.0")
        self.assertEqual(meta["licenseUrl"],LICENSES[meta["license"]])
        self.assertEqual(meta["inputSha256"],checksum)
        self.assertEqual(meta["sha256"],sha256(self.out.read_bytes()).hexdigest())
        self.assertEqual(meta["snapshot"],"fixture-date")
        self.assertEqual(meta["bounds"],list(BOUNDS["cuttack"]))
        self.assertEqual(meta["tiles"],[dict(quadKey="123311030",location="India",url=url,
                                            sha256=checksum,bytes=len(raw),records=3,count=2)])
        self.assertEqual(path.read_bytes(),raw)

    def test_streams_feature_collections_and_gzip_with_chunk_boundaries_and_unicode(self):
        # The discarded record spans two decoder reads. Quoted punctuation must
        # stay within the property string rather than ending a feature early.
        rows = [feature(lon=85.96,name='"}]\\'*100000), feature(name="କଟକ"),feature(lon=85.81)]
        collection = dict(features=rows,numberReturned=3,type="FeatureCollection",
                          crs=dict(type="name",properties=dict(name="urn:ogc:def:crs:OGC:1.3:CRS84")))
        pretty = json.dumps(collection,ensure_ascii=False,indent=2).encode("utf-8-sig")
        for name, data in [("many.geojson",pretty),("many.geojson.gz",gzip.compress(pretty)),
                           ("many.geojsonl",lines(*rows)), ("many.geojsonl.gz",gzip.compress(lines(*rows)))]:
            with self.subTest(name=name):
                info = self.ingest(name,data,region="barabati")
                self.assertEqual(info["count"],1)
                self.assertEqual(info["bounds"],list(BOUNDS["barabati"]))
                self.assertEqual(info["snapshot"],"unspecified")
                self.assertEqual(json.loads(self.out.read_bytes()),dict(rows[1],id="row:2"))
        self.ingest("one.geojson",json.dumps(rows[1]).encode())
        self.assertEqual(json.loads(self.out.read_bytes())["id"],"row:1")

    def test_overture_normalizes_names_and_tracks_multiple_row_licenses_and_datasets(self):
        sources = [dict(dataset="Dataset one",license="ODbL-1.0",record_id="way/8"),
                   dict(dataset="Dataset two",license_url=LICENSES["CC-BY-4.0"])]
        row = feature(id="stable",sources=json.dumps(sources),roof_shape="gabled",
                      names=dict(primary="Example"),num_floors=3)
        info = self.ingest("one.geojsonl",lines(row),"overture")
        self.assertEqual(info["contributors"],["Dataset one","Dataset two"])
        self.assertEqual(info["licenses"],[dict(license=k,url=LICENSES[k]) for k in ("CC-BY-4.0","ODbL-1.0")])
        self.assertEqual(info["license"],"CC-BY-4.0 AND ODbL-1.0")
        out = json.loads(self.out.read_bytes())
        self.assertEqual(out["id"],"stable")
        self.assertEqual(out["properties"]["sources"],sources)
        self.assertEqual(out["properties"]["name"],"Example")
        self.assertEqual(out["properties"]["roof:shape"],"gabled")

    def test_overture_requires_terms_for_every_retained_source(self):
        unknown = feature(sources=[dict(dataset="A",license="ODbL-1.0"),dict(dataset="B")])
        for raw in [lines(feature()),lines(unknown),lines(feature(license="ODbL-1.0"),feature())]:
            with self.assertRaisesRegex(ValueError,"--license"):
                self.ingest("one.geojsonl",raw,"overture")
        with self.assertRaisesRegex(ValueError,"Unknown license"):
            self.ingest("one.geojsonl",lines(feature()),"overture",licenses=["bogus"])
        info = self.ingest("one.geojsonl",lines(unknown),"overture",licenses=["CDLA-Permissive-2.0","ODbL-1.0"])
        self.assertEqual(info["license"],"CDLA-Permissive-2.0 AND ODbL-1.0")

    def test_malformed_or_truncated_data_does_not_replace_last_valid_crop(self):
        self.ingest("valid.geojsonl",lines(feature()))
        previous = self.out.read_bytes(),self.meta.read_bytes()
        data = lines(feature())
        collection = json.dumps(dict(type="FeatureCollection",features=[feature()])).encode()
        invalid = [
            ("partial.csv.gz",gzip.compress(data)[:-2]),
            ("partial.geojsonl",data+b"{"),
            ("partial.geojson",collection[:-2]),
            ("trailing.geojson",collection+b" garbage"),
            ("mismatch.geojson",collection[:-1]+b',"numberReturned": 4}'),
            ("trailing-comma.geojson",collection[:-2]+b",]}"),
            ("wrong-crs.geojson",collection[:-1]+b',"crs":"EPSG:3857"}'),
            ("outside.geojsonl",lines(feature(lon=85.96))),
            ("mixed.geojsonl",lines(feature(),feature(181.0))),
            ("non-finite.geojsonl",lines(feature(float("nan")))),
            ("dup.geojsonl",lines(feature(id="a"),feature(id="a"))),
            ("wrong-tile-123311022.csv.gz",gzip.compress(data)),
        ]
        for name, raw in invalid:
            with self.subTest(name=name), self.assertRaises((ValueError,EOFError)):
                self.ingest(name,raw)
            self.assertEqual((self.out.read_bytes(),self.meta.read_bytes()),previous)
        with self.assertRaisesRegex(ValueError,"SHA-256 mismatch"):
            self.ingest("digest.geojsonl",data,expected_sha256="bad")
        with self.assertRaisesRegex(ValueError,"separate"):
            importer.import_buildings(self.out,"microsoft",self.out)
        with self.assertRaisesRegex(ValueError,"HTTPS"):
            self.ingest("bad-url.geojsonl",data,source_url="file:///secret")
        self.assertEqual((self.out.read_bytes(),self.meta.read_bytes()),previous)
        self.assertFalse(any(p.name.startswith("tmp") for p in self.root.iterdir()))

    def test_overture_parquet_wkb_batches_and_declared_crs(self):
        try:
            from shapely.geometry import shape
        except ImportError:
            self.skipTest("WKB conversion requires shapely")
        row = dict(id="ovt-1",geometry=shape(feature()["geometry"]).wkb,
                   sources=[dict(dataset="Source",license="ODbL-1.0")],height=8.1)
        geo = dict(primary_column="geometry",columns=dict(geometry=dict(encoding="WKB",
                   crs=dict(id=dict(authority="OGC",code="CRS84")))))
        path = self.root / "in.parquet"
        try:
            import pyarrow as pa
            import pyarrow.parquet as pq
        except ImportError:
            # Exercise WKB, Overture normalization and batch handling even on
            # machines with just the core building merge dependencies.
            file = MagicMock()
            file.__enter__.return_value = file
            file.metadata.num_rows = 1
            file.iter_batches.return_value = [SimpleNamespace(to_pylist=lambda:[row.copy()])]
            pq = SimpleNamespace(ParquetFile=lambda _:file)
            self.enterContext(patch.dict(sys.modules,{"pyarrow":SimpleNamespace(parquet=pq),
                                                       "pyarrow.parquet":pq}))
            def write():
                path.write_bytes(b"mocked reading layer")
                file.schema_arrow = SimpleNamespace(metadata={b"geo":json.dumps(geo).encode()},names=list(row))
        else:
            def write():
                table = pa.Table.from_pylist([row]).replace_schema_metadata({b"geo":json.dumps(geo).encode()})
                pq.write_table(table,path)
        write()
        info = importer.import_buildings(path,"overture",self.out)
        self.assertEqual(info["contributors"],["Source"])
        result = json.loads(self.out.read_bytes())
        self.assertEqual(result["id"],"ovt-1")
        self.assertEqual(result["geometry"],feature()["geometry"])
        self.assertEqual(result["properties"]["height"],8.1)
        geo["columns"]["geometry"]["crs"] = "EPSG:3857"
        write()
        with self.assertRaisesRegex(ValueError,"WGS84"):
            importer.import_buildings(path,"overture",self.out)


if __name__ == "__main__":
    unittest.main()
