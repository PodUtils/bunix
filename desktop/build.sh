#!/bin/sh
# SPDX-License-Identifier: 0BSD
# Build the desktop part of the web system.
#
#   desktop/build.sh [sdk|agent|part|lab|all]   (default: all)
#
#   sdk    the patched copy of the SDK's source, and codec.wasm, in $WORK
#   agent  the programs of the guest: $OUT/guest/web-desktop-agent.ARCH
#   part   the module for the page (app/, DESKTOP=$OUT/part)
#   lab    the test page in $OUT/lab: a machine and its desktop, nothing else
#
#   UNKERNEL_SRC   a checkout of upstream unkernel at the pin (not changed)
#   UNKERNEL_WASM  the kernel bundle of podos, web/kernel/build.sh
#   NODE_PATH_DIR  a node_modules directory with esbuild
#   WORK           default: desktop/.work
#   OUT            default: desktop/dist
# It needs node 24, zig 0.16 and patch. image.sh builds the image.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
: "${UNKERNEL_SRC:?set UNKERNEL_SRC}" "${UNKERNEL_WASM:?set UNKERNEL_WASM}" "${NODE_PATH_DIR:?set NODE_PATH_DIR}"
work=${WORK:-$here/.work} out=${OUT:-$here/dist}
mkdir -p "$work" "$out"
work=$(cd "$work" && pwd) out=$(cd "$out" && pwd)
sdk=$work/sdk

step_sdk() {
	rm -rf "$sdk"
	mkdir -p "$sdk"
	if [ -d "$UNKERNEL_SRC/.git" ]; then git -C "$UNKERNEL_SRC" archive HEAD js package.json; else tar -C "$UNKERNEL_SRC" -c js package.json; fi | tar -x -C "$sdk"
	for p in "$here"/../sdk/patches/*.patch; do patch -s -p1 -d "$sdk" <"$p"; done
	zig build-exe "$here/../mem/src/codec.zig" -target wasm32-freestanding -mcpu=generic+simd128+bulk_memory \
		-O ReleaseFast -fno-entry -rdynamic -fstrip --cache-dir "$work/.zig" -femit-bin="$work/codec.wasm"
}

step_agent() {
	mkdir -p "$out/guest"
	for a in aarch64:arm64 x86_64:amd64; do
		zig cc -target "${a%:*}-linux-musl" -Os -static -s -Wall -Wextra -Werror -o "$out/guest/web-desktop-agent.${a#*:}" "$here/guest/agent.c" "$here/guest/x11.c"
	done
}

bundle() {
	dir=$1
	shift
	NODE_PATH="$NODE_PATH_DIR" "$NODE_PATH_DIR/.bin/esbuild" "$@" --bundle --format=esm --target=chrome137 --platform=browser --legal-comments=eof \
		"--external:node:*" "--alias:unkernel-sdk=$sdk/js" --outdir="$dir" --entry-names='[name]' --log-level=warning ${MINIFY-}
}

step_part() {
	rm -rf "$out/part"
	mkdir -p "$out/part"
	MINIFY=--minify bundle "$out/part" "main=$here/src/part.ts"
	cp "$here/desktop.json" "$out/part/"
}

step_lab() {
	mkdir -p "$out/lab"
	bundle "$out/lab" "lab=$here/lab/lab.ts" "lab-worker=$here/lab/lab-worker.ts" "net-worker=$here/../app/src/net-worker.ts" "cpu-worker=$sdk/js/web/web-cpu-entry.ts"
	cp "$here/lab/index.html" "$work/codec.wasm" "$NODE_PATH_DIR/wland/dist/wland.wasm" "$out/lab/"
	cp "$UNKERNEL_WASM" "$out/lab/unkernel.wasm"
}

case "${1:-all}" in
sdk | agent | part | lab) "step_$1" ;;
all) step_sdk; step_agent; step_part; step_lab ;;
*) sed -n '3,20s/^# \{0,1\}//p' "$0" >&2; exit 64 ;;
esac
