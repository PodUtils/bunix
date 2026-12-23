# SPDX-License-Identifier: 0BSD
"""The keys of code pages."""

import struct


def page_contents(elf, va):
    """The bytes that the page at va can have: the file's page, as Linux maps
    it, and the segment alone with zeros around it."""
    for v, off, fsz, _, fl in elf.load:
        if fl & 1 and v & ~4095 <= va < v + fsz:
            a = off - (v - va)
            yield elf.d[max(a, 0):a + 4096].ljust(4096, b"\0") if a >= 0 else b""
            lo, hi = max(va, v), min(va + 4096, v + fsz)
            yield (b"\0" * (lo - va) + elf.d[off + lo - v:off + hi - v]).ljust(4096, b"\0")


def page_hash(d):
    """pack.zig, pageHash."""
    M = (1 << 64) - 1
    P = (0x9e3779b97f4a7c15, 0xc2b2ae3d27d4eb4f, 0x165667b19e3779f9, 0xd6e8feb86659fd93)
    lanes = list(reversed(P))
    w = struct.unpack("<512Q", d)
    for k in range(0, 512, 4):
        for i in range(4):
            v = (lanes[i] ^ w[k + i]) * P[i] & M
            lanes[i] = (v << 29 | v >> 35) & M
    h0, h1 = 0, 1
    for i in range(4):
        h0 = (h0 ^ lanes[i]) * P[i] & M
        h0 ^= h0 >> 32
        h1 = (h1 + lanes[i]) * P[3 - i] & M
        h1 ^= h1 >> 32
    return h0, h1
