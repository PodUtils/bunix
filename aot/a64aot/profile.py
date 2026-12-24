# SPDX-License-Identifier: 0BSD
"""What ran: files that the host side of packs recorded (js/core/pack.ts).

counts   page hash -> offset of a basic block, instructions that ran from
         there, and so on
entries  page hash -> offsets where kwemu went into a pack. Without them, a
         region gets an entry after each call.
"""

import json

from .hashes import page_contents, page_hash


class Profile:
    """files: NAME, or NAME:WEIGHT to multiply its counts."""

    def __init__(self, files):
        self.counts, self.entries = {}, {}
        for f in files:
            f, _, weight = f.partition(":")
            weight = float(weight or 1)
            with open(f) as fh:
                d = json.load(fh)
            active = False
            for h, v in d.get("counts", {}).items():
                if not isinstance(v, list) or len(v) % 2:
                    raise ValueError(f"{f}: expected offset and count pairs for {h}")
                t = self.counts.setdefault(h, {})
                for off, n in zip(v[::2], v[1::2]):
                    if type(off) is not int or not 0 <= off < 4096 or off % 4:
                        raise ValueError(f"{f}: invalid instruction offset for {h}")
                    if type(n) is not int or n < 0:
                        raise ValueError(f"{f}: invalid instruction count for {h}")
                    active |= n > 0
                    t[off] = t.get(off, 0) + n * weight
            if not active and not any(d.get("entries", {}).values()):
                raise ValueError(f"{f}: recording has no counts or entries")
            for h, v in d.get("entries", {}).items():
                self.entries.setdefault(h, set()).update(v)

    @staticmethod
    def pages(elf):
        """(page number, hashes) of each code page of one ELF file."""
        if not hasattr(elf, "hashes"):
            elf.hashes = {}
            for lo, hi in elf.exec_:
                for page in range(lo >> 12, hi + 4095 >> 12):
                    if page not in elf.hashes:
                        elf.hashes[page] = {"%x-%x" % page_hash(c) for c in set(page_contents(elf, page << 12))}
        return elf.hashes.items()

    def ran(self, elf):
        """Address of a basic block -> instructions that ran from there."""
        out = {}
        for page, keys in self.pages(elf):
            for h in sorted(keys):
                for off, n in self.counts.get(h, {}).items():
                    pc = (page << 12) + off
                    out[pc] = out.get(pc, 0) + n
        return out

    def used(self, elf):
        """Addresses of entries, or None."""
        if not self.entries:
            return None
        return {(page << 12) + off for page, keys in self.pages(elf) for h in keys for off in self.entries.get(h, ())}
