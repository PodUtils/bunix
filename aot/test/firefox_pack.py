#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Select code for a Firefox pack from one click-to-paint profile."""

import argparse
from collections import Counter, defaultdict
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import sys
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from a64aot.cfg import Image
from a64aot.elf import Elf
from a64aot.module import Module, Options


def weight(report):
    weights = defaultdict(Counter)
    total = 0
    for s in report["sites"]:
        n = s["count"]
        if type(n) is not int or n <= 0:
            raise ValueError("invalid instruction sample count")
        total += n
        if s.get("pid") is None and s["path"].startswith("/"):
            off = int(s["off"], 16)
            if off < 0 or off % 4:
                raise ValueError("invalid A64 file offset")
            weights[s["path"]][off] += n
    if not total or total != report["samples"] or report["dropped"] != 0:
        raise ValueError("empty, inconsistent or dropped samples")
    return weights


def match_first(first, other):
    if type(first.get("period")) is not int or first["period"] <= 0:
        raise ValueError("expected a positive instruction sample period")
    for key in ("trial", "phase", "endpoint", "build", "release", "period"):
        if first[key] != other[key]:
            raise ValueError(f"independent first profile differs in {key}")

    # The SDK can return the same samples in another order.
    def observations(report):
        return Counter((s["path"], s.get("off"), s.get("pid"), s["count"]) for s in report["sites"])

    if observations(first) == observations(other):
        raise ValueError("independent profile repeats the training observations")


def training_weights(first, other):
    counts = weight(first)
    if other is not None:
        match_first(first, other)
        for name, offsets in weight(other).items():
            counts[name].update(offsets)
    return counts


def executable_pc(elf, off):
    for va, start, length, _, flags in elf.load:
        if flags & 1 and start <= off and off + 4 <= start + length:
            return va + off - start
    return None


def functions(root, paths, weights):
    images, digests, ranked = {}, {}, []
    for name in sorted(paths):
        guest = PurePosixPath(name)
        if guest.root != "/" or ".." in guest.parts or name not in weights:
            raise ValueError(f"expected an absolute sampled guest file: {name}")
        path = (root / guest.relative_to("/")).resolve(strict=True)
        path.relative_to(root)
        elf = Elf(path)
        image = images[name] = Image(elf)
        digests[name] = hashlib.sha256(elf.d).hexdigest()
        counts = Counter()
        # The pack uses sampled instruction addresses to select its load marks.
        image.runs = Counter()
        for off, count in weights[name].items():
            pc = executable_pc(elf, off)
            if pc is not None and elf.is_exec(pc):
                fn = image.owner(pc)
                if fn:
                    counts[fn.start] += count
                    image.runs[pc] += count
        for pc, count in counts.items():
            fn = image.funcs[pc]
            words = (fn.end - fn.start) // 4
            ranked.append((name, pc, words, count))
    return images, digests, ranked


def select(ranked, budget):
    chosen = []
    # Give scarce space to functions with more observed samples per source word.
    for name, pc, words, count in sorted(ranked, key=lambda r: (-r[3] / r[2], r[0], r[1])):
        if words <= budget:
            chosen.append(dict(file=name, pc=pc, words=words, samples=count))
            budget -= words
    if not chosen:
        raise ValueError("no sampled function fits the word budget")
    return chosen


def choose(images, ranked, budget, radius=None):
    if radius is None:
        return select(ranked, budget)
    if radius < 0:
        raise ValueError("the sample radius must be nonnegative")
    # Include the function entry. Merge touching ranges before charging the budget.
    ranges = {}
    for name, image in images.items():
        for pc in sorted(image.runs):
            fn = image.owner(pc)
            spans = ranges.setdefault((name, fn.start), [[fn.start, fn.start + 4]])
            lo = max(fn.start, pc - 4 * radius)
            hi = min(fn.end, pc + 4 * (radius + 1))
            if lo <= spans[-1][1]:
                spans[-1][1] = max(spans[-1][1], hi)
            else:
                spans.append([lo, hi])
    cost = [(name, pc, sum((hi - lo) // 4 for lo, hi in ranges[name, pc]), count)
            for name, pc, _, count in ranked]
    chosen = select(cost, budget)
    for row in chosen:
        row["ranges"] = ranges[row["file"], row["pc"]]
    return chosen


def pack_functions(image, rows):
    if not rows or "ranges" not in rows[0]:
        return [image.funcs[row["pc"]] for row in rows]
    hot = {pc for row in rows for lo, hi in row["ranges"] for pc in range(lo, hi, 4)}
    return image.select(hot)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("profile", type=Path)
    p.add_argument("root", type=Path, help="tree of the exact guest ELFs")
    p.add_argument("out", type=Path, help="new output directory")
    p.add_argument("files", nargs="+", help="absolute guest file names")
    p.add_argument("--words", type=int, default=50000)
    p.add_argument("--radius", type=int, help="keep this many words on each side of a sampled word")
    p.add_argument("--train-with", type=Path, help="pool samples from a second fresh first launch")
    p.add_argument("--select-only", action="store_true")
    a = p.parse_args()
    if a.words < 1 or len(set(a.files)) != len(a.files) or a.out.exists():
        p.error("use a positive word budget, distinct files and a new output directory")
    if a.radius is not None and a.radius < 0:
        p.error("use a nonnegative word radius")
    raw = a.profile.read_bytes()
    report = json.loads(raw)
    if report["phase"] != "first" or report["trial"] != "stock":
        p.error("use a stock first-launch sample")
    endpoint = report.get("endpoint", "page")
    if endpoint not in ("page", "toolbar"):
        p.error("unknown Firefox sample endpoint")
    extra_raw = a.train_with.read_bytes() if a.train_with else None
    extra = json.loads(extra_raw) if extra_raw is not None else None
    if extra_raw is not None and not isinstance(extra, dict):
        p.error("expected a second first-launch profile")
    images, digests, ranked = functions(a.root.resolve(), a.files, training_weights(report, extra))
    total = report["samples"] + (extra["samples"] if extra is not None else 0)
    chosen = choose(images, ranked, a.words, a.radius)
    words = sum(r["words"] for r in chosen)
    observed = sum(r["samples"] for r in chosen)
    result = dict(release=report["release"], endpoint=endpoint, sampleSha256=hashlib.sha256(raw).hexdigest(),
                  elfs=digests, totalSamples=total, selectedSamples=observed,
                  sourceWords=words, functions=chosen)
    if extra_raw is not None:
        result["additionalSampleSha256"] = hashlib.sha256(extra_raw).hexdigest()
    if a.radius is not None:
        result["radius"] = a.radius
    print(f"{len(chosen)} functions, {words} source words, {observed} of {total} samples", flush=True)
    with TemporaryDirectory(dir=a.out.parent) as d:
        out = Path(d) / "result"
        out.mkdir()
        if not a.select_only:
            opts = Options()
            opts.jobs, opts.workload = 1, "firefox-start"
            units = [(im, pack_functions(im, [r for r in chosen if r["file"] == name]))
                     for name, im in images.items()]
            mod = Module([(im, fs) for im, fs in units if fs], opts)
            mod.build(d, os.environ["LLVM"])
            pack = Path(d) / "pack.wasm"
            size = pack.stat().st_size
            if not mod.words() or not 0 < size <= 40000000:
                raise ValueError(f"empty translation or pack exceeds the size limit: {size} bytes")
            pack.rename(out / "pack.wasm")
            result["packBytes"] = size
            result["marks"] = mod.marks()
            print(f"{mod.words()} translated words, {size} pack bytes, {len(result['marks'])} load marks")
        (out / "selection.json").write_text(json.dumps(result, indent=2) + "\n")
        out.rename(a.out)


if __name__ == "__main__":
    main()
