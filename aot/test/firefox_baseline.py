#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Verify the stock Firefox triplets in a completed runner log."""

import argparse
import json
from pathlib import Path
import re
from statistics import median

from firefox_cpu import cpu_percent

PHASES = ("first", "second", "return")


def runner_steps(log, host):
    lines = log.strip().splitlines()
    exits = [i for i, line in enumerate(lines) if line.strip().startswith("EXIT ")]
    if exits:
        if exits != [len(lines) - 1] or lines[-1].strip() != "EXIT 0":
            raise ValueError("expected one successful final runner exit")
        lines.pop()
    if host != "win32" or not any(line.startswith("edge-job: ") for line in lines):
        if not exits:
            raise ValueError("missing runner exit")
        return [lines]

    # The Windows runner starts another step even when the previous step failed.
    if sum(line.startswith("edge-job: ") for line in lines) != 1:
        raise ValueError("expected one completed Edge job")
    steps = []
    active = None
    for line in lines:
        if line.startswith("--- exit "):
            if active is None or not re.fullmatch(r"--- exit 0 after [0-9]+(?:\.[0-9]+)? s", line):
                raise ValueError("invalid or failed Edge step")
            steps.append(active)
            active = None
        elif line.startswith("--- "):
            if active is not None:
                raise ValueError("missing Edge step exit")
            active = []
        elif active is not None:
            active.append(line)
        elif line.startswith('{"trial":') or line.startswith("| "):
            raise ValueError("Firefox data outside an Edge step")
    if active is not None or not steps:
        raise ValueError("incomplete Edge runner log")
    return [step for step in steps if any(line.startswith('{"trial":') for line in step)]


def visit_group(lines, first_round, count, build, release, packs, host, guest_mib):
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

    for round_id in range(first_round, first_round + count):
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
                if restore["round"] != round_id or type(restore["resumeMs"]) is not int or restore["resumeMs"] <= 0:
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
        raise ValueError("unexpected rows after the last triplet")
    for field, label in (("ms", "Page content"), ("windowMs", "Window toolbar")):
        header = f"| {label} | Runs observed / requested | Minimum ms | Median ms | Maximum ms |"
        if lines.count(header) != 1:
            raise ValueError(f"expected one {label} summary")
        i = lines.index(header)
        for j, phase in enumerate(PHASES, start=i + 2):
            values = times[field][phase]
            if lines[j:j + 1] != [f"| {phase} | {count} / {count} | {min(values)} | {median(values)} | {max(values)} |"]:
                raise ValueError(f"{phase} {label} summary differs from the raw observations")
    return browser, times


def baseline(log, build, release, packs, host, guest_mib, visits=9):
    steps = runner_steps(log, host)
    if visits not in (3, 9) or len(steps) not in (1, visits // 3):
        raise ValueError("expected one complete series or groups of three visits")
    times = {field: {p: [] for p in PHASES} for field in ("windowMs", "ms")}
    browser = None
    count = visits // len(steps)
    for index, step in enumerate(steps):
        version, group = visit_group(step, 1 + index * count, count, build, release, packs, host, guest_mib)
        if browser is not None and version != browser:
            raise ValueError("browser changed between steps")
        browser = version
        for field in times:
            for phase in PHASES:
                times[field][phase].extend(group[field][phase])
    return browser, times


def check_cpu(log, expected):
    lines = log.splitlines()
    entries = [(i, json.loads(line.removeprefix("Firefox CPU "))) for i, line in enumerate(lines)
               if line.startswith("Firefox CPU ")]
    if not entries and expected is None:
        return
    if [sample["when"] for _, sample in entries] != ["before", "after"]:
        raise ValueError("missing CPU allocation before or after the run")
    raw = [i for i, line in enumerate(lines) if line.startswith('{"trial":')]
    if not raw or not entries[0][0] < raw[0] <= raw[-1] < entries[1][0]:
        raise ValueError("CPU samples must bracket the visits")
    before, after = (sample for _, sample in entries)
    for key in ("affinity", "quotas", "percent"):
        if before[key] != after[key]:
            raise ValueError("CPU allocation changed during the series")
    if before["percent"] != cpu_percent(before["affinity"], before["quotas"]):
        raise ValueError("reported CPU allocation differs from the affinity and quotas")
    if expected and before["percent"] != expected:
        raise ValueError(f"the series needs an effective allocation of {expected}% of one CPU")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("log", type=Path)
    p.add_argument("--visits", type=int, choices=(3, 9), default=9)
    p.add_argument("--build", required=True)
    p.add_argument("--release", required=True)
    p.add_argument("--pack", action="append", required=True)
    p.add_argument("--host", choices=("linux", "win32"), required=True)
    p.add_argument("--guest-mib", type=int, default=1024)
    p.add_argument("--cpu-percent", choices=("50", "100"), help="require the recorded Linux allocation")
    args = p.parse_args()
    if args.cpu_percent and args.host != "linux":
        p.error("--cpu-percent applies to Linux")
    log = args.log.read_text().strip()
    try:
        browser, times = baseline(log, args.build, args.release, args.pack, args.host, args.guest_mib, args.visits)
        if args.host == "linux":
            check_cpu(log, args.cpu_percent)
    except (ValueError, TypeError, KeyError) as error:
        p.exit(1, f"Incomplete Firefox baseline. {error}\n")
    print(f"{args.host}, browser {browser}, build {args.build}, {args.guest_mib} MiB.")
    for line in log.splitlines():
        if line.startswith(("Affinity CPU count ", "/sys/fs/cgroup/cpu", "Firefox CPU ", "edge-job: ")):
            print(line)
    print("| Launch | Visits | Median to toolbar (s) | Median to page (s) |")
    print("| --- | ---: | ---: | ---: |")
    for phase in PHASES:
        print(f"| {phase} | {args.visits} | {median(times['windowMs'][phase])/1000:.3f} | {median(times['ms'][phase])/1000:.3f} |")


if __name__ == "__main__":
    main()
