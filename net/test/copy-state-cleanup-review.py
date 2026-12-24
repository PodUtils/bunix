# SPDX-License-Identifier: 0BSD
import contextlib
import hashlib
import importlib.util
import io
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch


helper = Path(__file__).resolve().parents[1] / "share" / "copy.py"
spec = importlib.util.spec_from_file_location("bunix_copy", helper)
copy = importlib.util.module_from_spec(spec)
with patch.object(sys, "dont_write_bytecode", True):
	spec.loader.exec_module(copy)


class Interrupted(Exception):
	pass


class Cleanup(unittest.TestCase):
	def resume(self, work):
		with patch.dict(os.environ, BUNIX_CODE="unused"), patch.object(copy, "login", side_effect=AssertionError("unexpected network use")):
			copy.main(["resume", str(work)])

	def test_interrupt_after_each_cleanup_unlink(self):
		content = b"complete file\n"
		digest = hashlib.sha256(content).hexdigest()
		for name in ("part", "state.json", "lock"):
			with self.subTest(name=name), tempfile.TemporaryDirectory() as directory:
				target = Path(directory) / "download"
				with patch.object(copy, "remote_sum", return_value=digest):
					work = copy.start("unused", "get", "source", str(target))
				(work / "part").write_bytes(content)
				unlink = Path.unlink
				output = io.StringIO()

				def cut(path, *args, **kwargs):
					unlink(path, *args, **kwargs)
					if path.name == name:
						raise Interrupted()

				with contextlib.redirect_stdout(output), patch.object(Path, "unlink", cut), self.assertRaises(Interrupted):
					self.resume(work)
				self.assertEqual(target.read_bytes(), content)
				if work.exists():
					with contextlib.redirect_stdout(output):
						self.resume(work)
				self.assertIn("Verified SHA-256 " + digest, output.getvalue())
				self.assertFalse(work.exists())

	def test_an_unidentified_directory_cannot_confirm_a_copy(self):
		with tempfile.TemporaryDirectory(prefix=".bunix-copy-") as directory:
			work = Path(directory)
			(work / "lock").write_bytes(b"1")
			output = io.StringIO()
			with contextlib.redirect_stdout(output), self.assertRaises((OSError, ValueError)):
				self.resume(work)
			self.assertNotIn("Verified SHA-256", output.getvalue())


if __name__ == "__main__":
	unittest.main()
