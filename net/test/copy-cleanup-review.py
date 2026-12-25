# SPDX-License-Identifier: 0BSD
import hashlib
import importlib.util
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


class PowerCut(Exception):
	pass


class PublishedDownload(unittest.TestCase):
	def stopped(self, directory, after):
		content = b"a verified download\n"
		target = Path(directory) / "final"
		digest = hashlib.sha256(content).hexdigest()
		with patch.object(copy, "remote_sum", return_value=digest):
			work = copy.start("unused", "get", "source", str(target))
		part = work / "part"
		part.write_bytes(content)
		unlink = Path.unlink

		def cut(path, *args, **kwargs):
			if path == part and not after:
				raise PowerCut()
			unlink(path, *args, **kwargs)
			if path == part:
				raise PowerCut()

		with patch.object(Path, "unlink", cut), self.assertRaises(PowerCut):
			self.resume(work)
		self.assertEqual(target.read_bytes(), content)
		self.assertTrue((work / "state.json").exists())
		self.assertEqual(part.exists(), not after)
		return work, target

	def resume(self, work):
		with patch.dict(os.environ, BUNIX_CODE="unused"), patch.object(copy, "login", side_effect=AssertionError("unexpected share connection")):
			copy.main(["resume", str(work)])

	def test_resume_before_and_after_removing_the_staging_link(self):
		for after in (False, True):
			with self.subTest(after=after), tempfile.TemporaryDirectory() as directory:
				work, target = self.stopped(directory, after)
				self.resume(work)
				self.assertEqual(target.read_bytes(), b"a verified download\n")
				self.assertFalse(work.exists())

	def test_a_replacement_with_the_same_bytes_is_left_alone(self):
		with tempfile.TemporaryDirectory() as directory:
			work, target = self.stopped(directory, True)
			replacement = target.with_name("other")
			replacement.write_bytes(target.read_bytes())
			info = replacement.stat()
			os.replace(replacement, target)
			with self.assertRaises(ValueError):
				self.resume(work)
			self.assertTrue(os.path.samestat(info, target.stat()))
			self.assertEqual(target.read_bytes(), b"a verified download\n")
			self.assertTrue((work / "state.json").exists())

	@unittest.skipUnless(os.name == "posix", "uses POSIX directory descriptors")
	def test_download_keeps_its_staging_link_until_the_destination_name_is_flushed(self):
		with tempfile.TemporaryDirectory() as directory:
			parent = Path(directory)
			target = parent / "final"
			content = b"a file whose name must survive a restart\n"
			with patch.object(copy, "remote_sum", return_value=hashlib.sha256(content).hexdigest()):
				work = copy.start("unused", "get", "source", str(target))
			part = work / "part"
			part.write_bytes(content)
			fsync = os.fsync
			parent_info = parent.stat()

			def fail_publication(fd):
				if target.exists() and os.path.samestat(os.fstat(fd), parent_info):
					raise OSError("cannot flush destination directory")
				return fsync(fd)

			# Exercise both creating the final link and finding it on the next run.
			with patch.object(os, "fsync", fail_publication):
				for attempt in range(2):
					with self.subTest(attempt=attempt):
						with self.assertRaisesRegex(OSError, "cannot flush destination directory"):
							self.resume(work)
						self.assertTrue(part.samefile(target))
						self.assertTrue((work / "state.json").is_file())
			self.resume(work)
			self.assertEqual(target.read_bytes(), content)
			self.assertFalse(work.exists())


if __name__ == "__main__":
	unittest.main()
