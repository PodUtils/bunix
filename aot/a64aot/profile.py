# SPDX-License-Identifier: 0BSD
"""What ran: files that pack-host.mjs recorded.

blocks   page hash -> offsets of basic blocks that ran
entries  page hash -> offsets where kwemu went into a pack. Without them, a
         region gets an entry after each call.
"""

import json

from .hashes import page_contents, page_hash


class Profile:
    def __init__(self, files):
        self.blocks, self.entries = {}, {}
        for f in files:
            with open(f) as fh:
                d = json.load(fh)
            for k in ("blocks", "entries"):
                for h, v in d.get(k, {}).items():
                    getattr(self, k).setdefault(h, set()).update(v)

    def pcs(self, elf, what):
        """Addresses in one ELF file."""
        table, out = getattr(self, what), set()
        if not table:
            return None
        for lo, hi in elf.exec_:
            for page in range(lo >> 12, (hi + 4095 >> 12)):
                for c in set(page_contents(elf, page << 12)):
                    h = "%x-%x" % page_hash(c)
                    out |= {(page << 12) + o for o in table.get(h, ())}
        return out
