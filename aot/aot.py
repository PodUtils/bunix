#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Compile aarch64 ELF files to a pack.
usage: aot.py [--profile FILE[:WEIGHT]]... [--words N] [-j N] [--llvm DIR] -o DIR ELF...
With profiles (run.mjs --profile), only the code that ran. The pack is
DIR/pack.wasm, with its index in a custom section."""

import argparse
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from a64aot import abi
from a64aot.cfg import Image            # noqa: E402
from a64aot.elf import Elf              # noqa: E402
from a64aot.hint import NeedsStack      # noqa: E402
from a64aot.module import Module, Options   # noqa: E402
from a64aot.profile import Profile      # noqa: E402


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--abi", type=int, choices=sorted(abi.LAYOUTS), default=1, help="kernel pack interface (default: 1)")
    p.add_argument("--smp", action="store_true", help="experimental pack for the 32-bit shared-memory interface 1 kernel")
    p.add_argument("--words", type=int, metavar="N", help="with a profile: only the N words that ran most often")
    p.add_argument("elf", nargs="*")
    p.add_argument("--root", help="find ELF files in this extracted image and explain omissions as JSON lines")
    p.add_argument("--report-dir", type=Path, help="with --root: write files.txt, covered.txt and omitted.jsonl in this directory")
    p.add_argument("--min", type=float, default=0, help="with --root: minimum percent of profile per file")
    p.add_argument("-o", dest="out", required=True)
    p.add_argument("--llvm", default=os.environ.get("LLVM", ""))
    p.add_argument("--no-windows", action="store_true")
    p.add_argument("--no-walk", action="store_true")
    p.add_argument("--no-chase", action="store_true")
    p.add_argument("--inline", action="store_true")
    p.add_argument("--no-hints", action="store_true")
    p.add_argument("--profile", action="append", default=[])
    p.add_argument("--keep", action="store_true")
    p.add_argument("--workload", default="", help="a name for what the pack is for, such as boot,shell")
    p.add_argument("-j", dest="jobs", type=int, default=2)
    p.add_argument("--test", action="store_true", help="a runtime that polls often, for lockstep with --chaos")
    p.add_argument("-g", dest="debug", action="store_true")
    a = p.parse_args()
    if a.words is not None and a.words < 1:
        p.error("--words must be positive")
    if a.smp and a.abi != 1:
        p.error("--smp requires --abi 1")
    if a.jobs < 1:
        p.error("-j must be positive")
    if a.root and (a.elf or not a.profile):
        p.error("--root requires profiles and supplies the ELF files")
    if a.report_dir and not a.root:
        p.error("--report-dir requires --root")
    if not a.root and not a.elf:
        p.error("supply ELF files or --root")
    if not 0 <= a.min <= 100 or (a.min and not a.root):
        p.error("--min requires --root and a percentage in 0..100")
    if a.report_dir:
        with (a.report_dir / "omitted.jsonl").open("x", encoding="utf-8") as report:
            build(a, report)
    else:
        build(a, sys.stdout)


def build(a, report):
    o = Options()
    o.layout = abi.LAYOUTS[a.abi]
    o.smp = a.smp
    o.windows, o.inline = not a.no_windows, a.inline
    o.hints = not a.no_hints
    o.keep, o.jobs = a.keep, a.jobs
    o.debug, o.walk, o.chase = a.debug, not a.no_walk, not a.no_chase
    o.test, o.workload = a.test, a.workload
    t = time.time()
    prof = Profile(a.profile) if a.profile else None
    def image_path(path):
        return os.path.relpath(path, a.root) if a.root else path

    def skipped(path, reason, **details):
        print(json.dumps(dict(file=image_path(path), reason=reason, **details)), file=report)

    if a.root:
        from covered import discover, write_table
        rows, total, left = discover(a.root, prof, a.min, skipped)
        summary = f"{total / 1e6:.0f} million instructions, {100 * left / total:.2f}% in no file"
        if a.report_dir:
            with (a.report_dir / "covered.txt").open("x", encoding="utf-8") as coverage:
                print(summary, file=coverage)
        print(summary)
        a.elf = [path for _, path in rows]
    images = [Image(Elf(e), smp=o.smp) for e in a.elf]
    if prof:
        runs = [(-n, unit, pc) for unit, img in enumerate(images)
                for pc, n in img.weigh(prof).items() if n > 0]
        if not runs:
            sys.exit("no word of the profile is in these files")
        # Ties follow the input file order, then the address in the file.
        hot = sorted(runs)[:a.words]
        selected = [set() for img in images]
        for _, unit, pc in hot:
            selected[unit].add(pc)
        share = 100 * sum(n for n, _, _ in hot) / sum(n for n, _, _ in runs)
        print(f"{len(runs)} words ran, selected {len(hot)} carrying {share:.2f}% of the matched instructions")
    units = []
    for unit, (img, e) in enumerate(zip(images, a.elf)):
        funcs = img.select(selected[unit]) if prof else list(img.funcs.values())
        if len(a.elf) > 1:
            print(f"{image_path(e)}: {len(funcs)} of {len(img.funcs)} functions", flush=True)
        if a.root:
            chosen = {f.start for f in funcs}
            ran = {f.start for pc in img.runs if (f := img.owner(pc))}
            ranked = set()
            for pc in sorted(selected[unit]):
                f = img.owner(pc)
                if f:
                    ranked.add(f.start)
                else:
                    skipped(e, "no function covers word", pc=pc)
            for pc, f in img.funcs.items():
                if pc not in chosen:
                    reason = "no reachable entry" if pc in ranked else "word budget" if pc in ran else "absent from profile"
                    skipped(e, reason, pc=pc, name=f.name)
        if funcs:
            units.append((img, funcs))
    while True:
        m = Module(units, o)
        try:
            n = m.build(a.out, a.llvm)
            break
        except NeedsStack as e:
            # The guest runs these in the other tiers. Say which, so that the
            # word behind it can be found (--keep has the LLVM code).
            rejected = {}
            for sym in sorted(e.args[0]):
                u, f = m.owner(sym)
                rejected.setdefault((u, f), []).append(sym)
            for (u, f), regions in rejected.items():
                if a.root:
                    skipped(u.img.elf.path, "needs a stack", pc=f.start, name=f.name, regions=regions)
                print(f"left out: the function at {f.start:#x} of {image_path(u.img.elf.path)} needs a stack; built again without it", flush=True)
                units = [(img, [g for g in funcs if img is not u.img or g.start != f.start]) for img, funcs in units]
            units = [(img, funcs) for img, funcs in units if funcs]
    if a.report_dir:
        emitted = {unit.img.elf.path for unit in m.units if unit.regions}
        with (a.report_dir / "files.txt").open("x", encoding="utf-8") as table:
            write_table(((share, image_path(path)) for share, path in rows if path in emitted), table)
    words, funcs = m.words(), sum(len(u.funcs) for u in m.units)
    print(f"{funcs} functions, {words} words, {n} bytes, {n / words:.1f} bytes/word, {time.time() - t:.1f} s")


main()
