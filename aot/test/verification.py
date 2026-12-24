# SPDX-License-Identifier: 0BSD
"""A comparison driver must fail if its reference did no work."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent


class VerificationTest(unittest.TestCase):
	def test_case_outcome(self):
		from cases import matched

		def run(code, fault=""):
			log = f"{fault}[lockstep] 2 events, 4 instructions, identical\n[run] status={code} cpu=0.02"
			return subprocess.CompletedProcess([], code, stdout=log)

		segfault = run(139, "[harness] segfault at 0x10000000000040 (no table) pc=0x40001c\n")
		self.assertFalse(matched("vector-mask", segfault))
		self.assertFalse(matched("far-load", run(0)))
		self.assertFalse(matched("far-copy", segfault))
		self.assertTrue(matched("far-load", segfault))
		self.assertTrue(matched("vector-mask", run(0)))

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
import { Machine as Guest } from 'MACHINE_URL';
export class Machine extends Guest {
	static async start(host, opt) {
		const loads = (opt.offers ?? []).map((offer) => ({
			url: new URL(offer.url, 'http://localhost').href, ms: 3
		}));
		const packed = (opt.packs?.length ?? 0) + loads.length;
		if (process.env.EXTRA_FETCH) host.stats.packRequests++;
		return new Machine(host, opt, {
			exec: async () => ({
				code: process.env.FAIL ? 7 : 0,
				out: packed && process.env.OUT_SPACE ? 'same ' : 'same',
				err: packed && process.env.ERR_SPACE ? ' ' : '',
			}),
			marks: async () => ({prompt: 0}),
			stats: async () => ({jit: {compiled: 0}, packs: {active: packed || Number(process.env.EXTRA_ACTIVE ?? 0), errors: [],
				loads: process.env.NO_LOAD ? [] : loads,
				hits: 0, pages: 1, insns: process.env.IDLE ? 0 : (packed || Number(process.env.EXTRA_RAN ?? 0)) * 10}}),
		});
	}
	async booted() { return 'running'; }
	async powerOff() {}
}
""".replace("MACHINE_URL", (HERE / "host/machine.mjs").as_uri()), encoding="utf-8")
			(lib / "node.mjs").write_text(
				"export const nodeHost = async () => ({name:'test',stats:{packRequests:0,packBytes:0},makeDisk:async()=>{},close:async()=>{}});",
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
				("stdout space", "job\techo same", "1", {"OUT_SPACE": "1"}, False),
				("stderr space", "job\techo same", "1", {"ERR_SPACE": "1"}, False),
				("fetched in control", "job\techo same", "1", {"EXTRA_FETCH": "1"}, False),
				("active in control", "job\techo same", "1", {"EXTRA_ACTIVE": "1"}, False),
				("ran in control", "job\techo same", "1", {"EXTRA_RAN": "1"}, False),
				("idle pack", "job\techo same", "1", {"IDLE": "1"}, False),
			):
				with self.subTest(name=name):
					jobs.write_text(rows + "\n", encoding="utf-8")
					r = subprocess.run([*base, "--runs", runs],
						env={**os.environ, "SYSTEM": d, "TMPDIR": d, **env},
						capture_output=True, text=True, timeout=15)
					self.assertEqual(r.returncode == 0, good, r.stdout + r.stderr)

			candidate = root / "candidate"
			candidate.mkdir()
			(candidate / "pack.wasm").touch()
			manifest = candidate / "packs.json"
			manifest.write_text(json.dumps({"packs": [
				{"file": "pack.wasm", "load": "use", "abi": "test", "marks": ["page"]}
			]}), encoding="utf-8")
			jobs.write_text("job\techo same\n", encoding="utf-8")
			for overrides, good in (({}, True), ({"NO_LOAD": "1"}, False)):
				r = subprocess.run([*base, "--offer-manifest", manifest],
					env={**os.environ, "SYSTEM": d, "TMPDIR": d, **overrides},
					capture_output=True, text=True, timeout=15)
				self.assertEqual(r.returncode == 0, good, r.stdout + r.stderr)

	def test_empty_fuzz_range(self):
		with tempfile.TemporaryDirectory() as d:
			r = subprocess.run([sys.executable, HERE / "fuzz.py", "unused", d, "2", "1"],
				capture_output=True, text=True)
			self.assertNotEqual(r.returncode, 0, r.stdout)


if __name__ == "__main__":
	unittest.main()
