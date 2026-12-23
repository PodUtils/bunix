#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Build a reproducible sample of functions that use A64 vector instructions."""

import argparse
import json
import os
from pathlib import Path
import random
import struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from a64aot.cfg import Image
from a64aot.elf import Elf
from a64aot.hint import NeedsStack
from a64aot.module import Module, Options


def candidate(elf, fn):
    words = (fn.end - fn.start) // 4
    if not 8 < words < 3000:
        return False
    for va, offset, size, _, flags in elf.load:
        if flags & 1 and va <= fn.start and fn.end <= va + size:
            insns = struct.unpack_from(f"<{words}I", elf.d, offset + fn.start - va)
            return sum((w >> 25 & 7) == 7 for w in insns) >= 3
    return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("elf")
    parser.add_argument("out")
    parser.add_argument("--words", type=int, default=300000)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("-j", type=int, default=2)
    args = parser.parse_args()
    if min(args.words, args.j) <= 0:
        parser.error("words and jobs must be positive")
    image = Image(Elf(args.elf))
    functions = list(image.funcs.values())
    random.Random(args.seed).shuffle(functions)
    chosen, words = [], 0
    for fn in functions:
        if candidate(image.elf, fn):
            words += (fn.end - fn.start) // 4
            chosen.append(fn)
            if words >= args.words:
                break
    if not chosen:
        sys.exit("No vector functions in sample")
    print(f"Selected {len(chosen)} functions with {words} source words", flush=True)
    options = Options()
    options.jobs = args.j
    mod = Module([(image, chosen)], options)
    try:
        size = mod.build(args.out, os.environ["LLVM"])
    except NeedsStack as e:
        for region in sorted(e.args[0]):
            _, fn = mod.owner(region)
            print(json.dumps(dict(pc=fn.start, name=fn.name, region=region, reason="needs a stack")))
        sys.exit("Sample requires a stack")
    print(f"{len(mod.regions)} regions, {mod.words()} translated instructions, {size} bytes")


if __name__ == "__main__":
    main()
