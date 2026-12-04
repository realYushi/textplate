"""Tiny dependency-free software renderer -> PNG preview (no matplotlib needed).

Orthographic projection with a z-buffered triangle rasteriser, flat shading and
2x supersampling. Enough to eyeball a keychain before printing.
"""

from __future__ import annotations

import math
import struct
import zlib
import os
from typing import Sequence

import numpy as np

# 5x7 bitmap font, enough to label preview panels
GLYPHS = {
    "0": "01110 10001 10011 10101 11001 10001 01110",
    "1": "00100 01100 00100 00100 00100 00100 01110",
    "2": "01110 10001 00001 00010 00100 01000 11111",
    "3": "11111 00010 00100 00010 00001 10001 01110",
    "4": "00010 00110 01010 10010 11111 00010 00010",
    "5": "11111 10000 11110 00001 00001 10001 01110",
    "6": "00110 01000 10000 11110 10001 10001 01110",
    "7": "11111 00001 00010 00100 01000 01000 01000",
    "8": "01110 10001 10001 01110 10001 10001 01110",
    "9": "01110 10001 10001 01111 00001 00010 01100",
    ".": "00000 00000 00000 00000 00000 01100 01100",
    ",": "00000 00000 00000 00000 01100 00100 01000",
    " ": "00000 00000 00000 00000 00000 00000 00000",
    "+": "00000 00100 00100 11111 00100 00100 00000",
    "-": "00000 00000 00000 11111 00000 00000 00000",
    ":": "00000 01100 01100 00000 01100 01100 00000",
    "m": "00000 00000 11010 10101 10101 10001 10001",
    "x": "00000 00000 10001 01010 00100 01010 10001",
    "z": "00000 00000 11111 00010 00100 01000 11111",
    "t": "00100 00100 11111 00100 00100 00101 00010",
    "a": "00000 00000 01110 00001 01111 10001 01111",
    "n": "00000 00000 10110 11001 10001 10001 10001",
    "e": "00000 00000 01110 10001 11111 10000 01110",
    "d": "00001 00001 01111 10001 10001 10011 01101",
    "b": "10000 10000 10110 11001 10001 10001 11110",
    "f": "00110 01001 01000 11100 01000 01000 01000",
    "s": "00000 00000 01111 10000 01110 00001 11110",
    "r": "00000 00000 10110 11001 10000 10000 10000",
    "i": "00100 00000 01100 00100 00100 00100 01110",
    "l": "01100 00100 00100 00100 00100 00100 01110",
    "p": "00000 00000 11110 10001 11110 10000 10000",
    "u": "00000 00000 10001 10001 10001 10011 01101",
    "o": "00000 00000 01110 10001 10001 10001 01110",
    "g": "00000 00000 01111 10001 01111 00001 01110",
    "h": "10000 10000 10110 11001 10001 10001 10001",
    "c": "00000 00000 01111 10000 10000 10000 01111",
    "v": "00000 00000 10001 10001 10001 01010 00100",
    "y": "00000 00000 10001 10001 01111 00001 01110",
    "k": "10000 10000 10010 10100 11000 10100 10010",
    "w": "00000 00000 10001 10001 10101 10101 01010",
}


def draw_text(buf, x0, y0, text, scale=2, color=(1, 1, 1)):
    h, w = buf.shape[:2]
    cursor = x0
    for ch in text.lower():
        glyph = GLYPHS.get(ch, GLYPHS.get(" "))
        rows = glyph.split()
        for ry, row in enumerate(rows):
            for rx, bit in enumerate(row):
                if bit != "1":
                    continue
                ya, yb = y0 + ry * scale, y0 + (ry + 1) * scale
                xa, xb = cursor + rx * scale, cursor + (rx + 1) * scale
                if 0 <= ya < h and 0 <= xa < w:
                    buf[ya:min(yb, h), xa:min(xb, w)] = color
        cursor += 6 * scale
    return cursor


# --------------------------------------------------------------------------
# PNG writer
# --------------------------------------------------------------------------
def write_png(path: str, rgb: np.ndarray) -> None:
    h, w, _ = rgb.shape
    raw = b"".join(b"\x00" + rgb[y].tobytes() for y in range(h))

    def chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw, 6))
        + chunk(b"IEND", b"")
    )
    with open(path, "wb") as f:
        f.write(png)


# --------------------------------------------------------------------------
# colour helpers
# --------------------------------------------------------------------------
def hex_to_rgb(h: str) -> np.ndarray:
    h = h.strip().lstrip("#")
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    return np.array([int(h[i : i + 2], 16) for i in (0, 2, 4)], dtype=float) / 255.0


# --------------------------------------------------------------------------
# renderer
# --------------------------------------------------------------------------
def render_png(
    path: str,
    parts: Sequence[tuple[np.ndarray, np.ndarray, str]],
    width: int = 1400,
    azimuth: float = -8.0,
    elevation: float = 24.0,
    bg: tuple[float, float, float] = (0.09, 0.10, 0.12),
    ss: int = 2,
    label: str = "",
) -> tuple[int, int]:
    """parts = [(verts (n,3), tris (m,3), hexcolour)] -> writes path."""
    allv = np.vstack([v for v, _, _ in parts if len(v)]) if parts else np.zeros((0, 3))
    lo, hi = allv.min(0), allv.max(0)
    centre = (lo + hi) / 2
    # rotate: yaw about z, then pitch
    az, el = math.radians(azimuth), math.radians(elevation)
    Rz = np.array([[math.cos(az), -math.sin(az), 0], [math.sin(az), math.cos(az), 0], [0, 0, 1]])
    Rx = np.array([[1, 0, 0], [0, math.cos(el), -math.sin(el)], [0, math.sin(el), math.cos(el)]])
    R = Rx @ Rz
    # light fixed in view space: upper-left, mostly facing the viewer so top
    # faces read bright
    light = np.array([-0.32, 0.30, 0.90])
    light = light / np.linalg.norm(light)

    proj = (allv - centre) @ R.T
    ext = np.ptp(proj[:, :2], axis=0) if len(proj) else np.array([1.0, 1.0])
    W = max(64, int(round(width * ss / ss) * ss))
    H = int(round(W * float(ext[1]) / max(float(ext[0]), 1e-6)))
    H = int(np.clip(H, 120 * ss, 3 * W))
    H = int(np.ceil(H / ss) * ss)  # keep the buffer divisible for downsampling
    SCALE = 0.94 * min(W / max(float(ext[0]), 1e-6), H / max(float(ext[1]), 1e-6))

    buf = np.zeros((H, W, 3), dtype=float)
    buf[:] = bg
    zbuf = np.full((H, W), -np.inf)

    for verts, tris, color in parts:
        if len(tris) == 0:
            continue
        v = (verts - centre) @ R.T
        tri = v[tris]
        n = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
        ln = np.linalg.norm(n, axis=1)
        ln[ln == 0] = 1
        n = n / ln[:, None]
        lam = np.clip(n @ light, 0, 1)
        shade = 0.42 + 0.58 * lam
        base = hex_to_rgb(color)
        cols = np.clip(base[None, :] * shade[:, None], 0, 1)

        # project: x right, y up (screen y down), z out of screen
        xy = tri[:, :, :2]
        z = tri[:, :, 2]
        scale = SCALE
        cx, cy = W / 2, H / 2
        for i in range(len(tris)):
            p = xy[i]
            zs = z[i]
            x0 = int(max(0, math.floor((p[:, 0].min()) * scale + cx)))
            x1 = int(min(W - 1, math.ceil((p[:, 0].max()) * scale + cx)))
            y0 = int(max(0, math.floor(cy - p[:, 1].max() * scale)))
            y1 = int(min(H - 1, math.ceil(cy - p[:, 1].min() * scale)))
            if x1 < x0 or y1 < y0:
                continue
            ax, ay = p[0]
            bx, by = p[1]
            cxx, cyy = p[2]
            d = (by - cyy) * (ax - cxx) + (cxx - bx) * (ay - cyy)
            if abs(d) < 1e-12:
                continue
            ys, xs = np.mgrid[y0 : y1 + 1, x0 : x1 + 1]
            px = (xs + 0.5 - cx) / scale
            py = (cy - (ys + 0.5)) / scale
            w0 = ((by - cyy) * (px - cxx) + (cxx - bx) * (py - cyy)) / d
            w1 = ((cyy - ay) * (px - cxx) + (ax - cxx) * (py - cyy)) / d
            w2 = 1 - w0 - w1
            inside = (w0 >= -1e-9) & (w1 >= -1e-9) & (w2 >= -1e-9)
            if not inside.any():
                continue
            zz = w0 * zs[0] + w1 * zs[1] + w2 * zs[2]
            sub = zbuf[y0 : y1 + 1, x0 : x1 + 1]
            upd = inside & (zz > sub)
            if not upd.any():
                continue
            sub[upd] = zz[upd]
            block = buf[y0 : y1 + 1, x0 : x1 + 1]
            block[upd] = cols[i]

    img = buf.reshape(H // ss, ss, W // ss, ss, 3).mean(axis=(1, 3))
    if label:
        draw_text(img, 10, 10, label, scale=max(1, img.shape[1] // 420), color=(0.75, 0.8, 0.9))
    img8 = np.clip(img * 255, 0, 255).astype(np.uint8)
    write_png(path, img8)
    return img8.shape[1], img8.shape[0]
