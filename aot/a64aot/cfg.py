# SPDX-License-Identifier: 0BSD
"""Find functions and their basic blocks."""

import bisect

from .dec import adr_target, decode, Insn, sx

ENDS = {"b", "bl", "bc", "cbz", "tbz", "br", "blr", "ret", "svc", "bad"}
MAX_BLOCK = 128


class Block:
    __slots__ = ("pc", "ins", "succ", "pred", "poll", "entry", "kind", "ret", "rpo", "loop")

    def __init__(self, pc):
        self.pc, self.ins, self.succ, self.pred = pc, [], [], []
        self.poll = False       # check for an interrupt and the budget here
        self.entry = None       # entry number in the region
        self.kind = "fall"      # how the block ends; "hub": see hubs()
        self.ret = None         # pc after a call or SVC that ends the block
        self.rpo = 0
        self.loop = None        # header of the innermost loop

    @property
    def page(self):
        return None if self.pc & 3 else self.pc >> 12

    @property
    def end(self):
        return self.ins[-1].pc + 4


class Func:
    def __init__(self, start, end, name):
        self.start, self.end, self.name = start, end, name
        self.blocks = {}
        self.landing = None
        self.tables = {}        # pc of a BR -> its targets
        self.hubs = {}          # pc of a BR -> its hub
        self.want = {start}     # pcs that need an entry
        self.extra = set()      # targets of a BR whose table we cannot read


class Image:
    """All functions of one ELF file."""

    def __init__(self, elf, smp=False):
        self.smp = smp
        self.max_block = 64 if smp else MAX_BLOCK
        self.elf = elf
        self.cache = {}
        self.funcs = {}
        self.hot = None         # with a profile: the words that ran
        self.used = None        # and the entries that kwemu used
        self._starts()

    def insn(self, pc):
        i = self.cache.get(pc)
        if i is None:
            w = self.elf.u32(pc)
            i = Insn(pc, 0, "bad") if w is None or not self.elf.is_exec(pc) else decode(pc, w)
            # Let the kernel synchronize its code epoch at context changes.
            if self.smp and i.op == "gen" and i.raw >> 24 == 0xd5:
                i = Insn(pc, i.raw, "bad")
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
                    page[w & 31] = adr_target(pc, w)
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

    def weigh(self, prof):
        """How often each word ran."""
        self.used = prof.used(self.elf)
        self.runs = {}
        for start, n in prof.ran(self.elf).items():
            words, pc = [], start
            while self.elf.is_exec(pc):
                words.append(pc)
                if self.insn(pc).op in ENDS or not pc + 4 & 4095:
                    break
                pc += 4
            for pc in words:
                self.runs[pc] = self.runs.get(pc, 0) + n / len(words)
        return self.runs

    def select(self, hot):
        """Find functions and block entries for the selected word addresses."""
        self.hot = hot
        # Each function has its own graph, including a fall-through entry.
        heads = [pc for pc in sorted(self.hot)
                 if pc in self.funcs or pc - 4 not in self.hot or self.insn(pc - 4).op in ENDS]
        out = {}
        for pc in heads:
            f = self.owner(pc)
            if f:
                out.setdefault(f.start, (f, []))[1].append(pc)
        # A block that no other block of the function reaches is the target
        # of a BR, or needs an entry.
        for f, pcs in out.values():
            while True:
                find_blocks(self, f)
                miss = [p for p in pcs if not any(b.pc <= p < b.end for b in f.blocks.values())]
                if not miss:
                    break
                if all(f.tables.values()):
                    f.want.add(miss[0])
                else:
                    f.extra.add(miss[0])
        return [f for f, _ in out.values()]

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
        return f.start <= t < f.end and (img.hot is None or t in img.hot or t == f.start)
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
                f.tables[pc] = jump_table(img, f, pc) or [t for t in sorted(f.extra | landing(img, f)) if inside(t)]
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
                if pc in lead or not inside(pc) or not pc & 4095 or len(b.ins) >= img.max_block:
                    break


def finish(f):
    """The edges between blocks. region.py finds the loops and entries."""
    B = f.blocks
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
    hubs(f)


def hubs(f):
    """An interpreter has a table jump at the end of each handler. With an
    edge from each jump to each handler, the loop would have as many headers
    as handlers. So the jumps with the same table go to one block without
    words, the hub, and only the hub goes to the handlers. Its pc is not a
    multiple of 4; the real pc is in the local %hub."""
    by = {}
    for b in f.blocks.values():
        if b.kind == "br" and len(b.succ) >= 4:
            by.setdefault(tuple(sorted(s.pc for s in b.succ)), []).append(b)
    f.hubs = {}
    for n, bs in enumerate(b for b in by.values() if len(b) > 1):
        h = f.blocks[f.start + 4 * n + 1] = Block(f.start + 4 * n + 1)
        h.kind, h.succ = "hub", bs[0].succ
        for b in bs:
            b.succ = [h]
            f.hubs[b.ins[-1].pc] = h.pc


# ---- jump tables --------------------------------------------------------------------

def landing(img, f):
    """BTI J words of f: only a BR can come there."""
    if f.landing is None:
        f.landing = {p for p in range(f.start, f.end, 4) if img.elf.u32(p) in (0xd503249f, 0xd50324df)}
    return f.landing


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
