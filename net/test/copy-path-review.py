# SPDX-License-Identifier: 0BSD
import contextlib
import hashlib
import importlib.util
import io
import json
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


@unittest.skipUnless(os.name == "posix", "uses POSIX symlink traversal")
class LocalPath(unittest.TestCase):
	def setUp(self):
		directory = tempfile.TemporaryDirectory()
		self.addCleanup(directory.cleanup)
		self.addCleanup(os.chdir, os.getcwd())
		os.chdir(directory.name)
		self.project = Path("project")
		self.data = Path("data")
		self.project.mkdir()
		(self.data / "build").mkdir(parents=True)
		(self.project / "current").symlink_to("../data/build", target_is_directory=True)
		self.via_link = self.project / "current" / ".."

	def test_upload_records_the_source_selected_by_the_filesystem(self):
		chosen = self.data / "input"
		chosen.write_bytes(b"selected data\n")
		(self.project / "input").write_bytes(b"another file\n")
		for path in (chosen, self.data / "build" / ".." / "input", self.via_link / "input"):
			with self.subTest(path=str(path)):
				expected = path.read_bytes()
				self.assertEqual(expected, chosen.read_bytes())
				with patch.object(copy, "login", return_value=""):
					work = copy.start("unused", "put", str(path), "uploaded")
				record = json.loads((work / "state.json").read_text(encoding="utf-8"))
				self.assertEqual(record["sha256"], hashlib.sha256(expected).hexdigest())
				self.assertTrue(Path(record["local"]).samefile(path))

	def test_download_publishes_in_the_selected_directory(self):
		content = b"verified download\n"
		digest = hashlib.sha256(content).hexdigest()
		target = self.via_link / "received"
		with patch.object(copy, "remote_sum", return_value=digest):
			work = copy.start("unused", "get", "source", str(target))
		(work / "part").write_bytes(content)
		output = io.StringIO()
		with patch.dict(os.environ, BUNIX_CODE="unused"), contextlib.redirect_stdout(output):
			with patch.object(copy, "login", side_effect=AssertionError("unexpected transfer")):
				copy.main(["resume", str(work)])
		self.assertIn("Verified SHA-256 " + digest, output.getvalue())
		self.assertFalse((self.project / "received").exists(), "published in the lexical parent")
		self.assertEqual(target.read_bytes(), content)
		self.assertTrue(target.samefile(self.data / "received"))

	def test_a_dangling_link_at_the_selected_destination_is_occupied(self):
		link = self.data / "received"
		link.symlink_to("absent")
		with patch.object(copy, "remote_sum", return_value=hashlib.sha256(b"x").hexdigest()):
			with self.assertRaisesRegex(ValueError, "destination already exists"):
				copy.start("unused", "get", "source", str(self.via_link / "received"))
		self.assertTrue(link.is_symlink())
		self.assertFalse((self.data / "absent").exists())


if __name__ == "__main__":
	unittest.main()
