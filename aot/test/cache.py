# SPDX-License-Identifier: 0BSD
"""Check the emitted cache decisions without accessing guest or host memory."""

import os
import re
import subprocess
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from a64aot.fn import Fn


class Cache(Fn):
	def __init__(self, write, prime):
		self.f = SimpleNamespace(order=[], sym="check")
		self.opt = SimpleNamespace(chase=False)
		self.cache_n = {"test": {8}}
		self.winregs = set()
		self.funnels = {}
		self.o = []
		self.nt = self.nl = 0
		self.write = write
		self.prime = prime

	def entries(self):
		if self.prime:
			# Populate the cache with a read. Both outcomes reach the next check.
			self.cached("test", "8192", 0, 8, False, "next", "next")
			self.at("next")
		self.cached("test", "%B", 0, 8, self.write, "accepted", "refused")
		for label, result in (("accepted", 1), ("refused", 0)):
			self.at(label)
			self.ret(str(result), "0")


class CacheTest(unittest.TestCase):
	def check_miss(self, write, prime, fill):
		# Only the first fill can succeed. The queried address stays symbolic.
		ir = Cache(write, prime).emit()
		ir = ir.replace("define hidden { i64, i32 } @check", "define { i64, i32 } @check")
		# Give each fill its result directly, so LLVM can fold the decision.
		calls = iter(([fill] if prime else []) + [0])
		ir, count = re.subn(r"call i32 @pk_win\([^\n]*?\)",
			lambda _: f"add i32 0, {next(calls)}", ir)
		self.assertEqual(count, 1 + int(prime))
		ir += "\n!10 = !{!\"branch_weights\", i32 2000, i32 1}\n"
		cmd = [os.path.join(os.environ.get("LLVM", ""), "clang"),
			"-x", "ir", "-S", "-emit-llvm", "-O2", "-Wno-override-module", "-o", "-", "-"]
		out = subprocess.run(cmd, input=ir, text=True, capture_output=True)
		self.assertEqual(out.returncode, 0, out.stderr)
		# Every address must miss. A result depending on %B fails the check.
		self.assertRegex(out.stdout, r"ret \{ i64, i32 \} (?:zeroinitializer|\{ i64 0, i32 0 \})")

	def test_empty(self):
		for write in (False, True):
			with self.subTest(write=write):
				self.check_miss(write, False, 0)

	def test_failed_fill(self):
		for write in (False, True):
			with self.subTest(write=write):
				self.check_miss(write, True, 0)

	def test_read_grants_no_write(self):
		self.check_miss(True, True, 4096)


if __name__ == "__main__":
	unittest.main()
