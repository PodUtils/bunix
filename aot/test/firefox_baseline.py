#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Verify the nine stock Firefox triplets in a completed runner log."""

import argparse
import json
from pathlib import Path
import re
from statistics import median

PHASES = ("first", "second", "return")


def baseline(log, build, release, packs, host, guest_mib):
    lines = log.strip().splitlines()
    if [line.strip() for line in lines if line.strip().startswith("EXIT ")] != ["EXIT 0"]:
        raise ValueError("expected one successful runner exit")
    if lines[-1].strip() != "EXIT 0":
        raise ValueError("runner exit must follow all samples")
    rows = [json.loads(line) for line in lines if line.startswith('{"trial":')]
    if any(row["trial"] != "stock" for row in rows):
        raise ValueError("expected stock launches only")
    series = iter(rows)
    times = {field: {p: [] for p in PHASES} for field in ("windowMs", "ms")}
    browser = None
    has_totals = any("siteBytesAfterReturn" in row for row in rows)

    def take(key, expected):
        row = next(series, None)
        if row is None or row.get(key) != expected:
            raise ValueError(f"expected {key}={expected}")
        return row

    for round_id in range(1, 10):
        identity = take("host", host)
        if identity["packs"] != packs:
            raise ValueError("unexpected stock packs")
        if host == "win32" and not (re.search(r"\bEdg/\d+", identity["userAgent"])
                                    or any(b["brand"] == "Microsoft Edge" for b in identity["brands"])):
            raise ValueError("expected Microsoft Edge on Windows")
        setup = take("round", round_id)
        if any((r["build"], r["release"]) != (build, release) for r in (identity, setup)):
            raise ValueError("unexpected site build or release")
        if setup["guestMiB"] != guest_mib or type(setup["setupMs"]) is not int or setup["setupMs"] <= 0:
            raise ValueError("unexpected guest memory or incomplete setup")
        if not isinstance(setup["browser"], str) or not setup["browser"] or (browser is not None and setup["browser"] != browser):
            raise ValueError("missing or changed browser version")
        browser = setup["browser"]
        for phase in PHASES:
            if phase == "return":
                restore = take("resume", "return")
                if restore["round"] != round_id or restore["resumeMs"] <= 0:
                    raise ValueError("missing verified resume for this round")
            launch = take("phase", phase)
            if launch["round"] != round_id or any(launch[k]["diagnostic"] is not None for k in ("before", "after")):
                raise ValueError("wrong round or diagnostic worker")
            window, page = launch["windowMs"], launch["ms"]
            if type(window) is not int or type(page) is not int or not 0 < window <= page:
                raise ValueError("missing or invalid paint time")
            for field in times:
                times[field][phase].append(launch[field])
        # Newer runners also report the total transfer after the final close.
        if has_totals:
            if "siteBytesAfterReturn" not in take("round", round_id):
                raise ValueError("missing end of visit")

    if next(series, None) is not None:
        raise ValueError("unexpected rows after the ninth triplet")
    for field, label in (("ms", "Page content"), ("windowMs", "Window toolbar")):
        header = f"| {label} | Runs observed / requested | Minimum ms | Median ms | Maximum ms |"
        if lines.count(header) != 1:
            raise ValueError(f"expected one {label} summary")
        i = lines.index(header)
        for j, phase in enumerate(PHASES, start=i + 2):
            values = times[field][phase]
            if lines[j:j + 1] != [f"| {phase} | 9 / 9 | {min(values)} | {median(values)} | {max(values)} |"]:
                raise ValueError(f"{phase} {label} summary differs from the raw observations")
    return browser, times


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("log", type=Path)
    p.add_argument("--build", required=True)
    p.add_argument("--release", required=True)
    p.add_argument("--pack", action="append", required=True)
    p.add_argument("--host", choices=("linux", "win32"), required=True)
    p.add_argument("--guest-mib", type=int, default=1024)
    args = p.parse_args()
    log = args.log.read_text().strip()
    try:
        browser, times = baseline(log, args.build, args.release, args.pack, args.host, args.guest_mib)
    except (ValueError, TypeError, KeyError) as error:
        p.exit(1, f"Incomplete Firefox baseline. {error}\n")
    print(f"{args.host}, browser {browser}, build {args.build}, {args.guest_mib} MiB.")
    for line in log.splitlines():
        if line.startswith(("Affinity CPU count ", "/sys/fs/cgroup/cpu")):
            print(line)
    print("| Launch | Visits | Median to toolbar (s) | Median to page (s) |")
    print("| --- | ---: | ---: | ---: |")
    for phase in PHASES:
        print(f"| {phase} | 9 | {median(times['windowMs'][phase])/1000:.3f} | {median(times['ms'][phase])/1000:.3f} |")


if __name__ == "__main__":
    main()
