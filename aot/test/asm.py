# SPDX-License-Identifier: 0BSD
"""A small A64 assembler with labels, and a writer of static ELF files."""

import struct


class Asm:
    def __init__(self, base):
        self.base, self.words, self.labels, self.fix, self.tables, self.n = base, [], {}, [], [], 0

    @property
    def pc(self):
        return self.base + 4 * len(self.words)

    def w(self, v):
        self.words.append(v)

    def new(self):
        self.n += 1
        return f".{self.n}"

    def at(self, l):
        self.labels[l] = self.pc

    def label(self):
        l = self.new()
        self.at(l)
        return l

    def align(self, n):
        while self.pc % n:
            self.w(0xd4200000)

    def ref(self, w, to, shift, bits, scale=2):
        self.fix.append((len(self.words), to, shift, bits, scale))
        self.w(w)

    # ---- words ---------------------------------------------------------------------

    def b(self, to):
        self.ref(0x14000000, to, 0, 26)

    def bl(self, to):
        self.ref(0x94000000, to, 0, 26)

    def bc(self, c, to):
        self.ref(0x54000000 | c, to, 5, 19)

    def cbz(self, r, to, nz, sf):
        self.ref(0x34000000 | sf << 31 | nz << 24 | r, to, 5, 19)

    def cbnz(self, r, to):
        self.cbz(r, to, True, True)

    def tbz(self, r, bit, to, nz):
        self.ref(0x36000000 | (bit >> 5) << 31 | nz << 24 | (bit & 31) << 19 | r, to, 5, 14)

    def adr(self, r, to):
        self.fix.append((len(self.words), to, None, 21, 0))
        self.w(0x10000000 | r)

    def movz(self, r, v, hw=0):
        self.w(0xd2800000 | hw << 21 | v << 5 | r)

    def const(self, r, v):
        self.movz(r, v & 0xffff)
        if v >> 16:
            self.w(0xf2a00000 | (v >> 16) << 5 | r)

    def addi(self, d, n, v):
        self.w(0x91000000 | v << 10 | n << 5 | d)

    def subi(self, d, n, v):
        self.w(0xd1000000 | v << 10 | n << 5 | d)

    def add(self, d, n, m):
        self.w(0x8b000000 | m << 16 | n << 5 | d)

    def mov(self, d, m):
        self.w(0xaa0003e0 | m << 16 | d)

    def andi(self, d, n, bits):
        """d = the low bits of n"""
        self.w(0x92400000 | (bits - 1) << 10 | n << 5 | d)

    def lsr(self, d, n, s):
        self.w(0xd340fc00 | s << 16 | n << 5 | d)

    def lsl(self, d, n, s):
        self.w(0xd3400000 | (64 - s) << 16 | (63 - s) << 10 | n << 5 | d)

    def ldr(self, t, n, o):
        self.w(0xf9400000 | (o >> 3) << 10 | n << 5 | t)

    def str(self, t, n, o):
        self.w(0xf9000000 | (o >> 3) << 10 | n << 5 | t)

    def ldp(self, a, b, n, o):
        self.w(0xa9400000 | (o >> 3 & 127) << 15 | b << 10 | n << 5 | a)

    def stp(self, a, b, n, o):
        self.w(0xa9000000 | (o >> 3 & 127) << 15 | b << 10 | n << 5 | a)

    # ---- output --------------------------------------------------------------------

    def pool(self):
        """The jump tables that wait: offsets from the table."""
        for tab, labs in self.tables:
            self.at(tab)
            for l in labs:
                self.w(self.labels[l] - self.labels[tab] & 0xffffffff)
        self.tables = []

    def bytes(self):
        ws = list(self.words)
        for k, to, shift, bits, scale in self.fix:
            d = self.labels[to] - (self.base + 4 * k)
            if shift is None:
                ws[k] |= (d & 3) << 29 | (d >> 2 & 0x7ffff) << 5
                lim = 1 << 20
            else:
                ws[k] |= (d >> scale & (1 << bits) - 1) << shift
                lim = 1 << bits - 1 + scale
            assert -lim <= d < lim, (to, hex(d))
        return struct.pack(f"<{len(ws)}I", *ws)


def elf(entry, segs):
    """segs: [(address, bytes, flags, size in memory or 0)]"""
    out = bytearray(struct.pack("<16sHHIQQQIHHHHHH", b"\x7fELF\2\1\1", 2, 183, 1, entry, 64, 0, 0, 64, 56, len(segs), 64, 0, 0))
    at = 64 + 56 * len(segs)
    body = b""
    for va, d, fl, mem in segs:
        pad = -(at + len(body)) % 4096
        body += b"\0" * pad
        out += struct.pack("<IIQQQQQQ", 1, fl, at + len(body), va, va, len(d), max(mem, len(d)), 4096)
        body += d
    return bytes(out + body)
