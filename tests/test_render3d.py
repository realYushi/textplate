"""What a preview file has to be for anything else to open it.

The renderer is the one part of the package whose output is only ever looked
at by eye, so a wrong canvas size or a transparent object still looks like a
working preview in the terminal line that names the file. These cases check
the bytes a viewer reads: the colour arithmetic, the PNG header, and that the
object actually landed on the background.

Run with `python -m unittest discover tests` (~1 s, no font needed).
"""

from __future__ import annotations

import struct
import tempfile
import unittest
import os

import numpy as np

from textplate.geom import extrude
from textplate.render3d import hex_to_rgb, render_png, write_png
from shapely.geometry import box


class ColourTest(unittest.TestCase):
    def test_long_and_bare_hex_agree(self):
        self.assertTrue(np.allclose(hex_to_rgb("#1a2b3c"), hex_to_rgb("1a2b3c")))
        self.assertTrue(np.allclose(hex_to_rgb("#1a2b3c"), [26 / 255, 43 / 255, 60 / 255]))

    def test_short_hex_expands_each_digit(self):
        self.assertTrue(np.allclose(hex_to_rgb("#f80"), hex_to_rgb("#ff8800")))

    def test_white_and_black_are_the_extremes(self):
        self.assertTrue(np.allclose(hex_to_rgb("#ffffff"), 1.0))
        self.assertTrue(np.allclose(hex_to_rgb("#000000"), 0.0))


class PngTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="textplate-png-")

    def test_the_header_carries_the_size_it_was_given(self):
        path = os.path.join(self.dir, "tile.png")
        img = np.zeros((7, 11, 3), dtype=np.uint8)
        img[:, :] = (10, 20, 30)
        write_png(path, img)
        with open(path, "rb") as handle:
            raw = handle.read()
        self.assertTrue(raw.startswith(b"\x89PNG\r\n\x1a\n"), "not a PNG")
        w, h = struct.unpack(">II", raw[16:24])
        self.assertEqual((w, h), (11, 7))
        self.assertEqual(raw[24], 8, "bit depth")
        self.assertEqual(raw[25], 2, "colour type is RGB")


class RenderTest(unittest.TestCase):
    def test_the_object_lands_on_the_background(self):
        mesh = extrude(box(0, 0, 20, 8), 0.0, 1.5)
        path = os.path.join(tempfile.mkdtemp(prefix="textplate-render-"), "r.png")
        size = render_png(path, [(mesh.verts, mesh.tris, "#D6202A")], width=240, ss=1)
        self.assertEqual(len(size), 2)
        with open(path, "rb") as handle:
            raw = handle.read()
        w, h = struct.unpack(">II", raw[16:24])
        self.assertEqual((w, h), size[:2], "the file and the return value disagree")
        # The corners are background; the middle is the part, and it is redder
        # than the background is.
        img = _decode_rgb(raw, w, h)
        corner = img[0, 0]
        centre = img[h // 2, w // 2]
        self.assertTrue(np.allclose(corner, [23, 25, 30], atol=2), corner)
        self.assertGreater(int(centre[0]), int(centre[1]) + 40, centre)


def _decode_rgb(raw, w, h):
    """Minimal PNG reader for the 8-bit RGB images this module writes."""
    import zlib

    pos, idat = 8, b""
    while pos < len(raw):
        length = struct.unpack(">I", raw[pos : pos + 4])[0]
        kind = raw[pos + 4 : pos + 8]
        body = raw[pos + 8 : pos + 8 + length]
        if kind == b"IDAT":
            idat += body
        pos += 12 + length
    data = zlib.decompress(idat)
    stride = w * 3 + 1
    rows = []
    for y in range(h):
        line = data[y * stride : (y + 1) * stride]
        assert line[0] == 0, f"filter type {line[0]} is not handled here"
        rows.append(np.frombuffer(line[1:], dtype=np.uint8).reshape(w, 3))
    return np.stack(rows)


if __name__ == "__main__":
    unittest.main()
