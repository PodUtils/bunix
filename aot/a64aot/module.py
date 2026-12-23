# SPDX-License-Identifier: 0BSD
"""One pack: LLVM module, tool runs and index."""

import json
import os
import re
import struct
import subprocess
from concurrent.futures import ThreadPoolExecutor

from . import abi, hint, wasm
from .fn import Fn
from .region import split

HERE = os.path.dirname(os.path.abspath(__file__))
FEATURES = "+simd128,+tail-call,+bulk-memory,+sign-ext,+nontrapping-fptoint,+mutable-globals,+multivalue"
ABI = ("--target-abi=experimental-mv",)       # two results in registers
PASSES = ("function(sroa,early-cse,simplifycfg,instcombine<no-verify-fixpoint>),"
          "{inline}"
          "function(sroa,early-cse<memssa>,simplifycfg,instcombine<no-verify-fixpoint>,jump-threading,correlated-propagation,"
          "simplifycfg,instcombine<no-verify-fixpoint>,reassociate,gvn,dse,"
          "adce,simplifycfg,instcombine<no-verify-fixpoint>,sink)")

HEAD = """target datalayout = "e-m:e-p:32:32-p10:8:8-p20:8:8-i64:64-i128:128-n32:64-S128-ni:1:10:20"
target triple = "wasm32-unknown-unknown"
declare i32 @pk_poll(ptr, i32, i32, i32) #1
declare i32 @pk_flags(ptr, ptr) #1
declare i32 @pk_win(ptr, i64, i32, i64) #1
declare i32 @pk_ld(ptr, i64, i32, i64) #1
declare i32 @pk_st(ptr, i64, i32, i64, i64, i64) #1
declare i32 @pk_st32(ptr, i64, i64, i64, i64, i64, i64) #1
declare i32 @pk_gen(ptr, ptr, i32, i64) #2
declare i32 @pk_genv(ptr, ptr, i32, i64) #2
declare i64 @pk_pack(i32, i64, i64) #3
declare i64 @pk_mulh(i64, i64) #3
declare { i64, i32 } @pk_go(ptr, ptr, i64, i32, i32) #2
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
    windows = True      # share TLB checks (win.py)
    walk = True         # page caches in loops (walk.py)
    chase = False       # also for pointers that a loop loads through themselves
    inline = False
    smp = False
    shared = False
    max_pages = 65536
    table_base = 16
    page_base = 0
    debug = False       # keep function names
    keep = False        # keep the files between the tools
    part = 20000        # words of guest code in one LLVM module
    jobs = 2
    hints = True        # branch hints for V8 (hint.py)


class Module:
    def __init__(self, img, funcs, opt):
        self.img, self.funcs, self.opt = img, sorted(funcs, key=lambda f: f.start), opt
        self.pages = {}

    def page_id(self, page):
        if page not in self.pages:
            self.pages[page] = self.opt.page_base + len(self.pages)
        return self.pages[page]

    def parts(self):
        """LLVM modules of about opt.part words each."""
        self.img.analyze(self.funcs)
        self.funcs = [f for f in self.funcs if f.blocks]
        self.regions = [r for f in self.funcs for r in split(f)]
        self.where = {}         # entry pc -> (symbol, entry number)
        for r in self.regions:
            for n, pc in enumerate(r.entries):
                self.where[pc] = r.sym, n
        for f in self.funcs:
            for b in f.blocks.values():
                self.page_id(b.page)
        part, words = [], 0
        for f in self.regions:
            part.append(f)
            words += sum(len(b.ins) for b in f.order)
            if words >= self.opt.part:
                yield self.text(part)
                part, words = [], 0
        if part:
            yield self.text(part)

    def text(self, funcs):
        body = "\n".join(Fn(self, f).emit() for f in funcs)
        names = sorted(set(re.findall(r"@(llvm\.[\w.]+)\(", body)))
        here = {f.sym for f in funcs}
        other = sorted(set(re.findall(r"@(g_[0-9a-f_]+)\(", body)) - here)
        decl = [intrinsic(n) for n in names] + [f"declare hidden {{ i64, i32 }} @{n}(ptr, ptr, i64, i32, i32) #0" for n in other]
        return HEAD + "\n".join(decl) + "\n" + body + TAIL % FEATURES

    def build(self, out, tools):
        os.makedirs(out, exist_ok=True)
        for f in os.listdir(out):
            os.remove(os.path.join(out, f))
        t = Tools(tools, out, self.opt)
        t.runtime()
        with ThreadPoolExecutor(self.opt.jobs) as pool:
            jobs = []
            for n, text in enumerate(self.parts()):
                with open(t.path(f"p{n}.ll"), "w") as fh:
                    fh.write(text)
                jobs.append(pool.submit(t.part, n))
            objs = [j.result() for j in jobs]
        t.run("wasm-ld", "--no-entry", "--import-memory", "--import-table", "--no-gc-sections",
              "-z", "stack-size=0", t.path("rt.o"), t.path("inline.o"), *objs, "-o", t.path("linked.wasm"))
        with open(t.path("linked.wasm"), "rb") as fh:
            d = fh.read()
        d = wasm.finish(d, [f.sym for f in self.regions], self.opt.table_base,
                        self.opt.shared, self.opt.max_pages, self.opt.debug,
                        hint.COLD if self.opt.hints else None)
        with open(t.path("pack.wasm"), "wb") as fh:
            fh.write(d)
        with open(t.path("pack.json"), "w") as fh:
            json.dump(self.index(), fh)
        return len(d)

    def index(self):
        """Page hashes -> ids, and entry points of each page."""
        elf = self.img.elf
        pages, entries = [], {}
        for page, pid in self.pages.items():
            for h in sorted({page_hash(c) for c in page_contents(elf, page << 12)}):
                pages.append([f"{h[0]:x}", f"{h[1]:x}", pid, page])
        for n, f in enumerate(self.regions):
            for e, pc in enumerate(f.entries):
                entries[self.pages[pc >> 12] * 4096 + (pc & 4095)] = [self.opt.table_base + n, e]
        return dict(abi=abi.VERSION, table=self.opt.table_base + len(self.regions), pages=pages,
                    entries=[[k, *v] for k, v in sorted(entries.items())],
                    words=sum(len(b.ins) for f in self.funcs for b in f.blocks.values()))


class Tools:
    """LLVM runs for one pack in the directory out."""

    def __init__(self, bin_, out, opt):
        self.bin, self.out, self.opt = bin_, out, opt

    def path(self, n):
        return os.path.join(self.out, n)

    def run(self, *a):
        subprocess.run([os.path.join(self.bin, a[0]), *a[1:]], check=True)

    def runtime(self):
        flags = ("-Xclang", "-target-abi", "-Xclang", "experimental-mv",
                 "--target=wasm32-unknown-unknown", "-O2", "-fvisibility=hidden", "-ffreestanding", "-fno-builtin", "-Wall",
                 *("-m" + x[1:] for x in FEATURES.split(",")))
        self.run("clang", *flags, "-c", os.path.join(HERE, "../rt.c"), "-o", self.path("rt.o"))
        self.run("clang", *flags, "-emit-llvm", "-S", os.path.join(HERE, "../rt-inline.c"), "-o", self.path("inline.ll"))
        with open(self.path("inline.ll")) as fh:
            s = fh.read()
        s = re.sub(r"^define hidden ", "define linkonce_odr hidden ", s, flags=re.M)
        with open(self.path("inline.ll"), "w") as fh:
            fh.write(s)
        self.run("llc", "-O2", *ABI, "-mattr=" + FEATURES, "-filetype=obj", self.path("inline.ll"), "-o", self.path("inline.o"))

    def part(self, n):
        p = self.path
        self.run("llvm-link", p(f"p{n}.ll"), p("inline.ll"), "-o", p(f"p{n}.bc"))
        inline = "cgscc(inline)," if self.opt.inline else ""
        self.run("opt", "-passes=" + PASSES.format(inline=inline), p(f"p{n}.bc"), "-o", p(f"p{n}.opt.bc"))
        self.run("llc", "-O2", *ABI, "-mattr=" + FEATURES, "-filetype=obj", p(f"p{n}.opt.bc"), "-o", p(f"p{n}.o"))
        if not self.opt.keep:
            for f in (f"p{n}.ll", f"p{n}.bc", f"p{n}.opt.bc"):
                os.remove(p(f))
        return p(f"p{n}.o")


def intrinsic(name):
    """The declaration of an integer intrinsic, from its name."""
    if name == "llvm.wasm.swizzle":
        return "declare <16 x i8> @llvm.wasm.swizzle(<16 x i8>, <16 x i8>)"
    *_, kind, ty = name.split(".")
    v = re.fullmatch(r"v(\d+)(i\d+)", ty)
    if v:
        ty = f"<{v[1]} x {v[2]}>"
    if ".reduce." in name:
        return f"declare {v[2]} @{name}({ty})"
    n = {"fshl": 3, "fshr": 3, "smax": 2, "umax": 2, "smin": 2, "umin": 2}.get(kind, 1)
    args = ", ".join([ty] * n) + (", i1" if kind in ("ctlz", "cttz", "abs") else "")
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
