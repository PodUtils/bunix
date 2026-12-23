# SPDX-License-Identifier: 0BSD
"""Regression tests for dataflow and profile selection."""

import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from a64aot.cfg import Block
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

	def test_counts_of_both_page_images(self):
		profile = Profile([])
		profile.counts = {"file": {4: 11}, "segment": {4: 7, 8: 3}}
		for keys in (["file", "segment"], ["segment", "file"]):
			elf = SimpleNamespace(hashes={10: keys})
			self.assertEqual(profile.ran(elf), {40964: 18, 40968: 3})


if __name__ == "__main__":
	unittest.main()
