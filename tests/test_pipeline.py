"""One call in, a printable set of files out.

`render` is what every front-end goes through, and its contract is mostly about
the report: the list of files it returns is what a script prints, links or
uploads. A file in that list that is not on disk, or a file on disk that is not
in the list, is the kind of bug nobody sees until a download 404s.

The preview is the expensive part of a render (1.2 s at the width the pipeline
asks for), so the shared case here runs with it off and the preview has its own
test.

Run with `python -m unittest discover tests` (~1.6 s, no font needed).
"""

from __future__ import annotations

import json
import os
import tempfile
import unittest
import zipfile
import xml.etree.ElementTree as ET

from textplate.model import Config
from textplate.pipeline import render


class SharedRenderTest(unittest.TestCase):
    """One render, read by several cases that only look."""

    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp(prefix="textplate-pipeline-")
        cls.result = render(Config(text="Hi", name="plate", out_dir=cls.dir, preview=False), verbose=False)

    def test_every_file_it_reports_is_a_file_it_wrote(self):
        self.assertGreater(len(self.result["files"]), 0)
        for path in self.result["files"]:
            self.assertTrue(os.path.isfile(path), f"reported but missing: {path}")
            self.assertGreater(os.path.getsize(path), 0, f"written but empty: {path}")

    def test_the_reported_set_is_everything_in_the_output_dir(self):
        on_disk = sorted(os.path.join(self.dir, f) for f in os.listdir(self.dir))
        self.assertEqual(sorted(self.result["files"]), on_disk)

    def test_it_names_a_file_per_part(self):
        parts = [n for n, _, _, _ in self.result["info"]["parts"]]
        self.assertGreater(len(parts), 1, "a one-colour design should still have base + relief")
        names = {os.path.basename(p) for p in self.result["files"]}
        for part in parts:
            self.assertIn(f"plate_{part}.stl", names)

    def test_the_config_it_writes_loads_back_as_the_same_config(self):
        written = [p for p in self.result["files"] if p.endswith(".json")]
        self.assertEqual(len(written), 1)
        with open(written[0], encoding="utf-8") as handle:
            payload = json.load(handle)
        self.assertEqual(payload["text"], "Hi")
        self.assertEqual(payload["name"], "plate")
        self.assertEqual(Config.load(written[0]).text, "Hi")

    def test_no_preview_files_when_the_preview_is_off(self):
        self.assertEqual([p for p in self.result["files"] if "preview" in p], [])

    def test_the_3mf_on_disk_has_one_object_per_part(self):
        path = next(p for p in self.result["files"] if p.endswith(".3mf"))
        with zipfile.ZipFile(path) as z:
            model = ET.fromstring(z.read("3D/3dmodel.model"))
        ns = {"m": "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"}
        self.assertEqual(
            len(model.findall(".//m:object", ns)), len(self.result["info"]["parts"])
        )


class FreshRenderTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="textplate-pipeline-")

    def test_it_creates_a_missing_output_directory(self):
        nested = os.path.join(self.dir, "deep", "deeper")
        result = render(Config(text="Hi", name="plate", out_dir=nested), verbose=False)
        self.assertTrue(os.path.isdir(nested))
        for path in result["files"]:
            self.assertTrue(path.startswith(nested), path)

    def test_a_second_run_is_the_same_set_of_files(self):
        cfg = Config(text="Hi", name="plate", out_dir=self.dir, preview=False)
        first = render(cfg, verbose=False)["files"]
        second = render(cfg, verbose=False)["files"]
        self.assertEqual(sorted(first), sorted(second))
        for path in second:
            self.assertTrue(os.path.isfile(path))

    def test_the_preview_files_appear_when_it_is_on(self):
        result = render(
            Config(text="Hi", name="plate", out_dir=self.dir, preview=True), verbose=False
        )
        kinds = {os.path.splitext(p)[1] for p in result["files"] if "preview" in p}
        self.assertEqual(kinds, {".png", ".svg"})
        for path in result["files"]:
            if "preview" in path:
                self.assertGreater(os.path.getsize(path), 0)


if __name__ == "__main__":
    unittest.main()
