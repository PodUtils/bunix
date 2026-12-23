# SPDX-License-Identifier: 0BSD
"""Numbers that packs share with kwemu (src/emu/pack.zig, State) and rt.c."""

VERSION = 1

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
FK = 16
FA = 24
FB = 32
IRQP = 40
VALID = 128
MAX_PAGES = 8192
XFER = VALID + 8 * MAX_PAGES
XFER_N = 2048
TLB_R = 0x40000
TLB_N = 16384
TLB_W = TLB_R + 16 * TLB_N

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
