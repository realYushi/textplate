"""CLI contracts, checked against the files the CLI actually writes.

Both promises here are load-bearing for anyone scripting textplate and both break
silently:

* `make --json` writes JSON *and nothing else* to stdout. The human report used
  to share stdout, which made `... | jq` fail on line 1 while the exit code
  still said success.
* A config a human can fix comes back as one line and a non-zero exit, not a
  traceback.
* `inspect <file>.3mf` reports the same part the slicer imports. The first
  reader mapped a 3MF transform as 3 rows of 4 instead of 4 rows of 3, which
  turned the identity matrix into one that sends every point to (x, x, x) —
  still watertight, still parseable, and a 58 mm cube for a flat keychain.
* A broken object inside the archive is named, not just counted.

Run with `python -m unittest discover tests` (~2 s, builds once).
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# The thinning test below measures a stroke width, which is a property of the
# face. Naming one from the repo keeps the number the same on every machine;
# leaving it to the default would measure whatever font the box happens to
# have, and Linux and macOS disagree (0.44 mm against 0.81 mm at 4 mm text).
FONT = os.path.join(ROOT, "textplate", "fonts", "AlfaSlabOne.ttf")


def run(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, "-m", "textplate", *args],
        cwd=ROOT, capture_output=True, text=True,
    )


class TextplateCliTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="textplate-test-")
        cls.build = run("make", "--text", "Hi", "-o", cls.tmp, "--name", "k")
        assert cls.build.returncode == 0, cls.build.stderr

    def test_json_is_the_only_thing_on_stdout(self):
        res = run("make", "--text", "Hi", "-o", self.tmp, "--json")
        self.assertEqual(res.returncode, 0, res.stderr)
        payload = json.loads(res.stdout)  # raises if the report leaked in
        self.assertIn("info", payload)
        self.assertIn("files", payload)

    def test_a_bad_config_is_one_line_and_a_failure(self):
        res = run("make", "--text", "", "-o", self.tmp)
        self.assertEqual(res.returncode, 1)
        self.assertNotIn("Traceback", res.stderr)
        self.assertIn("text is empty", res.stderr)

    def test_a_missing_batch_file_is_one_line_and_a_failure(self):
        res = run("batch", os.path.join(self.tmp, "nope.txt"))
        self.assertEqual(res.returncode, 1)
        self.assertNotIn("Traceback", res.stderr)
        self.assertIn("nope.txt", res.stderr)

    def test_inspect_3mf_matches_the_stl_of_the_same_design(self):
        stl = run("inspect", os.path.join(self.tmp, "k.stl"))
        tmf = run("inspect", os.path.join(self.tmp, "k.3mf"))
        self.assertEqual(stl.returncode, 0, stl.stdout)
        self.assertEqual(tmf.returncode, 0, tmf.stdout)
        # Only two decimals are shown, and STL holds float32 while 3MF holds
        # five decimals, so an extent sitting on a .xx5 tie prints one display
        # step apart: 21.16 from the STL and 21.15 from the 3MF of the same
        # part. One step is the most the display can hide, so half a
        # millimetre is the tightest window that still means "same part" and
        # still catches a design that really moved.
        for a, b in zip(self._bbox(stl.stdout), self._bbox(tmf.stdout)):
            self.assertAlmostEqual(a, b, delta=0.5)
        self.assertIn("watertight: yes", tmf.stdout)

    def test_the_thin_stroke_threshold_matches_the_app(self):
        """One number, or the same design gets two answers.

        The CLI warned below 1.0 mm and the app below 0.45 mm, so a 0.98 mm
        stroke — 2.5 extrusion lines — was called risky by `make` and fine by
        the preview of the same design.
        """
        from textplate.model import Config, THIN_STROKE_MM, build, min_feature

        # The app's copy of the number, read from its source: both front-ends
        # answering the same question differently is the bug this guards, and a
        # literal in this file would not notice one side moving.
        with open(os.path.join(ROOT, "web", "engine", "model.js"), encoding="utf-8") as handle:
            core = handle.read()
        found = re.search(r"^const THIN_STROKE_MM = ([\d.]+);", core, re.MULTILINE)
        self.assertIsNotNone(found, "web/engine/model.js has no THIN_STROKE_MM")
        self.assertEqual(float(found.group(1)), THIN_STROKE_MM)

        thin = build(Config(text="Yushi", size_line1=1.2, size_line2=1.2, font=FONT))
        self.assertLess(min_feature(thin.relief_2d), THIN_STROKE_MM)
        self.assertTrue(any("0.4 mm nozzle" in w for w in thin.warnings), thin.warnings)

        # 2.5 lines: printable, and both sides must agree that it is.
        ok = build(Config(text="Yushi", size_line1=4.0, size_line2=4.0, font=FONT))
        self.assertGreater(min_feature(ok.relief_2d), THIN_STROKE_MM)
        self.assertEqual([w for w in ok.warnings if "nozzle" in w], [])

    def test_inspect_rejects_a_file_that_is_not_a_3mf(self):
        bad = os.path.join(self.tmp, "bad.3mf")
        with open(bad, "w", encoding="utf-8") as fh:
            fh.write("not a zip")
        res = run("inspect", bad)
        self.assertEqual(res.returncode, 2)
        self.assertNotIn("Traceback", res.stderr + res.stdout)

    def test_inspect_names_the_object_that_is_not_watertight(self):
        # Which part holds the triangles depends on the writer (the CLI puts
        # every object in `3D/3dmodel.model`, a slicer splits them into
        # `3D/Objects/`), so filter on the content, not on the path.
        import zipfile

        broken = os.path.join(self.tmp, "broken.3mf")
        with zipfile.ZipFile(os.path.join(self.tmp, "k.3mf")) as src, \
                zipfile.ZipFile(broken, "w") as out:
            for name in src.namelist():
                data = src.read(name)
                if name.endswith(".model") and b"<triangle " in data:
                    xml = data.decode("utf-8")
                    start = xml.index("<triangle ")
                    stop = xml.index("/>", start) + 2
                    data = (xml[:start] + xml[stop:]).encode("utf-8")
                out.writestr(name, data)
        res = run("inspect", broken)
        self.assertEqual(res.returncode, 1)
        self.assertIn("not watertight: ", res.stdout)
        self.assertIn("watertight: no", res.stdout)

    @staticmethod
    def _bbox(out: str) -> tuple[float, float, float]:
        """The x, y, z extents `inspect` reports, as numbers."""
        for line in out.splitlines():
            if line.strip().startswith("bbox"):
                dims = re.findall(r"([\d.]+)\s*×", line + " ×")
                return tuple(float(d) for d in dims[:3])
        raise AssertionError(f"no bbox in output:\n{out}")


class BatchCliTest(unittest.TestCase):
    """`batch` is in the README's first code block and had one test, for a typo.

    Everything below is a promise a script author relies on: the numbering, the
    filename sanitiser, that one unwritable item does not take the run down with
    it, and that the exit code notices when something did not build.
    """

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="textplate-batch-")
        cls.names = os.path.join(cls.tmp, "names.txt")
        with open(cls.names, "w", encoding="utf-8") as fh:
            fh.write("Ana\nBen\nChloe Smith\n")
        cls.out = os.path.join(cls.tmp, "out")
        # Preview is 1.2 s of PNG per item and none of these promises are about
        # the picture, so it is off for every run in this class.
        cls.run1 = run("batch", cls.names, "-o", cls.out, "--no-preview")
        assert cls.run1.returncode == 0, cls.run1.stdout + cls.run1.stderr

    def test_every_line_becomes_a_numbered_design(self):
        built = sorted(f for f in os.listdir(self.out) if f.endswith(".3mf"))
        self.assertEqual(built, ["01_Ana.3mf", "02_Ben.3mf", "03_Chloe_Smith.3mf"])

    def test_the_sanitiser_is_what_names_the_file(self):
        # A space is not a filename, and the index keeps the order of the input
        # so a run can be diffed against the list it came from.
        self.assertIn("03_Chloe_Smith.json", os.listdir(self.out))
        self.assertIn("03_Chloe_Smith.3mf", os.listdir(self.out))

    def test_the_summary_counts_what_happened(self):
        self.assertIn("3 ok, 0 failed", self.run1.stdout)
        self.assertIn(self.out, self.run1.stdout)

    def test_max_items_truncates_the_list(self):
        out = os.path.join(self.tmp, "short")
        res = run("batch", self.names, "-o", out, "--no-preview", "--max-items", "2")
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(len([f for f in os.listdir(out) if f.endswith(".3mf")]), 2)
        self.assertIn("2 ok", res.stdout)

    def test_an_item_that_cannot_build_is_reported_and_the_exit_code_notices(self):
        # `--ring-style banana` fails validation inside the per-item loop, so
        # every line reports its own error and none of them raises out.
        res = run("batch", self.names, "-o", os.path.join(self.tmp, "bad"),
                  "--no-preview", "--ring-style", "banana")
        self.assertEqual(res.returncode, 1)
        self.assertNotIn("Traceback", res.stdout + res.stderr)
        self.assertEqual(res.stdout.count("❌"), 3)
        self.assertIn("0 ok, 3 failed", res.stdout)

    def test_a_config_seeds_every_item(self):
        cfg = os.path.join(self.tmp, "base.json")
        with open(cfg, "w", encoding="utf-8") as fh:
            json.dump({"base_color": "#1B4EA0", "text": "ignored", "preview": False}, fh)
        out = os.path.join(self.tmp, "seeded")
        res = run("batch", self.names, "-o", out, "--config", cfg)
        self.assertEqual(res.returncode, 0, res.stderr)
        for name in ("01_Ana.json", "02_Ben.json", "03_Chloe_Smith.json"):
            with open(os.path.join(out, name), encoding="utf-8") as fh:
                payload = json.load(fh)
            self.assertEqual(payload["base_color"], "#1B4EA0", name)
            # The line wins over the config's own text, or every plate would be
            # the same word.
            self.assertNotEqual(payload["text"], "ignored", name)


class ConfigBridgeCliTest(unittest.TestCase):
    """`textplate config` is the documented way to move a design to the app."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="textplate-cfg-")
        res = run("make", "--text", "Ana", "-o", cls.tmp, "--name", "k",
                  "--no-preview", "--ring-style", "hole", "--icon", "heart")
        assert res.returncode == 0, res.stderr
        cls.cli_json = os.path.join(cls.tmp, "k.json")

    def test_to_web_is_camel_case_and_says_so_on_stderr(self):
        out = os.path.join(self.tmp, "design.json")
        res = run("config", self.cli_json, "--to-web", "-o", out)
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn("wrote", res.stderr)
        self.assertEqual(res.stdout, "")
        with open(out, encoding="utf-8") as fh:
            payload = json.load(fh)
        self.assertIn("sizeLine1", payload)
        self.assertIn("ringStyle", payload)
        self.assertNotIn("size_line1", payload)
        self.assertEqual(payload["ringStyle"], "hole")

    def test_the_round_trip_keeps_the_design(self):
        web = os.path.join(self.tmp, "rt.json")
        self.assertEqual(run("config", self.cli_json, "--to-web", "-o", web).returncode, 0)
        back = run("config", web)
        self.assertEqual(back.returncode, 0, back.stderr)
        payload = json.loads(back.stdout)  # the whole stdout is the JSON
        with open(self.cli_json, encoding="utf-8") as fh:
            original = json.load(fh)
        for key in ("text", "size_line1", "ring_style", "base_color"):
            self.assertEqual(payload[key], original[key], key)

    def test_a_config_that_is_not_json_is_one_line_and_a_failure(self):
        bad = os.path.join(self.tmp, "bad.json")
        with open(bad, "w", encoding="utf-8") as fh:
            fh.write("{not json")
        res = run("config", bad)
        self.assertEqual(res.returncode, 1)
        self.assertNotIn("Traceback", res.stderr)

    def test_an_output_path_that_is_a_directory_is_one_line_and_a_failure(self):
        # `-o` here is a file. `-o out/` is what the `make` examples use, so it
        # gets pasted, and the answer used to be a traceback out of `open()`.
        res = run("config", self.cli_json, "-o", self.tmp)
        self.assertEqual(res.returncode, 1)
        self.assertNotIn("Traceback", res.stderr)
        self.assertIn("cannot write", res.stderr)


class TextFileCliTest(unittest.TestCase):
    def test_text_file_supplies_the_lines(self):
        tmp = tempfile.mkdtemp(prefix="textplate-textfile-")
        src = os.path.join(tmp, "lines.txt")
        with open(src, "w", encoding="utf-8") as fh:
            fh.write("Happy\nBirthday\n")
        res = run("make", "--text-file", src, "-o", tmp, "--json", "--no-preview")
        self.assertEqual(res.returncode, 0, res.stderr)
        info = json.loads(res.stdout)["info"]
        self.assertEqual(info["lines"], 2)
        self.assertIn("Happy", info["text"])
        self.assertIn("Birthday", info["text"])


if __name__ == "__main__":
    unittest.main()
