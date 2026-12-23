#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Write a random static aarch64 program for lockstep tests of packs.
usage: gen.py [--words] SEED OUT.elf

The program calls random functions with random registers. They have all words
that the translator lifts, loads and stores all over a data area, loops,
calls, tail calls, jump tables, system calls, a longjmp, deep recursion, code
that changes itself, and two pages that the harness exchanges (run.mjs
--chaos). There is no expected output: the reference interpreter runs the
same program in lockstep.
--words: only words of all kinds, each with a system call after it, so that
the first difference names the word."""

import os
import random
import struct
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from asm import Asm, elf                    # noqa: E402
from a64aot.dec import decode, FLAGS        # noqa: E402

DATA, CTR, PTR, LR, SP = 27, 28, 29, 30, 31
KEEP = {DATA, CTR, PTR, LR, SP}
TEXT, SELF, RW, AREA = 0x400000, 0x480000, 0x500000, 0x600000
AREA_SIZE = 0x90000     # x27 points 0x10000 into it, random offsets are < 0x40000
PLAIN = {"adr", "addi", "logi", "movk", "movi", "bfm", "extr", "logr", "addr", "addx", "madd", "mulh", "adc", "ccmp", "csel",
         "dp1", "dp2", "nop", "dmb", "rdtp", "wrtp", "vi", "dup", "mov", "ext", "tbl"}
SKIP = {"gen", "genv", "bad"}
ODD = [0x1e604000 | 1 << 5, 0x1e622820, 0x1e220c41, 0x9b037c41, 0x1e602020, 0x9e780020, 0x4e22d420, 0x6e21dc41, 0x4e21d820,
       0xd53b4200, 0xd51b4200, 0xd53b4420, 0x9ac44c20, 0x1ac44820, 0x4e284820]    # these go to helpers: FP, NZCV, FPSR, CRC32, AES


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


class Gen:
    def __init__(self, seed):
        self.r = random.Random(seed)
        self.p = Pools(self.r, 60000)
        self.a = Asm(TEXT)
        self.nf = 20
        self.depth = 0

    # ---- pieces of functions --------------------------------------------------------

    def reg(self):
        return self.r.randrange(0, 26)

    def point(self):
        """x29 = a random address in the data area."""
        a, r = self.a, self.r
        a.andi(PTR, self.reg(), 18)
        if r.random() < .3:
            a.lsr(PTR, PTR, 3)
            a.lsl(PTR, PTR, 3)
        a.add(PTR, PTR, DATA)

    def accesses(self):
        a, r = self.a, self.r
        self.point()
        a.andi(25, self.reg(), 12)
        for _ in range(r.randrange(1, 7)):
            a.w(self.p.access(r))
            other = r.random() < .3
            if other:
                a.w(self.p.word(r))
            if other or r.random() < .5:
                a.andi(25, self.reg(), r.choice((3, 12)))

    def atomics(self):
        a, r = self.a, self.r
        self.point()
        a.lsr(PTR, PTR, 4)
        a.lsl(PTR, PTR, 4)
        t, u = r.sample(range(0, 25), 2)
        a.w(0xc85f7c00 | PTR << 5 | t)          # LDXR
        a.w(0xc8007c00 | u << 16 | PTR << 5 | t)    # STXR
        a.w(0xf8200000 | u << 16 | PTR << 5 | t)    # LDADD
        a.w(0x4c407c00 | PTR << 5 | r.randrange(32))    # LD1

    def frame(self, size):
        """Accesses to the frame. 0..47 of it are in use."""
        a, r = self.a, self.r
        for _ in range(r.randrange(1, 5)):
            o = r.randrange(48, size - 16, 8)
            k = r.randrange(5)
            if k == 0:
                a.str(self.reg(), SP, o)
            elif k == 1:
                a.ldr(self.reg(), SP, o)
            elif k == 2:
                x, y = r.sample(range(26), 2)
                (a.stp if r.random() < .5 else a.ldp)(x, y, SP, min(o, 496))
            elif k == 3:
                a.addi(PTR, SP, o)
                a.str(self.reg(), PTR, 0)
                a.ldr(self.reg(), PTR, 8)
            else:
                a.w(0x3d800000 | (o >> 4) << 10 | SP << 5 | r.randrange(32))    # STR Q

    def walk(self, body):
        """A loop with a pointer that goes through memory."""
        a, r = self.a, self.r
        p = r.randrange(19, 25)
        self.point()
        a.mov(p, PTR)
        called = body and r.random() < .4
        a.movz(CTR, r.choice((2, 5)) if called else r.choice((3, 20, 90)))
        top = a.label()
        for _ in range(r.randrange(1, 4)):
            t = r.choice([x for x in range(19)])
            w = r.choice((0x38400400, 0x38000400, 0xf8408400, 0xf8008400, 0xb85fc400, 0x3cc10400, 0x3c810400, 0xa8c10400, 0xa8810400))
            if w >> 24 == 0xa8:
                w |= (t + 1) << 10
            a.w(w | p << 5 | t)
        for _ in range(r.randrange(0, 4)):
            w = self.p.word(r)
            if p not in decode(0, w).defs:
                a.w(w)
        if called:
            a.str(p, SP, 32)
            self.call(self.k, True)
            a.ldr(p, SP, 32)
        a.subi(CTR, CTR, 1)
        a.cbnz(CTR, top)

    def branch(self):
        """A jump over some words."""
        a, r = self.a, self.r
        to = a.new()
        k = r.randrange(4)
        if k == 0:
            a.cbz(self.reg(), to, r.random() < .5, r.random() < .5)
        elif k == 1:
            a.tbz(self.reg(), r.randrange(64), to, r.random() < .5)
        elif k == 2:
            a.bc(r.randrange(14), to)
        else:
            a.w(0xeb00001f | self.reg() << 16 | self.reg() << 5)    # CMP
            a.bc(r.randrange(14), to)
        for _ in range(r.randrange(1, 6)):
            self.unit(False)
        a.at(to)

    def table(self):
        """A jump table; half of them where the translator cannot read it."""
        a, r = self.a, self.r
        n = r.choice((3, 5, 8))
        labs, tab, end = [a.new() for _ in range(n)], a.new(), a.new()
        a.andi(16, self.reg(), 3)
        a.w(0xf1000000 | n << 10 | 16 << 5 | 31)    # CMP x16, #n
        a.bc(2, end)                                # B.HS
        a.adr(17, tab)
        if r.random() < .5:
            a.str(17, SP, 40)
            a.ldr(17, SP, 40)
        a.w(0xb8b07a30)                             # LDRSW x16, [x17, x16, LSL #2]
        a.w(0x8b110210)                             # ADD x16, x16, x17
        a.w(0xd61f0200)                             # BR x16
        a.tables.append((tab, labs))
        for l in labs:
            a.at(l)
            a.w(0xd503249f)                         # BTI J
            a.w(self.p.word(r))
            if r.random() < .5:
                self.frame(self.size)
            a.b(end)
        a.at(end)

    def interp(self):
        """An interpreter: a table jump at the end of each handler."""
        a, r = self.a, self.r
        labs, tab, end = [a.new() for _ in range(8)], a.new(), a.new()
        calls = 2 if r.random() < .5 else 0
        a.movz(CTR, 6 if calls else r.choice((20, 70)))

        def dispatch():
            a.subi(CTR, CTR, 1)
            a.cbz(CTR, end, False, True)
            a.andi(16, self.reg(), 3)
            a.adr(17, tab)
            a.w(0xb8b07a30)                         # LDRSW x16, [x17, x16, LSL #2]
            a.w(0x8b110210)                         # ADD x16, x16, x17
            a.w(0xd61f0200)                         # BR x16
        dispatch()
        a.tables.append((tab, labs))
        for l in labs:
            a.at(l)
            a.w(0xd503249f)                         # BTI J
            for _ in range(r.randrange(1, 6)):
                a.w(self.p.word(r))
            if r.random() < .3:
                self.accesses()
            if calls and r.random() < .4:
                calls -= 1
                self.call(self.k, True)
            dispatch()
        a.at(end)

    def call(self, k, loop=False):
        """Call a function with a larger number. The distance halves, so that
        a program does not run for ever."""
        a, r = self.a, self.r
        if k + 1 >= self.nf:
            return
        g = r.randrange(max((k + self.nf) // 2, k + 1, self.nf - 3 if loop else 0), self.nf)
        back = a.new() if r.random() < .3 else None
        if back:
            # A way around the call: the flags at the return address come
            # from here or from the callee.
            a.w(r.choice((0xeb00001f, 0x6b00001f, 0xab00001f, 0xea00001f)) | self.reg() << 16 | self.reg() << 5)
            a.tbz(self.reg(), r.randrange(4), back, r.random() < .5)
        if r.random() < .06:
            # The last word of a page: the return address is on the next one.
            last = a.new()
            a.b(last)
            while a.pc % 4096 != 4088:
                a.w(0xd4200000)
            a.at(last)
        if r.random() < .3:
            a.adr(16, f"f{g}")
            a.w(0xd63f0200)                         # BLR x16
        else:
            a.w(0xd503201f)
            a.bl(f"f{g}")
        if back:
            a.at(back)
            over = a.new()
            a.bc(r.randrange(14), over)
            a.w(self.p.word(r))
            a.at(over)
            a.w(0xd53b4200 | self.reg())            # MRS NZCV

    def syscall(self):
        self.a.movz(8, self.r.choice((172, 178, 174)))
        self.a.w(0xd4000001)

    def unit(self, deep=True):
        r = self.r
        k = r.random()
        if k < .5:
            for _ in range(r.randrange(1, 5)):
                self.a.w(self.p.word(r))
        elif k < .68:
            self.accesses()
        elif k < .76:
            self.frame(self.size)
        elif k < .8:
            self.a.w(r.choice(ODD))
        elif k < .82:
            self.atomics()
        elif k < .83:
            self.syscall()
        elif not deep:
            return
        elif k < .90:
            self.branch()
        elif k < .94:
            self.table()
        elif k < .97 and self.budget > 0:
            self.budget -= 1
            self.call(self.k)
        elif self.budget > 0:
            self.budget -= 1
            self.a.str(CTR, SP, 24)
            self.interp() if r.random() < .3 else self.walk(True)
            self.a.ldr(CTR, SP, 24)

    def func(self, k):
        a, r = self.a, self.r
        self.k, self.budget = k, 3
        self.size = r.choice((96, 112, 512, 4096 + 64))
        a.at(f"f{k}")
        a.subi(SP, SP, self.size & 4095)
        if self.size > 4095:
            a.w(0xd1400400 | SP << 5 | SP)          # SUB sp, sp, #1, LSL #12
        a.stp(LR, CTR, SP, 0)
        size, self.size = self.size, min(self.size, 512)
        for _ in range(r.randrange(4, 12)):
            self.unit()
        a.ldp(LR, CTR, SP, 0)
        a.addi(SP, SP, size & 4095)
        if size > 4095:
            a.w(0x91400400 | SP << 5 | SP)
        if k + 1 < self.nf and r.random() < .15:
            a.b(f"f{r.randrange((k + self.nf + 1) // 2, self.nf)}")
        else:
            a.w(0xd65f03c0)
        a.pool()

    # ---- special functions ----------------------------------------------------------

    def special(self):
        a = self.a
        # Recursion that is deeper than the depth limit of nested calls.
        a.at("deep")
        a.w(0xa9be7bfd)                             # STP x29, x30, [sp, #-32]!
        a.str(0, SP, 16)
        out = a.new()
        a.cbz(0, out, False, True)
        a.subi(0, 0, 1)
        a.bl("deep")
        a.at(out)
        a.ldr(1, SP, 16)
        a.add(2, 2, 1)
        a.w(0xa8c27bfd)
        a.w(0xd65f03c0)
        # A longjmp over three frames.
        for n in (1, 2, 3):
            a.at(f"jump{n}")
            a.w(0xa9be7bfd)
            if n < 3:
                a.bl(f"jump{n + 1}")
                a.addi(3, 3, 1)                     # not reached
                a.w(0xa8c27bfd)
            else:
                a.ldp(LR, 10, DATA, 0)
                a.addi(SP, 10, 0)
            a.w(0xd65f03c0)
        # Two pages with the same layout and other constants.
        for n in (1, 2):
            a.align(4096)
            a.at(f"page{n}")
            a.movz(26, 200)
            top = a.label()
            for m in range(12):
                a.addi(m % 4, m % 4, n * 7 + m)
                a.w(0xca020021 if m & 1 else 0x8b010400)
            a.str(0, DATA, 8 * n)
            a.subi(26, 26, 1)
            a.cbnz(26, top)
            a.w(0xd65f03c0)
        a.align(4096)

    def patch(self, s, n):
        """In the writable code: a function, and words that change it."""
        s.at(f"self{n}")
        s.movz(0, 5)
        for m in range(6):
            s.addi(0, 0, m + n)
        s.adr(1, f"own{n}")
        s.str(0, 1, 0)                              # a store to its own page
        s.ldr(2, 1, 0)
        s.w(0xd65f03c0)
        s.align(8)
        s.at(f"own{n}")
        s.w(0)
        s.w(0)

    def main(self):
        a, r = self.a, self.r
        a.at("_start")
        a.const(DATA, AREA + 0x10000)
        a.adr(0, "page1")
        a.adr(1, "page2")
        a.movz(8, 1001)
        a.w(0xd4000001)
        a.movz(CTR, 8)
        top = a.label()
        order = [f"f{r.randrange(self.nf)}" for _ in range(14)] + ["self0", "self1", "page1", "page2", "deep", "jump"]
        r.shuffle(order)
        for n, f in enumerate(order):
            # New registers from the random data, another part in each turn.
            a.const(PTR, RW + 64 * r.randrange(64))
            a.w(0x8b1c1000 | CTR << 16 | PTR << 5 | PTR)    # ADD x29, x29, x28, LSL #4
            for x in range(0, 26, 2):
                a.ldp(x, x + 1, PTR, x * 8)
            for v in range(0, 32, 2):
                a.w(0xad400000 | (v // 2) << 15 | (v + 1) << 10 | PTR << 5 | v)     # LDP q
            if f == "deep":
                a.movz(0, r.choice((3, 47, 48, 49, 50, 130)))
            if f.startswith("self"):
                self.change(f)
            if f == "jump":
                here = a.new()
                a.adr(9, here)
                a.addi(10, SP, 0)
                a.stp(9, 10, DATA, 0)
                a.bl("jump1")
                a.w(0xd4200000)                     # BRK: not reached
                a.at(here)
            else:
                a.bl(f)
            if n == 5:
                a.adr(0, "page1")
                a.adr(1, "page2")
                a.movz(8, 1000)
                a.w(0xd4000001)
        a.subi(CTR, CTR, 1)
        a.cbnz(CTR, top)
        a.movz(0, 0)
        a.movz(8, 93)
        a.w(0xd4000001)

    def change(self, f):
        """Write one word of a function: one of two forms, by the turn."""
        a = self.a
        a.const(16, self.s.labels[f] + 4 * 3)
        a.andi(17, CTR, 1)
        a.const(18, 0x91000000 | 9 << 10)           # ADD x0, x0, #9 or #10
        a.w(0x8b112a52)                             # ADD x18, x18, x17, LSL #10
        a.w(0xb9000212)                             # STR w18, [x16]
        if self.r.random() < .7:
            a.w(0xd50b7b30)                         # DC CVAU, x16
            a.w(0xd5033b9f)                         # DSB ISH
            a.w(0xd50b7530)                         # IC IVAU, x16
            a.w(0xd5033b9f)
        a.w(0xd5033fdf)                             # ISB

    def build(self):
        self.s = Asm(SELF)
        for n in (0, 1):
            self.patch(self.s, n)
        self.a.labels.update(self.s.labels)
        for k in range(self.nf):
            self.func(k)
        self.special()
        self.main()
        return elf(self.a.labels["_start"], [(TEXT, self.a.bytes(), 5, 0), (SELF, self.s.bytes(), 7, 0), (RW, self.data(), 6, 0), (AREA, b"\1" * 8, 6, AREA_SIZE)])

    def data(self):
        rnd = self.r
        special = [0, 1, (1 << 64) - 1, 1 << 63, (1 << 63) - 1, 0x7fffffff, 0x80000000, 0xffffffff, 0xfff, 0x1000, 0x7ff0000000000000]
        return b"".join(struct.pack("<Q", rnd.choice(special) if rnd.random() < .2 else rnd.getrandbits(rnd.choice((8, 16, 32, 64)))) for _ in range(1024))


class Words(Gen):
    """Each kind of word alone. The harness compares after each one."""

    def build(self):
        a, r, p = self.a, self.r, self.p
        words = [w for k in p.keys[0] for w in r.sample(p.plain[k], min(len(p.plain[k]), 3))]
        words += [w for k in p.keys[1] for w in r.sample(p.mem[k], min(len(p.mem[k]), 3))]
        r.shuffle(words)
        a.at("_start")
        a.const(DATA, AREA + 0x10000)
        for n in range(0, len(words), 200):
            a.bl(f"g{n}")
        a.movz(8, 93)
        a.w(0xd4000001)
        for n, w in enumerate(words):
            if n % 200 == 0:
                if n:
                    self.leave()
                a.at(f"g{n}")
                a.subi(SP, SP, 16)
                a.str(LR, SP, 0)
            if n % 10 == 0:
                a.const(PTR, RW + 64 * r.randrange(64))
                for x in range(0, 26, 2):
                    a.ldp(x, x + 1, PTR, x * 8)
                for v in range(0, 32, 2):
                    a.w(0xad400000 | (v // 2) << 15 | (v + 1) << 10 | PTR << 5 | v)
            if decode(0x400000, w).mem:
                self.point()
                a.andi(25, self.reg(), r.choice((3, 12)))
            a.w(w)
            a.movz(8, 172)
            a.w(0xd4000001)
        self.leave()
        return elf(a.labels["_start"], [(TEXT, a.bytes(), 5, 0), (RW, self.data(), 6, 0), (AREA, b"\1" * 8, 6, AREA_SIZE)])

    def leave(self):
        self.a.ldr(LR, SP, 0)
        self.a.addi(SP, SP, 16)
        self.a.w(0xd65f03c0)


def main():
    a = sys.argv[1:]
    kind = Words if a[0] == "--words" else Gen
    with open(a[-1], "wb") as fh:
        fh.write(kind(int(a[-2])).build())


main()
