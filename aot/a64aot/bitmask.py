# SPDX-License-Identifier: 0BSD
"""Lower a byte of a packed SIMD comparison without a wasm stack."""

import re

VALUE = r"%[-A-Za-z0-9_.$]+"
CAST = re.compile(rf"^  ({VALUE}) = bitcast <16 x i1> ({VALUE}) to <2 x i8>$", re.M)
BYTE = re.compile(rf"^  ({VALUE}) = extractelement <2 x i8> ({VALUE}), i(?:32|64) ([01])$", re.M)


def lower(ir):
    if " to <2 x i8>" not in ir:
        return ir
    # SSA names are local to each function. LLVM prints definitions at column 1.
    parts = ir.split("\ndefine ")
    for i in range(1, len(parts)):
        fn = parts[i]
        masks = dict(CAST.findall(fn))
        if not masks:
            continue
        prefix = "%pk.mask."
        while prefix in fn:
            prefix += "_"
        serial = 0

        def extract(m):
            nonlocal serial
            dest, vec, lane = m.groups()
            if vec not in masks:
                return m[0]
            name = f"{prefix}{serial}"
            serial += 1
            # The wasm target is little endian. Lane zero has the low eight bits.
            value = name
            lines = [f"  {name} = bitcast <16 x i1> {masks[vec]} to i16"]
            if lane == "1":
                value = name + ".hi"
                lines.append(f"  {value} = lshr i16 {name}, 8")
            lines.append(f"  {dest} = trunc i16 {value} to i8")
            return "\n".join(lines)

        parts[i] = BYTE.sub(extract, fn)
    return "\ndefine ".join(parts)
