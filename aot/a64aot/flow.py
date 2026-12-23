# SPDX-License-Identifier: 0BSD
"""Dataflow over the blocks of one function.

dirty   registers whose value in memory is old (may), before each word
live    registers that the function still needs from memory or a local
pages   code pages that were checked on each path to a block (must)
cost    longest way in words from a block to the next poll
wins    data windows: for a base register, the byte range around its value
        that a check has covered (win.py)
Sets are integers with one bit for each register.
"""

from . import abi
from .dec import FLAGS

CALLS = ("bl", "blr", "svc")


def bits(regs):
    v = 0
    for r in regs:
        v |= 1 << r
    return v


def regs(v):
    out = []
    while v:
        b = v & -v
        out.append(b.bit_length() - 1)
        v ^= b
    return out


class Flow:
    def __init__(self, f):
        self.f = f
        self.use = {}
        self.defs = {}
        # The last word of each block that sets the flags. Its flags go to
        # memory at once: for old flags in locals, each path that joins would
        # have to load flags, and each loop would have to carry them.
        self.flagged = set()
        for b in f.order:
            last = [i.pc for i in b.ins if FLAGS in i.defs]
            self.flagged |= set(last[-1:])
            for i in b.ins:
                self.use[i.pc] = bits(i.uses)
                self.defs[i.pc] = bits(i.defs)
        self._dirty()
        self._live()
        self._pages()
        self._cost()
        self._kinds()

    def step(self, d, i):
        """Dirty registers after word i."""
        if i.op in ("gen", "genv"):
            return d & ~(self.use[i.pc] | self.defs[i.pc])
        d |= self.defs[i.pc]
        return d & ~(1 << FLAGS) if i.pc in self.flagged else d

    def _dirty(self):
        f = self.f
        self.dirty_in = {b.pc: 0 for b in f.order}
        todo = list(f.order)
        while todo:
            b = todo.pop(0)
            d = self.dirty_in[b.pc]
            for i in b.ins:
                d = self.step(d, i)
            for s in b.succ:
                if d & ~self.dirty_in[s.pc]:
                    self.dirty_in[s.pc] |= d
                    if s not in todo:
                        todo.append(s)

    def dirty(self, b):
        """Dirty sets before each word of b, and after the last."""
        d = self.dirty_in[b.pc]
        out = [d]
        for i in b.ins:
            d = self.step(d, i)
            out.append(d)
        return out

    def may_exit(self, i):
        return i.mem is not None or i.op in ("gen", "genv", "bad")

    def leaves(self, b):
        """Whether an edge of b leaves the function."""
        if b.kind in ("bl", "blr", "svc", "ret", "br", "bad"):
            return True
        n = {"bc": 2, "cbz": 2, "tbz": 2}.get(b.kind, 1)
        want = {b.ins[-1].target, b.end} if n == 2 else {b.ins[-1].target if b.kind == "b" else b.end}
        return len(b.succ) < len(want) or any(s.page != b.page for s in b.succ)

    def _live(self):
        f = self.f
        self.live_in = {b.pc: 0 for b in f.order}
        self.live_at = {}
        D = {b.pc: self.dirty(b) for b in f.order}
        todo = list(reversed(f.order))
        while todo:
            b = todo.pop(0)
            v = 0
            for s in b.succ:
                v |= self.live_in[s.pc]
            d = D[b.pc]
            if self.leaves(b):
                v |= d[-1]
            for k in range(len(b.ins) - 1, -1, -1):
                i = b.ins[k]
                self.live_at[i.pc] = v          # after word i
                v = v & ~self.defs[i.pc] | self.use[i.pc]
                if self.may_exit(i):
                    v |= d[k]
            if b.entry is not None:
                v |= d[0]                       # the poll can exit
            if v & ~self.live_in[b.pc]:
                self.live_in[b.pc] |= v
                for p in b.pred:
                    if p not in todo:
                        todo.append(p)

    def _pages(self):
        f = self.f
        top = None
        self.pages_in = {b.pc: top for b in f.order}
        for b in f.order:
            if b.entry is not None:
                self.pages_in[b.pc] = frozenset((b.page,))
        todo = [b for b in f.order if b.entry is not None]
        while todo:
            b = todo.pop(0)
            p = self.pages_in[b.pc]
            for s in b.succ:
                q = self.pages_in[s.pc]
                new = p | {s.page}
                if q is not None:
                    new &= q
                if new != q:
                    self.pages_in[s.pc] = new
                    if s not in todo:
                        todo.append(s)

    def _cost(self):
        self.cost = {}
        for b in reversed(sorted(self.f.order, key=lambda b: b.rpo)):
            self._cost_of(b)

    def _cost_of(self, b):
        """Every cycle has a header, and each header polls."""
        stack = [b]
        while stack:
            x = stack[-1]
            if x.pc in self.cost:
                stack.pop()
                continue
            need = [s for s in x.succ if s.entry is None and s.pc not in self.cost]
            if need:
                stack += need
                continue
            self.cost[x.pc] = len(x.ins) + max([self.cost[s.pc] for s in x.succ if s.entry is None], default=0)
            stack.pop()


    def _kinds(self):
        """The kind of the flags at the start of each block: one for all
        paths, or None."""
        f = self.f
        kind = {}
        for b in f.order:
            k = "in"
            for i in b.ins:
                if FLAGS in i.defs:
                    k = flag_kind(i)
            kind[b.pc] = k
        inn = {b.pc: "top" for b in f.order}
        todo = []
        for b in f.order:
            if b.entry is not None:
                inn[b.pc] = None if self.live_in[b.pc] >> FLAGS & 1 else "top"
                todo.append(b)
        while todo:
            b = todo.pop(0)
            v = inn[b.pc] if kind[b.pc] == "in" else kind[b.pc]
            for s in b.succ:
                o = inn[s.pc]
                new = v if o == "top" else o if v == "top" or v == o else None
                if new != o:
                    inn[s.pc] = new
                    todo.append(s)
        self.kind_in = {p: None if v == "top" else v for p, v in inn.items()}


def flag_kind(i):
    if i.op in ("addi", "addr", "addx"):
        if i.op == "addi" and not i.sub and i.imm:
            return abi.SUB32 + i.sf             # a + c is a - (-c)
        return (abi.SUB32 if i.sub else abi.ADD32) + i.sf
    if i.op in ("logi", "logr"):
        return abi.LOG32 + i.sf
    return None


__all__ = ["Flow", "bits", "regs", "FLAGS"]
