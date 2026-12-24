# SPDX-License-Identifier: 0BSD
"""Calls, returns, and jumps through registers. A guest call is a wasm call
of the callee's function; its return gives the pc to go on at."""

from .flow import FLAGS, bits
from .region import DEBT

LIKELY = ", !prof !10"
RET = "{ i64, i32 }"


class Calls:
    def jump(self, pc):
        """A jump out of the function: a tail call."""
        g = self.known(pc)
        if g is None:
            # Another pack can have a page that this one does not know.
            return self.go_slow("pk_cold" if pc >> 12 in self.m.pages else "pk_go", self.pcv(pc), self.d)
        self.check(pc, self.d)
        self.sync(self.d)
        self.tail(g, self.t("load i32, ptr %n"))

    def check(self, pc, mask):
        """Go on here if the page of pc is valid, else through the runtime."""
        if not self.near(pc):
            ok, bad = self.lab("pg"), self.lab("nopg")
            self.page_check(pc >> 12, ok, bad)
            self.at(bad)
            self.go_slow("pk_go", self.pcv(pc), mask)
            self.at(ok)

    def go_slow(self, fn, pc, mask):
        """A tail call of the runtime, which finds the code at pc."""
        cur = dict(self.cur)
        self.sync(mask)
        e = self.t("and i32 %e, -65536")
        n = self.t("load i32, ptr %n")
        self.i(f"%r{self.nt} = musttail call {RET} @{fn}(ptr %k, ptr %x, i64 {pc}, i32 {n}, i32 {e})")
        self.i(f"ret {RET} %r{self.nt}")
        self.cur = cur          # what this side path loaded stays in it

    def tail(self, g, n):
        e = self.t("and i32 %e, -65536")
        e = self.t(f"or disjoint i32 {e}, {g[1]}")
        self.i(f"%r{self.nt} = musttail call {RET} @{g[0]}(ptr %k, ptr %x, i64 %B, i32 {n}, i32 {e})")
        self.i(f"ret {RET} %r{self.nt}")

    def op_ret(self, i):
        self.leave(self.rx(i.rn), self.d)

    def op_br(self, i):
        ts, pc, hub = self.f.tables.get(i.pc), self.rx(i.rn), self.f.hubs.get(i.pc)
        if hub in self.f.blocks:
            self.i(f"store i64 {pc}, ptr %hub")
            return self.goto(hub)
        if hub:
            self.sync(self.d)
            self.i(f"store i64 {pc}, ptr {self.reg_pc()}, align 8, !tbaa !3")
            return self.tail(self.known(hub), self.t("load i32, ptr %n"))
        self.dispatch(pc, ts)

    def dispatch(self, pc, ts):
        """Go to pc, which is one of ts most of the time."""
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
        self.go_slow("pk_go", pc, self.d)

    def op_bl(self, i):
        g = self.known(i.target)
        ret = i.pc + 4
        self.wx(30, self.pcv(ret))
        self.before_call(ret)
        self.sync(self.d | 1 << 30)
        e = self.t("and i32 %e, -65536")
        e = self.t(f"add i32 {e}, 65536")
        n = self.lend()
        slow = f"call {RET} @pk_go(ptr %k, ptr %x, i64 {self.pcv(i.target)}, i32 {n}, i32 {e})"
        if not g or not self.m.callable(i.target):
            return self.after_call(self.t(slow), ret)
        fast = f"call {RET} @{g[0]}(ptr %k, ptr %x, i64 %B, i32 {n}, i32 {self.t(f'or disjoint i32 {e}, {g[1]}')})"
        if self.near(i.target):
            return self.after_call(self.t(fast), ret)
        ok, bad, both = self.lab("pg"), self.lab("nopg"), self.lab("back")
        self.page_check(i.target >> 12, ok, bad)
        self.at(ok)
        a = self.t(fast)
        self.go(both)
        self.at(bad)
        b = self.t(slow)
        self.go(both)
        self.at(both)
        self.after_call(self.t(f"phi {RET} [ {a}, %{ok} ], [ {b}, %{bad} ]"), ret)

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

    @property
    def call_debt(self):
        # Each SMP return block checks its budget before it executes a word.
        return 0 if self.opt.smp else DEBT

    def lend(self):
        """The budget for a callee: without what after_call can need."""
        return self.t(f"add i32 {self.t('load i32, ptr %n')}, -{self.call_debt}")

    def after_call(self, r, ret):
        """Go on after a call if the callee came back to its return address.
        If not, the callee left to kwemu, or did a longjmp: leave too."""
        t = self.f.blocks.get(ret)
        ok, up = self.lab("ret"), self.lab("up")
        g = self.known(ret)
        to = self.t(f"extractvalue {RET} {r}, 0")
        n = self.t(f"add i32 {self.t(f'extractvalue {RET} {r}, 1')}, {self.call_debt}")
        self.br(self.t(f"icmp eq i64 {to}, {self.pcv(ret)}"), ok, up, LIKELY)
        self.at(up)
        self.ret(to, n)
        self.at(ok)
        self.i(f"store i32 {n}, ptr %n")
        if t is None and g is None:
            return self.go_slow("pk_cold", to, 0)
        if t is None:
            self.check(ret, 0)
            return self.tail(g, self.t("load i32, ptr %n"))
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
            self.go_slow("pk_go", self.pcv(ret), 0)
            self.at(ok)
        self.go(f"b.{ret:x}")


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
