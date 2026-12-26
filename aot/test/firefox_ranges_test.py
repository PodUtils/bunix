#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Run the whole-function control and both entries of a partial Firefox function."""

import json
from pathlib import Path
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from asm import elf
from firefox_coverage import analyze
from firefox_pack import Elf

HERE = Path(__file__).resolve().parent
ENTRY = 0x400000
RETURN = 0x600000


class FirefoxRanges(unittest.TestCase):
    def test_gap_and_reentry(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            guest = root / "guest"
            # Each ADD increments X0 once. RET uses the address in X30.
            code = struct.pack("<13I", *([0x91000400] * 12), 0xd65f03c0)
            guest.write_bytes(elf(ENTRY, [(ENTRY, code, 5, 0)]))
            offset = Elf(guest).off(ENTRY)
            sites = [dict(path="/guest", off=hex(offset + i * 4), count=1) for i in (6, 7)]
            profile = root / "first.json"
            profile.write_text(json.dumps(dict(phase="first", trial="stock", endpoint="toolbar",
                                               samples=2, dropped=0, sites=sites, release="fixture",
                                               build="fixture", round=1, period=1000000)))

            def state(x0, pc):
                regs = bytearray(800)
                for at, value in ((0, x0), (240, RETURN), (256, pc)):
                    struct.pack_into("<Q", regs, at, value)
                return regs

            for partial in (False, True):
                with self.subTest(partial=partial):
                    out = root / ("ranges" if partial else "whole")
                    args = ["--radius", "1", "--words", "5"] if partial else ["--words", "13"]
                    subprocess.run([sys.executable, HERE / "firefox_pack.py", *args,
                                    profile, root, out, "/guest"], check=True)
                    choice = json.loads((out / "selection.json").read_bytes())
                    row, = choice["functions"]
                    if partial:
                        self.assertEqual(row["ranges"], [[ENTRY, ENTRY + 4], [ENTRY + 20, ENTRY + 36]])
                        calls = [(ENTRY, 1, 1, ENTRY + 4), (ENTRY + 20, 4, 4, ENTRY + 36)]
                    else:
                        self.assertNotIn("ranges", row)
                        calls = [(ENTRY, 13, 12, RETURN)]
                    first = json.loads(profile.read_bytes())
                    gap = dict(path="/guest", off=hex(offset + 4), count=1)
                    later = {**first, "phase": "second", "sites": [gap], "samples": 1}
                    counts = analyze(root, choice, [first, later, {**later, "phase": "return"}])
                    group = "outside selected ranges" if partial else "other pack word"
                    self.assertEqual(counts[1][group], 1)
                    records = []
                    states = bytearray()
                    for pc, count, added, successor in calls:
                        records.append(dict(name=f"entry {pc:x}", pc=pc, count=count))
                        states.extend(state(11, pc) + state(11 + added, successor) + bytes(8192))
                    (out / "initial.bin").write_bytes(bytes(8192))
                    (out / "states.bin").write_bytes(states)
                    (out / "cases.json").write_text(json.dumps(records))
                    subprocess.run(["node", HERE / "compare.mjs", out], check=True)


if __name__ == "__main__":
    unittest.main()
