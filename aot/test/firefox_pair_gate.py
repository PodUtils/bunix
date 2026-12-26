#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Check six numbered main-host orders for the Firefox toolbar pack."""

import argparse
from decimal import Decimal
from fractions import Fraction
import json
from pathlib import Path
import re
from statistics import median

from firefox_baseline import PHASES, runner_steps
from firefox_cpu import cpu_percent


def pair(log, candidate, stock_release):
    header = re.match(r"On the main host \(clean\), commit ([0-9a-f]{7,40}):", log)
    if not header:
        raise ValueError("expected the main host and commit")
    lines, = runner_steps(log, "linux")
    raw = []
    for i, line in enumerate(lines):
        match = re.fullmatch(r"(max|[1-9]\d*)\s+([1-9]\d*)", line)
        if match:
            raw.append((i, *match.groups()))
    bounds = [(i, json.loads(line.removeprefix("Firefox CPU "))) for i, line in enumerate(lines)
              if line.startswith("Firefox CPU ")]
    if len(raw) != 2 or len(bounds) != 2 or any(a == "max" for _, a, _ in raw):
        raise ValueError("expected both raw quotas and both effective CPU samples")
    (begin, before), (end, after) = bounds
    share = Fraction(100 * int(raw[0][1]), int(raw[0][2]))
    if (raw[0][1:] != raw[1][1:] or share not in (50, 100) or
            before.pop("when") != "before" or after.pop("when") != "after" or before != after or
            before["percent"] != str(share) or cpu_percent(before["affinity"], before["quotas"]) != str(share)):
        raise ValueError("unexpected CPU allocation")

    delivery = {}
    arms = {}
    records = []
    for i, line in enumerate(lines):
        if line.startswith("Pair identity "):
            row = json.loads(line.removeprefix("Pair identity "))
            setting = row["setting"]
            if (setting not in ("control", "trial") or setting in arms or row["candidate"] != candidate
                    or row["guestMiB"] != 1024 or not re.fullmatch(r"[a-f0-9]{12}", row["build"])
                    or not re.fullmatch(r"[a-f0-9]{64}", row["release"]) or not row["browser"]):
                raise ValueError("unexpected pair identity")
            arms[setting] = (row["build"], row["release"], row["browser"])
        elif line.startswith("| Candidate pack "):
            match = re.fullmatch(r"\| Candidate pack (bytes|requests) \| 0\.00 \| ([1-9]\d*)\.00 \| n/a \| n/a \|", line)
            if not match or match[1] in delivery:
                raise ValueError("unexpected pack delivery")
            delivery[match[1]] = int(match[2])
        elif m := re.fullmatch(r"\| ([1-3]) \| (control|trial) \| (first|second|return) \| ([1-9]\d*) \| ([1-9]\d*) \|", line):
            records.append(m.groups())
        else:
            continue
        if not raw[0][0] < begin < i < end < raw[1][0]:
            raise ValueError("the CPU samples must bracket the pair")
    if arms.keys() != {"control", "trial"} or arms["control"][2] != arms["trial"][2]:
        raise ValueError("expected both settings in the same browser")
    if delivery.keys() != {"bytes", "requests"}:
        raise ValueError("missing pack delivery")
    if arms["trial"][1] == arms["control"][1]:
        raise ValueError("the eager pack needs a distinct trial release")
    if arms["control"][1] != stock_release:
        raise ValueError("unexpected stock release")
    if [r[2] for r in records] != list(PHASES):
        raise ValueError("missing or repeated toolbar result")
    number = int(records[0][0])
    first = "control" if number % 2 else "trial"
    if any(int(n) != number or arm != first for n, arm, *_ in records):
        raise ValueError("incorrect pair number or order")
    # Each order measured one pair. Its medians must equal its numbered observations.
    summary = "| Firefox toolbar | Pairs | Base median ms | Extra median ms | Paired difference median ms |"
    if lines.count(summary) != 1:
        raise ValueError("expected one toolbar summary")
    start = lines.index(summary)
    expected = [f"| {phase} | 1 | {a} | {b} | {int(b) - int(a)} |" for _, _, phase, a, b in records]
    if (not begin < start or start + 4 >= end or lines[start + 2:start + 5] != expected
            or re.match(r"\| (first|second|return) \|", lines[start + 5])):
        raise ValueError("toolbar summary differs from the numbered observations")
    return (int(share), number), (header[1], arms), ([(int(a), int(b)) for *_, a, b in records], delivery)


COST_FIELDS = (
    "Candidate pack bytes", "Candidate pack requests", "Site bytes before first click",
    "Site bytes through final close", "Setup start to first click readiness (ms)",
    "Initial desktop open (ms)", "Return tab to desktop (ms)",
    "Tab before first click (MiB above empty)", "Tab after first paint (MiB above empty)",
    "Tab after second paint (MiB above empty)", "Tab after return paint (MiB above empty)",
)


def visit_costs(log):
    lines = log.splitlines()
    cost_header = "| Cost | Control median | Trial median | Median paired change | Maximum paired change |"
    pair_header = "| Pair | First setting | Launch | Control toolbar ms | Trial toolbar ms |"
    if lines.count(cost_header) != 1 or lines.count(pair_header) != 1:
        raise ValueError("expected one cost table and one numbered table")
    start, stop = lines.index(cost_header), lines.index(pair_header)
    costs = {}
    for line in lines[start + 2:stop]:
        fields = [field.strip() for field in line.split("|")]
        if len(fields) != 7 or fields[1] not in COST_FIELDS:
            continue
        name, control, trial = fields[1:4]
        if name in costs or not all(re.fullmatch(r"[0-9]+\.[0-9]{2}", v) for v in (control, trial)):
            raise ValueError(f"invalid or repeated visit cost: {name}")
        costs[name] = Decimal(control), Decimal(trial)
    if set(COST_FIELDS) != costs.keys():
        raise ValueError("incomplete visit costs")
    return costs


def cost_rows(costs):
    for share in (50, 100):
        for field in COST_FIELDS:
            observations = [costs[share, n][field] for n in (1, 2, 3)]
            stock, trial = zip(*observations)
            yield share, field, median(stock), median(trial), median(b - a for a, b in observations)


def score(logs, candidate, stock_release, *, costs=None):
    pairs = {}
    identities = []
    for log in logs:
        key, identity, times = pair(log, candidate, stock_release)
        if key in pairs:
            raise ValueError("duplicate quota and pair number")
        if costs is not None:
            costs[key] = visit_costs(log)
        pairs[key] = times
        identities.append(identity)
    if pairs.keys() != {(s, n) for s in (50, 100) for n in (1, 2, 3)}:
        raise ValueError("expected three pairs per CPU share")
    if any(item != identities[0] for item in identities):
        raise ValueError("commit, site or browser differs between orders")
    for share in (50, 100):
        for i, phase in enumerate(PHASES):
            base, trial = zip(*(pairs[share, n][0][i] for n in (1, 2, 3)))
            a, b = median(base), median(trial)
            passed = 3 * b <= 2 * a if phase == "first" else b <= a
            yield share, phase, a, b, max(pairs[share, n][1]["bytes"] for n in (1, 2, 3)), passed


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("candidate", help="expected SHA-256 of the candidate pack")
    parser.add_argument("stock_release", help="expected SHA-256 of the control release manifest")
    parser.add_argument("logs", nargs=6, type=Path)
    parser.add_argument("--costs", action="store_true", help="also require and report matched visit costs")
    args = parser.parse_args()
    costs = {} if args.costs else None
    if not all(re.fullmatch(r"[a-f0-9]{64}", value) for value in (args.candidate, args.stock_release)):
        parser.error("invalid candidate or release digest")
    try:
        rows = list(score((p.read_text() for p in args.logs), args.candidate, args.stock_release, costs=costs))
    except (OSError, ValueError, KeyError, TypeError) as error:
        parser.exit(2, f"Invalid measurement. {error}\n")
    print("| CPU | Launch | Stock median ms | Trial median ms | Change | Max trial bytes per visit | Time gate |")
    print("| ---: | --- | ---: | ---: | ---: | ---: | --- |")
    for share, phase, a, b, delivered, passed in rows:
        print(f"| {share}% | {phase} | {a} | {b} | {100*(b-a)/a:+.2f}% | {delivered} | {'pass' if passed else 'fail'} |")
    if costs is not None:
        print("\n| CPU | Visit cost | Stock median | Trial median | Median paired difference |")
        print("| ---: | --- | ---: | ---: | ---: |")
        for share, field, stock, trial, delta in cost_rows(costs):
            print(f"| {share}% | {field} | {stock:.2f} | {trial:.2f} | {delta:+.2f} |")
    raise SystemExit(0 if all(r[-1] for r in rows) else 1)
