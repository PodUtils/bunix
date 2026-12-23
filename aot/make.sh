#!/bin/bash
# SPDX-License-Identifier: 0BSD
# Make the pack of an image or of one program in it, check it, and write what
# a release needs. No step needs a hand or an answer.
#
#   UNKERNEL=DIR LLVM=DIR/bin make.sh --name NAME --image IMAGE.erofs --kernel unkernel.wasm [OPTION...] OUT
#
#   --profile FILE[:WEIGHT]  what ran (more than one is right). Without it, the
#                            script records a boot (weight 10) and the jobs
#   --jobs FILE              lines `NAME<TAB>SHELL COMMAND` (test/jobs.tsv)
#   --words N                guest instructions to translate (50000)
#   --workload TEXT          what the pack is for (NAME)
#   --use                    a pack of one program: the page loads it when the
#                            guest runs the program. Default: after the start
#   --with PACK.wasm         a pack that is loaded beside it (the base pack)
#   --root DIR               the unpacked tree of the image; else it is unpacked
#   --host node|chromium     where the check boots (node; CHROMIUM=browser)
#   --min PERCENT            leave out files with less of the time (0.002)
#   --no-boot                without the boots at the end
#
# UNKERNEL has js/ of the SDK with the pack interface of the kernel. The image
# has its command line beside it (IMAGE.json of podos, or IMAGE.cmdline).
# FSCK=fsck.erofs (erofs-utils 1.9) unpacks it. CPUS=N limits the processes.
#
# OUT gets NAME-HASH.wasm, packs.json (the facts and the check against the
# kernel), abi.txt, SOURCES.tsv (package and version of each translated file),
# check.json and check.txt (the boots with and without the pack), files.txt,
# the profiles, SHA256SUMS. OUT must be new. Publish only after exit code 0; a
# run that failed leaves its files for a look. The default jobs need Debian:
# give another image its own --jobs, with outputs that are always the same.
# The check loads a --use pack at the start. BOOT_TIMEOUT=2h limits each part.
# Exit codes: 0 all right, 1 a check failed, 124 no end in time, 64 usage.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
usage() { sed -n '3,36s/^# \{0,1\}//p' "$0" >&2; exit 64; }
name='' image='' kernel='' words=50000 workload='' load='' root='' host=node min=0.002 boot=1 jobs=$here/test/jobs.tsv
profiles=() with=()
while [ $# -gt 1 ]; do
	case $1 in
	--name | --image | --kernel | --words | --workload | --root | --host | --min | --jobs) printf -v "${1#--}" %s "$2"; shift 2 ;;
	--profile) profiles+=("$2"); shift 2 ;;
	--with) with+=("$(realpath "$2")"); shift 2 ;;
	--use) load=--offer; shift ;;
	--no-boot) boot=0; shift ;;
	*) usage ;;
	esac
done
[ $# = 1 ] && [ -n "$name" ] && [ -s "$image" ] && [ -s "$kernel" ] && [ -d "${UNKERNEL:-}/js" ] || usage
[[ $name =~ ^[a-z0-9][a-z0-9.-]*$ ]] || { echo "bad name: $name" >&2; exit 64; }
[[ $1 != *,* ]] || { echo "no comma in the name of OUT, please" >&2; exit 64; }
out=$1 image=$(realpath "$image") kernel=$(realpath "$kernel") cpus=${CPUS:-2} UNKERNEL=$(realpath "$UNKERNEL")
export UNKERNEL
interface=$(node "$here/about.mjs" --kernel "$kernel" --interface)
# A directory of its own: nothing that is there before is changed or removed.
mkdir -p "$(dirname "$out")"
mkdir "$out" || { echo "$out exists: name a new directory" >&2; exit 64; }
out=$(realpath "$out")
say() { echo "make.sh: $*" >&2; }
run() { timeout -k 10s "${BOOT_TIMEOUT:-2h}" node "$here/test/boot.mjs" --src "$UNKERNEL" --bundle "$kernel" --image "$image" "$@"; }

if [ ${#profiles[@]} = 0 ]; then
	say "record a boot and the jobs"
	run --variants interp --record "$out/boot.json" >"$out/record.txt"
	run --variants interp --record "$out/jobs.json" --jobs "$jobs" >>"$out/record.txt"
	profiles=("$out/boot.json:${BOOT:-10}" "$out/jobs.json")
fi
if [ -z "$root" ]; then
	say "unpack the image"
	root=$out/root
	"${FSCK:-fsck.erofs}" --extract="$root" --no-preserve-owner --no-xattrs "$image" >"$out/unpack.txt" 2>&1 || { tail -5 "$out/unpack.txt" >&2; exit 1; }
fi
say "the files that the profile needs"
python3 "$here/covered.py" --min "$min" "$root" "${profiles[@]}" 2>"$out/covered.txt" >"$out/files.txt"
cat "$out/covered.txt" >&2
[ -s "$out/files.txt" ] || { echo "no file of the image is in the profiles" >&2; exit 1; }
mapfile -t files <"$out/files.txt"
files=("${files[@]#*$'\t'}")
args=()
for p in "${profiles[@]}"; do args+=(--profile "$p"); done
say "translate $words instructions of ${#files[@]} files"
python3 "$here/aot.py" --abi "$interface" "${args[@]}" --words "$words" --workload "${workload:-$name}" -j "$cpus" -o "$out/build" "${files[@]}" | tee "$out/build.txt" | sed '/ functions$/d' >&2
file=$name-$(sha256sum "$out/build/pack.wasm" | cut -c1-12).wasm
mv "$out/build/pack.wasm" "$out/$file"
rmdir "$out/build"
say "the pack against the kernel"
node "$here/about.mjs" --kernel "$kernel" ${load:+"$load"} "$out/$file" >"$out/packs.json"
node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).kernelPackId + "\n")' "$out/packs.json" >"$out/abi.txt"
rc=0
python3 "$here/sources.py" "$root" "${files[@]}" >"$out/SOURCES.tsv" || { rc=1; say "SOURCES.tsv is not complete: whose code is it?"; }
if [ "$boot" = 1 ]; then
	say "boot with and without it"
	# A variant is named after the directory of its pack.
	mkdir -p "$out/check/new"
	ln -s "../../$file" "$out/check/new/pack.wasm"
	packs=$out/check/new/pack.wasm variant=new n=0 alone=''
	for p in "${with[@]}"; do
		mkdir "$out/check/with$n" && ln -s "$p" "$out/check/with$n/pack.wasm"
		packs=$packs,$out/check/with$n/pack.wasm variant="with$n&$variant" n=$((n + 1)) alone=new,
	done
	run --host "$host" --packs "$packs" --variants "$variant,${alone}jit" --jobs "$jobs" --json "$out/check.json" >"$out/check.txt" || rc=$?
	tail -25 "$out/check.txt" >&2
fi
(cd "$out" && sha256sum "$file" packs.json abi.txt SOURCES.tsv >SHA256SUMS)
say "$out/$file: $(stat -c %s "$out/$file") bytes, id $(cat "$out/abi.txt")$([ $rc = 0 ] || echo ', THE CHECK FAILED')"
exit $rc
