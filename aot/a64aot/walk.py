# SPDX-License-Identifier: 0BSD
"""Choose the loads and stores in loops that use a page cache.

A page cache is a pair of locals for one base register: the guest page of the
last check (%pb, for writes %pw) and its host address distance (%h). The
check `address - %pb <= 4096 - size` needs no load, so the data load does not
wait for a load from the TLB. It pays where the next address is mostly on the
same page: a pointer that moves by a step, or a pointer that a loop keeps.
A page cache holds until the function ends, whatever the register does: no
address translation changes while translated code is on the stack.
"""

from .region import RETURNS


def steps(i, r):
    """Whether word i moves register r by some step."""
    if i.op == "addi":
        return i.rd == r and i.rn == r
    if i.op in ("addr", "addx"):
        return i.rd == r and (i.rn == r or i.rm == r)
    return i.f.get("wb") is not None and i.base == r and r not in (i.f.get("rt"), i.f.get("rt2"))


def follows(i, r):
    """Whether word i loads r from memory that r points to."""
    return i.op in ("ld", "ldp") and i.base == r and i.idx is None and not i.wb


def choose(f, opt):
    """{pc: name} of the accesses that use a page cache; the name is that of
    the cache."""
    out = {}
    if not opt.walk:
        return out
    kind = {}
    for head, body in f.loops.items():
        defs = {}
        for p in body:
            b = f.blocks[p]
            if b.kind in RETURNS:
                for r in range(19):             # a callee can change these
                    defs.setdefault(r, []).append(b.ins[-1])
            for i in b.ins:
                for r in i.defs:
                    if r < 32:
                        defs.setdefault(r, []).append(i)
        kind[head] = defs
    for b in f.order:
        if b.loop is None:
            continue
        defs = kind[b.loop]

        def moves(r):
            return all(steps(i, r) for i in defs.get(r, ()))
        for i in b.ins:
            if not i.mem or i.base is None:
                continue
            r = i.base
            if i.idx is not None:
                if moves(r) and moves(i.idx):
                    out[i.pc] = f"i{r}"
            elif moves(r) or opt.chase and all(steps(k, r) or follows(k, r) for k in defs[r]):
                out[i.pc] = f"{r}"
    return out
