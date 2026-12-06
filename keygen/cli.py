"""Command line interface.

    python -m keygen make --text "Happy Birthday" --font Impact -o out
    python -m keygen fonts --search arial
    python -m keygen icons
"""

from __future__ import annotations

import argparse
import dataclasses
import json
import os
import sys
from typing import Any

from . import __version__
from .model import Config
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


def _cfg_from_args(args: argparse.Namespace) -> Config:
    cfg = Config()
    if getattr(args, "config", None):
        cfg = Config.load(args.config)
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
        prog="keygen",
        description="Generate 3D-printable, multi-colour name keychains from text.",
    )
    ap.add_argument("--version", action="version", version=f"keygen {__version__}")
    sub = ap.add_subparsers(dest="cmd", required=True)

    mk = sub.add_parser("make", help="build a keychain")
    mk.add_argument("--text", help="text to render; use \\n for a second line")
    mk.add_argument("--text-file", help="read the text from a file instead")
    mk.add_argument("-o", "--out", help="output directory (default ./out)")
    mk.add_argument("-n", "--name", help="file name stem (default 'keychain')")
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

    stl = sub.add_parser("inspect", help="report stats for an STL/3MF file")
    stl.add_argument("path")

    args = ap.parse_args(argv)

    if args.cmd == "make":
        try:
            cfg = _cfg_from_args(args)
            # `--json` is documented as machine-readable output, so the human
            # report has to stay off stdout: it used to precede the JSON and
            # make `... | jq` fail on line 1.
            result = render(cfg, verbose=not args.json)
        except USER_ERRORS as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 1
        if args.json:
            print(
                json.dumps(
                    {
                        "info": result["info"],
                        "warnings": result["warnings"],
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

    if args.cmd == "inspect":
        return _inspect(args.path)

    return 1


def _inspect(path: str) -> int:
    import numpy as np

    from . import geom

    if not os.path.exists(path):
        print(f"no such file: {path}")
        return 2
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
        ok, stats = geom.check_watertight(mesh)
        lo, hi = tris.reshape(-1, 3).min(0), tris.reshape(-1, 3).max(0)
        print(f"{os.path.basename(path)}: {n} triangles")
        print(f"  bbox  {hi[0]-lo[0]:.2f} × {hi[1]-lo[1]:.2f} × {hi[2]-lo[2]:.2f} mm")
        print(f"  volume {geom.signed_volume(mesh)/1000:.3f} cm³")
        print(f"  watertight: {'yes ✅' if ok else 'no ❌'}  {stats}")
        return 0 if ok else 1
    print("inspect currently supports STL only")
    return 2


if __name__ == "__main__":
    sys.exit(main())
