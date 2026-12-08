"""Read our own 3MF back with lib3mf, the 3MF Consortium's reference reader.

Bambu Studio's documentation names lib3mf as the consumer that decides whether a
3MF is usable, and Bambu Studio's own core-spec path since 1.8.3 follows the
same code. So "Bambu Studio can open it" reduces to "lib3mf can read it", and
that is a check, not a claim.

It caught a real defect the first time it ran: object ids started at 1, which
collides with `<basematerials id="1">` — resources share one id space — and
lib3mf refused the file outright with `Duplicate Resource ID`. Our own XML
reader had been happy with it for two releases.

Skipped when lib3mf is not installed, which keeps `pip install .` and a plain
`python -m unittest` working; the 3.13 CI leg installs it, so it does run there.
"""

from __future__ import annotations

import os
import tempfile
import unittest
import zipfile

from shapely.geometry import box

from textplate.geom import extrude, write_3mf

try:  # pragma: no cover - the import is the switch
    import lib3mf
except ImportError:  # pragma: no cover
    lib3mf = None


class Readback:
    """What a reader that follows the spec got out of the file."""

    def __init__(self, path: str):
        wrapper = lib3mf.Wrapper()
        model = wrapper.CreateModel()
        reader = model.QueryReader("3mf")
        reader.ReadFromFile(path)  # raises on a file lib3mf will not accept
        self.reader = reader
        self.model = model
        self.names = []
        self.tris = []
        self.manifold = []
        for obj in iterate(model.GetMeshObjects()):
            self.names.append(obj.GetName())
            self.tris.append(obj.GetTriangleCount())
            # The slicer's question, not ours: is this a closed, outward-facing
            # solid? A file we call watertight and it does not is a broken part
            # on someone's plate.
            self.manifold.append(obj.IsManifoldAndOriented())

    @property
    def items(self):
        return self.model.GetBuildItems().Count()

    @property
    def warnings(self):
        return self.reader.GetWarningCount()


def iterate(iterator):
    """lib3mf's iterators are C++-style: MoveNext/GetCurrent, not Python."""
    out = []
    if not iterator.Count():
        return out
    iterator.MoveNext()
    while True:
        out.append(iterator.GetCurrentMeshObject())
        if not iterator.MoveNext():
            break
    return out


@unittest.skipIf(lib3mf is None, "lib3mf not installed (pip install lib3mf)")
class Lib3mfTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="textplate-3mf-")

    def path(self, name: str) -> str:
        return os.path.join(self.tmp, name)

    def test_lib3mf_reads_every_part_and_agrees_on_the_triangle_count(self):
        parts = [
            ("base", extrude(box(0, 0, 4, 4), 0.0, 1.0), "#112233"),
            ("text", extrude(box(0, 4, 4, 8), 0.0, 1.0), "#EEDDCC"),
        ]
        path = self.path("two.3mf")
        write_3mf(path, parts)
        got = Readback(path)
        self.assertEqual(got.names, ["base", "text"])
        self.assertEqual(got.tris, [len(m.tris) for _, m, _ in parts])
        self.assertEqual(got.manifold, [True, True])
        self.assertEqual(got.items, 2, "every part should be placed once")
        self.assertEqual(got.warnings, 0, "lib3mf warned about the file")

    def test_lib3mf_reads_a_hole_and_a_pocket_without_complaint(self):
        # A hole all the way through and a blind pocket: if either mesh is not a
        # closed solid, lib3mf is the reader that says so.
        shape = box(0, 0, 20, 10)
        solid = extrude(shape.difference(box(5, 3, 9, 7)), 0.0, 3.0)
        plate = extrude(shape, 0.0, 3.0)
        path = self.path("holed.3mf")
        write_3mf(path, [("base", solid, "#D6202A"), ("cut", plate, "#FFFFFF")])
        got = Readback(path)
        self.assertEqual(got.names, ["base", "cut"])
        self.assertTrue(all(t > 0 for t in got.tris), got.tris)
        self.assertEqual(got.manifold, [True, True])
        self.assertEqual(got.warnings, 0)

    def test_lib3mf_reads_a_file_the_cli_actually_wrote(self):
        # End to end: the writer is exercised through the CLI path people use,
        # not through a hand-built mesh.
        import subprocess
        import sys

        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        font = os.path.join(root, "textplate", "fonts", "AlfaSlabOne.ttf")
        out = os.path.join(self.tmp, "out")
        result = subprocess.run(
            [sys.executable, "-m", "textplate", "make", "--text", "Hi",
             "--font", font, "--no-preview", "-o", out, "-n", "probe"],
            cwd=root, capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        path = os.path.join(out, "probe.3mf")
        self.assertTrue(os.path.isfile(path))
        with zipfile.ZipFile(path) as z:
            self.assertIn("Metadata/model_settings.config", z.namelist())
        got = Readback(path)
        self.assertEqual(sorted(got.names), ["base", "text"])
        self.assertEqual(got.manifold, [True, True])
        self.assertEqual(got.items, 2)
        self.assertEqual(got.warnings, 0)


if __name__ == "__main__":
    unittest.main()
