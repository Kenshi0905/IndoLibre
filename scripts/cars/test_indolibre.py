"""Offline, dependency-free checks for both procedural profiles."""
import json
import tempfile
import unittest
from pathlib import Path

from build_indolibre import CARS, generate_bank, make_glb, read_glb, validate
from register_indolibre import register


class CarTests(unittest.TestCase):
    def test_reproducible_bodies_and_rig(self):
        with tempfile.TemporaryDirectory() as folder:
            for car in CARS:
                with self.subTest(id=car.id):
                    path = Path(folder)/(car.id + ".glb")
                    make_glb(car).write(path)
                    first = path.read_bytes()
                    make_glb(car).write(path)
                    self.assertEqual(first, path.read_bytes())
                    doc = read_glb(path)
                    validate(doc,car)
                    self.assertEqual(doc["nodes"][0]["extras"]["license"],"CC0-1.0")
                    for n in doc["nodes"]:
                        if n["name"] == "WHEEL_RF_RIM":
                            n["name"] = "bad_rim"
                    with self.assertRaisesRegex(ValueError,"WHEEL_RF_RIM"):
                        validate(doc,car)

    def test_wrong_car_and_external_assets(self):
        doc = make_glb(CARS[0]).doc
        with self.assertRaises(ValueError):
            validate(doc,CARS[1])
        doc["images"] = [{"uri":"elsewhere.png"}]
        with self.assertRaisesRegex(ValueError,"embedded"):
            validate(doc,CARS[0])

    def test_ogg_or_pcm_loop_banks(self):
        with tempfile.TemporaryDirectory() as folder:
            for car in CARS:
                target = Path(folder)/car.id
                generate_bank(car,target)
                bank = json.loads((target/"manifest.json").read_text())
                self.assertEqual(bank["sampleRate"],48000)
                for view in ("int","ext"):
                    for layer in ("on","off"):
                        clips = [e for e in bank["engine"][view] if e["layer"]==layer]
                        self.assertEqual(len(clips),4)
                        rpms = [e["rpm"] for e in clips]
                        self.assertEqual(rpms,sorted(rpms))
                        self.assertLessEqual(rpms[0],car.idle)
                        self.assertGreaterEqual(rpms[-1],car.limiter)
                        for clip in clips:
                            data = (target/clip["file"]).read_bytes()
                            self.assertIn(data[:4],(b"OggS",b"RIFF"))
                            self.assertGreater(len(data),512)
                            self.assertTrue(.05 <= clip["rms"] <= .35)

    def test_registration_preserves_track_ids(self):
        with tempfile.TemporaryDirectory() as folder:
            lib = Path(folder)/"src/lib"
            (lib/"cars").mkdir(parents=True)
            hosted, names, registry = (lib/p for p in ("hosted-content.ts","cars/car-names.ts","cars/car-registry.ts"))
            hosted.write_text('REPO_CAR_IDS = new Set(["other"]);\nREPO_TRACK_IDS = new Set(["a"]);')
            names.write_text('title: "LC-GT3", preview: true }')
            registry.write_text('skins: LIANA_SKINS,\nskins: LC_GT3_SKINS,\n'
                                "The 3D model isn't his: it comes from a 2015 conversion that doesn't name its author.\n"
                                'title: "LC-GT3",\n      author: "LibreCorsa",')
            register(folder)
            once = [p.read_bytes() for p in (hosted,names,registry)]
            register(folder)
            self.assertEqual(once,[p.read_bytes() for p in (hosted,names,registry)])
            self.assertIn('new Set(["other", "liana", "lc-gt3"])',hosted.read_text())
            self.assertIn('REPO_TRACK_IDS = new Set(["a"]);',hosted.read_text())
            self.assertNotIn("preview: true",names.read_text())


if __name__ == "__main__":
    unittest.main()
