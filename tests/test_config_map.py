"""The CLI and the browser app must agree about a config.

Same generator, written twice: `textplate/model.py` in Python and `web/core.js` in
JavaScript. Their configs used to be silently incompatible (one camelCase, one
snake_case), so a design moved from one to the other came out as a different
keychain with no error. `textplate/config.py` and the block above `toPython` in
`web/core.js` are the two halves of the bridge.

This file is the check that keeps the halves from drifting. It reads BOTH the
Python dataclass and the JavaScript table, then round-trips a config through
each side, including the one field whose unit differs (`ring_slot`).

The JavaScript half is loaded by running `node` rather than by parsing the JS
source, because a regex over the source would pass while the code was broken.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import unittest
from dataclasses import fields, replace

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from textplate.config import (  # noqa: E402
    PY_ONLY, WEB_ONLY, camel, from_web, load_data, looks_like_web, snake, to_web,
)
from textplate.model import Config, icon_slots  # noqa: E402

NODE = shutil.which("node")

# One config, spelled out rather than defaulted, so a field that stops
# round-tripping is visible as a specific number changing.
SAMPLE = dict(
    text="Abby", font="DynaPuff", size_line1=9.5, size_line2=6.5,
    outline=3.25, base_height=4.5, mode="engraved", raise_height=1.25,
    ring_hole=4.5, ring_slot=1.75, ring_wall=2.1, magnet=True, magnet_diameter=6.2,
)


def run_node(script: str) -> dict:
    """Evaluate a module script next to `web/core.js` and parse its JSON."""
    if not NODE:
        raise unittest.SkipTest("node is not installed")
    res = subprocess.run(
        [NODE, "--input-type=module", "-e", script],
        cwd=os.path.join(ROOT, "web"), capture_output=True, text=True,
    )
    if res.returncode != 0:
        raise AssertionError(f"node failed:\n{res.stdout}\n{res.stderr}")
    return json.loads(res.stdout.strip().splitlines()[-1])


@unittest.skipIf(not NODE, "node is not installed")
class ConfigMapTest(unittest.TestCase):
    def test_the_two_side_tables_cover_every_real_difference(self):
        """A field added to one side but not the other fails here, by name."""
        js = run_node(
            "import {PY_ONLY, WEB_ONLY, DEFAULTS} from './core.js';"
            "console.log(JSON.stringify({PY_ONLY, WEB_ONLY, keys: Object.keys(DEFAULTS)}));"
        )
        # Each side spells its own keys in its own style, so compare the names
        # rather than the strings.
        self.assertEqual({snake(k) for k in js["PY_ONLY"]}, set(PY_ONLY))
        self.assertEqual(sorted(WEB_ONLY), sorted(js["WEB_ONLY"]))

        py = {f.name for f in fields(Config)} - set(PY_ONLY)
        web = {snake(k) for k in js["keys"]} - {snake(k) for k in js["WEB_ONLY"]}
        self.assertEqual(
            py ^ web, set(),
            "these fields exist on one side only: " + repr(sorted(py ^ web)),
        )

    def test_snake_and_camel_are_inverses(self):
        for name in [f.name for f in fields(Config)]:
            self.assertEqual(snake(camel(name)), name)
        for name in [camel(f.name) for f in fields(Config)] + ["scaleHole", "targetWidth", "i"]:
            self.assertEqual(camel(snake(name)), name)

    def test_a_config_survives_python_to_web_to_python(self):
        cfg = replace(Config(), **SAMPLE)
        back = from_web(to_web(cfg))
        for key, want in SAMPLE.items():
            self.assertEqual(getattr(back, key), want, f"{key} did not round-trip")

    def test_a_config_survives_web_to_python_to_web(self):
        """The path a design takes out of the browser app and back.

        `ringSlot` is millimetres here and a multiple of the hole in the CLI, so
        the round trip is asserted on the millimetre value, which is what the
        app shows and what the slot physically is.
        """
        web_cfg = {camel(k): v for k, v in SAMPLE.items()}
        web_cfg["ringSlot"] = 7.0  # mm, as the app holds it
        payload = run_node(
            "import {toPython} from './core.js';\n"
            f"const py = toPython({json.dumps(web_cfg)});\n"
            "console.log(JSON.stringify(py));"
        )
        # `load_data` is the same entry point `Config.load` uses, so this path
        # is the one a user's `--config` actually takes.
        cfg = load_data(payload)
        self.assertAlmostEqual(cfg.ring_slot, 7.0 / SAMPLE["ring_hole"], places=5)

        again = run_node(
            "import {fromPython} from './core.js';\n"
            f"const c = fromPython({json.dumps(payload)}, []);\n"
            "console.log(JSON.stringify(c));"
        )
        self.assertEqual(again["text"], SAMPLE["text"])
        self.assertEqual(again["sizeLine1"], SAMPLE["size_line1"])
        self.assertEqual(again["baseHeight"], SAMPLE["base_height"])
        self.assertAlmostEqual(again["ringSlot"], 7.0)

    def test_the_slot_is_a_multiple_here_and_millimetres_there(self):
        """The one field a case change would silently corrupt."""
        cfg = replace(Config(), ring_hole=4.0, ring_slot=1.5)
        self.assertEqual(to_web(cfg)["ringSlot"], 6.0)          # mm
        self.assertEqual(from_web({"ringSlot": 7.0, "ringHole": 4.0}).ring_slot, 1.75)
        # A zero hole cannot be divided by; the slot falls back instead of
        # producing inf, and says so.
        notes: list[str] = []
        from_web({"ringSlot": 7.0, "ringHole": 0}, notes)
        self.assertTrue(any("ring_hole" in n for n in notes), notes)

    def test_web_only_keys_are_dropped_with_a_reason(self):
        notes: list[str] = []
        cfg = from_web({"text": "x", "targetWidth": 50, "scaleHole": False}, notes)
        self.assertEqual(cfg.text, "x")
        self.assertEqual(len(notes), 2)
        self.assertTrue(any("max-width" in n for n in notes), notes)

    def test_the_format_is_detected_from_spelling_alone(self):
        self.assertTrue(looks_like_web({"sizeLine1": 8, "ringSlot": 6.0}))
        self.assertFalse(looks_like_web({"size_line1": 8, "ring_slot": 1.5}))
        # No field either way: the CLI format, which tolerates missing keys.
        self.assertFalse(looks_like_web({}))
        self.assertFalse(looks_like_web({"_": 1, "A": 2}))

    def test_the_retired_floating_mode_becomes_raised(self):
        """A design saved in `floating` still loads, as something we can make.

        The mode is gone because a part with no plate left four controls live
        and inert. Refusing to load the file would be worse than changing one
        field and saying so.
        """
        for data, label in (
            ({"text": "Zed", "mode": "floating"}, "CLI spelling"),
            ({"text": "Zed", "mode": "floating", "sizeLine1": 8.0}, "web spelling"),
        ):
            notes: list[str] = []
            cfg = load_data(data, notes)
            self.assertEqual(cfg.mode, "raised", label)
            self.assertTrue(any("floating" in n for n in notes), f"{label}: no note, got {notes}")

    def test_the_retired_size_auto_flag_keeps_the_shape_it_described(self):
        """A one-size design must not come back with two different sizes.

        Both sliders are read now that the flag is gone, so a saved config that
        asked for one size would silently grow its second line to the stored
        `size_line2`. The migration copies the first size across instead.
        """
        for data, label in (
            ({"text": "Zed", "size_auto": True, "size_line1": 12.0, "size_line2": 9.0}, "CLI spelling"),
            ({"text": "Zed", "sizeAuto": True, "sizeLine1": 12.0, "sizeLine2": 9.0}, "web spelling"),
        ):
            notes: list[str] = []
            cfg = load_data(data, notes)
            self.assertEqual((cfg.size_line1, cfg.size_line2), (12.0, 12.0), label)
            self.assertTrue(any("size_auto" in n for n in notes), f"{label}: no note, got {notes}")

        # The flag OFF always meant two sizes, so it must pass through untouched
        # and say nothing.
        notes = []
        cfg = load_data({"text": "Zed", "size_auto": False, "size_line1": 12.0, "size_line2": 9.0}, notes)
        self.assertEqual((cfg.size_line1, cfg.size_line2), (12.0, 9.0))
        self.assertEqual(notes, [])

    def test_load_reads_either_format_off_disk(self):
        """`Config.load` is the one entry point both formats go through."""
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            web_file = os.path.join(tmp, "web.json")
            with open(web_file, "w", encoding="utf-8") as f:
                json.dump({"text": "Zed", "sizeLine1": 8.0, "ringSlot": 6.0}, f)
            cfg = Config.load(web_file)
            self.assertEqual((cfg.text, cfg.size_line1, cfg.ring_slot), ("Zed", 8.0, 1.5))

            py_file = os.path.join(tmp, "py.json")
            Config(text="Zed", size_line1=8.0).save(py_file)
            self.assertEqual(Config.load(py_file).text, "Zed")

            # And a file saved in the web spelling reads back with the same
            # numbers, which is what `textplate config --to-web` writes.
            web_spelling = os.path.join(tmp, "both.json")
            Config(text="Zed", ring_hole=4.0, ring_slot=1.5).save(web_spelling, web=True)
            again = Config.load(web_spelling)
            self.assertEqual((again.text, again.ring_slot), ("Zed", 1.5))


class IconSlotTest(unittest.TestCase):
    def test_icons_reach_the_web_config_on_all_four_sides(self):
        cfg = Config(text="x")
        web = to_web(cfg)
        self.assertEqual(sorted(web["icons"]), ["bottom", "left", "right", "top"])
        self.assertEqual(sorted(icon_slots(cfg)), sorted(web["icons"]))

    def test_a_partial_icons_map_is_normalised_not_merely_copied(self):
        cfg = from_web({"text": "x", "icons": {"left": "heart"}})
        self.assertEqual(icon_slots(cfg)["left"], "heart")
        self.assertEqual(len(icon_slots(cfg)), 4)


if __name__ == "__main__":
    unittest.main()
