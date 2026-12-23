#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""List the ELF files below a directory that have code of a profile, with
their share of its instructions in percent. A file whose code is all in the
files before it is left out.

usage: covered.py [--min PERCENT] DIR PROFILE..."""
import argparse
import os
import sys

from a64aot.elf import Elf
from a64aot.profile import Profile


def main():
    p = argparse.ArgumentParser(usage=__doc__)
    p.add_argument("dir")
    p.add_argument("profile", nargs="+")
    p.add_argument("--min", type=float, default=0)
    a = p.parse_args()
    prof = Profile(a.profile)
    total, seen, rows, done = sum(sum(v.values()) for v in prof.counts.values()), set(), [], set()
    for d, dirs, files in os.walk(a.dir):
        dirs.sort()
        for f in sorted(files):
            path = os.path.join(d, f)
            if os.path.islink(path) or not os.path.isfile(path):
                continue
            with open(path, "rb") as h:
                if h.read(20)[18:] != b"\xb7\0":
                    continue
            st = os.stat(path)
            if (st.st_dev, st.st_ino) in done:
                continue
            done.add((st.st_dev, st.st_ino))
            elf = Elf(path)
            seen |= {h for _, keys in prof.pages(elf) for h in keys}
            n = sum(prof.ran(elf).values())
            if n:
                rows.append((100 * n / total, path, {h for _, keys in prof.pages(elf) for h in keys if h in prof.counts}))
    have = set()
    for n, path, pages in sorted(rows, key=lambda r: (-r[0], r[1])):
        # ls, dir and vdir are three files with one code.
        if n >= a.min and pages - have:
            if any(c in path for c in "\t\r\n"):
                sys.exit(f"a name that a table cannot have: {path!r}")
            print(f"{n:.3f}\t{path}")
            have |= pages
    left = sum(sum(v.values()) for h, v in prof.counts.items() if h not in seen)
    print(f"{total / 1e6:.0f} million instructions, {100 * left / total:.2f}% in no file", file=sys.stderr)


main()
