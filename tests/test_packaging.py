"""The wheel has to carry the artwork, not just the code.

`textplate/fonts/` is the only thing that makes `--font DynaPuff` work on a
machine with nothing installed, and it reaches the wheel through one line of
`pyproject.toml`. Nothing else in `tests/` would notice that line going away:
the suite runs from the repo root, where `import textplate` picks up the working
tree and the fonts are simply lying next to it.

So this file checks the two halves of the claim. Every face the fallback can
choose has to exist on disk, and every file the package needs has to be covered
by a `package-data` pattern. `tests/check_wheel.py` then looks inside a built
wheel, which is the only place the pattern actually takes effect.

Run with `python -m unittest discover tests` (no geometry, no font parsing).
"""

from __future__ import annotations

import fnmatch
import glob
import os
import unittest

try:  # 3.11+
    import tomllib
except ModuleNotFoundError:  # 3.10, the floor pyproject.toml claims
    tomllib = None

from textplate import text

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FONTS = os.path.join(ROOT, "textplate", "fonts")


def package_data_patterns() -> list[str]:
    """The globs pyproject.toml hands to setuptools for `textplate`."""
    if tomllib is None:
        raise unittest.SkipTest("tomllib is 3.11+; the wheel check in CI covers it")
    with open(os.path.join(ROOT, "pyproject.toml"), "rb") as f:
        cfg = tomllib.load(f)
    return list(cfg["tool"]["setuptools"].get("package-data", {}).get("textplate", []))


class PackagedFontsTest(unittest.TestCase):
    def setUp(self):
        self.files = [
            "fonts/" + os.path.relpath(p, FONTS).replace(os.sep, "/")
            for p in glob.glob(os.path.join(FONTS, "**", "*"), recursive=True)
            if os.path.isfile(p)
        ]

    def test_the_directory_is_not_empty(self):
        # A checkout without the faces would make every other test here vacuous.
        self.assertGreaterEqual(len([f for f in self.files if f.endswith(".ttf")]), 21)

    def test_every_face_the_fallback_can_choose_exists(self):
        for face in text.SHIPPED_FALLBACKS:
            path = os.path.join(text.PKG_FONTS, f"{face}.ttf")
            self.assertTrue(os.path.isfile(path), f"fallback names {face} but {path} is missing")

    def test_every_shipped_file_matches_a_package_data_pattern(self):
        # The realistic mistake is adding a face (or a licence text) and not
        # noticing it never made it into the wheel. Patterns are matched the way
        # setuptools matches them: relative to the package directory.
        patterns = package_data_patterns()
        self.assertTrue(patterns, "pyproject.toml declares no package-data for textplate")
        uncovered = [f for f in self.files if not any(fnmatch.fnmatch(f, pat) for pat in patterns)]
        self.assertEqual(
            uncovered, [],
            f"in textplate/fonts/ but matched by no package-data pattern: {uncovered}",
        )

    def test_the_licence_texts_travel_too(self):
        # OFL-1.1 requires the copyright notice and the licence text to stay
        # with the font; a wheel with the faces and no licences is a licence
        # breach, not a missing feature.
        for name in ("fonts/licenses/OFL-1.1.txt", "fonts/licenses/Apache-2.0.txt", "fonts/README.md"):
            self.assertIn(name, self.files)


if __name__ == "__main__":
    unittest.main()
