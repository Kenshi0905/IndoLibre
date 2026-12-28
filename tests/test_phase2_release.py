"""Transactional release behavior for the local Cuttack installer."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from scripts.site import phase2


class InstallationTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        root = patch.object(phase2,"ROOT",self.root)
        root.start()
        self.addCleanup(root.stop)
        self.stage = self.root/"data/phase2/runs/test"
        self.stage.mkdir(parents=True)
        self.before = self.root/"public/world/cuttack"
        self.before.mkdir(parents=True)
        (self.before/"old").write_text("original")
        self.candidate = self.stage/"world/cuttack"
        self.candidate.mkdir(parents=True)
        (self.candidate/"new").write_text("candidate")
        self.export = self.root/"dist"
        self.export.mkdir()
        (self.export/"index.html").write_text("old game")
        self.changes = [(self.candidate,self.before),(None,self.export)]

    def test_readable_input_without_directory_traversal_metadata(self):
        source = self.stage / "local.geojsonl"
        source.write_text("{}")
        with patch.object(Path, "resolve", side_effect=PermissionError):
            self.assertEqual(phase2.input_file(source), source)
            with self.assertRaises(FileNotFoundError):
                phase2.input_file(self.stage / "missing")
            with self.assertRaises(FileNotFoundError):
                phase2.input_file(self.stage)

    def test_ssd_and_legacy_regional_extracts(self):
        data = self.root / 'data'
        self.assertIsNone(phase2.regional_extract(data))
        old = data / 'eastern-zone-261210.osm.pbf'
        old.write_bytes(b'old')
        self.assertEqual(phase2.regional_extract(data), old)
        (data/'osm').mkdir()
        current = data / 'osm/eastern-zone-261213.osm.pbf'
        current.write_bytes(b'current')
        (data/'osm/eastern-zone-261214.osm.pbf').touch()
        (data/'eastern-zone-latest.osm.pbf').write_bytes(b'undated')
        self.assertEqual(phase2.regional_extract(data), current)

    def test_failed_verification_restores_previous_release_and_keeps_candidate(self):
        def verify():
            self.assertTrue((self.before/"new").exists())
            self.assertFalse(self.export.exists())
            self.export.mkdir()
            (self.export/"index.html").write_text("incomplete")
            raise RuntimeError("verification failed")

        with self.assertRaisesRegex(RuntimeError,"verification failed"):
            phase2.promote(self.stage,self.changes,verify)
        self.assertEqual((self.before/"old").read_text(),"original")
        self.assertFalse((self.before/"new").exists())
        self.assertEqual((self.export/"index.html").read_text(),"old game")
        self.assertEqual((self.stage/"failed/dist/index.html").read_text(),"incomplete")

    def test_invalid_candidate_cannot_remove_existing_game(self):
        with self.assertRaises(FileNotFoundError):
            phase2.promote(self.stage,[(self.stage/"missing",self.before)],lambda: None)
        self.assertEqual((self.before/"old").read_text(),"original")

    def test_success_retains_snapshot(self):
        phase2.promote(self.stage,self.changes[:1],lambda: None)
        self.assertEqual((self.stage/"previous/public/world/cuttack/old").read_text(),"original")
        self.assertEqual((self.before/"new").read_text(),"candidate")
