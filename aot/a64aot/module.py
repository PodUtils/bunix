# SPDX-License-Identifier: 0BSD
"""One pack: LLVM module, tool runs and index."""

import json
import os
import re
import struct
import subprocess

from . import abi, wasm
from .fn import Fn

HERE = os.path.dirname(os.path.abspath(__file__))
FEATURES = "+simd128,+tail-call,+bulk-memory,+sign-ext,+nontrapping-fptoint,+mutable-globals,+multivalue"
PASSES = ("function(sroa,early-cse,simplifycfg,instcombine<no-verify-fixpoint>),"
          "{inline}"
          "function(sroa,early-cse<memssa>,simplifycfg,instcombine<no-verify-fixpoint>,jump-threading,correlated-propagation,"
          "simplifycfg,instcombine<no-verify-fixpoint>,reassociate,loop-mssa(loop-instsimplify,licm),gvn,dse,"
          "loop-mssa(licm),adce,simplifycfg,instcombine<no-verify-fixpoint>,sink)")

HEAD = """target datalayout = "e-m:e-p:32:32-p10:8:8-p20:8:8-i64:64-i128:128-n32:64-S128-ni:1:10:20"
target triple = "wasm32-unknown-unknown"
declare i32 @pk_poll(ptr, i32, i32) #1
declare i32 @pk_flags(ptr, ptr) #1
declare i32 @pk_win(ptr, i64, i32) #1
declare i32 @pk_ld(ptr, i64, i32) #1
declare i32 @pk_st(ptr, i64, i32, i64, i64) #1
declare i32 @pk_st32(ptr, i64, i64, i64, i64, i64) #1
declare i32 @pk_gen(ptr, ptr, i32, i64) #2
declare i32 @pk_genv(ptr, ptr, i32, i64) #2
declare i64 @pk_pack(i32, i64, i64) #3
declare i64 @pk_mulh(i64, i64) #3
declare i64 @pk_go(ptr, ptr, i64, i32, i32) #2
"""
TAIL = """
attributes #0 = { nounwind "target-features"="%s" }
attributes #1 = { nounwind cold noinline }
attributes #2 = { nounwind }
attributes #3 = { nounwind willreturn memory(none) }
!0 = !{!"pack"}
!1 = !{!"any", !0}
!2 = !{!20, !20, i64 0}
!3 = !{!21, !21, i64 0}
!4 = !{!22, !22, i64 0}
!5 = !{!23, !23, i64 0}
!10 = !{!"branch_weights", i32 2000, i32 1}
!11 = !{!"branch_weights", i32 1, i32 2000}
!20 = !{!"guest", !1}
!21 = !{!"regs", !1}
!22 = !{!"state", !1}
!23 = !{!"tlb", !1}
"""


class Options:
    windows = True
    inline = False
    smp = False
    shared = False
    max_pages = 65536
    table_base = 16
    page_base = 0
    debug = False       # keep function names


class Module:
    def __init__(self, img, funcs, opt):
        self.img, self.funcs, self.opt = img, sorted(funcs, key=lambda f: f.start), opt
        self.chosen = {f.start for f in self.funcs}
        self.pages = {}

    def sym(self, f):
        return f"g_{f.start:x}"

    def page_id(self, page):
        if page not in self.pages:
            self.pages[page] = self.opt.page_base + len(self.pages)
        return self.pages[page]

    def text(self):
        self.img.analyze(self.funcs)
        self.funcs = [f for f in self.funcs if f.blocks]
        self.chosen = {f.start for f in self.funcs}
        for f in self.funcs:
            for b in f.order:
                self.page_id(b.page)
        body = "\n".join(Fn(self, f).emit() for f in self.funcs)
        names = sorted(set(re.findall(r"@(llvm\.[\w.]+)\(", body)))
        return HEAD + "\n".join(intrinsic(n) for n in names) + "\n" + body + TAIL % FEATURES

    def build(self, out, tools):
        os.makedirs(out, exist_ok=True)
        p = lambda n: os.path.join(out, n)

        def run(*a):
            subprocess.run([os.path.join(tools, a[0]), *a[1:]], check=True)
        with open(p("pack.ll"), "w") as fh:
            fh.write(self.text())
        run("clang", "--target=wasm32-unknown-unknown", "-O2", "-ffreestanding", "-fno-builtin", "-Wall",
            *("-m" + x[1:] for x in FEATURES.split(",")), "-emit-llvm", "-c", os.path.join(HERE, "../rt.c"), "-o", p("rt.bc"))
        run("llvm-link", p("pack.ll"), p("rt.bc"), "-o", p("all.bc"))
        inline = "cgscc(inline)," if self.opt.inline else ""
        run("opt", "-passes=" + PASSES.format(inline=inline), p("all.bc"), "-o", p("opt.bc"))
        run("llc", "-O2", "-mattr=" + FEATURES, "-filetype=obj", p("opt.bc"), "-o", p("pack.o"))
        run("wasm-ld", "--no-entry", "--import-memory", "--import-table", "--no-gc-sections",
            "-z", "stack-size=0", p("pack.o"), "-o", p("linked.wasm"))
        with open(p("linked.wasm"), "rb") as fh:
            d = fh.read()
        d = wasm.finish(d, [self.sym(f) for f in self.funcs], self.opt.table_base, self.opt.shared, self.opt.max_pages, self.opt.debug)
        with open(p("pack.wasm"), "wb") as fh:
            fh.write(d)
        with open(p("pack.json"), "w") as fh:
            json.dump(self.index(), fh)
        return len(d)

    def index(self):
        """Page hashes -> ids, and entry points of each page."""
        elf = self.img.elf
        pages, entries = [], {}
        for page, pid in self.pages.items():
            for h in sorted({page_hash(c) for c in page_contents(elf, page << 12)}):
                pages.append([f"{h[0]:x}", f"{h[1]:x}", pid, page])
        for n, f in enumerate(self.funcs):
            for e, pc in enumerate(f.entries):
                entries[self.pages[pc >> 12] * 4096 + (pc & 4095)] = [self.opt.table_base + n, e]
        return dict(abi=abi.VERSION, table=self.opt.table_base + len(self.funcs), pages=pages,
                    entries=[[k, *v] for k, v in sorted(entries.items())],
                    words=sum(len(b.ins) for f in self.funcs for b in f.order))


def intrinsic(name):
    """The declaration of an integer intrinsic, from its name."""
    kind, ty = name.split(".")[1:3]
    n = {"fshl": 3, "fshr": 3}.get(kind, 1)
    args = ", ".join([ty] * n) + (", i1" if kind in ("ctlz", "cttz") else "")
    return f"declare {ty} @{name}({args})"


def page_contents(elf, va):
    """The bytes that the page at va can have: the file's page, as Linux maps
    it, and the segment alone with zeros around it."""
    for v, off, fsz, _, fl in elf.load:
        if fl & 1 and v & ~4095 <= va < v + fsz:
            a = off - (v - va)
            yield elf.d[max(a, 0):a + 4096].ljust(4096, b"\0") if a >= 0 else b""
            lo, hi = max(va, v), min(va + 4096, v + fsz)
            yield (b"\0" * (lo - va) + elf.d[off + lo - v:off + hi - v]).ljust(4096, b"\0")


def page_hash(d):
    """pack.zig, pageHash."""
    M = (1 << 64) - 1
    P = (0x9e3779b97f4a7c15, 0xc2b2ae3d27d4eb4f, 0x165667b19e3779f9, 0xd6e8feb86659fd93)
    lanes = list(reversed(P))
    w = struct.unpack("<512Q", d)
    for k in range(0, 512, 4):
        for i in range(4):
            v = (lanes[i] ^ w[k + i]) * P[i] & M
            lanes[i] = (v << 29 | v >> 35) & M
    h0, h1 = 0, 1
    for i in range(4):
        h0 = (h0 ^ lanes[i]) * P[i] & M
        h0 ^= h0 >> 32
        h1 = (h1 + lanes[i]) * P[3 - i] & M
        h1 ^= h1 >> 32
    return h0, h1
