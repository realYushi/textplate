"""Font discovery, checked on the layout Linux actually uses.

The lookup knew only macOS directories, so on any Linux box it raised "no
usable font" while DejaVu sat in `/usr/share/fonts`. Those families live one
directory deeper than the search looked, so the walk has to recurse. Both
promises here are about what a caller observes: a name finds a file that is
nested, an explicit path never loses to a name, and a name that is NOT there
comes back as a stated substitution instead of a different font.

Run with `python -m unittest discover tests` (< 1 s, writes no geometry).
"""

from __future__ import annotations

import os
import shutil
import tempfile
import unittest

from textplate import text

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class FontLookupTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="textplate-fonts-")
        nested = os.path.join(self.dir, "truetype", "dejavu")
        os.makedirs(nested)
        self.nested = os.path.join(nested, "DejaVuSans-Bold.ttf")
        # A real face, not a placeholder: the substitution test builds geometry
        # with whatever it lands on, and freetype has to be able to open it.
        shutil.copy(os.path.join(ROOT, "web", "fonts", "f_AlfaSlabOne.ttf"), self.nested)
        self.original = text.FONT_DIRS
        text.FONT_DIRS = [self.dir]
        text.all_font_files.cache_clear()
        text._resolve.cache_clear()

    def tearDown(self):
        text.FONT_DIRS = self.original
        text.all_font_files.cache_clear()
        text._resolve.cache_clear()

    def test_a_face_in_a_family_subdirectory_is_found(self):
        self.assertEqual(text.resolve_font("dejavusans bold"), self.nested)

    def test_a_bare_name_still_resolves(self):
        self.assertEqual(text.resolve_font("dejavusans-bold"), self.nested)

    def test_an_explicit_path_wins_over_the_directory_walk(self):
        self.assertEqual(text.resolve_font(self.nested), self.nested)

    def test_no_fonts_at_all_names_the_way_out(self):
        text.FONT_DIRS = []
        text.all_font_files.cache_clear()
        text._resolve.cache_clear()
        with self.assertRaises(FileNotFoundError) as caught:
            text.resolve_font(None)
        self.assertIn("pass an absolute path", str(caught.exception))

    def test_a_font_that_was_found_says_nothing(self):
        self.assertIsNone(text.resolve_font_note("dejavusans-bold"))
        self.assertIsNone(text.resolve_font_note(self.nested))

    def test_a_name_with_spaces_finds_a_hyphenated_file(self):
        # "DejaVu Sans Bold" is not a key in the index (the stem is
        # `DejaVuSans-Bold`), so this used to miss and fall through to another
        # face. Separators are not part of the name.
        self.assertEqual(text.resolve_font("DejaVu Sans Bold"), self.nested)
        self.assertIsNone(text.resolve_font_note("DejaVu Sans Bold"))

    def test_a_missing_name_names_what_it_used_instead(self):
        # The face here is DejaVu, which is not in the `arial black / arial /
        # helvetica` fallback list, so the note has to come from the last
        # branch — the one that used to return whichever file sorted first.
        note = text.resolve_font_note("Oswald ExtraBold")
        self.assertIsNotNone(note)
        self.assertIn('font "Oswald ExtraBold" not found', note)
        self.assertIn("DejaVuSans-Bold", note)
        self.assertIn("--font", note)

    def test_a_note_is_a_warning_on_the_build(self):
        from textplate.model import Config, build

        built = build(Config(text="Hi", font="Oswald ExtraBold", preview=False))
        self.assertTrue(
            any("Oswald ExtraBold" in w for w in built.warnings),
            f"a substituted font built silently: {built.warnings}",
        )
        quiet = build(Config(text="Hi", font=self.nested, preview=False))
        self.assertFalse(
            any("not found" in w for w in quiet.warnings),
            f"an explicit path was reported as a substitution: {quiet.warnings}",
        )


if __name__ == "__main__":
    unittest.main()
