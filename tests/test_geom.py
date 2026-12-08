"""Solid and file invariants, checked on the geometry instead of a preview.

Each case here is something a slicer or a reader acts on and something a
rendered image cannot show: a closed solid, a hole that is really open, a
blind pocket that is the depth it claims, an OBJ whose second object is not
offset into the first, a 3MF whose parts keep their own colours.

Run with `python -m unittest discover tests` (~2 s, no font needed).
"""

from __future__ import annotations

import math
import os
import struct
import tempfile
import unittest
import zipfile
import xml.etree.ElementTree as ET

import numpy as np
from shapely.geometry import Point, Polygon, box

from textplate.geom import (
    Mesh,
    check_watertight,
    extrude,
    extrude_with_blind_holes,
    ring_annulus,
    signed_volume,
    triangulate,
    write_3mf,
    write_obj,
    write_stl,
)


class ExtrudeTest(unittest.TestCase):
    def test_a_box_is_closed_and_has_the_volume_it_claims(self):
        shape = box(0, 0, 10, 4)
        mesh = extrude(shape, 0.2, 1.2)
        ok, info = check_watertight(mesh)
        self.assertTrue(ok, info)
        self.assertAlmostEqual(signed_volume(mesh), 40.0, places=6)

    def test_a_hole_comes_out_open(self):
        shape = ring_annulus(0, 0, 5, 3)
        mesh = extrude(shape, 0.0, 2.0)
        ok, info = check_watertight(mesh)
        self.assertTrue(ok, info)
        expected = (math.pi * 25 - math.pi * 9) * 2.0
        self.assertAlmostEqual(signed_volume(mesh) / expected, 1.0, places=2)

    def test_a_blind_pocket_is_the_depth_it_claims(self):
        shape = box(0, 0, 10, 10)
        pocket = Point(5, 5).buffer(1.0, quad_segs=32)
        mesh = extrude_with_blind_holes(shape, 0.0, 2.0, 0.8, [pocket])
        ok, info = check_watertight(mesh)
        self.assertTrue(ok, info)
        expected = 10 * 10 * 2.0 - math.pi * 1.0 * 0.8
        self.assertAlmostEqual(signed_volume(mesh) / expected, 1.0, places=2)

    def test_flipping_turns_the_solid_inside_out(self):
        mesh = extrude(box(0, 0, 10, 4), 0.0, 1.0)
        self.assertAlmostEqual(
            signed_volume(mesh.flipped()), -signed_volume(mesh), places=6
        )

    def test_the_weld_leaves_no_duplicate_vertex(self):
        mesh = extrude(box(0, 0, 10, 4), 0.0, 1.0)
        unique = np.unique(np.round(mesh.verts, 4), axis=0)
        self.assertEqual(len(unique), len(mesh.verts), "vertices were not merged")

    def test_the_weld_drops_a_triangle_that_collapses(self):
        # Two caps meet at a shared vertex; merging them can leave a triangle
        # whose two corners are the same vertex, which no slicer wants.
        verts = np.array(
            [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 0], [1, 0, 0]], dtype=float
        )
        tris = np.array([[0, 1, 2], [3, 4, 1]])
        welded = Mesh(verts, tris).weld()
        self.assertEqual(len(welded.verts), 3)
        self.assertEqual(len(welded.tris), 1)


class TriangulateTest(unittest.TestCase):
    def test_the_triangles_cover_the_shape_and_leave_the_hole_empty(self):
        shape = box(0, 0, 10, 10).difference(Point(5, 5).buffer(2.0, quad_segs=48))
        tris = triangulate(shape)
        self.assertGreater(len(tris), 0)
        # Area is the check that matters: a triangle spanning the hole keeps the
        # count right and its centroid can easily fall outside the hole.
        a, b, c = tris[:, 0], tris[:, 1], tris[:, 2]
        area = np.abs(
            (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1])
            - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0])
        ).sum() / 2
        self.assertAlmostEqual(area / shape.area, 1.0, places=6)
        # No corner of any triangle sits in the hole either.
        pts = tris.reshape(-1, 2)
        inside = np.hypot(pts[:, 0] - 5, pts[:, 1] - 5) < 2.0 - 1e-9
        self.assertFalse(inside.any(), f"{int(inside.sum())} triangle corners sit in the hole")

    def test_triangles_are_wound_counter_clockwise(self):
        tris = triangulate(box(0, 0, 10, 4))
        a, b, c = tris[:, 0], tris[:, 1], tris[:, 2]
        area2 = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (
            c[:, 0] - a[:, 0]
        )
        self.assertTrue((area2 > 0).all(), "some cap triangle is wound clockwise")


class WriterTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="textplate-geom-")
        self.n = None

    def path(self, name):
        return os.path.join(self.dir, name)

    def test_stl_is_a_80_byte_header_plus_50_bytes_a_triangle(self):
        mesh = extrude(box(0, 0, 10, 4), 0.0, 1.0)
        path = self.path("plate.stl")
        write_stl(path, mesh, name="plate")
        with open(path, "rb") as handle:
            raw = handle.read()
        count = struct.unpack("<I", raw[80:84])[0]
        self.assertEqual(count, len(mesh.tris))
        self.assertEqual(len(raw), 84 + 50 * count)
        self.assertEqual(raw[:80], b"plate".ljust(80, b" "))

    def test_stl_normals_point_out(self):
        mesh = extrude(box(0, 0, 10, 4), 0.0, 1.0)
        path = self.path("plate.stl")
        write_stl(path, mesh, name="plate")
        with open(path, "rb") as handle:
            body = handle.read()[84:]
        rec = np.frombuffer(
            body,
            dtype=[("n", "<f4", 3), ("v", "<f4", (3, 3)), ("a", "<u2")],
        )
        self.assertTrue(np.allclose(np.linalg.norm(rec["n"], axis=1), 1.0, atol=1e-6))
        # Corner of the box furthest from the origin has every outward normal
        # pointing away from the solid centre (5, 2, 0.5).
        centre = np.array([5.0, 2.0, 0.5])
        far = rec[np.linalg.norm(rec["v"].mean(axis=1) - centre, axis=1) > 5.0]
        self.assertGreater(len(far), 0)
        outward = np.einsum("ij,ij->i", far["n"], far["v"].mean(axis=1) - centre)
        self.assertTrue((outward > 0).all())

    def test_obj_reads_back_as_the_solid_that_was_written(self):
        a = extrude(box(0, 0, 4, 4), 0.0, 1.0)
        b = extrude(box(10, 0, 14, 4), 0.0, 1.0)
        path = self.path("parts.obj")
        write_obj(path, [("first", a), ("second", b)])
        verts, faces, per_object, current = [], [], {}, None
        with open(path, encoding="utf-8") as handle:
            for line in handle:
                if line.startswith("o "):
                    current = line[2:].strip()
                    per_object[current] = []
                elif line.startswith("v "):
                    verts.append([float(t) for t in line.split()[1:4]])
                elif line.startswith("f "):
                    # OBJ is 1-based: index 0 in a file is a reader error, and
                    # a writer that emits it shifts every face by one.
                    idx = [int(t) for t in line.split()[1:]]
                    faces.append(idx)
                    if current is not None:
                        per_object[current].append(idx)
        self.assertEqual(len(verts), len(a.verts) + len(b.verts))
        self.assertGreaterEqual(min(min(f) for f in faces), 1, "OBJ is 1-based")
        self.assertLessEqual(max(max(f) for f in faces), len(verts))
        self.assertGreater(
            min(min(f) for f in per_object["second"]),
            len(a.verts),
            "second object reuses the first object's vertices",
        )
        read = Mesh(np.asarray(verts), np.asarray(faces) - 1)
        ok, info = check_watertight(read)
        self.assertTrue(ok, info)
        self.assertAlmostEqual(
            signed_volume(read), signed_volume(a) + signed_volume(b), places=3
        )

    def test_3mf_gives_each_part_its_own_object_extruder_and_colour(self):
        a = extrude(box(0, 0, 4, 4), 0.0, 1.0)
        b = extrude(box(0, 4, 4, 8), 0.0, 1.0)
        path = self.path("two.3mf")
        write_3mf(path, [("base", a, "#112233"), ("text", b, "#EEDDCC")])
        with zipfile.ZipFile(path) as z:
            names = set(z.namelist())
            self.assertIn("3D/3dmodel.model", names)
            self.assertIn("Metadata/model_settings.config", names)
            model = ET.fromstring(z.read("3D/3dmodel.model"))
            settings = ET.fromstring(z.read("Metadata/model_settings.config"))
        ns = {"m": "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"}
        objects = model.findall(".//m:object", ns)
        self.assertEqual([o.get("name") for o in objects], ["base", "text"])
        tris = [len(o.findall(".//m:triangle", ns)) for o in objects]
        self.assertEqual(tris, [len(a.tris), len(b.tris)])
        colours = [m.get("displaycolor") for m in model.findall(".//m:base", ns)]
        self.assertEqual(colours, ["#112233FF", "#EEDDCCFF"])
        extruders = [
            md.get("value")
            for o in settings.findall("object")
            for md in o.findall("metadata")
            if md.get("key") == "extruder"
        ]
        self.assertEqual(extruders, ["1", "2"])

    def test_3mf_resource_ids_are_unique(self):
        # Resources share one id space, so an object numbered 1 collides with
        # `<basematerials id="1">`. lib3mf refuses such a file outright
        # ("Duplicate Resource ID") and it is the reference reader, so a
        # reader that follows the spec will drop the file.
        a = extrude(box(0, 0, 4, 4), 0.0, 1.0)
        b = extrude(box(0, 4, 4, 8), 0.0, 1.0)
        path = self.path("ids.3mf")
        write_3mf(path, [("base", a, "#112233"), ("text", b, "#EEDDCC")])
        with zipfile.ZipFile(path) as z:
            model = ET.fromstring(z.read("3D/3dmodel.model"))
            settings = ET.fromstring(z.read("Metadata/model_settings.config"))
        ns = {"m": "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"}
        resource_ids = [
            el.get("id") for el in model.iter() if el.get("id") is not None
        ]
        self.assertEqual(len(resource_ids), len(set(resource_ids)), resource_ids)
        # Every build item and every model_settings entry names an object that
        # exists, so nothing dangles.
        object_ids = {el.get("id") for el in model.findall(".//m:object", ns)}
        items = {el.get("objectid") for el in model.findall(".//m:item", ns)}
        self.assertEqual(items, object_ids)
        self.assertEqual(
            {el.get("id") for el in settings.findall("object")}, object_ids
        )


class WeldTest(unittest.TestCase):
    """The weld merges the same point, not two points that are close.

    Caps and walls come off the same ring, so they meet on identical floats and
    nothing else needs merging. Rounding to a grid instead also merged corners
    that sat inside one grid cell, which folds the wall onto itself and leaves an
    edge carrying two triangles wound the same way. Where a sub-micron tip fell
    against that grid decided whether it happened, so one machine got a closed
    solid and another got two duplicate faces.
    """

    def test_corners_a_grid_would_merge_keep_their_own_vertices(self):
        # 8e-5 mm apart, the width of the heart's bottom tip: one grid cell at
        # 1e-4, two distinct points to a weld that only merges the same point.
        verts = np.array([[0.0, 0.0, 0.0], [0.0, 0.0, 0.0], [5.00004, 0.0, 0.0], [4.99996, 0.0, 0.0]])
        welded = Mesh(verts, np.array([[0, 2, 3]])).weld()
        self.assertEqual(len(welded.verts), 3, "the duplicate collapsed and the tip did not")

    def test_a_knife_edge_tip_extrudes_to_a_closed_solid(self):
        wedge = Polygon([(-5.0, 0.0), (5.0, 1e-4), (5.0, -1e-4)])
        ok, info = check_watertight(extrude(wedge, 0.0, 1.0))
        self.assertTrue(ok, info)

    def test_the_heart_tip_is_closed_at_every_size_it_is_offered_at(self):
        from textplate import icons

        for size in (5.0, 6.0, 8.0, 11.0, 16.0, 20.0, 30.0):
            with self.subTest(size=size):
                ok, info = check_watertight(extrude(icons.make("heart", size), 0.2, 1.0))
                self.assertTrue(ok, f"{size} mm: {info}")


if __name__ == "__main__":
    unittest.main()
