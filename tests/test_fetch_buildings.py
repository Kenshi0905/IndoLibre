"""Offline tests for the Microsoft CSV index, gzip tiles, and cropped sidecar."""
import gzip
from hashlib import sha256
from http.client import IncompleteRead
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import zlib

from scripts.world import fetch_buildings as fetch


KEY = "123311030"
BOUNDS = (20.42,85.8,20.515,85.945)  # single-quadkey fixture
URL = f"https://bfppub.blob.core.windows.net/%24web/{fetch.SNAPSHOT}/India/{KEY}.csv.gz"
HEADER = "Location,QuadKey,Url,Size\r\n"
CATALOG = (HEADER + f"India,{KEY},{URL},71MB\r\n").encode("utf-8-sig")


def ring(lon=85.87, lat=20.47):
    return [[lon, lat], [lon+.001, lat], [lon+.001, lat+.001], [lon, lat]]


def feature(*rings):
    return dict(type="Feature", properties=dict(height=5.5, confidence=.8),
                geometry=dict(type="Polygon", coordinates=list(rings or [ring()])))


def tile(*features):
    return gzip.compress(b"".join(json.dumps(f).encode() + b"\n" for f in features), mtime=0)


class Response(BytesIO):
    def __init__(self, data, *, url=URL, status=200, length=None):
        super().__init__(data)
        self.url = url
        self.status = status
        self.headers = {"Content-Length":str(length if length is not None else len(data))}

    def geturl(self):
        return self.url


class FetchBuildingTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        self.cache = root / "cache"
        self.cache.mkdir()
        self.index = self.cache / "dataset-links.csv"
        self.index.write_bytes(CATALOG)
        self.src = self.cache / f"India-{KEY}.csv.gz"
        self.out = root / "cuttack.geojsonl"
        self.meta = root / "cuttack.geojsonl.meta.json"
        self.open = self.enterContext(patch.object(fetch, "urlopen", side_effect=AssertionError("network")))
        self.sleep = self.enterContext(patch.object(fetch.time, "sleep"))
        self.enterContext(patch("builtins.print"))

    def crop(self, offline=True, bounds=BOUNDS):
        return fetch.crop(self.index, self.cache, bounds, self.out, offline=offline)

    def assert_clean(self):
        self.assertEqual(list(self.cache.glob("*.part")), [])
        self.assertTrue(set(self.out.parent.iterdir()) <= {self.out, self.meta, self.cache})

    def test_zoom9_quadkeys_and_catalogue(self):
        self.assertEqual(list(fetch.keys(BOUNDS)), [KEY])
        self.assertEqual(list(fetch.keys(fetch.BOUNDS["cuttack"])), ["123311021",KEY])
        self.assertEqual(list(fetch.keys(fetch.BOUNDS["barabati"])), [KEY])
        self.assertEqual(list(fetch.keys(fetch.BOUNDS["bhubaneswar"])), ["123311021", KEY])
        for bounds in [(20,85,19,86), (20,85,22,80), (20,85,100,86)]:
            with self.assertRaises(ValueError):
                list(fetch.keys(bounds))
        self.assertEqual(fetch.lookup(self.index, BOUNDS), [(KEY, URL)])
        legacy = f"https://minedbuildings.z5.web.core.windows.net/global-buildings/India/{KEY}.csv.gz"
        self.index.write_text(" Location , QuadKey , URL , Size\n"
                              f"Other,{KEY},https://example.invalid,1\n"
                              f" INDIA , {KEY} , {legacy} ,42\n"
                              f"India,{KEY},{legacy},42\n")
        self.assertEqual(fetch.lookup(self.index, BOUNDS), [(KEY,legacy)])

    def test_published_cuttack_blob_path_survives_catalogue_request_and_sidecar(self):
        # The 2026-11-12 catalogue points to Azure's static-site host and
        # partitions within global-buildings.geojsonl, unlike the index URL.
        path = ("/2026-11-12/global-buildings.geojsonl/RegionName=India/quadkey=123311030/"
                "part-00044-4b4e6876-7466-49a9-940f-834dab87ccde.c000.csv.gz")
        url = "https://bfppub.z5.web.core.windows.net" + path
        self.index.write_text("Location,QuadKey,Url,Size,UploadDate\n"
                              f"India,123311030,{url},12.5MB,2026-11-12\n", encoding="utf-8")
        for region in (BOUNDS, fetch.BOUNDS["barabati"]):
            self.assertEqual(fetch.lookup(self.index,region), [(KEY,url)])
        # The published records can omit both model estimates as JSON null.
        row = feature()
        row["properties"] = {"height":None, "confidence":None}
        self.open.side_effect = [Response(tile(row), url=url)]
        info = self.crop(offline=False)
        self.open.assert_called_once()
        request = self.open.call_args.args[0]
        self.assertEqual(request.full_url, url)
        self.assertEqual(request.selector, path)
        self.assertEqual(info["tiles"][0]["url"], url)
        self.assertEqual(info["tiles"][0]["quadKey"], KEY)
        self.assertEqual(json.loads(self.out.read_bytes()), dict(row,id=f"{KEY}:1"))
        self.assertEqual(self.crop(), info)

    def test_missing_conflicting_and_malformed_catalogues_fail_closed(self):
        for data in [
            "", "<html>unavailable</html>",
            HEADER + f"India,123311021,{URL},1\n",
            HEADER + f"Other,{KEY},{URL},1\n",
            HEADER + f"India,{KEY},,1\n",
            f"Location,QuadKey,Size\nIndia,{KEY},1\n",
            f"Location,Key,Url,Size\nIndia,{KEY},{URL},1\n",
            HEADER + f"India,{KEY},{URL},1\nIndia,{KEY},{URL}?different,1\n",
        ]:
            with self.subTest(data=data):
                self.index.write_text(data)
                with self.assertRaises(ValueError):
                    self.crop()
                self.assertFalse(self.out.exists())
        self.open.assert_not_called()
        self.assert_clean()

    def test_untrusted_urls_and_redirects_rejected(self):
        for url in [URL.replace("https:", "http:"), URL.replace(".net/", ".net.evil.invalid/"),
                    URL.replace("https://", "https://user:pass@"), URL.replace(".net/", ".net:81/")]:
            with self.subTest(url=url), self.assertRaises(ValueError):
                fetch.download(url, self.src)
        self.open.assert_not_called()
        self.open.side_effect = [Response(tile(feature()), url="https://example.invalid/other")]
        with self.assertRaises(ValueError):
            self.crop(offline=False)
        self.assertFalse(self.src.exists())
        self.assert_clean()

    def test_preserves_boundary_crossings_multipolygons_holes_provenance_and_hashes(self):
        outside = ring(85.95)
        crossing = feature(ring(85.7995))
        multi = feature()
        multi["geometry"] = dict(type="MultiPolygon", coordinates=[
            [outside], [ring(), [[85.8702,20.4701],[85.8705,20.4701],[85.8703,20.4702],[85.8702,20.4701]]]])
        raw = tile(feature(outside), crossing, multi)
        self.src.write_bytes(raw)
        info = self.crop()
        payload = self.out.read_bytes()
        rows = [json.loads(row) for row in payload.splitlines()]
        self.assertEqual(rows, [dict(crossing,id=f"{KEY}:2"),dict(multi,id=f"{KEY}:3")])
        self.assertEqual(info, json.loads(self.meta.read_bytes()))
        self.assertEqual(info["provider"], "microsoft")
        self.assertEqual(info["license"], "CDLA-Permissive-2.0")
        self.assertEqual(info["bounds"], list(BOUNDS))
        self.assertEqual(info["url"], fetch.INDEX)
        self.assertEqual(info["count"], 2)
        self.assertEqual(info["sha256"], sha256(payload).hexdigest())
        self.assertEqual(info["indexSha256"], sha256(CATALOG).hexdigest())
        self.assertEqual(info["tiles"], [dict(location="India", quadKey=KEY, url=URL,
                                              sha256=sha256(raw).hexdigest(), bytes=len(raw),
                                              records=3, count=2)])
        self.assertEqual(self.crop(offline=False), info)
        self.open.assert_not_called()
        self.assert_clean()

    def test_offline_missing_empty_invalid_and_truncated_inputs_keep_old_output(self):
        self.out.write_bytes(b"prior crop")
        self.meta.write_bytes(b"prior sidecar")
        with self.assertRaises(FileNotFoundError):
            self.crop()
        malformed = [None, {}, dict(type="Feature",geometry=None),
                     dict(type="Feature",geometry=dict(type="Point",coordinates=[85,20])),
                     dict(type="Feature",geometry=dict(type="MultiPolygon",coordinates=[])),
                     feature([]), feature([[85.,20.]]*2), feature(ring(),ring(float("nan"))),
                     feature(ring(181.))]
        for raw in [tile(), tile(feature(ring(85.95))), tile(feature())[:-3], b"not gzip",
                    gzip.compress(b"{\n"), *(tile(feature(),f) for f in malformed)]:
            with self.subTest(raw=raw), self.assertRaises((ValueError, EOFError, gzip.BadGzipFile)):
                self.src.write_bytes(raw)
                self.crop()
            self.assertEqual(self.out.read_bytes(), b"prior crop")
            self.assertEqual(self.meta.read_bytes(), b"prior sidecar")
        self.open.assert_not_called()
        self.assert_clean()

    def test_transient_transport_and_catalogue_failures_retry_before_publication(self):
        self.index.unlink()
        valid = tile(feature())
        self.open.side_effect = [
            Response(b"invalid",url=fetch.INDEX), Response(CATALOG,url=fetch.INDEX),
            IncompleteRead(b"partial",10), Response(valid, status=206),
            Response(valid, length=len(valid)+1), Response(valid)]
        self.assertEqual(self.crop(offline=False)["count"],1)
        self.assertEqual([c.args[0].full_url for c in self.open.call_args_list],
                         [fetch.INDEX]*2 + [URL]*4)
        self.assertEqual([c.args[0] for c in self.sleep.call_args_list], [1,1,2,4])
        self.assertEqual(self.src.read_bytes(), valid)
        self.assertEqual(self.index.read_bytes(), CATALOG)
        self.assert_clean()

    def test_corrupt_cache_and_gzip_retry_keep_prior_tile_without_duplicate_rows(self):
        west = "123311021"
        bounds = (20.23,85.75,20.515,85.945)
        self.index.write_bytes(CATALOG + f"India,{west},{URL.replace(KEY, west)},1\n".encode())
        (self.cache / f"India-{west}.csv.gz").write_bytes(tile(feature(ring(85.76,20.31))))
        valid = tile(feature())
        self.src.write_bytes(valid[:-4])
        crc = bytearray(valid)
        crc[-8] ^= 1
        self.open.side_effect = [Response(valid[:-4]), Response(crc), zlib.error(), Response(valid)]
        info = self.crop(offline=False, bounds=bounds)
        self.assertEqual(info["count"],2)
        self.assertEqual([json.loads(line)["id"] for line in self.out.read_bytes().splitlines()],
                         [f"{west}:1",f"{KEY}:1"])
        self.assertEqual(self.src.read_bytes(), valid)
        self.assertEqual(self.open.call_count,4)
        self.assert_clean()

    def test_persistent_corruption_keeps_cache_and_does_not_publish_partial_data(self):
        self.src.write_bytes(b"previous")
        self.open.side_effect = [Response(tile(feature())[:-1]) for _ in range(4)]
        with self.assertRaises(EOFError):
            self.crop(offline=False)
        self.assertEqual(self.open.call_count,4)
        self.assertEqual(self.src.read_bytes(), b"previous")
        self.assertFalse(self.out.exists())
        self.assertFalse(self.meta.exists())
        self.assert_clean()

    def test_failed_final_rename_rolls_back_sidecar(self):
        self.src.write_bytes(tile(feature()))
        replace = Path.replace
        def locked(path, target):
            if target == self.out:
                raise PermissionError("locked")
            return replace(path, target)
        for exists in (False, True):
            if exists:
                self.out.write_bytes(b"prior crop")
                self.meta.write_bytes(b"prior sidecar")
            with patch.object(Path, "replace", locked), self.assertRaises(PermissionError):
                self.crop()
            self.assertEqual(self.out.exists(), exists)
            self.assertEqual(self.meta.exists(), exists)
            if exists:
                self.assertEqual(self.out.read_bytes(), b"prior crop")
                self.assertEqual(self.meta.read_bytes(), b"prior sidecar")
            self.assert_clean()


if __name__ == "__main__":
    unittest.main()
