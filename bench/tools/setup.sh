#!/bin/bash
# SPDX-License-Identifier: 0BSD
# Fetch and build all that the benchmark needs, in $BENCH_WORK (default:
# .work/web-bench of this repository). It needs network, sudo (for the
# native roots) and about 3 GiB of disk. A second run does only what is
# missing.
#
#   tools/setup.sh [alpine] [alpinecc] [debian] [debianwork]     (default: alpine)
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../.." && pwd)
W=${BENCH_WORK:-$root/.work/web-bench}
UNKERNEL=0.3.0-261211-8c60aa6
COREMARK=96a71e474305e2ba177bcc5427a46f5429582bc8
SQLITE=3550000
ALPINE=3.24
QEMU=11.1.3.1
mkdir -p "$W"/{dl,inputs,images,dist}
cd "$W"

say() { echo "setup: $*" >&2; }

fetch() { # NAME URL
	local want
	want=$(awk -v n="$1" '$2 == n { print $1 }' "$here/pins.sha256")
	[ -n "$want" ] || { say "$1 has no pin"; exit 1; }
	if ! echo "$want  dl/$1" | sha256sum -c --status 2>/dev/null; then
		say "fetch $1"
		curl -fsSL --retry 3 -o "dl/$1.part" "$2"
		echo "$want  dl/$1.part" | sha256sum -c --quiet
		mv "dl/$1.part" "dl/$1"
	fi
}

fetch zig-x86_64-linux-0.16.0.tar.xz https://ziglang.org/download/0.16.0/zig-x86_64-linux-0.16.0.tar.xz
fetch "coremark-$COREMARK.tar.gz" "https://github.com/eembc/coremark/archive/$COREMARK.tar.gz"
fetch "sqlite-amalgamation-$SQLITE.zip" "https://sqlite.org/2026/sqlite-amalgamation-$SQLITE.zip"
fetch "sqlite-src-$SQLITE.zip" "https://sqlite.org/2026/sqlite-src-$SQLITE.zip"
fetch "unkernel-$UNKERNEL.tgz" "https://registry.npmjs.org/unkernel/-/unkernel-$UNKERNEL.tgz"
for arch in x86_64 aarch64; do
	fetch "alpine-minirootfs-$ALPINE.4-$arch.tar.gz" "https://dl-cdn.alpinelinux.org/alpine/v$ALPINE/releases/$arch/alpine-minirootfs-$ALPINE.4-$arch.tar.gz"
done
# The static QEMU that podvm uses for its records (static-pkgs).
fetch "qemu-aarch64-$QEMU-linux-amd64.tar.gz" "https://github.com/PodUtils/static-pkgs/releases/download/qemu-$QEMU/qemu-aarch64-$QEMU-linux-amd64.tar.gz"
if [ ! -x qemu-aarch64 ]; then
	tar -xzOf "dl/qemu-aarch64-$QEMU-linux-amd64.tar.gz" ./bin/qemu-aarch64 >qemu-aarch64.part
	chmod +x qemu-aarch64.part && mv qemu-aarch64.part qemu-aarch64
fi

if [ ! -x zig/zig ]; then
	mkdir -p zig && tar -xJf dl/zig-x86_64-linux-0.16.0.tar.xz -C zig --strip-components=1
fi
if [ ! -f dist/unkernel/web.mjs ]; then
	mkdir -p dist/unkernel && tar -xzf "dl/unkernel-$UNKERNEL.tgz" -C dist/unkernel --strip-components=2 package/dist
fi

# --- The test programs: one compiler, one set of flags, two CPUs. ----------
mkdir -p src
[ -d src/coremark ] || { mkdir src/coremark && tar -xzf "dl/coremark-$COREMARK.tar.gz" -C src/coremark --strip-components=1; }
[ -d src/sqlite ] || {
	mkdir src/sqlite
	unzip -qjo "dl/sqlite-amalgamation-$SQLITE.zip" '*/sqlite3.c' '*/sqlite3.h' -d src/sqlite
	unzip -qjo "dl/sqlite-src-$SQLITE.zip" '*/test/speedtest1.c' -d src/sqlite
}
export ZIG_GLOBAL_CACHE_DIR=$W/zig-cache ZIG_LOCAL_CACHE_DIR=$W/zig-cache
FLAGS="-O2 -static -mcpu=baseline"
build() { # ARCH OUT ARG...
	local arch=$1 out=bin/$1/$2
	shift 2
	[ -x "$out" ] && return
	mkdir -p "bin/$arch"
	say "build $out"
	# shellcheck disable=SC2086
	zig/zig cc -target "$arch-linux-musl" $FLAGS -s "$@" -o "$out"
}
for arch in x86_64 aarch64; do
	build "$arch" ubench -Wall -Wextra -Werror "$here/ubench.c"
	build "$arch" fbench -Wall -Wextra -Werror "$here/fbench.c"
	c=src/coremark
	build "$arch" coremark -I$c -I$c/posix -DPERFORMANCE_RUN=1 -DITERATIONS=0 \
		-DFLAGS_STR="\"$FLAGS\"" $c/core_{list_join,main,matrix,state,util}.c $c/posix/core_portme.c
	build "$arch" speedtest1 -Isrc/sqlite -DSQLITE_THREADSAFE=0 -DSQLITE_OMIT_LOAD_EXTENSION \
		src/sqlite/speedtest1.c src/sqlite/sqlite3.c
done

# The same source, compiler and flags for the target "windows".
for p in coremark speedtest1; do
	[ ! -f "bin/windows/$p.exe" ] || continue
	mkdir -p bin/windows
	say "build bin/windows/$p.exe"
	c=src/coremark
	if [ $p = coremark ]; then
		args=("-I$c" "-I$c/posix" -DPERFORMANCE_RUN=1 -DITERATIONS=0 "-DFLAGS_STR=\"$FLAGS\"" "$c"/core_{list_join,main,matrix,state,util}.c "$c/posix/core_portme.c")
	else
		args=(-Isrc/sqlite -DSQLITE_THREADSAFE=0 -DSQLITE_OMIT_LOAD_EXTENSION src/sqlite/speedtest1.c src/sqlite/sqlite3.c)
	fi
	# shellcheck disable=SC2086
	zig/zig cc -target x86_64-windows-gnu $FLAGS -s "${args[@]}" -o "bin/windows/$p.exe"
done

# --- The inputs. -----------------------------------------------------------
node=${NODE:-node}
"$node" "$here/inputs.mjs" inputs
if [ ! -f inputs/tree.tar ]; then
	tmp=$(mktemp -d "$W/tree.XXXXXX")
	for a in $(seq 0 19); do
		for b in $(seq 0 19); do
			mkdir -p "$tmp/tree/pkg$a/lib$b"
			for f in $(seq 0 19); do echo "file $a $b $f" >"$tmp/tree/pkg$a/lib$b/mod$f.js"; done
		done
	done
	tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --format=ustar -cf inputs/tree.tar -C "$tmp" tree
	rm -rf "$tmp"
fi
(cd inputs && sha256sum lines.txt data.txt zip.txt >SHA256)

"$node" "$here/build17.mjs" src/build17

# shellcheck source=distros.sh
. "$here/distros.sh"
for d in "${@:-alpine}"; do
	guest_image "$d"
	case $d in
	alpine*) packages_apk "$d" ;;
	debian) . "$here/debian.sh"; packages_deb debian ;;
	debianwork)
		. "$here/debian.sh"
		. "$here/work.sh"
		packages_deb debianwork
		packages_deb debianwork-repo
		work_files
		unseen_files
		;;
	*) say "unknown system $d"; exit 64 ;;
	esac
	tools_disk "$d"
	host_root "$d" x86_64 -
	# There is no arm64 root of Debian: qemu-alpine is the yardstick.
	case $d in debian*) continue ;; esac
	host_root "$d" aarch64 "$W/qemu-aarch64"
done
say "ready in $W"
