#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Show Firefox paint times and worker counters from one launch log."""

import argparse
import json
import math
import re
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


def count(value):
    if type(value) is not int or value < 0:
        raise ValueError("invalid byte or request count")
    return value


def image_sample(sample):
    images = {}
    for image in sample["images"]:
        digest = image["digest"]
        if not re.fullmatch(r"[a-f0-9]{64}", digest) or digest in images:
            raise ValueError("invalid or repeated image digest")
        for field in ("calls", "ramBytesRead", "diskBytes", "netBytes"):
            count(image[field])
        number(image["syncMs"])
        images[digest] = image
    for field, total in (("netBytes", "imageNetBytes"), ("diskBytes", "imageDiskBytes")):
        if sum(image[field] for image in images.values()) != count(sample[total]):
            raise ValueError("image counters differ from the VM total")
    return images


def image_costs(row):
    for interval, _, _, first, last in intervals(row):
        if last is None:
            continue
        if first.get("images") is None or last.get("images") is None:
            raise ValueError("per-image counters require the diagnostic worker")
        before, after = image_sample(first), image_sample(last)
        if not before or before.keys() != after.keys():
            raise ValueError("mounted images changed or are missing")
        for digest, a in before.items():
            b = after[digest]
            yield [row["trial"], str(row["round"]), row["phase"], interval, digest,
                   str(change(a, b, "calls")), f'{change(a, b, "syncMs"):.1f}',
                   *(str(change(a, b, k)) for k in ("ramBytesRead", "diskBytes", "netBytes"))]


def unpack_costs(row):
    for interval, _, _, first, last in intervals(row):
        if last is None:
            continue
        a, b = first["diagnostic"], last["diagnostic"]
        fields = ("diskUnpackCalls", "diskPackedBytes", "diskUnpackedBytes", "diskUnpackMs")
        if any(not s or not all(k in s for k in fields) for s in (a, b)):
            raise ValueError("the worker did not measure disk decompression")
        yield [row["trial"], str(row["round"]), row["phase"], interval,
               *(str(change(a, b, k)) for k in fields[:-1]), f'{change(a, b, fields[-1]):.3f}']


def guest_costs(row):
    first, last = row["before"], row["after"]
    for sample in (first, last):
        if sample["profileRegistry"] not in ("present", "unobserved"):
            raise ValueError("invalid profile registry observation")
        counters = sample["guestNetBytes"]
        if not isinstance(counters, list) or len(counters) != 2:
            raise ValueError("expected guest receive and transmit bytes")
        for counter in counters:
            count(counter)
    rx, tx = [count(b - a) for a, b in zip(first["guestNetBytes"], last["guestNetBytes"])]
    yield [row["trial"], str(row["round"]), row["phase"], str(rx), str(tx),
           first["profileRegistry"], last["profileRegistry"]]


def scheduler_costs(samples):
    pending = {}
    for row in samples:
        fields = [k for k in ("cpuPhase", "cpuPagePhase", "phase") if k in row]
        if not fields:
            continue
        field, = fields
        key = row["trial"], row["round"], row[field]
        if field != "phase":
            pair = pending.setdefault(key, {})
            if field in pair:
                raise ValueError("repeated scheduler endpoint")
            pair[field] = row
            continue
        pair = pending.pop(key, {})
        for field, paint, label in (("cpuPhase", "windowMs", "click to toolbar"),
                                   ("cpuPagePhase", "ms", "click to page")):
            sample = pair[field]
            elapsed = number(sample["elapsedMs"])
            if not elapsed or abs(number(row[paint]) - elapsed) > 0.501:
                raise ValueError("scheduler interval differs from paint")
            start_lo, start_hi = sample["startOffsetMs"]
            end_lo, end_hi = sample["endOffsetMs"]
            if any(type(v) not in (int, float) or not math.isfinite(v)
                   for v in (start_lo, start_hi, end_lo, end_hi)):
                raise ValueError("invalid scheduler sample offset")
            if not start_lo <= start_hi <= 0 <= end_lo <= end_hi:
                raise ValueError("scheduler samples do not bracket paint")
            worker = sample["workerSched"]
            run = number(worker["runningMs"])
            wait = number(worker["runQueueMs"])
            slices = count(worker["slices"])
            quota = "unmeasured"
            if "boxCpu" in sample:
                quota = sample["boxCpu"]["quota"]
                if not re.fullmatch(r"(?:max|[1-9][0-9]*) [1-9][0-9]*", quota):
                    raise ValueError("invalid quota")
            yield [key[0], str(key[1]), key[2], label, quota, f"{elapsed:.3f}",
                   f"{run:.3f}", f"{wait:.3f}", str(slices),
                   f"{-start_lo:.3f}", f"{end_hi:.3f}"]
    if pending:
        raise ValueError("scheduler sample without a completed launch")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("log", type=Path)
    parser.add_argument("--view", choices=("costs", "images", "guest", "unpack", "scheduler"), default="costs")
    args = parser.parse_args()
    with args.log.open() as lines:
        samples = (json.loads(line) for line in lines if line.startswith('{"trial":'))
        try:
            if args.view == "scheduler":
                rows = list(scheduler_costs(samples))
            else:
                reader = {"costs": costs, "images": image_costs, "guest": guest_costs, "unpack": unpack_costs}[args.view]
                rows = [result for sample in samples if "phase" in sample for result in reader(sample)]
        except (ValueError, KeyError, TypeError) as error:
            parser.exit(1, f"Invalid Firefox sample. {error}\n")
    if not rows:
        parser.error("no completed launch in the log")
    headings = {
        "scheduler": ["Interval", "Box quota / period", "Elapsed ms", "VM thread CPU ms", "VM run queue ms", "VM time slices",
                      "Max sampling lead ms", "Max sampling lag ms"],
        "costs": ["Interval", "Elapsed ms", "Start sample offset ms", "End sample offset ms",
                  "JIT compile ms", "JIT modules", "Pending image reads ms", "CPU 0 idle ms",
                  "Image disk bytes", "Image fetch bytes", "Data read bytes", "Data write bytes",
                  "Data flushes", "Data busy ms"],
        "images": ["Interval", "Image SHA-256", "Guest read calls", "Synchronous read ms",
                   "Read from RAM (bytes)", "Read from disk (bytes)", "Fetched (bytes)"],
        "unpack": ["Interval", "Disk unpack calls", "Compressed bytes", "Output bytes", "Disk unpack ms"],
        "guest": ["Received bytes", "Sent bytes", "Profile before click", "Profile after page"],
    }
    columns = ["Trial", "Round", "Launch", *headings[args.view]]
    print("| " + " | ".join(columns) + " |")
    labels = {"Box quota / period", "Trial", "Launch", "Interval", "Image SHA-256", "Profile before click", "Profile after page",
              "Start sample offset ms", "End sample offset ms"}
    print("| " + " | ".join("---" if c in labels else "---:" for c in columns) + " |")
    for row in rows:
        print("| " + " | ".join(row) + " |")


if __name__ == "__main__":
    main()
