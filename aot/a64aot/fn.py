# SPDX-License-Identifier: 0BSD
"""Translate one guest function to one LLVM function.

{ i64, i32 } f(ptr k, ptr x, i64 B, i32 n, i32 e)
  k  pack.State; x kw_regs; B address of the image; n words until the next
  poll; e nesting depth << 16 | entry number. Returns the pc to go on at,
  or 1 with k.code set for an exit to kwemu; and the rest of n.
Registers live in locals. Memory has their exact values at each call,
return and exit.
"""

from . import abi
from .flow import Flow, bits, regs, FLAGS
from .region import DEBT
from .walk import choose
from .win import Windows
from .ints import Ints
from .mem import Mem, NOPAGE
from .vec import Vec
from .vlift import Lift

LIKELY = ", !prof !10"
UNLIKELY = ", !prof !11"
RET = "{ i64, i32 }"


class Fn(Ints, Mem, Vec, Lift):
    def __init__(self, mod, f):
        self.m, self.f, self.opt = mod, f, mod.opt
        self.flow = Flow(f)
        self.win = Windows(f, self.flow, mod.opt.windows)
        self.o = []
        self.nt = self.nl = 0
        self.funnels = {}
        self.cur = {}
        self.winregs = set()
        self.caches_at = choose(f, mod.opt)
        self.caches = set(self.caches_at.values())

    # ---- text ----------------------------------------------------------------------

    def t(self, s):
        self.nt += 1
        self.o.append(f"  %t{self.nt} = {s}")
        return f"%t{self.nt}"

    def i(self, s):
        self.o.append("  " + s)

    def lab(self, hint="l"):
        self.nl += 1
        return f"{hint}.{self.nl}"

    def at(self, label):
        self.o.append(f"{label}:")

    def br(self, cond, a, b, prof=""):
        self.i(f"br i1 {cond}, label %{a}, label %{b}{prof}")

    def go(self, label):
        self.i(f"br label %{label}")

    # ---- registers -----------------------------------------------------------------

    def ty(self, r):
        return "<2 x i64>" if 32 <= r < 64 else "i64"

    def slot(self, r):
        return f"%v.{r - 32}" if 32 <= r < 64 else f"%x.{r}"

    def reg_ptr(self, r):
        off = abi.V + 16 * (r - 32) if 32 <= r < 64 else abi.SP if r == 31 else 8 * r
        return self.t(f"getelementptr inbounds nuw i8, ptr %x, i32 {off}")

    def rx(self, r):
        """The 64-bit value of X register r (None: 0)."""
        if r is None:
            return "0"
        v = self.cur.get(r)
        if v is None:
            v = self.cur[r] = self.t(f"load {self.ty(r)}, ptr {self.slot(r)}")
        return v

    def rw(self, r):
        return "0" if r is None else self.t(f"trunc i64 {self.rx(r)} to i32")

    def r(self, r, sf):
        return self.rx(r) if sf else self.rw(r)

    def wx(self, r, v):
        if r is None:
            return
        self.i(f"store {self.ty(r)} {v}, ptr {self.slot(r)}")
        self.cur[r] = v

    def ww(self, r, v):
        if r is not None:
            self.wx(r, self.t(f"zext i32 {v} to i64"))

    def w(self, r, v, sf):
        self.wx(r, v) if sf else self.ww(r, v)

    def fetch(self, mask):
        """Load registers from kw_regs."""
        for r in regs(mask):
            if r == FLAGS:
                v = self.t("call i32 @pk_flags(ptr %k, ptr %x)")
                self.set_flags(abi.PACKED, self.t(f"zext i32 {v} to i64"), "0")
                continue
            p = self.reg_ptr(r)
            self.wx(r, self.t(f"load {self.ty(r)}, ptr {p}, align 8, !tbaa !3"))

    def sync(self, mask):
        """Store registers to kw_regs."""
        for r in regs(mask):
            if r == FLAGS:
                for n, ty, off in (("fk", "i32", abi.FK), ("fa", "i64", abi.FA), ("fb", "i64", abi.FB)):
                    v = self.t(f"load {ty}, ptr %{n}")
                    p = self.t(f"getelementptr inbounds nuw i8, ptr %k, i32 {off}")
                    self.i(f"store {ty} {v}, ptr {p}, align 8, !tbaa !4")
                continue
            v = self.rx(r)
            p = self.reg_ptr(r)
            self.i(f"store {self.ty(r)} {v}, ptr {p}, align 8, !tbaa !3")

    def kp(self, off):
        return self.t(f"getelementptr inbounds nuw i8, ptr %k, i32 {off}")

    def pcv(self, pc):
        return self.t(f"add i64 %B, {pc}")

    # ---- exits ---------------------------------------------------------------------

    def funnel(self, mask, coded=False):
        """The block that stores registers and leaves with %xc. The current
        SSA values do not reach it: it reads the locals."""
        key = (mask, coded)
        if key not in self.funnels:
            self.funnels[key] = f"exit.{len(self.funnels)}"
        return self.funnels[key]

    def exit(self, pc, back, mask, coded=False):
        """Leave to kwemu at pc, `back` words before the end of the block."""
        self.i(f"store i32 {(pc - self.f.start) // 4 << 8 | back}, ptr %xc")
        self.go(self.funnel(mask, coded))

    def emit_funnels(self):
        for (mask, coded), name in self.funnels.items():
            self.at(name)
            self.cur = {}
            self.sync(mask)
            c = self.t("load i32, ptr %xc")
            w = self.t(f"lshr i32 {c}, 8")
            w = self.t(f"zext i32 {w} to i64")
            w = self.t(f"shl i64 {w}, 2")
            pc = self.t(f"add i64 {self.pcv(self.f.start)}, {w}")
            back = self.t(f"and i32 {c}, 255")
            n = self.t(f"add i32 {self.t('load i32, ptr %n')}, {back}")
            p = self.t(f"getelementptr inbounds nuw i8, ptr %x, i32 {abi.PC}")
            self.i(f"store i64 {pc}, ptr {p}, align 8, !tbaa !3")
            if not coded:
                self.i(f"store i32 {abi.EXIT_INTERP}, ptr {self.kp(abi.CODE)}, align 4, !tbaa !4")
            self.ret("1", n)

    def leave(self, pc, mask):
        """Return pc to the caller."""
        cur = dict(self.cur)
        self.sync(mask)
        self.ret(pc, self.t("load i32, ptr %n"))
        self.cur = cur          # what this side path loaded stays in it

    def ret(self, pc, n):
        v = self.t(f"insertvalue {RET} poison, i64 {pc}, 0")
        self.i(f"ret {RET} {self.t(f'insertvalue {RET} {v}, i32 {n}, 1')}")

    # ---- function ------------------------------------------------------------------

    def emit(self):
        f = self.f
        for b in f.order:
            self.block(b)
        body, self.o = self.o, []
        self.entries()
        ents, self.o = self.o, []
        self.emit_funnels()
        tail, self.o = self.o, []
        used = {r for b in f.order for i in b.ins for r in i.uses | i.defs if r != FLAGS}
        head = [f"define hidden {RET} @{f.sym}(ptr noalias nonnull %k, ptr noalias nonnull %x, i64 %B, i32 %n0, i32 %e) #0 {{",
                "start:", "  %n = alloca i32", "  %xc = alloca i32", "  %fk = alloca i32", "  %fa = alloca i64", "  %fb = alloca i64"]
        head += [f"  {self.slot(r)} = alloca {self.ty(r)}" for r in sorted(used)]
        head += [f"  %h.{r} = alloca i32" for r in sorted(self.winregs)]
        for c in sorted(self.caches):
            head.append(f"  %ph.{c} = alloca i32")
            head += [f"  %{p}.{c} = alloca i64\n  store i64 {NOPAGE}, ptr %{p}.{c}" for p in ("pb", "pw")]
        head += ["  store i32 %n0, ptr %n"]
        return "\n".join(head + ents + body + tail + ["}", ""])

    def entries(self):
        f = self.f
        if len(f.entries) > 1:
            self.i("%en = and i32 %e, 65535")
            rest = self.lab("rest")
            self.br(self.t("icmp eq i32 %en, 0"), "ent.0", rest, LIKELY)
            self.at(rest)
            # Without the asm, LLVM would put entry 0 back into the switch.
            self.i('%en1 = call i32 asm "", "=r,0"(i32 %en)')
            self.i("switch i32 %en1, label %ent.0 [" +
                   " ".join(f"i32 {n}, label %ent.{n}" for n in range(1, len(f.entries))) + "]")
        else:
            self.go("ent.0")
        for n, pc in enumerate(f.entries):
            self.at(f"ent.{n}")
            self.cur = {}
            b = f.blocks[pc]
            facts = self.win.facts[pc]
            if pc == f.start and any(x.kind in ("bl", "blr") for x in f.order):
                deep = self.t(f"icmp ugt i32 %e, {abi.DEPTH << 16}")
                a, c = self.lab("deep"), self.lab("ok")
                self.br(deep, a, c, UNLIKELY)
                self.at(a)
                self.leave(self.pcv(pc), 0)
                self.at(c)
            if not b.poll:
                # Another region came here; its poll did not count these words.
                self.poll(b, 0)
            self.fetch(self.flow.cached[pc] | bits(facts) | self.flow.live[pc] & 1 << FLAGS)
            for r, (lo, hi, w, _) in facts.items():
                self.window_call(r, self.rx(r), lo, hi, w)
            self.go(f"b.{pc:x}")

    def block(self, b):
        self.b = b
        self.at(f"b.{b.pc:x}")
        self.cur = {}
        dirty = self.flow.dirty(b)
        if b.poll:
            self.poll(b, dirty[0])
        n = self.t("load i32, ptr %n")
        self.i(f"store i32 {self.t(f'add i32 {n}, -{len(b.ins)}')}, ptr %n")
        self.flag, have = None, self.flow.cached[b.pc]
        for k, i in enumerate(b.ins):
            self.ins, self.k, self.d = i, k, dirty[k]
            self.back = len(b.ins) - k
            if i.op not in ("gen", "genv"):
                u = self.flow.use[i.pc] & ~(1 << FLAGS)
                self.fetch(u & ~have)
            have = self.flow.step(have, 0, i)[0]
            getattr(self, "op_" + i.op)(i)
            if i.pc in self.win.copy:
                rd, rn = self.win.copy[i.pc]
                self.keep_h(rd, rn)
        self.d = dirty[-1]
        if b.kind == "fall":
            self.goto(b.end)

    def poll(self, b, mask):
        m = self.flow.cost[b.pc]
        n = self.t("load i32, ptr %n")
        low = self.t(f"icmp slt i32 {n}, {m}")
        a, c, x = self.lab("poll"), self.lab("go"), self.lab("stop")
        self.br(low, a, c, UNLIKELY)
        self.at(a)
        v = self.t(f"call i32 @pk_poll(ptr %k, i32 {n}, i32 {m})")
        self.i(f"store i32 {v}, ptr %n")
        self.br(self.t(f"icmp slt i32 {v}, 0"), x, c, UNLIKELY)
        self.at(x)
        self.i(f"store i32 {n}, ptr %n")
        self.exit(b.pc, 0, mask, True)
        self.at(c)

    # ---- control flow --------------------------------------------------------------

    def goto(self, pc):
        """Go to a word of this or another function."""
        t = self.f.blocks.get(pc)
        if t is None:
            return self.jump(pc)
        put, get = self.flow.edge(self.b, t, self.d)
        self.sync(put)
        self.fetch(get)
        if t.page not in self.flow.pages_in[self.b.pc] and t.page != self.b.page:
            ok, bad = self.lab("pg"), self.lab("nopg")
            self.page_check(t.page, ok, bad)
            self.at(bad)
            self.leave(self.pcv(pc), self.d)
            self.at(ok)
        self.go(f"b.{pc:x}")

    def page_check(self, page, ok, bad):
        pid = self.m.page_id(page)
        v = self.t(f"load i64, ptr {self.kp(abi.VALID + 8 * pid)}, align 8, !tbaa !4")
        want = self.t("add i64 %B, 1")
        self.br(self.t(f"icmp eq i64 {v}, {want}"), ok, bad, LIKELY)

    def known(self, pc):
        """(symbol, entry number) of a word that starts translated code."""
        return self.m.where.get(pc)

    def near(self, pc):
        """Whether pc is on a page that this block has checked."""
        return pc >> 12 == self.b.page or pc >> 12 in self.flow.pages_in[self.b.pc]

    def jump(self, pc):
        """A jump out of the function: a tail call."""
        g = self.known(pc)
        if g is None:
            return self.leave(self.pcv(pc), self.d)
        if not self.near(pc):
            ok, bad = self.lab("pg"), self.lab("nopg")
            self.page_check(pc >> 12, ok, bad)
            self.at(bad)
            self.leave(self.pcv(pc), self.d)
            self.at(ok)
        self.sync(self.d)
        self.tail(g, self.t("load i32, ptr %n"))

    def tail(self, g, n):
        e = self.t("and i32 %e, -65536")
        e = self.t(f"or disjoint i32 {e}, {g[1]}")
        self.i(f"%r{self.nt} = musttail call {RET} @{g[0]}(ptr %k, ptr %x, i64 %B, i32 {n}, i32 {e})")
        self.i(f"ret {RET} %r{self.nt}")

    def cond_goto(self, c, i):
        a, z = self.lab("tk"), self.lab("nt")
        self.br(c, a, z)
        cur = dict(self.cur)
        self.at(a)
        self.goto(i.target)
        self.cur = cur
        self.at(z)
        self.goto(i.pc + 4)

    def op_b(self, i):
        self.goto(i.target)

    def op_bc(self, i):
        self.cond_goto(self.cond(i.cond), i)

    def op_cbz(self, i):
        v = self.r(i.rt, i.sf)
        self.cond_goto(self.t(f"icmp {'ne' if i.nz else 'eq'} {'i64' if i.sf else 'i32'} {v}, 0"), i)

    def op_tbz(self, i):
        v = self.t(f"and i64 {self.rx(i.rt)}, {1 << i.bit}")
        self.cond_goto(self.t(f"icmp {'ne' if i.nz else 'eq'} i64 {v}, 0"), i)

    def op_ret(self, i):
        self.leave(self.rx(i.rn), self.d)

    def op_br(self, i):
        ts = self.f.tables.get(i.pc)
        pc = self.rx(i.rn)
        if ts:
            # A switch on the pc would become a tree of compares: hash it to
            # a dense index first, and compare once in each case.
            s1, s2, size = spread([t >> 2 for t in ts])
            d = self.t(f"sub i64 {pc}, %B")
            v = self.t(f"trunc i64 {self.t(f'lshr i64 {d}, 2')} to i32")
            h = self.t(f"xor i32 {self.t(f'lshr i32 {v}, {s1}')}, {self.t(f'lshr i32 {v}, {s2}')}")
            h = self.t(f"and i32 {h}, {size - 1}")
            out = self.lab("other")
            labs = [(t, self.lab("case")) for t in ts]
            self.i(f"switch i32 {h}, label %{out} [" +
                   " ".join(f"i32 {mix(t >> 2, s1, s2, size)}, label %{x}" for t, x in labs) + "]")
            cur = dict(self.cur)
            for t, x in labs:
                self.at(x)
                self.cur = dict(cur)
                ok = self.lab("hit")
                self.br(self.t(f"icmp eq i64 {d}, {t}"), ok, out, LIKELY)
                self.at(ok)
                self.goto(t)
            self.at(out)
            self.cur = cur
        self.sync(self.d)
        e = self.t("and i32 %e, -65536")
        n = self.t("load i32, ptr %n")
        self.i(f"%r{self.nt} = musttail call {RET} @pk_go(ptr %k, ptr %x, i64 {pc}, i32 {n}, i32 {e})")
        self.i(f"ret {RET} %r{self.nt}")

    def op_bl(self, i):
        g = self.known(i.target)
        ret = i.pc + 4
        self.wx(30, self.pcv(ret))
        self.before_call(ret)
        d = self.d | 1 << 30
        if g and not self.near(i.target):
            ok, bad = self.lab("pg"), self.lab("nopg")
            self.page_check(i.target >> 12, ok, bad)
            self.at(bad)
            self.leave(self.pcv(i.target), d)
            self.at(ok)
        self.sync(d)
        e = self.t("and i32 %e, -65536")
        e = self.t(f"add i32 {e}, {(1 << 16) + (g[1] if g else 0)}")
        n = self.lend()
        if g:
            r = self.t(f"call {RET} @{g[0]}(ptr %k, ptr %x, i64 %B, i32 {n}, i32 {e})")
        else:
            r = self.t(f"call {RET} @pk_go(ptr %k, ptr %x, i64 {self.pcv(i.target)}, i32 {n}, i32 {e})")
        self.after_call(r, ret)

    def op_blr(self, i):
        ret = i.pc + 4
        pc = self.rx(i.rn)
        self.wx(30, self.pcv(ret))
        self.before_call(ret)
        self.sync(self.d | 1 << 30)
        e = self.t("and i32 %e, -65536")
        e = self.t(f"add i32 {e}, 65536")
        n = self.lend()
        self.after_call(self.t(f"call {RET} @pk_go(ptr %k, ptr %x, i64 {pc}, i32 {n}, i32 {e})"), ret)

    def before_call(self, ret):
        """after_call compares the registers that have windows."""
        self.fetch(bits(self.win.facts.get(ret, ())) & ~self.flow.out[self.b.pc][0])

    def lend(self):
        """The budget for a callee: without what after_call can need."""
        return self.t(f"add i32 {self.t('load i32, ptr %n')}, -{DEBT}")

    def after_call(self, r, ret):
        """Go on after a call if the callee came back to its return address.
        If not, the callee left to kwemu, or did a longjmp: leave too."""
        t = self.f.blocks.get(ret)
        ok, up = self.lab("ret"), self.lab("up")
        g = self.known(ret)
        to = self.t(f"extractvalue {RET} {r}, 0")
        n = self.t(f"add i32 {self.t(f'extractvalue {RET} {r}, 1')}, {DEBT}")
        if t is None and g is None:
            return self.ret(to, n)
        self.br(self.t(f"icmp eq i64 {to}, {self.pcv(ret)}"), ok, up, LIKELY)
        self.at(up)
        self.ret(to, n)
        self.at(ok)
        if t is None:
            return self.tail(g, n)
        self.i(f"store i32 {n}, ptr %n")
        facts = self.win.facts[ret]
        old = {q: self.rx(q) for q in facts}
        self.cur = {}
        self.fetch(self.flow.cached[ret] | bits(facts) | self.flow.live[ret] & 1 << FLAGS)
        for q in facts:
            same = self.t(f"icmp eq i64 {self.rx(q)}, {old[q]}")
            self.keep_h(q, q, same)
        if t.page not in self.flow.pages_in[self.b.pc] and t.page != self.b.page:
            ok, bad = self.lab("pg"), self.lab("nopg")
            self.page_check(t.page, ok, bad)
            self.at(bad)
            self.leave(self.pcv(ret), 0)
            self.at(ok)
        self.go(f"b.{ret:x}")

    def op_svc(self, i):
        self.sync(self.d)
        self.i(f"store i64 {self.pcv(i.pc + 4)}, ptr {self.reg_pc()}, align 8, !tbaa !3")
        self.i(f"store i32 {abi.EXIT_SYSCALL}, ptr {self.kp(abi.CODE)}, align 4, !tbaa !4")
        self.ret("1", self.t("load i32, ptr %n"))

    def reg_pc(self):
        return self.t(f"getelementptr inbounds nuw i8, ptr %x, i32 {abi.PC}")

    def op_bad(self, i):
        self.exit(i.pc, self.back, self.d)

    def keep_h(self, rd, rn, same=None):
        """Copy the window of rn to rd, or none if `same` is false."""
        h = self.get_h(rn)
        self.set_h(rd, self.t(f"select i1 {same}, i32 {h}, i32 0") if same else h)

    # ---- helpers of the emulator ---------------------------------------------------

    def op_gen(self, i, fn="pk_gen"):
        fl = self.flow
        touch, defs = fl.use[i.pc] | fl.defs[i.pc], fl.defs[i.pc]
        if touch >> FLAGS & 1 or i.op == "gen":
            # The helper reads and writes regs.nzcv.
            if self.d >> FLAGS & 1 and touch >> FLAGS & 1:
                v = self.t(f"trunc i64 {self.packed()} to i32")
                p = self.t(f"getelementptr inbounds nuw i8, ptr %x, i32 {abi.NZCV}")
                self.i(f"store i32 {v}, ptr {p}, align 8, !tbaa !3")
                self.i(f"store i32 0, ptr {self.kp(abi.FK)}, align 8, !tbaa !4")
            elif touch >> FLAGS & 1:
                self.i("call i32 @pk_flags(ptr %k, ptr %x)")
        self.sync(self.d & touch & ~(1 << FLAGS))
        r = self.t(f"call i32 @{fn}(ptr %k, ptr %x, i32 {i.raw}, i64 {self.pcv(i.pc)})")
        ok, bad = self.lab("ok"), self.lab("trap")
        self.br(self.t(f"icmp eq i32 {r}, 0"), ok, bad, LIKELY)
        left = self.d & ~touch
        self.at(bad)
        if i.op == "gen":
            end, not_ = self.lab("end"), self.lab("not")
            self.br(self.t(f"icmp eq i32 {r}, 2"), end, not_)
            self.at(end)
            cur = dict(self.cur)
            n = self.t("load i32, ptr %n")
            n = self.t(f"add i32 {n}, {self.back - 1}")
            self.i(f"store i32 {n}, ptr %n")
            self.leave(self.pcv(i.pc + 4), left)
            self.cur = cur
            self.at(not_)
        self.exit(i.pc, self.back, left)
        self.at(ok)
        for q in regs(defs):
            self.cur.pop(q, None)
        # The next word that reads a register loads it; flags are loaded here.
        if defs >> FLAGS & 1 and self.flags_read():
            self.fetch(1 << FLAGS)

    def flags_read(self):
        """Whether something reads the flags that this word sets."""
        for i in self.b.ins[self.k + 1:]:
            if FLAGS in i.uses or FLAGS in i.defs:
                return FLAGS in i.uses
        return any(self.flow.live[s.pc] >> FLAGS & 1 for s in self.b.succ)

    def op_genv(self, i):
        self.op_gen(i, "pk_genv")


def mix(v, s1, s2, size):
    return (v >> s1 ^ v >> s2) & size - 1


def spread(vs):
    """Shifts and a size so that mix() is different for all of vs."""
    size = 1 << (len(vs) - 1).bit_length()
    while True:
        for s2 in range(24, 0, -1):
            for s1 in range(0, 12):
                if len({mix(v, s1, s2, size) for v in vs}) == len(vs):
                    return s1, s2, size
        size *= 2


__all__ = ["Fn"]
