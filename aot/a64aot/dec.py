# SPDX-License-Identifier: 0BSD
"""Decode A64 words to records for the dataflow and the lifter.

Register numbers in records: 0..30 X, SP = 31, ZR = None, 32..63 V0..V31,
FLAGS = 64. A word without a record of its own is `gen`: the emulator's
interpreter runs it through a helper.
"""

SP = 31
FLAGS = 64
V0 = 32


class Insn:
    __slots__ = ("pc", "raw", "op", "f", "uses", "defs", "mem", "target")

    def __init__(self, pc, raw, op, uses=(), defs=(), mem=None, target=None, **f):
        self.pc, self.raw, self.op, self.f = pc, raw, op, f
        self.uses = frozenset(r for r in uses if r is not None)
        self.defs = frozenset(r for r in defs if r is not None)
        # (base, offset or None, bytes, is write) of a load or store
        self.mem = mem
        self.target = target

    def __getattr__(self, k):
        try:
            return self.f[k]
        except KeyError:
            raise AttributeError(k)

    def __repr__(self):
        return f"{self.pc:x}:{self.op}{self.f}"


def sx(v, bits):
    return (v & ((1 << bits) - 1)) - ((v >> (bits - 1) & 1) << bits)


def z(r):
    return None if r == 31 else r


def bitmask(n, imms, immr, width):
    """DecodeBitMasks for logical immediates; None if reserved."""
    v = n << 6 | (~imms & 63)
    if v == 0:
        return None
    ln = v.bit_length() - 1
    if ln < 1:
        return None
    size = 1 << ln
    s, r = imms & (size - 1), immr & (size - 1)
    if s == size - 1 or (size > width):
        return None
    e = (1 << (s + 1)) - 1
    e = (e >> r | e << (size - r)) & ((1 << size) - 1) if r else e
    out = 0
    for i in range(0, width, size):
        out |= e << i
    return out


def decode(pc, w):
    g = w >> 25 & 15
    if g in (8, 9):
        i = dp_imm(pc, w)
    elif g in (10, 11):
        i = branch(pc, w)
    elif g & 5 == 4:
        i = ldst(pc, w)
    elif g & 7 == 5:
        i = dp_reg(pc, w)
    elif g & 7 == 7:
        from . import decv
        i = decv.simd(pc, w)
    else:
        i = Insn(pc, w, "bad")
    return i or gen(pc, w)


def gen(pc, w):
    """A word for the general helper. uses = defs = all registers that a word
    of its group can name."""
    g = w >> 25 & 15
    a, n, b, m = w & 31, w >> 5 & 31, w >> 10 & 31, w >> 16 & 31
    if g & 5 == 4 and w >> 26 & 1:
        t = {V0 + (a + k) % 32 for k in range(4)} | {n, z(m)}
    elif g & 5 == 4:
        t = {z(a), z(a + 1 & 31), n, z(b), z(m), z(m + 1 & 31)}
    elif g & 7 == 5:
        t = {z(a), z(n), z(m)}
    elif g in (10, 11):
        t = {z(a)}
        if w & 0xffdfffe0 == 0xd51b4200:
            t.add(FLAGS)
        if w >> 22 != 0x354:
            return Insn(pc, w, "bad")
    else:
        return Insn(pc, w, "bad")
    return Insn(pc, w, "gen", t, t)


def adr_target(pc, w):
    imm = sx((w >> 5 & 0x7ffff) << 2 | (w >> 29 & 3), 21)
    return (pc & ~4095) + (imm << 12) if w >> 31 else pc + imm


def dp_imm(pc, w):
    sf, rd, rn = w >> 31, w & 31, w >> 5 & 31
    k = w >> 23 & 7
    if k < 2:
        return Insn(pc, w, "adr", (), (z(rd),), rd=z(rd), v=adr_target(pc, w))
    if k == 2:
        sub, s = w >> 30 & 1, w >> 29 & 1
        imm = (w >> 10 & 4095) << (12 if w >> 22 & 1 else 0)
        d = z(rd) if s else rd
        return Insn(pc, w, "addi", (rn,), (d, FLAGS if s else None), sf=sf, sub=sub, s=s, rd=d, rn=rn, imm=imm)
    if k == 4:
        opc, n = w >> 29 & 3, w >> 22 & 1
        if n and not sf:
            return Insn(pc, w, "bad")
        m = bitmask(n, w >> 10 & 63, w >> 16 & 63, 64 if sf else 32)
        if m is None:
            return Insn(pc, w, "bad")
        d = z(rd) if opc == 3 else rd
        return Insn(pc, w, "logi", (z(rn),), (d, FLAGS if opc == 3 else None), sf=sf, opc=opc, rd=d, rn=z(rn), imm=m)
    if k == 5:
        opc, hw, imm = w >> 29 & 3, w >> 21 & 3, w >> 5 & 0xffff
        if opc == 1 or (not sf and hw > 1):
            return Insn(pc, w, "bad")
        sh, mask = hw * 16, (1 << (64 if sf else 32)) - 1
        if opc == 3:
            return Insn(pc, w, "movk", (z(rd),), (z(rd),), sf=sf, rd=z(rd), imm=imm << sh, keep=mask & ~(0xffff << sh))
        v = imm << sh if opc == 2 else ~(imm << sh) & mask
        return Insn(pc, w, "movi", (), (z(rd),), rd=z(rd), v=v)
    if k == 6:
        opc, n, r, s = w >> 29 & 3, w >> 22 & 1, w >> 16 & 63, w >> 10 & 63
        if opc == 3 or n != sf or (not sf and (r | s) > 31):
            return Insn(pc, w, "bad")
        u = (z(rn), z(rd)) if opc == 1 else (z(rn),)
        return Insn(pc, w, "bfm", u, (z(rd),), sf=sf, opc=opc, rd=z(rd), rn=z(rn), r=r, s=s)
    if k == 7:
        rm, lsb = w >> 16 & 31, w >> 10 & 63
        if w >> 29 & 3 or w >> 21 & 1 or (w >> 22 & 1) != sf or (not sf and lsb > 31):
            return Insn(pc, w, "bad")
        return Insn(pc, w, "extr", (z(rn), z(rm)), (z(rd),), sf=sf, rd=z(rd), rn=z(rn), rm=z(rm), lsb=lsb)
    return None


def branch(pc, w):
    if w >> 26 & 31 == 5:
        t = pc + sx(w, 26) * 4
        if w >> 31:
            return Insn(pc, w, "bl", (), (30,), target=t)
        return Insn(pc, w, "b", target=t)
    if w >> 25 & 63 == 0x1a:
        t = pc + sx(w >> 5, 19) * 4
        return Insn(pc, w, "cbz", (z(w & 31),), sf=w >> 31, nz=w >> 24 & 1, rt=z(w & 31), target=t)
    if w >> 25 & 63 == 0x1b:
        t = pc + sx(w >> 5, 14) * 4
        return Insn(pc, w, "tbz", (z(w & 31),), nz=w >> 24 & 1, rt=z(w & 31), bit=(w >> 31) << 5 | (w >> 19 & 31), target=t)
    if w >> 24 == 0x54 and not w & 16:
        t = pc + sx(w >> 5, 19) * 4
        c = w & 15
        if c >= 14:
            return Insn(pc, w, "b", target=t)
        return Insn(pc, w, "bc", (FLAGS,), cond=c, target=t)
    if w & 0xffe0001f == 0xd4000001:
        return Insn(pc, w, "svc")
    if w >> 24 == 0xd4:
        return Insn(pc, w, "bad")
    if w >> 25 == 0x6b:
        rn = w >> 5 & 31
        k = w & 0xfffffc1f
        if k == 0xd61f0000:
            return Insn(pc, w, "br", (z(rn),), rn=z(rn))
        if k == 0xd63f0000:
            return Insn(pc, w, "blr", (z(rn),), (30,), rn=z(rn))
        if k == 0xd65f0000:
            return Insn(pc, w, "ret", (z(rn),), rn=z(rn))
        return Insn(pc, w, "bad")
    if w & 0xfffff01f == 0xd503201f:
        # hints; the pointer-authentication ones do nothing without PAuth
        return Insn(pc, w, "nop")
    if w & 0xfffff0ff in (0xd503309f, 0xd50330bf):
        return Insn(pc, w, "dmb")
    if w & 0xffffffe0 == 0xd53bd040:
        return Insn(pc, w, "rdtp", (), (z(w & 31),), rd=z(w & 31))
    if w & 0xffffffe0 == 0xd51bd040:
        return Insn(pc, w, "wrtp", (z(w & 31),), rt=z(w & 31))
    return None


def dp_reg(pc, w):
    sf, rd, rn, rm = w >> 31, w & 31, w >> 5 & 31, w >> 16 & 31
    if w >> 24 & 31 == 0x0a:
        opc, sh, n, a = w >> 29 & 3, w >> 22 & 3, w >> 21 & 1, w >> 10 & 63
        if not sf and a > 31:
            return Insn(pc, w, "bad")
        s = opc == 3
        return Insn(pc, w, "logr", (z(rn), z(rm)), (z(rd), FLAGS if s else None),
                    sf=sf, opc=opc, sh=sh, n=n, a=a, rd=z(rd), rn=z(rn), rm=z(rm))
    if w >> 24 & 31 == 0x0b:
        sub, s = w >> 30 & 1, w >> 29 & 1
        if w >> 21 & 1:
            o, a = w >> 13 & 7, w >> 10 & 7
            if w >> 22 & 3 or a > 4:
                return Insn(pc, w, "bad")
            d = z(rd) if s else rd
            return Insn(pc, w, "addx", (rn, z(rm)), (d, FLAGS if s else None),
                        sf=sf, sub=sub, s=s, o=o, a=a, rd=d, rn=rn, rm=z(rm))
        sh, a = w >> 22 & 3, w >> 10 & 63
        if sh == 3 or (not sf and a > 31):
            return Insn(pc, w, "bad")
        return Insn(pc, w, "addr", (z(rn), z(rm)), (z(rd), FLAGS if s else None),
                    sf=sf, sub=sub, s=s, sh=sh, a=a, rd=z(rd), rn=z(rn), rm=z(rm))
    if w >> 24 & 31 == 0x1b:
        ra, o0, op = w >> 10 & 31, w >> 15 & 1, w >> 21 & 7
        if w >> 29 & 3 or (op and not sf):
            return Insn(pc, w, "bad")
        if op in (2, 6):
            if o0:
                return Insn(pc, w, "bad")
            return Insn(pc, w, "mulh", (z(rn), z(rm)), (z(rd),), u=op == 6, rd=z(rd), rn=z(rn), rm=z(rm))
        if op not in (0, 1, 5):
            return Insn(pc, w, "bad")
        return Insn(pc, w, "madd", (z(rn), z(rm), z(ra)), (z(rd),), sf=sf, sub=o0, wide={0: None, 1: "sext", 5: "zext"}[op],
                    rd=z(rd), rn=z(rn), rm=z(rm), ra=z(ra))
    if w >> 24 & 31 != 0x1a:
        return None
    op = w >> 21 & 7
    if op == 0 and not w >> 10 & 63:
        s = w >> 29 & 1
        return Insn(pc, w, "adc", (z(rn), z(rm), FLAGS), (z(rd), FLAGS if s else None),
                    sf=sf, sub=w >> 30 & 1, s=s, rd=z(rd), rn=z(rn), rm=z(rm))
    if op == 2 and w >> 29 & 1 and not w & 0x410:
        i = w >> 11 & 1
        return Insn(pc, w, "ccmp", (z(rn), FLAGS) + (() if i else (z(rm),)), (FLAGS,), sf=sf, sub=w >> 30 & 1,
                    cond=w >> 12 & 15, nzcv=w & 15, rn=z(rn), rm=None if i else z(rm), imm=rm if i else None)
    if op == 4 and not w >> 29 & 1 and not w >> 11 & 1:
        return Insn(pc, w, "csel", (z(rn), z(rm), FLAGS), (z(rd),), sf=sf, inv=w >> 30 & 1, inc=w >> 10 & 1,
                    cond=w >> 12 & 15, rd=z(rd), rn=z(rn), rm=z(rm))
    if op == 6 and not w >> 29 & 1:
        o = w >> 10 & 63
        if w >> 30 & 1:
            if rm == 0 and (o < 3 or (o == 3 and sf) or o in (4, 5)):
                return Insn(pc, w, "dp1", (z(rn),), (z(rd),), sf=sf, o=o, rd=z(rd), rn=z(rn))
            return None
        if o in (2, 3, 8, 9, 10, 11):
            return Insn(pc, w, "dp2", (z(rn), z(rm)), (z(rd),), sf=sf, o=o, rd=z(rd), rn=z(rn), rm=z(rm))
    return None


def ldst(pc, w):
    k, v = w >> 27 & 7, w >> 26 & 1
    rt, rn = w & 31, w >> 5 & 31
    size = w >> 30
    if k == 3 and not w >> 24 & 1:
        # literal
        if v:
            if size == 3:
                return Insn(pc, w, "bad")
            n = 4 << size
            return Insn(pc, w, "ldv", (), (V0 + rt,), (None, 0, n, False), rt=V0 + rt, n=n, base=None, off=0,
                        abs=pc + sx(w >> 5, 19) * 4, wb=None, idx=None)
        if size == 3:
            return Insn(pc, w, "nop")
        n = 8 if size == 1 else 4
        return Insn(pc, w, "ld", (), (z(rt),), (None, 0, n, False), rt=z(rt), n=n, sx=64 if size == 2 else 0, base=None, off=0,
                    abs=pc + sx(w >> 5, 19) * 4, wb=None, idx=None)
    if k == 5:
        return pair(pc, w, size, v, rt, rn)
    if k == 7:
        return single(pc, w, size, v, rt, rn)
    if k == 1 and not v and not w >> 24 & 1 and w >> 23 & 1 and not w >> 21 & 1 and (w >> 15 & 1) and w >> 10 & 31 == 31 and w >> 16 & 31 == 31:
        # LDAR, STLR
        n = 1 << size
        if w >> 22 & 1:
            return Insn(pc, w, "ld", (rn,), (z(rt),), (rn, 0, n, False), rt=z(rt), n=n, sx=0, base=rn, off=0, wb=None, idx=None, acq=1)
        return Insn(pc, w, "st", (rn, z(rt)), (), (rn, 0, n, True), rt=z(rt), n=n, base=rn, off=0, wb=None, idx=None, acq=1)
    return None


def pair(pc, w, opc, v, rt, rn):
    mode, load = w >> 23 & 3, w >> 22 & 1
    rt2, imm = w >> 10 & 31, sx(w >> 15, 7)
    if v:
        if opc == 3:
            return Insn(pc, w, "bad")
        n, a, b, sg = 4 << opc, V0 + rt, V0 + rt2, 0
    else:
        if opc == 3 or (opc == 1 and (not load or mode == 0)):
            return None
        n, a, b, sg = 8 if opc == 2 else 4, z(rt), z(rt2), opc == 1
    off = imm * n
    if load and rt == rt2:
        return None
    if mode in (1, 3) and not v and rn != 31 and rn in (rt, rt2):
        return None
    wb = {0: None, 1: "post", 2: None, 3: "pre"}[mode]
    at = 0 if wb == "post" else off
    regs = (a, b)
    mem = (rn, at, 2 * n, not load)
    name = ("ldp" if load else "stp") + ("v" if v else "")
    if load:
        u, d = (rn,), regs + ((rn,) if wb else ())
    else:
        u, d = (rn,) + regs, (rn,) if wb else ()
    return Insn(pc, w, name, u, d, mem, rt=a, rt2=b, n=n, sg=sg, base=rn, off=at, wb=wb, wbimm=off, idx=None)


def single(pc, w, size, v, rt, rn):
    opc = w >> 22 & 3
    if v:
        if opc & 2 and size:
            return Insn(pc, w, "bad")
        n = 16 if opc & 2 else 1 << size
        load, sg = opc & 1, 0
        reg = V0 + rt
    else:
        n, reg = 1 << size, z(rt)
        if size == 3 and opc == 2:
            # PRFM: scaled offset, register offset, PRFUM
            ok = w >> 24 & 1 or (w >> 10 & 3 == 2 and w >> 14 & 1 if w >> 21 & 1 else not w >> 10 & 3)
            return Insn(pc, w, "nop" if ok else "bad")
        if (size == 3 and opc == 3) or (size == 2 and opc == 3):
            return Insn(pc, w, "bad")
        load = opc != 0
        sg = {0: 0, 1: 0, 2: 64, 3: 32}[opc]
    wb = idx = None
    ext = amt = 0
    off = wbimm = 0
    if w >> 24 & 1:
        off = (w >> 10 & 4095) * n
    elif w >> 21 & 1:
        if w >> 10 & 3 != 2:
            return None
        ext, amt = w >> 13 & 7, (n.bit_length() - 1 if w >> 12 & 1 else 0)
        if ext not in (2, 3, 6, 7):
            return Insn(pc, w, "bad")
        idx = w >> 16 & 31
        if idx == 31:
            return None
        off = None
    else:
        m, imm = w >> 10 & 3, sx(w >> 12, 9)
        if m == 0:
            off = imm
        elif m == 1:
            wb, wbimm = "post", imm
        elif m == 3:
            wb, wbimm, off = "pre", imm, imm
        else:
            return None
        if wb and not v and rn != 31 and rn == rt:
            return None
    u = (rn, idx) if load else (rn, idx, reg)
    d = ((reg,) if load else ()) + ((rn,) if wb else ())
    name = ("ld" if load else "st") + ("v" if v else "")
    f = dict(rt=reg, n=n, base=rn, off=off, wb=wb, wbimm=wbimm, idx=idx, ext=ext, amt=amt)
    if load and not v:
        f["sx"] = sg
    return Insn(pc, w, name, u, d, (rn, off, n, not load), **f)
