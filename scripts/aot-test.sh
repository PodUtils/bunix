#!/bin/sh
# SPDX-License-Identifier: 0BSD
# The tests of aot/: guest programs as packs against the reference interpreter
# of kwemu. CI runs them (.github/workflows/aot.yml).
#
#   scripts/aot-test.sh [setup|abi|quick|night FIRST LAST]...   (default: quick)
#
#   setup    LLVM, and the test harness from the pinned kwemu with the patches
#            of podos (aot/test/inputs.env) and harness.patch, into
#            .work/aot-cache
#   abi      pack selection and late loading on a generated guest
#   quick    the ABI checks, the programs for faults of the past, the decoder against LLVM,
#            private and shared memory, 40 random programs, two stop sweeps
#   night    the random programs FIRST to LAST, and the seeds AOT_POINTS
#
# Needs Linux on x86-64, Node 24, Python 3, git and curl. It writes only below
# .work. A failed program stays in .work/aot-runs, also as failure.tar.gz.
# Exit codes: 0 passed, 1 build or test failed, 2 wrong checksum, 64 usage.
set -eu
set -f
umask 022

root=$(cd "$(dirname "$0")/.." && pwd -P)
tests=$root/aot/test
cd "$root"

die() { echo "aot: $*" >&2; exit 1; }
usage() { sed -n '3,19s/^# \{0,1\}//p' "$0" >&2; exit 64; }
seed() {
	case "$1" in
	0) ;;
	''|0*|*[!0-9]*) usage ;;
	esac
}

for dir in .work .work/aot-cache .work/aot-runs; do
	[ ! -L "$dir" ] || die "$dir is a symbolic link"
	mkdir -p "$dir"
done
run=$(mktemp -d "$root/.work/aot-runs/run.XXXXXXXX")
tmp=$run/tmp
data=
mkdir "$tmp"
export TMPDIR=$tmp XDG_CACHE_HOME=$tmp/cache ZIG_GLOBAL_CACHE_DIR=$tmp/zig-cache
export PYTHONDONTWRITEBYTECODE=1 LC_ALL=C GIT_TERMINAL_PROMPT=0

# Keep a complete archive if it fits. On overflow keep the guest and logs first.
archive_failure() {
	python3 - "$data" "$run/failure.tar.gz" <<'PY'
import os
import pathlib
import sys
import tarfile

src, dst = map(pathlib.Path, sys.argv[1:])
limit = 49_000_000

class Full(Exception):
	pass

class Limited:
	def __init__(self, stream):
		self.stream = stream

	def write(self, data):
		if self.stream.tell() + len(data) > limit:
			raise Full()
		return self.stream.write(data)

def archive(reduced):
	with dst.open("wb") as stream, tarfile.open(
		fileobj=Limited(stream), mode="w|gz", compresslevel=1
	) as tar:
		if not reduced:
			tar.add(src, arcname=src.name)
			return
		files = [p for p in src.rglob("*") if p.is_file() and not p.is_symlink()]
		def priority(p):
			return (p.name not in ("guest", "log") and p.name != src.name,
			        p.stat().st_size, str(p))
		left = limit - 1_000_000
		for p in sorted(files, key=priority):
			cost = p.stat().st_size + 4096
			if cost <= left:
				tar.add(p, arcname=p.relative_to(src.parent), recursive=False)
				left -= cost
			else:
				print("aot: omitted from artifact:", p.relative_to(src))

try:
	archive(False)
except Full:
	print("aot: failure exceeds the artifact limit", file=sys.stderr)
	archive(True)
if not 0 < os.stat(dst).st_size <= limit:
	raise SystemExit("invalid artifact size")
PY
}

finish() {
	status=$?
	trap - 0 HUP INT TERM
	if [ "$status" -ne 0 ] && [ -n "$data" ]; then
		echo "aot: failed files in $data" >&2
		archive_failure
		rm -rf "$tmp"
	else
		rm -rf "$run"
	fi
	case "$status" in 0|2|64) exit "$status" ;; *) exit 1 ;; esac
}
trap finish 0
trap 'exit 1' HUP INT TERM

# The manifest also separates local caches when a pin or build step changes.
if [ -n "${AOT_HARNESS:-}" ]; then
	harness=$AOT_HARNESS
	wide=${AOT_HARNESS64:--}
	: "${LLVM:?supply the LLVM bin directory}" "${UNKERNEL:?supply the matching SDK}"
else
	. ./aot/test/inputs.env
	sha256sum aot/test/inputs.env aot/test/harness.patch inputs.lock.json scripts/aot-test.sh \
		scripts/setup.sh scripts/inputs.mjs .node-version > "$tmp/pins"
	key=$(sha256sum "$tmp/pins")
	cache=$root/.work/aot-cache/${key%% *}
	LLVM=$cache/llvm/bin
	UNKERNEL=$cache/unkernel
	harness=$cache/harness.wasm
	wide=$cache/harness64.wasm
	export LLVM UNKERNEL
fi

download() {
	curl --fail --location --silent --show-error --retry 3 \
		--output "$3" "$1"
	printf '%s  %s\n' "$2" "$3" > "$tmp/checksum"
	sha256sum --check "$tmp/checksum" || exit 2
}

# Read the xz stream without putting the full tar on disk. Follow tool aliases.
extract_llvm() {
	python3 - "$1" "$2" <<'PY'
import os
import pathlib
import posixpath
import shutil
import sys
import tarfile

archive, dest = sys.argv[1], pathlib.Path(sys.argv[2])
wanted = {"bin/" + s for s in ("clang", "llc", "opt", "llvm-link", "wasm-ld", "llvm-mc", "llvm-objdump")}
headers = "lib/clang/22/include/"
done = set()
first = True
while first or wanted - done:
	before = len(done)
	with tarfile.open(archive, "r|xz") as tar:
		for member in tar:
			parts = pathlib.PurePosixPath(member.name).parts
			if len(parts) < 2:
				continue
			path = "/".join(parts[1:])
			if path not in wanted and not (first and path.startswith(headers)):
				continue
			if path in done or member.isdir():
				continue
			if ".." in parts or parts[0] == "/":
				raise SystemExit("unsafe LLVM archive member")
			out = dest / path
			out.parent.mkdir(parents=True, exist_ok=True)
			if member.isfile():
				with out.open("xb") as f:
					shutil.copyfileobj(tar.extractfile(member), f)
				out.chmod(member.mode & 0o777)
			elif member.issym() or member.islnk():
				if member.issym():
					target = posixpath.normpath(posixpath.join(posixpath.dirname(path), member.linkname))
				else:
					target = "/".join(pathlib.PurePosixPath(member.linkname).parts[1:])
				if not (target.startswith("bin/") or target.startswith(headers)) or ".." in target.split("/"):
					raise SystemExit("unexpected LLVM alias: " + target)
				wanted.add(target)
				out.symlink_to(os.path.relpath(dest / target, out.parent))
			else:
				raise SystemExit("unexpected LLVM archive member: " + path)
			done.add(path)
	first = False
	if len(done) == before:
		raise SystemExit("missing LLVM archive members: " + str(sorted(wanted - done)))
PY
}

build_inputs() {
	stage=$tmp/install
	mkdir "$stage"
	download "$LLVM_URL" "$LLVM_SHA256" "$tmp/llvm.tar.xz"
	extract_llvm "$tmp/llvm.tar.xz" "$stage/llvm"
	rm "$tmp/llvm.tar.xz"

	# inputs.mjs can replace its checkouts. Give it an empty private work tree.
	base=$tmp/build
	mkdir -p "$base/scripts"
	cp inputs.lock.json "$base/"
	cp scripts/setup.sh scripts/inputs.mjs "$base/scripts/"
	sh "$base/scripts/setup.sh" unkernel zig
	tree=$base/.work/unkernel
	commit=$(node -p 'require("./inputs.lock.json").git.unkernel.commit')
	[ "$(git -C "$tree" rev-parse HEAD)" = "$commit" ] || die "wrong unkernel commit"

	repo=$tmp/podos
	patches=kernels/unkernel/patches/unkernel
	git init -q "$repo"
	git -C "$repo" remote add origin https://github.com/PodUtils/podos
	git -C "$repo" sparse-checkout init --no-cone
	printf '/%s/\n' "$patches" | git -C "$repo" sparse-checkout set --no-cone --stdin
	git -C "$repo" fetch --no-tags --filter=blob:none --depth=1 origin "$PODOS_COMMIT"
	git -C "$repo" checkout -q --detach FETCH_HEAD
	[ "$(git -C "$repo" rev-parse HEAD)" = "$PODOS_COMMIT" ] || die "wrong podos commit"
	(
		set +f
		for n in 0001 0002 0003 0004 0005 0006 0007 0008 0009 0010; do
			set -- "$repo/$patches/$n"-*.patch
			[ "$#" = 1 ] && [ -f "$1" ] || die "expected one $n patch"
			git -C "$tree" apply --index "$1"
		done
	)
	git -C "$tree" apply --index "$root/aot/test/harness.patch"
	mkdir "$stage/unkernel"
	git -C "$tree" checkout-index --all --prefix="$stage/unkernel/"

	download "$BINARYEN_URL" "$BINARYEN_SHA256" "$tmp/binaryen.tar.gz"
	mkdir "$tmp/binaryen"
	tar -xzf "$tmp/binaryen.tar.gz" -C "$tmp/binaryen" --strip-components=1
	(
		cd "$tree"
		"$base/.work/zig/zig" build pack-harness -j3 -Dkwemu-jit=true -Dkwemu-pack=true
		cp zig-out/bin/kwemu-harness-jit.wasm "$stage/harness64.wasm"
		LD_LIBRARY_PATH="$tmp/binaryen/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" \
			"$tmp/binaryen/bin/wasm-opt" -g zig-out/bin/kwemu-harness-jit.wasm \
			--enable-memory64 --enable-bulk-memory --enable-sign-ext \
			--enable-nontrapping-float-to-int --enable-mutable-globals \
			--enable-threads --memory64-lowering --table64-lowering \
			-O2 -o "$stage/harness.wasm"
	)
	# Another local invocation may have installed the same complete tree.
	if ! mv -T "$stage" "$cache"; then
		[ -d "$cache" ] || die "cannot install inputs"
	fi
	rm -rf "$base" "$tmp/binaryen" "$repo" "$tmp/zig-cache"
	rm "$tmp/binaryen.tar.gz"
}

setup() {
	if [ -z "${AOT_HARNESS:-}" ] && [ ! -d "$cache" ]; then build_inputs; fi
	for tool in clang llc opt llvm-link wasm-ld llvm-mc llvm-objdump; do
		"$LLVM/$tool" --version >/dev/null
	done
	[ -s "$LLVM/../lib/clang/22/include/stddef.h" ] || die "missing clang headers"
	[ -s "$UNKERNEL/js/core/pack.ts" ] || die "missing pack host"
	[ -s "$UNKERNEL/test/kwemu-jit-host.mjs" ] || die "missing JIT host"
	# Without harness.patch the harness runs a program and compares nothing.
	grep -aqF '[lockstep]' "$harness" || die "a test harness without lockstep"
}

logged() {
	if "$@" > "$data/log" 2>&1; then
		cat "$data/log"
	else
		rc=$?
		cat "$data/log" >&2
		die "exit $rc from $1"
	fi
}

passed() {
	rm -rf "$data"
	data=
}

abi() {
	data=$run/abi
	mkdir "$data"
	python3 "$tests/abi_guests.py" "$data"
	version=$(node "$root/aot/about.mjs" --kernel "$harness" --interface)
	for guest in guest foreign; do
		logged python3 "$root/aot/aot.py" --abi "$version" -j1 -o "$data/$guest.pack" "$data/$guest"
	done
	if [ "$wide" = - ]; then
		echo "aot: supply AOT_HARNESS64 with the prebuilt inputs for the memory64 refusal check"
	fi
	logged node "$tests/abi.mjs" "$harness" "$wide" "$data/guest" \
		"$data/guest.pack/pack.wasm" "$data/foreign.pack/pack.wasm"
	passed
}

cases() {
	# Give each case its own directory so a failure keeps just that case.
	names=$(cd "$tests" && python3 -c 'import cases; print(" ".join(cases.CASES))')
	[ -n "$names" ] || die "no regression cases"
	for name in $names; do
		data=$run/$name
		mkdir "$data"
		logged python3 "$tests/cases.py" "$harness" "$data" "$name"
		[ "$(grep -c ' same$' "$data/log")" = 6 ] || die "incomplete case $name"
		passed
	done
}

fuzz() {
	first=$1 last=$2
	echo "aot: fuzz $first through $last"
	data=$run/fuzz-$first-$last
	mkdir "$data"
	# Bound disk use if every translation fails and fuzz.py keeps every pack.
	start=$first
	compared=0
	while [ "$start" -le "$last" ]; do
		end=$((start + 7))
		[ "$end" -le "$last" ] || end=$last
		logged python3 "$tests/fuzz.py" -j 3 --runs 2 "$harness" "$data" "$start" "$end"
		words=$(sed -n 's/^.*} \([0-9][0-9]*\) instructions compared$/\1/p' "$data/log")
		case "$words" in ''|*[!0-9]*) die "missing fuzz result" ;; esac
		if [ "$words" -gt 0 ]; then compared=1; fi
		start=$((end + 1))
	done
	[ "$compared" = 1 ] || die "no fuzz instructions compared"
	passed
}

points() {
	for point do
		seed "$point"
		echo "aot: points seed $point"
		data=$run/points-$point
		mkdir "$data"
		# points.sh owns DIR/log. Keep its output in a separate directory.
		logged sh "$tests/points.sh" "$harness" "$data/program" "$point" 40
		grep -q ': 80 runs, 0 different$' "$data/log" || die "incomplete points run"
		passed
	done
}

[ "$#" -gt 0 ] || set -- quick
setup
while [ "$#" -gt 0 ]; do
	mode=$1
	shift
	case "$mode" in
	setup) ;;
	abi) abi ;;
	quick)
		abi
		python3 "$tests/analysis.py"
		python3 "$tests/verification.py"
		python3 "$tests/release.py"
		python3 "$tests/repeat.py"
		node "$tests/node-packs.mjs"
		python3 "$tests/bitmask.py"
		python3 "$tests/smp.py"
		python3 "$tests/firefox_ranges_test.py"
		cases
		data=$run/decode
		mkdir "$data"
		logged python3 "$tests/decode.py"
		grep -Fx '300000 words, 0 not known to LLVM' "$data/log" >/dev/null
		passed
		fuzz 1 40
		points 1 2
		;;
	night)
		[ "$#" -ge 2 ] || usage
		seed "$1"
		seed "$2"
		[ "$1" -le "$2" ] || usage
		begin=$1 finish_seed=$2
		shift 2
		point_seeds=${AOT_POINTS-"$begin $((begin + 1)) $((begin + 2)) $((begin + 3)) $((begin + 4))"}
		[ -n "$point_seeds" ] || usage
		echo "aot: night $begin $finish_seed, points $point_seeds"
		fuzz "$begin" "$finish_seed"
		# Field splitting passes the listed seeds as separate arguments.
		# shellcheck disable=SC2086
		points $point_seeds
		;;
	*) usage ;;
	esac
done
