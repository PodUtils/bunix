# SPDX-License-Identifier: 0BSD
"""Numbers that packs share with kwemu (src/emu/pack.zig, State) and rt.c."""

import re
from dataclasses import dataclass

# Of the index and the imports, between a pack and its host (pack.ts).
INDEX = 2

# kw_regs
X = 0
SP = 248
PC = 256
NZCV = 264
FPCR = 268
FPSR = 272
TPIDR = 280
V = 288

# pack.State
N = 0
CODE = 4
RESERVE = 8
FK = 16
FA = 24
FB = 32
IRQP = 40
CPU = 48
VALID = 128
TLB_N = 16384


@dataclass(frozen=True)
class Layout:
    version: int
    pages: int
    slots: int
    read_tlb: int

    @property
    def xfer(self):
        return VALID + 8 * self.pages

    @property
    def write_tlb(self):
        return self.read_tlb + 16 * TLB_N


LAYOUTS = {1: Layout(1, 8192, 2048, 0x40000), 2: Layout(2, 16384, 4096, 0xa0000)}

# exit codes
EXIT_PC = 1
EXIT_INTERP = 2
EXIT_SYSCALL = 3
EXIT_IRQ = 4
EXIT_BUDGET = 5

# lazy flag kinds
SUB32, SUB64, ADD32, ADD64, LOG32, LOG64, PACKED = range(1, 8)

# nesting limit of guest calls on the wasm stack
DEPTH = 48

# Raise these when the arguments or results of kwemu's helpers change, or the
# rules for nested guest calls (pack.zig has the same numbers).
FLAGS_V = 1


def text(layout, smp=False):
    """What a pack has built in. kwemu makes the same text from its real
    layout (pack.zig, abi_text). The host adds `mem`, and leaves out a pack
    with another text."""
    return (f"kwpack={layout.version} cpu=a64 mode=el0 page=4096 smp={int(smp)}"
            f" regs=x{X},sp{SP},pc{PC},nzcv{NZCV},fpcr{FPCR},fpsr{FPSR},tpidr{TPIDR},v{V}"
            f" state=code{CODE},reserve{RESERVE},fk{FK},fa{FA},fb{FB},irqp{IRQP},cpu{CPU},valid{VALID}*{layout.pages},xfer{layout.xfer}*{layout.slots}"
            f" slot=pc0,base8,fn16,entry20/32 dtlb={layout.read_tlb},{layout.write_tlb}*{TLB_N}:tag0,add8/16"
            f" exits={EXIT_PC},{EXIT_INTERP},{EXIT_SYSCALL},{EXIT_IRQ},{EXIT_BUDGET}"
            f" flags={FLAGS_V} helpers={layout.version} calls={layout.version} mem=32")


def ident(t):
    """A short name for a text: FNV-1a, 64 bits."""
    h = 0xcbf29ce484222325
    for b in t.encode():
        h = (h ^ b) * 0x100000001b3 & (1 << 64) - 1
    return f"{h:016x}"


def defines(layout):
    values = {k: v for k, v in globals().items() if re.fullmatch("[A-Z][A-Z0-9_]*", k) and isinstance(v, int)}
    values.update(VERSION=layout.version, MAX_PAGES=layout.pages, XFER=layout.xfer,
                  XFER_N=layout.slots, TLB_R=layout.read_tlb, TLB_W=layout.write_tlb)
    return [f"-DABI_{k}={v}" for k, v in values.items()]
