#!/bin/sh
# SPDX-License-Identifier: 0BSD
# Compile codec.c to WebAssembly and write it as a TypeScript module.
#
# Usage:
#   CLANG=/path/to/clang sh disk/codec/build.sh [--check]
#
# --check compiles and compares: exit 1 if the module in the repository
# differs. The module was made with clang and wasm-ld 22.1.8.
set -eu

here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
clang=${CLANG:-clang}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

"$clang" --target=wasm32 -std=c11 -O3 -msimd128 -mbulk-memory -Wall -Wextra -Werror \
    -nostdlib -ffreestanding \
    -Wl,--no-entry -Wl,--strip-all -Wl,--export=__heap_base -Wl,-z,stack-size=4096 \
    -o "$tmp/codec.wasm" "$here/codec.c"
{
    echo '// SPDX-License-Identifier: 0BSD'
    echo '// Made from codec.c by build.sh. Do not edit.'
    echo 'export const CODEC_WASM ='
    base64 -w 100 "$tmp/codec.wasm" | sed 's/^/	"/; s/$/" +/'
    echo '	"";'
} > "$tmp/codec-wasm.ts"
if [ "${1:-}" = --check ]; then
    cmp "$tmp/codec-wasm.ts" "$here/../src/codec-wasm.ts"
else
    cp "$tmp/codec-wasm.ts" "$here/../src/codec-wasm.ts"
fi
wc -c < "$tmp/codec.wasm"
