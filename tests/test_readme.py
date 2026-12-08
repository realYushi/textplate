"""Run the CLI commands the README tells people to run.

The README is the front door: `python -m textplate make --text 'Happy\nBirthday'
-o out` in a fenced block is the first thing a reader types. Nothing executed
those lines, so a renamed flag or a moved positional could sit in the docs for a
release while the code moved on — and the one thing a reader would conclude is
that the tool is broken.

Two promises here. Every line in the README's shell blocks that calls
`textplate` is either executed or listed in NOT_A_COMMAND with a reason, so a new
example cannot be added without someone deciding it runs. And the commands those
lines describe actually succeed against a temp directory, in document order, so
the `out/keychain.json` the config example reads is the one the make example
wrote.

Paths in the README (`out/`, `names.txt`, `design.json`) are relative to the
reader's shell, so they are rewritten into a temp dir before the run. A path the
runner does not know is a failure, not a skip.

Run with `python -m unittest discover tests` (~3 s, builds twice).
"""

from __future__ import annotations

import json
import os
import re
import shlex
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
README = os.path.join(ROOT, "README.md")

# Lines in a shell block that mention textplate but are not a command a reader
# runs in a project checkout. Each one says why, so the exemption can be judged.
NOT_A_COMMAND = {
    "textplate make    build one plate": "column layout in the subcommand list",
    "textplate batch   one plate per line of a text file": "column layout",
    "textplate fonts   list the font files textplate can use (--search)": "column layout",
    "textplate icons   list the built-in icon shapes": "column layout",
    "textplate inspect report size / volume / watertightness of an STL or 3MF": "column layout",
}

# Reader-relative paths, in the order the README introduces them. Rewritten to
# the temp dir; the runner fails rather than guesses when it sees anything else.
PATHS = ("out/plate.json", "out/", "names.txt", "design.json")


def shell_blocks() -> list[str]:
    """Every fenced block tagged as a shell, in document order."""
    out, buf, lang = [], [], None
    with open(README, encoding="utf-8") as handle:
        lines = handle.read().splitlines()
    for line in lines:
        if line.startswith("```"):
            if lang is None:
                lang = line[3:].strip()
                buf = []
            else:
                if lang in ("bash", "sh", "console", ""):
                    out.append("\n".join(buf) + "\n")
                lang = None
            continue
        if lang is not None:
            buf.append(line)
    return out


def textplate_lines() -> list[str]:
    """The command lines in those blocks that invoke textplate."""
    found = []
    for block in shell_blocks():
        for raw in block.splitlines():
            line = raw.split("#", 1)[0].strip()
            if not re.search(r"(?:^|[/ ])(?:textplate) ", line):
                continue
            if line.split()[0] in ("npm", "npx", "open", "git", "cd"):
                continue
            found.append(line)
    return found


class ReadmeCommandsTest(unittest.TestCase):
    def test_every_documented_textplate_line_is_run_or_explained(self):
        unexplained = [
            ln for ln in textplate_lines() if ln not in NOT_A_COMMAND
        ]
        # Every one of these ends up in the run below; this test only names the
        # ones a person has to think about, so adding an example fails here
        # until it is either wired into the runner or given a reason.
        for line in unexplained:
            self.assertRegex(
                line,
                r"(make|batch|config|fonts|icons|inspect)\b",
                f"a shell line mentioning textplate but not a subcommand: {line}",
            )
        self.assertGreaterEqual(len(unexplained), 3, "the README lost its CLI examples")

    def test_documented_commands_succeed_in_order(self):
        tmp = tempfile.mkdtemp(prefix="textplate-readme-")
        with open(os.path.join(tmp, "names.txt"), "w", encoding="utf-8") as fh:
            fh.write("Ana\nBen\n")
        ran = []
        for line in textplate_lines():
            if line in NOT_A_COMMAND:
                continue
            argv = self._rewrite(line, tmp)
            res = subprocess.run(argv, cwd=tmp, capture_output=True, text=True)
            self.assertEqual(
                res.returncode, 0,
                f"README command failed: {line}\n{res.stdout}\n{res.stderr}",
            )
            ran.append(line)

        # The examples promise these two files, and the config example reads the
        # one the make example wrote.
        self.assertTrue(os.path.isfile(os.path.join(tmp, "out", "plate.json")))
        self.assertTrue(os.path.isfile(os.path.join(tmp, "out", "plate.3mf")))
        with open(os.path.join(tmp, "design.json"), encoding="utf-8") as fh:
            payload = json.load(fh)  # the app's spelling, camelCase
        self.assertIn("sizeLine1", payload)
        # ...and the batch example made one plate per line.
        self.assertEqual(
            sorted(f for f in os.listdir(os.path.join(tmp, "out")) if f.endswith(".3mf")),
            ["01_Ana.3mf", "02_Ben.3mf", "plate.3mf"],
        )
        self.assertGreaterEqual(len(ran), 3, ran)

    def test_a_path_the_runner_does_not_know_fails_loudly(self):
        # A README edit that invents `-o artefacts` must not silently pass by
        # writing somewhere outside the temp dir.
        with self.assertRaises(AssertionError) as caught:
            self._rewrite("textplate make --text Hi -o artefacts", tempfile.mkdtemp())
        self.assertIn("artefacts", str(caught.exception))

    def _rewrite(self, line: str, tmp: str) -> list[str]:
        """The documented line as an argv, with reader-relative paths moved."""
        # `python -m textplate`, `python3 -m textplate` and `.venv/bin/python -m
        # textplate` are all the same command once installed.
        stripped = re.sub(r"^(?:\.venv/bin/)?python3?\s+(?:-m\s+)?", "", line.strip())
        words = shlex.split(stripped)
        self.assertEqual(words[0], "textplate", f"not a textplate command: {line!r}")
        out = [sys.executable, "-m", "textplate"]
        previous = None
        for word in words[1:]:
            if word in ("make", "batch", "config", "fonts", "icons", "inspect"):
                out.append(word)
            elif word.startswith("-"):
                out.append(word)
            elif word in PATHS:
                target = os.path.join(tmp, word)
                os.makedirs(os.path.dirname(target) or tmp, exist_ok=True)
                out.append(target)
            elif word in ("out", "out/"):
                # The examples' output directory: give it a temp one.
                out.append(os.path.join(tmp, "out"))
                os.makedirs(os.path.join(tmp, "out"), exist_ok=True)
            elif previous is not None and previous.startswith("-") and previous not in ("-o", "--out"):
                out.append(word)  # a flag's value: text, a font, a count
            else:
                self.fail(
                    f"README uses a path the runner does not know: {word!r} in {line!r}. "
                    "Add it to PATHS (and the setup) or give the line a reason in NOT_A_COMMAND."
                )
            previous = word
        os.makedirs(os.path.join(tmp, "out"), exist_ok=True)
        return out


if __name__ == "__main__":
    unittest.main()
