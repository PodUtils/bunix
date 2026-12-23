# SPDX-License-Identifier: 0BSD
"""Lift loads and stores of V registers and simple AdvSIMD words."""

from .ints import cbits


class Vec:
    def low64(self, v):
        """<2 x i64> with v in lane 0 and 0 in lane 1."""
        return self.t(f"insertelement <2 x i64> zeroinitializer, i64 {v}, i32 0")

    def vec_of(self, n, v):
        if n == 16:
            return v
        if n < 8:
            v = self.t(f"zext i{8 * n} {v} to i64")
        return self.low64(v)

    def vty(self, n):
        return "<2 x i64>" if n == 16 else f"i{8 * n}"

    def part(self, r, n):
        """The low n bytes of V register r."""
        v = self.rx(r)
        if n == 16:
            return v
        v = self.t(f"extractelement <2 x i64> {v}, i32 0")
        return v if n == 8 else self.t(f"trunc i64 {v} to i{8 * n}")

    def op_ldv(self, i):
        v, = self.load(i, [(0, self.vty(i.n))])
        self.writeback(i)
        self.wx(i.rt, self.vec_of(i.n, v))

    def op_stv(self, i):
        self.store(i, [(0, self.vty(i.n), self.part(i.rt, i.n))])
        self.writeback(i)

    def op_ldpv(self, i):
        ty = self.vty(i.n)
        a, b = self.load(i, [(0, ty), (i.n, ty)])
        self.writeback(i)
        self.wx(i.rt, self.vec_of(i.n, a))
        self.wx(i.rt2, self.vec_of(i.n, b))

    def op_stpv(self, i):
        ty = self.vty(i.n)
        self.store(i, [(0, ty, self.part(i.rt, i.n)), (i.n, ty, self.part(i.rt2, i.n))])
        self.writeback(i)

    def half(self, q, v):
        """v, with lane 1 cleared for a 64-bit form."""
        return v if q else self.t(f"insertelement <2 x i64> {v}, i64 0, i32 1")

    def op_vmovi(self, i):
        c = cbits(i.v, 64)
        self.wx(i.rd, f"<i64 {c}, i64 {c if i.q else 0}>")

    def op_vlogi(self, i):
        c = cbits(i.v, 64)      # BIC: already inverted
        op = "and" if i.bic else "or"
        self.wx(i.rd, self.half(i.q, self.t(f"{op} <2 x i64> {self.rx(i.rd)}, <i64 {c}, i64 {c}>")))

    def op_vlog(self, i):
        ty, ones = "<2 x i64>", "<i64 -1, i64 -1>"
        a, b, k = self.rx(i.rn), self.rx(i.rm), i.k
        if k in (1, 3):
            b = self.t(f"xor {ty} {b}, {ones}")
        if k < 2:
            v = self.t(f"and {ty} {a}, {b}")
        elif k < 4:
            v = a if i.rn == i.rm and k == 2 else self.t(f"or {ty} {a}, {b}")
        elif k == 4:
            v = self.t(f"xor {ty} {a}, {b}")
        else:
            # BSL: d ? n : m; BIT: m ? n : d; BIF: m ? d : n
            d = self.rx(i.rd)
            m, x, y = {5: (d, a, b), 6: (b, a, d), 7: (b, d, a)}[k]
            p = self.t(f"and {ty} {x}, {m}")
            q = self.t(f"and {ty} {y}, {self.t(f'xor {ty} {m}, {ones}')}")
            v = self.t(f"or {ty} {p}, {q}")
        self.wx(i.rd, self.half(i.q, v))

    def op_fmovx(self, i):
        if i.to:
            v = self.t(f"extractelement <2 x i64> {self.rx(i.rn)}, i32 0")
            if not i.sf:
                v = self.t(f"and i64 {v}, 4294967295")
            return self.wx(i.rd, v)
        v = self.rx(i.rn)
        if not i.sf:
            v = self.t(f"and i64 {v}, 4294967295")
        self.wx(i.rd, self.low64(v))

    def op_fmov(self, i):
        v = self.t(f"extractelement <2 x i64> {self.rx(i.rn)}, i32 0")
        if not i.d:
            v = self.t(f"and i64 {v}, 4294967295")
        self.wx(i.rd, self.low64(v))

    def op_dupx(self, i):
        n = 8 << i.lg
        v = self.rx(i.rn)
        if n < 64:
            v = self.t(f"trunc i64 {v} to i{n}")
        ty = f"<{128 // n} x i{n}>"
        v = self.t(f"insertelement {ty} poison, i{n} {v}, i32 0")
        v = self.t(f"shufflevector {ty} {v}, {ty} poison, <{128 // n} x i32> zeroinitializer")
        if n < 64:
            v = self.t(f"bitcast {ty} {v} to <2 x i64>")
        self.wx(i.rd, self.half(i.q, v))
