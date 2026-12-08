#!/usr/bin/env python
"""Assert a built wheel carries the artwork, then exit non-zero if it does not.

    python -m pip wheel . --no-deps -w /tmp/w && python tests/check_wheel.py /tmp/w/*.whl

The test suite runs from the repo root, where `import textplate` finds the
working tree and the fonts sit right next to the code. A `package-data` line
that stopped working would leave every test green and every pip install bare, so
this reads the archive instead. Kept out of the unittest suite because building
a wheel needs setuptools and a network round trip.

Build from a clean tree. A stale `textplate.egg-info/SOURCES.txt` in the repo
root makes setuptools include the faces through `include-package-data` whatever
`package-data` says, which silently defeats this check (measured: the archive
kept all 21 with the pattern removed, until the egg-info went away).
"""

from __future__ import annotations

import sys
import zipfile

EXPECTED_FACES = 21


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: check_wheel.py <path/to/wheel.whl>", file=sys.stderr)
        return 2
    path = argv[1]
    names = zipfile.ZipFile(path).namelist()
    fonts = [n for n in names if n.startswith("textplate/fonts/") and n.endswith(".ttf")]
    problems = []
    if len(fonts) != EXPECTED_FACES:
        problems.append(f"{len(fonts)} faces in the wheel, expected {EXPECTED_FACES}")
    for required in (
        "textplate/fonts/README.md",
        "textplate/fonts/licenses/OFL-1.1.txt",
        "textplate/fonts/licenses/Apache-2.0.txt",
    ):
        if required not in names:
            problems.append(f"missing {required} (the OFL requires it to travel)")
    if not any(n.endswith(".dist-info/METADATA") for n in names):
        problems.append("no METADATA")
    if problems:
        print(f"{path}:", file=sys.stderr)
        for p in problems:
            print(f"  ! {p}", file=sys.stderr)
        return 1
    print(f"{path}: {len(fonts)} faces, README and both licence texts present")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
