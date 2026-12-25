#!/bin/sh
# SPDX-License-Identifier: 0BSD
# Build the site: a directory that any static host can serve.
#
#   app/build.sh [sdk|page|golden|tests|all]   (default: all)
#
#   sdk     the patched copy of the SDK's source, and codec.wasm
#   page    the scripts and the page, then the site without a golden machine
#           or with the one that is in $WORK/golden
#   golden  start the machine once in a browser, and keep it as the golden one
#   tests   the scripts that only the tests need
#   all     sdk, page, golden, and page again with the golden machine
#
#   UNKERNEL_SRC   a git checkout of upstream unkernel at the pin (not changed)
#   UNKERNEL_WASM  the kernel bundle of podos, web/kernel/build.sh (unkernel.wasm)
#   IMAGE          the image of podos, web/image/build.sh (web-arm64.erofs, with its
#                  .cmdline and .id next to it)
#   NODE_PATH_DIR  a node_modules directory with esbuild, @xterm/xterm,
#                  @xterm/addon-fit and @xterm/addon-serialize; for `golden`
#                  also playwright-core
#   LAYERS         optional directory of built selections, grouped by system id
#   DESKTOP        the part of the page that opens a desktop (desktop/build.sh
#                  part). Default: built here if LAYERS has a desktop
#   CHROME         for `golden`: the browser
#   WORK           default: app/.work
#   OUT            the site. Default: app/dist
# It needs node 24, zig 0.16 and patch.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
work=${WORK:-$here/.work} out=${OUT:-$here/dist}
mkdir -p "$work" "$out"
work=$(cd "$work" && pwd) out=$(cd "$out" && pwd)
export WORK="$work" OUT="$out"
esb="${NODE_PATH_DIR:=$here/../node_modules}/.bin/esbuild"
export NODE_PATH_DIR

step_sdk() {
	: "${UNKERNEL_SRC:?set UNKERNEL_SRC}"
	rm -rf "$work/sdk"
	mkdir -p "$work/sdk"
	rev=$(git -C "$UNKERNEL_SRC" rev-parse --verify "${UNKERNEL_REV:-HEAD}^{commit}")
	git -C "$UNKERNEL_SRC" archive "$rev" js package.json | tar -x -C "$work/sdk"
	for p in "$here"/../sdk/patches/*.patch; do patch -s -p1 -d "$work/sdk" <"$p"; done
	# A saved machine is of no use for another SDK or kernel: both are in its name.
	{ git -C "$UNKERNEL_SRC" rev-parse "$rev^{tree}"; cat "$here"/../sdk/patches/*.patch; } | sha256sum | cut -c1-16 >"$work/sdk/id"
	zig build-exe "$here/../mem/src/codec.zig" -target wasm32-freestanding -mcpu=generic+simd128+bulk_memory \
		-O ReleaseFast -fno-entry -rdynamic -fstrip --cache-dir "$work/.zig" -femit-bin="$work/codec.wasm"
}

# bundle OUTDIR ENTRY=NAME...: the scripts, minified, with their licenses
bundle() {
	dir=$1
	shift
	NODE_PATH="$NODE_PATH_DIR" "$esb" "$@" --bundle --format=esm --target=chrome137 --platform=browser --minify --legal-comments=eof \
		"--external:node:*" "--alias:unkernel-sdk=$work/sdk/js" --outdir="$dir" --entry-names='[name]' --log-level=warning
}

# Only a site with a published, built selection golden needs its setup code.
page_scripts() {
	if [ -n "${LAYERS:-}" ]; then
		golden_page=$(node "$here/systems/goldens.ts" --page)
		if [ "$golden_page" = yes ]; then
			NODE_PATH="$NODE_PATH_DIR" node "$here/systems/bundle-goldens.ts" "$work/page" "$@"
			return
		fi
	fi
	bundle "$work/page" "$@"
}

step_page() {
	: "${UNKERNEL_WASM:?set UNKERNEL_WASM}" "${IMAGE:?set IMAGE}"
	export UNKERNEL_WASM IMAGE
	rm -rf "$work/page"
	mkdir -p "$work/page"
	page_scripts "app=$here/src/main.ts" "keys-early=$here/src/keys-early.ts" "vm-worker=$here/src/vm-worker.ts" "net-worker=$here/src/net-worker.ts" \
		"files-worker=$here/src/files-worker.ts" "load-worker=$here/src/setup/load-worker.ts" "probe-worker=$here/src/probe.ts" "cpu-worker=$work/sdk/js/web/web-cpu-entry.ts"
	# The look (design/): its style sheets, its fonts, and real pictures of the systems. The CSS and the code name them beside themselves.
	look=$here/../design
	bundle "$work/page" "stage=$look/src/stage.ts"
	cat "$NODE_PATH_DIR/@xterm/xterm/css/xterm.css" "$look/css/tokens.css" "$look/css/base.css" "$look/css/setup.css" "$look/css/machine.css" "$look/css/scene.css" "$here/page/storage.css" |
		"$esb" --loader=css --minify --legal-comments=inline >"$work/page/app.css"
	cp "$look"/fonts/*.woff2 "$look/fonts/OFL.txt" "$look"/shots/*.webp "$work/page/"
	cp "$work/codec.wasm" "$work/page/"
	# Who can choose a desktop in setup must be able to open it: the page has a part of its own for that (desktop/).
	if [ -z "${DESKTOP:-}" ] && [ -n "${LAYERS:-}" ] && [ -n "$(find -L "$LAYERS" -name desktop.erofs | head -n 1)" ]; then
		OUT="$work/desktop" SDK="$work" sh "$here/../desktop/build.sh" part
		DESKTOP=$work/desktop/part
		export DESKTOP
	fi
	node "$here/pack.ts"
}

# For the tests: the scripts that the site itself does not have.
step_tests() {
	bundle "$work/tools" "tools-worker=$here/test/tools-worker.ts" "system-worker=$here/test/system-worker.ts" "pcfs-worker=$here/test/storage/pcfs-worker.ts"
}

step_golden() {
	: "${CHROME:?set CHROME}"
	bundle "$work/tools" "golden-worker=$here/src/golden-worker.ts"
	# A separate golden step must use the same desktop devices as the page.
	if [ -z "${DESKTOP:-}" ] && [ -n "${LAYERS:-}" ] && [ -n "$(find -L "$LAYERS" -name desktop.erofs | head -n 1)" ]; then
		export DESKTOP="$work/desktop/part"
	fi
	node "$here/systems/goldens.ts"
}

case "${1:-all}" in
sdk) step_sdk ;;
page) step_page ;;
golden) step_golden ;;
tests) step_tests ;;
all)
	step_sdk
	rm -rf "$work/golden"
	step_page
	step_golden
	# The passes before the last one left content that is in no release.
	rm -rf "$out/c"
	step_page
	;;
*) sed -n '3,14s/^# \{0,1\}//p' "$0" >&2; exit 64 ;;
esac
