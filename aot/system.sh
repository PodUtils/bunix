#!/bin/bash
# SPDX-License-Identifier: 0BSD
# Make the pack of a system image, with no work by hand: record what runs in
# a boot and in the jobs, translate the words that ran most often, and check
# that each job gives the same output with the pack as without it.
#
#   UNKERNEL=DIR LLVM=DIR/bin system.sh IMAGE.erofs ROOT OUT
#
# UNKERNEL is the checkout with js/ and the bundle (BUNDLE=FILE for another
# one), built with -Dkwemu-pack. ROOT is the tree of the image: the files must
# be the same. IMAGE.cmdline is next to the image. OUT gets pack.wasm, the
# profiles and check.json. Each distribution needs its own pack: Debian and
# Ubuntu do not have one code page in common.
#   JOBS=FILE      lines `NAME<TAB>SHELL COMMAND` (test/jobs.tsv)
#   WORDS=100000   guest instructions to translate
#   BOOT=10        weight of the boot against the jobs
#   WORKLOAD=NAME  name in the pack (boot,shell)
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
[ $# = 3 ] || { sed -n '/^#   UNKERNEL/,/^set/p' "$0" | grep '^#'; exit 2; }
image=$(realpath "$1") root=$(realpath "$2") out=$3
mkdir -p "$out"
jobs=${JOBS:-$here/test/jobs.tsv}
boot() {
	node "$here/test/boot.mjs" --src "$UNKERNEL" --bundle "${BUNDLE:-$UNKERNEL/vendor/build/bundle/unkernel.wasm}" --image "$image" "$@"
}
boot --variants interp --record "$out/boot.json" > "$out/record.log"
boot --variants interp --record "$out/jobs.json" --jobs "$jobs" >> "$out/record.log"
profiles=("$out/boot.json:${BOOT:-10}" "$out/jobs.json")
python3 "$here/covered.py" --min 0.0005 "$root" "${profiles[@]}" | tee "$out/files.txt" | tail -1
cut -sf2 "$out/files.txt" | tr '\n' '\0' | xargs -0 -x python3 "$here/aot.py" \
	--profile "${profiles[0]}" --profile "${profiles[1]}" --words "${WORDS:-100000}" --workload "${WORKLOAD:-boot,shell}" -j "${CPUS:-2}" -o "$out" | tail -2
boot --packs "$(realpath "$out")/pack.wasm" --jobs "$jobs" --json "$out/check.json"
