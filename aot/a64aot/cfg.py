# SPDX-License-Identifier: 0BSD
"""Find functions, their basic blocks, loops and entry points."""

import bisect

from .dec import decode, Insn, sx

ENDS = {"b", "bl", "bc", "cbz", "tbz", "br", "blr", "ret", "svc", "bad"}
MAX_BLOCK = 128


class Block:
    __slots__ = ("pc", "ins", "succ", "pred", "header", "entry", "kind", "ret", "rpo", "loop")

    def __init__(self, pc):
        self.pc, self.ins, self.succ, self.pred = pc, [], [], []
        self.header = False
        self.entry = None       # entry number
        self.kind = "fall"      # how the block ends
        self.ret = None         # pc after a call or SVC that ends the block
        self.rpo = 0
        self.loop = None

    @property
    def page(self):
        return self.pc >> 12

    @property
    def end(self):
        return self.ins[-1].pc + 4


class Func:
    def __init__(self, start, end, name):
        self.start, self.end, self.name = start, end, name
        self.blocks = {}
        self.order = []
        self.entries = []       # pc of entry number i
        self.tables = {}        # pc of a BR -> its targets
        self.want = {start}     # pcs that need an entry


class Image:
    """All functions of one ELF file."""

    def __init__(self, elf):
        self.elf = elf
        self.cache = {}
        self.funcs = {}
        self._starts()

    def insn(self, pc):
        i = self.cache.get(pc)
        if i is None:
            w = self.elf.u32(pc)
            i = Insn(pc, 0, "bad") if w is None or not self.elf.is_exec(pc) else decode(pc, w)
            self.cache[pc] = i
        return i

    def _starts(self):
        e = self.elf
        ends = {}
        names = {}
        for a, n in e.fdes:
            if e.is_exec(a) and n:
                ends[a] = a + n
        for a, (n, name) in e.syms.items():
            if e.is_exec(a):
                names[a] = name
                if n and a not in ends:
                    ends[a] = a + n
                elif not n:
                    ends.setdefault(a, None)
        if e.is_exec(e.entry):
            ends.setdefault(e.entry, None)
        # Targets of BL outside all of these ranges.
        spans = sorted((a, b) for a, b in ends.items() if b)
        keys = [a for a, _ in spans]

        def inside(t):
            i = bisect.bisect_right(keys, t) - 1
            return i >= 0 and spans[i][0] <= t < spans[i][1]
        def start(t):
            if t & 3 == 0 and e.is_exec(t) and t not in ends and not inside(t):
                ends[t] = None
        for t in e.pointers():
            start(t)
        for lo, hi in e.exec_:
            page = {}
            for pc in range(lo + 3 & ~3, hi - 3, 4):
                w = e.u32(pc)
                if w is None:
                    continue
                if w >> 26 == 0x25:
                    start(pc + sx(w, 26) * 4)
                elif w & 0x9f000000 == 0x90000000:          # ADRP, then ADD
                    page[w & 31] = self.insn(pc).v
                elif w & 0xffc00000 == 0x91000000:
                    if w >> 5 & 31 in page:
                        start(page[w >> 5 & 31] + (w >> 10 & 4095))
                    page.pop(w & 31, None)
        order = sorted(ends)
        for i, a in enumerate(order):
            b = ends[a]
            nxt = order[i + 1] if i + 1 < len(order) else None
            top = next(hi for lo, hi in e.exec_ if lo <= a < hi)
            if b is None:
                b = min(nxt or top, top)
            b = min(b, top)
            if nxt and nxt < b:
                b = nxt
            if b - a >= 4:
                self.funcs[a] = Func(a, b & ~3, names.get(a, f"f_{a:x}"))
        self.keys = sorted(self.funcs)

    def owner(self, pc):
        i = bisect.bisect_right(self.keys, pc) - 1
        if i < 0:
            return None
        f = self.funcs[self.keys[i]]
        return f if f.start <= pc < f.end else None

    def analyze(self, funcs):
        """Find the blocks of funcs. A jump into the middle of a function
        gives that function one more entry."""
        funcs = list(funcs)
        chosen = {f.start for f in funcs}
        for f in funcs:
            find_blocks(self, f)
        again = set()
        for f in funcs:
            for b in f.blocks.values():
                t = b.ins[-1].target
                if t is None or f.start <= t < f.end:
                    continue
                g = self.owner(t)
                if g and g.start in chosen and t not in g.want:
                    g.want.add(t)
                    again.add(g.start)
        for a in again:
            find_blocks(self, self.funcs[a])
        for f in funcs:
            finish(f)


def find_blocks(img, f):
    lead, todo, seen = set(f.want), list(f.want), set()
    f.tables = {}

    def inside(t):
        return f.start <= t < f.end
    while todo:
        pc = todo.pop()
        while inside(pc) and pc not in seen:
            seen.add(pc)
            i = img.insn(pc)
            out = []
            if i.op in ("b", "bc", "cbz", "tbz") and inside(i.target):
                out.append(i.target)
            if i.op in ("bl", "blr", "svc", "bc", "cbz", "tbz") and inside(pc + 4):
                out.append(pc + 4)
            if i.op == "br":
                f.tables[pc] = jump_table(img, f, pc)
                out += f.tables[pc]
            if out:
                lead.update(out)
                todo += out
            if i.op in ENDS:
                break
            pc += 4
    # A block ends at a leader, at a page end and at the size limit.
    f.blocks = {}
    for lp in sorted(lead):
        pc = lp
        while pc in seen and pc not in f.blocks and (pc == lp or pc not in lead):
            b = f.blocks[pc] = Block(pc)
            while True:
                i = img.insn(pc)
                b.ins.append(i)
                pc += 4
                if i.op in ENDS:
                    b.kind = i.op
                    pc = -1
                    break
                if pc in lead or not inside(pc) or not pc & 4095 or len(b.ins) >= MAX_BLOCK:
                    break


def finish(f):
    """Edges, reverse postorder, loop headers and entry numbers."""
    B = f.blocks
    for b in B.values():
        b.succ, b.pred, b.header, b.entry = [], [], False, None
    for b in B.values():
        last, k, nxt = b.ins[-1], b.kind, b.end
        if k == "b":
            t = [last.target]
        elif k in ("bc", "cbz", "tbz"):
            t = [last.target, nxt]
        elif k == "br":
            t = f.tables[last.pc]
        elif k == "fall":
            t = [nxt]
        else:
            t = []
        b.succ = [B[x] for x in dict.fromkeys(t) if x in B]
        b.ret = nxt if k in ("bl", "blr", "svc") else None
    roots = [B[p] for p in sorted(f.want) if p in B]
    roots += [B[b.ret] for b in B.values() if b.ret in B]
    done, active, post = set(), set(), []
    # Depth-first search; an edge to an active block makes a loop header.
    for r in roots:
        if r.pc in done:
            continue
        stack = [(r, iter(r.succ))]
        done.add(r.pc)
        active.add(r.pc)
        while stack:
            b, it = stack[-1]
            for s in it:
                if s.pc in active:
                    s.header = True
                if s.pc not in done:
                    done.add(s.pc)
                    active.add(s.pc)
                    stack.append((s, iter(s.succ)))
                    break
            else:
                stack.pop()
                active.discard(b.pc)
                post.append(b)
    f.order = post[::-1]
    for n, b in enumerate(f.order):
        b.rpo = n
        for s in b.succ:
            s.pred.append(b)
    want = sorted(f.want, key=lambda p: (p != f.start, p))
    ent = [p for p in want if p in B]
    more = {b.ret for b in B.values() if b.ret in B} | {b.pc for b in f.order if b.header}
    ent += sorted(more - set(ent))
    f.entries = ent
    for n, p in enumerate(ent):
        B[p].entry = n
    loops(f)


def loops(f):
    """b.loop: the innermost loop header of each block (natural loops)."""
    body = {}
    for b in f.order:
        for s in b.succ:
            if s.header and s.rpo <= b.rpo:
                got = body.setdefault(s.pc, {s.pc})
                todo = [b]
                while todo:
                    x = todo.pop()
                    if x.pc in got or x.rpo < s.rpo:
                        continue
                    got.add(x.pc)
                    todo += x.pred
    f.loops = body
    for h, got in sorted(body.items(), key=lambda x: -len(x[1])):
        for p in got:
            f.blocks[p].loop = h


# ---- jump tables --------------------------------------------------------------------

def jump_table(img, f, pc):
    """Targets of the BR at pc if it is a table jump that we can read."""
    val, bound, cmp_ = {}, None, None
    # Symbolic values: ("c", n), ("t", table, size, signed),
    # ("s", base, table, size, signed, shift)
    none = (" ",)
    for p in range(max(f.start, pc - 160), pc + 4, 4):
        i = img.insn(p)
        if i.op in ("adr", "movi"):
            val[i.rd] = ("c", i.v)
        elif i.op == "addi" and i.s and i.sub and i.rd is None:
            cmp_ = i.imm
        elif i.op == "bc":
            if i.cond in (8, 9) and cmp_ is not None:
                bound = cmp_ + (1 if i.cond == 8 else 0)
        elif i.op == "addi" and val.get(i.rn, none)[0] == "c" and not i.s:
            val[i.rd] = ("c", val[i.rn][1] + (-i.imm if i.sub else i.imm))
        elif i.op == "ld" and i.idx is not None and val.get(i.base, none)[0] == "c":
            val[i.rt] = ("t", val[i.base][1], i.n, i.sx)
        elif i.op in ("addr", "addx") and not i.sub and not i.s:
            a, b = val.get(i.rn, none), val.get(i.rm, none)
            if a[0] == "c" and b[0] == "t":
                sg = b[3] or (i.op == "addx" and i.o >= 4 and (8 << (i.o & 3)) == b[2] * 8)
                val[i.rd] = ("s", a[1], b[1], b[2], sg, i.a)
            else:
                val.pop(i.rd, None)
        elif i.op == "br":
            v = val.get(i.rn, none)
            if p != pc:
                continue
            if v[0] == "t" and v[2] == 8:
                v = ("s", 0, v[1], 8, 0, 0)
            return read_table(img, f, v, bound) if v[0] == "s" else []
        else:
            for r in i.defs:
                val.pop(r, None)
    return []


def read_table(img, f, v, bound):
    _, base, tab, size, sg, sh = v
    out = []
    for k in range(min(bound or 1024, 4096)):
        raw = img.elf.read(tab + k * size, size)
        if raw is None or len(raw) < size or img.elf.writable(tab):
            break
        t = base + (int.from_bytes(raw, "little", signed=bool(sg)) << sh)
        if t & 3 or not f.start <= t < f.end:
            if bound:
                continue
            break
        out.append(t)
    return list(dict.fromkeys(out))
