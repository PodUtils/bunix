# SPDX-License-Identifier: 0BSD
"""Compare a generated pack with qemu-aarch64. Run with a scratch directory."""

import argparse
import json
import random
import subprocess
import sys
from pathlib import Path

from gen import Pools
from oracle import reference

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
	"mask": ["cmeq v3.16b, v0.16b, v2.16b", "and v4.16b, v3.16b, v1.16b",
		"ext v5.16b, v4.16b, v4.16b, #8", "zip1 v6.16b, v5.16b, v4.16b", "addv b0, v6.16b"],
}


def main():
	p = argparse.ArgumentParser(description=__doc__)
	p.add_argument("dir", type=Path)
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
	(a.dir / "cases.json").write_text(json.dumps(rows), encoding="utf-8")
	subprocess.run([sys.executable, HERE.parent / "aot.py", "-o", a.dir, a.dir / "cases.elf"], check=True)
	subprocess.run(["node", HERE / "compare.mjs", a.dir], check=True)


if __name__ == "__main__":
	main()
