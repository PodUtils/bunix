#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Check word coverage against a small guest with an unreachable word."""

import hashlib
from io import StringIO
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from asm import elf
from firefox_coverage import analyze
from firefox_pack import functions, select, weight
from a64aot.elf import Elf


class FirefoxCoverage(unittest.TestCase):
    def test_two_first_launches(self):
        entry = 0x400000
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            ret = bytes.fromhex("c0035fd6")
            addr = entry + 4096
            guest = root / "guest"
            guest.write_bytes(elf(entry, [(entry, ret, 5, 0), (addr, ret, 5, 0),
                                          (addr + 4096, addr.to_bytes(8, "little"), 6, 0)]))
            image = Elf(guest)
            def first(a, b):
                sites = [dict(path="/guest", off=hex(image.off(pc)), count=n)
                         for pc, n in [(entry, a), (addr, b)]]
                return dict(trial="stock", phase="first", endpoint="toolbar", release="r", build="b",
                            period=1000000, round=1, samples=a+b, dropped=0, sites=sites)

            def write(name, report):
                dest = root / name
                dest.write_text(json.dumps(report))
                return dest

            original, extra, unseen = first(4, 1), first(1, 9), first(2, 3)
            before, more = write("first", original), write("more", extra)
            later = [write(p, {**original, "phase": p}) for p in ("second", "return")]
            tools = Path(__file__).parent
            for train in (False, True):
                out = root / ("two" if train else "one")
                args = ["--train-with", more] if train else []
                subprocess.run([sys.executable, tools / "firefox_pack.py", before, root, out,
                                "/guest", "--select-only", "--words", "1", *args], check=True,
                               capture_output=True)
                path = out / "selection.json"
                selected = json.loads(path.read_bytes())
                self.assertEqual([r["pc"] for r in selected["functions"]], [addr if train else entry])
                self.assertEqual(selected["totalSamples"], 15 if train else 5)
                self.assertEqual(selected.get("additionalSampleSha256"),
                                 hashlib.sha256(more.read_bytes()).hexdigest() if train else None)
                cmd = [sys.executable, tools / "firefox_coverage.py", root, path, before, *later,
                       "--independent-first", write("third", unseen)]
                run = subprocess.run([*cmd, *args], check=True, capture_output=True, text=True)
                self.assertIn("| other pack word | " + ("1 | 1 | 1 | 3 |" if train else "4 | 4 | 4 | 2 |"),
                              run.stdout)
                if train:
                    bad = subprocess.run([*cmd, "--train-with", before], capture_output=True, text=True)
                    self.assertNotEqual(bad.returncode, 0)
                    self.assertIn("additional training input differs", bad.stderr)
                    with self.assertRaisesRegex(ValueError, "repeats"):
                        analyze(root, selected, [original, *[json.loads(f.read_bytes()) for f in later]],
                                independent={**extra, "sites": extra["sites"][::-1]}, extra=extra)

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
