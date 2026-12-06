"""Procedural icon shapes (no external assets). Each returns a shapely geometry
centred on the origin whose largest dimension equals `size` mm."""

from __future__ import annotations

import math

import numpy as np
import shapely
from shapely.geometry import Point, Polygon
from shapely.ops import unary_union

from .geom import clean
from .icons_util import fit_size


def _heart(n: int = 96):
    t = np.linspace(0, 2 * np.pi, n, endpoint=False)
    x = 16 * np.sin(t) ** 3
    y = 13 * np.cos(t) - 5 * np.cos(2 * t) - 2 * np.cos(3 * t) - np.cos(4 * t)
    return Polygon(np.column_stack([x, y]))


def _star(points: int = 5, inner: float = 0.45):
    pts = []
    for i in range(points * 2):
        r = 1.0 if i % 2 == 0 else inner
        a = math.pi / 2 + i * math.pi / points
        pts.append((r * math.cos(a), r * math.sin(a)))
    return Polygon(pts)


def _crown():
    base = Polygon([(-1.0, -0.55), (1.0, -0.55), (1.0, 0.35), (0.55, -0.05),
                    (0.25, 0.75), (0.0, 0.05), (-0.25, 0.75), (-0.55, -0.05), (-1.0, 0.35)])
    dots = unary_union([
        Point(0.0, 0.95).buffer(0.16),
        Point(-0.62, 0.5).buffer(0.14),
        Point(0.62, 0.5).buffer(0.14),
    ])
    return unary_union([base, dots])


def _paw(pads: int = 4):
    main = Point(0, -0.25).buffer(0.52, resolution=48)
    toes = []
    for i, (dx, dy, r) in enumerate([(-0.62, 0.44, 0.24), (-0.24, 0.72, 0.26),
                                     (0.24, 0.72, 0.26), (0.62, 0.44, 0.24)][:pads]):
        toes.append(Point(dx, dy).buffer(r, resolution=48))
    return unary_union([main] + toes)


def _flower(petals: int = 6):
    """Rounded petals arranged around a small centre disc."""
    parts = []
    for i in range(petals):
        a = i * 2 * math.pi / petals
        cx, cy = 0.52 * math.cos(a), 0.52 * math.sin(a)
        petal = Point(cx, cy).buffer(0.34, resolution=64)
        petal = shapely.affinity.scale(petal, 1.0, 1.55, origin=(cx, cy))
        petal = shapely.affinity.rotate(petal, math.degrees(a) - 90, origin=(cx, cy))
        parts.append(petal)
    parts.append(Point(0, 0).buffer(0.34, resolution=64))
    return unary_union(parts)


def _moon():
    outer = Point(0, 0).buffer(1.0, resolution=96)
    inner = Point(0.42, 0.22).buffer(0.86, resolution=96)
    return outer.difference(inner)


def _smile():
    face = Point(0, 0).buffer(1.0, resolution=96)
    eyes = unary_union([Point(-0.34, 0.28).buffer(0.13, resolution=32),
                        Point(0.34, 0.28).buffer(0.13, resolution=32)])
    mouth = Point(0, 0.02).buffer(0.55, resolution=64).difference(Point(0, 0.42).buffer(0.62, resolution=64))
    mouth = mouth.intersection(Point(0, 0.02).buffer(0.56, resolution=64))
    return face.difference(eyes).difference(mouth)


def _sparkle():
    def four(r):
        pts = []
        for i in range(8):
            ang = i * math.pi / 4
            rad = r if i % 2 == 0 else r * 0.28
            pts.append((rad * math.cos(ang), rad * math.sin(ang)))
        return Polygon(pts)

    return unary_union([four(1.0), shapely.affinity.translate(four(0.42), 0.72, 0.66)])


def _circle():
    return Point(0, 0).buffer(0.5, resolution=96)


def _sun():
    core = Point(0, 0).buffer(0.52, resolution=64)
    rays = []
    for i in range(12):
        a = i * math.pi / 6
        tri = Polygon([(0.6 * math.cos(a - 0.16), 0.6 * math.sin(a - 0.16)),
                       (0.6 * math.cos(a + 0.16), 0.6 * math.sin(a + 0.16)),
                       (1.0 * math.cos(a), 1.0 * math.sin(a))])
        rays.append(tri)
    return unary_union([core] + rays)


def _lightning():
    return Polygon([(0.18, 1.0), (-0.55, -0.08), (-0.05, -0.08),
                    (-0.22, -1.0), (0.55, 0.12), (0.05, 0.12)])


def _crescent_star():
    moon = _moon()
    star = shapely.affinity.translate(
        shapely.affinity.scale(_star(5, 0.45), 0.42, 0.42, origin=(0, 0)), 0.45, 0.30
    )
    return unary_union([moon, star])


def _bear():
    head = Point(0, -0.1).buffer(0.62, resolution=64)
    ears = unary_union([Point(-0.5, 0.62).buffer(0.24, resolution=48),
                        Point(0.5, 0.62).buffer(0.24, resolution=48)])
    inner = unary_union([Point(-0.5, 0.62).buffer(0.11, resolution=32),
                         Point(0.5, 0.62).buffer(0.11, resolution=32)])
    eyes = unary_union([Point(-0.24, 0.12).buffer(0.09, resolution=32),
                        Point(0.24, 0.12).buffer(0.09, resolution=32)])
    muzzle = Point(0, -0.3).buffer(0.22, resolution=48)
    return unary_union([head, ears]).difference(inner).difference(eyes).difference(muzzle)


def _note():
    head = Point(0, 0).buffer(0.34, resolution=64)
    stem = Polygon([(0.26, 0.0), (0.4, 0.0), (0.4, 1.0), (0.26, 1.0)])
    flag = Polygon([(0.4, 1.0), (1.0, 0.72), (1.0, 0.45), (0.4, 0.7)])
    return unary_union([head, stem, flag])


def _gift():
    body = shapely.geometry.box(-0.75, -0.85, 0.75, 0.25)
    lid = shapely.geometry.box(-0.85, 0.25, 0.85, 0.5)
    ribbon_v = shapely.geometry.box(-0.12, -0.85, 0.12, 0.5)
    bow = unary_union([Point(-0.28, 0.68).buffer(0.26, resolution=48),
                       Point(0.28, 0.68).buffer(0.26, resolution=48)])
    knots = unary_union([Point(0, 0.62).difference(Point(0, 0.62).buffer(0.01))])
    return unary_union([body, lid, bow]).difference(ribbon_v)


ICONS = {
    "heart": _heart,
    "star": _star,
    "crown": _crown,
    "paw": _paw,
    "flower": _flower,
    "moon": _moon,
    "smile": _smile,
    "sparkle": _sparkle,
    "circle": _circle,
    "sun": _sun,
    "lightning": _lightning,
    "bear": _bear,
    "note": _note,
    "gift": _gift,
    "crescent-star": _crescent_star,
}


def make(name: str, size: float = 16.0):
    key = name.strip().lower()
    if key not in ICONS:
        raise KeyError(name)
    geom = ICONS[key]()
    if not geom.is_valid:
        geom = geom.buffer(0)
    return fit_size(clean(geom, eps=0.05), size)
