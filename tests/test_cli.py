"""CLI contracts, checked against the files the CLI actually writes.

Both promises here are load-bearing for anyone scripting keygen and both break
silently:

* `make --json` writes JSON *and nothing else* to stdout. The human report used
  to share stdout, which made `... | jq` fail on line 1 while the exit code
  still said success.
* A config a human can fix comes back as one line and a non-zero exit, not a
  traceback.

Run with `python -m unittest discover tests` (~2 s, builds once).
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def run(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, "-m", "keygen", *args],
        cwd=ROOT, capture_output=True, text=True,
    )


class KeygenCliTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="keygen-test-")
        cls.build = run("make", "--text", "Hi", "-o", cls.tmp, "--name", "k")
        assert cls.build.returncode == 0, cls.build.stderr

    def test_json_is_the_only_thing_on_stdout(self):
        res = run("make", "--text", "Hi", "-o", self.tmp, "--json")
        self.assertEqual(res.returncode, 0, res.stderr)
        payload = json.loads(res.stdout)  # raises if the report leaked in
        self.assertIn("info", payload)
        self.assertIn("files", payload)

    def test_a_bad_config_is_one_line_and_a_failure(self):
        res = run("make", "--text", "", "-o", self.tmp)
        self.assertEqual(res.returncode, 1)
        self.assertNotIn("Traceback", res.stderr)
        self.assertIn("text is empty", res.stderr)

    def test_a_missing_batch_file_is_one_line_and_a_failure(self):
        res = run("batch", os.path.join(self.tmp, "nope.txt"))
        self.assertEqual(res.returncode, 1)
        self.assertNotIn("Traceback", res.stderr)
        self.assertIn("nope.txt", res.stderr)


if __name__ == "__main__":
    unittest.main()
