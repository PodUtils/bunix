#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Check the I/O tables at the toolbar and the page."""
from copy import deepcopy
from pathlib import Path
import runpy
import unittest

reader = runpy.run_path(str(Path(__file__).with_name("firefox-costs.py")))


def sample(reads, fetched):
    images = [
        dict(digest="a" * 64, calls=0, syncMs=0, ramBytesRead=0, diskBytes=0, netBytes=fetched),
        dict(digest="b" * 64, calls=reads, syncMs=reads / 2, ramBytesRead=0, diskBytes=4096 * reads, netBytes=0),
    ]
    return dict(images=images, imageNetBytes=fetched, imageDiskBytes=4096 * reads)


class FirefoxCosts(unittest.TestCase):
    def setUp(self):
        self.row = dict(trial="stock", round=1, phase="first", windowMs=5, ms=10,
                        before=sample(1, 0), atWindow=sample(3, 64), after=sample(4, 64))

    def test_image_intervals(self):
        self.row["atWindow"]["images"].reverse()
        rows = list(reader["image_costs"](self.row))
        self.assertEqual(len(rows), 4)
        by_image = {(r[3], r[4]): r[5:] for r in rows}
        self.assertEqual(by_image["click to toolbar", "a" * 64], ["0", "0.0", "0", "0", "64"])
        self.assertEqual(by_image["click to toolbar", "b" * 64], ["2", "1.0", "0", "8192", "0"])
        self.assertEqual(by_image["toolbar to page", "b" * 64], ["1", "0.5", "0", "4096", "0"])

    def test_invalid_image_samples(self):
        for field, value in (("calls", -1), ("calls", 0), ("netBytes", 1), ("ramBytesRead", True),
                             ("digest", "a" * 64), ("digest", "c" * 64), ("syncMs", float("nan"))):
            row = deepcopy(self.row)
            row["atWindow"]["images"][1][field] = value
            with self.subTest(field=field, value=value), self.assertRaises(ValueError):
                list(reader["image_costs"](row))

    def test_unpack_costs(self):
        for key, n in (("before", 1), ("atWindow", 3), ("after", 3)):
            self.row[key]["diagnostic"] = dict(diskUnpackCalls=n, diskPackedBytes=16*n,
                                               diskUnpackedBytes=4096*n, diskUnpackMs=n/4)
        rows = list(reader["unpack_costs"](self.row))
        self.assertEqual(rows[0][4:], ["2", "32", "8192", "0.500"])
        self.assertEqual(rows[1][4:], ["0", "0", "0", "0.000"])
        del self.row["after"]["diagnostic"]["diskPackedBytes"]
        with self.assertRaises(ValueError):
            list(reader["unpack_costs"](self.row))

    def test_guest_counters(self):
        self.row["before"].update(guestNetBytes=[1, 2], profileRegistry="unobserved")
        self.row["after"].update(guestNetBytes=[13, 7], profileRegistry="present")
        self.assertEqual(list(reader["guest_costs"](self.row))[0][3:], ["12", "5", "unobserved", "present"])
        for counters in ([0, 2], [2], [True, 3]):
            self.row["after"]["guestNetBytes"] = counters
            with self.subTest(counters=counters), self.assertRaises(ValueError):
                list(reader["guest_costs"](self.row))


if __name__ == "__main__":
    unittest.main()
