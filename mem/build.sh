#!/bin/sh
# SPDX-License-Identifier: 0BSD
# Build the memory modules, the workers and the test page into $OUT.
#
#   UNKERNEL_SRC  a checkout of upstream unkernel (it is not changed)
#   UNKERNEL_WASM the kernel module that agrees with that checkout
#   NODE_PATH_DIR a node_modules directory with esbuild
#   OUT           the output directory (default: ./dist)
set -eu
here=$(cd "$(dirname "$0")" && pwd)
: "${UNKERNEL_SRC:?set UNKERNEL_SRC to an upstream checkout}"
: "${UNKERNEL_WASM:?set UNKERNEL_WASM to unkernel.wasm}"
: "${NODE_PATH_DIR:?set NODE_PATH_DIR to a node_modules directory with esbuild}"
out=${OUT:-$here/dist}
mkdir -p "$out"
out=$(cd "$out" && pwd)

# The patched copy of the SDK's source. git archive does not need a clean tree.
sdk=$out/sdk
rm -rf "$sdk"
mkdir -p "$sdk"
git -C "$UNKERNEL_SRC" archive "${UNKERNEL_REV:-HEAD}" js package.json | tar -x -C "$sdk"
# The SDK as it is, for the "before" of the measurements.
rm -rf "$out/sdk0"
cp -r "$sdk" "$out/sdk0"
for p in "$here"/../sdk/patches/*.patch; do
	patch -s -p1 -d "$sdk" <"$p"
done

zig build-exe "$here/src/codec.zig" -target wasm32-freestanding -mcpu=generic+simd128+bulk_memory \
	-O ReleaseFast -fno-entry -rdynamic -fstrip --cache-dir "$out/.zig" -femit-bin="$out/codec.wasm"

esb="$NODE_PATH_DIR/.bin/esbuild"
common="--bundle --format=esm --target=chrome137 --external:node:* --log-level=warning --platform=browser"
for e in upstream-worker upstream-page; do
	"$esb" "$here/bench/$e.ts" $common "--alias:unkernel-sdk=$out/sdk0/js" --outfile="$out/$e.js"
done
common="$common --alias:unkernel-sdk=$sdk/js"
"$esb" "$sdk/js/web/web-cpu-entry.ts" $common --outfile="$out/cpu-worker.js"
for e in vm-worker net-worker page; do
	"$esb" "$here/src/$e.ts" $common --outfile="$out/$e.js"
done
"$esb" "$here/test/fake-net-worker.ts" $common --outfile="$out/fake-net-worker.js"
cp "$here"/page/*.html "$out/"
cp "$UNKERNEL_WASM" "$out/unkernel.wasm"
