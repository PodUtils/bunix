# SPDX-License-Identifier: 0BSD
"""Compare small A64 programs on QEMU, the interpreter, and a pack."""

import argparse
import os
import random
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from asm import Asm, elf

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from a64aot.dec import decode
from a64aot.fn import Fn

TEXT, DATA, PRINT = 0x400000, 0x440000, 0x480000
NZ, FP, FS, PATH, SCRATCH, SIZE = 768, 776, 784, 792, 800, 1056
SYS = (0xd51b4200, 0xd51b4400, 0xd51b4420)
NOP = 0xd503201f
KNOWN = {0x1e7e0000: "FJCVTZS needs v8.3"}  # Key omits Rd and Rn.
ROWS = defaultdict(list)
SHIFT = dict(d=0, n=5, a=10, m=16)
MASK32 = 0xffffffff


def row(name, base, regs="", free=0, options=(0,)):
    """Each option gives one row. Only named fields and free bits vary."""
    for field in regs:
        free |= 31 << SHIFT[field]
    for opt in options:
        value = base | opt
        assert not value & free, (name, hex(value & free))
        ROWS[name].append((MASK32 ^ free, value, regs))


def bits(values, shift):
    return [v << shift for v in values]


def table():
    for sf in range(2):
        hi, width = sf << 31, 32 << sf
        sh = (width - 1) << 10
        row("addi", hi | 0x11000000, "dn", 0x607ffc00)
        row("logical-imm", hi | 0x12000000, "dn", 0x603ffc00, bits(range(sf + 1), 22))
        row("wide", hi | 0x12800000, "d", 0x1fffe0, [
            o << 29 | h << 21 for o in (0, 2, 3) for h in range(width // 16)])
        row("bitfield", hi | sf << 22 | 0x13000000, "dn", sh | (width - 1) << 16, bits(range(3), 29))
        row("extract", hi | sf << 22 | 0x13800000, "dnm", sh)
        row("shifted", hi | 0x0b000000, "dnm", sh | 0x60000000, bits(range(3), 22))
        row("extended", hi | 0x0b200000, "dnm", 0x6000e000, bits(range(5), 10))
        row("logical-reg", hi | 0x0a000000, "dnm", 0x60e00000 | sh)
        row("carry", hi | 0x1a000000, "dnm", 0x60000000)
        for imm in range(2):
            row("ccmp", hi | 0x3a400000 | imm << 11, "n" if imm else "nm",
                0x4000f00f | (0x1f0000 if imm else 0))
        row("csel", hi | 0x1a800000, "dnm", 0x4000f400)
        row("dp1", hi | 0x5ac00000, "dn", options=bits([0, 1, 2, 4, 5] + [3] * sf, 10))
        row("dp2", hi | 0x1ac00000, "dnm", options=bits((2, 3, 8, 9, 10, 11), 10))
        row("dp3", hi | 0x1b000000, "dnma", 0x8000, bits([0] + [1, 5] * sf, 21))
    row("dp3", 0x9b407c00, "dnm", 1 << 23)
    row("adr", 0x10000000, "d", 0xe0ffffe0)
    for size in range(4):
        for vec in range(2):
            prefix = size << 30 | vec << 26
            ops = (range(4 if size == 0 else 2) if vec else range((4, 4, 3, 2)[size]))
            for op in ops:
                base = prefix | op << 22 | 0x38000000
                row("unsigned", base | 1 << 24, "dn", 7 << 10)
                row("reg-offset", base | 0x200800, "dnm", 1 << 12, bits((2, 3, 6, 7), 13))
                for mode, name in enumerate(("unscaled", "post", "unprivileged", "pre")):
                    if mode != 2 or not vec:
                        row(name, base | mode << 10, "dn", options=bits((0, 16, 32, 480, 496), 12))
            if size < 3:
                row("literal", prefix | 0x18000000, "d")
                for mode in range(4):
                    for load in range(2):
                        if not vec and size == 1 and (not mode or not load):
                            continue  # LDPSW has no store or non-temporal form.
                        row("pair", prefix | 0x28000000 | mode << 23 | load << 22, "dna",
                            options=bits((0, 1, 2, 126, 127), 15))
        row("ordered", size << 30 | 0x089ffc00, "dn", 1 << 22)
        for pair in range(1 + int(size >= 2)):
            base = size << 30 | pair << 21 | 0x08000000 | (0 if pair else 31 << 10)
            regs = "dna" if pair else "dn"
            row("exclusive-load", base | 0x5f0000, regs, 1 << 15)
            row("exclusive-store", base, regs + "m", 1 << 15)
    for post in range(2):
        rm = "m" if post else ""
        row("struct-multi", 0x0c000000 | post << 23, "dn" + rm, 0x40400c00,
            bits((0, 2, 4, 6, 7, 8, 10), 12))
        for op in range(8):
            load = 0x400000 if op >= 6 else 0
            lane = (0x1c00, 0x1800, 0x1400, 0xc00)[op // 2]
            row("struct-single", 0x0d000000 | post << 23 | op << 13 | load, "dn" + rm,
                0x40200000 | lane | (0 if load else 0x400000))
    for ty in (0, 1):
        f = 0x1e200000 | ty << 22
        row("fp-binary", f | 0x800, "dnm", options=bits(range(9), 12))
        row("fp-unary", f | 0x4000, "dn", options=bits((0, 1, 2, 3, 8, 9, 10, 11, 12, 14, 15), 15))
        row("fp-format", f | 0x4000, "dn", options=bits((5 - ty, 7), 15))
        row("fp-compare", f | 0x2000, "nm", 16)
        row("fp-compare", f | 0x2008, "n", 16)
        row("fp-ccmp", f | 0x400, "nm", 0xf01f)
        row("fp-select", f | 0xc00, "dnm", 0xf000)
        row("fp-imm", f | 0x1000, "d", 255 << 13)
        row("fp-fma", 0x1f000000 | ty << 22, "dnma", 0x208000)
        row("fp-move", f | ty << 31 | 6 << 16, "dn", 1 << 16)
        for sf in range(2):
            row("fp-int", f | sf << 31, "dn", 1 << 16, bits((0, 2, 4, 8, 16, 24), 16))
            row("fp-fixed", (f ^ 1 << 21) | sf << 31 | (1 - sf) << 15, "dn",
                1 << 16 | ((32 << sf) - 1) << 10, bits((2, 24), 16))
    row("fp-format", 0x1ee24000, "dn", 1 << 15)
    row("fp-move", 0x9eae0000, "dn", 1 << 16)
    # AND, BIC, ORR, ORN, EOR, BSL, BIT and BIF in both vector widths.
    row("vector-logic-reg", 0x0e201c00, "dnm", 3 << 29 | 3 << 22)
    # Integer SIMD immediates have a split 8-bit field and two vector widths.
    for name, modes in (("vector-move-imm", (0, 2, 4, 6, 8, 10, 12, 13, 14)),
                        ("vector-logic-imm", (1, 3, 5, 7, 9, 11))):
        row(name, 0x0f000400, "d", 0x600703e0, bits(modes, 12))
    row("nop", NOP)
    row("thread-read", 0xd53bd040, "d")
    row("thread-write", 0xd51bd040, "d")
    row("svc", 0xd4000001)
    # The twelve named barrier domains cover loads, stores and full barriers.
    for opcode in (0xd503309f, 0xd50330bf):
        row("barrier", opcode, options=bits((1, 2, 3, 5, 6, 7, 9, 10, 11, 13, 14, 15), 8))
    # Integer reductions accept 8B, 16B, 4H, 8H and 4S.
    for size, wide in ((0, 0), (0, 1), (1, 0), (1, 1), (2, 1)):
        base = 0x0e300800 | size << 22 | wide << 30
        row("across", base, "dn", 1 << 29, bits((3, 10, 26), 12))
        row("across", base | 27 << 12, "dn")  # ADDV has no unsigned form.
    row("across", 0x6e300800, "dn", 1 << 23, bits((12, 15), 12))
    for name, base, regs, free, opts in (
        ("three-same", 0x0e200400, "dnm", 0x60000000, bits(range(24), 11)),
        ("three-same", 0x4e20c400, "dnm", 0x20c00000, bits(range(8), 11)),
        ("three-different", 0x0e200000, "dnm", 0x60000000, bits(range(15), 12)),
        ("two-misc", 0x0e200800, "dn", 0x60000000, bits(range(16), 12)),
        ("two-misc", 0x4ea00800, "dn", 0x20000000, bits(range(16, 32), 12)),
        ("copy", 0x0e010400, "dn", 0x401e0000, bits((0, 1, 7), 11)),
        ("copy", 0x4e011c00, "dn", 0x1e0000, [0]),
        ("copy", 0x6e010400, "dn", 0x1e7800, [0]),
        ("permute", 0x0e000800, "dnm", 0x40400000, bits((1, 2, 3, 5, 6, 7), 12)),
        ("ext", 0x2e000000, "dnm", 0x40003800, [0]),
        ("tbl", 0x0e000000, "dnm", 0x40007000, [0]),
        ("shift-imm", 0x0f080400, "dn", 0x60070000, bits((0, 2, 4, 6, 10, 14, 16, 18, 20), 11)),
        ("modified-imm", 0x0f000400, "d", 0x6007f3e0, [0]),
        ("by-element", 0x0f400000, "dnm", 0x60300800, bits((0, 2, 3, 4, 6, 7, 8, 10, 11, 12, 13), 12)),
        ("scalar-same", 0x5ee00400, "dnm", 0x20000000, bits((1, 5, 6, 7, 8, 9, 10, 11, 16, 17), 11)),
        ("scalar-different", 0x5e600000, "dnm", 0, bits((9, 11, 13), 12)),
        ("scalar-misc", 0x5ee00800, "dn", 0x20000000, bits((3, 7, 8, 9, 10, 11), 12)),
        ("scalar-copy", 0x5e010400, "dn", 0x1e0000, [0]),
        ("scalar-shift", 0x5f400400, "dn", 0x203f0000, bits((0, 2, 4, 6, 10, 14), 11)),
        ("scalar-element", 0x5f809000, "dnm", 0x40200800 & ~0x40000000, [0]),
        ("scalar-pairwise", 0x5ef1b800, "dn", 0, [0]),
    ):
        row(name, base, regs, free, opts)
    for v in SYS:
        row("sysreg", v, "d", 1 << 21)
    for name, base, regs, free in (
        ("b.cond", 0x54000040, "", 15), ("cbz", 0x34000040, "d", 0x81000000),
        ("tbz", 0x36000040, "d", 0x81f80000), ("b", 0x14000002, "", 0),
        ("bl", 0x94000002, "", 0), ("br", 0xd61f0000, "n", 0),
        ("blr", 0xd63f0000, "n", 0), ("ret", 0xd65f0000, "n", 0),
    ):
        row(name, base, regs, free)


MEM = set("unsigned reg-offset unscaled post unprivileged pre pair ordered exclusive-load exclusive-store struct-multi struct-single".split())
BRANCH = set("b.cond cbz tbz b bl br blr ret".split())
INDIRECT = {"br", "blr", "ret"}


def word(r, name):
    while True:
        mask, base, fields = r.choice(ROWS[name])
        w = base | r.getrandbits(32) & ~mask
        d, n, a, m = (w >> s & 31 for s in (0, 5, 10, 16))
        if name in INDIRECT and n == 31:
            continue  # XZR cannot hold a branch target.
        if name == "pair" and w & 1 << 22 and d == a:
            continue  # Pair loads need distinct targets.
        wb = name in ("pre", "post") or name == "pair" and w & 1 << 23
        if wb and not w & 1 << 26 and n != 31 and (n == d or name == "pair" and n == a):
            continue  # Writeback must not overlap an integer transfer.
        if name.startswith("exclusive"):
            pair = bool(w & 1 << 21)
            if pair and d == a or name.endswith("store") and (m in (31, n, d) or pair and m == a):
                continue  # Keep the status, base and pair operands distinct.
        if name == "reg-offset" and n == m and n != 31:
            continue  # The index needs a small value.
        if name == "struct-multi" and w & 0x40c00c00 == 0xc00 and w >> 12 & 15 in (0, 4, 8):
            continue  # Interleaved structures have no 1D form.
        if w & 0xfffffc00 not in KNOWN:
            return w


def value(r, width):
    sign = 1 << (width - 1)
    inf = {16: 0x7c00, 32: 0x7f800000, 64: 0x7ff0000000000000}[width]
    return r.choice((0, 1, sign, sign - 1, 2 * sign - 1, 1 << r.randrange(width),
                     inf, sign | inf, inf + 3, inf | (inf & -inf) // 2 | 5, r.getrandbits(width)))


def guest(cases, control=False):
    a, data, info = Asm(TEXT), bytearray(), []
    for i, (name, raw, seed) in enumerate(cases):
        r, w, addr = random.Random(seed), raw, DATA + i * SIZE
        d, n, m = w & 31, w >> 5 & 31, w >> 16 & 31
        x = [value(r, 64) for _ in range(31)] + [addr + SCRATCH + 128]
        q = []
        for _ in range(32):
            width = r.choice((16, 32, 64))
            q.append(sum(value(r, width) << b for b in range(0, 128, width)))
        flags, fp = r.randrange(16) << 28, r.randrange(16) << 22
        if name == "svc":
            # write(1, valid_buffer, 0) has a deterministic result and no output.
            x[0], x[1], x[2], x[8] = 1, addr + SCRATCH, 0, 64
        if name in MEM:
            x[n] = addr + SCRATCH + 128
        if name == "reg-offset" and m != 31:
            x[m] = r.choice((0, 1, 2, 4))
        if name.startswith("struct-") and w & 1 << 23 and m not in (31, n):
            x[m] = 16
        if name == "sysreg" and not w & 1 << 21 and d != 31:
            x[d] &= {SYS[0]: 0xf0000000, SYS[1]: 0x3c00000, SYS[2]: 0x800009f}[w & ~31]
        a.const(0, addr)
        a.bl("load")
        a.ldr(30, 0, 240)
        a.ldr(0, 0, 0)
        if name in ("thread-read", "thread-write"):
            a.w(0xd51bd045)  # Set TPIDR_EL0 from x5 before the test word.
        if name == "exclusive-store":
            # Retry a lost reservation. The status is dead once the store commits.
            retry = a.label()
            pair = bool(w & 1 << 21)
            a.w((w & 0xff2003e0) | 0x5f0000 | 31 << 10 | m)
        if name in INDIRECT:
            x[n] = a.pc + 8
        if name == "literal":
            w |= ((addr + SCRATCH - a.pc) // 4 & 0x7ffff) << 5
        a.w(NOP if control else w)
        if name == "thread-write":
            # Capture TPIDR_EL0 before the register dump reuses it.
            a.str(0, 31, 0)
            a.w(0xd53bd040)
            a.str(0, 31, 8)
            a.ldr(0, 31, 0)
        if name == "exclusive-store" and not control:
            a.cbz(m, retry, True, False)
        if name in BRANCH:
            fall, done = a.new(), a.new()
            a.b(fall)
            a.b(done)
            a.at(fall)
            a.w(0xd51bd040)  # Save x0 in TPIDR_EL0.
            a.const(0, addr)
            a.str(31, 0, PATH)
            a.w(0xd53bd040)
            a.at(done)
        a.w(0xd51bd040)
        a.const(0, addr)
        a.str(30, 0, 240)
        a.bl("dump")
        scratch = bytes(r.randrange(256) for _ in range(SIZE - SCRATCH))
        data += struct.pack("<32Q", *x) + b"".join(v.to_bytes(16, "little") for v in q)
        data += struct.pack("<4Q", flags, fp, 0, 1) + scratch
        info.append((name, w, bytes(data[-SIZE:])))
    a.movz(0, 0)
    a.movz(8, 93)
    a.w(0xd4000001)
    for load in (True, False):
        a.at("load" if load else "dump")
        if load:
            for j, reg in enumerate(SYS):
                a.ldr(1, 0, NZ + 8 * j)
                a.w(reg | 1)
        if not load:
            a.str(1, 0, 8)
            a.w(0xd53bd041)
            a.str(1, 0, 0)
            for j, reg in enumerate(SYS):
                a.w(reg | 1 << 21 | 1)
                a.str(1, 0, NZ + 8 * j)
        if load:
            a.ldr(1, 0, 248)
            a.addi(31, 1, 0)
            a.ldr(1, 0, 8)
        else:
            a.addi(1, 31, 0)
            a.str(1, 0, 248)
        for j in range(2, 30, 2):
            (a.ldp if load else a.stp)(j, j + 1, 0, j * 8)
        for j in range(0, 32, 2):
            a.w(0xad000000 | load << 22 | (16 + j) << 15 | (j + 1) << 10 | j)
        if not load:
            # The JS harness decodes UTF-8. Send two ASCII letters per byte.
            a.const(1, PRINT)
            a.movz(2, SIZE)
            loop = a.label()
            a.w(0x38401403)  # LDRB w3,[x0],#1
            a.lsr(4, 3, 4)
            a.andi(3, 3, 4)
            for reg in (4, 3):
                a.addi(reg, reg, 65)
                a.w(0x38001420 | reg)
            a.subi(2, 2, 1)
            a.cbnz(2, loop)
            a.movz(0, 1)
            a.const(1, PRINT)
            a.movz(2, SIZE * 2)
            a.movz(8, 64)
            a.w(0xd4000001)
        a.w(0xd65f03c0)
    return elf(TEXT, [(TEXT, a.bytes(), 5, 0), (DATA, data, 6, 0), (PRINT, b"", 6, 4096)]), info


def run(cmd):
    try:
        p = subprocess.run(cmd, capture_output=True, timeout=120)
        return p.returncode, p.stdout, p.stderr.decode("utf-8", "replace")[-1200:]
    except subprocess.TimeoutExpired as e:
        return "timeout", e.stdout or b"", "timeout"


def disasm(w):
    tool = shutil.which("llvm-mc", path=os.environ.get("LLVM"))
    if not tool:
        return ""
    src = " ".join(hex(b) for b in struct.pack("<I", w)) + "\n"
    p = subprocess.run([tool, "-disassemble", "-triple=aarch64"], input=src,
                       capture_output=True, text=True, encoding="utf-8", errors="replace")
    return p.stdout.replace(".text", "").strip()


def batch(args, cases, directory):
    g, pack = directory / "guest", directory / "pack"
    node = ["node", "--experimental-wasm-branch-hinting", ROOT / "run.mjs"]
    qemu = ["qemu-aarch64", "-cpu", "cortex-a57", g]
    found, illegal, matched = [], Counter(), Counter()

    def check(group):
        image, info = guest(group)
        g.write_bytes(image)
        g.chmod(0o755)              # QEMU wants a program that can be run
        results = {"qemu": run(qemu)}
        rc, _, err = results["qemu"]
        if rc and len(group) == 1:
            if rc not in (-signal.SIGILL, 128 + signal.SIGILL):
                raise RuntimeError(f"{g} QEMU {rc}: {err}")
            g.write_bytes(guest(group, True)[0])
            if run(qemu)[0]:
                raise RuntimeError(f"{g} QEMU rejected the control program")
            illegal[group[0][0]] += 1
            return
        if not rc:
            results["interp"] = run(node + ["--interp", args.harness, g])
            if not args.no_pack:
                build = run([sys.executable, ROOT / "aot.py", "--abi", args.abi, "--test", "-j1", "-o", pack, g])
                results["pack"] = build if build[0] else run(node + ["--require-pack", "--pack", pack, args.harness, g])
        def valid(result):
            code, out, _ = result
            return code == 0 and len(out) == 2 * SIZE * len(group) and not out.strip(b"ABCDEFGHIJKLMNOP")
        if len(group) > 1 and rc in (-signal.SIGILL, 128 + signal.SIGILL):
            # Only split a batch to identify unsupported encodings. Splitting
            # other failures could hide a defect that requires both halves.
            mid = len(group) // 2
            check(group[:mid])
            check(group[mid:])
            return
        usable = {engine: valid(result) for engine, result in results.items()}
        if len(group) > 1:
            for engine, result in results.items():
                if not usable[engine]:
                    raise RuntimeError(f"{engine} failed batch starting with {group[0]}: "
                                       f"status={result[0]} bytes={len(result[1])} {result[2]}")
        for i, (name, w, inputs) in enumerate(info):
            frames, errors = {}, []
            for engine, result in results.items():
                if usable[engine]:
                    s = result[1][2 * SIZE * i:2 * SIZE * (i + 1)]
                    frames[engine] = bytes((a - 65) * 16 + b - 65 for a, b in zip(s[::2], s[1::2]))
                else:
                    errors.append(f"{engine} status={result[0]} bytes={len(result[1])} {result[2]}")
            offsets = [k for k in range(SIZE) if len({v[k] for v in frames.values()}) > 1]
            if not offsets and not errors:
                matched[decode(TEXT, w).op] += 1
            else:
                regs = [f"{'sp' if j == 31 else 'x'+str(j)}={v:x}" for j, v in enumerate(struct.unpack_from("<32Q", inputs))]
                regs += [f"q{j}={int.from_bytes(inputs[256+j*16:272+j*16], 'little'):x}" for j in range(32)]
                regs += [f"{f}={struct.unpack_from('<Q', inputs, k)[0]:x}" for f, k in zip(("nzcv","fpcr","fpsr"), (NZ,FP,FS))]
                details = [f"{k}: " + " ".join(f"{e}={v[k]:02x}" for e, v in frames.items()) for k in offsets]
                found.append((name, f"{w:08x} {disasm(w)} seed={group[i][2]}\n  " + "\n  ".join([" ".join(regs), *errors, *details])))
    check(cases)
    return found, illegal, matched


def main():
    table()
    p = argparse.ArgumentParser(description=__doc__)
    for key, default in (("seed", 1), ("count", 150), ("jobs", 3)):
        p.add_argument("--" + key, type=int, default=default)
    p.add_argument("--classes", help="comma-separated names: " + ",".join(ROWS))
    p.add_argument("--no-pack", action="store_true")
    p.add_argument("harness", type=Path)
    p.add_argument("outdir", type=Path)
    args = p.parse_args()
    names = args.classes.split(",") if args.classes else list(ROWS)
    if set(names) - ROWS.keys() or args.count < 1 or args.jobs < 1 or len(set(names)) != len(names):
        p.error("check class names, count and jobs")
    if not args.no_pack:
        args.abi = subprocess.check_output([
            "node", ROOT / "about.mjs", "--kernel", args.harness, "--interface",
        ], text=True).strip()
    args.outdir.mkdir(parents=True, exist_ok=True)
    r = random.Random(args.seed)
    cases = [(n, word(r, n), r.getrandbits(64)) for n in names for _ in range(args.count)]
    def work(start):
        with tempfile.TemporaryDirectory(dir=args.outdir) as tmp:
            return batch(args, cases[start:start + 200], Path(tmp))
    findings, illegal, matched = defaultdict(list), Counter(), Counter()
    with ThreadPoolExecutor(args.jobs) as pool:
        for rows, counts, ops in pool.map(work, range(0, len(cases), 200)):
            illegal.update(counts)
            matched.update(ops)
            for name, detail in rows:
                findings[name].append(detail)
    for n in names:
        flag = " CHECK TABLE" if illegal[n] * 2 > args.count else ""
        different = len(findings.get(n, ()))
        same = args.count - illegal[n] - different
        print(f"{n}: {same} same, {different} different, {illegal[n]}/{args.count} illegal{flag}")
        for detail in findings.get(n, ()):
            print(detail)
    handlers = {method[3:] for method in dir(Fn) if method.startswith("op_")}
    print("Decoder operations in matching test words:", dict(sorted(matched.items())))
    print("Decoder operations absent from matching test words:", ", ".join(sorted(handlers - matched.keys())) or "none")
    return bool(findings or any(v * 2 > args.count for v in illegal.values()))


if __name__ == "__main__":
    sys.exit(main())
