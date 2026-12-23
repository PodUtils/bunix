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

	def test_boot_evidence(self):
		# Exercise the public command. The host controls only the observations.
		with tempfile.TemporaryDirectory() as d:
			root = Path(d)
			lib = root / "lib"
			lib.mkdir()
			(lib / "machine.mjs").write_text("""
export class Machine {
	static async start(host, opt) {
		const packed = opt.packs?.length ?? 0;
		return {
			booted: async () => 'running',
			powerOff: async () => {},
			sh: async () => ({ok: !process.env.FAIL, code: process.env.FAIL ? 7 : 0,
				out: 'same', err: ''}),
			port: {marks: async () => ({prompt: 0}), stats: async () => ({
				jit: {compiled: 0}, packs: {active: packed, errors: [], hits: 0,
					pages: 1, insns: process.env.IDLE ? 0 : packed * 10}
			})}
		};
	}
}
""", encoding="utf-8")
			(lib / "node.mjs").write_text(
				"export const nodeHost = async () => ({name:'test',makeDisk:async()=>{},close:async()=>{}});",
				encoding="utf-8")
			image = root / "image.erofs"
			image.touch()
			image.with_suffix(".cmdline").touch()
			jobs = root / "jobs"
			base = ["node", HERE / "boot.mjs", "--src", root, "--image", image,
				"--bundle", image, "--packs", root / "candidate" / "pack.wasm", "--jobs", jobs]
			for name, rows, runs, env, good in (
				("compared", "job\techo same", "1", {}, True),
				("zero runs", "job\techo same", "0", {}, False),
				("empty jobs", "", "1", {}, False),
				("extra field", "job\techo same\textra", "1", {}, False),
				("duplicate job", "job\techo same\njob\techo same", "1", {}, False),
				("failed on both", "job\texit 7", "1", {"FAIL": "1"}, False),
				("idle pack", "job\techo same", "1", {"IDLE": "1"}, False),
			):
				with self.subTest(name=name):
					jobs.write_text(rows + "\n", encoding="utf-8")
					r = subprocess.run([*base, "--runs", runs],
						env={**os.environ, "SYSTEM": d, "TMPDIR": d, **env},
						capture_output=True, text=True, timeout=15)
					self.assertEqual(r.returncode == 0, good, r.stdout + r.stderr)

	def test_empty_fuzz_range(self):
		with tempfile.TemporaryDirectory() as d:
			r = subprocess.run([sys.executable, HERE / "fuzz.py", "unused", d, "2", "1"],
				capture_output=True, text=True)
			self.assertNotEqual(r.returncode, 0, r.stdout)


if __name__ == "__main__":
	unittest.main()
