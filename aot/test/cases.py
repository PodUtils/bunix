#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Small programs for faults that a random program finds too seldom.
usage: cases.py HARNESS DIR [NAME...]
Each one runs as a pack in lockstep with the reference interpreter, with the
test runtime and the normal one. LLVM and UNKERNEL as for aot.py and run.mjs."""

import os
import re
import subprocess
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from asm import Asm, elf                    # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
AOT = os.path.join(HERE, "..")
TEXT, RW = 0x400000, 0x500000
EQ, CS = 0, 2
RET, SVC = 0xd65f03c0, 0xd4000001


def program(main, body):
    a = Asm(TEXT)
    a.at("_start")
    main(a)
    a.movz(0, 0)
    a.movz(8, 93)
    a.w(SVC)
    body(a)
    return elf(TEXT, [(TEXT, a.bytes(), 5, 0), (RW, bytes(range(256)) * 32, 6, 0)])


def cset(a, d, cond):
    a.w(0x9a9f07e0 | (cond ^ 1) << 12 | d)


def cmp(a, n, m):
    a.w(0xeb00001f | m << 16 | n << 5)


def call(a, f, *args):
    for r, v in enumerate(args):
        a.movz(r, v)
    a.bl(f)
    a.movz(8, 172)
    a.w(SVC)                                # the harness compares here


def bytes_loop(word):
    """x1 times one byte at x0, which goes up."""
    def body(a):
        a.at("f")
        top = a.label()
        a.w(word)
        a.w(0x8b030042)                     # ADD x2, x2, x3
        a.subi(1, 1, 1)
        a.cbnz(1, top)
        a.w(RET)
    return body


def far(word, first):
    """An address with bit 52 set is no page of a user: it must be a fault,
    in the first turn of the loop or after a good call."""
    def main(a):
        if first:
            a.const(0, RW)
            a.movz(1, 5000)
            a.bl("f")
        a.movz(0, 16, 3)
        a.addi(0, 0, 64)
        a.movz(1, 100)
        a.bl("f")
    return program(main, bytes_loop(word))


def copy(back):
    """A loop that reads a page, then writes at the address with bit 52."""
    def main(a):
        a.const(0, RW)
        a.movz(1, 64)
        a.movz(4, 0)
        a.bl("f")
        a.const(0, RW)
        a.movz(1, 64)
        a.movz(4, 16, 3)
        a.bl("f")

    def body(a):
        a.at("f")
        top = a.label()
        a.w(0x38401403)                     # LDRB w3, [x0], #1
        skip = a.new()
        a.cbz(4, skip, False, True)
        a.mov(0, 4)
        a.w(0x38001403)                     # STRB w3, [x0], #1
        a.at(skip)
        a.subi(1, 1, 1)
        a.cbnz(1, top)
        a.w(RET)
    return program(main, body)


def flags_join():
    """Two ways to one CSET: a TST without a flag before it, and a CMP after
    a call."""
    def main(a):
        for x in ((0, 5, 5), (1, 5, 5), (0, 4, 3), (1, 3, 4), (0, 0, 0)):
            call(a, "f", *x)

    def body(a):
        a.at("f")
        a.w(0xa9bf7bfd)                     # STP x29, x30, [sp, #-16]!
        test, join = a.new(), a.new()
        a.cbz(0, test, False, True)
        a.bl("g")
        cmp(a, 1, 2)
        a.b(join)
        a.at(test)
        a.w(0xea02003f)                     # TST x1, x2
        a.at(join)
        cset(a, 3, CS)
        cset(a, 4, EQ)
        a.w(0xa8c17bfd)                     # LDP x29, x30, [sp], #16
        a.w(RET)
        a.at("g")
        a.w(RET)
    return program(main, body)


def flags_read(word):
    """A helper reads the flags of a CMP, and the next block reads them again."""
    def main(a):
        for x in ((1, 5, 5), (0, 5, 5), (1, 5, 4), (1, 4, 5), (0, 4, 5)):
            call(a, "f", *x)

    def body(a):
        a.at("f")
        other, join = a.new(), a.new()
        a.cbz(0, other, False, True)
        cmp(a, 1, 2)
        a.w(word)
        a.b(join)
        a.at(other)
        cmp(a, 2, 1)
        a.at(join)
        cset(a, 3, CS)
        cset(a, 4, EQ)
        a.w(RET)
    return program(main, body)


def vector_mask():
    def main(a):
        a.const(0, RW)
        a.const(1, RW + 32)
        a.const(2, RW + 64)
        for byte in range(16):
            a.movz(3, 1 << (byte % 8))
            a.w(0x39000043 | byte << 10)  # STRB w3, [x2, #byte]
        for pattern in (0, 0xff, 0xff00, 0x55aa, 0x8101, 0xffff):
            # Change one bit per byte in the second input.
            for byte in range(16):
                a.movz(3, byte ^ (pattern >> byte & 1))
                a.w(0x39000023 | byte << 10)  # STRB w3, [x1, #byte]
            a.bl("f")
            a.movz(6, 0xffff ^ pattern)  # CMEQ sets the bits for unchanged bytes.
            cmp(a, 4, 6)
            a.bc(EQ ^ 1, "wrong-mask")
            a.movz(8, 172)
            a.w(SVC)
            a.const(0, RW)                    # SVC returns in x0

    def body(a):
        a.at("f")
        for word in (
            0x3dc00000, 0x3dc00021, 0x3dc00042,  # LDR q0/q1/q2
            0x6e218c03,  # CMEQ v3.16b, v0.16b, v1.16b
            0x4e221c64,  # AND v4.16b, v3.16b, v2.16b
            0x6e044085,  # EXT v5.16b, v4.16b, v4.16b, #8
            0x4e053886,  # ZIP1 v6.16b, v4.16b, v5.16b
            0x4e31b8c7,  # ADDV b7, v6.16b
            0x0e31b890,  # ADDV b16, v4.8b
            0x0e31b8b1,  # ADDV b17, v5.8b
            0x0e013e04,  # UMOV w4, v16.b[0]
            0x0e013e25,  # UMOV w5, v17.b[0]
            0x2a052084,  # ORR w4, w4, w5, LSL #8
            RET,
        ):
            a.w(word)
        a.at("wrong-mask")
        a.movz(0, 1)
        a.movz(8, 93)
        a.w(SVC)
    return program(main, body)


LDRB, STRB = 0x38401403, 0x38001403
CASES = {
    "far-load": lambda: far(LDRB, False), "far-store": lambda: far(STRB, False),
    "far-load-again": lambda: far(LDRB, True), "far-store-again": lambda: far(STRB, True),
    "far-copy": lambda: copy(False),
    "flags-join": flags_join, "vector-mask": vector_mask,
    "flags-fcsel": lambda: flags_read(0x1e620c20),          # FCSEL d0, d1, d2, eq
    "flags-mrs": lambda: flags_read(0xd53b4205),            # MRS x5, nzcv
}


# The addresses come from the programs above. All other cases must exit normally.
FAR = 1 << 52
FAULT_ADDRESS = {
    "far-load": FAR + 64, "far-store": FAR + 64,
    "far-load-again": FAR + 64, "far-store-again": FAR + 64,
    "far-copy": FAR,
}


def matched(name, result):
    fault = FAULT_ADDRESS.get(name)
    expected = 0 if fault is None else 139
    if result.returncode != expected:
        return False
    if not re.search(rf"^\[run\] status={expected} cpu=", result.stdout, re.M):
        return False
    if fault is not None and not re.search(
        rf"^\[harness\] segfault at {fault:#x} ", result.stdout, re.M
    ):
        return False
    return bool(re.search(r"^\[lockstep\] [1-9]\d* events, [1-9]\d* instructions, identical$", result.stdout, re.M))


def sh(*a):
    return subprocess.run(a, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace")


def main():
    harness, d, *names = sys.argv[1:]
    os.makedirs(d, exist_ok=True)
    node, bad = ("node", "--experimental-wasm-branch-hinting", os.path.join(AOT, "run.mjs")), 0
    for name in names or CASES:
        g = os.path.join(d, name)
        with open(g, "wb") as f:
            f.write(CASES[name]())
        for kind in ("--test", ""):
            p = f"{g}.pack{kind}"
            r = sh(sys.executable, os.path.join(AOT, "aot.py"), *kind.split(), "-j1", "-o", p, g)
            if r.returncode:
                raise RuntimeError(r.stdout[-2000:])
            for seed in ("1", "2", "3"):
                r = sh("timeout", "60", *node, "--pack", p, "--lockstep", seed, harness, g)
                same = matched(name, r)
                bad += not same
                print(f"{name} {kind or 'normal'} {seed}: {'same' if same else 'DIFFERENT'}")
                if not same or os.environ.get("SHOW"):
                    print("    " + "\n    ".join(r.stdout.splitlines()[:8])[:1500])
    return bad > 0


if __name__ == "__main__":
    sys.exit(main())
