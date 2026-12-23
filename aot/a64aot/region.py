# SPDX-License-Identifier: 0BSD
"""Loops of a function, and the regions that become wasm functions.

wasm has no jump into a loop. If one function had an entry in the middle of a
loop, LLVM would send each turn of that loop through a switch. But kwemu must
be able to enter at the word after a call or an SVC, and at a loop that was
interrupted. So such an entry goes to a function of its own:

- The main region has all blocks. Its entries are the start, and blocks that
  are not in a loop or are the header of an outermost loop.
- A loop with other entries gives one more region: the loop without its
  header. A jump to the header or out of the loop goes to an entry of the
  region that has it. The entries of this region are again blocks that are
  not in an inner loop, or are the header of one.

So each region is reducible, and code runs in the main region again as soon
as it comes to the header.
"""

from .cfg import Block

RETURNS = ("bl", "blr")
DEBT = 64               # as in rt.h


class Loop:
    def __init__(self, head, body, parent):
        self.head, self.body, self.parent, self.kids = head, body, parent, []


def edges(b, blocks):
    """Successors, with the way over a call."""
    out = [s.pc for s in b.succ]
    if b.kind in RETURNS and b.ret in blocks:
        out.append(b.ret)
    return out


def postorder(roots, nxt):
    done, post = set(), []
    for r in roots:
        if r in done:
            continue
        done.add(r)
        stack = [(r, iter(nxt(r)))]
        while stack:
            p, it = stack[-1]
            for s in it:
                if s not in done:
                    done.add(s)
                    stack.append((s, iter(nxt(s))))
                    break
            else:
                stack.pop()
                post.append(p)
    return post


def components(pcs, nxt):
    """Strongly connected components (Kosaraju)."""
    back = {p: [] for p in pcs}
    for p in pcs:
        for s in nxt(p):
            back[s].append(p)
    got = set()
    for r in reversed(postorder(pcs, nxt)):
        if r in got:
            continue
        comp, todo = {r}, [r]
        got.add(r)
        while todo:
            for q in back[todo.pop()]:
                if q not in got:
                    got.add(q)
                    comp.add(q)
                    todo.append(q)
        yield comp


class Nest:
    """The loop nest of one function."""

    def __init__(self, f):
        self.f = f
        self.next = {p: edges(b, f.blocks) for p, b in f.blocks.items()}
        roots = [f.start] + sorted(f.want) + sorted(b.ret for b in f.blocks.values() if b.ret in f.blocks)
        self.rpo = {p: n for n, p in enumerate(reversed(postorder([r for r in roots if r in f.blocks], self.next.get)))}
        self.pred = {p: [] for p in self.rpo}
        for p in self.rpo:
            for s in self.next[p]:
                self.pred[s].append(p)
        self.top, self.loops = [], []
        todo = [(None, set(self.rpo))]
        while todo:
            up, body = todo.pop()
            cut = up and up.head

            def nxt(p):
                return [s for s in self.next[p] if s in body and s != cut]
            for c in components(sorted(body, key=self.rpo.get), nxt):
                p = next(iter(c))
                if len(c) == 1 and p not in nxt(p):
                    continue
                heads = [p for p in c if p in f.want or any(q not in c for q in self.pred[p])] or c
                l = Loop(min([p for p in heads if p & 3] or heads, key=self.rpo.get), c, up)
                (up.kids if up else self.top).append(l)
                self.loops.append(l)
                todo.append((l, c))

    def place(self, pc):
        """The loop whose region has pc as an entry; None: the main region."""
        at, kids = None, self.top
        while True:
            l = next((l for l in kids if pc in l.body), None)
            if l is None or l.head == pc:
                return at
            at, kids = l, l.kids

    def quiet(self, l):
        """Whether loop l has a way around without a call."""
        todo, seen = [l.head], set()
        while todo:
            for s in self.f.blocks[todo.pop()].succ:
                if s.pc == l.head:
                    return True
                if s.pc in l.body and s.pc not in seen:
                    seen.add(s.pc)
                    todo.append(s.pc)
        return False


class Region:
    def __init__(self, f, loop):
        self.f, self.loop, self.start, self.tables, self.hubs = f, loop, f.start, f.tables, f.hubs
        self.sym = f"{f.start:x}" + (f"_{loop.head:x}" if loop else "")
        self.entries = []
        self.blocks = {}

    def fill(self, nest, polls):
        """Copy the blocks that the entries reach."""
        f, cut = self.f, self.loop and self.loop.head
        body = self.loop.body if self.loop else f.blocks

        def nxt(p):
            return [s for s in nest.next[p] if s in body and s != cut]
        order = postorder(self.entries, nxt)[::-1]
        self.blocks = B = {}
        for n, p in enumerate(order):
            o, b = f.blocks[p], Block(p)
            b.ins, b.kind, b.rpo, b.ret = o.ins, o.kind, n, o.ret
            b.poll = p in polls
            B[p] = b
        self.order = [B[p] for p in order]
        for b in self.order:
            b.succ = [B[s.pc] for s in f.blocks[b.pc].succ if s.pc in B]
            for s in b.succ:
                s.pred.append(b)
        for n, p in enumerate(self.entries):
            B[p].entry = n
        inner = [l for l in nest.loops if l.head in B and (not self.loop or l is not self.loop and l.body <= self.loop.body)]
        self.loops = {l.head: l.body & B.keys() for l in inner}
        for l in sorted(inner, key=lambda l: -len(l.body)):
            for p in self.loops[l.head]:
                B[p].loop = l.head
        # Entries from which each block can be reached: those that no edge
        # goes to, then those of loops that only kwemu goes into.
        got = {s for b in self.order for s in nxt(b.pc)}
        self.seeds, seen = [], set()
        for p in sorted(self.entries, key=lambda p: p in got):
            if p not in seen:
                self.seeds.append(p)
                seen.update(postorder([p], nxt))

    def out(self, nest):
        """Blocks of the function that the region goes to but does not have."""
        return {s for p in self.blocks for s in nest.next[p] if s not in self.blocks}


def debt(f, pc, polls):
    """Longest way in words from pc to the next poll or call: words that go
    without a poll of their own after a call."""
    cost, stack = {}, [pc]
    while stack:
        p = stack[-1]
        b = f.blocks[p]
        nxt = [s.pc for s in b.succ if s.pc not in polls]
        need = [s for s in nxt if s not in cost]
        if need and p not in cost:
            stack += need
            continue
        stack.pop()
        cost[p] = len(b.ins) + max([cost[s] for s in nxt], default=0)
    return cost[pc]


def split(f, used=None):
    """The regions of f; the main one is the first. used: the entries that
    kwemu needed in a profile run."""
    nest = Nest(f)
    polls = {l.head for l in nest.loops if nest.quiet(l)}
    rets = {b.ret for b in f.blocks.values() if b.ret in f.blocks}
    want = f.want | polls | set(f.hubs.values()) | (rets if used is None else used | {p for p in rets if not nest.place(p)})
    want = [f.start] + sorted(want & f.blocks.keys() - {f.start})
    polls |= f.want
    polls |= {p for p in rets if debt(f, p, polls) > DEBT}
    regions, todo = {None: Region(f, None)}, []

    def enter(pc):
        l = nest.place(pc)
        r = regions.setdefault(l, None) or Region(f, l)
        regions[l] = r
        if pc not in r.entries:
            r.entries.append(pc)
            if r not in todo:
                todo.append(r)
    for pc in want:
        enter(pc)
    while todo:
        r = todo.pop()
        r.fill(nest, polls)
        for pc in sorted(r.out(nest)):
            enter(pc)
    return list(regions.values())
