# SPDX-License-Identifier: 0BSD
"""Lift the integer AdvSIMD words that vint.py decodes."""


def vt(e, n=None):
    return f"<{n or 128 // e} x i{e}>"


def splat(e, c, n=None):
    return "<" + ", ".join([f"i{e} {c}"] * (n or 128 // e)) + ">"


class Lift:
    # ---- values --------------------------------------------------------------------

    def vget(self, r, e):
        v = self.rx(r)
        return v if e == 64 else self.t(f"bitcast <2 x i64> {v} to {vt(e)}")

    def vput(self, i, v, e, whole=False):
        if e != 64:
            v = self.t(f"bitcast {vt(e)} {v} to <2 x i64>")
        self.wx(i.rd, v if whole else self.half(i.q, v))

    def mix(self, a, b, e, idx, n=None):
        """shufflevector of two vectors with n (default: all) elements."""
        ty = vt(e, n)
        return self.t(f"shufflevector {ty} {a}, {ty} {b}, <{len(idx)} x i32> <" + ", ".join(f"i32 {x}" for x in idx) + ">")

    def part_of(self, v, e, high):
        """The low or high 64 bits of v as a vector of half the size."""
        n = 64 // e
        return self.mix(v, "poison", e, range(n * high, n * high + n))

    def merge(self, i, v, e):
        """Write the 64-bit vector v to the low half of rd, with 0 above it,
        or for a "2" form to the high half."""
        v = self.t(f"bitcast {vt(e, 64 // e)} {v} to i64")
        self.wx(i.rd, self.t(f"insertelement <2 x i64> {self.rx(i.rd)}, i64 {v}, i32 1") if i.q else self.low64(v))

    def vcall(self, name, ty, *a):
        suf = f"v{ty[1:].split()[0]}{ty.split()[-1][:-1]}"
        more = ", i1 false" if name == "abs" else ""
        return self.t(f"call {ty} @llvm.{name}.{suf}({', '.join(f'{ty} {x}' for x in a)}{more})")

    def vbin(self, k, ty, a, b, d=None):
        """One operation on elements."""
        e = int(ty.split()[-1][1:-1])
        if k in ("add", "sub", "mul"):
            return self.t(f"{k} {ty} {a}, {b}")
        if k in ("mla", "mls"):
            return self.t(f"{'add' if k == 'mla' else 'sub'} {ty} {d}, {self.t(f'mul {ty} {a}, {b}')}")
        if k in ("smax", "umax", "smin", "umin"):
            return self.vcall(k, ty, a, b)
        if k[1:] in ("abd", "aba"):
            v = self.t(f"sub {ty} {self.vcall(k[0] + 'max', ty, a, b)}, {self.vcall(k[0] + 'min', ty, a, b)}")
            return self.t(f"add {ty} {d}, {v}") if k[1:] == "aba" else v
        if k == "tst":
            a, b, k = self.t(f"and {ty} {a}, {b}"), "zeroinitializer", "ne"
        c = self.t(f"icmp {k} {ty} {a}, {b}")
        return self.t(f"sext <{128 // e} x i1> {c} to {ty}")

    def element(self, i):
        """Operand m: a vector, or one element in all places."""
        m = self.vget(i.rm, i.e)
        return m if i.lane is None else self.mix(m, "poison", i.e, [i.lane] * (128 // i.e))

    # ---- words ---------------------------------------------------------------------

    def op_vi(self, i):
        getattr(self, "vi_" + i.form)(i)

    def vi_same(self, i):
        d = self.vget(i.rd, i.e) if i.k in ("mla", "mls", "saba", "uaba") else None
        self.vput(i, self.vbin(i.k, vt(i.e), self.vget(i.rn, i.e), self.element(i), d), i.e)

    def vi_pair(self, i):
        n, a, b = 128 // i.e, self.rx(i.rn), self.rx(i.rm)
        if not i.q:
            a = self.mix(a, b, 64, (0, 2))
            b = a
        if i.e != 64:
            a, b = (self.t(f"bitcast <2 x i64> {x} to {vt(i.e)}") for x in (a, b))
        x, y = self.mix(a, b, i.e, range(0, 2 * n, 2)), self.mix(a, b, i.e, range(1, 2 * n, 2))
        self.vput(i, self.vbin(i.k, vt(i.e), x, y), i.e)

    def longer(self, v, i, high):
        """Half of a vector with elements of twice the size."""
        v = self.part_of(v, i.e, high)
        return self.t(f"{'zext' if i.u else 'sext'} {vt(i.e, 64 // i.e)} {v} to {vt(2 * i.e)}")

    def vi_wide(self, i):
        m = self.longer(self.element(i), i, i.q)
        n = self.vget(i.rn, 2 * i.e) if i.narrow else self.longer(self.vget(i.rn, i.e), i, i.q)
        d = self.vget(i.rd, 2 * i.e) if i.k in ("mla", "mls") else None
        self.vput(i, self.vbin(i.k, vt(2 * i.e), n, m, d), 2 * i.e, True)

    def vi_high(self, i):
        ty = vt(2 * i.e)
        v = self.vbin(i.k, ty, self.vget(i.rn, 2 * i.e), self.vget(i.rm, 2 * i.e))
        if i.u:
            v = self.t(f"add {ty} {v}, {splat(2 * i.e, 1 << i.e - 1)}")
        self.narrowed(i, self.t(f"lshr {ty} {v}, {splat(2 * i.e, i.e)}"))

    def narrowed(self, i, v):
        self.merge(i, self.t(f"trunc {vt(2 * i.e)} {v} to {vt(i.e, 64 // i.e)}"), i.e)

    def vi_xtn(self, i):
        self.narrowed(i, self.vget(i.rn, 2 * i.e))

    def vi_shrn(self, i):
        self.narrowed(i, self.t(f"lshr {vt(2 * i.e)} {self.vget(i.rn, 2 * i.e)}, {splat(2 * i.e, i.n)}"))

    def vi_shll(self, i):
        v = self.longer(self.vget(i.rn, i.e), i, i.q)
        if i.n:
            v = self.t(f"shl {vt(2 * i.e)} {v}, {splat(2 * i.e, i.n)}")
        self.vput(i, v, 2 * i.e, True)

    def vi_shift(self, i):
        e, n, ty, a = i.e, i.n, vt(i.e), self.vget(i.rn, i.e)
        ones = (1 << e) - 1
        if i.k in ("shr", "sra"):
            if i.u:
                v = self.t(f"lshr {ty} {a}, {splat(e, n)}") if n < e else "zeroinitializer"
            else:
                v = self.t(f"ashr {ty} {a}, {splat(e, min(n, e - 1))}")
            if i.k == "sra":
                v = self.t(f"add {ty} {self.vget(i.rd, e)}, {v}")
        elif i.k == "sri":
            v = self.t(f"lshr {ty} {a}, {splat(e, n)}") if n < e else "zeroinitializer"
            v = self.insert(i, v, ones >> n)
        else:
            v = self.t(f"shl {ty} {a}, {splat(e, n)}")
            if i.k == "sli":
                v = self.insert(i, v, ones << n & ones)
        self.vput(i, v, e)

    def insert(self, i, v, mask):
        ty, keep = vt(i.e), (1 << i.e) - 1 & ~mask
        return self.t(f"or {ty} {v}, {self.t(f'and {ty} {self.vget(i.rd, i.e)}, {splat(i.e, keep)}')}")

    def vi_misc(self, i):
        a, ty, zero = self.vget(i.rn, i.e), vt(i.e), "zeroinitializer"
        if i.k == "cnt":
            v = self.vcall("ctpop", ty, a)
        elif i.k == "not":
            v = self.t(f"xor {ty} {a}, {splat(i.e, -1)}")
        elif i.k == "abs":
            v = self.vcall("abs", ty, a)
        elif i.k == "neg":
            v = self.t(f"sub {ty} {zero}, {a}")
        else:
            v = self.vbin(i.k, ty, a, zero)
        self.vput(i, v, i.e)

    def vi_rev(self, i):
        n = i.k // i.e
        self.vput(i, self.mix(self.vget(i.rn, i.e), "poison", i.e, [x ^ n - 1 for x in range(128 // i.e)]), i.e)

    def vi_addlp(self, i):
        w, n, a = 2 * i.e, 64 // i.e, self.vget(i.rn, i.e)
        x, y = (self.mix(a, "poison", i.e, range(k, 2 * n, 2)) for k in (0, 1))
        x, y = (self.t(f"{'zext' if i.u else 'sext'} {vt(i.e, n)} {v} to {vt(w)}") for v in (x, y))
        v = self.t(f"add {vt(w)} {x}, {y}")
        if i.k:
            v = self.t(f"add {vt(w)} {v}, {self.vget(i.rd, w)}")
        self.vput(i, v, w)

    def vi_across(self, i):
        n, e, v = (128 if i.q else 64) // i.e, i.e, self.vget(i.rn, i.e)
        if not i.q:
            v = self.part_of(v, e, 0)
        k = i.k
        if k in ("saddl", "uaddl"):
            v = self.t(f"{'zext' if i.u else 'sext'} {vt(e, n)} {v} to {vt(2 * e, n)}")
            e, k = 2 * e, "add"
        v = self.t(f"call i{e} @llvm.vector.reduce.{k}.v{n}i{e}({vt(e, n)} {v})")
        self.wx(i.rd, self.low64(v if e == 64 else self.t(f"zext i{e} {v} to i64")))

    def vi_addpd(self, i):
        a, b = (self.t(f"extractelement <2 x i64> {self.rx(i.rn)}, i32 {k}") for k in (0, 1))
        self.wx(i.rd, self.low64(self.t(f"add i64 {a}, {b}")))

    # ---- moves ---------------------------------------------------------------------

    def vi_ins(self, i):
        v = self.t(f"extractelement {vt(i.e)} {self.vget(i.rn, i.e)}, i32 {i.at}")
        self.vput(i, self.t(f"insertelement {vt(i.e)} {self.vget(i.rd, i.e)}, i{i.e} {v}, i32 {i.to}"), i.e, True)

    def vi_insx(self, i):
        v = self.rx(i.src)
        if i.e < 64:
            v = self.t(f"trunc i64 {v} to i{i.e}")
        self.vput(i, self.t(f"insertelement {vt(i.e)} {self.vget(i.rd, i.e)}, i{i.e} {v}, i32 {i.to}"), i.e, True)

    def vi_dup(self, i):
        a = self.vget(i.rn, i.e)
        if i.k:
            v = self.t(f"extractelement {vt(i.e)} {a}, i32 {i.at}")
            return self.wx(i.rd, self.low64(v if i.e == 64 else self.t(f"zext i{i.e} {v} to i64")))
        self.vput(i, self.mix(a, "poison", i.e, [i.at] * (128 // i.e)), i.e)

    def vi_umov(self, i):
        v = self.t(f"extractelement {vt(i.e)} {self.vget(i.rn, i.e)}, i32 {i.at}")
        if i.k and not i.q:
            return self.ww(i.rd, self.t(f"sext i{i.e} {v} to i32"))
        self.wx(i.rd, v if i.e == 64 else self.t(f"{'sext' if i.k else 'zext'} i{i.e} {v} to i64"))

    def vi_perm(self, i):
        n, k, h = (128 if i.q else 64) // i.e, i.k & 3, i.k >> 2
        full = 128 // i.e           # elements of m start here
        if k == 1:
            idx = [x if x < n else x - n + full for x in range(h, 2 * n, 2)]
        elif k == 2:
            idx = [y for x in range(h, n, 2) for y in (x, x + full)]
        else:
            idx = [y for x in range(h * n // 2, (h + 1) * n // 2) for y in (x, x + full)]
        self.vput(i, self.mix(self.vget(i.rn, i.e), self.vget(i.rm, i.e), i.e, idx + [0] * (full - n)), i.e)

    def vi_ext(self, i):
        n = 16 if i.q else 8
        idx = [x if x < n else x - n + 16 for x in range(i.k, i.k + n)]
        self.vput(i, self.mix(self.vget(i.rn, 8), self.vget(i.rm, 8), 8, idx + [0] * (16 - n)), 8)

    def vi_tbl(self, i):
        m, ty = self.vget(i.rm, 8), "<16 x i8>"
        v = self.t(f"call {ty} @llvm.wasm.swizzle({ty} {self.vget(i.rn, 8)}, {ty} {m})")
        if i.k == 2:
            m = self.t(f"sub {ty} {m}, {splat(8, 16)}")
            u = self.t(f"call {ty} @llvm.wasm.swizzle({ty} {self.vget(32 + (i.rn - 31 & 31), 8)}, {ty} {m})")
            v = self.t(f"or {ty} {v}, {u}")
        self.vput(i, v, 8)
