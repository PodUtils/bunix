# SPDX-License-Identifier: 0BSD
"""Generate two distinct code pages. Each guest writes once before a hot call."""

import sys
from pathlib import Path

from asm import Asm, elf


def guest(step):
    text, message = 0x400000, 0x500000
    a = Asm(text)
    a.movz(0, 1)
    a.const(1, message)
    a.movz(2, 6)
    a.movz(8, 64)
    a.w(0xd4000001)
    a.movz(0, 0)
    a.movz(1, 4096)
    a.bl("sum")
    a.const(1, 4096 * step)
    a.w(0xcb010000)  # SUB X0, X0, X1
    a.cbz(0, "exit", False, True)
    a.movz(0, 1)
    a.at("exit")
    a.movz(8, 93)
    a.w(0xd4000001)
    a.at("sum")
    top = a.label()
    a.addi(0, 0, step)
    a.subi(1, 1, 1)
    a.cbnz(1, top)
    a.w(0xd65f03c0)
    return elf(text, [(text, a.bytes(), 5, 0), (message, b"ready\n", 4, 0)])


if __name__ == "__main__":
    directory = Path(sys.argv[1])
    for step, name in ((1, "guest"), (2, "foreign")):
        (directory / name).write_bytes(guest(step))
