#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Check CPU limits for full and half-CPU Firefox runs."""

import json
import os
from pathlib import Path
import tempfile
import unittest

from firefox_baseline import check_cpu
from firefox_cpu import allocation, process_group


class CpuAllocation(unittest.TestCase):
    def test_v1_and_v2(self):
        for version in (1, 2):
            with self.subTest(version=version), tempfile.TemporaryDirectory() as directory:
                top = Path(directory)
                leaf = top / "job" / "browser"
                leaf.mkdir(parents=True)
                (leaf / "cgroup.procs").write_text(f"{os.getpid()}\n")
                membership = ("1:cpu,cpuacct:" if version == 1 else "0::") + "/box/job/browser"
                mount = f"1 2 0:3 /box {top} rw - "
                mount += "cgroup cpu rw,cpu,cpuacct" if version == 1 else "cgroup2 cgroup2 rw"
                self.assertEqual(process_group(membership, mount), (version, leaf, top))
                for group, quota in ((top, -1), (leaf.parent, 50000), (leaf, 100000)):
                    if version == 1:
                        (group / "cpu.cfs_quota_us").write_text(str(quota))
                        (group / "cpu.cfs_period_us").write_text("100000")
                    elif quota != -1:
                        (group / "cpu.max").write_text(f"{quota} 100000")
                self.assertEqual(allocation(version, leaf, top, 1)["percent"], "50")

    def test_recorded_limits(self):
        def log(first, last):
            def line(when, pct):
                return "Firefox CPU " + json.dumps({"when": when, "affinity": 1, "quotas": [[pct, 100]],
                                                    "percent": str(pct)})
            return '\n'.join([line("before", first), '{"trial":"stock"}', line("after", last)])

        for pct in (50, 100):
            check_cpu(log(pct, pct), str(pct))
            check_cpu(log(pct, pct).replace('"affinity": 1', '"affinity": 8'), str(pct))
        for sample in (log(57, 57), log(100, 50), log(50, 50).splitlines()[1],
                       log(50, 50).replace("[[50, 100]]", "[[57, 100]]"),
                       log(50, 50).replace('"affinity": 1', '"affinity": 4', 1)):
            with self.assertRaises(ValueError):
                check_cpu(sample, "50")


if __name__ == "__main__":
    unittest.main()
