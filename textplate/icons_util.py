"""Small helpers shared by icons.py (kept separate to avoid import cycles)."""

from __future__ import annotations

import shapely


def fit_size(geom, size: float):
    """Scale `geom` so its largest bounding-box dimension equals `size` and
    recentre it on the origin."""
    minx, miny, maxx, maxy = geom.bounds
    d = max(maxx - minx, maxy - miny)
    if d <= 0:
        return geom
    g = shapely.affinity.scale(geom, xfact=size / d, yfact=size / d, origin="center")
    g = shapely.affinity.translate(g, xoff=-(g.bounds[0] + g.bounds[2]) / 2,
                                   yoff=-(g.bounds[1] + g.bounds[3]) / 2)
    return g
