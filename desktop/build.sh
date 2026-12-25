#!/bin/sh
# SPDX-License-Identifier: 0BSD
# Build the desktop part of the web system.
#
#   desktop/build.sh [agent|features|package|part|lab|all]   (default: all)
#
#   agent  the programs of the guest: $OUT/guest/web-desktop-agent.ARCH
#   features  the features of a system (feature/NAME), ready for a layer build,
#          with the agent and the look (feature/look/make.sh: it needs docker)
#          in $OUT/features. ARCH: arm64 (default) or amd64
#   package  the desktop as one Debian package, from the same files (feature/package.sh):
#          $OUT/bunix-desktop.deb. It needs dpkg-deb
#   part   the module for the page (app/, DESKTOP=$OUT/part)
#   lab    the test page in $OUT/lab: a machine and its desktop, nothing else
#
#   SDK            the directory with sdk/ and codec.wasm that app/build.sh sdk
#                  makes. Default: app/.work
#   UNKERNEL_WASM  for lab: the kernel bundle of podos
#   NODE_PATH_DIR  a node_modules directory with esbuild. Default: that of the
#                  repository
#   OUT            default: desktop/dist
# It needs node 24 and zig 0.16.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
: "${NODE_PATH_DIR:=$here/../node_modules}"
work=${SDK:-$here/../app/.work} out=${OUT:-$here/dist}
mkdir -p "$out"
out=$(cd "$out" && pwd) sdk=$work/sdk

step_agent() {
	mkdir -p "$out/guest"
	for a in aarch64:arm64 x86_64:amd64; do
		zig cc -target "${a%:*}-linux-musl" -Os -static -s -Wall -Wextra -Wno-sign-compare -Werror -o "$out/guest/web-desktop-agent.${a#*:}" "$here"/guest/*.c
		# The driver of GLX for the X server. It needs no library, so it is right for each libc.
		zig cc -target "${a%:*}-linux-musl" -Os -shared -fPIC -nostdlib -fvisibility=hidden -s -Wall -Wextra -Werror -Wl,-z,undefs -o "$out/guest/swrast_dri.${a#*:}.so" "$here/glx/driver.c"
	done
}

# A host that stops in the middle of a write leaves files with the right size and only zeros.
is_program() { [ "$(head -c 4 "$1" 2>/dev/null | od -An -tx1 | tr -d ' \n')" = 7f454c46 ]; }

step_features() {
	is_program "$out/guest/web-desktop-agent.${ARCH:=arm64}" && is_program "$out/guest/swrast_dri.$ARCH.so" || step_agent
	is_program "$out/guest/web-desktop-agent.$ARCH" || { echo "build: the agent is not a program" >&2; exit 1; }
	rm -rf "$out/features"
	mkdir -p "$out/features"
	[ -s "$out/look/usr/bin/web-desktop-shell" ] || sh "$here/feature/look/make.sh" "$out/look"
	for f in "$here"/feature/*/; do
		n=$(basename "$f")
		# "look" is a part of the desktop, and "build" none of an image.
		[ -s "$f/feature.json" ] || continue
		cp -r "$f" "$out/features/$n"
		cp "$here/feature/hook.sh" "$out/features/$n/"
	done
	cp "$out/guest/web-desktop-agent.$ARCH" "$out/features/desktop/files/usr/lib/podos/web-desktop-agent"
	chmod 755 "$out"/features/desktop/files/usr/lib/podos/web-desktop*
	# The look lies over the plain desktop. "web-desktop look simple" goes back to that.
	mkdir -p "$out/features/desktop/files/usr/share/bunix/simple"
	cp "$here/feature/desktop/files/etc/X11/icewm/preferences" "$out/features/desktop/files/usr/share/bunix/simple/"
	cp -R "$out/look/." "$out/features/desktop/files/"
	mkdir -p "$out/features/desktop/files/usr/lib/podos/glx"
	cp "$out/guest/swrast_dri.$ARCH.so" "$out/features/desktop/files/usr/lib/podos/glx/swrast_dri.so"
	# Which desktop a Linux has, as a layer or as the package: the time of the
	# source says which of two is newer.
	mkdir -p "$out/features/desktop/files/usr/share/bunix"
	(cd "$out/features/desktop/files" && find etc -type f | LC_ALL=C sort | while IFS= read -r f; do echo "$(sha256sum <"$f" | cut -c1-64)  /$f"; done >usr/share/bunix/desktop-etc.sums)
	v=${VERSION:-$(git -C "$here" log -1 --format=%ct 2>/dev/null || echo 1)}
	sum=$(cd "$out/features/desktop/files" && find . -type f ! -path ./usr/share/bunix/desktop-version | LC_ALL=C sort | while IFS= read -r f; do sha256sum "$f"; done | cat - ../packages.debian | sha256sum | cut -c1-12)
	echo "$v+$sum" >"$out/features/desktop/files/usr/share/bunix/desktop-version"
	# The layer build of podos installs plain files only, and says nothing about the rest (features-in.sh).
	links=$(find "$out"/features/*/files -type l 2>/dev/null)
	[ -z "$links" ] || { echo "build: a layer cannot have these links: $links" >&2; exit 1; }
}

step_package() {
	[ -s "$out/features/desktop/packages.debian" ] || step_features
	sh "$here/feature/package.sh" "$out/features/desktop" "$out/bunix-desktop.deb" "${ARCH:-arm64}"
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
	MINIFY=--minify bundle "$out/part" "main=$here/src/part.ts" "worker=$here/src/hooks.ts"
	cp "$here/desktop.json" "$out/part/"
}

step_lab() {
	: "${UNKERNEL_WASM:?set UNKERNEL_WASM}"
	mkdir -p "$out/lab"
	bundle "$out/lab" "lab=$here/lab/lab.ts" "lab-worker=$here/lab/lab-worker.ts" "net-worker=$here/../app/src/net-worker.ts" "cpu-worker=$sdk/js/web/web-cpu-entry.ts"
	cp "$here/lab/index.html" "$work/codec.wasm" "$NODE_PATH_DIR/wland/dist/wland.wasm" "$out/lab/"
	cp "$UNKERNEL_WASM" "$out/lab/unkernel.wasm"
	zig cc -target aarch64-linux-musl -Os -static -s -Wno-unused -o "$out/primary" "$here/test/primary.c" "$here/guest/x11.c"
	is_program "$out/evshow" || zig cc -target aarch64-linux-musl -Os -static -s -o "$out/evshow" "$here/test/evshow.c" "$here/guest/x11.c"
}

case "${1:-all}" in
agent | features | package | part | lab) "step_$1" ;;
all) step_agent; step_features; step_part; step_lab ;;
*) sed -n '3,22s/^# \{0,1\}//p' "$0" >&2; exit 64 ;;
esac
