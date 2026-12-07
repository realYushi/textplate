"""Font discovery, checked on the layout Linux actually uses.

The lookup knew only macOS directories, so on any Linux box it raised "no
usable font" while DejaVu sat in `/usr/share/fonts`. Those families live one
directory deeper than the search looked, so the walk has to recurse. Both
promises here are about what a caller observes: a name finds a file that is
nested, and an explicit path never loses to a name.

Run with `python -m unittest discover tests` (< 1 s, writes no geometry).
"""

from __future__ import annotations

import os
import tempfile
import unittest

from textplate import text


class FontLookupTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="textplate-fonts-")
        nested = os.path.join(self.dir, "truetype", "dejavu")
        os.makedirs(nested)
        self.nested = os.path.join(nested, "DejaVuSans-Bold.ttf")
        with open(self.nested, "wb") as handle:
            handle.write(b"")  # resolve_font reads paths, it does not parse them
        self.original = text.FONT_DIRS
        text.FONT_DIRS = [self.dir]
        text.all_font_files.cache_clear()
        text.resolve_font.cache_clear()

    def tearDown(self):
        text.FONT_DIRS = self.original
        text.all_font_files.cache_clear()
        text.resolve_font.cache_clear()

    def test_a_face_in_a_family_subdirectory_is_found(self):
        self.assertEqual(text.resolve_font("dejavusans bold"), self.nested)

    def test_a_bare_name_still_resolves(self):
        self.assertEqual(text.resolve_font("dejavusans-bold"), self.nested)

    def test_an_explicit_path_wins_over_the_directory_walk(self):
        self.assertEqual(text.resolve_font(self.nested), self.nested)

    def test_no_fonts_at_all_names_the_way_out(self):
        text.FONT_DIRS = []
        text.all_font_files.cache_clear()
        text.resolve_font.cache_clear()
        with self.assertRaises(FileNotFoundError) as caught:
            text.resolve_font(None)
        self.assertIn("pass an absolute path", str(caught.exception))


if __name__ == "__main__":
    unittest.main()
