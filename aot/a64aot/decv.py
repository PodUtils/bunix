# SPDX-License-Identifier: 0BSD
"""Decode the FP and AdvSIMD words that the lifter knows.

All other words of the group go to a helper of the emulator (`genv`): it
reads and writes registers in memory. The destination is one V register, or
one X register for the moves and conversions to general registers.
"""

from . import vint
from .dec import Insn, V0, FLAGS, z


def simd(pc, w):
    rd, rn, rm = w & 31, w >> 5 & 31, w >> 16 & 31
    vd, vn, vm = V0 + rd, V0 + rn, V0 + rm
    q = w >> 30 & 1
    if w & 0x9ff80c00 == 0x0f000400 and not w >> 31:
        i = movimm(pc, w, q, vd)
        if i:
            return i
    if w & 0xbf20fc00 == 0x0e201c00 or w & 0xbf20fc00 == 0x2e201c00:
        # AND BIC ORR ORN / EOR BSL BIT BIF
        k = (w >> 29 & 1) << 2 | (w >> 22 & 3)
        u = (vn, vm) if k < 5 else (vn, vm, vd)
        return Insn(pc, w, "vlog", u, (vd,), q=q, k=k, rd=vd, rn=vn, rm=vm)
    if w & 0x7fbffc00 == 0x1e260000 or w & 0x7fbffc00 == 0x1e270000:
        # FMOV between general and S, D
        sf, ty, to = w >> 31, w >> 22 & 1, not w >> 16 & 1
        if sf == ty:
            if to:
                return Insn(pc, w, "fmovx", (vn,), (z(rd),), to=True, sf=sf, rd=z(rd), rn=vn)
            return Insn(pc, w, "fmovx", (z(rn),), (vd,), to=False, sf=sf, rd=vd, rn=z(rn))
    if w & 0xffbffc00 == 0x1e204000:
        return Insn(pc, w, "fmov", (vn,), (vd,), d=w >> 22 & 1, rd=vd, rn=vn)
    if w & 0xbfe0fc00 == 0x0e000c00:
        # DUP Vd.T, Rn
        i5 = rm
        if i5 & 15 and not (i5 & 7 == 0 and not q):
            return Insn(pc, w, "dupx", (z(rn),), (vd,), q=q, lg=(i5 & -i5).bit_length() - 1, rd=vd, rn=z(rn))
    return vint.decode(pc, w) or other(pc, w, rd, rn, vd)


def movimm(pc, w, q, vd):
    cmode, op = w >> 12 & 15, w >> 29 & 1
    b = (w >> 16 & 7) << 5 | (w >> 5 & 31)
    if cmode < 8:
        v = (b << (8 * (cmode >> 1))) * 0x100000001
        logic = cmode & 1
    elif cmode < 12:
        v = (b << (8 * (cmode >> 1 & 1))) * 0x0001000100010001
        logic = cmode & 1
    elif cmode < 14:
        v = ((b << 8 | 0xff) if cmode == 12 else (b << 16 | 0xffff)) * 0x100000001
        logic = 0
    elif cmode == 14:
        logic = 0
        if op:
            v = sum(0xff << (8 * i) for i in range(8) if b >> i & 1)
        else:
            v = b * 0x0101010101010101
    else:
        return None
    if op and cmode != 14:
        v = ~v & (1 << 64) - 1
    if logic:
        return Insn(pc, w, "vlogi", (vd,), (vd,), q=q, bic=op, v=v, rd=vd)
    return Insn(pc, w, "vmovi", (), (vd,), q=q, v=v, rd=vd)


def other(pc, w, rd, rn, vd):
    """A word for the FP and AdvSIMD helper. It does not touch memory. uses
    has all registers that it can read."""
    to_x = False
    use = {vd, V0 + rn, V0 + (w >> 16 & 31), V0 + (w >> 16 & 15), V0 + (w >> 10 & 31)}
    if w & 0xbfe08c00 == 0x0e000000:
        use |= {V0 + (rn + k) % 32 for k in range(4)}       # TBL, TBX
    if w >> 24 & 0x7f == 0x1e and w >> 21 & 1:
        k = w >> 10 & 63
        if k == 0:
            # conversions and moves between FP and general registers
            to_x = w >> 16 & 7 in (0, 1, 4, 5, 6)
            use.add(z(rn))
        elif k & 15 == 8:
            return Insn(pc, w, "genv", use, (FLAGS,))       # FCMP, FCMPE
        elif k & 3 == 1:
            return Insn(pc, w, "genv", use | {FLAGS}, (FLAGS,))
        elif k & 3 == 3:
            use.add(FLAGS)
    elif w >> 24 & 0x7f == 0x1e:
        to_x = w >> 16 & 7 in (0, 1)                        # fixed point
        use.add(z(rn))
    elif w & 0x9fe08400 == 0x0e000400:
        op = w >> 11 & 15
        to_x = op in (5, 7)
        if op in (1, 3):
            use.add(z(rn))
    return Insn(pc, w, "genv", use, (z(rd) if to_x else vd,))
