#!/bin/sh
# SPDX-License-Identifier: 0BSD
# Make an SDK directory with packs, with the interface of the npm package.
#   UNKERNEL=TREE sdk.sh SDK_DIST OUT START_PACK.wasm [OFFERED_PACK.wasm]...
# SDK_DIST is `dist` of an SDK that knows packs. The first pack loads with the
# machine, each other one when the guest runs its program.
set -eu
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
dist=$1 out=$2
shift 2
rm -rf "$out.new"
mkdir -p "$out.new/packs"
cp -R "$dist/." "$out.new/"
mv "$out.new/web.mjs" "$out.new/sdk.mjs"
cp "$here/with-packs.mjs" "$out.new/web.mjs"
n=0
for f; do
	shift
	name=$(basename "$(dirname "$f")")-$(sha256sum "$f" | cut -c1-12).wasm
	cp "$f" "$out.new/packs/$name"
	[ "$n" = 0 ] || set -- "$@" --offer
	set -- "$@" "$out.new/packs/$name"
	n=$((n + 1))
done
node "$here/about.mjs" --kernel "$out.new/unkernel.wasm" "$@" >"$out.new/packs/packs.json"
# The SDK can start without a second request for the pack list.
node --input-type=module - "$out.new/packs/packs.json" >> "$out.new/web.mjs" <<'JS'
import { readFileSync } from "node:fs";
const { packs } = JSON.parse(readFileSync(process.argv[2], "utf8"));
const list = packs.map(({ load, file, abi, marks }) =>
	load === "start" ? { load, file } : { load, file, abi, marks });
console.log(`const shipped = ${JSON.stringify(list)};`);
JS
(cd "$out.new" && find . -type f ! -name SHA256SUMS | LC_ALL=C sort | xargs sha256sum >SHA256SUMS)
rm -rf "$out"
mv "$out.new" "$out"
echo "$out: $n packs"
