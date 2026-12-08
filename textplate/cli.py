"""Command line interface.

    python -m textplate make --text "Happy Birthday" --font Impact -o out
    python -m textplate fonts --search arial
    python -m textplate icons
"""

from __future__ import annotations

import argparse
import dataclasses
import json
import os
import sys
import xml.etree.ElementTree as ET
import zipfile
from typing import Any

from . import __version__
from .model import Config, icon_slots
from .pipeline import render

# Failures the model raises for a config a human can fix (empty text, an
# unknown mode, a font that is not installed). A traceback is not the answer to
# "you left the text box empty"; one line and a non-zero exit is.
USER_ERRORS = (ValueError, FileNotFoundError)


def _add_overrides(p: argparse.ArgumentParser) -> None:
    """Expose every non-text Config field as a CLI flag."""
    for f in dataclasses.fields(Config):
        if f.name in ("text", "out_dir", "name"):
            continue
        flag = "--" + f.name.replace("_", "-")
        default = f.default if f.default is not dataclasses.MISSING else None
        if f.default_factory is not dataclasses.MISSING and f.default_factory is not None:
            # A dict field (the icon slots). The default is a factory, so it has
            # no scalar to infer a flag type from — take JSON and parse it, or
            # `--icons '{"left":"heart"}'` would arrive as a plain string and
            # every slot read would silently come back empty.
            p.add_argument(flag, dest=f.name, type=_json_arg)
        elif isinstance(default, bool):
            p.add_argument(flag, dest=f.name, action="store_true", default=None)
            p.add_argument("--no-" + f.name.replace("_", "-"), dest=f.name, action="store_false")
        elif isinstance(default, int) and not isinstance(default, bool):
            p.add_argument(flag, dest=f.name, type=int)
        elif isinstance(default, float):
            p.add_argument(flag, dest=f.name, type=float)
        else:
            p.add_argument(flag, dest=f.name, type=str)
    # `--icon NAME` is the single-icon shorthand, and it has to be declared
    # explicitly: argparse resolves a bare `--icon` as an ambiguous prefix of
    # `--icons` / `--icon-size` / `--icon-color` / ... and refuses to guess. The
    # flag predates the four slots and is in the docs and in shell history, so
    # it stays meaningful as "one icon, left side".
    p.add_argument("--icon", dest="one_icon", metavar="NAME",
                   help="shorthand for --icons '{\"left\":\"NAME\"}'")


def _json_arg(raw: str):
    """Parse a CLI value that is a JSON object, with a readable failure."""
    try:
        value = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise argparse.ArgumentTypeError(f"expected JSON, got {raw!r}: {exc.msg}") from exc
    if not isinstance(value, dict):
        raise argparse.ArgumentTypeError(f"expected a JSON object, got {type(value).__name__}")
    return value


def _overrides_from_args(args: argparse.Namespace) -> dict:
    """Config field overrides from the parsed flags, minus text/out/name."""
    overrides = {
        f.name: getattr(args, f.name)
        for f in dataclasses.fields(Config)
        if getattr(args, f.name, None) is not None
        and f.name not in ("text", "out_dir", "name")
    }
    if getattr(args, "one_icon", None):
        # Runs after the field loop, so an explicit `--icons` map is already in
        # `overrides` and `setdefault` keeps it: the shorthand is a convenience
        # for "one icon on the left", not a way to override a map the caller
        # spelled out. Shared by `make` and `batch` so the two cannot drift.
        slots = dict(overrides.get("icons") or {})
        slots.setdefault("left", args.one_icon)
        overrides["icons"] = slots
    return overrides


def _cfg_from_args(args: argparse.Namespace, notes: list[str] | None = None) -> Config:
    cfg = Config()
    if getattr(args, "config", None):
        # `notes` is how a migrated config says what it had to change, rather
        # than loading as a different design in silence.
        cfg = Config.load(args.config, notes)
    overrides = _overrides_from_args(args)
    if getattr(args, "text", None) is not None:
        # allow "line one\nline two" from the shell
        overrides["text"] = args.text.replace("\\n", "\n")
    if getattr(args, "text_file", None):
        with open(args.text_file, encoding="utf-8") as fh:
            overrides["text"] = fh.read().rstrip("\n")
    if getattr(args, "out", None):
        overrides["out_dir"] = args.out
    if getattr(args, "name", None):
        overrides["name"] = args.name
    return cfg.update(**overrides)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        prog="textplate",
        description="Turn text into 3D-printable, multi-colour plates: keychains, tags, nameplates.",
    )
    ap.add_argument("--version", action="version", version=f"textplate {__version__}")
    sub = ap.add_subparsers(dest="cmd", required=True)

    mk = sub.add_parser("make", help="build a keychain")
    mk.add_argument("--text", help="text to render; use \\n for a second line")
    mk.add_argument("--text-file", help="read the text from a file instead")
    mk.add_argument("-o", "--out", help="output directory (default ./out)")
    mk.add_argument("-n", "--name", help="file name stem (default 'plate')")
    mk.add_argument("--config", help="JSON config to start from")
    mk.add_argument("--json", action="store_true", help="print the result as JSON")
    _add_overrides(mk)

    bt = sub.add_parser("batch", help="one keychain per line of a text file")
    bt.add_argument("file", help="text file, one design per line")
    bt.add_argument("-o", "--out", help="output directory")
    bt.add_argument("--config", help="JSON config to start from")
    bt.add_argument("--max-items", type=int, default=0)
    _add_overrides(bt)

    fonts = sub.add_parser("fonts", help="list available font files")
    fonts.add_argument("--search", default="", help="filter substring")
    fonts.add_argument("--limit", type=int, default=0)

    icons = sub.add_parser("icons", help="list built-in icon shapes")

    cf = sub.add_parser(
        "config",
        help="convert a config between the CLI and the browser app",
        description="Read a config in either format and print it in the other. "
        "`make --config` and `batch --config` already read both formats, so "
        "this is for moving a design into the browser app, or for reading "
        "what the app saved.",
    )
    cf.add_argument("path", help="config JSON, written by either side")
    cf.add_argument(
        "--to-web",
        action="store_true",
        help="write the camelCase config the browser app reads",
    )
    cf.add_argument("-o", "--out", help="write here instead of stdout")

    stl = sub.add_parser("inspect", help="report stats for an STL/3MF file")
    stl.add_argument("path")

    args = ap.parse_args(argv)

    if args.cmd == "make":
        notes: list[str] = []
        try:
            cfg = _cfg_from_args(args, notes)
            # `--json` is documented as machine-readable output, so the human
            # report has to stay off stdout: it used to precede the JSON and
            # make `... | jq` fail on line 1.
            result = render(cfg, verbose=not args.json)
        except USER_ERRORS as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 1
        for n in notes:
            print(f"note: {n}", file=sys.stderr)
        if args.json:
            print(
                json.dumps(
                    {
                        "info": result["info"],
                        "warnings": result["warnings"] + notes,
                        "files": result["files"],
                        "seconds": round(result["seconds"], 3),
                    },
                    indent=2,
                )
            )
        return 0

    if args.cmd == "batch":
        try:
            base = Config.load(args.config) if args.config else Config()
            if getattr(args, "out", None):
                base = base.update(out_dir=args.out)
            overrides = _overrides_from_args(args)
            lines = [
                ln.strip()
                for ln in open(args.file, encoding="utf-8").read().splitlines()
                if ln.strip()
            ]
        except USER_ERRORS as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 1
        if args.max_items:
            lines = lines[: args.max_items]
        ok = fail = 0
        for i, ln in enumerate(lines, 1):
            safe = "".join(c if (c.isalnum() or c in "-_") else "_" for c in ln)[:40]
            cfg = base.update(text=ln, name=f"{i:02d}_{safe}", **overrides)
            try:
                res = render(cfg, verbose=False)
                print(f"[{i}/{len(lines)}] ✅ {ln!r} → {res['info']['plate_w']} × "
                      f"{res['info']['plate_h']} mm")
                for w in res["warnings"]:
                    print(f"        ⚠️  {w}")
                ok += 1
            except Exception as exc:
                print(f"[{i}/{len(lines)}] ❌ {ln!r}: {exc}")
                fail += 1
        print(f"\ndone: {ok} ok, {fail} failed, output in {base.out_dir}")
        return 0 if fail == 0 else 1

    if args.cmd == "fonts":
        from .text import list_fonts, resolve_font

        names = list_fonts()
        if args.search:
            names = [n for n in names if args.search.lower() in n.lower()]
        if args.limit:
            names = names[: args.limit]
        print(f"{len(names)} fonts (default resolves to {os.path.basename(resolve_font(None))})")
        for n in names:
            print(" ", n)
        return 0

    if args.cmd == "icons":
        from .icons import ICONS

        print("built-in icons:", ", ".join(sorted(ICONS)))
        return 0

    if args.cmd == "config":
        return _config(args.path, to_web=args.to_web, out=args.out)

    if args.cmd == "inspect":
        return _inspect(args.path)

    return 1


def _config(path: str, to_web: bool = False, out: str | None = None) -> int:
    """Convert a config file between the CLI and browser spellings.

    Reads whichever format the file is in (`Config.load` sniffs it), so this is
    safe to point at a file you did not write, and prints the other one.
    """
    from .config import to_web as cfg_to_web

    try:
        cfg = Config.load(path)
    except USER_ERRORS + (json.JSONDecodeError,) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    if to_web:
        payload = cfg_to_web(cfg)
    else:
        payload = {
            **{k: v for k, v in dataclasses.asdict(cfg).items() if k != "icons"},
            "icons": icon_slots(cfg),
        }
    text = json.dumps(payload, indent=2, ensure_ascii=False)
    if out:
        try:
            with open(out, "w", encoding="utf-8") as f:
                f.write(text + "\n")
        except OSError as exc:
            # `-o` here is a file, not a directory, and people paste `-o out/`
            # from the `make` examples. A traceback for that is noise on top of
            # an error the message already explains.
            print(f"error: cannot write {out}: {exc.strerror}", file=sys.stderr)
            return 1
        print(f"wrote {out}", file=sys.stderr)
        return 0
    print(text)
    return 0


def _inspect(path: str) -> int:
    import numpy as np

    from . import geom

    if not os.path.exists(path):
        print(f"no such file: {path}")
        return 2
    if path.lower().endswith(".3mf"):
        try:
            parts = _read_3mf(path)
        except (zipfile.BadZipFile, KeyError, ET.ParseError, ValueError) as exc:
            print(f"cannot read {os.path.basename(path)}: {exc}")
            return 2
        if not parts:
            print(f"no meshes in {os.path.basename(path)}")
            return 2
        # One mesh for the whole print, but keep the parts so `_report` can
        # check each shape on its own.
        verts, tris, off = [], [], 0
        for _, m in parts:
            verts.append(m.verts)
            tris.append(m.tris + off)
            off += len(m.verts)
        return _report(path, geom.Mesh(np.vstack(verts), np.vstack(tris)), parts)
    if path.lower().endswith(".stl"):
        with open(path, "rb") as f:
            f.seek(80)
            n = int(np.frombuffer(f.read(4), "<u4")[0])
            rec = np.frombuffer(
                f.read(n * 50),
                dtype=[("n", "<f4", 3), ("v", "<f4", (3, 3)), ("a", "<u2")],
            )
        tris = rec["v"].astype(float)
        key = np.round(tris.reshape(-1, 3), 4)
        uniq, inv = np.unique(key, axis=0, return_inverse=True)
        mesh = geom.Mesh(uniq, inv.reshape(-1, 3))
        return _report(path, mesh)
    print("inspect supports STL and 3MF")
    return 2


def _report(path: str, mesh, parts=None) -> int:
    """Print size / volume / manifoldness for one mesh (or the 3MF's objects)."""
    from . import geom

    ok, stats = geom.check_watertight(mesh)
    lo, hi = mesh.verts.min(0), mesh.verts.max(0)
    print(f"{os.path.basename(path)}: {len(mesh.tris)} triangles")
    print(f"  bbox  {hi[0]-lo[0]:.2f} × {hi[1]-lo[1]:.2f} × {hi[2]-lo[2]:.2f} mm")
    print(f"  volume {geom.signed_volume(mesh)/1000:.3f} cm³")
    if parts:
        # A 3MF is checked part by part as well as whole: the whole-file check
        # says "watertight" for two separately-closed shells that interpenetrate
        # by 0.15 mm, which is exactly what textplate writes. Per-part is the
        # claim that matters, because that is the unit the slicer brings in.
        bad = []
        for name, m in parts:
            p_ok, _ = geom.check_watertight(m)
            if not p_ok:
                bad.append(name)
        detail = f"{len(parts)} object(s)"
        if bad:
            detail += ", not watertight: " + ", ".join(bad)
        print(f"  parts {detail}")
        ok = ok and not bad
    print(f"  watertight: {'yes ✅' if ok else 'no ❌'}  {stats}")
    return 0 if ok else 1


def _local(tag: str) -> str:
    """Strip an XML namespace: `{ns}mesh` -> `mesh`."""
    return tag.rsplit("}", 1)[-1]


def _read_3mf(path: str) -> list[tuple[str, "geom.Mesh"]]:
    """Every mesh a 3MF prints, as (name, mesh), in build order.

    Both writers here emit one plain `<object>` per colour, but a 3MF from a
    slicer is a wrapper `<object>` whose `<components>` point into other .model
    parts, sometimes with a transform. Resolving that is the difference between
    inspecting the file and inspecting the first mesh in it, so this walks the
    build items through components instead of trusting the flat shape.
    """
    import numpy as np

    from . import geom

    with zipfile.ZipFile(path) as z:
        names = [n for n in z.namelist() if n.lower().endswith(".model")]
        if not names:
            raise ValueError("no .model part in the archive")
        docs = {n: ET.fromstring(z.read(n)) for n in names}

    root = "3D/3dmodel.model" if "3D/3dmodel.model" in docs else names[0]
    # objectid -> (element, source part) so a component can hop between files.
    objs: dict[tuple[str, str], ET.Element] = {}
    for part, doc in docs.items():
        for el in doc.iter():
            if _local(el.tag) == "object" and el.get("id"):
                objs[(part, el.get("id"))] = el

    def mesh_of(el: ET.Element) -> geom.Mesh | None:
        for child in el:
            if _local(child.tag) != "mesh":
                continue
            vs = [(float(v.get("x", 0)), float(v.get("y", 0)), float(v.get("z", 0)))
                  for v in child.iter() if _local(v.tag) == "vertex"]
            ts = [(int(t.get("v1")), int(t.get("v2")), int(t.get("v3")))
                  for t in child.iter() if _local(t.tag) == "triangle"]
            if not vs or not ts:
                return None
            return geom.Mesh(np.asarray(vs, float), np.asarray(ts, np.int64))
        return None

    def apply(m: geom.Mesh, transform: str | None) -> geom.Mesh:
        """3MF writes a 4x3 row-vector matrix: three rows of basis, then the
        translation. Identity is `1 0 0 0 1 0 0 0 1 0 0 0`, so reading it as
        three rows of FOUR turns the identity into a nonsense matrix that maps
        every point to (x, x, x) — which still parses and still looks
        watertight, and reports a 58 mm cube."""
        if not transform:
            return m
        vals = [float(v) for v in transform.split()]
        if len(vals) != 12:
            return m
        t = np.asarray(vals, float).reshape(4, 3)
        return geom.Mesh(m.verts @ t[:3] + t[3], m.tris)

    out: list[tuple[str, geom.Mesh]] = []

    def walk(el: ET.Element, part: str, transform: str | None) -> None:
        m = mesh_of(el)
        if m is not None:
            out.append((el.get("name") or f"object {el.get('id')}", apply(m, transform)))
            return
        for child in el:
            if _local(child.tag) != "components":
                continue
            for comp in child:
                if _local(comp.tag) != "component":
                    continue
                src = (comp.get("{http://schemas.microsoft.com/3dmanufacturing/production/2015/06}path") or "").lstrip("/")
                target = objs.get((src or part, comp.get("objectid")))
                if target is not None:
                    walk(target, src or part, comp.get("transform") or transform)

    build = next((d for d in docs.values() if d.find(".//{*}build") is not None), docs[root])
    for item in [el for el in build.iter() if _local(el.tag) == "item"]:
        el = objs.get((root, item.get("objectid")))
        if el is not None:
            walk(el, root, item.get("transform"))
    return out


if __name__ == "__main__":
    sys.exit(main())
