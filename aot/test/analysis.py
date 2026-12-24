# SPDX-License-Identifier: 0BSD
"""Regression tests for dataflow and profile selection."""

import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from asm import elf
from a64aot.cfg import Block, Image
from a64aot.elf import Elf
from a64aot.dec import decode
from a64aot.flow import Flow
from a64aot.profile import Profile


class AnalysisTest(unittest.TestCase):
	def test_flags_from_two_entries(self):
		# One entry reaches TST through a branch. The other starts at CMP.
		jump, tst, cmp, join = [Block(4 * i) for i in range(4)]
		for b, word, kind in ((jump, 0x14000001, "b"), (tst, 0xea00001f, "fall"),
				(cmp, 0xeb00001f, "fall"), (join, 0x54000042, "bc")):
			b.ins = [decode(b.pc, word)]
			b.kind = kind
		jump.entry, cmp.entry = 0, 1
		jump.succ, tst.pred = [tst], [jump]
		tst.succ, cmp.succ, join.pred = [join], [join], [tst, cmp]
		order = [jump, tst, cmp, join]
		f = SimpleNamespace(order=order, blocks={b.pc: b for b in order}, loops={})
		flow = Flow(f)
		self.assertIsNone(flow.kind_in[join.pc], "TST and CMP reach the same B.CS")

	def test_hot_code_across_function_boundary(self):
		start = 0x400000
		second = start + 4
		# NOP falls through to a second function with its own entry.
		code = bytes.fromhex("1f2003d5 c0035fd6")
		data = second.to_bytes(8, "little")
		with tempfile.TemporaryDirectory() as tmp:
			path = Path(tmp, "guest")
			path.write_bytes(elf(start, [(start, code, 5, 0), (0x500000, data, 6, 0)]))
			image = Image(Elf(path))
			self.assertEqual(image.keys, [start, second])
			self.assertEqual([f.start for f in image.select({start, second})], image.keys)

	def test_counts_of_both_page_images(self):
		profile = Profile([])
		profile.counts = {"file": {4: 11}, "segment": {4: 7, 8: 3}}
		for keys in (["file", "segment"], ["segment", "file"]):
			elf = SimpleNamespace(hashes={10: keys})
			self.assertEqual(profile.ran(elf), {40964: 18, 40968: 3})

	def test_each_recording_contributes(self):
		with tempfile.TemporaryDirectory() as directory:
			good = Path(directory, "boot.json")
			other = Path(directory, "jobs.json")
			good.write_text(json.dumps({"counts": {"page": [4, 12]}}))
			for rows in ([], [4, 0], [4, 1, 12], [4096, 12], [1, 12], [4, -1]):
				with self.subTest(rows=rows):
					other.write_text(json.dumps({"counts": {"page": rows}}))
					with self.assertRaisesRegex(ValueError, "jobs.json"):
						Profile([str(good), str(other)])
			other.write_text(json.dumps({"entries": {"page": [4]}}))
			combined = Profile([str(good) + ":10", str(other)])
			self.assertEqual(combined.counts, {"page": {4: 120}})
			self.assertEqual(combined.entries, {"page": {4}})


if __name__ == "__main__":
	unittest.main()
