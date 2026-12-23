# SPDX-License-Identifier: 0BSD
"""Lift integer words and condition flags."""

from . import abi

M32, M64 = (1 << 32) - 1, (1 << 64) - 1


def cbits(v, bits):
    """An integer as an LLVM constant."""
    v &= (1 << bits) - 1
    return v - (1 << bits) if v >> (bits - 1) else v


class Ints:
    # ---- flags ---------------------------------------------------------------------

    def set_flags(self, kind, a, b):
        """a, b: i64 values; only the low half counts for a 32-bit kind."""
        self.i(f"store i32 {kind}, ptr %fk")
        self.i(f"store i64 {a}, ptr %fa")
        self.i(f"store i64 {b}, ptr %fb")
        self.flag = (kind, str(a), str(b))

    def flags_of(self, sf, sub, a, b):
        """Flags of a + b or a - b, operands of the word's size."""
        if not sf:
            a, b = self.up(a), self.up(b)
        self.set_flags((abi.SUB32 if sub else abi.ADD32) + sf, a, b)

    def up(self, v):
        if isinstance(v, int) or v.lstrip("-").isdigit():
            return v
        return self.t(f"zext i32 {v} to i64")

    def low(self, v):
        if v.lstrip("-").isdigit():
            return cbits(int(v), 32)
        return self.t(f"trunc i64 {v} to i32")

    def flag_in(self):
        """The flags now: (kind or None, a, b)."""
        if self.flag is None:
            k = self.flow.kind_in[self.b.pc]
            self.flag = (k, self.t("load i64, ptr %fa"), self.t("load i64, ptr %fb"))
        return self.flag

    def packed(self):
        """NZCV in bits 31..28, as i64."""
        k, a, b = self.flag_in()
        if k == abi.PACKED:
            return a
        fk = k
        if k is None or k == "cc":
            fk = self.t("load i32, ptr %fk")
            a, b = self.t("load i64, ptr %fa"), self.t("load i64, ptr %fb")
        v = self.t(f"call i64 @pk_pack(i32 {fk}, i64 {a}, i64 {b})")
        self.set_flags(abi.PACKED, v, "0")
        return v

    def cond(self, c):
        """Condition c (0..13) as i1."""
        k, a, b = self.flag_in()
        if k == "cc":
            c0, k2, a2, b2, nzcv = a
            x = self.cond_of(c, k2, a2, b2)
            return self.t(f"select i1 {c0}, i1 {x}, i1 {self.cond_const(c, nzcv)}")
        if k is None:
            a, k = self.packed(), abi.PACKED
        return self.cond_of(c, k, a, b)

    @staticmethod
    def cond_const(c, f):
        n, z, cy, v = f >> 3 & 1, f >> 2 & 1, f >> 1 & 1, f & 1
        r = (z, cy, n, v, cy and not z, n == v, n == v and not z)[c >> 1]
        return "true" if bool(r) != bool(c & 1) else "false"

    def cond_of(self, c, k, a, b):
        if k == abi.PACKED:
            return self.cond_packed(c, a)
        wide = not k & 1
        ty = "i64" if wide else "i32"
        if not wide:
            a, b = self.low(a), self.low(b)
        inv, c2 = c & 1, c & 14
        if k in (abi.SUB32, abi.SUB64):
            p = {0: ("eq", "ne"), 2: ("uge", "ult"), 8: ("ugt", "ule"), 10: ("sge", "slt"), 12: ("sgt", "sle")}.get(c2)
            if p:
                return self.t(f"icmp {p[inv]} {ty} {a}, {b}")
            v = self.t(f"sub {ty} {a}, {b}")
            if c2 == 6:
                x = self.t(f"xor {ty} {a}, {b}")
                v = self.t(f"and {ty} {x}, {self.t(f'xor {ty} {a}, {v}')}")
            return self.t(f"icmp {'sge' if inv else 'slt'} {ty} {v}, 0")
        if k in (abi.LOG32, abi.LOG64):         # C = V = 0
            p = {0: ("eq", "ne"), 4: ("slt", "sge"), 10: ("sge", "slt"), 12: ("sgt", "sle")}.get(c2)
            if p is None:
                return "true" if inv else "false"
            return self.t(f"icmp {p[inv]} {ty} {a}, 0")
        return self.cond_add(c, ty, a, b)

    def cond_add(self, c, ty, a, b):
        r = self.t(f"add {ty} {a}, {b}")

        def neg():
            return self.t(f"icmp slt {ty} {r}, 0")

        def nonzero():
            return self.t(f"icmp ne {ty} {r}, 0")

        def over():
            x = self.t(f"xor {ty} {a}, {r}")
            v = self.t(f"and {ty} {x}, {self.t(f'xor {ty} {b}, {r}')}")
            return self.t(f"icmp slt {ty} {v}, 0")
        c2 = c & 14
        if c2 == 0:
            v = self.t(f"icmp eq {ty} {r}, 0")
        elif c2 == 2 or c2 == 8:
            v = self.t(f"icmp ult {ty} {r}, {a}")
            if c2 == 8:
                v = self.t(f"and i1 {v}, {nonzero()}")
        elif c2 == 4:
            v = neg()
        elif c2 == 6:
            v = over()
        else:
            v = self.t(f"xor i1 {neg()}, {over()}")
            v = self.t(f"xor i1 {v}, true")
            if c2 == 12:
                v = self.t(f"and i1 {v}, {nonzero()}")
        return self.t(f"xor i1 {v}, true") if c & 1 else v

    def cond_packed(self, c, a):
        def bit(n, p="ne"):
            return self.t(f"icmp {p} i64 {self.t(f'and i64 {a}, {1 << n}')}, 0")
        c2 = c & 14
        if c2 < 8:
            v = bit({0: 30, 2: 29, 4: 31, 6: 28}[c2])
        elif c2 == 8:
            v = self.t(f"icmp eq i64 {self.t(f'and i64 {a}, {3 << 29}')}, {1 << 29}")
        else:
            v = self.t(f"xor i1 {bit(31)}, {bit(28)}")
            v = self.t(f"xor i1 {v}, true")
            if c2 == 12:
                v = self.t(f"and i1 {v}, {bit(30, 'eq')}")
        return self.t(f"xor i1 {v}, true") if c & 1 else v

    # ---- moves and arithmetic ------------------------------------------------------

    def op_nop(self, i):
        pass

    def op_dmb(self, i):
        if self.opt.smp:
            self.i("fence seq_cst")

    def op_rdtp(self, i):
        p = self.t(f"getelementptr inbounds nuw i8, ptr %x, i32 {abi.TPIDR}")
        self.wx(i.rd, self.t(f"load i64, ptr {p}, align 8, !tbaa !3"))

    def op_wrtp(self, i):
        p = self.t(f"getelementptr inbounds nuw i8, ptr %x, i32 {abi.TPIDR}")
        self.i(f"store i64 {self.rx(i.rt)}, ptr {p}, align 8, !tbaa !3")

    def op_adr(self, i):
        if i.rd is not None:
            self.wx(i.rd, self.pcv(i.v))

    def const(self, r, v):
        if r is not None:
            self.wx(r, str(cbits(v, 64)))

    def op_movi(self, i):
        self.const(i.rd, i.v)

    def op_movk(self, i):
        if i.rd is None:
            return
        v = self.t(f"and i64 {self.rx(i.rd)}, {cbits(i.keep, 64)}")
        self.wx(i.rd, self.t(f"or disjoint i64 {v}, {cbits(i.imm, 64)}"))

    def addsub(self, i, a, b):
        ty = "i64" if i.sf else "i32"
        self.w(i.rd, self.t(f"{'sub' if i.sub else 'add'} {ty} {a}, {b}"), i.sf)

    def op_addi(self, i):
        a = self.r(i.rn, i.sf)
        if i.s:
            neg = not i.sub and i.imm           # see flow.flag_kind
            c = cbits(-i.imm if neg else i.imm, 64 if i.sf else 32)
            self.flags_of(i.sf, i.sub or bool(neg), a, c)
        if i.rd is not None:
            if i.imm:
                self.addsub(i, a, i.imm)
            else:
                self.w(i.rd, a, i.sf)

    def shifted(self, r, sf, sh, a):
        v = self.r(r, sf)
        ty = "i64" if sf else "i32"
        if not a or v == "0":
            return v
        if sh == 3:
            return self.t(f"call {ty} @llvm.fshr.{ty}({ty} {v}, {ty} {v}, {ty} {a})")
        return self.t(f"{('shl', 'lshr', 'ashr')[sh]} {ty} {v}, {a}")

    def op_addr(self, i):
        a, b = self.r(i.rn, i.sf), self.shifted(i.rm, i.sf, i.sh, i.a)
        if i.s:
            self.flags_of(i.sf, i.sub, a, b)
        if i.rd is not None:
            self.addsub(i, a, b)

    def extended(self, r, o, a):
        """ExtendReg to 64 bits, shifted."""
        n = 8 << (o & 3)
        v = self.rx(r)
        if v == "0":
            return v
        if n < 64:
            v = self.t(f"trunc i64 {v} to i{n}")
            v = self.t(f"{'sext' if o & 4 else 'zext'} i{n} {v} to i64")
        return self.t(f"shl i64 {v}, {a}") if a else v

    def op_addx(self, i):
        a, b = self.rx(i.rn), self.extended(i.rm, i.o, i.a)
        if not i.sf:
            a, b = self.low(a), str(self.low(b))
        if i.s:
            self.flags_of(i.sf, i.sub, a, b)
        if i.rd is not None:
            self.addsub(i, a, b)

    def logic(self, i, a, b):
        ty = "i64" if i.sf else "i32"
        if a == "0" and i.opc in (1, 2):
            if b.lstrip("-").isdigit():
                return self.const(i.rd, int(b) & (M64 if i.sf else M32))
            v = b
        else:
            v = self.t(f"{('and', 'or', 'xor', 'and')[i.opc]} {ty} {a}, {b}")
        if i.opc == 3:
            self.set_flags(abi.LOG32 + i.sf, v if i.sf else self.up(v), "0")
        self.w(i.rd, v, i.sf)

    def op_logi(self, i):
        self.logic(i, self.r(i.rn, i.sf), str(cbits(i.imm, 64 if i.sf else 32)))

    def op_logr(self, i):
        a, b = self.r(i.rn, i.sf), self.shifted(i.rm, i.sf, i.sh, i.a)
        if i.n:
            b = "-1" if b == "0" else self.t(f"xor {'i64' if i.sf else 'i32'} {b}, -1")
        self.logic(i, a, b)

    def op_bfm(self, i):
        ty, n = ("i64", 64) if i.sf else ("i32", 32)
        a, r, s = self.r(i.rn, i.sf), i.r, i.s
        w = s - r + 1 if s >= r else s + 1      # width of the field
        lsb = 0 if s >= r else n - r            # its place in rd
        m = (1 << w) - 1
        if i.opc == 0:                          # SBFM
            up = n - w - (r if s >= r else 0)
            v = self.t(f"shl {ty} {a}, {up}") if up else a
            return self.w(i.rd, self.t(f"ashr {ty} {v}, {n - w - lsb}"), i.sf)
        v = self.t(f"lshr {ty} {a}, {r}") if s >= r and r else a
        if w < n:
            v = self.t(f"and {ty} {v}, {cbits(m, n)}")
        if lsb:
            v = self.t(f"shl {ty} {v}, {lsb}")
        if i.opc == 1 and w < n:                # BFM
            d = self.t(f"and {ty} {self.r(i.rd, i.sf)}, {cbits(~(m << lsb), n)}")
            v = self.t(f"or disjoint {ty} {d}, {v}")
        self.w(i.rd, v, i.sf)

    def op_extr(self, i):
        ty = "i64" if i.sf else "i32"
        v = self.t(f"call {ty} @llvm.fshr.{ty}({ty} {self.r(i.rn, i.sf)}, {ty} {self.r(i.rm, i.sf)}, {ty} {i.lsb})")
        self.w(i.rd, v, i.sf)

    def op_adc(self, i):
        ty = "i64" if i.sf else "i32"
        a, b = self.r(i.rn, i.sf), self.r(i.rm, i.sf)
        c = self.t(f"zext i1 {self.cond(2)} to {ty}")
        if i.sub:
            b = self.t(f"xor {ty} {b}, -1")
        r0 = self.t(f"add {ty} {a}, {b}")
        r = self.t(f"add {ty} {r0}, {c}")
        if i.s:
            c1 = self.t(f"icmp ult {ty} {r0}, {a}")
            c1 = self.t(f"or i1 {c1}, {self.t(f'icmp ult {ty} {r}, {r0}')}")
            v = self.t(f"xor {ty} {a}, {r}")
            v = self.t(f"and {ty} {v}, {self.t(f'xor {ty} {b}, {r}')}")
            out = "0"
            for bit, x in ((31, self.t(f"icmp slt {ty} {r}, 0")), (30, self.t(f"icmp eq {ty} {r}, 0")),
                           (29, c1), (28, self.t(f"icmp slt {ty} {v}, 0"))):
                out = self.t(f"or i64 {out}, {self.t(f'select i1 {x}, i64 {1 << bit}, i64 0')}")
            self.set_flags(abi.PACKED, out, "0")
        self.w(i.rd, r, i.sf)

    def op_ccmp(self, i):
        c0 = self.cond(i.cond) if i.cond < 14 else "true"
        a = self.r(i.rn, i.sf)
        b = str(i.imm) if i.imm is not None else self.r(i.rm, i.sf)
        self.flags_of(i.sf, i.sub, a, b)
        k, a, b = self.flag
        fk = self.t(f"select i1 {c0}, i32 {k}, i32 {abi.PACKED}")
        fa = self.t(f"select i1 {c0}, i64 {a}, i64 {i.nzcv << 28}")
        self.i(f"store i32 {fk}, ptr %fk")
        self.i(f"store i64 {fa}, ptr %fa")
        self.flag = ("cc", (c0, k, a, b, i.nzcv), None)

    def op_csel(self, i):
        ty = "i64" if i.sf else "i32"
        a, b = self.r(i.rn, i.sf), self.r(i.rm, i.sf)
        if i.inv:
            b = self.t(f"xor {ty} {b}, -1")
        if i.inc:
            b = self.t(f"add {ty} {b}, 1")
        c = self.cond(i.cond) if i.cond < 14 else "true"
        self.w(i.rd, self.t(f"select i1 {c}, {ty} {a}, {ty} {b}"), i.sf)

    def op_madd(self, i):
        ty = "i64" if i.sf else "i32"
        if i.wide:
            a, b = (self.t(f"{i.wide} i32 {self.rw(r)} to i64") for r in (i.rn, i.rm))
        else:
            a, b = self.r(i.rn, i.sf), self.r(i.rm, i.sf)
        v = self.t(f"mul {ty} {a}, {b}")
        c = self.r(i.ra, i.sf)
        if i.sub:
            v = self.t(f"sub {ty} {c}, {v}")
        elif c != "0":
            v = self.t(f"add {ty} {c}, {v}")
        self.w(i.rd, v, i.sf)

    def op_mulh(self, i):
        a, b = self.rx(i.rn), self.rx(i.rm)
        v = self.t(f"call i64 @pk_mulh(i64 {a}, i64 {b})")
        if not i.u:
            for p, q in ((a, b), (b, a)):
                x = self.t(f"and i64 {self.t(f'ashr i64 {p}, 63')}, {q}")
                v = self.t(f"sub i64 {v}, {x}")
        self.wx(i.rd, v)

    def op_dp1(self, i):
        ty, n = ("i64", 64) if i.sf else ("i32", 32)
        a = self.r(i.rn, i.sf)
        if i.o == 0:
            v = self.t(f"call {ty} @llvm.bitreverse.{ty}({ty} {a})")
        elif i.o == 1:                          # REV16
            m = cbits(0x00ff00ff00ff00ff, n)
            x = self.t(f"and {ty} {self.t(f'lshr {ty} {a}, 8')}, {m}")
            y = self.t(f"shl {ty} {self.t(f'and {ty} {a}, {m}')}, 8")
            v = self.t(f"or disjoint {ty} {x}, {y}")
        elif i.o in (2, 3):                     # REV32, REV
            v = self.t(f"call {ty} @llvm.bswap.{ty}({ty} {a})")
            if i.o == 2 and i.sf:
                v = self.t(f"call i64 @llvm.fshl.i64(i64 {v}, i64 {v}, i64 32)")
        else:
            if i.o == 5:                        # CLS
                x = self.t(f"xor {ty} {a}, {self.t(f'ashr {ty} {a}, {n - 1}')}")
                a = self.t(f"or {ty} {self.t(f'shl {ty} {x}, 1')}, 1")
            v = self.t(f"call {ty} @llvm.ctlz.{ty}({ty} {a}, i1 false)")
        self.w(i.rd, v, i.sf)

    def op_dp2(self, i):
        ty, n = ("i64", 64) if i.sf else ("i32", 32)
        a, b = self.r(i.rn, i.sf), self.r(i.rm, i.sf)
        if i.o >= 8:
            b = self.t(f"and {ty} {b}, {n - 1}")
            if i.o == 11:
                v = self.t(f"call {ty} @llvm.fshr.{ty}({ty} {a}, {ty} {a}, {ty} {b})")
            else:
                v = self.t(f"{('shl', 'lshr', 'ashr')[i.o - 8]} {ty} {a}, {b}")
            return self.w(i.rd, v, i.sf)
        # Division by zero gives 0; the smallest number / -1 gives itself.
        zero = self.t(f"icmp eq {ty} {b}, 0")
        if i.o == 2:
            d = self.t(f"select i1 {zero}, {ty} 1, {ty} {b}")
            q = self.t(f"udiv {ty} {a}, {d}")
        else:
            m1 = self.t(f"icmp eq {ty} {b}, -1")
            d = self.t(f"select i1 {self.t(f'or i1 {zero}, {m1}')}, {ty} 1, {ty} {b}")
            q = self.t(f"sdiv {ty} {a}, {d}")
            q = self.t(f"select i1 {m1}, {ty} {self.t(f'sub {ty} 0, {a}')}, {ty} {q}")
        self.w(i.rd, self.t(f"select i1 {zero}, {ty} 0, {ty} {q}"), i.sf)
