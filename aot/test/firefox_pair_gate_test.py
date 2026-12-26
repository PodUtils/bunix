#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Check the two CPU gates at the exact one-third boundary."""

import contextlib
import io
import json
from pathlib import Path
import runpy
import unittest

from firefox_pair_gate import COST_FIELDS, PHASES, cost_rows, score

PACK = "c" * 64
STOCK = "a" * 64


def receipt(share, number, times=(60, 90, 90)):
    quota = f"{share * 1000} 100000"
    cpu = {"affinity": 2, "quotas": [[share * 1000, 100000]], "percent": str(share)}
    first = "trial" if number == 2 else "control"
    lines = ["On the main host (clean), commit abc1234:", quota,
             "Firefox CPU " + json.dumps(dict(when="before", **cpu))]
    for setting, digit in (("control", "a"), ("trial", "b")):
        lines.append("Pair identity " + json.dumps(dict(setting=setting, build=digit*12,
                     release=digit*64, candidate=PACK, browser="Chromium", guestMiB=1024)))
    lines.extend(["| Firefox toolbar | Pairs | Base median ms | Extra median ms | Paired difference median ms |",
                  "| --- | ---: | ---: | ---: | ---: |"])
    for phase, ms in zip(PHASES, times, strict=True):
        lines.append(f"| {phase} | 1 | 90 | {ms} | {ms - 90} |")
    lines.append("| Firefox page | Pairs | Base median ms | Extra median ms | Paired difference median ms |")
    lines.extend(["| Candidate pack requests | 0.00 | 1.00 | n/a | n/a |",
                  "| Candidate pack bytes | 0.00 | 3812012.00 | n/a | n/a |"])
    for phase, ms in zip(PHASES, times, strict=True):
        lines.append(f"| {number} | {first} | {phase} | 90 | {ms} |")
    lines.extend(["Firefox CPU " + json.dumps(dict(when="after", **cpu)), quota, "EXIT 0"])
    return "\n".join(lines)


class PairGate(unittest.TestCase):
    def setUp(self):
        self.logs = [receipt(s, n) for s in (50, 100) for n in (1, 2, 3)]

    def test_time(self):
        self.assertTrue(all(r[-1] for r in score(self.logs, PACK, STOCK)))
        self.logs[:2] = [receipt(50, n, (61, 90, 91)) for n in (1, 2)]
        self.assertEqual([r[-1] for r in score(self.logs, PACK, STOCK)],
                         [False, True, False, True, True, True])

    def test_summary_matches_pair(self):
        for original, replacement in [
            ("| first | 1 | 90 | 60 | -30 |", "| first | 1 | 90 | 60 | 30 |"),
            ("| control | second | 90 | 90 |", "| control | second | 90 | 89 |"),
            ("| Firefox toolbar |", "| Firefox page |"),
            ("b"*64, STOCK),
        ]:
            with self.subTest(field=original), self.assertRaises(ValueError):
                list(score([log.replace(original, replacement) for log in self.logs], PACK, STOCK))

    def test_visit_costs(self):
        writer = runpy.run_path(str(Path(__file__).with_name("firefox-compare.py")))
        logs = []
        for share in (50, 100):
            for n, (stock, trial) in enumerate([(10, 40), (20, 19), (50, 51)], start=1):
                head, rest = receipt(share, n).split("| Firefox toolbar |", 1)
                arms = {}
                for active, value in [(False, stock), (True, trial)]:
                    costs = dict.fromkeys(COST_FIELDS, value)
                    costs["Candidate pack requests"] = int(active)
                    costs["Candidate pack bytes"] = int(active) * 3812012
                    times = {p: {"page": 120, "toolbar": 60 if active and p == "first" else 90} for p in PHASES}
                    arms[active] = writer["LaunchSeries"]((), times, costs)
                out = io.StringIO()
                with contextlib.redirect_stdout(out):
                    writer["summary"]([arms])
                numbered = "| Pair | First setting | Launch | Control toolbar ms | Trial toolbar ms |"
                logs.append(head + out.getvalue() + numbered + rest[rest.index(f"\n| {n} | "):])
        costs = {}
        self.assertTrue(all(row[-1] for row in score(logs, PACK, STOCK, costs=costs)))
        rows = list(cost_rows(costs))
        self.assertEqual(len(rows), 2 * len(COST_FIELDS))
        self.assertIn((50, "Initial desktop open (ms)", 20, 40, 1), rows)
        self.assertIn((100, "Candidate pack bytes", 0, 3812012, 3812012), rows)
        with self.assertRaisesRegex(ValueError, "incomplete visit costs"):
            list(score([logs[0].replace("Tab after first paint", "Unknown"), *logs[1:]], PACK, STOCK, costs={}))

    def test_refuse(self):
        for original, replacement in [
            ("50000 100000", "57000 100000"), ('"affinity": 2', '"affinity": 1'),
            ("EXIT 0", "EXIT 75"), ("| first |", "| second |"), ("| control |", "| trial |"),
            (PACK, "d"*64), (STOCK, "d"*64), ("abc1234", "abc6789"),
            ("Chromium", "Other"), ("clean", "hosted"), ("1024", "2048"), ("0.00 | 1.00", "1.00 | 1.00"),
        ]:
            with self.subTest(field=original), self.assertRaises(ValueError):
                list(score([self.logs[0].replace(original, replacement, 1), *self.logs[1:]], PACK, STOCK))
        with self.assertRaisesRegex(ValueError, "duplicate"):
            list(score([self.logs[1], *self.logs[1:]], PACK, STOCK))


if __name__ == "__main__":
    unittest.main()
