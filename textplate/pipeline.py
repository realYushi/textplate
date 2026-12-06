"""One-call pipeline: config -> STL/3MF/OBJ/SVG/PNG + report."""

from __future__ import annotations

import os
import time
from typing import Sequence

from . import geom, render3d
from .model import Build, Config, build


def render(cfg: Config, verbose: bool = True) -> dict:
    t0 = time.time()
    os.makedirs(cfg.out_dir, exist_ok=True)
    b = build(cfg)
    base = os.path.join(cfg.out_dir, cfg.name)
    written: list[str] = []

    parts = [(p.name, p.mesh(), p.color) for p in b.parts]

    stl = base + ".stl"
    geom.write_stl(stl, b.mesh_all(), name=cfg.name)
    written.append(stl)

    obj = base + ".obj"
    geom.write_obj(obj, [(n, m) for n, m, _ in parts])
    written.append(obj)

    tmf = base + ".3mf"
    geom.write_3mf(tmf, parts)
    written.append(tmf)

    for name, mesh, _ in parts:
        if len(mesh.tris) == 0:
            continue
        single = f"{base}_{name}.stl"
        geom.write_stl(single, mesh, name=f"{cfg.name}_{name}")
        written.append(single)

    if cfg.preview:
        png = base + "_preview.png"
        try:
            render3d.render_png(png, [(m.verts, m.tris, c) for _, m, c in parts], width=1200)
            written.append(png)
        except Exception as exc:  # preview must never break the model
            print(f"   (preview failed: {exc})")

        svg = base + "_preview.svg"
        layers = [("base", b.base_2d, cfg.base_color, "#00000030")]
        relief_color = cfg.text_color if b.info.get("mode") != "engraved" else "#00000040"
        layers.append(("relief", b.relief_2d, relief_color, "#00000030"))
        geom.write_svg(svg, layers)
        written.append(svg)

    cfg.save(base + ".json")
    written.append(base + ".json")

    dt = time.time() - t0
    if verbose:
        print(f"\n✅ {cfg.name}: {b.info['plate_w']} × {b.info['plate_h']} × {b.info['max_z']} mm "
              f"({dt*1000:.0f} ms)")
        print(f"   text: {b.info['text']}  [{b.info['font']}, lines={b.info['lines']}]")
        for n, c, z0, z1 in b.info["parts"]:
            print(f"   • {n:<10} {c}  z {z0} → {z1}")
        for w in b.warnings:
            print(f"   ⚠️  {w}")
        print("   files:")
        for p in written:
            print(f"     {p}")
    return {
        "build": b,
        "files": written,
        "seconds": dt,
        "info": b.info,
        "warnings": b.warnings,
    }
