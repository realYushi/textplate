"""Keychain model assembly: config -> extruded, coloured parts."""

from __future__ import annotations

import json
import math
import os
from dataclasses import asdict, dataclass, field, fields
from typing import Any, Callable, Optional

import shapely
from shapely.geometry import Point, box
from shapely.ops import unary_union

from . import icons
from .geom import (
    EMPTY_MESH,
    Mesh,
    clean,
    extrude,
    extrude_with_blind_holes,
    iter_polygons,
    translate,
)
from .text import resolve_font_note, shape_text

OV = 0.15  # parts interpenetrate by this much so slicers union them cleanly

# A 0.4 mm nozzle struggles below this stroke width. web/core.js names the same
# number as THIN_STROKE_MM and tests/test_cli.py compares the two, because they
# were 1.0 here against 0.45 there: `make` called a 0.98 mm stroke risky (2.5
# extrusion lines) on designs the app called fine.
THIN_STROKE_MM = 0.45


# --------------------------------------------------------------------------
# configuration
# --------------------------------------------------------------------------
@dataclass
class Config:
    # ---- text -----------------------------------------------------------
    text: str = "Happy Birthday\nMy Sweetheart"
    font: str = "Arial Black"
    size_line1: float = 7.5
    size_line2: float = 7.5  # every line after the first
    letter_spacing: float = 0.0
    line_gap: float = 0.8
    uppercase: bool = False
    align: str = "center"  # left | center | right
    curve_deg: float = 0.0  # >0 bends text upward (badge style)

    # ---- base plate -----------------------------------------------------
    outline: float = 2.6  # plate margin around the text
    base_height: float = 3.0
    base_color: str = "#D6202A"

    # ---- text relief ----------------------------------------------------
    mode: str = "raised"  # raised | engraved
    raise_height: float = 0.8
    text_color: str = "#FFFFFF"
    inlay: bool = False  # engraved only: fill the recess flush with the plate

    # ---- overall size ---------------------------------------------------
    max_width: float = 0.0  # 0 = unconstrained; >0 shrinks the design to fit
    scale: float = 1.0

    # ---- icon slots -----------------------------------------------------
    # One glyph per side, each independently empty. `icon_slots()` normalises it.
    icons: dict[str, str] = field(default_factory=dict)
    icon_size: float = 16.0
    icon_color: str = "#FFFFFF"
    icon_gap: float = 0.8
    icon_height: float = 0.8  # 0 = same as raise_height

    # ---- keyring --------------------------------------------------------
    ring: bool = True
    ring_style: str = "tab"  # tab | hole | slot
    ring_side: str = "left"  # left | right | top
    ring_hole: float = 4.0
    ring_wall: float = 2.4
    ring_slot: float = 1.5  # slot hole length as a multiple of ring_hole

    # ---- magnets --------------------------------------------------------
    magnet: bool = False
    magnet_diameter: float = 6.0
    magnet_depth: float = 2.0
    magnet_count: int = 1
    magnet_spacing: float = 14.0

    # ---- output ---------------------------------------------------------
    out_dir: str = ""
    name: str = "plate"
    preview: bool = True

    def __post_init__(self):
        if not self.out_dir:
            self.out_dir = os.path.join(os.getcwd(), "out")

    @classmethod
    def load(cls, path: str, notes: list[str] | None = None) -> "Config":
        """Read a config, whichever side wrote it.

        A file the web app wrote is camelCase, so reading it with the snake_case
        field list silently dropped every key and returned the defaults. That is
        the worst failure mode there is, because it produces a plausible
        keychain that is not the one on screen. Detect by spelling and convert;
        `notes` collects what the conversion had to drop.

        The import is local: `textplate.config` imports this module, so a
        module-level import would be circular.
        """
        from .config import load_data

        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        return load_data(data, notes)

    def save(self, path: str, web: bool = False) -> None:
        """Write the config. `web=True` writes the camelCase the app reads."""
        if web:
            from .config import to_web

            payload = to_web(self)
        else:
            payload = asdict(self)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=2, ensure_ascii=False)

    def update(self, **kw: Any) -> "Config":
        data = asdict(self)
        data.update({k: v for k, v in kw.items() if k in data})
        return Config(**data)


# Display order, and the only sides the model knows. One list so the picker, the
# CLI and the geometry loop cannot disagree about what the sides are.
ICON_SIDES = ("left", "right", "top", "bottom")

# The spellings an old config may carry. `inner-left` / `inner-right` were the
# names in the first release and are still in files on disk.
LEGACY_SIDES = {"inner-left": "left", "inner-right": "right"}


def icon_slots(cfg: "Config") -> dict[str, str]:
    """Read the four icon slots, normalised.

    Always returns all four keys. A sparse map is fine (that is what the CLI
    takes), and `"none"` reads as empty so an exported config and a hand-written
    one behave the same.
    """
    out = {}
    for side in ICON_SIDES:
        raw = str((cfg.icons or {}).get(side) or "").strip()
        out[side] = "" if raw.lower() == "none" else raw
    return out


def _fold_legacy_icon(data: dict) -> dict:
    """Move a pre-four-slot `icon` / `icon_side` pair onto the `icons` map.

    Configs written before the slots existed carry one icon and the side it sat
    on. Folding on read is what lets those files keep working now that the
    single-icon fields are gone, and it is done on LOAD so no build path has to
    know the old shape. An explicit non-empty `icons` wins: only a missing or
    empty map falls back to the legacy pair.
    """
    if not isinstance(data, dict):
        return data
    out = dict(data)
    name = str(out.pop("icon", "") or "").strip()
    raw_side = str(out.pop("icon_side", "") or "").strip()
    if not name or name.lower() == "none":
        return out
    slots = out.get("icons")
    slots = dict(slots) if isinstance(slots, dict) else {}
    if any(str(v or "").strip() for v in slots.values()):
        return out
    # No side recorded means the old default, which was `left`. Dropping the
    # icon instead would silently lose it on a config that never named a side.
    side = LEGACY_SIDES.get(raw_side, raw_side or "left")
    if side in ICON_SIDES:
        slots[side] = name
    out["icons"] = slots
    return out


# --------------------------------------------------------------------------
# parts / build
# --------------------------------------------------------------------------
@dataclass
class Part:
    name: str
    shape: object
    z0: float
    z1: float
    color: str = "#FFFFFF"
    mesher: Optional[Callable[[], Mesh]] = None

    def mesh(self) -> Mesh:
        return self.mesher() if self.mesher else extrude(self.shape, self.z0, self.z1)


@dataclass
class Build:
    parts: list[Part]
    base_2d: object
    relief_2d: object
    info: dict
    warnings: list[str] = field(default_factory=list)

    def mesh_all(self) -> Mesh:
        m = EMPTY_MESH
        for p in self.parts:
            m = m + p.mesh()
        return m

    @property
    def flat_size(self) -> tuple[float, float]:
        g = unary_union([p.shape for p in self.parts if not p.shape.is_empty])
        b = g.bounds
        return (b[2] - b[0], b[3] - b[1])


def _make_ear(cfg: Config, cx: float, cy: float):
    """Return (ear_geometry, hole_geometry) for the keyring tab."""
    d, wall = cfg.ring_hole, cfg.ring_wall
    r_hole, r_out = d / 2, d / 2 + wall
    if cfg.ring_style == "slot":
        hole = unary_union(
            [
                Point(cx, cy).buffer(r_hole, quad_segs=96),
                box(cx - d * cfg.ring_slot / 2, cy - r_hole, cx + d * cfg.ring_slot / 2, cy + r_hole),
            ]
        )
        hole = clean(hole, eps=0.01)
        ear = clean(hole.buffer(wall, join_style="mitre", quad_segs=96), eps=0.01)
    elif cfg.ring_style in ("tab", "hole"):
        hole = Point(cx, cy).buffer(r_hole, quad_segs=96)
        ear = Point(cx, cy).buffer(r_out, quad_segs=96)
    else:
        raise ValueError("ring_style must be tab|slot|hole")

    # Connector stub so the tab always overlaps the plate. A "hole" lug is the
    # same circle on a narrow neck instead of the tab's wide paddle, which is
    # what web/core.js draws for the same style; it used to return no ear at
    # all, which placed the hole outside the plate and produced a keychain with
    # nowhere to put a ring.
    half = 1.4 if cfg.ring_style == "hole" else max(0.8, min(r_hole, wall))
    if cfg.ring_side == "top":
        stub = box(cx - half, cy - r_out, cx + half, cy + r_out + 2.0)
    elif cfg.ring_side == "right":
        stub = box(cx - 2.0, cy - half, cx + r_out, cy + half)
    else:
        stub = box(cx - r_out, cy - half, cx + 2.0, cy + half)
    return clean(unary_union([ear, stub])), hole


def build(cfg: Config) -> Build:
    warn: list[str] = []
    text = cfg.text.strip("\n")
    if not text.strip():
        raise ValueError("text is empty")

    size = [cfg.size_line1, cfg.size_line2]
    shaped = shape_text(
        text,
        font=cfg.font,
        size_mm=size,
        letter_spacing=cfg.letter_spacing,
        align=cfg.align,
        uppercase=cfg.uppercase,
        line_gap=cfg.line_gap * cfg.size_line1 / 10.0,
        curve_deg=cfg.curve_deg,
    )
    # A substituted face changes every glyph, so it is a warning and not a
    # footnote: the summary line already shows the filename, but it is rendered
    # next to a tick and reads like the thing that was asked for.
    font_note = resolve_font_note(cfg.font)
    if font_note:
        warn.append(font_note)
    text_geom = shapely.union_all(shaped.lines)
    mode = cfg.mode
    if mode not in ("raised", "engraved"):
        raise ValueError(f"unknown mode {mode!r} (raised|engraved)")

    # ---- global fit -----------------------------------------------------
    # Horizontal space consumed by anything that is not text and does not scale
    # with it: the plate outline, and the keyring lug.
    reserve = 2 * cfg.outline
    if cfg.ring and cfg.ring_side in ("left", "right"):
        reserve += 2 * (cfg.ring_hole / 2 + cfg.ring_wall) - 1.0
    # Icons on the left or right sit inside the width the cap is about. They are
    # placed at `icon_size * f` but their gap is a constant, so the width is
    # `f * (tw + n * icon_size) + n * gap + reserve` and the cap must be solved
    # for f rather than approximated. Leaving icons out entirely let
    # `--max-width 40` return a 62 mm keychain: the fit shrank the text alone and
    # then added a full-size icon beside it.
    sides = 0
    for side, name in icon_slots(cfg).items():
        if name and side in ("left", "right"):
            sides += 1
    fit = 1.0
    if cfg.max_width > 0:
        tw = text_geom.bounds[2] - text_geom.bounds[0]
        # `icon_size` is an upper bound on the drawn width (a moon is 14.8 mm of
        # its 16 mm box), so the fit comes out slightly conservative — which is
        # the right direction for a cap.
        span = tw + sides * cfg.icon_size
        fixed = reserve + sides * cfg.icon_gap
        if span + fixed > cfg.max_width:
            fit = max(0.05, (cfg.max_width - fixed) / span)
    f = fit * cfg.scale
    if abs(f - 1.0) > 1e-9:
        text_geom = shapely.affinity.scale(text_geom, xfact=f, yfact=f)
        if fit < 1.0:
            warn.append(f"text scaled by {fit:.3f} to fit max_width={cfg.max_width:g} mm")

    # ---- icons ----------------------------------------------------------
    # One shape per side, placed around the text. The four sides are independent
    # answers rather than one answer in four positions, so an empty side means
    # no icon there, and `iconPolys` is the union of whatever is present — the
    # keyring ear and the plate outline both measure that union, which is what
    # keeps a second icon from landing off the plate.
    tminx, tminy, tmaxx, tmaxy = text_geom.bounds
    tx_c, ty_c = (tminx + tmaxx) / 2, (tminy + tmaxy) / 2
    icon_polys = []
    for side, name in icon_slots(cfg).items():
        if not name:
            continue
        try:
            glyph = icons.make(name, cfg.icon_size * f)
        except KeyError:
            # The web app prints any emoji; the CLI prints 15 procedural shapes.
            # A config saved with an emoji icon therefore has to say so rather
            # than crash or silently drop the icon and leave the caller
            # wondering where it went.
            warn.append(
                f"icon {name!r} on the {side} is not a CLI icon shape — skipped "
                f"(the web app prints any emoji; the CLI has: {', '.join(sorted(icons.ICONS))})"
            )
            continue
        iminx, iminy, imaxx, imaxy = glyph.bounds
        iw, ih = imaxx - iminx, imaxy - iminy
        icx, icy = (iminx + imaxx) / 2, (iminy + imaxy) / 2
        if side == "left":
            glyph = translate(glyph, tminx - cfg.icon_gap - iw - iminx, ty_c - icy)
        elif side == "right":
            glyph = translate(glyph, tmaxx + cfg.icon_gap - iminx, ty_c - icy)
        elif side == "top":
            glyph = translate(glyph, tx_c - icx, tmaxy + cfg.icon_gap - iminy)
        else:
            glyph = translate(glyph, tx_c - icx, tminy - cfg.icon_gap - ih - iminy)
        icon_polys.append(glyph)
    icon_geom = clean(unary_union(icon_polys)) if icon_polys else None

    relief = unary_union([g for g in (text_geom, icon_geom) if g is not None])

    # ---- keyring ear ----------------------------------------------------
    ear_geom = hole_geom = None
    if cfg.ring:
        r_out = cfg.ring_hole / 2 + cfg.ring_wall
        off = cfg.outline + r_out - 1.2
        minx, miny, maxx, maxy = relief.bounds
        if cfg.ring_side == "left":
            cx, cy = minx - off, (miny + maxy) / 2
        elif cfg.ring_side == "right":
            cx, cy = maxx + off, (miny + maxy) / 2
        elif cfg.ring_side == "top":
            cx, cy = (minx + maxx) / 2, maxy + off
        else:
            raise ValueError("ring_side must be left|right|top")
        ear_geom, hole_geom = _make_ear(cfg, cx, cy)

    # ---- base plate -----------------------------------------------------
    base = clean(relief.buffer(cfg.outline, join_style="round", quad_segs=16))
    if ear_geom is not None:
        base = clean(unary_union([base, ear_geom]))
    if hole_geom is not None:
        before = len(list(iter_polygons(base)))
        base = base.difference(hole_geom)
        if cfg.ring_style == "hole" and len(list(iter_polygons(base))) > before:
            warn.append("ring hole split the plate — increase ring_wall / outline")
    if base.is_empty:
        raise ValueError("base plate came out empty (outline too small?)")

    # ---- parts ----------------------------------------------------------
    parts: list[Part] = []
    h = cfg.base_height

    if mode == "engraved" and cfg.raise_height >= h - 0.4:
        clamped = max(0.2, h - 0.4)
        warn.append(f"engrave depth clamped to {clamped:.2f} mm (keep a 0.4 mm floor)")
        cfg = cfg.update(raise_height=clamped)

    if mode == "engraved":
        depth = cfg.raise_height
        floor_z = h - depth
        parts.append(Part("base", base, 0.0, floor_z + OV, cfg.base_color))
        top = clean(base.difference(relief))
        if top.is_empty:
            warn.append("engraved text covers the whole plate — using raised mode")
            mode = "raised"
            parts = [Part("base", base, 0.0, h, cfg.base_color)]
        else:
            parts.append(Part("plate_top", top, floor_z - OV, h, cfg.base_color))
            if cfg.inlay:
                if icon_geom is not None:
                    parts.append(Part("text_inlay", text_geom, floor_z - OV, h, cfg.text_color))
                    parts.append(Part("icon_inlay", icon_geom, floor_z - OV, h, cfg.icon_color))
                else:
                    parts.append(Part("inlay", relief, floor_z - OV, h, cfg.text_color))
    else:  # raised
        parts.append(Part("base", base, 0.0, h, cfg.base_color))
        parts.append(Part("text", text_geom, h - OV, h + cfg.raise_height, cfg.text_color))
        if icon_geom is not None:
            ih = cfg.icon_height if cfg.icon_height > 0 else cfg.raise_height
            parts.append(Part("icon", icon_geom, h - OV, h + ih, cfg.icon_color))

    # ---- magnet pockets -------------------------------------------------
    if cfg.magnet:
        r = cfg.magnet_diameter / 2
        minx, miny, maxx, maxy = base.bounds
        cy = (miny + maxy) / 2
        n = max(1, int(cfg.magnet_count))
        wanted = [
            Point((minx + maxx) / 2 + (i - (n - 1) / 2) * cfg.magnet_spacing, cy).buffer(r, quad_segs=96)
            for i in range(n)
        ]
        # A pocket has to be surrounded by material, or it is not a pocket: it
        # opens through the edge of the plate and the shell comes out with
        # unpaired edges where the drilled wall meets nothing. Refuse the ones
        # that do not fit instead of meshing a second, broken answer for the
        # same config. The spacing is the caller's business, so say which knob
        # would help rather than silently moving their holes.
        holes = [g for g in wanted if base.contains(g)]
        # One line for the count, not one per pocket: four refusals used to read
        # as the same sentence four times, and the number is the actionable part
        # (the row is symmetric, so which one fell off is the same question as
        # which end of the plate is short).
        refused = len(wanted) - len(holes)
        if refused and holes:
            warn.append(
                f"{refused} of {n} magnet pockets do not fit inside the plate — skipped "
                f"(lower magnet_spacing or raise max_width)"
            )
        ceiling = next((p.z0 for p in parts if p.name == "plate_top"), h)
        depth = max(0.0, min(cfg.magnet_depth, h - 0.4, ceiling))
        if depth < cfg.magnet_depth:
            warn.append(f"magnet_depth clamped to {depth:.2f} mm (plate too thin)")
        if not holes:
            warn.append(
                f"no magnet pocket fits: Ø{cfg.magnet_diameter:g} mm does not fit this plate "
                f"(lower magnet_spacing or raise max_width)"
            )
        for p in parts:
            if p.name != "base" or not holes or not depth:
                continue
            shape, z1 = p.shape, p.z1
            p.shape = clean(shape.difference(unary_union(holes)))
            p.mesher = lambda shape=shape, z1=z1, holes=holes, depth=depth: extrude_with_blind_holes(
                shape, 0.0, z1, depth, holes
            )
        if holes and depth:
            warn.append(
                f"{len(holes)}× magnet pocket Ø{cfg.magnet_diameter:g} × {depth:.2f} mm (underside)"
            )

    # ---- sanity checks --------------------------------------------------
    if mode == "raised" and 0 < cfg.raise_height < 0.4:
        warn.append("raise_height < 0.4 mm is thinner than a single extrusion line")
    if cfg.ring and cfg.ring_wall < 2.0:
        warn.append(f"ring_wall {cfg.ring_wall} mm is thin for a keyring (≥2.4 mm recommended)")
    if cfg.ring and cfg.ring_hole < 3.0:
        warn.append("ring_hole < 3 mm will not fit most split rings")
    # Matches `minFeature` in `web/core.js` and the number the docs publish.
    stroke = min_feature(relief)
    if 0 < stroke < THIN_STROKE_MM:
        warn.append(f"thinnest text feature ≈ {stroke:.2f} mm — risky with a 0.4 mm nozzle")

    top_z = max(p.z1 for p in parts)
    solid = unary_union([p.shape for p in parts if not p.shape.is_empty])
    info = {
        "text": text.replace("\n", " / "),
        "font": shaped.font_path.rsplit("/", 1)[-1],
        "lines": len(shaped.lines),
        "line_heights_mm": [round(x, 2) for x in shaped.line_heights],
        "plate_w": round(solid.bounds[2] - solid.bounds[0], 2),
        "plate_h": round(solid.bounds[3] - solid.bounds[1], 2),
        "max_z": round(top_z, 2),
        "mode": mode,
        "parts": [(p.name, p.color, round(p.z0, 2), round(p.z1, 2)) for p in parts],
    }
    # A max_width is an upper bound, so say so when it is missed. The fit above
    # solves for it, but the estimate uses `icon_size` as the icon's width and
    # the glyph may be wider than its box, the outline may be wider than 2*outline
    # on a sharp corner, and the lug reserve is approximate. The web app already
    # reports this; the CLI was silent while returning 62 mm for a 40 mm cap.
    if cfg.max_width > 0 and info["plate_w"] > cfg.max_width + 0.05:
        warn.append(
            f"could not fit within max_width={cfg.max_width:g} mm "
            f"(got {info['plate_w']:.1f} mm) — lower icon_size or size_line1"
        )
    return Build(parts=parts, base_2d=base, relief_2d=relief, info=info, warnings=warn)


def min_feature(geom, floor: float = 0.03) -> float:
    """Half the thinnest stroke, via binary search on an inward buffer.

    An inward offset of `r` survives only where the material is at least `2r`
    thick, so the smallest `r` that still leaves nothing is half the thinnest
    stroke in the drawing."""
    g = geom.buffer(0) if not geom.is_valid else geom
    if g.is_empty:
        return 0.0
    minx, miny, maxx, maxy = g.bounds
    hi = max(maxx - minx, maxy - miny) / 2
    lo = 0.0
    if g.buffer(-floor).is_empty:
        return 2 * floor  # everything thinner than the sampling floor
    for _ in range(16):
        mid = (lo + hi) / 2
        if mid <= floor:
            break
        if g.buffer(-mid).is_empty:
            hi = mid
        else:
            lo = mid
    return 2 * lo
