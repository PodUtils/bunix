# SPDX-License-Identifier: 0BSD
"""Dataflow over the blocks of one region.

need, live, cached, dirty: see the functions below
pages   code pages that were checked on each path to a block (must)
cost    longest way in words from a block to the next poll
Sets of registers are integers with one bit for each register.
"""

from . import abi
from .dec import FLAGS

ALL = (1 << FLAGS + 1) - 1
FLAGLESS = (1 << FLAGS) - 1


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
        self._need()
        self._live()
        self._cached()
        self._pages()
        self._cost()
        self._kinds()

    def may_exit(self, i):
        return i.mem is not None or i.op in ("gen", "genv", "bad")

    def leaves(self, b):
        """Whether an edge of b leaves the region."""
        if b.kind == "br" and any(s.kind == "hub" for s in b.succ):
            return False
        if b.kind in ("bl", "blr", "svc", "ret", "br", "bad", "hub"):
            return True
        n = {"bc": 2, "cbz": 2, "tbz": 2}.get(b.kind, 1)
        want = {b.ins[-1].target, b.end} if n == 2 else {b.ins[-1].target if b.kind == "b" else b.end}
        return len(b.succ) < len(want) or any(s.page != b.page for s in b.succ)

    def _back(self, out, word):
        """Solve a backward problem: {pc: set at the start of the block}."""
        inn = {b.pc: 0 for b in self.f.order}
        todo, queued = list(reversed(self.f.order)), set(inn)
        while todo:
            b = todo.pop(0)
            queued.discard(b.pc)
            v = out(b)
            for s in b.succ:
                v |= inn[s.pc]
            for i in reversed(b.ins):
                v = word(v, i)
            v = word(v, b)
            if v != inn[b.pc]:
                inn[b.pc] = v
                for p in b.pred:
                    if p.pc not in queued:
                        queued.add(p.pc)
                        todo.append(p)
        return inn

    def _need(self):
        """need[pc]: registers that can come to an exit, a call or a poll
        before a word that sets them: memory must get their values."""
        def word(v, i):
            if not hasattr(i, "raw"):
                return ALL if i.poll else v
            return ALL if self.may_exit(i) else v & ~self.defs[i.pc]
        self.need = self._back(lambda b: ALL if self.leaves(b) else 0, word)

    def _live(self):
        """live[pc]: registers that a word of the region reads before it is
        left or calls. Exits do not count."""
        def word(v, i):
            if not hasattr(i, "raw"):
                return v
            if i.op in ("gen", "genv"):         # it reads memory
                return v & ~self.defs[i.pc] | self.use[i.pc] & 1 << FLAGS
            return v & ~self.defs[i.pc] | self.use[i.pc]
        self.live = self._back(lambda b: 0, word)

    def step(self, c, d, i):
        """(cached, dirty) after word i, from the state before it."""
        u, w = self.use[i.pc], self.defs[i.pc]
        if i.op in ("gen", "genv"):
            return c & ~w, d & ~(u | w)
        return c | u | w, d | w

    def _through(self, b):
        c, d = self.cached[b.pc], self.dirty_in[b.pc]
        for i in b.ins:
            c, d = self.step(c, d, i)
        return c, d

    def _cached(self):
        """cached[pc]: registers whose value is in a local at the start of a
        block, on all ways. dirty_in[pc]: those of them that memory does not
        have. Other registers are loaded where a word reads them, so that few
        values are live: V8 puts all of them on its stack at each call.

        Where ways join, a register that is dirty on one way and read later
        is loaded on the others. One that nobody reads goes to memory. The
        header of a loop has the registers that the loop reads."""
        f = self.f
        reads = {h: 0 for h in f.loops}
        for h, body in f.loops.items():
            for p in body:
                for i in f.blocks[p].ins:
                    if i.op not in ("gen", "genv"):
                        reads[h] |= self.use[i.pc]
        self.cached = {b.pc: ALL for b in f.order}
        self.dirty_in = {b.pc: 0 for b in f.order}
        self.out = {}
        calls = {b.ret for b in f.order if b.kind in ("bl", "blr") and b.ret in f.blocks}
        todo, queued = list(f.order), set(self.cached)
        while todo:
            b = todo.pop(0)
            queued.discard(b.pc)
            ways = [self.out[p.pc] for p in b.pred if p.pc in self.out]
            live = self.live[b.pc]
            c, d = ALL, 0
            for x, y in ways:
                c, d = c & x, d | y
            d &= FLAGLESS
            if len(b.pred) + (b.pc in calls) + (b.entry is not None) > 1:
                d &= live
            else:
                d &= live | self.need[b.pc]
            if b.pc in calls or not b.pred:
                c = 0
            c = (c & live | reads.get(b.pc, 0) & live) & FLAGLESS | d
            old = self.cached[b.pc], self.dirty_in[b.pc]
            # Dirty registers only become more, others fewer.
            d |= old[1]
            c = c & old[0] | d
            self.cached[b.pc], self.dirty_in[b.pc] = c, d
            out = self._through(b)
            if self.out.get(b.pc) != out:
                self.out[b.pc] = out
                for s in b.succ:
                    if s.pc not in queued:
                        queued.add(s.pc)
                        todo.append(s)

    def edge(self, b, s, d):
        """(registers to store, registers to load) on the way from b to s,
        with the dirty set d at the end of b."""
        c = self.out[b.pc][0]
        return d & ~self.dirty_in[s.pc] & self.need[s.pc], self.cached[s.pc] & ~c

    def dirty(self, b):
        """Dirty sets before each word of b, and after the last."""
        c, d = self.cached[b.pc], self.dirty_in[b.pc]
        out = [d]
        for i in b.ins:
            c, d = self.step(c, d, i)
            out.append(d)
        return out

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
                # A helper that reads the flags leaves them packed.
                if FLAGS in i.defs or FLAGS in i.uses and i.op in ("gen", "genv"):
                    k = flag_kind(i)
            kind[b.pc] = k
        inn = {b.pc: "top" for b in f.order}
        todo = list(f.order)
        # After a call the flags come from the callee, in their packed form.
        back = {b.ret for b in f.order if b.kind in ("bl", "blr")}
        for b in f.order:
            if b.entry is not None or b.pc in back:
                inn[b.pc] = None if self.live[b.pc] >> FLAGS & 1 else "top"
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
