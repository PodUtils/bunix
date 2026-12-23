# SPDX-License-Identifier: 0BSD
"""Data windows: one TLB check for a group of accesses off one register.

A window is a fact (lo, hi, write) of a register r: the local %h.r is the
host address minus the guest address for all bytes [r + lo, r + hi), or 0 if
the check failed; each access then goes through a helper. Address
translations cannot change while translated code is on the stack, so a window
holds until r changes, also across calls (if r has the same value after it).
"""

from .dec import SP
from .region import RETURNS

SPAN = 1024         # largest window
KEEP = frozenset(range(19, 32))     # registers that a callee gives back


def shift(i):
    """(rd, rn, c) if word i makes rd = rn + c, else None."""
    if i.op == "addi" and i.sf and i.rd is not None:
        return i.rd, i.rn, -i.imm if i.sub else i.imm
    if i.op == "logr" and i.sf and i.opc == 1 and not i.n and i.rn is None and not i.a and i.rd is not None and i.rm is not None:
        return i.rd, i.rm, 0
    return None


def hull(a, b):
    if a is None:
        return b
    if b is None:
        return a
    return min(a[0], b[0]), max(a[1], b[1])


class Windows:
    """For each load and store: plan[pc] = (kind, lo, hi, write) with kind
    "in" (covered), "wide" (check that range) or "one" (check the access: offset, bytes)."""

    def __init__(self, f, flow, on=True):
        self.f, self.flow = f, flow
        self.ahead = {b.pc: {} for b in f.order}
        self.plan, self.facts, self.after = {}, {}, {}
        self.copy = {}      # pc -> (rd, rn): rd takes over the window of rn
        if on:
            self._backward()
            self._forward()
        else:
            for b in f.order:
                self.facts[b.pc], self.after[b.pc] = {}, {}
                for i in b.ins:
                    if i.mem:
                        self.plan[i.pc] = ("one", i.mem[1], i.mem[2], i.mem[3])

    # -- which bytes later words want: reg -> (lo, hi, must-write range or None)

    def back(self, st, i):
        """State before word i from the state after it."""
        wb = i.f.get("wb")
        if i.mem:
            base, off, n, w = i.mem
            c = i.f.get("wbimm", 0) if wb else 0
            if wb:
                if base in st:
                    lo, hi, m = st[base]
                    st[base] = (lo + c, hi + c, m)
            for r in i.defs:
                if r != base or not wb:
                    st.pop(r, None)
            if base is not None and off is not None:
                old = st.get(base)
                new = hull(old, (off, off + n))
                m = old[2] if old else False
                if new[1] - new[0] > SPAN:
                    new = (off, off + n)
                    m = False
                st[base] = (*new, m or w)
            return
        s = shift(i)
        if s:
            rd, rn, c = s
            want = st.pop(rd, None)
            if want:
                lo, hi, m = want
                old = st.get(rn)
                new = hull(old, (lo + c, hi + c))
                if new[1] - new[0] <= SPAN:
                    st[rn] = (*new, m or bool(old and old[2]))
            return
        for r in i.defs:
            st.pop(r, None)

    def _backward(self):
        f = self.f
        for _ in range(4):
            changed = False
            for b in reversed(f.order):
                st = self.out_of(b)
                for i in reversed(b.ins):
                    self.back(st, i)
                if st != self.ahead[b.pc]:
                    self.ahead[b.pc] = st
                    changed = True
            if not changed:
                break

    def out_of(self, b):
        if b.ret in self.f.blocks and b.kind in RETURNS:
            a = self.ahead[b.ret]
            return {r: v for r, v in a.items() if r in KEEP}
        st = {}
        for n, s in enumerate(b.succ):
            for r, v in self.ahead[s.pc].items():
                o = st.get(r)
                if o is None:
                    st[r] = v if n == 0 else (v[0], v[1], False)
                    continue
                h = hull(o, v)
                st[r] = (*h, o[2] and v[2]) if h[1] - h[0] <= SPAN else o
            for r in list(st):
                if r not in self.ahead[s.pc]:
                    st[r] = (st[r][0], st[r][1], False)
        return st

    # -- which bytes are covered: reg -> (lo, hi, write, leaders)

    def fwd(self, st, b, idx, ahead, plan):
        i = b.ins[idx]
        wb = i.f.get("wb")
        if i.mem:
            base, off, n, w = i.mem
            if base is None or off is None:
                plan[i.pc] = ("one", off, n, w)
            else:
                have = st.get(base)
                if have and have[0] <= off and off + n <= have[1] and (have[2] or not w):
                    plan[i.pc] = ("in", have[0], have[1], have[2])
                    self.used |= have[3]
                else:
                    a = ahead[idx].get(base)
                    r = (off, off + n)
                    w2 = w
                    if a:
                        h = hull(r, a)
                        if h[1] - h[0] <= SPAN:
                            r, w2 = h, w or a[2]
                    plan[i.pc] = ("wide", r[0], r[1], w2)
                    st[base] = (*r, w2, frozenset((i.pc,)))
            for r in i.defs:
                if r != base or not wb:
                    st.pop(r, None)
            if wb and base in st:
                c = i.wbimm
                lo, hi, x, l = st[base]
                st[base] = (lo - c, hi - c, x, l)
            return
        s = shift(i)
        if s:
            rd, rn, c = s
            have = st.get(rn)
            self.copy.pop(i.pc, None)
            if have:
                if rd != rn:
                    self.copy[i.pc] = (rd, rn)
                st[rd] = (have[0] - c, have[1] - c, have[2], have[3])
            else:
                st.pop(rd, None)
            return
        for r in i.defs:
            st.pop(r, None)

    def _forward(self):
        f = self.f
        aheads = {}
        for b in f.order:
            st = self.out_of(b)
            lst = [None] * len(b.ins)
            for k in range(len(b.ins) - 1, -1, -1):
                self.back(st, b.ins[k])
                lst[k] = dict(st)
            aheads[b.pc] = lst
        self.used = set()
        inn = {b.pc: None for b in f.order}
        dead = {b.pc: set() for b in f.order}
        count = dict.fromkeys(inn, 0)
        for b in f.order:
            if b.pc in f.seeds:
                inn[b.pc] = {}
        todo = list(f.order)
        while todo:
            b = todo.pop(0)
            if inn[b.pc] is None:
                # not reached yet: wait for a predecessor
                continue
            st = dict(inn[b.pc])
            for k in range(len(b.ins)):
                self.fwd(st, b, k, aheads[b.pc], self.plan)
            self.after[b.pc] = st
            nxt = [(s, st) for s in b.succ]
            if b.ret in f.blocks and b.kind in RETURNS:
                a = self.ahead[b.ret]
                nxt.append((f.blocks[b.ret], {r: v for r, v in st.items() if r in KEEP and r in a}))
            for s, v in nxt:
                self._meet(s, v, inn, dead, count, todo)
        self.facts = {p: v or {} for p, v in inn.items()}
        for b in f.order:
            if b.pc not in self.after:
                st = {}
                for k in range(len(b.ins)):
                    self.fwd(st, b, k, aheads[b.pc], self.plan)
                self.after[b.pc] = st
        # Plans of the last pass are the ones that hold; find used leaders.
        self.used = set()
        for b in f.order:
            st = dict(self.facts[b.pc])
            for k in range(len(b.ins)):
                self.fwd(st, b, k, aheads[b.pc], self.plan)
            self.after[b.pc] = st
        for pc, p in list(self.plan.items()):
            if p[0] == "wide" and pc not in self.used:
                i = self.f_insn(pc)
                self.plan[pc] = ("one", i.mem[1], i.mem[2], i.mem[3])

    def f_insn(self, pc):
        if not hasattr(self, "by_pc"):
            self.by_pc = {i.pc: i for b in self.f.order for i in b.ins}
        return self.by_pc[pc]

    def _meet(self, s, v, inn, dead, count, todo):
        old = inn[s.pc]
        if old is None:
            new = {r: x for r, x in v.items() if r not in dead[s.pc]}
        else:
            new = {}
            for r, o in old.items():
                x = v.get(r)
                if x is None:
                    continue
                lo, hi = max(o[0], x[0]), min(o[1], x[1])
                if lo < hi:
                    y = (lo, hi, o[2] and x[2], o[3] | x[3])
                    if y[:3] != o[:3] and count[s.pc] > 6:
                        dead[s.pc].add(r)
                        continue
                    new[r] = y
        if new != old:
            inn[s.pc] = new
            count[s.pc] += 1
            if s not in todo:
                todo.append(s)


__all__ = ["Windows", "shift", "SP"]
