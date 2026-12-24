# SPDX-License-Identifier: 0BSD
"""One pack: LLVM module, tool runs and index."""

import json
import os
import re
import shutil
import struct
import subprocess
import tempfile
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

from . import abi, bitmask, hint, wasm
from .hashes import page_contents, page_hash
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
@pk_pages = external hidden addrspace(1) global i32
declare i32 @pk_poll(ptr, i32, i32) #1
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
declare { i64, i32 } @pk_cold(ptr, ptr, i64, i32, i32) #1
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
!6 = !{}
!10 = !{!"branch_weights", i32 2000, i32 1}
!11 = !{!"branch_weights", i32 1, i32 2000}
!20 = !{!"guest", !1}
!21 = !{!"regs", !1}
!22 = !{!"state", !1}
!23 = !{!"tlb", !1}
"""


class Options:
    layout = abi.LAYOUTS[1]
    windows = True      # share TLB checks (win.py)
    walk = True         # page caches in loops (walk.py)
    chase = True        # also for pointers that a loop loads through themselves
    inline = False
    smp = False
    max_pages = 65536
    workload = ""       # what the pack is for: a name, not a rule
    debug = False       # keep function names
    keep = False        # keep the files between the tools
    part = 20000        # words of guest code in one LLVM module
    jobs = 2
    test = False        # a runtime for tests: rt.c, PK_TEST
    hints = True        # branch hints for V8 (hint.py)

    @property
    def features(self):
        return FEATURES + (",+atomics" if self.smp else "")


class Unit:
    """One ELF file of a pack: its functions, code pages and entries."""

    def __init__(self, mod, n, img, funcs):
        self.mod, self.img, self.funcs = mod, img, sorted(funcs, key=lambda f: f.start)
        self.opt = mod.opt
        self.prefix = f"g{n or ''}_"
        self.pages = {}         # page of the image -> page id
        self.regions = []
        self.where = {}         # entry pc -> (symbol, entry number)

    def callable(self, pc):
        """The code at pc looks at the depth of the calls (Fn.emit)."""
        return self.where.get(pc, (0, 1))[1] == 0 and pc in self.starts

    def page_id(self, page):
        if page not in self.pages:
            self.pages[page] = self.mod.npages
            self.mod.npages += 1
        return self.pages[page]

    def prepare(self):
        self.img.analyze(self.funcs)
        self.funcs = [f for f in self.funcs if f.blocks]
        self.regions = [r for f in self.funcs for r in split(f, self.img.used)]
        self.starts = {r.start for r in self.regions}
        for r in self.regions:
            if self.opt.smp:
                for b in r.order:
                    b.poll = True
            r.sym = self.prefix + r.sym
            for n, pc in enumerate(r.entries):
                self.where[pc] = r.sym, n
        for f in self.funcs:
            for b in f.blocks.values():
                if b.page is not None:
                    self.page_id(b.page)


class Module:
    """units: [(Image, functions)]"""

    def __init__(self, units, opt):
        self.opt, self.npages = opt, 0
        self.units = [Unit(self, n, *u) for n, u in enumerate(units)]

    def owner(self, sym):
        """The unit and the function of a region's symbol."""
        for u in self.units:
            for f in u.funcs:
                if sym.startswith(u.prefix) and sym[len(u.prefix):].split("_")[0] == f"{f.start:x}":
                    return u, f
        raise ValueError(f"{sym} is no guest function")

    @property
    def regions(self):
        return [r for u in self.units for r in u.regions]

    def words(self):
        return sum(len(b.ins) for u in self.units for f in u.funcs for b in f.blocks.values())

    def parts(self):
        """LLVM modules of about opt.part words each."""
        part, words = [], 0
        for u in self.units:
            u.prepare()
            for r in u.regions:
                part.append((u, r))
                words += sum(len(b.ins) for b in r.order)
                if words >= self.opt.part:
                    yield self.text(part)
                    part, words = [], 0
        if part:
            yield self.text(part)

    def text(self, funcs):
        body = "\n".join(Fn(u, r).emit() for u, r in funcs)
        names = sorted(set(re.findall(r"@(llvm\.[\w.]+)\(", body)))
        here = {r.sym for _, r in funcs}
        other = sorted(set(re.findall(r"@(g\d*_[0-9a-f_]+)\(", body)) - here)
        decl = [intrinsic(n) for n in names] + [f"declare hidden {{ i64, i32 }} @{n}(ptr, ptr, i64, i32, i32) #0" for n in other]
        return HEAD + "\n".join(decl) + "\n" + body + TAIL % self.opt.features

    def build(self, out, tools):
        """Make out/pack.wasm. The other files are in a directory of this
        build; a build that fails leaves the old pack as it was."""
        os.makedirs(out, exist_ok=True)
        tmp = tempfile.mkdtemp(prefix=".build-", dir=out)
        try:
            n = self.make(tmp, tools)
            os.replace(os.path.join(tmp, "pack.wasm"), os.path.join(out, "pack.wasm"))
            return n
        finally:
            if not self.opt.keep:
                shutil.rmtree(tmp)

    def make(self, out, tools):
        t = Tools(tools, out, self.opt)
        t.runtime()
        with ThreadPoolExecutor(self.opt.jobs) as pool:
            jobs = []
            for n, text in enumerate(self.parts()):
                with open(t.path(f"p{n}.ll"), "w") as fh:
                    fh.write(text)
                jobs.append(pool.submit(t.part, n))
            objs = [j.result() for j in jobs]
        if not objs:
            raise ValueError("no function has a translatable entry in the selected code")
        t.run("wasm-ld", "--no-entry", "--import-memory", "--import-table", "--no-gc-sections",
              "-z", "stack-size=0", t.path("rt.o"), t.path("globals.o"), t.path("inline.o"), *objs, "-o", t.path("linked.wasm"))
        with open(t.path("linked.wasm"), "rb") as fh:
            d = fh.read()
        d = wasm.finish(d, [f.sym for f in self.regions],
                        self.opt.smp, self.opt.max_pages, self.opt.debug,
                        hint.COLD if self.opt.hints else None)
        d += wasm.custom("kwemu.about", self.about()) + wasm.custom("kwemu.pack", self.index())
        with open(t.path("pack.wasm"), "wb") as fh:
            fh.write(d)
        return len(d)

    def about(self):
        """What the pack says of itself (JSON; PackAbout in kwemu's pack.ts).

        Page ids and table slots start at 0 in the index. The host gives each
        pack its own ranges when it connects it, with two imported constants:
        `slots` is the first table slot, `pages` is 8 * the first page id. So
        packs of different builds never ask for the same place.
        """
        t = abi.text(self.opt.layout, self.opt.smp)
        return json.dumps({
            "abi": t, "id": abi.ident(t), "workload": self.opt.workload,
            "pages": self.npages, "slots": len(self.regions), "words": self.words(),
            "marks": self.marks()}).encode()

    def marks(self, n=8):
        """The pages that ran most: the host loads an offered pack when the
        guest runs the first of them (PackOffer in kwemu's pack.ts)."""
        ran = Counter()
        for u in self.units:
            for pc, times in getattr(u.img, "runs", {}).items():
                if pc >> 12 in u.pages:
                    ran[u, pc >> 12] += times
        return ["%x-%x" % h for (u, page), _ in ran.most_common(n)
                for h in sorted({page_hash(c) for c in page_contents(u.img.elf, page << 12)})]

    def index(self):
        """The custom section of the pack. All numbers are little-endian.
        u32: "KWPK", index version, slots, pages, entries, 0
        pages: u64 hash[2], u32 page id, u32 page number in the image
        entries, sorted: u32 page id << 12 | offset, u32 table slot, u32 entry
        """
        pages, entries, slot = [], [], 0
        for u in self.units:
            for page, pid in u.pages.items():
                for h in sorted({page_hash(c) for c in page_contents(u.img.elf, page << 12)}):
                    pages.append(struct.pack("<QQII", *h, pid, page))
            for r in u.regions:
                for e, pc in enumerate(r.entries):
                    # kwemu can enter a hub with each of its targets.
                    pcs = [s.pc for s in r.blocks[pc].succ if s.pc not in u.where] if pc & 3 else [pc]
                    entries += [(u.pages[p >> 12] << 12 | p & 4095, slot, e) for p in pcs]
                slot += 1
        if slot > 65535 or any(e[2] > 65535 for e in entries):
            raise ValueError("kwemu keeps 16 bits of a table slot and of an entry number")
        if self.npages > self.opt.layout.pages:
            raise ValueError("more pages than kwemu has ids")
        head = struct.pack("<4sIIIII", b"KWPK", abi.INDEX, slot, len(pages), len(entries), 0)
        return head + b"".join(pages) + b"".join(struct.pack("<III", *e) for e in sorted(entries))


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
                 "--target=wasm32-unknown-unknown", "-O2", "-fvisibility=hidden", "-ffreestanding", "-fno-builtin", "-Wall", *abi.defines(self.opt.layout), f"-DPK_SMP={int(self.opt.smp)}",
                 *("-m" + x[1:] for x in self.opt.features.split(",")))
        self.run("clang", *flags, *(["-DPK_TEST"] if self.opt.test else []), "-c", os.path.join(HERE, "../rt.c"), "-o", self.path("rt.o"))
        self.run("clang", *flags, "-emit-llvm", "-S", os.path.join(HERE, "../rt-inline.c"), "-o", self.path("inline.ll"))
        with open(self.path("inline.ll")) as fh:
            s = fh.read()
        s = re.sub(r"^define hidden ", "define linkonce_odr hidden ", s, flags=re.M)
        with open(self.path("inline.ll"), "w") as fh:
            fh.write(s)
        with open(self.path("globals.ll"), "w") as fh:
            # llc takes no global from a file without a function.
            fh.write(HEAD.split("@")[0] + "@pk_pages = hidden addrspace(1) global i32 undef\ndefine hidden void @pk_none() { ret void }\n")
        for f in ("inline", "globals"):
            self.run("llc", "-O2", *ABI, "-mattr=" + self.opt.features, "-filetype=obj", self.path(f + ".ll"), "-o", self.path(f + ".o"))

    def part(self, n):
        p = self.path
        self.run("llvm-link", p(f"p{n}.ll"), p("inline.ll"), "-o", p(f"p{n}.bc"))
        inline = "cgscc(inline)," if self.opt.inline else ""
        self.run("opt", "-S", "-passes=" + PASSES.format(inline=inline), p(f"p{n}.bc"), "-o", p(f"p{n}.opt.ll"))
        optimized = p(f"p{n}.opt.ll")
        with open(optimized) as fh:
            ir = fh.read()
        fixed = bitmask.lower(ir)
        if fixed != ir:
            with open(optimized, "w") as fh:
                fh.write(fixed)
        self.run("llc", "-O2", *ABI, "-mattr=" + self.opt.features, "-filetype=obj", p(f"p{n}.opt.ll"), "-o", p(f"p{n}.o"))
        if self.opt.keep:
            self.run("opt", "-passes=verify", optimized, "-o", p(f"p{n}.opt.bc"))
        else:
            for f in (f"p{n}.ll", f"p{n}.bc", f"p{n}.opt.ll"):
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
