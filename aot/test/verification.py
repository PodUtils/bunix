# SPDX-License-Identifier: 0BSD
"""A comparison driver must fail if its reference did no work."""

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent


class VerificationTest(unittest.TestCase):
	def test_decoder_reference(self):
		with tempfile.TemporaryDirectory() as d:
			mc = Path(d, "llvm-mc")
			for script in ("exit 2", "exit 0", "echo '  nop'"):
				with self.subTest(script=script):
					mc.write_text("#!/bin/sh\n" + script + "\n", encoding="utf-8")
					mc.chmod(0o755)
					r = subprocess.run([sys.executable, HERE / "decode.py", "5"],
						env={**os.environ, "LLVM": d}, capture_output=True, text=True)
					self.assertNotEqual(r.returncode, 0, r.stdout)

	def test_empty_fuzz_range(self):
		with tempfile.TemporaryDirectory() as d:
			r = subprocess.run([sys.executable, HERE / "fuzz.py", "unused", d, "2", "1"],
				capture_output=True, text=True)
			self.assertNotEqual(r.returncode, 0, r.stdout)


if __name__ == "__main__":
	unittest.main()
