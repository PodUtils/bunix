#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Read the Linux CPU limits visible to the Firefox benchmark."""

import argparse
from fractions import Fraction
import json
import os
from pathlib import Path
import re


def cpu_percent(affinity, limits):
    if type(affinity) is not int or affinity < 1:
        raise ValueError("invalid CPU affinity")
    capacity = Fraction(affinity)
    for quota, period in limits:
        if any(type(n) is not int or n <= 0 for n in (quota, period)):
            raise ValueError("invalid CPU quota")
        capacity = min(capacity, Fraction(quota, period))
    return str(capacity * 100)


def process_group(membership, mounts):
    groups = [row.split(":", 2) for row in membership.splitlines()]
    # On a hybrid system the CPU controller can belong to the v1 hierarchy.
    has_v1_cpu = any("cpu" in row[1].split(",") for row in groups)
    version = 1 if has_v1_cpu else 2
    for hierarchy, controllers, location in groups:
        if version == 1 and "cpu" not in controllers.split(","):
            continue
        if version == 2 and (hierarchy != "0" or controllers):
            continue
        for mount in mounts.splitlines():
            before, after = mount.split(" - ")
            kind, _, options = after.split()
            if (kind, version) not in (("cgroup", 1), ("cgroup2", 2)):
                continue
            if version == 1 and "cpu" not in options.split(","):
                continue
            def path(field):
                return Path(re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), field))
            root, top = map(path, before.split()[3:5])
            location_path = Path(location)
            if ".." in location_path.parts or not location_path.is_absolute():
                continue
            # Mount roots can be relative to the parent's cgroup namespace.
            candidates = [top / location_path.relative_to("/")]
            if location_path.is_relative_to(root):
                candidates.insert(0, top / location_path.relative_to(root))
            for leaf in candidates:
                members = leaf / "cgroup.procs"
                if members.is_file() and str(os.getpid()) in members.read_text().splitlines():
                    return version, leaf, top
    raise ValueError("cannot locate the benchmark process in a mounted CPU hierarchy")


def allocation(version, leaf, top, affinity):
    limits = []
    group = leaf
    while True:
        if version == 2:
            file = group / "cpu.max"
            if file.exists():
                quota, period = file.read_text().split()
                if quota != "max":
                    limits.append((int(quota), int(period)))
        else:
            quota = int((group / "cpu.cfs_quota_us").read_text())
            period = int((group / "cpu.cfs_period_us").read_text())
            if quota != -1:
                limits.append((quota, period))
        if group == top:
            break
        group = group.parent
    return {"affinity": affinity, "quotas": limits, "percent": cpu_percent(affinity, limits)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("when", choices=("before", "after"))
    parser.add_argument("--expect", choices=("50", "100"))
    args = parser.parse_args()
    try:
        group = process_group(Path("/proc/self/cgroup").read_text(), Path("/proc/self/mountinfo").read_text())
        sample = allocation(*group, len(os.sched_getaffinity(0)))
    except (OSError, ValueError) as error:
        parser.exit(1, f"CPU allocation unavailable. {error}\n")
    print("Firefox CPU " + json.dumps({"when": args.when, **sample}))
    if args.expect and (sample["affinity"] != 1 or sample["percent"] != args.expect):
        parser.exit(1, f"Expected one allowed CPU at {args.expect}%. Found {sample['affinity']} allowed at {sample['percent']}% total.\n")
