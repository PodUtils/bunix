#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Check word coverage against a small guest with an unreachable word."""

from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from asm import elf
from firefox_coverage import analyze
from firefox_pack import functions, select, weight
from a64aot.elf import Elf


class FirefoxCoverage(unittest.TestCase):
    def test_source_words(self):
        entry = 0x400000
        # The general vector helper falls through to an interpreter exit.
        # The next word is inside the function but the translator cannot reach it.
        code = bytes.fromhex("00d4204e 00000000 1f2003d5 c0035fd6")
        pointer = (entry + 12).to_bytes(8, "little")
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            guest = root / "guest"
            guest.write_bytes(elf(entry, [(entry, code, 5, 0), (0x500000, pointer, 6, 0)]))
            offset = Elf(guest).off(entry)
            sites = [dict(path="/guest", off=hex(offset + i * 4), count=n)
                     for i, n in enumerate([10, 3, 2, 1])]
            first = dict(phase="first", trial="stock", endpoint="toolbar", round=1, build="b",
                         release="r", period=1000000, samples=16, dropped=0, sites=sites)
            _, hashes, ranked = functions(root, ["/guest"], weight(first))
            selection = dict(elfs=hashes, release="r", endpoint="toolbar", totalSamples=16,
                             sourceWords=3, selectedSamples=15, functions=select(ranked, 3))
            return_sites = [dict(path="[anon]", pid=1, count=3)]
            profiles = [first, {**first, "phase": "second"},
                        {**first, "phase": "return", "samples": 3, "sites": return_sites}]
            independent = {**first, "sites": [dict(sites[1], count=5)], "samples": 5, "round": 2}
            independently_scored = analyze(root, selection, profiles, independent=independent)
            self.assertEqual(independently_scored[3], {"interpreter exit": 5, "other files or anonymous": 0})
            with self.assertRaisesRegex(ValueError, "training observations"):
                analyze(root, selection, profiles, independent={**first, "round": 2})
            with self.assertRaisesRegex(ValueError, "differs in release"):
                analyze(root, selection, profiles, independent={**independent, "release": "other"})
            omissions = StringIO()
            counts = analyze(root, selection, profiles, omissions)
            self.assertEqual(counts[0], {"general helper": 10, "interpreter exit": 3,
                                         "outside blocks": 2, "outside budget": 1, "other files or anonymous": 0})
            self.assertEqual(counts[2], {"other files or anonymous": 3})
            self.assertEqual(json.loads(omissions.getvalue())["pc"], hex(entry + 12))
            with self.assertRaisesRegex(ValueError, "profile build changed"):
                analyze(root, selection, [first, {**profiles[1], "build": "other"}, profiles[2]])
            with self.assertRaisesRegex(ValueError, "ELF differs"):
                analyze(root, {**selection, "elfs": {"/guest": "wrong"}}, profiles)


if __name__ == "__main__":
    unittest.main()
