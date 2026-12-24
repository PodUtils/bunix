# SPDX-License-Identifier: 0BSD
"""Compare a generated pack with qemu-aarch64. Run with a scratch directory."""

import argparse
import json
import random
import signal
import subprocess
import sys
from pathlib import Path

from gen import Pools
from oracle import CODE, DATA, fault_reference, reference

HERE = Path(__file__).resolve().parent

CHOSEN = {
	"overflow": ["mov x0, #0x7fffffffffffffff", "adds x0, x0, #1"],
	"borrow": ["mov w0, #0", "subs w0, w0, #1", "sbcs w1, w1, w2"],
	"carry": ["mov x0, #-1", "adds x0, x0, #1", "adcs x1, x1, x2"],
	"conditional": ["cmp x0, x0", "ccmp w2, #7, #9, ne", "csel x3, x4, x5, vs"],
	"divide_zero": ["sdiv w1, w0, wzr", "udiv x2, x3, xzr"],
	"divide_min": ["mov x3, #0x8000000000000000", "mov x4, #-1", "sdiv x5, x3, x4"],
	"nan_moves": ["fmov x3, d1", "fmov d5, x3", "fmov s1, s5"],
	"unaligned": ["str x1, [x29, #7]", "ldr x2, [x29, #7]"],
	"pair": ["stp q0, q1, [x29]", "ldp q3, q4, [x29]"],
	"acquire_release": ["stlr x1, [x29]", "ldar x2, [x29]"],
	"acquire_release_byte": ["add x0, x29, #1", "stlrb w1, [x0]", "ldarb w2, [x0]"],
	"mask": ["cmeq v3.16b, v0.16b, v2.16b", "and v4.16b, v3.16b, v1.16b",
		"ext v5.16b, v4.16b, v4.16b, #8", "zip1 v6.16b, v5.16b, v4.16b", "addv b0, v6.16b"],
}


def compare(directory, rows):
	(directory / "cases.json").write_text(json.dumps(rows), encoding="utf-8")
	subprocess.run([sys.executable, HERE.parent / "aot.py", "-o", directory, directory / "cases.elf"], check=True)
	subprocess.run(["node", HERE / "compare.mjs", directory], check=True)


def faults(directory, seed):
	# X29 points eight bytes before the second data page.
	unaligned = ["add x0, x29, #1"]
	unmapped = ["add x0, x29, #8", "add x0, x0, #1, lsl #12"]
	tests = (
		("undefined_word", ["add x1, x1, #1"], "udf #0", signal.SIGILL, CODE + 4),
		("load_unmapped", unmapped, "ldr x1, [x0], #8", signal.SIGSEGV, DATA + 8192),
		("store_unmapped", unmapped, "str x1, [x0], #8", signal.SIGSEGV, DATA + 8192),
		("load_acquire_unaligned", unaligned, "ldar x1, [x0]", signal.SIGBUS, DATA + 4089),
		("store_release_unaligned", unaligned, "stlr x1, [x0]", signal.SIGBUS, DATA + 4089),
	)
	failed = []
	for name, prefix, insn, sig, address in tests:
		d = directory / name
		row = fault_reference(d, name, prefix, insn, sig, address, seed)
		try:
			compare(d, [row])
		except subprocess.CalledProcessError:
			failed.append(name)
	if failed:
		raise SystemExit("different fault exits: " + ", ".join(failed))


def main():
	p = argparse.ArgumentParser(description=__doc__)
	p.add_argument("dir", type=Path)
	p.add_argument("--faults", action="store_true", help="also compare precise exits for faulting accesses")
	p.add_argument("--seed", type=int, default=1)
	p.add_argument("--count", type=int, default=100, help="additional decoder-selected instructions")
	a = p.parse_args()
	if a.count < 0:
		p.error("count must be nonnegative")
	cases = list(CHOSEN.items())
	if a.count:
		rng = random.Random(a.seed)
		pools = Pools(rng, 60000)
		keys = [k for k in pools.keys[0] if k[0] not in ("rdtp", "wrtp")]
		rng.shuffle(keys)
		for i in range(a.count):
			word = rng.choice(pools.plain[keys[i % len(keys)]])
			cases.append((f"random_{i}_{word:08x}", [f".inst 0x{word:08x}"]))
	pcs = reference(a.dir, cases, a.seed)
	rows = [dict(name=name, pc=pc, count=len(lines) + 2) for (name, lines), pc in zip(cases, pcs)]
	compare(a.dir, rows)
	if a.faults:
		faults(a.dir, a.seed)


if __name__ == "__main__":
	main()
