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
        """Branch to hit if one TLB entry covers va..va+n-1. Returns the place
        of the low half of host - guest; it is valid at hit. Slow helpers get
        self.tag, which they ignore: with one use only, V8 (13.6) loads the
        tag twice, in an instruction of its own and in the compare."""
        idx = self.t(f"trunc i64 {self.t(f'lshr i64 {va}, 8')} to i32")
        idx = self.t(f"and i32 {idx}, {(abi.TLB_N - 1) << 4}")
        e = self.t(f"getelementptr inbounds nuw i8, ptr %k, i32 {idx}")
        base = self.opt.layout.write_tlb if write else self.opt.layout.read_tlb
        tag = self.t(f"load i64, ptr {self.gep(e, base)}, align 8, !tbaa !5")
        last = self.t(f"add i64 {va}, {n - 1}") if n > 1 else va
        c = self.t(f"icmp eq i64 {tag}, {self.t(f'lshr i64 {last}, 12')}")
        self.br(c, hit, miss, LIKELY)
        self.tag = tag
        return e, base + 8

    def gep(self, p, off):
        return self.t(f"getelementptr inbounds nuw i8, ptr {p}, i32 {off}")

    def window(self, r, base, lo, hi, write, fast=None, slow=None):
        """Check [base + lo, base + hi) and set %h.r."""
        va = self.t(f"add i64 {base}, {lo}") if lo else base
        hit, miss = self.lab("hit"), self.lab("miss")
        done = fast or self.lab("win")
        e, off = self.probe(va, hi - lo, write, hit, miss)
        self.at(hit)
        self.set_h(r, self.t(f"load i32, ptr {self.gep(e, off)}, align 8, !tbaa !5"))
        self.go(done)
        self.at(miss)
        h = self.t(f"call i32 @pk_win(ptr %k, i64 {va}, i32 {hi - lo | (0x10000 if write else 0)}, i64 {self.tag})")
        self.set_h(r, h)
        if fast:
            self.br(self.t(f"icmp ne i32 {h}, 0"), fast, slow, LIKELY)
        else:
            self.go(done)
            self.at(done)

    def window_call(self, r, base, lo, hi, write):
        """The same without a probe in place, for the way into a region."""
        va = self.t(f"add i64 {base}, {lo}") if lo else base
        self.set_h(r, self.t(f"call i32 @pk_win(ptr %k, i64 {va}, i32 {hi - lo | (0x10000 if write else 0)}, i64 0)"))

    def get_h(self, name):
        self.winregs.add(str(name))
        return self.t(f"load i32, ptr %h.{name}")

    def set_h(self, name, h):
        """Set a window: h is the host distance."""
        self.winregs.add(str(name))
        self.i(f"store i32 {h}, ptr %h.{name}")

    def cached(self, name, base, lo, hi, write, fast, slow, wide=None):
        """The same check through the page cache `name`; wide: the register
        whose window this is. The cache has the page (pb), the host distance
        (ph), and how far into the page an access can start: lr to read, lw
        to write (all ones if the accesses have more than one size). 0 is an
        empty cache. No address can stand for that: a guest can have each
        64-bit value in a register."""
        va = self.t(f"add i64 {base}, {lo}") if lo else base
        n = hi - lo
        miss, self.tag = self.lab("page"), "0"
        d = self.t(f"sub i64 {va}, {self.t(f'load i64, ptr %pb.{name}')}")
        lim, one = self.t(f"load i64, ptr %{'lw' if write else 'lr'}.{name}"), len(self.cache_n[name]) == 1
        if not one:
            lim = self.t(f"and i64 {lim}, {4097 - n}")
        self.br(self.t(f"icmp ult i64 {d}, {lim}"), fast, miss, LIKELY)
        self.at(miss)
        page = self.t(f"and i64 {va}, -4096")
        if self.opt.chase:
            hit, far, some = self.lab("hit"), self.lab("miss"), self.lab("new")
            e, off = self.probe(va, n, write, hit, far)
            self.at(hit)
            h1 = self.t(f"load i32, ptr {self.gep(e, off)}, align 8, !tbaa !5")
            self.go(some)
            self.at(far)
        h = self.t(f"call i32 @pk_win(ptr %k, i64 {va}, i32 {n | (0x10000 if write else 0)}, i64 {self.tag})")
        if self.opt.chase:
            self.go(some)
            self.at(some)
            h = self.t(f"phi i32 [ {h1}, %{hit} ], [ {h}, %{far} ]")
        ok = self.t(f"icmp ne i32 {h}, 0")
        lim = self.t(f"select i1 {ok}, i64 {4097 - n if one else -1}, i64 0")
        # One distance serves both: a write to the page is a read from it too.
        self.i(f"store i32 {h}, ptr %ph.{name}")
        self.i(f"store i64 {page}, ptr %pb.{name}")
        self.i(f"store i64 {lim}, ptr %lr.{name}")
        self.i(f"store i64 {lim if write else 0}, ptr %lw.{name}")
        if wide is not None:
            self.set_h(wide, h)         # 0 too: the old window is not valid
        self.br(ok, fast, slow, LIKELY)

    def reach(self, i):
        """Emit the check for word i. The builder then stands in the fast
        block. Returns (low half of the base, host - guest address, offset,
        guest address, slow label)."""
        self.tag = "0"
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
        if i.f.get("acq") and n > 1:
            # A mapped page alone cannot authorize an unaligned LDAR or STLR.
            aligned, replay = self.lab("aligned"), self.lab("replay")
            low_bits = self.t(f"and i64 {va}, {n - 1}")
            self.br(self.t(f"icmp eq i64 {low_bits}, 0"), aligned, replay, LIKELY)
            self.at(replay)
            self.exit(i.pc, self.back, self.d)
            self.at(aligned)
        low = self.t(f"trunc i64 {va if off < 0 else base} to i32")
        name = self.caches_at.get(i.pc)
        if kind == "in":
            h = self.get_h(i.base)
            self.br(self.t(f"icmp ne i32 {h}, 0"), fast, slow, LIKELY)
            self.at(fast)
        elif name:
            if kind == "one":
                lo, hi = off, off + n
            self.cached(name, base, lo, hi, w2, fast, slow, i.base if kind == "wide" else None)
            self.at(fast)
            h = self.t(f"load i32, ptr %ph.{name}")
            if kind == "wide":
                self.set_h(i.base, h)
        elif kind == "wide":
            self.window(i.base, base, lo, hi, w2, fast, slow)
            self.at(fast)
            h = self.get_h(i.base)
        else:
            e, o = self.probe(va, n, w, fast, slow)
            self.at(fast)
            h = self.t(f"load i32, ptr {self.gep(e, o)}, align 8, !tbaa !5")
        return low, h, max(off, 0), va, slow

    def host(self, low, h, off):
        p = self.t(f"inttoptr i32 {self.t(f'add i32 {low}, {h}')} to ptr")
        return self.gep(p, off) if off else p

    def failed(self, ok, i):
        """After a slow access: leave if ok is 0."""
        good, bad = self.lab("done"), self.lab("fault")
        self.br(self.t(f"icmp ne i32 {ok}, 0"), good, bad, LIKELY)
        self.at(bad)
        self.exit(i.pc, self.back, self.d)
        self.at(good)

    def load(self, i, parts):
        """Load [(offset, type)] of word i's access; returns the values."""
        low, h, off, va, slow = self.reach(i)
        ok, join, back = self.lab("ld"), self.lab("join"), self.lab("ld")
        self.go(ok)
        self.at(ok)
        self.go(join)
        self.at(slow)
        q = self.t(f"call i32 @pk_ld(ptr %k, i64 {va}, i32 {i.mem[2]}, i64 {self.tag})")
        self.failed(q, i)
        g = self.t(f"sub i32 {self.t(f'sub i32 {q}, {low}')}, {off}")
        self.go(back)
        self.at(back)
        self.go(join)
        self.at(join)
        # One load for both ways: the host address is never near 0 or the end.
        p = self.host(low, self.t(f"phi i32 [ {h}, %{ok} ], [ {g}, %{back} ]"), off)
        return [self.load1(p, o, ty) for o, ty in parts]

    def load1(self, p, off, ty):
        op = "load volatile" if self.opt.smp else "load"
        return self.t(f"{op} {ty}, ptr {self.gep(p, off) if off else p}, align 1, !tbaa !2")

    def store(self, i, parts):
        """Store [(offset, type, value)] as one access."""
        n = i.mem[2]
        low, h, off, va, slow = self.reach(i)
        p, join = self.host(low, h, off), self.lab("join")
        op = "store volatile" if self.opt.smp else "store"
        for o, ty, v in parts:
            self.i(f"{op} {ty} {v}, ptr {self.gep(p, o) if o else p}, align 1, !tbaa !2")
        self.go(join)
        self.at(slow)
        w = self.words(parts, n)
        if n <= 16:
            q = self.t(f"call i32 @pk_st(ptr %k, i64 {va}, i32 {n}, i64 {w[0]}, i64 {w[1]}, i64 {self.tag})")
        else:
            q = self.t(f"call i32 @pk_st32(ptr %k, i64 {va}, i64 {w[0]}, i64 {w[1]}, i64 {w[2]}, i64 {w[3]}, i64 {self.tag})")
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

    def ordered_address(self, i):
        # Let the emulator fill the TLB and execute the ordered access on a miss.
        low, h, off, _, slow = self.reach(i)
        ready = self.lab("ordered")
        self.go(ready)
        self.at(slow)
        self.exit(i.pc, self.back, self.d)
        self.at(ready)
        return self.host(low, h, off)

    def op_ld(self, i):
        if self.opt.smp and i.f.get("acq"):
            p = self.ordered_address(i)
            v = self.t(f"load atomic volatile i{8 * i.n}, ptr {p} seq_cst, align {i.n}")
            if i.rt is not None:
                self.extend(i.rt, i.n, i.sx, v)
            return
        v, = self.load(i, [(0, f"i{8 * i.n}")])
        self.writeback(i)
        if i.rt is not None:
            self.extend(i.rt, i.n, i.sx, v)

    def narrow(self, r, n):
        if r is None:
            return "0"
        return self.rx(r) if n == 8 else self.t(f"trunc i64 {self.rx(r)} to i{8 * n}")

    def op_st(self, i):
        if self.opt.smp and i.f.get("acq"):
            p = self.ordered_address(i)
            v = self.narrow(i.rt, i.n)
            self.i(f"store atomic volatile i{8 * i.n} {v}, ptr {p} seq_cst, align {i.n}")
            return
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
