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
        for b in f.order:
            for i in b.ins:
                self.use[i.pc] = bits(i.uses)
                self.defs[i.pc] = bits(i.defs)
        self._dirty()
        self._flags()
        self._live()
        self._pages()
        self._cost()
        self._kinds()

    def step(self, d, i):
        """Dirty registers after word i."""
        if i.op in ("gen", "genv"):
            return d & ~(self.use[i.pc] | self.defs[i.pc])
        return d | self.defs[i.pc]

    def _dirty(self):
        f = self.f
        self.dirty_in = {b.pc: 0 for b in f.order}
        todo = list(f.order)
        while todo:
            b = todo.pop(0)
            d = self.dirty_in[b.pc]
            for i in b.ins:
                d = self.step(d, i)
            d &= ~(1 << FLAGS)          # see _flags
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

    def _flags(self):
        """flags_out: the blocks that can come to an exit or a call before a
        word that sets the flags. New flags go to memory on the edges to them,
        so flags in locals are never newer than memory at the start of a
        block. If they were, each path that joins would have to load flags,
        and each loop would have to carry them."""
        f, self.flags_out = self.f, set()
        through = set()
        for b in f.order:
            out = b.poll
            for i in b.ins:
                if out or FLAGS in i.defs:
                    break
                out = self.may_exit(i)
            else:
                out = out or self.leaves(b)
                through.add(b.pc)
            if out:
                self.flags_out.add(b.pc)
        todo = [b for b in f.order if b.pc in self.flags_out]
        while todo:
            for p in todo.pop().pred:
                if p.pc in through and p.pc not in self.flags_out:
                    self.flags_out.add(p.pc)
                    todo.append(p)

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
            if b.poll:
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
            back = [f.blocks[b.ret]] if b.kind != "svc" and b.ret in f.blocks else []
            for s in b.succ + back:
                q = self.pages_in[s.pc]             # a callee changes no page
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
            need = [s for s in x.succ if not s.poll and s.pc not in self.cost]
            if need:
                stack += need
                continue
            self.cost[x.pc] = len(x.ins) + max([self.cost[s.pc] for s in x.succ if not s.poll], default=0)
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
