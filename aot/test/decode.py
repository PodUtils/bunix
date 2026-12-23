#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Random words that the translator's decoder knows, against LLVM's
disassembler: each must be an instruction of ARMv8.4 for it too.
usage: decode.py [N] [SEED]    (LLVM as for aot.py)"""

import os
import random
import subprocess
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from a64aot.dec import decode       # noqa: E402


def main():
    n = int(sys.argv[1]) if len(sys.argv) > 1 else 300000
    if n < 1:
        sys.exit("word count must be positive")
    r = random.Random(int(sys.argv[2]) if len(sys.argv) > 2 else 1)
    words = []
    while len(words) < n:
        w = r.getrandbits(32)
        i = decode(0x10000, w)
        if i is not None and i.op not in ("bad", "gen", "genv"):
            words.append(w)
    text = "\n".join(" ".join(f"0x{b:02x}" for b in w.to_bytes(4, "little")) for w in words)
    p = subprocess.run([os.path.join(os.environ["LLVM"], "llvm-mc"), "-disassemble", "-triple=aarch64", "-mattr=+v8.4a,+fp16"],
                       input=text, capture_output=True, text=True)
    if p.returncode:
        sys.exit(f"llvm-mc exited {p.returncode}: {p.stderr[-1000:]}")
    bad = {}
    for l in p.stderr.splitlines():
        if "invalid instruction" in l:     # "potentially undefined": a field that the CPU ignores
            w = words[int(l.split(":")[1]) - 1]
            bad.setdefault((decode(0x10000, w).op, w >> 21 & 0x7f8), []).append((w, l.split("warning:")[-1].strip()))
    for k, v in sorted(bad.items(), key=str):
        print(k, len(v), [f"{w:08x} {m}" for w, m in v[:3]])
    lines = [s for s in p.stdout.splitlines() if s.strip() and s.lstrip()[0].isalpha()]
    if not bad and len(lines) != n:
        sys.exit(f"llvm-mc printed {len(lines)} instructions for {n} words")
    print(f"{n} words, {sum(map(len, bad.values()))} not known to LLVM")
    sys.exit(bool(bad))


main()
