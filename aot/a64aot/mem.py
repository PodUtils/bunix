# SPDX-License-Identifier: 0BSD
"""Lift loads and stores, with the data-TLB checks.

The fast way uses a host address from a window (win.py) or from a probe of
the TLB in place. The slow way calls a helper for the whole access: it fills
the TLB, and does an access that crosses a page end in parts. If the helper
gives up (a fault, a store to a page with code), the function leaves to kwemu
before the word has any effect.
"""

from . import abi

LIKELY = ", !prof !10"
UNLIKELY = ", !prof !11"


class Mem:
    # ---- checks --------------------------------------------------------------------

    def probe(self, va, n, write, hit, miss):
        """Branch to hit if one TLB entry covers va..va+n-1. Returns the low
        half of host - guest; it is valid at hit."""
        idx = self.t(f"trunc i64 {self.t(f'lshr i64 {va}, 8')} to i32")
        idx = self.t(f"and i32 {idx}, {(abi.TLB_N - 1) << 4}")
        e = self.t(f"getelementptr inbounds nuw i8, ptr %k, i32 {idx}")
        base = abi.TLB_W if write else abi.TLB_R
        tag = self.t(f"load i64, ptr {self.gep(e, base)}, align 8, !tbaa !5")
        last = self.t(f"add i64 {va}, {n - 1}") if n > 1 else va
        c = self.t(f"icmp eq i64 {tag}, {self.t(f'lshr i64 {last}, 12')}")
        self.br(c, hit, miss, LIKELY)
        return e, base + 8

    def gep(self, p, off):
        return self.t(f"getelementptr inbounds nuw i8, ptr {p}, i32 {off}")

    def window(self, r, base, lo, hi, write, fast=None, slow=None):
        """Check [base + lo, base + hi) and set %h.r."""
        self.winregs.add(r)
        va = self.t(f"add i64 {base}, {lo}") if lo else base
        hit, miss = self.lab("hit"), self.lab("miss")
        done = fast or self.lab("win")
        e, off = self.probe(va, hi - lo, write, hit, miss)
        self.at(hit)
        self.i(f"store i32 {self.t(f'load i32, ptr {self.gep(e, off)}, align 8, !tbaa !5')}, ptr %h.{r}")
        self.go(done)
        self.at(miss)
        h = self.t(f"call i32 @pk_win(ptr %k, i64 {va}, i32 {hi - lo | (0x10000 if write else 0)})")
        self.i(f"store i32 {h}, ptr %h.{r}")
        if fast:
            self.br(self.t(f"icmp ne i32 {h}, 0"), fast, slow, LIKELY)
        else:
            self.go(done)
            self.at(done)

    def reach(self, i):
        """Emit the check for word i. The builder then stands in the fast
        block. Returns (host pointer, guest address, slow label)."""
        kind, lo, hi, w2 = self.win.plan[i.pc]
        _, off, n, w = i.mem
        off = off or 0
        fast, slow = self.lab("fast"), self.lab("slow")
        if i.base is None:
            base = self.pcv(i.abs)
        else:
            base = self.rx(i.base)
            if i.idx is not None:
                base = self.t(f"add i64 {base}, {self.extended(i.idx, i.ext, i.amt)}")
        va = self.t(f"add i64 {base}, {off}") if off else base
        if kind == "in":
            self.winregs.add(i.base)
            h = self.t(f"load i32, ptr %h.{i.base}")
            self.br(self.t(f"icmp ne i32 {h}, 0"), fast, slow, LIKELY)
            self.at(fast)
        elif kind == "wide":
            self.window(i.base, base, lo, hi, w2, fast, slow)
            self.at(fast)
            h = self.t(f"load i32, ptr %h.{i.base}")
        else:
            e, o = self.probe(va, n, w, fast, slow)
            self.at(fast)
            h = self.t(f"load i32, ptr {self.gep(e, o)}, align 8, !tbaa !5")
        host = self.t(f"add i32 {self.t(f'trunc i64 {base} to i32')}, {h}")
        if off < 0:
            host, off = self.t(f"add i32 {host}, {off}"), 0
        p = self.t(f"inttoptr i32 {host} to ptr")
        return (self.gep(p, off) if off else p), va, slow

    def failed(self, ok, i):
        """After a slow access: leave if ok is 0."""
        good, bad = self.lab("done"), self.lab("fault")
        self.br(self.t(f"icmp ne i32 {ok}, 0"), good, bad, LIKELY)
        self.at(bad)
        self.exit(i.pc, self.back, self.d)
        self.at(good)

    def load(self, i, parts):
        """Load [(offset, type)] of word i's access; returns the values."""
        p, va, slow = self.reach(i)
        fast_out, join, out = self.lab("ld"), self.lab("join"), []
        a = [self.load1(p, o, ty) for o, ty in parts]
        self.go(fast_out)
        self.at(fast_out)
        self.go(join)
        self.at(slow)
        q = self.t(f"call i32 @pk_ld(ptr %k, i64 {va}, i32 {i.mem[2]})")
        self.failed(q, i)
        q = self.t(f"inttoptr i32 {q} to ptr")
        b = [self.load1(q, o, ty) for o, ty in parts]
        slow_out = self.lab("ld")
        self.go(slow_out)
        self.at(slow_out)
        self.go(join)
        self.at(join)
        for (_, ty), v, u in zip(parts, a, b):
            out.append(self.t(f"phi {ty} [ {v}, %{fast_out} ], [ {u}, %{slow_out} ]"))
        return out

    def load1(self, p, off, ty):
        return self.t(f"load {ty}, ptr {self.gep(p, off) if off else p}, align 1, !tbaa !2")

    def store(self, i, parts):
        """Store [(offset, type, value)] as one access."""
        n = i.mem[2]
        p, va, slow = self.reach(i)
        join = self.lab("join")
        for o, ty, v in parts:
            self.i(f"store {ty} {v}, ptr {self.gep(p, o) if o else p}, align 1, !tbaa !2")
        self.go(join)
        self.at(slow)
        w = self.words(parts, n)
        if n <= 16:
            q = self.t(f"call i32 @pk_st(ptr %k, i64 {va}, i32 {n}, i64 {w[0]}, i64 {w[1]})")
        else:
            q = self.t(f"call i32 @pk_st32(ptr %k, i64 {va}, i64 {w[0]}, i64 {w[1]}, i64 {w[2]}, i64 {w[3]})")
        self.failed(q, i)
        self.go(join)
        self.at(join)

    def words(self, parts, n):
        """The bytes of a store as i64 words."""
        out = ["0"] * 4
        for o, ty, v in parts:
            if ty == "<2 x i64>":
                for k in (0, 1):
                    out[o // 8 + k] = self.t(f"extractelement <2 x i64> {v}, i32 {k}")
                continue
            if ty != "i64":
                v = self.t(f"zext {ty} {v} to i64")
            if o & 7:
                v = self.t(f"shl i64 {v}, {8 * (o & 7)}")
                if out[o // 8] != "0":
                    v = self.t(f"or i64 {out[o // 8]}, {v}")
            out[o // 8] = v
        return out

    def writeback(self, i):
        if i.wb and i.wbimm:
            self.wx(i.base, self.t(f"add i64 {self.rx(i.base)}, {i.wbimm}"))

    # ---- general registers ---------------------------------------------------------

    def extend(self, r, n, sx, v):
        """Write a loaded i(8n) to register r."""
        ty = f"i{8 * n}"
        if sx == 32:
            v = self.t(f"sext {ty} {v} to i32")
            self.ww(r, v)
        elif n == 8:
            self.wx(r, v)
        else:
            self.wx(r, self.t(f"{'sext' if sx else 'zext'} {ty} {v} to i64"))

    def op_ld(self, i):
        v, = self.load(i, [(0, f"i{8 * i.n}")])
        self.writeback(i)
        if i.rt is not None:
            self.extend(i.rt, i.n, i.sx, v)

    def narrow(self, r, n):
        if r is None:
            return "0"
        return self.rx(r) if n == 8 else self.t(f"trunc i64 {self.rx(r)} to i{8 * n}")

    def op_st(self, i):
        self.store(i, [(0, f"i{8 * i.n}", self.narrow(i.rt, i.n))])
        self.writeback(i)

    def op_ldp(self, i):
        ty = f"i{8 * i.n}"
        a, b = self.load(i, [(0, ty), (i.n, ty)])
        self.writeback(i)
        for r, v in ((i.rt, a), (i.rt2, b)):
            if r is not None:
                self.extend(r, i.n, 64 if i.sg else 0, v)

    def op_stp(self, i):
        ty = f"i{8 * i.n}"
        self.store(i, [(0, ty, self.narrow(i.rt, i.n)), (i.n, ty, self.narrow(i.rt2, i.n))])
        self.writeback(i)
