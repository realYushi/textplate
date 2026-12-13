"""Assembly rules, measured on the geometry the config asked for.

Every number a user types goes through `build()` and either survives into the
mesh or quietly does not. The rest of the suite builds whole designs and asks
whether the result is watertight, which catches a folded shell but not a pocket
that came out 1.5 mm deep when the config said 2.0, a `max_width` that was
honoured for the text and then exceeded by the icon beside it, or a ring style
that draws no ring at all.

So each test here states a rule as a measurement:

* `max_width` is a cap on the finished piece, icons included.
* `scale` multiplies the text and leaves the margins where they were.
* a magnet pocket is the depth and diameter it claims, on the underside, and
  one that would fall off the edge of the plate is refused rather than meshed
  open.
* `inlay` exists only in engraved mode, and reaches the plate surface.
* the ring hole is the diameter asked for, in every style.

Run with `python -m unittest discover tests` (~4 s, one face from the repo so
the measurements do not move with the machine's fonts).
"""

from __future__ import annotations

import math
import os
import unittest

import numpy as np
from shapely.geometry import Point, box

from textplate.geom import check_watertight, iter_polygons, signed_volume
from textplate.model import Config, build, min_feature

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# A face from the repo, for the same reason as tests/test_cli.py: a rule about
# width should not move because a machine has different fonts installed.
FONT = os.path.join(ROOT, "textplate", "fonts", "AlfaSlabOne.ttf")


def make(**kw) -> Config:
    """A small, fast design with one knob turned."""
    base = dict(text="Hi", font=FONT, preview=False)
    base.update(kw)
    return Config(**base)


def part(built, name: str):
    for p in built.parts:
        if p.name == name:
            return p
    raise AssertionError(f"no part {name!r} in {[p.name for p in built.parts]}")


def width(shape) -> float:
    minx, _, maxx, _ = shape.bounds
    return maxx - minx


def z_levels(shape) -> list[float]:
    mesh = shape.mesh() if hasattr(shape, "mesh") else shape
    return [float(z) for z in np.unique(np.round(mesh.verts[:, 2], 6))]


def holes(shape) -> list[float]:
    """Areas of the interior rings of a plate, in mm²."""
    from shapely.geometry import Polygon

    return [Polygon(r).area for poly in iter_polygons(shape) for r in poly.interiors]


class FitTest(unittest.TestCase):
    def test_a_max_width_below_the_natural_width_shrinks_the_piece(self):
        natural = build(make()).info["plate_w"]
        capped = build(make(max_width=14.0))
        self.assertLess(capped.info["plate_w"], natural)
        # The build warns at max_width + 0.05 when the cap is missed, so that is
        # the cap's real tolerance.
        self.assertLessEqual(capped.info["plate_w"], 14.05)
        self.assertTrue(
            any("scaled by" in w for w in capped.warnings),
            f"the shrinkage was not reported: {capped.warnings}",
        )

    def test_a_max_width_above_the_natural_width_changes_nothing(self):
        loose = build(make(max_width=200.0))
        uncapped = build(make())
        self.assertAlmostEqual(loose.info["plate_w"], uncapped.info["plate_w"], places=6)
        self.assertAlmostEqual(loose.info["plate_h"], uncapped.info["plate_h"], places=6)
        self.assertEqual([w for w in loose.warnings if "scaled" in w], [])

    def test_scale_multiplies_the_text_and_leaves_the_outline_alone(self):
        # `scale` is the design's own size knob; the plate margin is a physical
        # wall thickness and must not grow with it, or a 2x keychain gets a 5 mm
        # rim.
        small = build(make(scale=1.0))
        big = build(make(scale=2.0))
        small_text = width(part(small, "text").shape)
        big_text = width(part(big, "text").shape)
        self.assertAlmostEqual(big_text / small_text, 2.0, places=3)
        small_margin = small.info["plate_w"] - small_text
        big_margin = big.info["plate_w"] - big_text
        self.assertAlmostEqual(big_margin, small_margin, places=3)

    def test_a_side_icon_counts_towards_the_width_cap(self):
        # The fit used to shrink the text alone and then add a full-size icon
        # beside it, so `--max-width 40` returned a 62 mm keychain.
        capped = build(make(max_width=22.0, icons={"left": "heart"}))
        self.assertLessEqual(capped.info["plate_w"], 22.05, capped.warnings)
        # And the icon is really there, so the cap is not being met by dropping it.
        self.assertIn("icon", [p.name for p in capped.parts])


class MagnetTest(unittest.TestCase):
    def test_a_pocket_is_the_depth_the_config_asked_for(self):
        built = build(make(magnet=True, magnet_depth=2.0, magnet_diameter=6.0, magnet_count=1))
        base = part(built, "base")
        # The underside pocket floor is the only z between the two faces.
        self.assertEqual(z_levels(base), [0.0, 2.0, 3.0])
        ok, info = check_watertight(base.mesh())
        self.assertTrue(ok, info)

    def test_the_removed_material_is_one_pocket_of_the_named_size(self):
        plain = signed_volume(part(build(make()), "base").mesh())
        drilled = signed_volume(
            part(build(make(magnet=True, magnet_diameter=6.0, magnet_depth=2.0)), "base").mesh()
        )
        expected = math.pi * 3.0**2 * 2.0
        self.assertAlmostEqual((plain - drilled) / expected, 1.0, places=2)

    def test_a_pocket_that_leaves_the_plate_is_refused_not_meshed_open(self):
        # Two Ø6 pockets 14 mm apart do not fit a 21 mm plate: the second
        # crosses the outline. The shell used to come out with open edges where
        # the pocket wall met nothing.
        built = build(make(magnet=True, magnet_count=2, magnet_spacing=14.0))
        base = part(built, "base")
        ok, info = check_watertight(base.mesh())
        self.assertTrue(ok, info)
        # The wording matters: `any("magnet" in w)` passed while the only line
        # was the note claiming the pocket was cut.
        self.assertTrue(
            any("do not fit inside the plate" in w for w in built.warnings),
            f"a dropped pocket said nothing: {built.warnings}",
        )
        self.assertFalse(
            any(w.startswith("2× magnet pocket") for w in built.warnings),
            f"the note counts a pocket that was skipped: {built.warnings}",
        )
        # Whatever survived is a real recess, not a flat plate with a note.
        levels = z_levels(base)
        self.assertEqual(levels, [0.0, 2.0, 3.0], "the pocket that fits was dropped too")

    def test_a_plate_too_small_for_any_pocket_gets_a_plain_plate(self):
        # Nothing fits at Ø12 on a 21 mm plate: no pocket, no notch, no note.
        built = build(make(magnet=True, magnet_count=2, magnet_diameter=12.0))
        base = part(built, "base")
        self.assertEqual(z_levels(base), [0.0, 3.0], "a pocket was cut where none fits")
        self.assertTrue(
            any("no magnet pocket fits" in w for w in built.warnings),
            f"a silent empty plate: {built.warnings}",
        )
        self.assertFalse(any("×" in w and "magnet pocket" in w for w in built.warnings))

    def test_a_pocket_deeper_than_the_plate_keeps_a_floor(self):
        built = build(make(magnet=True, magnet_depth=2.9, base_height=3.0))
        self.assertEqual(z_levels(part(built, "base")), [0.0, 2.6, 3.0])
        self.assertTrue(any("clamped" in w for w in built.warnings), built.warnings)

    def test_no_magnet_leaves_the_underside_flat(self):
        built = build(make())
        self.assertEqual(z_levels(part(built, "base")), [0.0, 3.0])


class InlayTest(unittest.TestCase):
    def test_inlay_is_a_part_of_its_own_when_engraved(self):
        built = build(make(mode="engraved", inlay=True))
        inlay = part(built, "inlay")
        self.assertEqual(inlay.color, "#FFFFFF")
        self.assertGreater(inlay.z0, 0.0)
        self.assertLess(inlay.z0, inlay.z1)
        self.assertEqual(z_levels(inlay)[-1], 3.0)

    def test_deep_pocket_stops_before_the_engraving(self):
        built = build(make(mode="engraved", inlay=True, raise_height=1.5, magnet=True))
        base = part(built, "base")
        self.assertLessEqual(z_levels(base)[1], part(built, "inlay").z0)
        self.assertTrue(check_watertight(base.mesh())[0])
        self.assertTrue(any("magnet_depth clamped" in w for w in built.warnings))

    def test_inlay_is_ignored_when_raised(self):
        built = build(make(mode="raised", inlay=True))
        self.assertNotIn("inlay", [p.name for p in built.parts])

    def test_an_engraving_deeper_than_the_plate_keeps_a_floor(self):
        built = build(make(mode="engraved", raise_height=2.9, base_height=3.0))
        self.assertTrue(any("clamped" in w for w in built.warnings), built.warnings)
        self.assertAlmostEqual(part(built, "base").z1, 0.55, places=6,
                               msg="the floor under the engraving was lost")


class RingTest(unittest.TestCase):
    def test_the_ring_hole_is_the_diameter_asked_for(self):
        for style, expected in (
            ("tab", math.pi * 2.0**2),
            ("hole", math.pi * 2.0**2),
            # A slot is the hole plus the straight run each side of it: a
            # 6 x 4 stadium, which is the same area as the box when the ends are
            # inscribed.
            ("slot", 4.0 * 6.0),
        ):
            with self.subTest(style=style):
                built = build(make(ring=True, ring_style=style, ring_hole=4.0))
                areas = holes(built.base_2d)
                self.assertEqual(len(areas), 1, f"{style}: {areas}")
                self.assertAlmostEqual(areas[0], expected, delta=expected * 0.02)

    def test_a_hole_style_ring_still_cuts_a_hole(self):
        # This style drew the lug's circle and then dropped the lug, so the hole
        # was placed inside nothing: a keychain with no hole, and a floating
        # circle subtracted from empty space.
        built = build(make(ring=True, ring_style="hole"))
        self.assertEqual(len(holes(built.base_2d)), 1, "the hole is not in the plate")
        # The plate has to reach the lug for the hole to be surrounded by it.
        text = part(built, "text").shape
        self.assertLess(built.base_2d.bounds[0], text.bounds[0] - make().outline)

    def test_no_ring_leaves_the_plate_whole(self):
        built = build(make(ring=False))
        self.assertEqual(holes(built.base_2d), [])
        self.assertEqual(len(list(iter_polygons(built.base_2d))), 1)


class WarningTest(unittest.TestCase):
    def test_an_empty_design_is_an_error(self):
        with self.assertRaises(ValueError):
            build(make(text="  \n "))

    def test_an_unknown_mode_is_an_error(self):
        with self.assertRaises(ValueError):
            build(make(mode="floating"))

    def test_an_unknown_ring_side_is_an_error(self):
        with self.assertRaises(ValueError):
            build(make(ring_side="bottom"))

    def test_an_unknown_ring_style_is_an_error(self):
        with self.assertRaises(ValueError):
            build(make(ring_style="clip"))

    def test_hardware_too_thin_to_hold_is_named(self):
        thin_wall = build(make(ring_wall=1.5)).warnings
        self.assertTrue(any("ring_wall" in w for w in thin_wall), thin_wall)
        small_hole = build(make(ring_hole=2.0)).warnings
        self.assertTrue(any("ring_hole" in w for w in small_hole), small_hole)
        thin_raise = build(make(raise_height=0.3)).warnings
        self.assertTrue(any("raise_height" in w for w in thin_raise), thin_raise)


class MinFeatureTest(unittest.TestCase):
    def test_a_thin_strip_measures_its_own_width(self):
        self.assertAlmostEqual(min_feature(box(0, 0, 20, 0.3)), 0.3, delta=0.005)

    def test_a_solid_block_measures_its_shorter_side(self):
        self.assertAlmostEqual(min_feature(box(0, 0, 10, 4)), 4.0, delta=0.02)

    def test_below_the_sampling_floor_the_answer_is_the_floor(self):
        # Nothing narrower than `floor` is worth measuring, so the result is
        # twice it: the value a slicer would be told about anyway.
        self.assertEqual(min_feature(box(0, 0, 20, 0.02)), 0.06)


if __name__ == "__main__":
    unittest.main()
