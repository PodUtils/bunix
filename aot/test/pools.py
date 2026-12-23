# SPDX-License-Identifier: 0BSD
"""Random words for gen.py: those that the translator lifts, by kind."""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from a64aot.dec import decode               # noqa: E402

DATA, CTR, PTR, LR, SP = 27, 28, 29, 30, 31
KEEP = {DATA, CTR, PTR, LR, SP}
PLAIN = {"adr", "addi", "logi", "movk", "movi", "bfm", "extr", "logr", "addr", "addx", "madd", "mulh", "adc", "ccmp", "csel",
         "dp1", "dp2", "nop", "dmb", "rdtp", "wrtp", "vi", "dup", "mov", "ext", "tbl"}
SKIP = {"gen", "genv", "bad"}


class Pools:
    """Random words that the decoder knows, in one list for each kind."""

    def __init__(self, r, n):
        self.plain, self.mem = {}, {}
        for _ in range(n):
            w = r.getrandbits(32)
            k = r.randrange(5)
            w = w & ~(15 << 25) | (r.choice((8, 9)), r.choice((5, 13)), r.choice((7, 15)), r.choice((7, 15)), r.choice((4, 6, 12, 14)))[k] << 25
            if k == 4 and r.random() < .7:
                w |= 1 << 29                # more of the common loads and stores
            i = decode(0x400000, w)
            if i.op in SKIP or i.target is not None:
                continue
            if i.mem is None:
                if i.defs & KEEP or i.op in ("br", "blr", "ret", "svc"):
                    continue
                f = i.f
                key = (i.op, *(f.get(x) for x in ("form", "k", "e", "q", "sf", "opc", "s", "o", "sub", "sh", "inv", "inc", "n")))
                self.plain.setdefault(key, []).append(w)
            elif i.f.get("base") is not None:
                w = w & ~(31 << 5) | PTR << 5
                if i.f.get("idx") is not None:
                    w = w & ~(31 << 16) | 25 << 16
                i = decode(0x400000, w)
                if i.op in SKIP or (i.defs - {PTR}) & KEEP or 25 in i.defs or PTR in i.defs and not i.f.get("wb") or PTR in (i.f.get("rt"), i.f.get("rt2")):
                    continue
                f = i.f
                key = (i.op, *(f.get(x) for x in ("n", "wb", "ext", "amt", "sx", "acq")), f.get("idx") is None)
                self.mem.setdefault(key, []).append(w)
        self.keys = sorted(self.plain, key=str), sorted(self.mem, key=str)

    def word(self, r):
        # Half by kind, half of these from the integer unit.
        ks = self.keys[0]
        while True:
            k = r.choice(ks)
            if k[0] != "vi" or r.random() < .5:
                return r.choice(self.plain[k])

    def access(self, r):
        return r.choice(self.mem[r.choice(self.keys[1])])
