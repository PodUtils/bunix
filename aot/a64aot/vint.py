# SPDX-License-Identifier: 0BSD
"""Decode the integer AdvSIMD words that the lifter knows (vlift.py).

Each becomes a record `vi` with a form and an operation k. e: bits of an
element, q: whether the word uses all 128 bits. A word that is not in the
tables goes to a helper of the emulator.
"""

from .dec import Insn, V0, z

SAME = {(0, 6): "sgt", (1, 6): "ugt", (0, 7): "sge", (1, 7): "uge", (0, 12): "smax", (1, 12): "umax", (0, 13): "smin", (1, 13): "umin",
        (0, 14): "sabd", (1, 14): "uabd", (0, 15): "saba", (1, 15): "uaba", (0, 16): "add", (1, 16): "sub", (0, 17): "tst", (1, 17): "eq",
        (0, 18): "mla", (1, 18): "mls", (0, 19): "mul"}
PAIR = {(0, 20): "smax", (1, 20): "umax", (0, 21): "smin", (1, 21): "umin", (0, 23): "add"}
ANY = ("sgt", "ugt", "sge", "uge", "add", "sub", "tst", "eq")          # these have 64-bit elements
WIDE = {0: "add", 1: "add", 2: "sub", 3: "sub", 8: "mla", 10: "mls", 12: "mul"}
MISC = {(0, 8): "sgt", (1, 8): "sge", (0, 9): "eq", (1, 9): "sle", (0, 10): "slt", (0, 11): "abs", (1, 11): "neg"}
SHIFT = {0: "shr", 2: "sra", 10: "shl", 8: "sri"}


def decode(pc, w):
    q, u, size = w >> 30 & 1, w >> 29 & 1, w >> 22 & 3
    rd, rn, rm = V0 + (w & 31), V0 + (w >> 5 & 31), V0 + (w >> 16 & 31)
    e = 8 << size

    def rec(form, k, uses, d=rd, **f):
        f = {"e": e, "q": q, "rm": rm, "lane": None, **f}
        return Insn(pc, w, "vi", uses, (d,), form=form, k=k, u=u, rd=d, rn=rn, **f)
    if w & 0x9f200400 == 0x0e200400 or w & 0xdf200400 == 0x5e200400 and size == 3:
        op, one = w >> 11 & 31, w >> 28 & 1
        if size == 3 and not q and not one:
            return None
        k = SAME.get((u, op))
        if k and (size < 3 or k in ANY):
            return rec("same", k, (rn, rm, rd) if k in ("mla", "mls", "saba", "uaba") else (rn, rm), q=0 if one else q)
        k = PAIR.get((u, op))
        if k and not one and (size < 3 or k == "add"):
            return rec("pair", k, (rn, rm))
        return None
    if w & 0x9f200c00 == 0x0e200000 and size < 3:
        op = w >> 12 & 15
        if op in WIDE:
            return rec("wide", WIDE[op], (rn, rm, rd) if op in (8, 10) else (rn, rm), narrow=op in (1, 3))
        if op in (4, 6):
            return rec("high", "add" if op == 4 else "sub", (rn, rm, rd) if q else (rn, rm))
        return None
    if w & 0x9f000400 == 0x0f000000 and size in (1, 2):
        op, h, l = w >> 12 & 15, w >> 11 & 1, w >> 21 & 1
        lane = h << 2 | l << 1 | (w >> 20 & 1) if size == 1 else h << 1 | l
        m = V0 + (w >> 16 & 15) if size == 1 else rm
        k, form = {(0, 8): "mul", (1, 0): "mla", (1, 4): "mls"}.get((u, op)), "same"
        if not k:
            k, form = {10: "mul", 2: "mla", 6: "mls"}.get(op), "wide"
        return rec(form, k, (rn, m) if k == "mul" else (rn, m, rd), rm=m, lane=lane, narrow=False) if k else None
    if w & 0x9f800400 == 0x0f000400 or w & 0xdf800400 == 0x5f000400:
        one = w >> 28 & 1
        return shift(rec, w, q, u, one, rn, rd)
    if w & 0x9f3e0c00 == 0x0e200800 or w & 0xdf3e0c00 == 0x5e200800 and size == 3:
        op, one = w >> 12 & 31, w >> 28 & 1
        k = MISC.get((u, op))
        if k:
            return rec("misc", k, (rn,), q=0 if one else q) if size < 3 or q or one else None
        if one:
            return None
        if (u, op) == (0, 5) and size == 0:
            return rec("misc", "cnt", (rn,))
        if (u, op) == (1, 5) and size == 0:
            return rec("misc", "not", (rn,))
        if (u, op) in ((0, 0), (1, 0), (0, 1)):
            c = 16 if op else 32 if u else 64
            return rec("rev", c, (rn,)) if e < c else None
        if (u, op) == (0, 18) and size < 3:
            return rec("xtn", 0, (rn, rd) if q else (rn,))
        if op in (2, 6) and size < 3:
            return rec("addlp", op == 6, (rn, rd) if op == 6 else (rn,))
        return None
    if w & 0x9f3e0c00 == 0x0e300800 and (size < 2 or size == 2 and q):
        op = w >> 12 & 31
        k = {(0, 27): "add", (0, 10): "smax", (1, 10): "umax", (0, 26): "smin", (1, 26): "umin", (0, 3): "saddl", (1, 3): "uaddl"}.get((u, op))
        return rec("across", k, (rn,)) if k else None
    if w & 0xfffffc00 == 0x5ef1b800:
        return rec("addpd", 0, (rn,))
    return move(rec, w, q, rn, rm, rd)


def shift(rec, w, q, u, one, rn, rd):
    immh, imm, op = w >> 19 & 15, w >> 16 & 127, w >> 11 & 31
    if not immh:
        return None
    e = 8 << immh.bit_length() - 1
    if e == 64 and not q and not one or one and e < 64:
        return None
    if op in SHIFT and (op != 8 or u):
        k = "sli" if op == 10 and u else SHIFT[op]
        n = imm - e if op == 10 else 2 * e - imm
        return rec("shift", k, (rn, rd) if k in ("sra", "sli", "sri") else (rn,), e=e, n=n, q=0 if one else q)
    if one or e == 64:
        return None
    if op == 16 and not u:
        return rec("shrn", 0, (rn, rd) if q else (rn,), e=e, n=2 * e - imm)
    if op == 20:
        return rec("shll", 0, (rn,), e=e, n=imm - e)
    return None


def move(rec, w, q, rn, rm, rd):
    """Copies between elements and registers, permutations, tables."""
    i4, i5 = w >> 11 & 15, w >> 16 & 31
    if w & 0x9fe08400 == 0x0e000400 or w & 0xffe0fc00 == 0x5e000400:
        if not i5 & 15:
            return None
        lg = (i5 & -i5).bit_length() - 1
        e, n, one = 8 << lg, i5 >> lg + 1, w >> 28 & 1
        if w >> 29 & 1:
            return rec("ins", 0, (rn, rd), e=e, to=n, at=i4 >> lg) if q else None
        x, s = z(rd - V0), z(rn - V0)
        if i4 == 0 and (e < 64 or q):
            return rec("dup", one, (rn,), e=e, at=n)
        if i4 == 3 and q:
            return rec("insx", 0, (s, rd), e=e, to=n, src=s)
        if i4 == 7 and (e == 64) == q and not one:
            return rec("umov", 0, (rn,), x, e=e, at=n)
        if i4 == 5 and e < (64 if q else 32):
            return rec("umov", 1, (rn,), x, e=e, at=n)
        return None
    if w & 0xbf208c00 == 0x0e000800 and w >> 12 & 3 and (q or w >> 22 & 3 < 3):
        return rec("perm", w >> 12 & 7, (rn, rm))
    if w & 0xbfe08400 == 0x2e000000 and (q or i4 < 8):
        return rec("ext", i4, (rn, rm))
    if w & 0xbfe0fc00 == 0x0e000000:
        return rec("tbl", 1, (rn, rm))
    if w & 0xbfe0fc00 == 0x0e002000:
        return rec("tbl", 2, (rn, V0 + (rn - V0 + 1 & 31), rm))
    return None
