#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Show Firefox paint times and worker counters from one launch log."""

import argparse
import json
import math
from pathlib import Path


def number(value):
    if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
        raise ValueError("invalid time or counter")
    return value


def change(first, last, key):
    return number(number(last[key]) - number(first[key]))


def intervals(row):
    page = number(row["ms"])
    window = row["windowMs"]
    before, toolbar, after = row["before"], row["atWindow"], row["after"]
    if window is not None and number(window) > page:
        raise ValueError("toolbar came after page content")
    if toolbar is None:
        if window is not None:
            yield "click to toolbar", 0, window, before, None
        yield "click to page", 0, page, before, after
    else:
        if window is None:
            raise ValueError("toolbar counter sample without a toolbar time")
        yield "click to toolbar", 0, window, before, toolbar
        yield "toolbar to page", window, page, toolbar, after


def offset(sample, endpoint):
    sent, received = number(sample["askedAt"]), number(sample["receivedAt"])
    if sent > received:
        raise ValueError("worker replied before its request")
    return f"{sent - endpoint:+.1f} to {received - endpoint:+.1f}"


def disk_change(first, last):
    fields = ("dataReadBytes", "dataWriteBytes", "dataFlushes", "dataBusyMs")
    if first is None or not any(k in first or k in last for k in fields):
        return ["unmeasured"] * len(fields)
    if any(k not in first or k not in last for k in fields):
        raise ValueError("incomplete writable disk sample")
    reads, writes, flushes, busy = (change(first, last, k) for k in fields)
    return [str(reads), str(writes), str(flushes), f"{busy:.1f}"]


def costs(row):
    click = number(row["clickAt"])
    for interval, start, end, first, last in intervals(row):
        label = [row["trial"], str(row["round"]), row["phase"], interval, str(end - start),
                 offset(first, click + start)]
        if last is None:
            yield [*label, *["unmeasured"] * 11]
            continue
        if number(first["receivedAt"]) > number(last["askedAt"]):
            raise ValueError("worker samples are out of order")
        a, b = first["diagnostic"], last["diagnostic"]
        if (a is None) != (b is None):
            raise ValueError("diagnostic counters missing at one end")
        counters = ["unmeasured"] * 3 if a is None else [
            f'{change(a, b, "jitCompileMs"):.1f}',
            str(change(a, b, "jitCompiled")),
            f'{change(a, b, "imageReadPendingMs"):.1f}',
        ]
        idle = "unmeasured"
        if a is not None and ("kernelIdleMs" in a or "kernelIdleMs" in b):
            if "kernelIdleMs" not in a or "kernelIdleMs" not in b:
                raise ValueError("missing CPU idle counter at one end")
            idle = f'{change(a, b, "kernelIdleMs"):.1f}'
        yield [*label, offset(last, click + end),
               *counters, idle, str(change(first, last, "imageDiskBytes")),
               str(change(first, last, "imageNetBytes")), *disk_change(a, b)]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("log", type=Path)
    args = parser.parse_args()
    rows = []
    with args.log.open() as lines:
        for line in lines:
            if line.startswith('{"trial":'):
                sample = json.loads(line)
                if "phase" in sample:
                    rows.extend(costs(sample))
    if not rows:
        parser.error("no completed launch in the log")
    print("| Trial | Round | Launch | Interval | Elapsed ms | Start sample offset ms | End sample offset ms | JIT compile ms | JIT modules | Pending image reads ms | CPU 0 idle ms | Image disk bytes | Image fetch bytes | Data read bytes | Data write bytes | Data flushes | Data busy ms |")
    print("| --- | ---: | --- | --- | ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |")
    for row in rows:
        print("| " + " | ".join(row) + " |")


if __name__ == "__main__":
    main()
