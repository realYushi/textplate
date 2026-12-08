"""Text -> outlines (TrueType/OpenType via FreeType) as shapely geometry.

Layout is done in "font pixels" (PX px per em via FreeType's scaled outlines)
and finally scaled px -> mm by ``size_mm / PX``, so ``size_mm`` is the em size
(the same meaning as OpenSCAD's ``text(size=...)``).

Supports multiple lines with per-line sizes, horizontal alignment, and optional
text-on-arc bending (``curve_deg``), which is handy for badge/name-plate looks.
"""

from __future__ import annotations

import glob
import os
import re
from dataclasses import dataclass, field
from functools import lru_cache

import numpy as np
import shapely
from shapely.geometry import MultiPolygon, Polygon

import freetype

from .geom import as_multipolygon, even_odd

PX = 1024  # flattening resolution (pixels per em)
CURVE_STEPS = 10  # segments per quadratic bezier

# macOS keeps fonts in these four, Linux in the XDG dirs and /usr/share/fonts,
# where the faces sit in per-family subdirectories. The last entry ships inside
# the package, so a wheel carries the same faces the site draws with and a
# machine with no Arial Black still gets one of them.
PKG_FONTS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fonts")
FONT_DIRS = [
    os.path.expanduser("~/Library/Fonts"),
    "/Library/Fonts",
    "/System/Library/Fonts",
    "/System/Library/Fonts/Supplemental",
    os.path.expanduser("~/.local/share/fonts"),
    os.path.expanduser("~/.fonts"),
    "/usr/local/share/fonts",
    "/usr/share/fonts",
    PKG_FONTS,
]

# Faces the package ships, in the order the fallback prefers them. Arial and
# Helvetica are not on a Linux box, so without this the last branch below picks
# whichever filename sorts first — 21 bundled faces, one of them arbitrary.
SHIPPED_FALLBACKS = ("DynaPuff", "AlfaSlabOne", "TitanOne", "Fredoka")

ALIASES = {
    "anton": "Impact",
    "bangers": "Arial Black",
    "bungee": "Arial Black",
    "chewy": "Chalkboard",
    "din": "DIN Alternate Bold",
    "din condensed": "DIN Condensed Bold",
    "futura": "Futura",
    "helvetica": "Helvetica",
    "impact": "Impact",
    "lobster": "Georgia Bold",
    "luckiest guy": "Arial Black",
    "marker": "Marker Felt",
    "oswald": "DIN Condensed Bold",
    "permanent marker": "Marker Felt",
    "roboto": "Helvetica",
    "rubik": "Avenir Next Condensed",
    "work sans": "Helvetica",
}


@lru_cache(maxsize=1)
def all_font_files() -> dict[str, str]:
    found: dict[str, str] = {}
    for d in FONT_DIRS:
        if not os.path.isdir(d):
            continue
        for pat in ("*.ttf", "*.otf", "*.ttc", "*.otc"):
            for p in sorted(glob.glob(os.path.join(d, "**", pat), recursive=True)):
                found.setdefault(os.path.splitext(os.path.basename(p))[0].lower(), p)
    return found


def list_fonts() -> list[str]:
    return sorted(os.path.splitext(os.path.basename(p))[0] for p in all_font_files().values())


@lru_cache(maxsize=256)
def _resolve(name: str | None) -> tuple[str, str | None]:
    """(path, note) for a font name. The note is set only when a face other than
    the one asked for comes back.

    Every branch below can substitute, and none of them used to say so: asking
    for `"Oswald ExtraBold"` on a Mac printed `text: Hi [Arial Black.ttf]` and
    nothing else, because the fallback list ends at `next(iter(files.values()))`
    — whichever face sorts first. That is the one thing a caller cannot see for
    themselves, so it is the one thing this has to report.
    """
    files = all_font_files()
    if name and os.path.isfile(name):
        return name, None
    if name and _is_path(name):
        # A caller who names a path means that file. Falling through to the
        # index turns `/nope/missing.ttf` into a name search that misses and
        # then substitutes Arial Black, so the one thing they were explicit
        # about is the one thing ignored.
        raise FileNotFoundError(
            f"No font at {name}. Pass a path that exists, or a family name that "
            "`textplate fonts` lists."
        )
    if name:
        knob = ALIASES.get(name.strip().lower(), name.strip())
        # A bare `Impact.ttf` is a face name with an extension on it — people
        # copy the filename off a font site, and the README documents it. The
        # index holds stems, so the extension has to come off or the lookup
        # misses and the build substitutes Arial Black without saying so.
        stem = knob.lower()
        for ext in (".ttf", ".otf", ".ttc"):
            if stem.endswith(ext):
                stem = stem[: -len(ext)]
                break
        for key in (stem, f"{stem} bold", f"{stem} black"):
            if key in files:
                return files[key], None
        for key in files:
            if key.startswith(stem):
                return files[key], None
        for key in files:
            if stem in key:
                return files[key], None
        # People type "DejaVu Sans Bold"; the file is DejaVuSans-Bold.ttf. The
        # separator is not part of the name, so compare without one before
        # declaring the font missing — otherwise a face that IS installed gets
        # reported as absent, which is the one wrong answer worse than silence.
        flat = _flat(stem)
        for key in files:
            if _flat(key) == flat:
                return files[key], None
        for key in files:
            flat_key = _flat(key)
            if flat_key.startswith(flat) or flat in flat_key:
                return files[key], None
    for cand in ("arial black", "arial bold", "helvetica", "arial"):
        if cand in files:
            return files[cand], _fallback_note(name, files[cand])
    for face in SHIPPED_FALLBACKS:
        path = os.path.join(PKG_FONTS, f"{face}.ttf")
        if os.path.isfile(path):
            return path, _fallback_note(name, path)
    if files:
        path = next(iter(files.values()))
        return path, _fallback_note(name, path)
    raise FileNotFoundError(
        "No usable font found. Drop a .ttf/.otf into textplate/fonts/, or pass an absolute path."
    )


def _is_path(name: str) -> bool:
    """True when the argument can only mean a file, not a face name.

    A bare `Impact.ttf` is how people copy a filename off a font site, and it is
    documented to resolve through the index, so only a separator makes it a
    path.
    """
    return os.sep in name or (os.altsep is not None and os.altsep in name)


def _flat(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.lower())


def _fallback_note(asked: str | None, path: str) -> str:
    got = os.path.splitext(os.path.basename(path))[0]
    if asked:
        return f'font "{asked}" not found — using {got} (pass --font <path> to choose)'
    return f"default font not found — using {got} (pass --font <path> to choose)"


def resolve_font(name: str | None) -> str:
    return _resolve(name)[0]


def resolve_font_note(name: str | None) -> str | None:
    """What was substituted, or None when the caller got what they asked for."""
    return _resolve(name)[1]


@lru_cache(maxsize=32)
def _face(path: str) -> freetype.Face:
    face = freetype.Face(path)
    face.set_char_size(PX * 64)
    return face


def _quad(p0, p1, p2, steps=CURVE_STEPS):
    a, b, c = (np.array(p, float) for p in (p0, p1, p2))
    return [tuple((1 - t) ** 2 * a + 2 * (1 - t) * t * b + t**2 * c) for t in np.linspace(0, 1, steps + 1)[1:]]


def _contour(pts, tags) -> list[tuple[float, float]]:
    n = len(pts)
    if n < 3:
        return []
    off = next((i for i in range(n) if tags[i] & 1), None)
    if off is None:
        pts = [((pts[i][0] + pts[(i + 1) % n][0]) / 2, (pts[i][1] + pts[(i + 1) % n][1]) / 2) for i in range(n)]
        tags, off = [1] * n, 0
    pts = list(pts[off:]) + list(pts[:off])
    tags = list(tags[off:]) + list(tags[:off])
    out = [tuple(pts[0])]
    cur, i = tuple(pts[0]), 1
    while i <= n:
        p, tag = pts[i % n], tags[i % n]
        if tag & 1:
            out.append(tuple(p))
            cur, i = tuple(p), i + 1
        else:
            nxt, ntag = pts[(i + 1) % n], tags[(i + 1) % n]
            if ntag & 1:
                out.extend(_quad(cur, p, nxt))
                cur, i = tuple(nxt), i + 2
            else:
                mid = ((p[0] + nxt[0]) / 2, (p[1] + nxt[1]) / 2)
                out.extend(_quad(cur, p, mid))
                cur, i = mid, i + 1
    if out[0] != out[-1]:
        out.append(out[0])
    return out


def _glyph_rings(face: freetype.Face, index: int) -> list[list[tuple[float, float]]]:
    face.load_glyph(index, freetype.FT_LOAD_NO_HINTING | freetype.FT_LOAD_NO_BITMAP)
    ol = face.glyph.outline
    pts = [(x / 64.0, y / 64.0) for x, y in ol.points]
    rings, start = [], 0
    for end in ol.contours:
        seg = _contour(pts[start : end + 1], ol.tags[start : end + 1])
        start = end + 1
        if len(seg) >= 4:
            rings.append(seg)
    return rings


@dataclass
class ShapedText:
    geom: object  # stacked union of all lines
    lines: list = field(default_factory=list)  # per-line geometry, already placed
    line_heights: list = field(default_factory=list)
    em_mm: float = 10.0
    font_path: str = ""
    curve_deg: float = 0.0

    @property
    def width(self) -> float:
        return self.geom.bounds[2] - self.geom.bounds[0] if not self.geom.is_empty else 0.0

    @property
    def height(self) -> float:
        return self.geom.bounds[3] - self.geom.bounds[1] if not self.geom.is_empty else 0.0


def _line_rings(face, line: str, size_mm: float, letter_spacing: float, uppercase: bool):
    """[(rings_mm, pen_mm)] for one line, origin at the line start baseline."""
    k = size_mm / PX
    out = []
    pen = 0.0
    prev = None
    for ch in line.upper() if uppercase else line:
        idx = face.get_char_index(ch)
        if not idx and ch != " ":
            idx = face.get_char_index("?")
        if not idx:
            pen += size_mm * 0.3
            continue
        if prev is not None:
            pen += face.get_kerning(prev, idx, freetype.FT_KERNING_DEFAULT).x / 64.0 * k
        rings = [[(x * k, y * k) for x, y in ring] for ring in _glyph_rings(face, idx)]
        adv = face.glyph.advance.x / 64.0 * k
        out.append((rings, pen, adv))
        pen += adv + letter_spacing
        prev = idx
    return out, max(pen - letter_spacing, 0.0)


def shape_text(
    text: str,
    font: str | None = None,
    size_mm: float | list[float] = 10.0,
    letter_spacing: float = 0.0,
    align: str = "center",
    uppercase: bool = False,
    line_gap: float = 0.8,
    curve_deg: float = 0.0,
) -> ShapedText:
    """Shape and stack a (possibly multi-line) string; result centred on (0,0)."""
    path = resolve_font(font)
    face = _face(path)
    lines = [ln for ln in text.split("\n")] or [""]
    sizes = [size_mm] * len(lines) if not isinstance(size_mm, (list, tuple)) else list(size_mm)
    sizes += [sizes[-1]] * (len(lines) - len(sizes))

    laid = [_line_rings(face, ln, sizes[i], letter_spacing, uppercase) for i, ln in enumerate(lines)]
    total_adv = max((adv for chars, adv in laid), default=0.0)

    # arc radius shared by all lines so they stay concentric
    R = None
    if abs(curve_deg) > 0.01 and total_adv > 0:
        R = total_adv / np.radians(abs(curve_deg))
        sign = 1.0 if curve_deg > 0 else -1.0

    line_geoms, line_heights = [], []
    y_top = None
    for li, (chars, adv) in enumerate(laid):
        rings: list[list[tuple[float, float]]] = []
        base_dy = 0.0 if y_top is None else -y_top
        for glyph_rings, pen, gadv in chars:
            for ring in glyph_rings:
                if R is None:
                    rings.append([(pen + x, y + base_dy) for x, y in ring])
                else:
                    s = pen + gadv / 2 - adv / 2
                    phi = sign * s / R
                    ca, sa = np.cos(phi), np.sin(phi)
                    cx, cy = R * np.sin(phi), sign * (R * np.cos(phi) - R)
                    placed = []
                    for x, y in ring:
                        lx, ly = x - gadv / 2, y
                        rx = lx * ca + ly * sa * sign
                        ry = -lx * sa * sign + ly * ca
                        placed.append((cx + rx, cy + ry + base_dy))
                    rings.append(placed)
        if not rings:
            raise ValueError(f"text line {li + 1} produced no geometry (empty string?)")
        geom = as_multipolygon(even_odd(rings))
        minx, miny, maxx, maxy = geom.bounds
        dx = {"left": -minx, "right": -maxx}.get(align, -(minx + maxx) / 2)
        geom = shapely.affinity.translate(geom, xoff=dx)
        line_geoms.append(geom)
        line_heights.append(maxy - miny)
        y_top = y_top - (line_heights[-1] + line_gap) if y_top is not None else 0.0
        if li == 0:
            y_top = -(line_heights[-1] + line_gap)

    # centre the whole block on the origin (line 1 keeps the top position)
    total_h = sum(line_heights) + line_gap * (len(line_geoms) - 1)
    shifted = []
    cursor = total_h / 2  # y of the top edge, walking downwards
    for g, h in zip(line_geoms, line_heights):
        target_top = cursor
        target_bottom = cursor - h
        minx, miny, maxx, maxy = g.bounds
        dy = (target_bottom + target_top) / 2 - (miny + maxy) / 2
        shifted.append(shapely.affinity.translate(g, yoff=dy))
        cursor -= h + line_gap

    geom = shapely.union_all(shifted)

    return ShapedText(
        geom=as_multipolygon(geom),
        lines=shifted,
        line_heights=line_heights,
        em_mm=sizes[0],
        font_path=path,
        curve_deg=curve_deg,
    )
