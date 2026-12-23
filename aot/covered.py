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


def discover(root, prof, minimum, skipped):
    """Choose files by distinct profiled pages. Names break equal weights."""
    if not os.path.isdir(root):
        raise ValueError(f"not a directory: {root}")
    weights = {h: sum(v.values()) for h, v in prof.counts.items()}
    total, seen, rows, done = sum(weights.values()), set(), [], {}
    if total <= 0:
        raise ValueError("profile contains no executed instructions")

    def failed(error):
        raise error

    for d, dirs, files in os.walk(root, onerror=failed):
        dirs.sort()
        for f in sorted(files):
            path = os.path.join(d, f)
            if os.path.islink(path) or not os.path.isfile(path):
                continue
            with open(path, "rb") as h:
                head = h.read(20)
                if head[:6] != b"\x7fELF\x02\x01" or head[18:] != b"\xb7\0":
                    continue
            st = os.stat(path)
            key = st.st_dev, st.st_ino
            if key in done:
                skipped(path, "hard link")
                continue
            done[key] = path
            pages = {h for _, keys in prof.pages(Elf(path)) for h in keys if h in weights}
            if not pages:
                skipped(path, "absent from profile")
                continue
            seen.update(pages)
            n = sum(weights[h] for h in sorted(pages))
            rows.append((100 * n / total, path, pages))
    have, chosen = set(), []
    for n, path, pages in sorted(rows, key=lambda r: (-r[0], r[1])):
        if n < minimum:
            skipped(path, "below minimum share")
        elif pages <= have:
            skipped(path, "duplicate pages")
        else:
            chosen.append((n, path))
            have.update(pages)
    return chosen, total, sum(n for h, n in weights.items() if h not in seen)


def write_table(rows, stream):
    for n, path in rows:
        if any(c in path for c in "\t\r\n"):
            sys.exit(f"unsupported TSV path: {path!r}")
        print(f"{n:.3f}\t{path}", file=stream)


def main():
    p = argparse.ArgumentParser(usage=__doc__)
    p.add_argument("dir")
    p.add_argument("profile", nargs="+")
    p.add_argument("--min", type=float, default=0)
    a = p.parse_args()
    rows, total, left = discover(a.dir, Profile(a.profile), a.min, lambda *_: None)
    write_table(rows, sys.stdout)
    print(f"{total / 1e6:.0f} million instructions, {100 * left / total:.2f}% in no file", file=sys.stderr)


if __name__ == "__main__":
    main()
