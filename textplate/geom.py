"""2D -> 3D geometry helpers: shapes, extrusion, triangulation, mesh writers.

Conventions
-----------
* All 2D coordinates are millimetres in the XY plane, Z is height ("up"),
  matching OpenSCAD/Bambu conventions (model sits on Z=0).
* A "shape" is a shapely Polygon/MultiPolygon. Holes are interior rings.
* A "part" is (shape, z0, z1, colour, name) extruded between z0 and z1.
"""

from __future__ import annotations

import math
import struct
import zipfile
from dataclasses import dataclass
from typing import Iterable, Sequence

import numpy as np
import shapely
from shapely.geometry import (
    GeometryCollection,
    LinearRing,
    MultiPolygon,
    Point,
    Polygon,
)
from shapely.geometry.polygon import orient
from shapely.ops import unary_union

EPS = 0.02  # mm, crack-closing buffer used before meshing


# --------------------------------------------------------------------------
# shape utilities
# --------------------------------------------------------------------------
def iter_polygons(geom) -> Iterable[Polygon]:
    """Yield every Polygon inside a (multi)geometry, recursively."""
    if geom is None or geom.is_empty:
        return
    if isinstance(geom, Polygon):
        if not geom.is_empty:
            # canonical orientation: exterior CCW, holes CW. shapely's buffer /
            # overlay output is not consistent, and the wall winding depends on it.
            yield orient(geom, 1.0)
    elif isinstance(geom, (MultiPolygon, GeometryCollection)):
        for g in geom.geoms:
            yield from iter_polygons(g)
    elif hasattr(geom, "geoms"):
        for g in geom.geoms:
            yield from iter_polygons(g)


def as_multipolygon(geom) -> MultiPolygon:
    if geom is None or geom.is_empty:
        return MultiPolygon()
    if isinstance(geom, Polygon):
        return MultiPolygon([geom])
    if isinstance(geom, MultiPolygon):
        return geom
    return MultiPolygon([p for p in iter_polygons(geom)])


def even_odd(rings: Sequence[Sequence[tuple[float, float]]]) -> GeometryCollection:
    """Combine closed polylines with the even-odd rule (TrueType fill rule)."""
    acc = GeometryCollection()
    for ring in rings:
        if len(ring) < 3:
            continue
        poly = Polygon(ring)
        if not poly.is_valid:
            poly = poly.buffer(0)
        if poly.is_empty:
            continue
        acc = acc.symmetric_difference(poly) if not acc.is_empty else poly
    return acc


def clean(geom, eps: float = EPS):
    """Union and close sub-eps cracks (coincident-but-not-equal glyph edges).

    The buffer/buffer round-trip makes neighbouring contours share exactly the
    same vertices, which keeps the later mesh watertight.
    """
    if geom is None or geom.is_empty:
        return GeometryCollection()
    out = geom.buffer(eps, join_style="round", mitre_limit=1.0).buffer(
        -eps, join_style="round", mitre_limit=1.0
    )
    return unary_union(out) if not out.is_empty else out


def scale_about(geom, factor: float, origin=(0.0, 0.0)):
    from shapely import affinity

    return affinity.scale(geom, xfact=factor, yfact=factor, origin=origin)


def translate(geom, dx: float, dy: float):
    from shapely import affinity

    return affinity.translate(geom, xoff=dx, yoff=dy)


def rotate_about(geom, degrees: float, origin=(0.0, 0.0)):
    from shapely import affinity

    return affinity.rotate(geom, degrees, origin=origin, use_radians=False)


def ring_annulus(cx, cy, r_out, r_in) -> Polygon:
    from shapely.geometry import Point as P

    outer = P(cx, cy).buffer(r_out, quad_segs=128)
    if r_in > 0:
        inner = P(cx, cy).buffer(r_in, quad_segs=128)
        return outer.difference(inner)
    return outer


# --------------------------------------------------------------------------
# triangulation
# --------------------------------------------------------------------------
def triangulate(poly: Polygon) -> np.ndarray:
    """Constrained Delaunay triangulation of a polygon (holes respected).

    Returns an (n, 3, 2) float array of triangles that lie inside `poly`.
    """
    poly = poly.buffer(0) if not poly.is_valid else poly
    if poly.is_empty:
        return np.zeros((0, 3, 2))
    poly = orient(poly, 1.0)
    tris = shapely.constrained_delaunay_triangles(poly)
    out = []
    for t in iter_triangles(tris):
        c = t.representative_point()
        if not (poly.contains(c) or poly.touches(c)):
            continue
        a, b, c2 = np.asarray(t.exterior.coords)[:3]
        # normalise to CCW so cap winding is deterministic (shapely gives
        # triangles in arbitrary orientation)
        if (b[0] - a[0]) * (c2[1] - a[1]) - (b[1] - a[1]) * (c2[0] - a[0]) < 0:
            b, c2 = c2, b
        out.append(np.stack([a, b, c2]))
    if not out:
        return np.zeros((0, 3, 2))
    return np.stack(out)


def iter_triangles(geom):
    if geom is None or geom.is_empty:
        return
    if isinstance(geom, Polygon):
        yield geom
        return
    if hasattr(geom, "geoms"):
        for g in geom.geoms:
            yield from iter_triangles(g)


# --------------------------------------------------------------------------
# extrusion -> mesh
# --------------------------------------------------------------------------
@dataclass
class Mesh:
    verts: np.ndarray  # (n,3) float
    tris: np.ndarray  # (m,3) int

    def flipped(self):
        return Mesh(self.verts, self.tris[:, ::-1])

    def weld(self) -> "Mesh":
        """Merge vertices that are the same point (caps and walls are built apart).

        Exact, not to a tolerance. Rounding to a grid of 1e-4 mm also merged a
        boundary's two corners when they sat closer than that, which folded the
        wall onto itself and left an edge shared by two triangles wound the same
        way. Whether a tip landed inside one grid cell or across two decided
        whether the mesh was closed, so the same design came out hole-free on
        one machine and with duplicate faces on another. Identical input floats
        give an identical mesh everywhere, and a tip keeps its own corners.
        """
        if len(self.verts) == 0:
            return self
        key = self.verts + 0.0  # -0.0 and 0.0 are the same point
        uniq, inv = np.unique(key, axis=0, return_inverse=True)
        tris = inv.reshape(-1)[self.tris]
        keep = (
            (tris[:, 0] != tris[:, 1])
            & (tris[:, 1] != tris[:, 2])
            & (tris[:, 0] != tris[:, 2])
        )
        return Mesh(uniq, tris[keep])

    def __add__(self, other: "Mesh") -> "Mesh":
        if len(self.verts) == 0:
            return other
        if len(other.verts) == 0:
            return self
        tris = np.vstack([self.tris, other.tris + len(self.verts)])
        return Mesh(np.vstack([self.verts, other.verts]), tris)


EMPTY_MESH = Mesh(np.zeros((0, 3)), np.zeros((0, 3), dtype=np.int64))


def _walls(shape: Polygon, z0: float, z1: float) -> Mesh:
    """Vertical walls for every ring of `shape`, wound so normals face out."""
    verts, tris = [], []
    base = 0
    rings = [shape.exterior] + list(shape.interiors)
    for ring in rings:
        pts = np.asarray(ring.coords)[:-1]  # drop duplicated closing point
        if len(pts) < 3:
            continue
        n = len(pts)
        v = np.zeros((2 * n, 3))
        v[:n, :2] = pts
        v[:n, 2] = z0
        v[n:, :2] = pts
        v[n:, 2] = z1
        i = np.arange(n)
        j = (i + 1) % n
        t = np.vstack(
            [
                np.stack([i, j, i + n], axis=1),
                np.stack([j, j + n, i + n], axis=1),
            ]
        )
        verts.append(v)
        tris.append(t + base)
        base += 2 * n
    if not verts:
        return EMPTY_MESH
    return Mesh(np.vstack(verts), np.vstack(tris))


def _cap(shape: Polygon, z: float, up: bool) -> Mesh:
    tris2 = triangulate(shape)
    if len(tris2) == 0:
        return EMPTY_MESH
    verts = np.column_stack([tris2.reshape(-1, 2), np.full(tris2.size // 2, z)])
    idx = np.arange(len(verts)).reshape(-1, 3)
    if not up:
        idx = idx[:, ::-1]
    return Mesh(verts, idx)


def extrude(shape, z0: float, z1: float) -> Mesh:
    """Watertight solid of `shape` between z0..z1 (top/bottom caps + walls)."""
    mesh = EMPTY_MESH
    for poly in iter_polygons(shape):
        mesh = mesh + _walls(poly, z0, z1)
        mesh = mesh + _cap(poly, z0, up=False)
        mesh = mesh + _cap(poly, z1, up=True)
    return mesh.weld()


def extrude_with_blind_holes(shape, z0: float, z1: float, depth: float, holes=None) -> Mesh:
    """Solid of `shape` where `holes` (circles) are drilled from the BOTTOM up
    to z0+depth. Used for press-fit magnet pockets.

    Each hole has to sit inside `shape`. One that crosses the edge would be
    drilled with a wall where there is no material, leaving the shell open
    along that edge (measured: 384 unpaired edges on a two-pocket plate), so
    the ones that do not fit are dropped here. Callers that can tell the user
    should check first and say so; this is the backstop, not the message.
    """
    mesh = EMPTY_MESH
    polys = list(iter_polygons(shape))
    holes = [g for g in (holes or []) if any(poly.contains(g) for poly in polys)]
    hole_union = unary_union(holes) if holes else GeometryCollection()
    for poly in polys:
        mesh = mesh + _walls(poly, z0, z1)
        bottom = poly.difference(hole_union) if not hole_union.is_empty else poly
        mesh = mesh + _cap(bottom, z0, up=False)
        mesh = mesh + _cap(poly, z1, up=True)
    if not hole_union.is_empty:
        zt = z0 + depth
        for h in iter_polygons(hole_union):
            n = len(h.exterior.coords) - 1
            pts = np.asarray(h.exterior.coords)[:-1]
            v = np.zeros((2 * n, 3))
            v[:n, :2] = pts
            v[:n, 2] = z0
            v[n:, :2] = pts
            v[n:, 2] = zt
            i = np.arange(n)
            j = (i + 1) % n
            t = np.vstack(
                [np.stack([i, j, i + n], axis=1), np.stack([j, j + n, i + n], axis=1)]
            )
            mesh = mesh + Mesh(v, t[:, ::-1])  # inward-facing walls
            mesh = mesh + _cap(h, zt, up=False)
    return mesh.weld()


# --------------------------------------------------------------------------
# writers
# --------------------------------------------------------------------------
def write_stl(path: str, mesh: Mesh, name: str = "plate") -> None:
    if len(mesh.tris) == 0:
        raise ValueError("empty mesh")
    v = mesh.verts[mesh.tris]  # (m,3,3)
    n = np.cross(v[:, 1] - v[:, 0], v[:, 2] - v[:, 0])
    ln = np.linalg.norm(n, axis=1)
    ln[ln == 0] = 1.0
    n = n / ln[:, None]
    rec = np.zeros(
        len(mesh.tris),
        dtype=[("n", "<f4", 3), ("v", "<f4", (3, 3)), ("attr", "<u2")],
    )
    rec["n"] = n
    rec["v"] = v
    with open(path, "wb") as f:
        f.write(name.encode("ascii", "replace")[:79].ljust(80, b" "))
        f.write(struct.pack("<I", len(mesh.tris)))
        f.write(rec.tobytes())
    if len(rec.tobytes()) != len(mesh.tris) * 50:  # pragma: no cover
        raise RuntimeError("stl size mismatch")


def write_obj(path: str, parts: Sequence[tuple[str, Mesh]]) -> None:
    with open(path, "w", encoding="utf-8") as f:
        f.write("# generated by textplate\n")
        # `first` is the 1-based OBJ index of this part's first vertex. It was
        # offset by one less, which wrote index 0 into every face and pointed
        # each part at the vertex before its own.
        first = 1
        for name, mesh in parts:
            f.write(f"o {name}\n")
            for x, y, z in mesh.verts:
                f.write(f"v {x:.5f} {y:.5f} {z:.5f}\n")
            for a, b, c in mesh.tris + first:
                f.write(f"f {a} {b} {c}\n")
            first += len(mesh.verts)


_CT = """<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
 <Default Extension="config" ContentType="text/xml"/>
</Types>
"""

_RELS = """<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>
"""


def _fmt(x: float) -> str:
    s = f"{x:.5f}".rstrip("0").rstrip(".")
    return s if s not in ("", "-0") else "0"


def write_3mf(path: str, parts: Sequence[tuple[str, Mesh, str]]) -> None:
    """Multi-object 3MF; one object per part, one extruder per part.

    `parts` entries are (name, mesh, colour). Bambu/Orca read the extruder
    assignment from Metadata/model_settings.config, which we also write.

    Object ids start at 2, because `<basematerials id="1">` is a resource too
    and resources share one id space. With objects at 1..n the file has two
    resources called 1, and lib3mf — the reference reader, and the one Bambu
    Studio's core-spec path follows — refuses the whole file with "Duplicate
    Resource ID".
    """
    first = 2  # 1 is the basematerials group
    mats, mesh_xml, objects, settings = [], [], [], []
    for idx, (name, mesh, colour) in enumerate(parts, start=1):
        oid = first + idx - 1
        mats.append(f'  <base name="{colour}" displaycolor="{colour}FF"/>')
        objects.append(
            f'  <object id="{oid}" type="model" name="{name}" '
            f'pid="1" pindex="{idx - 1}">\n'
            f"   <mesh>\n    <vertices>\n"
            + "".join(
                f'     <vertex x="{_fmt(x)}" y="{_fmt(y)}" z="{_fmt(z)}"/>\n'
                for x, y, z in mesh.verts
            )
            + "    </vertices>\n    <triangles>\n"
            + "".join(
                f'     <triangle v1="{a}" v2="{b}" v3="{c}"/>\n'
                for a, b, c in mesh.tris
            )
            + "    </triangles>\n   </mesh>\n  </object>"
        )
        settings.append(
            f'  <object id="{oid}">\n'
            f'   <metadata key="name" value="{name}"/>\n'
            f'   <metadata key="extruder" value="{idx}"/>\n'
            f"  </object>"
        )
    model = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<model unit="millimeter" xml:lang="en-US" '
        'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n'
        ' <metadata name="Application">textplate</metadata>\n'
        " <resources>\n"
        '  <basematerials id="1">\n' + "\n".join(mats) + "\n  </basematerials>\n"
        + "\n".join(objects)
        + "\n </resources>\n <build>\n"
        + "".join(f'  <item objectid="{first + i}"/>\n' for i in range(len(parts)))
        + " </build>\n</model>\n"
    )
    model_settings = (
        '<?xml version="1.0" encoding="UTF-8"?>\n<config>\n'
        + "\n".join(settings)
        + "\n</config>\n"
    )
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", _CT)
        z.writestr("_rels/.rels", _RELS)
        z.writestr("3D/3dmodel.model", model)
        z.writestr("Metadata/model_settings.config", model_settings)
        z.writestr("Metadata/textplate.txt", "made with textplate\n")


def write_svg(path: str, layers: Sequence[tuple[str, object, str, str]]) -> None:
    """Debug/preview SVG. layers = (name, shape, fill, stroke)."""
    geoms = [g for _, g, _, _ in layers if g is not None and not g.is_empty]
    if not geoms:
        return
    minx, miny, maxx, maxy = unary_union(geoms).bounds
    pad = 4.0
    w, h = maxx - minx + 2 * pad, maxy - miny + 2 * pad
    out = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{w:.2f}mm" '
        f'height="{h:.2f}mm" viewBox="{minx - pad:.3f} {-maxy - pad:.3f} '
        f'{w:.3f} {h:.3f}">',
        '<g transform="scale(1,-1)">',
    ]
    for name, geom, fill, stroke in layers:
        if geom is None or geom.is_empty:
            continue
        out.append(f'<g fill="{fill}" stroke="{stroke}" stroke-width="0.1">')
        for poly in iter_polygons(geom):
            d = _ring_path(poly.exterior)
            for hole in poly.interiors:
                d += " " + _ring_path(hole)
            out.append(f'<path d="{d}" fill-rule="evenodd"/>')
        out.append("</g>")
    out += ["</g>", "</svg>"]
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(out))


def _ring_path(ring) -> str:
    pts = list(ring.coords)
    if len(pts) < 3:
        return ""
    head = f"M {pts[0][0]:.4f} {pts[0][1]:.4f} L "
    body = " ".join(f"{x:.4f} {y:.4f}" for x, y in pts[1:])
    return head + body + " Z"


def signed_volume(mesh: Mesh) -> float:
    """Volume via the divergence theorem; >0 means outward-facing normals."""
    if len(mesh.tris) == 0:
        return 0.0
    v = mesh.verts[mesh.tris]
    a, b, c = v[:, 0], v[:, 1], v[:, 2]
    return float(np.einsum("ij,ij->i", a, np.cross(b, c)).sum() / 6.0)


def check_watertight(mesh: Mesh) -> tuple[bool, dict]:
    """Verify every edge is shared by exactly two triangles, in opposite order."""
    if len(mesh.tris) == 0:
        return False, {"error": "empty mesh"}
    e = np.vstack([mesh.tris[:, [0, 1]], mesh.tris[:, [1, 2]], mesh.tris[:, [2, 0]]])
    fwd = {}
    bad = 0
    for a, b in e:
        key = (int(a), int(b))
        fwd[key] = fwd.get(key, 0) + 1
    open_edges = 0
    for (a, b), n in fwd.items():
        if n != 1:
            bad += 1
        if fwd.get((b, a), 0) != n:
            open_edges += 1
    return (bad == 0 and open_edges == 0), {
        "tris": int(len(mesh.tris)),
        "verts": int(len(mesh.verts)),
        "duplicate_directed_edges": bad,
        "unpaired_edges": open_edges,
    }
