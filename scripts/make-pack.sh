#!/bin/bash
# SPDX-License-Identifier: 0BSD
# Make the pack of the system image (aot/make.sh) from pinned tools, for the
# kernel and the image that inputs.lock.json names. packs.yml does it at
# GitHub, two times on two machines: the pack that goes public comes from there.
#
#   scripts/make-pack.sh OUT              records what runs in a boot and the
#                                         jobs, makes the pack, and checks it
#   scripts/make-pack.sh OUT RECORDINGS   the same pack again: from boot.json
#                                         and jobs.json in RECORDINGS
#
# The recordings are a part of the origin of a pack: without them nobody can
# make it again. OUT must be new; make.sh says what is in it. OUT/origin.json
# names the commit, the image, the kernel, the tools and the machine.
# Needs Linux on x86-64, Node 24, Python 3, git, curl, and for erofs-utils:
# autoconf automake libtool pkg-config make gcc and the headers of zstd and
# uuid; or FSCK=/path/fsck.erofs of version 1.9.4.
# Exit codes: 0 done, 1 a step failed, 2 a checksum is wrong, 64 usage.
set -euo pipefail
case $# in 1 | 2) ;; *) sed -n '3,20s/^# \{0,1\}//p' "$0" >&2; exit 64 ;; esac
cd "$(dirname "$0")/.."
[ ! -e "$1" ] || { echo "make-pack: $1 is there" >&2; exit 64; }
mkdir -p "$(dirname "$1")"
out=$(cd "$(dirname "$1")" && pwd)/$(basename "$1") from=${2:+$(cd "$2" && pwd)}
EROFS_URL=https://github.com/erofs/erofs-utils/archive/refs/tags/v1.9.4.tar.gz
EROFS_SHA256=7d135aa2550326a5acf20f53c518aea5a8900015ce50700044e40f818c31dd80

sh scripts/setup.sh npm unkernel zig site
. ./scripts/cloud-env.sh
export WORK=$PWD/app/.work
sh app/build.sh sdk
# LLVM, with its checksum.
if [ -z "${LLVM:-}" ]; then
	sh scripts/aot-test.sh setup
	# The directory has the hash of all pins in its name; the newest one is that of this commit.
	LLVM=$(find "$PWD/.work/aot-cache" -maxdepth 3 -path '*/llvm/bin' -type d -printf '%T@ %p\n' | sort -rn | head -n 1 | cut -d' ' -f2-)
	export LLVM
fi
"$LLVM/clang" --version | head -n 1
if [ -z "${FSCK:-}" ]; then
	d=$PWD/.work/erofs-utils
	if [ ! -x "$d/fsck/fsck.erofs" ]; then
		rm -rf "$d" && mkdir -p "$d"
		curl -fsSL --retry 3 -o "$d.tar.gz" "$EROFS_URL"
		echo "$EROFS_SHA256  $d.tar.gz" | sha256sum -c --quiet || exit 2
		tar -xzf "$d.tar.gz" -C "$d" --strip-components=1
		(cd "$d" && ./autogen.sh && ./configure --with-libzstd --disable-fuse && make -j"$(nproc)") >"$d.log" 2>&1 || { tail -20 "$d.log" >&2; exit 1; }
	fi
	export FSCK=$d/fsck/fsck.erofs
fi
in=$PWD/.work/inputs image=$(node -p 'JSON.parse(require("fs").readFileSync("inputs.lock.json", "utf8")).release.site.image') kernel=$(node -p 'JSON.parse(require("fs").readFileSync("inputs.lock.json", "utf8")).release.site.kernel')
args=(--name web-arm64-base --image "$in/$image" --kernel "$in/$kernel" --workload "boot,shell,python")
[ -z "$from" ] || args+=(--profile "$from/boot.json:10" --profile "$from/jobs.json")
UNKERNEL=$WORK/sdk CPUS=$(nproc) bash aot/make.sh "${args[@]}" "$out"
[ -z "$from" ] || cp "$from/boot.json" "$from/jobs.json" "$out/"
rm -rf "$out/root"
node -e '
const fs = require("fs"), os = require("os"), { createHash } = require("crypto"), [out, image, kernel, commit, llvm] = process.argv.slice(1), sum = (f) => createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const pack = fs.readdirSync(out).find((n) => /^web-arm64-base-[0-9a-f]{12}\.wasm$/.test(n)), e = process.env;
fs.writeFileSync(`${out}/origin.json`, JSON.stringify({
	file: pack, sha256: sum(`${out}/${pack}`), madeBy: "scripts/make-pack.sh", commit, image: sum(image), kernel: sum(kernel), recordings: { "boot.json": sum(`${out}/boot.json`), "jobs.json": sum(`${out}/jobs.json`) },
	llvm: llvm.trim(), machine: e.GITHUB_RUN_ID ? `GitHub ${e.RUNNER_NAME}, ${e.ImageOS} ${e.ImageVersion}` : `${os.hostname()}, Linux ${os.release()}`, run: e.GITHUB_RUN_ID ?? null, date: new Date().toISOString(),
}, null, "\t") + "\n");
console.log(fs.readFileSync(`${out}/origin.json`, "utf8"));' "$out" "$in/$image" "$in/$kernel" "$(git rev-parse HEAD)" "$("$LLVM/clang" --version | head -n 1)"
