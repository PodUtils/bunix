#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Check stock launch records from the main and Windows runners."""

import json
from statistics import median
import unittest

from firefox_baseline import PHASES, baseline


# The median of the three group medians is four. The median of the nine is five.
FIRST = (1, 2, 9, 3, 4, 8, 5, 6, 7)


def group(first, count, host):
    lines = []
    times = []
    def row(**values):
        lines.append(json.dumps({"trial": "stock", **values}, separators=(",", ":")))

    for visit in range(first, first + count):
        window = FIRST[visit - 1] * 1000
        times.append(window)
        row(host=host, userAgent="Edg/160", brands=[], build="b", release="r", packs=["p"])
        row(round=visit, browser="160", guestMiB=1024, setupMs=1, build="b", release="r")
        for phase in PHASES:
            if phase == "return":
                row(round=visit, resume="return", resumeMs=1)
            row(round=visit, phase=phase, before={"diagnostic": None}, after={"diagnostic": None},
                ms=window + 30, windowMs=window)
        row(round=visit, siteBytesAfterReturn=400)
    for label, offset in (("Page content", 30), ("Window toolbar", 0)):
        lines.append(f"| {label} | Runs observed / requested | Minimum ms | Median ms | Maximum ms |")
        lines.append("| --- | ---: | ---: | ---: | ---: |")
        for phase in PHASES:
            lines.append(f"| {phase} | {count} / {count} | {min(times)+offset} | "
                         f"{median(times)+offset} | {max(times)+offset} |")
    return "\n".join(lines)


def edge_step(first):
    return f"--- run group {first}\n{group(first, 3, 'win32')}\n--- exit 0 after 101.2 s"


def parse(log, host="win32"):
    return baseline(log, "b", "r", ["p"], host, 1024)


class FirefoxBaseline(unittest.TestCase):
    def setUp(self):
        self.header = "edge-job: test 1234567, Edge 160, 2 CPUs, 8 GiB\n"
        self.steps = [edge_step(i) for i in (1, 4, 7)]

    def test_main_and_edge(self):
        main = group(1, 9, "linux") + "\nEXIT 0"
        native = self.header + "\n".join(self.steps)
        one_step = self.header + "--- run nine\n" + group(1, 9, "win32") + "\n--- exit 0 after 2100 s"
        for log in (native, native + "\nEXIT 0", one_step):
            self.assertEqual(parse(log), parse(main, "linux"))
            self.assertEqual(median(parse(log)[1]["windowMs"]["first"]), 5000)

    def test_three_visits(self):
        short = group(1, 3, "linux") + "\nEXIT 0"
        _, times = baseline(short, "b", "r", ["p"], "linux", 1024, 3)
        self.assertEqual(times["windowMs"]["first"], [1000, 2000, 9000])
        with self.assertRaises(ValueError):
            parse(short, "linux")
        with self.assertRaises(ValueError):
            baseline(group(1, 9, "linux") + "\nEXIT 0", "b", "r", ["p"], "linux", 1024, 3)

    def test_incomplete_or_mixed_groups(self):
        a, b, c = self.steps
        for parts in ([a, c], [a, b, b], [a, c, b], [a, b, c.rsplit("\n", 1)[0]],
                      [a, b.replace("exit 0", "exit 1"), c], [a, b, c + "\nEXIT 1"],
                      [a, b, c.replace('"browser":"160"', '"browser":"161"')],
                      [a, b, c.replace("6000", "6100", 1)], [a, self.header + b, c]):
            with self.subTest(parts=len(parts)), self.assertRaises(ValueError):
                parse(self.header + "\n".join(parts))


if __name__ == "__main__":
    unittest.main()
