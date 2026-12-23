#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Compile aarch64 ELF files to a pack.
usage: aot.py [--profile FILE]... [-j N] [--llvm DIR] -o DIR ELF
With profiles (run.mjs --profile), only the code that ran."""

import argparse
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from a64aot.cfg import Image            # noqa: E402
from a64aot.elf import Elf              # noqa: E402
from a64aot.module import Module, Options   # noqa: E402
from a64aot.profile import Profile      # noqa: E402


def main():
    p = argparse.ArgumentParser()
    p.add_argument("elf")
    p.add_argument("-o", dest="out", required=True)
    p.add_argument("--llvm", default=os.environ.get("LLVM", ""))
    p.add_argument("--no-windows", action="store_true")
    p.add_argument("--no-walk", action="store_true")
    p.add_argument("--chase", action="store_true")
    p.add_argument("--inline", action="store_true")
    p.add_argument("--no-hints", action="store_true")
    p.add_argument("--profile", action="append", default=[])
    p.add_argument("--keep", action="store_true")
    p.add_argument("-j", dest="jobs", type=int, default=2)
    p.add_argument("--test", action="store_true", help="a runtime that polls often, for lockstep with --chaos")
    p.add_argument("-g", dest="debug", action="store_true")
    a = p.parse_args()
    o = Options()
    o.windows, o.inline = not a.no_windows, a.inline
    o.hints = not a.no_hints
    o.keep, o.jobs = a.keep, a.jobs
    o.debug, o.walk, o.chase = a.debug, not a.no_walk, a.chase
    o.test = a.test
    t = time.time()
    img = Image(Elf(a.elf))
    funcs = img.select(Profile(a.profile)) if a.profile else img.funcs.values()
    m = Module(img, funcs, o)
    n = m.build(a.out, a.llvm)
    words = sum(len(b.ins) for f in m.funcs for b in f.blocks.values())
    print(f"{len(m.funcs)} functions, {words} words, {n} bytes, {n / words:.1f} bytes/word, {time.time() - t:.1f} s")


main()
