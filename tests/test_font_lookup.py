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
        shutil.copy(os.path.join(ROOT, "textplate", "fonts", "AlfaSlabOne.ttf"), self.nested)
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
        # Both the system walk and the package's own directory have to be empty
        # for this to be reachable now that the wheel ships 21 faces.
        empty = tempfile.mkdtemp(prefix="textplate-nofonts-")
        original_pkg = text.PKG_FONTS
        text.FONT_DIRS = []
        text.PKG_FONTS = empty
        text.all_font_files.cache_clear()
        text._resolve.cache_clear()
        try:
            with self.assertRaises(FileNotFoundError) as caught:
                text.resolve_font(None)
        finally:
            text.PKG_FONTS = original_pkg
            text.all_font_files.cache_clear()
            text._resolve.cache_clear()
        self.assertIn("pass an absolute path", str(caught.exception))

    def test_a_shipped_face_is_found_by_name(self):
        # The package carries the faces the site draws with, so a name works on
        # a machine with nothing installed. Index only the package directory:
        # that is exactly the wheel's situation, without the machine's fonts.
        text.FONT_DIRS = [text.PKG_FONTS]
        text.all_font_files.cache_clear()
        text._resolve.cache_clear()
        path = text.resolve_font("AlfaSlabOne")
        self.assertEqual(path, os.path.join(text.PKG_FONTS, "AlfaSlabOne.ttf"))
        self.assertIsNone(text.resolve_font_note("AlfaSlabOne"))
        # And a lower-case, spaced spelling of it, which is what people type.
        self.assertEqual(text.resolve_font("alfa slab one"), path)

    def test_the_default_lands_on_a_shipped_face_without_arial(self):
        # What a Linux box with no Arial sees: the default name misses, and the
        # answer is the face the fallback names first rather than whichever
        # filename sorts first. It says so, too.
        text.FONT_DIRS = [text.PKG_FONTS]
        text.all_font_files.cache_clear()
        text._resolve.cache_clear()
        path = text.resolve_font("Arial Black")
        self.assertEqual(path, os.path.join(text.PKG_FONTS, f"{text.SHIPPED_FALLBACKS[0]}.ttf"))
        note = text.resolve_font_note("Arial Black")
        self.assertIn("Arial Black", note)
        self.assertIn(text.SHIPPED_FALLBACKS[0], note)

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
        # Nothing in the temp directory matches, no Arial or Helvetica is
        # indexed here, so this lands on the shipped face the fallback names
        # first — not on whichever file happens to sort first.
        note = text.resolve_font_note("Oswald ExtraBold")
        self.assertIsNotNone(note)
        self.assertIn('font "Oswald ExtraBold" not found', note)
        self.assertIn(text.SHIPPED_FALLBACKS[0], note)
        self.assertIn("--font", note)

    def test_a_file_name_is_a_face_name_with_an_extension(self):
        # The README documents `--font Impact.ttf`, and the index holds stems, so
        # this missed and quietly substituted Arial Black for the face named.
        text.FONT_DIRS = [text.PKG_FONTS]
        text.all_font_files.cache_clear()
        text._resolve.cache_clear()
        path = os.path.join(text.PKG_FONTS, "AlfaSlabOne.ttf")
        self.assertEqual(text.resolve_font("AlfaSlabOne.ttf"), path)
        self.assertIsNone(text.resolve_font_note("AlfaSlabOne.ttf"))
        for spelling in ("AlfaSlabOne.TTF", "alfa slab one.otf"):
            self.assertEqual(text.resolve_font(spelling), path, spelling)

    def test_a_path_that_is_not_there_stops_instead_of_substituting(self):
        # A caller who writes a path means that file. This used to fall through
        # to a name search, miss, and render in Arial Black with a note that
        # told them to pass a path — which they had.
        missing = os.path.join(self.dir, "nope", "missing.ttf")
        with self.assertRaises(FileNotFoundError) as caught:
            text.resolve_font(missing)
        self.assertIn(missing, str(caught.exception))
        self.assertIn("textplate fonts", str(caught.exception))

    def test_a_bare_file_name_is_still_a_name(self):
        # `Impact.ttf` exists on some machines and not others; either way the
        # argument has no separator, so the index decides and a miss is
        # announced rather than fatal.
        self.assertIsNotNone(text.resolve_font("NotARealFace.ttf"))
        self.assertIn("NotARealFace.ttf", text.resolve_font_note("NotARealFace.ttf"))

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
