# SPDX-License-Identifier: 0BSD
"""Check both bytes of every SIMD comparison mask in wasm."""

import os
from pathlib import Path
import subprocess
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from a64aot.bitmask import lower
from a64aot import hint

IR = """target triple = "wasm32-unknown-unknown"
define i32 @mask(ptr %in) {
entry:
  %0 = load <16 x i8>, ptr %in, align 1
  %1 = icmp ne <16 x i8> %0, zeroinitializer
  %2 = bitcast <16 x i1> %1 to <2 x i8>
  %3 = extractelement <2 x i8> %2, i64 1
  %4 = extractelement <2 x i8> %2, i64 0
  %5 = zext i8 %3 to i32
  %6 = shl i32 %5, 8
  %7 = zext i8 %4 to i32
  %8 = or i32 %6, %7
  ret i32 %8
}
"""
JS = """
import {readFileSync} from 'node:fs';
const {instance} = await WebAssembly.instantiate(readFileSync(process.argv[1]));
const {mask, memory} = instance.exports;
const bytes = new Uint8Array(memory.buffer, 16, 16);
for (let n = 0; n < 65536; n++) {
  for (let i = 0; i < 16; i++) bytes[i] = (n >> i) & 1;
  if (mask(16) !== n) throw Error('incorrect mask ' + n);
}
console.log('65536 masks agree');
"""


def main():
    # A leaf can read the stack pointer without changing the global.
    for slow in (set(), None):
        assert hint.function(bytes.fromhex("00 23 00 1a 0b"), slow) is None
        assert hint.function(bytes.fromhex("00 23 01 1a 0b"), slow) == []
    llvm = Path(os.environ["LLVM"])
    with tempfile.TemporaryDirectory() as d:
        root = Path(d)
        path = root / "mask.ll"
        path.write_text(lower(IR))
        llc = [llvm / "llc", "-mattr=+simd128", path]
        asm = subprocess.check_output([*llc, "-o", "-"], text=True)
        if "i8x16.bitmask" not in asm or "__stack_pointer" in asm:
            sys.exit("mask requires a stack or lacks i8x16.bitmask")
        obj, wasm = root / "mask.o", root / "mask.wasm"
        subprocess.run([*llc, "-filetype=obj", "-o", obj], check=True)
        subprocess.run([llvm / "wasm-ld", "--no-entry", "--export=mask", obj, "-o", wasm], check=True)
        subprocess.run(["node", "--input-type=module", "-e", JS, wasm], check=True)


if __name__ == "__main__":
    main()
