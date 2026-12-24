# SPDX-License-Identifier: 0BSD
"""Check the shared pack import, ordered instructions and retirement limit."""

import os
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

from asm import elf

HERE = Path(__file__).resolve().parent
START = 0x400000


def main():
    # The first function counts loop turns. Each turn takes two instructions.
    words = [0x91000400, 0x17ffffff]
    for size in range(4):
        words.extend([size << 30 | 0x08dffc22, size << 30 | 0x089ffc22])
    words.extend([0xd5033bbf, 0xd65f03c0])
    # BL to ADD/RET, then ADD and branch back to BL.
    caller = START + 4 * len(words)
    words.extend([0x94000003, 0x91000421, 0x17fffffe, 0x91000400, 0xd65f03c0])
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        guest = root / "guest"
        guest.write_bytes(elf(START, [(START, struct.pack(f"<{len(words)}I", *words), 5, 0),
            (0x500000, struct.pack("<2Q", START + 8, caller), 6, 0)]))
        objdump = Path(os.environ["LLVM"]) / "llvm-objdump"
        expected = {"atomic.fence", "i64.atomic.load", "i64.atomic.store",
            "i32.atomic.load", "i32.atomic.store", "i32.atomic.load8_u",
            "i32.atomic.store8", "i32.atomic.load16_u", "i32.atomic.store16"}
        for mode, flags in (("up", []), ("smp", ["--smp"])):
            out = root / mode
            subprocess.run([sys.executable, HERE.parent / "aot.py", *flags, "-o", out, guest], check=True)
            pack = out / "pack.wasm"
            assembly = subprocess.check_output([objdump, "-d", pack], text=True)
            atomics = {op for op in assembly.split() if "atomic." in op}
            want = expected if mode == "smp" else set()
            if atomics != want:
                raise ValueError(f"{mode} pack: unexpected atomic instructions: {sorted(atomics ^ want)}")
            subprocess.run(["node", HERE / "smp-budget.mjs", pack, mode, str(caller)], check=True)


if __name__ == "__main__":
    main()
