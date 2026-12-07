"""Every icon is a printable solid at the size it was asked for.

The icon set is hand-tuned path work, and the failure mode is quiet: a blob
that self-intersects still renders, still extrudes, and only shows up as a
slicer refusing the part or a stroke too thin to print. These cases loop over
the whole registry so a new icon cannot be added untested.

Run with `python -m unittest discover tests` (~1 s, no font needed).
"""

from __future__ import annotations

import unittest

import numpy as np

from textplate import icons
from textplate.geom import check_watertight, signed_volume
from textplate.model import Config, build
from textplate.icons_util import fit_size


class ShapeTest(unittest.TestCase):
    def test_every_icon_is_a_valid_non_empty_shape(self):
        for name in sorted(icons.ICONS):
            with self.subTest(icon=name):
                shape = icons.make(name, 16.0)
                self.assertFalse(shape.is_empty, f"{name} is empty")
                self.assertTrue(shape.is_valid, f"{name} is not a valid polygon")
                self.assertGreater(shape.area, 0.0)

    def test_every_icon_is_the_size_it_was_asked_for(self):
        for name in sorted(icons.ICONS):
            for size in (8.0, 16.0, 30.0):
                with self.subTest(icon=name, size=size):
                    minx, miny, maxx, maxy = icons.make(name, size).bounds
                    longest = max(maxx - minx, maxy - miny)
                    self.assertAlmostEqual(longest, size, places=6)

    def test_every_icon_is_centred_on_the_origin(self):
        for name in sorted(icons.ICONS):
            with self.subTest(icon=name):
                minx, miny, maxx, maxy = icons.make(name, 16.0).bounds
                self.assertAlmostEqual((minx + maxx) / 2, 0.0, places=6)
                self.assertAlmostEqual((miny + maxy) / 2, 0.0, places=6)

    def test_a_name_it_does_not_know_says_so(self):
        with self.assertRaises(KeyError):
            icons.make("unicorn", 16.0)

    def test_fit_size_scales_the_longest_side_and_recentres(self):
        square = icons._gift()  # anything lopsided will do; this one has a bow
        fitted = fit_size(square, 12.0)
        minx, miny, maxx, maxy = fitted.bounds
        self.assertAlmostEqual(max(maxx - minx, maxy - miny), 12.0, places=6)
        self.assertAlmostEqual((minx + maxx) / 2, 0.0, places=6)
        self.assertAlmostEqual((miny + maxy) / 2, 0.0, places=6)


class SolidTest(unittest.TestCase):
    def test_a_design_with_any_icon_has_only_closed_parts(self):
        # Through `build`, not through `extrude(icons.make(...))`: the heart
        # outline touches itself at the cusp, so the raw shape extrudes to two
        # coincident triangles. The model cleans the union before using it,
        # which is the step that makes the shipped part closed.
        for name in sorted(icons.ICONS):
            with self.subTest(icon=name):
                built = build(Config(text="Hi", icons={"left": name}))
                kinds = [p.name for p in built.parts]
                self.assertIn("icon", kinds, f"{name} produced no icon part")
                for part in built.parts:
                    ok, info = check_watertight(part.mesh())
                    self.assertTrue(ok, f"{name}/{part.name}: {info}")
                    self.assertGreater(
                        signed_volume(part.mesh()), 0.0, f"{name}/{part.name} is inside out"
                    )


if __name__ == "__main__":
    unittest.main()
